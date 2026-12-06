// Existing fork code: retain new checker style advice during the upstream API migration.
// @effect-diagnostics catchToOrElseSucceed:warning effectSucceedWithUndefined:warning preferSucceedSomeOrNone:warning
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ProductStore, TERMINAL_RUN_STATES } from "@review-workspace-next/product-store";
import type { ProductRunRecord, ProductStoreFailure } from "@review-workspace-next/product-store";
import type { AppAffordabilityRequestWire } from "@review-workspace-next/product-store/http";
import {
  computePlanFingerprint,
  hashText,
  canonicalPath,
  canonicalStringify,
} from "@review-workspace-next/product-domain";
import type {
  AffordabilityBucket,
  AffordabilityMeasurement,
  StructuredPlan,
} from "@review-workspace-next/product-domain";
import type { NormalizedEvent, NormalizedUsage } from "@review-workspace-next/harness";
import { Verification } from "./verification.ts";

export class CaptureError extends Schema.TaggedError<CaptureError>()("CaptureError", {
  detail: Schema.String,
}) {}

type TerminalEvent = Extract<NormalizedEvent, { kind: "completed" | "failed" | "cancelled" }>;
const isTerminal = (event: NormalizedEvent): event is TerminalEvent =>
  event.kind === "completed" || event.kind === "failed" || event.kind === "cancelled";
const writer = (step: StructuredPlan["steps"][number]) =>
  step.roles.includes("implementer") || step.target.agentProfile === "implementer";

const numericUsageFields = [
  "inputTokens",
  "outputTokens",
  "reasoningTokens",
  "cachedInputTokens",
  "cacheCreationTokens",
  "totalCostUsd",
] as const;
const sumReported = (
  entries: ReadonlyArray<NormalizedUsage | undefined>,
  field: (typeof numericUsageFields)[number],
): number | null => {
  if (!entries.length) return null;
  let total = 0;
  for (const entry of entries) {
    const value = entry?.[field];
    if (
      value === undefined ||
      !Number.isFinite(value) ||
      value < 0 ||
      (field !== "totalCostUsd" && !Number.isSafeInteger(value))
    )
      return null;
    total += value;
  }
  return Number.isFinite(total) && (field === "totalCostUsd" || Number.isSafeInteger(total))
    ? total
    : null;
};

/** Captures existing receipts and current review truth; never dispatches models or runs checks. */
export const captureAppAffordabilityMeasurement = Effect.fn(
  "product.captureAppAffordabilityMeasurement",
)(function* (
  input: typeof AppAffordabilityRequestWire.Type,
  recordId: string,
  now: string,
): Effect.fn.Return<
  AffordabilityMeasurement,
  CaptureError | ProductStoreFailure,
  ProductStore | Verification
> {
  const store = yield* ProductStore;
  const verification = yield* Verification;
  const plans = new Map<string, StructuredPlan>();
  for (const planId of yield* store.listPlanIds()) {
    const plan = yield* store.loadPlan(planId);
    if (Option.isSome(plan)) plans.set(planId, plan.value);
  }
  if (!input.planIds.length)
    return yield* new CaptureError({ detail: "At least one recorded plan is required." });
  const roots = new Map<string, StructuredPlan>();
  for (const planId of new Set(input.planIds)) {
    let plan = plans.get(planId);
    if (!plan) return yield* new CaptureError({ detail: "A selected plan is not recorded." });
    const visited = new Set<string>();
    while (plan.parentRunId !== undefined) {
      if (visited.has(plan.planId))
        return yield* new CaptureError({ detail: "Correction ancestry contains a cycle." });
      visited.add(plan.planId);
      const parent = plans.get(plan.parentRunId);
      if (!parent)
        return yield* new CaptureError({
          detail: "Correction ancestry is missing a recorded parent.",
        });
      plan = parent;
    }
    roots.set(plan.planId, plan);
  }
  const root = [...roots.values()].sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.planId.localeCompare(right.planId),
  )[0]!;
  const taskFingerprint = hashText(root.objective);
  if ([...roots.values()].some((plan) => hashText(plan.objective) !== taskFingerprint)) {
    return yield* new CaptureError({ detail: "Selected plans do not describe the same task." });
  }
  if (input.taskFingerprint !== undefined && input.taskFingerprint !== taskFingerprint) {
    return yield* new CaptureError({
      detail: "Task fingerprint differs from the recorded root task.",
    });
  }
  const included = new Map(roots);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const plan of plans.values()) {
      if (
        !included.has(plan.planId) &&
        plan.parentRunId !== undefined &&
        included.has(plan.parentRunId)
      ) {
        included.set(plan.planId, plan);
        expanded = true;
      }
    }
    if (included.size > 100)
      return yield* new CaptureError({ detail: "A capture is limited to 100 related plans." });
  }
  const confounders: string[] = [];
  const note = (reason: string) => {
    if (confounders.includes(reason)) return;
    if (confounders.length < 31) confounders.push(reason);
    else if (confounders.length === 31)
      confounders.push(
        "Additional incomplete or confounded evidence was omitted from this bounded report.",
      );
  };
  if (!input.includesAllWork)
    note(
      "The operator has not confirmed that all work, retries and external model calls are included.",
    );
  if (roots.size > 1)
    note(
      "Multiple independent attempts are included; their final accepted outcome cannot be unambiguously linked by correction ancestry.",
    );

  const checkIds = new Set<string>();
  for (const plan of included.values())
    for (const step of plan.steps) {
      for (const id of [...(step.requiredChecks ?? []), ...(step.advisoryChecks ?? [])])
        checkIds.add(id);
    }
  const definitions: Array<{ checkId: string; definitionHash: string | null }> = [];
  for (const checkId of [...checkIds].sort()) {
    const definition = yield* store.loadCheckDefinition(checkId);
    if (Option.isNone(definition))
      note("A completion check has no current server-owned definition.");
    definitions.push({
      checkId,
      definitionHash: Option.isSome(definition) ? definition.value.definitionHash : null,
    });
  }
  if (!definitions.length) note("No server-owned completion checks were configured.");
  const completionChecksFingerprint = hashText(canonicalStringify(definitions));
  if (
    input.completionChecksFingerprint !== undefined &&
    input.completionChecksFingerprint !== completionChecksFingerprint
  ) {
    return yield* new CaptureError({
      detail: "Completion-check fingerprint differs from current server-owned definitions.",
    });
  }
  const rootWriters = root.steps.filter(writer);
  const rootOthers = root.steps.filter((step) => !writer(step));
  const workflow =
    rootWriters.length === 1 && rootOthers.length === 0
      ? "direct"
      : rootWriters.length === 1 &&
          rootOthers.length === 1 &&
          rootOthers[0]?.target.agentProfile === "prompt-creator"
        ? "manual-parity"
        : "additional-review";
  if (input.workflow !== workflow)
    note("The requested workflow differs from the recorded root plan's model steps.");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.startingGitRef))
    note("Starting Git identity is not an exact commit hash.");

  const payments = new Map<string, "subscription" | "api">();
  for (const entry of input.paymentModes) {
    if (payments.has(entry.providerInstanceId))
      return yield* new CaptureError({
        detail: "Each provider payment mode must be specified once.",
      });
    payments.set(entry.providerInstanceId, entry.paymentMode);
  }
  const grouped = new Map<
    string,
    { bucket: AffordabilityBucket; usage: Array<NormalizedUsage | undefined> }
  >();
  const runRows = new Map<string, ProductRunRecord>();
  const seenReceipts = new Set<string>();
  const sessionOwners = new Map<string, string>();
  let turns = 0;
  let retries = Math.max(0, roots.size - 1);
  let corrections = 0;
  let failedTurns = 0;
  const timestamps: number[] = [];
  for (const plan of included.values()) {
    if ((yield* store.listConversationsByPlan(plan.planId)).length)
      note("Coordinator planning consumed unmeasured usage outside the plan's run receipts.");
    if (plan.parentRunId !== undefined) {
      const parent = included.get(plan.parentRunId);
      if (!parent?.steps.some((step) => step.id === plan.parentStepId))
        note("A correction has no exact recorded parent step.");
    }
    const runs = yield* store.listRunsByPlan(plan.planId);
    const events = yield* store.listRunEvents(plan.planId);
    const knownSessions = new Set(
      runs.map((run) => run.harnessSessionId).filter((id) => id !== undefined),
    );
    if (events.some((event) => isTerminal(event) && !knownSessions.has(event.sessionId)))
      note("Terminal usage from an unassigned session cannot be attributed to a provider bucket.");
    for (const step of plan.steps)
      if (!runs.some((run) => run.stepId === step.id))
        note("A related plan contains a step with no recorded execution.");
    for (const run of runs) {
      const step = plan.steps.find((entry) => entry.id === run.stepId);
      runRows.set(canonicalStringify([plan.planId, run.stepId]), run);
      if (
        !step ||
        run.providerInstanceId !== step.target.providerInstanceId ||
        run.providerModelId !== step.target.providerModelId ||
        run.planFingerprint !== computePlanFingerprint(plan)
      ) {
        note("A recorded run does not match its pinned plan target.");
      }
      if (run.reasoningEffort !== step?.target.reasoning)
        note("Recorded effort does not match the pinned target or was not captured.");
      if (!run.reasoningEffort) note("A run did not pin and record an explicit effort setting.");
      if (!run.providerVersion) note("A provider runtime version was not captured at dispatch.");
      if (!TERMINAL_RUN_STATES.has(run.state))
        note("A related run is still unresolved; its eventual usage is unknown.");
      if (roots.has(plan.planId)) {
        if (run.baselineRef !== input.startingGitRef)
          note("A root run's recorded Git baseline differs or is unknown.");
        if (run.baselineClean !== true)
          note("A root run did not record a clean starting Git state.");
      }
      if (!run.harnessSessionId)
        note("A run has no recorded provider session for usage attribution.");
      const paymentMode = payments.get(run.providerInstanceId);
      if (!paymentMode)
        note("A provider's subscription/API accounting mode has not been specified.");
      const key = canonicalStringify([
        run.providerInstanceId,
        run.providerModelId,
        run.reasoningEffort ?? null,
        paymentMode ?? "subscription",
      ]);
      let group = grouped.get(key);
      if (!group) {
        if (grouped.size >= 32)
          return yield* new CaptureError({
            detail: "A capture is limited to 32 provider/model/effort buckets.",
          });
        group = {
          bucket: {
            providerInstanceId: run.providerInstanceId,
            providerModelId: run.providerModelId,
            providerVersion: run.providerVersion ?? null,
            effort: run.reasoningEffort ?? null,
            paymentMode: paymentMode ?? "subscription",
            quotaUnit: null,
            usage: {
              inputTokens: null,
              outputTokens: null,
              reasoningTokens: null,
              cachedInputTokens: null,
              cacheCreationTokens: null,
              totalTokens: null,
              costUsd: null,
              quotaUnits: null,
            },
          },
          usage: [],
        };
        grouped.set(key, group);
      } else if (group.bucket.providerVersion !== (run.providerVersion ?? null)) {
        group.bucket = { ...group.bucket, providerVersion: null };
        note("Provider runtime versions changed during the measured task.");
      }
      const sessionKey = canonicalStringify([run.providerInstanceId, run.harnessSessionId]);
      const owner = canonicalStringify([plan.planId, run.stepId]);
      if (
        run.harnessSessionId !== undefined &&
        sessionOwners.has(sessionKey) &&
        sessionOwners.get(sessionKey) !== owner
      ) {
        note("Multiple run steps share a provider session; per-turn attribution is ambiguous.");
      }
      sessionOwners.set(sessionKey, owner);
      const matching = events.filter((event) => event.sessionId === run.harnessSessionId);
      const terminals = matching.filter(isTerminal).filter((event) => {
        const receiptKey = canonicalStringify([run.providerInstanceId, event.sessionId, event.id]);
        if (seenReceipts.has(receiptKey)) return false;
        seenReceipts.add(receiptKey);
        return true;
      });
      if (!terminals.length) {
        note("A run has no attributable terminal usage receipt.");
        group.usage.push(undefined);
      }
      const acceptedTurns = new Set(
        matching.filter((event) => event.kind === "message-accepted").map((event) => event.id),
      ).size;
      const measuredTurns = Math.max(terminals.length, acceptedTurns);
      turns += measuredTurns;
      if (plan.parentRunId !== undefined) corrections += measuredTurns;
      retries += Math.max(0, measuredTurns - 1);
      if (acceptedTurns > terminals.length) {
        note("Delivered turns are missing terminal receipts.");
        group.usage.push(undefined);
      }
      for (const event of terminals) {
        group.usage.push(event.usage);
        if (event.kind === "failed") failedTurns++;
        if (
          event.usage?.status !== "complete" ||
          event.usage.inputTokens === undefined ||
          event.usage.outputTokens === undefined
        )
          note("Some terminal usage is missing or partial, including failed or cancelled turns.");
        if (event.usage?.hasSubagents === true)
          note("Subagent consumption is outside the reported main-agent usage.");
      }
      for (const at of [run.createdAt, run.terminalAt]) {
        const timestamp = at === undefined ? Number.NaN : Date.parse(at);
        if (Number.isFinite(timestamp)) timestamps.push(timestamp);
        else note("A run has incomplete elapsed-time evidence.");
      }
    }
  }
  const buckets = [...grouped.values()].map(({ bucket, usage }) => {
    const inputTokens = sumReported(usage, "inputTokens");
    const outputTokens = sumReported(usage, "outputTokens");
    const costUsd = sumReported(usage, "totalCostUsd");
    if (inputTokens === null || outputTokens === null)
      note("A provider bucket has incomplete or invalid token totals.");
    if (bucket.paymentMode === "api" && costUsd === null)
      note("An API provider has incomplete reported spend.");
    return {
      ...bucket,
      usage: {
        inputTokens,
        outputTokens,
        reasoningTokens: sumReported(usage, "reasoningTokens"),
        cachedInputTokens: sumReported(usage, "cachedInputTokens"),
        cacheCreationTokens: sumReported(usage, "cacheCreationTokens"),
        // The normalized boundary defines input/output as inclusive; cache/reasoning are subsets.
        totalTokens:
          inputTokens === null ||
          outputTokens === null ||
          !Number.isSafeInteger(inputTokens + outputTokens)
            ? null
            : inputTokens + outputTokens,
        costUsd: bucket.paymentMode === "api" ? costUsd : null,
        quotaUnits: null,
      },
    };
  });

  let accepted = true;
  let leafWriters = 0;
  for (const plan of included.values())
    for (const step of plan.steps.filter(writer)) {
      if (
        [...included.values()].some(
          (child) => child.parentRunId === plan.planId && child.parentStepId === step.id,
        )
      )
        continue;
      leafWriters++;
      const run = runRows.get(canonicalStringify([plan.planId, step.id]));
      if (!run || run.state !== "completed") {
        accepted = false;
        continue;
      }
      const decision = yield* store.loadAcceptance(run.runId, run.stepId);
      const evidence = yield* verification
        .latestEvidence(run.runId, run.stepId)
        .pipe(Effect.catch(() => Effect.succeed(Option.none())));
      const fingerprint = yield* verification
        .currentFingerprint(run.runId, run.stepId)
        .pipe(Effect.catch(() => Effect.succeed(undefined)));
      const gate = yield* verification
        .canAccept({ runId: run.runId, stepId: run.stepId, now })
        .pipe(Effect.catch(() => Effect.succeed({ allowed: false, reasons: [] })));
      if (
        Option.isNone(decision) ||
        !decision.value.accepted ||
        decision.value.runId !== run.runId ||
        decision.value.stepId !== run.stepId ||
        decision.value.planId !== plan.planId ||
        fingerprint === undefined ||
        decision.value.diffFingerprint !== fingerprint ||
        Option.isNone(evidence) ||
        evidence.value.runId !== run.runId ||
        evidence.value.stepId !== run.stepId ||
        evidence.value.diffFingerprint !== fingerprint ||
        evidence.value.sessionId !== run.harnessSessionId ||
        evidence.value.providerInstanceId !== run.providerInstanceId ||
        evidence.value.providerModelId !== run.providerModelId ||
        canonicalPath(evidence.value.worktreePath) !== canonicalPath(run.worktreePath) ||
        !gate.allowed
      )
        accepted = false;
    }
  if (!leafWriters) {
    accepted = false;
    note("No final writer step establishes an accepted coding outcome.");
  }
  if (!accepted)
    note(
      "Final writer steps lack exact human acceptance bound to current Git evidence and trusted checks.",
    );
  if (input.regressions === null)
    note("The operator has not assessed regressions against the manual outcome.");
  const measurement: AffordabilityMeasurement = {
    recordId,
    comparisonId: input.comparisonId,
    taskCategory: input.taskCategory,
    mode: "app",
    source: "app-recorded",
    taskFingerprint,
    startingGitRef: input.startingGitRef,
    completionChecksFingerprint,
    workflow,
    coverage: confounders.length ? "partial" : "complete",
    confounders,
    planIds: [...included.keys()],
    quality: { accepted, regressions: input.regressions },
    counts: { turns, retries, corrections, failedTurns },
    buckets,
    elapsedMs:
      timestamps.length && !confounders.includes("A run has incomplete elapsed-time evidence.")
        ? Math.max(...timestamps) - Math.min(...timestamps)
        : null,
    operatorMinutes: input.operatorMinutes,
    recordedAt: now,
  };
  return measurement;
});
