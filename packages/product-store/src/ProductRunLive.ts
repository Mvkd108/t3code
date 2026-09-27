/**
 * ProductRunLive: the production dispatch execution service over
 * `ProductStore` and the provider-neutral `Harness` contract.
 *
 * startRun validates the stored approved plan (approval, fingerprint, current
 * catalogue, dependencies), acquires the durable writer lease, records the
 * dispatch intent, creates the harness session, and sends the exact approved
 * message with a stable operation identity. refreshRun reconciles the durable
 * run state against the harness session after a restart and releases the lease
 * only on a proven terminal state.
 */

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import {
  DEFAULT_AGENT_PROFILES,
  canonicalPath,
  computePlanFingerprint,
  hashText,
  validatePlan,
  validatePlanTargetsAgainstCatalogue,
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
  return { run, events };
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
      return { kind: "completed", id: `completed:${terminal.turnId}`, at: terminal.at, sessionId };
    case "failed":
      return {
        kind: "failed",
        id: `failed:${terminal.turnId}`,
        at: terminal.at,
        sessionId,
        error: terminal.error ?? "provider turn failed",
      };
    case "cancelled":
      return {
        kind: "cancelled",
        id: `cancelled:${terminal.turnId}`,
        at: terminal.at,
        sessionId,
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
      if (Option.isNone(run) || !TERMINAL_RUN_STATES.has(run.value.state)) {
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
    if (policy.mode === "project-workspace") {
      // Non-writer session: the project root, no worktree created.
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
    const budget = yield* store
      .evaluatePlanBudget(plan.planId)
      .pipe(Effect.catch(() => Effect.succeed({ exceeded: false, reasons: [] as Array<string> })));
    if (budget.exceeded) {
      return yield* Effect.fail({
        kind: "budget-exceeded",
        planId: plan.planId,
        reasons: budget.reasons,
      } as const);
    }
    const { worktreePath } = yield* resolveWorktree(input.planId, input.stepId, input.projectId);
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
    yield* store.recordDispatch({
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
    });
    const record: ProductRunRecord = {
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
    yield* store.saveRunState(record);
    return { record, message };
  });

  const loadPromptOutput = Effect.fn("product.loadPromptOutput")(function* (runId: string) {
    const events = yield* store.listRunEvents(runId);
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
    const promptStep = plan.steps.find(
      (candidate) =>
        (candidate.roles.includes("prompt-creator") || candidate.roles.includes("prompter")) &&
        step.dependencies.includes(candidate.id),
    );
    if (!promptStep) return undefined;
    const promptRun = yield* store.loadRunState(plan.planId, promptStep.id);
    const output = Option.isSome(promptRun)
      ? yield* loadPromptOutput(promptRun.value.runId)
      : undefined;
    if (output === undefined) {
      return yield* Effect.fail({
        kind: "harness-failed",
        operation: "prompt-handoff",
        detail: `the prompter step ${promptStep.id} produced no durable output`,
      } as const);
    }
    const bounded = output.slice(0, MAX_HANDOFF_CHARS);
    const hash = hashText(output).slice(0, 16);
    return [
      `Prompt handoff (sha256:${hash}, ${output.length} chars; omitted beyond ${MAX_HANDOFF_CHARS}).`,
      "",
      bounded,
      "",
      "---",
      `Task objective: ${step.objective}`,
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

  // Create the harness session and send the exact approved message, converting
  // any pre-delivery failure (session creation, confirmed rejection, or a
  // harness send error) into a durable terminal failure that releases the
  // lease. Ambiguous delivery is never decided here — only delivery that is
  // provably absent becomes a terminal failure.
  const deliverOrFail = Effect.fn("product.deliverOrFail")(function* (
    record: ProductRunRecord,
    projectId: string | undefined,
    now: string,
    reasoning: string | undefined,
  ) {
    const outcome = yield* Effect.result(createAndSend(record, projectId, now, reasoning));
    if (Result.isSuccess(outcome)) {
      return outcome.success;
    }
    // createAndSend may have already recorded a session id (window 2); keep it
    // on the terminal record for auditability.
    const current = yield* store
      .loadRunState(record.runId, record.stepId)
      .pipe(Effect.catch(() => Effect.succeed(Option.none<ProductRunRecord>())));
    const latest = Option.isSome(current) ? current.value : record;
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

  const advanceFromSnapshot = Effect.fn("product.advanceFromSnapshot")(function* (
    record: ProductRunRecord,
    now: string,
  ) {
    const snapshot = yield* harness
      .inspectSession(record.harnessSessionId!)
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
      const terminal = current.latestTurn;
      const dispatch = yield* store.getDispatch(record.runId, record.stepId);
      yield* store.saveRunEvent(record.runId, terminalEvent(record, terminal));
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
    yield* store.saveRunState(withState(record, { state: "running", updatedAt: now }));
  });

  const startRun: ProductRunShape["startRun"] = (input) =>
    Effect.gen(function* () {
      yield* assertTargetsAndStructure(input.planId, input.stepId);
      const loaded = yield* loadApprovedStep(input.planId, input.stepId);
      yield* assertDependencies(input.planId, input.stepId, loaded.step.dependencies);
      const handoff = yield* composeHandoffMessage(loaded.plan, loaded.step);
      const { record } = yield* recordIntentAndLease(input, handoff);
      yield* deliverOrFail(record, input.projectId, input.now, loaded.step.target.reasoning);
      const events = yield* store.listRunEvents(record.runId);
      const final = yield* store.loadRunState(record.runId, record.stepId);
      if (Option.isNone(final)) {
        return runSummary(record, events);
      }
      return runSummary(final.value, events);
    });

  const getRun: ProductRunShape["getRun"] = (key) =>
    Effect.gen(function* () {
      const record = yield* store.loadRunState(key.runId, key.stepId);
      if (Option.isNone(record)) return Option.none();
      const events = yield* store.listRunEvents(key.runId);
      return Option.some(runSummary(record.value, events));
    });

  const answerQuestion: ProductRunShape["answerQuestion"] = (input) =>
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
    });

  const answerPermission: ProductRunShape["answerPermission"] = (input) =>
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
    });

  const cancelRun: ProductRunShape["cancelRun"] = (input) =>
    Effect.gen(function* () {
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
      // The interrupt lands asynchronously; refreshRun records the terminal
      // state and releases the lease once the turn is provably interrupted. A
      // provider that never acknowledges leaves the run non-terminal on
      // purpose — the product cannot prove the agent stopped — so the recorded
      // request above is what tells the operator their cancel went unanswered.
    });

  const forceTerminateRun: ProductRunShape["forceTerminateRun"] = (input) =>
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
    });

  const decideRecovery: ProductRunShape["decideRecovery"] = (input) =>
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
          yield* store.saveRunState(withState(record, { state: "running", updatedAt: input.now }));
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
    });

  const confirmProviderStop: ProductRunShape["confirmProviderStop"] = (input) =>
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
        .inspectSession(record.harnessSessionId)
        .pipe(Effect.mapError((error) => harnessError("inspect-session", error)));
      if (Option.isNone(snapshot) || !snapshot.value.latestTurn) return false;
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
    });

  const refreshRun: ProductRunShape["refreshRun"] = (input) =>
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
        const events = yield* store.listRunEvents(record.runId);
        return runSummary(record, events);
      }

      if (!record.harnessSessionId) {
        // Restart window 1/2: intent committed, T3 never contacted. Delivery is
        // proven absent by construction, so one send is allowed. A pre-delivery
        // failure becomes a durable terminal failure that releases the lease —
        // it never lingers as an in-flight dispatch. Reasoning effort is
        // re-derived from the immutable stored plan so a resumed dispatch uses
        // the exact effort the operator approved.
        const reloaded = yield* Effect.result(loadApprovedStep(record.planId, record.stepId));
        const reasoning = Result.isSuccess(reloaded)
          ? reloaded.success.step.target.reasoning
          : undefined;
        yield* Effect.result(deliverOrFail(record, record.projectId, input.now, reasoning));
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
            const detail = `confirmed rejection on resend: ${describeError(resend.failure)}`;
            yield* failRunAndRelease(record, input.now, detail);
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
          yield* store.saveRunState(withState(record, { state: "running", updatedAt: input.now }));
        }
        const events = yield* store.listRunEvents(record.runId);
        const current = yield* store.loadRunState(record.runId, record.stepId);
        return runSummary(Option.isSome(current) ? current.value : record, events);
      }

      yield* advanceFromSnapshot(record, input.now);
      const events = yield* store.listRunEvents(record.runId);
      const current = yield* store.loadRunState(record.runId, record.stepId);
      return runSummary(Option.isSome(current) ? current.value : record, events);
    });

  const reconcile: ProductRunShape["reconcile"] = (now) =>
    Effect.gen(function* () {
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
    });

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

function requireSession(
  input: RunKey,
  store: ProductStore["Service"],
): Effect.Effect<ProductRunRecord, ProductRunError | ProductStoreFailure, never> {
  return Effect.gen(function* () {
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
}

export const ProductRunLive = Layer.effect(ProductRun, makeProductRun);
