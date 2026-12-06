import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";

import {
  DEFAULT_AGENT_PROFILES,
  canonicalPath,
  computePlanFingerprint,
  hashText,
  validatePlan,
  validatePlanTargetsAgainstCatalogue,
  composeReviewHandoffMessage,
  type StructuredPlan,
} from "@review-workspace-next/product-domain";
import { Harness } from "@review-workspace-next/harness";
import type {
  HarnessError,
  NormalizedEvent,
  ProviderCatalogue,
} from "@review-workspace-next/harness";
import type { HarnessSessionSnapshot } from "@review-workspace-next/harness";

import {
  ProductStore,
  TERMINAL_RUN_STATES,
  type DispatchRecord,
  type ProductRunRecord,
  type ProductRunState,
} from "./ProductStore.ts";
import type { ProductStoreFailure } from "./errors.ts";
import {
  ProductRun,
  type ProductRunError,
  type ProductRunShape,
  type RunKey,
  type RunSummary,
  type StartRunInput,
} from "./ProductRun.ts";

/**
 * Marker for a cancellation the operator asked for. Recorded as a durable run
 * event so an unacknowledged interrupt is still visible after a restart.
 */
export const CANCEL_REQUESTED_EVENT_ID = "cancel-requested";
export const CANCEL_REQUESTED_MESSAGE = "the operator requested cancellation";

/**
 * Marker for an operator force-termination of a silent run. The provider may
 * still be executing; this records the operator's decision and that the
 * provider was never confirmed stopped.
 */
export const FORCE_TERMINATE_EVENT_ID = "force-terminate";
export const FORCE_TERMINATE_MESSAGE =
  "the operator force-terminated this run; the provider was not confirmed stopped, so the worktree remains locked";

/**
 * Upper bound on the prompter output carried into an implementer's message. A
 * handoff is a bounded, durable prompt, not an unbounded transcript; the full
 * agent output remains in its own run events.
 */
const MAX_HANDOFF_CHARS = 12_000;

const POLICY_AGENT_PROFILES = new Set(DEFAULT_AGENT_PROFILES.map((profile) => profile.id));

function harnessError(operation: string, error: HarnessError): ProductRunError {
  return {
    kind: "harness-failed",
    operation,
    detail: `${error.kind}${
      "detail" in error && error.detail !== undefined ? `: ${error.detail}` : ""
    }`,
  };
}

function capabilitiesMapFromCatalogue(
  catalogue: ProviderCatalogue,
): ReadonlyMap<string, ReadonlySet<string>> {
  return new Map(
    catalogue.map((provider) => [provider.instanceId, new Set(provider.capabilities ?? [])]),
  );
}

function siblingWorktreePath(root: string, suffix: string): string {
  return `${root.replace(/[\\/]+$/u, "")}-worktree-${suffix}`;
}

function runSummary(run: ProductRunRecord, events: ReadonlyArray<NormalizedEvent>): RunSummary {
  return {
    run,
    events: events.filter((event) => event.sessionId === (run.harnessSessionId ?? run.runId)),
  };
}

function withState(
  record: ProductRunRecord,
  patch: Partial<
    Pick<
      ProductRunRecord,
      "state" | "updatedAt" | "errorDetail" | "harnessSessionId" | "terminalAt"
    >
  >,
): ProductRunRecord {
  return { ...record, ...patch };
}

function sessionCreatedEvent(
  record: ProductRunRecord,
  sessionId: string,
  at: string,
): NormalizedEvent {
  return {
    kind: "session-created",
    id: `session-created:${sessionId}`,
    at,
    sessionId,
    providerInstanceId: record.providerInstanceId,
    providerModelId: record.providerModelId,
    worktreePath: record.worktreePath,
  };
}

function messageAcceptedEvent(
  record: ProductRunRecord,
  sessionId: string,
  at: string,
): NormalizedEvent {
  return {
    kind: "message-accepted",
    id: `message-accepted:${record.commandId}`,
    at,
    sessionId,
    operationId: record.commandId,
  };
}

function terminalEvent(
  record: ProductRunRecord,
  terminal: NonNullable<HarnessSessionSnapshot["latestTurn"]>,
): NormalizedEvent {
  const sessionId = record.harnessSessionId ?? record.runId;
  switch (terminal.state) {
    case "completed":
      return {
        kind: "completed",
        id: `completed:${sessionId}:${terminal.turnId}`,
        at: terminal.at,
        sessionId,
        ...(terminal.usage !== undefined ? { usage: terminal.usage } : {}),
      };
    case "failed":
      return {
        kind: "failed",
        id: `failed:${sessionId}:${terminal.turnId}`,
        at: terminal.at,
        sessionId,
        error: terminal.error ?? "provider turn failed",
        ...(terminal.usage !== undefined ? { usage: terminal.usage } : {}),
      };
    case "cancelled":
      return {
        kind: "cancelled",
        id: `cancelled:${sessionId}:${terminal.turnId}`,
        at: terminal.at,
        sessionId,
        ...(terminal.usage !== undefined ? { usage: terminal.usage } : {}),
      };
  }
}

function describeError(error: unknown): string {
  if (typeof error === "object" && error !== null && "detail" in error) {
    const detail = (error as { readonly detail: unknown }).detail;
    if (typeof detail === "string" && detail.length > 0) return detail;
  }
  if (typeof error === "object" && error !== null && "kind" in error) {
    const kind = (error as { readonly kind: unknown }).kind;
    if (typeof kind === "string") return kind;
  }
  return String(error);
}

/** Terminal event for a locally decided run outcome (no provider turn object). */
function localTerminalEvent(
  record: ProductRunRecord,
  state: "completed" | "failed" | "cancelled",
  at: string,
  detail: string | undefined,
): NormalizedEvent {
  const sessionId = record.harnessSessionId ?? record.runId;
  switch (state) {
    case "completed":
      return { kind: "completed", id: `completed:${record.commandId}:local`, at, sessionId };
    case "failed":
      return {
        kind: "failed",
        id: `failed:${record.commandId}:local`,
        at,
        sessionId,
        error: detail ?? "run failed",
      };
    case "cancelled":
      return {
        kind: "cancelled",
        id: `cancelled:${record.commandId}:local`,
        at,
        sessionId,
        ...(detail !== undefined ? { reason: detail } : {}),
      };
  }
}

const makeProductRun = Effect.gen(function* () {
  const store = yield* ProductStore;
  const harness = yield* Harness;
  // ponytail: retain one mutex per durable step for this server lifetime; evict idle locks if run volume warrants it.
  const runLocks = new Map<string, Semaphore.Semaphore>();
  const lockRun = (key: RunKey) => {
    const id = JSON.stringify([key.runId, key.stepId]);
    let lock = runLocks.get(id);
    if (!lock) {
      lock = Semaphore.makeUnsafe(1);
      runLocks.set(id, lock);
    }
    return lock.withPermit;
  };
  const assertNotCancelled = Effect.fn("product.assertNotCancelled")(function* (planId: string) {
    const state = yield* store.loadPipelineState(planId);
    if (Option.isSome(state) && state.value.state === "cancelled") {
      return yield* Effect.fail({ kind: "pipeline-cancelled", planId } as const);
    }
  });

  const loadApprovedStep = Effect.fn("product.loadApprovedStep")(function* (
    planId: string,
    stepId: string,
  ) {
    const stored = yield* store.loadPlan(planId);
    if (Option.isNone(stored)) {
      return yield* Effect.fail({ kind: "unknown-plan", planId } as const);
    }
    const plan = stored.value;
    if (plan.approval.state !== "approved") {
      return yield* Effect.fail({ kind: "unapproved", planId: plan.planId } as const);
    }
    const approval = yield* store.loadApproval(plan.planId);
    const fingerprint = computePlanFingerprint(plan);
    if (Option.isNone(approval) || approval.value.planFingerprint !== fingerprint) {
      return yield* Effect.fail({ kind: "stale-approval", planId: plan.planId } as const);
    }
    const step = plan.steps.find((candidate) => candidate.id === stepId);
    if (!step) {
      return yield* Effect.fail({ kind: "unknown-step", stepId } as const);
    }
    return { plan, step, fingerprint };
  });

  const assertTargetsAndStructure = Effect.fn("product.assertTargetsAndStructure")(function* (
    planId: string,
    stepId: string,
  ) {
    const loaded = yield* loadApprovedStep(planId, stepId);
    const { plan, step, fingerprint } = loaded;
    const catalogue = yield* harness.discoverProviders.pipe(
      Effect.mapError((error) => harnessError("discover-providers", error)),
    );
    const targetErrors = validatePlanTargetsAgainstCatalogue(plan, catalogue);
    if (targetErrors.length > 0) {
      return yield* Effect.fail({
        kind: "target-invalid",
        planId,
        errors: targetErrors,
      } as const);
    }
    const structural = validatePlan(plan, {
      agentProfiles: POLICY_AGENT_PROFILES,
      capabilities: capabilitiesMapFromCatalogue(catalogue),
    }).filter((error) => error.kind !== "unapproved");
    if (structural.length > 0) {
      return yield* Effect.fail({ kind: "invalid-plan", planId, errors: structural } as const);
    }
    return { plan, step, fingerprint, catalogue };
  });

  const assertDependencies = Effect.fn("product.assertDependencies")(function* (
    planId: string,
    stepId: string,
    dependencies: ReadonlyArray<string>,
  ) {
    const incomplete: Array<string> = [];
    for (const dependency of dependencies) {
      const run = yield* store.loadRunState(planId, dependency);
      if (Option.isNone(run) || run.value.state !== "completed") {
        incomplete.push(dependency);
      }
    }
    if (incomplete.length > 0) {
      return yield* Effect.fail({
        kind: "dependency-incomplete",
        stepId,
        dependencies: incomplete,
      } as const);
    }
  });

  const resolveWorktree = Effect.fn("product.resolveWorktree")(function* (
    planId: string,
    stepId: string,
    projectId: string | undefined,
  ) {
    const loaded = yield* loadApprovedStep(planId, stepId);
    const step = loaded.step;
    const policy = step.target.worktreePolicy;
    if (policy.mode === "existing") {
      const path = canonicalPath(policy.worktreePath);
      if (!path) {
        return yield* Effect.fail({ kind: "worktree-required", stepId } as const);
      }
      return { worktreePath: path };
    }
    if (!projectId) {
      return yield* Effect.fail({
        kind: "project-required",
        detail: "a workspace-backed step needs a validated project",
      } as const);
    }
    const project = yield* harness
      .getProject(projectId)
      .pipe(Effect.mapError((error) => harnessError("get-project", error)));
    if (Option.isNone(project)) {
      return yield* Effect.fail({
        kind: "project-required",
        detail: `unknown project ${projectId}`,
      } as const);
    }
    if (policy.mode === "project-workspace" || policy.mode === "project-shared") {
      // The project's actual root, never a fabricated project-id path.
      return { worktreePath: canonicalPath(project.value.workspaceRoot) };
    }
    const allocated = siblingWorktreePath(project.value.workspaceRoot, `${planId}-${stepId}`);
    const created = yield* harness
      .createWorktree({
        projectPath: project.value.workspaceRoot,
        path: allocated,
        // One new branch per step so parallel implementers never collide.
        branch: `${planId}-${stepId}`.replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 100),
      })
      .pipe(Effect.mapError((error) => harnessError("create-worktree", error)));
    return { worktreePath: canonicalPath(created.worktreePath) };
  });

  const recordIntentAndLease = Effect.fn("product.recordIntentAndLease")(function* (
    input: StartRunInput,
    messageOverride: string | undefined,
  ) {
    const loaded = yield* loadApprovedStep(input.planId, input.stepId);
    const { plan, step, fingerprint } = loaded;
    yield* assertNotCancelled(plan.planId);
    const message = messageOverride ?? step.objective;
    const existing = yield* store.getDispatch(plan.planId, step.id);
    if (Option.isSome(existing)) {
      if (existing.value.outcomeStatus === null) {
        return yield* Effect.fail({
          kind: "already-dispatched",
          planId: plan.planId,
          stepId: step.id,
          commandId: existing.value.commandId,
        } as const);
      }
      return yield* Effect.fail({
        kind: "duplicate-command",
        planId: plan.planId,
        stepId: step.id,
        commandId: existing.value.commandId,
      } as const);
    }
    // The operator's call/spend ceiling is enforced before any lease is held or
    // call dispatched. A granted override lifts it for this plan.
    const budget = yield* store.evaluatePlanBudget(plan.planId);
    if (budget.exceeded) {
      return yield* Effect.fail({
        kind: "budget-exceeded",
        planId: plan.planId,
        reasons: budget.reasons,
      } as const);
    }
    const { worktreePath } = yield* resolveWorktree(input.planId, input.stepId, input.projectId);
    const baseline = yield* harness
      .inspectWorktree(worktreePath)
      .pipe(Effect.mapError((error) => harnessError("inspect-worktree", error)));
    const catalogue = yield* harness.discoverProviders.pipe(
      Effect.mapError((error) => harnessError("discover-providers", error)),
    );
    const providerVersion = catalogue.find(
      (provider) => provider.instanceId === step.target.providerInstanceId,
    )?.version;
    yield* assertNotCancelled(plan.planId);
    // A non-writer session (the prompt handoff) takes a reader lease on the
    // project root; it must never claim the writer lease it does not use.
    const acquired =
      step.target.worktreePolicy.mode === "project-workspace"
        ? yield* store.acquireReader(worktreePath, plan.planId, input.now)
        : yield* store.acquireWriter(worktreePath, plan.planId, input.now);
    if (!acquired.ok) {
      const holderId =
        acquired.error.kind === "writer-held" ? acquired.error.holderId : plan.planId;
      return yield* Effect.fail({ kind: "lease-held", worktreePath, holderId } as const);
    }
    const dispatch: DispatchRecord = {
      runId: plan.planId,
      stepId: step.id,
      planId: plan.planId,
      commandId: input.commandId,
      threadId: "",
      worktreePath: acquired.lease.worktreePath,
      providerInstanceId: step.target.providerInstanceId,
      providerModelId: step.target.providerModelId,
      dispatchedAt: input.now,
      leaseId: acquired.lease.leaseId,
      leaseHeartbeatToken: acquired.lease.heartbeatToken,
      outcomeStatus: null,
    };
    const record: ProductRunRecord = {
      baselineRef: baseline.head,
      ...(baseline.clean !== undefined ? { baselineClean: baseline.clean } : {}),
      ...(providerVersion !== undefined ? { providerVersion } : {}),
      ...(step.target.reasoning !== undefined ? { reasoningEffort: step.target.reasoning } : {}),
      runId: plan.planId,
      planId: plan.planId,
      stepId: step.id,
      planFingerprint: fingerprint,
      commandId: input.commandId,
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      worktreePath: acquired.lease.worktreePath,
      providerInstanceId: step.target.providerInstanceId,
      providerModelId: step.target.providerModelId,
      message,
      state: "dispatching",
      createdAt: input.now,
      updatedAt: input.now,
    };
    yield* store
      .recordRunIntent(dispatch, record)
      .pipe(
        Effect.onError(() =>
          store
            .release(acquired.lease.leaseId, acquired.lease.heartbeatToken, input.now)
            .pipe(Effect.ignore),
        ),
      );
    return { record, message };
  });

  const loadPromptOutput = Effect.fn("product.loadPromptOutput")(function* (run: ProductRunRecord) {
    const events = runSummary(run, yield* store.listRunEvents(run.runId)).events;
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]!;
      if (event.kind === "assistant-message" && event.text.trim().length > 0) {
        return event.text;
      }
    }
    return undefined;
  });

  /**
   * Compose an implementer's message from a completed prompter dependency's
   * durable output. The output is bounded and content-hashed so the exact
   * handoff is pinned and auditable. Returns undefined when the step has no
   * prompter dependency (the direct-implementation path).
   */
  const composeHandoffMessage = Effect.fn("product.composeHandoffMessage")(function* (
    plan: StructuredPlan,
    step: StructuredPlan["steps"][number],
  ) {
    if (step.roles.includes("reviewer")) {
      const dependencies: Array<{
        readonly dependencyId: string;
        readonly worktreePath: string;
        readonly baselineRef: string;
        readonly head: string;
        readonly patch: string;
      }> = [];
      for (const dependency of step.dependencies) {
        const dependencyRun = yield* store.loadRunState(plan.planId, dependency);
        if (Option.isNone(dependencyRun))
          return yield* Effect.fail({
            kind: "harness-failed",
            operation: "review-handoff",
            detail: `dependency ${dependency} has no recorded run; its changes cannot be reviewed safely`,
          } as const);
        const run = dependencyRun.value;
        if (!run.baselineRef)
          return yield* Effect.fail({
            kind: "harness-failed",
            operation: "review-handoff",
            detail:
              "the dependency has no recorded Git baseline; its changes cannot be reviewed safely",
          } as const);
        const snapshot = yield* harness
          .inspectWorktree(run.worktreePath, run.baselineRef)
          .pipe(Effect.mapError((error) => harnessError("review-handoff", error)));
        dependencies.push({
          dependencyId: dependency,
          worktreePath: run.worktreePath,
          baselineRef: run.baselineRef,
          head: snapshot.head,
          patch: snapshot.patch ?? "",
        });
      }
      return yield* Effect.try({
        try: () => composeReviewHandoffMessage(step.objective, dependencies),
        catch: (error) =>
          ({
            kind: "harness-failed",
            operation: "review-handoff",
            detail:
              error instanceof Error
                ? error.message
                : "review handoff exceeds the durable message budget after omitting patches",
          }) as const,
      });
    }
    const promptStep = plan.steps.find(
      (candidate) =>
        (candidate.roles.includes("prompt-creator") || candidate.roles.includes("prompter")) &&
        step.dependencies.includes(candidate.id),
    );
    if (!promptStep) return undefined;
    const promptRun = yield* store.loadRunState(plan.planId, promptStep.id);
    const output = Option.isSome(promptRun) ? yield* loadPromptOutput(promptRun.value) : undefined;
    if (output === undefined) {
      return yield* Effect.fail({
        kind: "harness-failed",
        operation: "prompt-handoff",
        detail: `the prompter step ${promptStep.id} produced no durable output`,
      } as const);
    }
    const truncated = output.length > MAX_HANDOFF_CHARS;
    let bounded = output;
    let omittedChars = 0;
    if (truncated) {
      const rawSlice = output.slice(0, MAX_HANDOFF_CHARS);
      const lastNewline = rawSlice.lastIndexOf("\n");
      const cutIndex = lastNewline >= Math.floor(MAX_HANDOFF_CHARS * 0.5) ? lastNewline : MAX_HANDOFF_CHARS;
      bounded = output.slice(0, cutIndex);
      omittedChars = output.length - bounded.length;
    }
    const hash = hashText(output).slice(0, 16);
    const objectiveAlreadyIncluded = step.objective.length > 0 && bounded.includes(step.objective);
    const truncationNote = truncated
      ? `truncated: ${omittedChars} chars omitted beyond ${MAX_HANDOFF_CHARS}`
      : "complete";
    const header = objectiveAlreadyIncluded
      ? `Prompt handoff (sha256:${hash}, ${output.length} chars; ${truncationNote}; approved task already in the handoff, ${step.objective.length} duplicate chars omitted).`
      : `Prompt handoff (sha256:${hash}, ${output.length} chars; ${truncationNote}).`;
    return [
      header,
      "",
      bounded,
      ...(truncated ? ["", `[TRUNCATED: ${omittedChars} chars omitted beyond ${MAX_HANDOFF_CHARS}]`] : []),
      ...(objectiveAlreadyIncluded ? [] : ["", "---", `Task objective: ${step.objective}`]),
    ].join("\n");
  });

  const createAndSend = Effect.fn("product.createAndSend")(function* (
    record: ProductRunRecord,
    projectId: string | undefined,
    now: string,
    reasoning: string | undefined,
  ) {
    const session = yield* harness
      .createSession({
        model: {
          providerInstanceId: record.providerInstanceId,
          providerModelId: record.providerModelId,
          ...(reasoning !== undefined ? { reasoning } : {}),
        },
        ...(projectId !== undefined ? { projectId } : {}),
        worktreePath: record.worktreePath,
      })
      .pipe(Effect.mapError((error) => harnessError("create-session", error)));
    yield* store.saveRunState(
      withState(record, { harnessSessionId: session.sessionId, state: "accepted", updatedAt: now }),
    );
    yield* store.saveRunEvent(record.runId, sessionCreatedEvent(record, session.sessionId, now));
    yield* assertNotCancelled(record.planId);
    const sent = yield* harness
      .sendMessage({
        sessionId: session.sessionId,
        message: record.message,
        operationId: record.commandId,
      })
      .pipe(Effect.mapError((error) => harnessError("send-message", error)));
    if (!sent.accepted) {
      // The harness explicitly refused the message: delivery is provably
      // absent. This is a confirmed pre-delivery rejection, not an ambiguous
      // outcome — the caller records the terminal failure and releases the lease.
      return yield* Effect.fail({
        kind: "harness-failed",
        operation: "send-message",
        detail: "message was not accepted",
      } as const);
    }
    yield* store.saveRunEvent(record.runId, messageAcceptedEvent(record, session.sessionId, now));
    yield* store.saveRunState(
      withState(record, { harnessSessionId: session.sessionId, state: "running", updatedAt: now }),
    );
    return session.sessionId;
  });

  /**
   * When a linked run fails or is cancelled, record that provisional outcome on
   * the route ledger — but only if the route has no outcome yet, so a later
   * acceptance/rejection always wins. Best-effort: a ledger write never derails
   * run terminalization or blocks a decision.
   */
  const recordRouteTerminalOutcome = Effect.fn("product.recordRouteTerminalOutcome")(function* (
    record: ProductRunRecord,
    outcome: "failed" | "cancelled",
    now: string,
  ) {
    const plan = yield* store
      .loadPlan(record.planId)
      .pipe(Effect.catch(() => Effect.succeed(Option.none<StructuredPlan>())));
    if (Option.isNone(plan) || plan.value.routeRecordId === undefined) return;
    const runs = yield* store
      .listRunsByPlan(record.planId)
      .pipe(Effect.catch(() => Effect.succeed([] as ReadonlyArray<ProductRunRecord>)));
    const elapsed = Date.parse(now) - Date.parse(record.createdAt);
    yield* store
      .recordRouteOutcomeIfUnset(plan.value.routeRecordId, outcome, {
        agentCalls: runs.length,
        ...(Number.isFinite(elapsed) && elapsed >= 0 ? { latencyMs: elapsed } : {}),
      })
      .pipe(Effect.catch(() => Effect.void));
  });

  const terminalizeRun = Effect.fn("product.terminalizeRun")(function* (
    record: ProductRunRecord,
    state: "completed" | "failed" | "cancelled",
    now: string,
    detail: string | undefined,
    releaseLease = true,
  ) {
    const dispatch = yield* store
      .getDispatch(record.runId, record.stepId)
      .pipe(Effect.catch(() => Effect.succeed(Option.none<DispatchRecord>())));
    if (Option.isSome(dispatch)) {
      // Operator decisions cannot prove a silent provider has stopped writing.
      if (releaseLease) {
        yield* store
          .release(dispatch.value.leaseId, dispatch.value.leaseHeartbeatToken, now)
          .pipe(Effect.catch(() => Effect.void));
      }
      yield* store
        .markDispatchOutcome(record.runId, record.stepId, state, now, detail)
        .pipe(Effect.catch(() => Effect.void));
    }
    yield* store.saveRunEvent(record.runId, localTerminalEvent(record, state, now, detail));
    yield* store.saveRunState(
      withState(record, {
        state,
        terminalAt: now,
        updatedAt: now,
        ...(detail !== undefined ? { errorDetail: detail } : {}),
      }),
    );
    if (state === "failed" || state === "cancelled") {
      yield* recordRouteTerminalOutcome(record, state, now);
    }
  });

  const failRunAndRelease = Effect.fn("product.failRunAndRelease")(function* (
    record: ProductRunRecord,
    now: string,
    detail: string,
  ) {
    yield* terminalizeRun(record, "failed", now, detail);
  });

  // Release only on proven pre-delivery failure. A send error can occur after
  // the provider accepted the message; preserve the session and lease for recovery.
  const deliverOrFail = Effect.fn("product.deliverOrFail")(function* (
    record: ProductRunRecord,
    projectId: string | undefined,
    now: string,
    reasoning: string | undefined,
    timeoutMs = 120_000,
  ) {
    const outcome = yield* Effect.result(
      createAndSend(record, projectId, now, reasoning).pipe(
        Effect.timeout(timeoutMs),
        Effect.mapError((error): ProductRunError | ProductStoreFailure =>
          "_tag" in error && error._tag === "TimeoutError"
            ? {
                kind: "harness-failed",
                operation: "dispatch-timeout",
                detail: "provider dispatch timed out; delivery may need recovery",
              }
            : (error as ProductRunError | ProductStoreFailure),
        ),
      ),
    );
    if (Result.isSuccess(outcome)) {
      return outcome.success;
    }
    // createAndSend may have already recorded a session id (window 2); keep it
    // on the terminal record for auditability.
    const current = yield* store
      .loadRunState(record.runId, record.stepId)
      .pipe(Effect.catch(() => Effect.succeed(Option.none<ProductRunRecord>())));
    const latest = Option.isSome(current) ? current.value : record;
    if ("kind" in outcome.failure && outcome.failure.kind === "pipeline-cancelled") {
      yield* terminalizeRun(latest, "cancelled", now, "pipeline cancelled before delivery");
      return yield* Effect.fail(outcome.failure);
    }
    if (
      latest.harnessSessionId &&
      !(
        "detail" in outcome.failure &&
        (outcome.failure.detail === "message was not accepted" ||
          outcome.failure.detail === "message-not-accepted")
      )
    ) {
      yield* store.saveRunState(
        withState(latest, {
          state: "needs-recovery-decision",
          updatedAt: now,
          errorDetail: `delivery cannot be proven: ${describeError(outcome.failure)}`,
        }),
      );
      return yield* Effect.fail(outcome.failure);
    }
    const detail = `pre-delivery failure: ${describeError(outcome.failure)}`;
    yield* failRunAndRelease(latest, now, detail);
    return yield* Effect.fail(outcome.failure);
  });

  const persistSnapshotEvents = Effect.fn("product.persistSnapshotEvents")(function* (
    record: ProductRunRecord,
    snapshot: HarnessSessionSnapshot,
  ) {
    const sessionId = record.harnessSessionId ?? record.runId;
    for (const message of snapshot.messages) {
      if (message.role !== "assistant") continue;
      yield* store.saveRunEvent(record.runId, {
        kind: "assistant-message",
        id: `assistant:${message.id}`,
        at: message.at,
        sessionId,
        text: message.text,
      } satisfies NormalizedEvent);
    }
    for (const activity of snapshot.activities) {
      if (activity.tone === "approval") continue;
      if (activity.tone === "tool") {
        yield* store.saveRunEvent(record.runId, {
          kind: "tool-activity",
          id: `tool:${activity.id}`,
          at: activity.at,
          sessionId,
          summary: activity.summary,
        } satisfies NormalizedEvent);
        continue;
      }
      yield* store.saveRunEvent(record.runId, {
        kind: "activity",
        id: `activity:${activity.id}`,
        at: activity.at,
        sessionId,
        summary: activity.summary,
        tone: activity.tone,
      } satisfies NormalizedEvent);
    }
    if (snapshot.pendingQuestion) {
      yield* store.saveRunEvent(record.runId, {
        kind: "question",
        id: `question:${snapshot.pendingQuestion.requestId}`,
        at: snapshot.pendingQuestion.at,
        sessionId,
        requestId: snapshot.pendingQuestion.requestId,
        questions: snapshot.pendingQuestion.questions,
        prompt: snapshot.pendingQuestion.prompt,
      } satisfies NormalizedEvent);
    }
    if (snapshot.pendingPermission) {
      yield* store.saveRunEvent(record.runId, {
        kind: "permission-request",
        id: `permission:${snapshot.pendingPermission.requestId}`,
        at: snapshot.pendingPermission.at,
        sessionId,
        requestId: snapshot.pendingPermission.requestId,
        permission: snapshot.pendingPermission.permission,
        ...(snapshot.pendingPermission.justification !== undefined
          ? { justification: snapshot.pendingPermission.justification }
          : {}),
        options: snapshot.pendingPermission.options,
      } satisfies NormalizedEvent);
    }
  });

  const saveTerminal = Effect.fn("product.saveTerminal")(function* (
    record: ProductRunRecord,
    terminal: NonNullable<HarnessSessionSnapshot["latestTurn"]>,
  ) {
    const event = terminalEvent(record, terminal);
    // Preserve a legacy event id when snapshot and stream identify the same terminal receipt.
    const existing = (yield* store.listRunEvents(record.runId)).find(
      (entry) =>
        entry.kind === event.kind && entry.sessionId === event.sessionId && entry.at === event.at,
    );
    yield* store.saveRunEvent(record.runId, existing ? { ...event, id: existing.id } : event);
  });
  const recoverTerminalUsage = Effect.fn("product.recoverTerminalUsage")(function* (
    record: ProductRunRecord,
  ) {
    if (!record.harnessSessionId || !TERMINAL_RUN_STATES.has(record.state)) return;
    const snapshot = yield* harness
      .inspectSession(record.harnessSessionId, record.commandId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(snapshot) && snapshot.value.latestTurn?.usage !== undefined) {
      const outcome = yield* harness
        .inspectTerminalOutcome({
          sessionId: record.harnessSessionId,
          operationId: record.commandId,
          message: record.message,
        })
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(outcome) && outcome.value === snapshot.value.latestTurn.state)
        yield* saveTerminal(record, snapshot.value.latestTurn);
    }
  });
  const advanceFromSnapshot = Effect.fn("product.advanceFromSnapshot")(function* (
    record: ProductRunRecord,
    now: string,
  ) {
    const snapshot = yield* harness
      .inspectSession(record.harnessSessionId!, record.commandId)
      .pipe(Effect.mapError((error) => harnessError("inspect-session", error)));
    if (Option.isNone(snapshot)) {
      yield* store.saveRunState(
        withState(record, {
          state: "needs-recovery-decision",
          updatedAt: now,
          errorDetail: "the harness session disappeared",
        }),
      );
      return;
    }
    const current = snapshot.value;
    yield* persistSnapshotEvents(record, current);
    if (current.latestTurn) {
      const outcome = yield* harness
        .inspectTerminalOutcome({
          sessionId: record.harnessSessionId!,
          operationId: record.commandId,
          message: record.message,
        })
        .pipe(Effect.mapError((error) => harnessError("inspect-terminal-outcome", error)));
      if (Option.isNone(outcome) || outcome.value !== current.latestTurn.state) {
        yield* store.saveRunState(
          withState(record, {
            state: "needs-recovery-decision",
            updatedAt: now,
            errorDetail: "the terminal turn could not be linked to this operation",
          }),
        );
        return;
      }
      const terminal = current.latestTurn;
      const dispatch = yield* store.getDispatch(record.runId, record.stepId);
      yield* saveTerminal(record, terminal);
      yield* store.markDispatchOutcome(
        record.runId,
        record.stepId,
        terminal.state,
        now,
        terminal.error,
      );
      if (Option.isSome(dispatch)) {
        yield* store.release(dispatch.value.leaseId, dispatch.value.leaseHeartbeatToken, now);
      }
      yield* store.saveRunState(
        withState(record, { state: terminal.state, terminalAt: now, updatedAt: now }),
      );
      return;
    }
    if (current.pendingQuestion) {
      yield* store.saveRunState(
        withState(record, { state: "blocked-on-question", updatedAt: now }),
      );
      return;
    }
    if (current.pendingPermission) {
      yield* store.saveRunState(
        withState(record, { state: "blocked-on-permission", updatedAt: now }),
      );
      return;
    }
    if (
      current.session.state === "needs-recovery-decision" ||
      current.session.state === "completed" ||
      current.session.state === "failed" ||
      current.session.state === "cancelled"
    ) {
      yield* store.saveRunState(
        withState(record, {
          state: "needs-recovery-decision",
          updatedAt: now,
          errorDetail: "the terminal session has no receipt linked to this operation",
        }),
      );
      return;
    }
    yield* store.saveRunState(withState(record, { state: "running", updatedAt: now }));
  });

  const startRun: ProductRunShape["startRun"] = (input) =>
    lockRun({ runId: input.planId, stepId: input.stepId })(
      Effect.gen(function* () {
        yield* assertTargetsAndStructure(input.planId, input.stepId);
        const loaded = yield* loadApprovedStep(input.planId, input.stepId);
        yield* assertDependencies(input.planId, input.stepId, loaded.step.dependencies);
        const handoff = yield* composeHandoffMessage(loaded.plan, loaded.step);
        const { record } = yield* store.withDispatchLock(recordIntentAndLease(input, handoff));
        yield* deliverOrFail(
          record,
          input.projectId,
          input.now,
          loaded.step.target.reasoning,
          loaded.step.executionTimeoutMs,
        );
        const pipeline = yield* store.loadPipelineState(record.planId);
        if (Option.isSome(pipeline) && pipeline.value.state === "cancelled")
          yield* cancelRun({ runId: record.runId, stepId: record.stepId, now: input.now }).pipe(
            Effect.ignore,
          );
        const events = yield* store.listRunEvents(record.runId);
        const final = yield* store.loadRunState(record.runId, record.stepId);
        if (Option.isNone(final)) {
          return runSummary(record, events);
        }
        return runSummary(final.value, events);
      }),
    );

  const getRun: ProductRunShape["getRun"] = Effect.fn("ProductRun.getRun")(function* (key) {
    const record = yield* store.loadRunState(key.runId, key.stepId);
    if (Option.isNone(record)) return Option.none();
    yield* recoverTerminalUsage(record.value);
    const events = yield* store.listRunEvents(key.runId);
    return Option.some(runSummary(record.value, events));
  });

  const answerQuestion: ProductRunShape["answerQuestion"] = (input) =>
    lockRun(input)(
      Effect.gen(function* () {
        const record = yield* requireSession(input, store);
        yield* harness
          .answerQuestion({
            sessionId: record.harnessSessionId!,
            requestId: input.requestId,
            answers: input.answers,
          })
          .pipe(Effect.mapError((error) => harnessError("answer-question", error)));
        yield* store.saveRunState(withState(record, { state: "running" }));
      }),
    );

  const answerPermission: ProductRunShape["answerPermission"] = (input) =>
    lockRun(input)(
      Effect.gen(function* () {
        const record = yield* requireSession(input, store);
        yield* harness
          .answerPermissionRequest({
            sessionId: record.harnessSessionId!,
            requestId: input.requestId,
            decision: input.decision,
          })
          .pipe(Effect.mapError((error) => harnessError("answer-permission", error)));
        yield* store.saveRunState(withState(record, { state: "running" }));
      }),
    );

  const cancelRun: ProductRunShape["cancelRun"] = Effect.fn("ProductRun.cancelRun")(
    function* (input) {
      const record = yield* requireSession(input, store);
      // Record the operator's decision before asking the provider. Cancellation
      // is an operator fact, not a provider fact: if the provider never answers
      // the interrupt, the request must still be durable and visible rather
      // than disappearing with the unanswered call.
      yield* store.saveRunEvent(record.runId, {
        kind: "warning",
        id: `${CANCEL_REQUESTED_EVENT_ID}:${record.runId}:${record.stepId}`,
        at: input.now,
        sessionId: record.harnessSessionId ?? record.runId,
        message: CANCEL_REQUESTED_MESSAGE,
      });
      yield* harness
        .cancelOperation({
          sessionId: record.harnessSessionId!,
          operationId: record.commandId,
        })
        .pipe(Effect.mapError((error) => harnessError("cancel", error)));
    },
  );

  const forceTerminateRun: ProductRunShape["forceTerminateRun"] = (input) =>
    lockRun(input)(
      Effect.gen(function* () {
        if (!input.acknowledgeProviderMayBeLive) {
          return yield* Effect.fail({ kind: "operator-acknowledgement-required" } as const);
        }
        if (input.reason.trim().length === 0) {
          return yield* Effect.fail({ kind: "reason-required" } as const);
        }
        const stored = yield* store.loadRunState(input.runId, input.stepId);
        if (Option.isNone(stored)) {
          return yield* Effect.fail({
            kind: "run-not-found",
            runId: input.runId,
            stepId: input.stepId,
          } as const);
        }
        const record = stored.value;
        if (TERMINAL_RUN_STATES.has(record.state)) {
          return yield* Effect.fail({
            kind: "run-already-terminal",
            runId: input.runId,
            stepId: input.stepId,
            state: record.state,
          } as const);
        }
        const sessionId = record.harnessSessionId ?? record.runId;
        // Record the operator's decision first. Nothing is sent to the provider:
        // the run is being abandoned because the provider is silent, and a resend
        // would violate the duplicate-execution guarantee.
        yield* store.saveRunEvent(record.runId, {
          kind: "recovery-decision",
          id: `recovery:${record.runId}:${record.stepId}:force-${input.decision}`,
          at: input.now,
          sessionId,
          decision: input.decision === "cancelled" ? "cancel" : "fail",
          reason: `force-terminate: ${input.reason}`,
        } satisfies NormalizedEvent);
        yield* store.saveRunEvent(record.runId, {
          kind: "warning",
          id: `${FORCE_TERMINATE_EVENT_ID}:${record.runId}:${record.stepId}`,
          at: input.now,
          sessionId,
          message: FORCE_TERMINATE_MESSAGE,
        } satisfies NormalizedEvent);
        yield* terminalizeRun(
          record,
          input.decision,
          input.now,
          `operator force-terminated: ${input.reason}; provider stop unconfirmed, worktree remains locked`,
          false,
        );
      }),
    );

  const decideRecovery: ProductRunShape["decideRecovery"] = (input) =>
    lockRun(input)(
      Effect.gen(function* () {
        const stored = yield* store.loadRunState(input.runId, input.stepId);
        if (Option.isNone(stored)) {
          return yield* Effect.fail({
            kind: "run-not-found",
            runId: input.runId,
            stepId: input.stepId,
          } as const);
        }
        const record = stored.value;
        if (record.state !== "needs-recovery-decision") {
          return yield* Effect.fail({
            kind: "recovery-not-pending",
            runId: input.runId,
            stepId: input.stepId,
          } as const);
        }
        const sessionId = record.harnessSessionId ?? record.runId;
        yield* store.saveRunEvent(record.runId, {
          kind: "recovery-decision",
          id: `recovery:${record.runId}:${record.stepId}:${input.decision}`,
          at: input.now,
          sessionId,
          decision: input.decision,
          reason: input.reason,
        });
        switch (input.decision) {
          case "resume": {
            // The operator confirms the message was delivered. Record acceptance
            // so refreshRun no longer treats the delivery as ambiguous, and keep
            // the writer lease because the provider operation is live.
            yield* store.saveRunEvent(
              record.runId,
              messageAcceptedEvent(record, sessionId, input.now),
            );
            yield* store.saveRunState(
              withState(record, { state: "running", updatedAt: input.now }),
            );
            return;
          }
          case "fail":
            yield* terminalizeRun(
              record,
              "failed",
              input.now,
              `recovery decision: fail (${input.reason}); provider stop unconfirmed, worktree remains locked`,
              false,
            );
            return;
          case "complete":
            yield* terminalizeRun(
              record,
              "completed",
              input.now,
              `recovery decision: complete (${input.reason}); provider stop unconfirmed, worktree remains locked`,
              false,
            );
            return;
          case "cancel":
            yield* terminalizeRun(
              record,
              "cancelled",
              input.now,
              `recovery decision: cancel (${input.reason}); provider stop unconfirmed, worktree remains locked`,
              false,
            );
            return;
        }
      }),
    );

  const confirmProviderStop: ProductRunShape["confirmProviderStop"] = (input) =>
    lockRun(input)(
      Effect.gen(function* () {
        const stored = yield* store.loadRunState(input.runId, input.stepId);
        if (Option.isNone(stored)) {
          return yield* Effect.fail({
            kind: "run-not-found",
            runId: input.runId,
            stepId: input.stepId,
          } as const);
        }
        const record = stored.value;
        if (!TERMINAL_RUN_STATES.has(record.state) || !record.harnessSessionId) return false;
        const dispatch = yield* store.getDispatch(record.runId, record.stepId);
        if (Option.isNone(dispatch)) return false;
        const snapshot = yield* harness
          .inspectSession(record.harnessSessionId, record.commandId)
          .pipe(Effect.mapError((error) => harnessError("inspect-session", error)));
        if (Option.isNone(snapshot) || !snapshot.value.latestTurn) return false;
        const outcome = yield* harness
          .inspectTerminalOutcome({
            sessionId: record.harnessSessionId,
            operationId: record.commandId,
            message: record.message,
          })
          .pipe(Effect.mapError((error) => harnessError("inspect-terminal-outcome", error)));
        if (Option.isNone(outcome) || outcome.value !== snapshot.value.latestTurn.state)
          return false;
        const released = yield* store.release(
          dispatch.value.leaseId,
          dispatch.value.leaseHeartbeatToken,
          input.now,
        );
        if (!released.ok) return false;
        yield* store.saveRunEvent(record.runId, {
          kind: "warning",
          id: `provider-stop-confirmed:${record.runId}:${record.stepId}`,
          at: input.now,
          sessionId: record.harnessSessionId,
          message: "the provider reported a terminal turn; the worktree writer lock was released",
        } satisfies NormalizedEvent);
        yield* store.saveRunState(
          withState(record, {
            updatedAt: input.now,
            errorDetail: record.errorDetail?.replace(
              "provider stop unconfirmed, worktree remains locked",
              "provider stop confirmed, worktree unlocked",
            ),
          }),
        );
        return true;
      }),
    );

  const refreshRun: ProductRunShape["refreshRun"] = (input) =>
    lockRun(input)(
      Effect.gen(function* () {
        const stored = yield* store.loadRunState(input.runId, input.stepId);
        if (Option.isNone(stored)) {
          return yield* Effect.fail({
            kind: "run-not-found",
            runId: input.runId,
            stepId: input.stepId,
          } as const);
        }
        let record = stored.value;
        if (TERMINAL_RUN_STATES.has(record.state)) {
          yield* recoverTerminalUsage(record);
          const events = yield* store.listRunEvents(record.runId);
          return runSummary(record, events);
        }
        const plan = yield* store.loadPlan(record.planId);
        const step = Option.isSome(plan)
          ? plan.value.steps.find((entry) => entry.id === record.stepId)
          : undefined;
        const elapsed = Date.parse(input.now) - Date.parse(record.createdAt);
        const timeoutId = `execution-timeout:${record.commandId}`;
        if (
          record.harnessSessionId &&
          step?.executionTimeoutMs !== undefined &&
          elapsed >= step.executionTimeoutMs
        ) {
          const events = yield* store.listRunEvents(record.runId);
          if (!events.some((event) => event.id === timeoutId)) {
            yield* store.saveRunEvent(record.runId, {
              kind: "warning",
              id: timeoutId,
              at: input.now,
              sessionId: record.harnessSessionId,
              message:
                "execution time limit reached; cancellation requested, provider stop awaits confirmation",
            });
            yield* harness
              .cancelOperation({
                sessionId: record.harnessSessionId,
                operationId: record.commandId,
              })
              .pipe(Effect.timeoutOption(5_000), Effect.ignore);
          }
        }

        if (!record.harnessSessionId) {
          const pipeline = yield* store.loadPipelineState(record.planId);
          if (Option.isSome(pipeline) && pipeline.value.state === "cancelled") {
            yield* terminalizeRun(
              record,
              "cancelled",
              input.now,
              "pipeline cancelled before delivery",
            );
            return runSummary(
              withState(record, {
                state: "cancelled",
                updatedAt: input.now,
                terminalAt: input.now,
              }),
              yield* store.listRunEvents(record.runId),
            );
          }
          const reloaded = yield* Effect.result(loadApprovedStep(record.planId, record.stepId));
          const reasoning = Result.isSuccess(reloaded)
            ? reloaded.success.step.target.reasoning
            : undefined;
          yield* Effect.result(
            deliverOrFail(record, record.projectId, input.now, reasoning, step?.executionTimeoutMs),
          );
          const after = yield* store.loadRunState(record.runId, record.stepId);
          if (Option.isSome(after)) record = after.value;
          const events = yield* store.listRunEvents(record.runId);
          return runSummary(record, events);
        }

        // Restart window 3: T3 may have accepted while the product did not record
        // acceptance. Inspect the same session and never resend a delivered turn.
        const acceptedRecorded = yield* store.listRunEvents(record.runId);
        const hasAccepted = acceptedRecorded.some(
          (event) => event.kind === "message-accepted" && event.operationId === record.commandId,
        );
        if (!hasAccepted) {
          const delivery = yield* harness
            .inspectDelivery({
              sessionId: record.harnessSessionId!,
              operationId: record.commandId,
              message: record.message,
            })
            .pipe(Effect.mapError((error) => harnessError("inspect-delivery", error)));
          if (delivery === "unknown") {
            yield* store.saveRunState(
              withState(record, {
                state: "needs-recovery-decision",
                updatedAt: input.now,
                errorDetail: "delivery cannot be proven",
              }),
            );
          } else if (delivery === "delivered") {
            yield* store.saveRunEvent(
              record.runId,
              messageAcceptedEvent(record, record.harnessSessionId!, input.now),
            );
          } else {
            // Proven absent: exactly one resend is allowed. A refusal or harness
            // send error here is a confirmed pre-delivery rejection — record the
            // terminal failure and release the lease instead of retrying forever.
            const pipeline = yield* store.loadPipelineState(record.planId);
            if (Option.isSome(pipeline) && pipeline.value.state === "cancelled") {
              yield* terminalizeRun(
                record,
                "cancelled",
                input.now,
                "pipeline cancelled before delivery",
              );
              return runSummary(
                withState(record, {
                  state: "cancelled",
                  updatedAt: input.now,
                  terminalAt: input.now,
                }),
                yield* store.listRunEvents(record.runId),
              );
            }
            const resend = yield* Effect.result(
              harness
                .sendMessage({
                  sessionId: record.harnessSessionId!,
                  message: record.message,
                  operationId: record.commandId,
                })
                .pipe(Effect.mapError((error) => harnessError("send-message", error))),
            );
            if (Result.isFailure(resend)) {
              yield* store.saveRunState(
                withState(record, {
                  state: "needs-recovery-decision",
                  updatedAt: input.now,
                  errorDetail: `delivery cannot be proven on resend: ${describeError(resend.failure)}`,
                }),
              );
              const after = yield* store.loadRunState(record.runId, record.stepId);
              return runSummary(
                Option.isSome(after) ? after.value : record,
                yield* store.listRunEvents(record.runId),
              );
            }
            if (!resend.success.accepted) {
              yield* failRunAndRelease(record, input.now, "message was not accepted on resend");
              const after = yield* store.loadRunState(record.runId, record.stepId);
              return runSummary(
                Option.isSome(after) ? after.value : record,
                yield* store.listRunEvents(record.runId),
              );
            }
            yield* store.saveRunEvent(
              record.runId,
              messageAcceptedEvent(record, record.harnessSessionId!, input.now),
            );
            yield* store.saveRunState(
              withState(record, { state: "running", updatedAt: input.now }),
            );
          }
          const events = yield* store.listRunEvents(record.runId);
          const current = yield* store.loadRunState(record.runId, record.stepId);
          return runSummary(Option.isSome(current) ? current.value : record, events);
        }

        yield* advanceFromSnapshot(record, input.now);
        const events = yield* store.listRunEvents(record.runId);
        const current = yield* store.loadRunState(record.runId, record.stepId);
        return runSummary(Option.isSome(current) ? current.value : record, events);
      }),
    );

  const reconcile: ProductRunShape["reconcile"] = Effect.fn("ProductRun.reconcile")(
    function* (now) {
      const inFlight = yield* store.listInFlightRuns();
      const entries: Array<{
        readonly runId: string;
        readonly stepId: string;
        readonly state: ProductRunState;
      }> = [];
      for (const run of inFlight) {
        const outcome = yield* Effect.result(
          refreshRun({ runId: run.runId, stepId: run.stepId, now }),
        );
        if (Result.isSuccess(outcome)) {
          entries.push({
            runId: outcome.success.run.runId,
            stepId: outcome.success.run.stepId,
            state: outcome.success.run.state,
          });
        } else {
          // refreshRun recorded a durable terminal state for the failure; report
          // the current persisted state rather than the stale in-flight one.
          const current = yield* store
            .loadRunState(run.runId, run.stepId)
            .pipe(Effect.catch(() => Effect.succeed(Option.none<ProductRunRecord>())));
          entries.push({
            runId: run.runId,
            stepId: run.stepId,
            state: Option.isSome(current) ? current.value.state : run.state,
          });
        }
      }
      return entries;
    },
  );

  return {
    startRun,
    getRun,
    answerQuestion,
    answerPermission,
    cancelRun,
    forceTerminateRun,
    decideRecovery,
    confirmProviderStop,
    refreshRun,
    reconcile,
  };
});

const requireSession = Effect.fn("ProductRun.requireSession")(function* (
  input: RunKey,
  store: ProductStore["Service"],
) {
  const record = yield* store.loadRunState(input.runId, input.stepId);
  if (Option.isNone(record)) {
    return yield* Effect.fail({
      kind: "run-not-found",
      runId: input.runId,
      stepId: input.stepId,
    } as const);
  }
  if (!record.value.harnessSessionId) {
    return yield* Effect.fail({
      kind: "run-not-found",
      runId: input.runId,
      stepId: input.stepId,
    } as const);
  }
  return record.value;
});

export const ProductRunLive = Layer.effect(ProductRun, makeProductRun);
