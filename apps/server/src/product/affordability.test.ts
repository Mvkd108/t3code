import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { ProductStore, ProductStoreLive } from "@review-workspace-next/product-store";
import type { ProductRunRecord } from "@review-workspace-next/product-store";
import type { AppAffordabilityRequestWire } from "@review-workspace-next/product-store/http";
import {
  computeDefinitionHash,
  computePlanFingerprint,
  hashText,
} from "@review-workspace-next/product-domain";
import type {
  StructuredPlan,
  TrustedCheckConfig,
  VerificationEvidence,
} from "@review-workspace-next/product-domain";
import type { NormalizedUsage } from "@review-workspace-next/harness";
import { Verification } from "./verification.ts";
import { captureAppAffordabilityMeasurement } from "./affordability.ts";

const NOW = "2026-10-03T00:00:00Z";
const START = "b".repeat(40);
const FP = "d".repeat(64);
const USAGE: NormalizedUsage = {
  status: "complete",
  inputTokens: 100,
  outputTokens: 20,
  cachedInputTokens: 80,
  reasoningTokens: 10,
  totalCostUsd: 0.01,
};
const request: typeof AppAffordabilityRequestWire.Type = {
  comparisonId: "comparison-1",
  taskCategory: "small-fix",
  startingGitRef: START,
  workflow: "direct",
  planIds: ["plan-1"],
  operatorMinutes: 2,
  regressions: 0,
  includesAllWork: true,
  paymentModes: [{ providerInstanceId: "codex", paymentMode: "subscription" }],
};

function testLayer(options: { current?: string; gate?: boolean; gitUnavailable?: boolean } = {}) {
  return Layer.effect(
    Verification,
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const unused = () =>
        Effect.die("This capture must not run verification commands or alter review state.");
      return Verification.of({
        currentFingerprint: () =>
          options.gitUnavailable
            ? Effect.fail({ kind: "git-failed" as const, detail: "unavailable" })
            : Effect.succeed(options.current ?? FP),
        latestEvidence: (runId, stepId) =>
          store
            .loadEvidenceByRun(runId, stepId)
            .pipe(
              Effect.map((rows) => (rows[0] === undefined ? Option.none() : Option.some(rows[0]))),
            ),
        canAccept: () => Effect.succeed({ allowed: options.gate ?? true, reasons: [] }),
        verifyRun: unused,
        reviewDetail: unused,
        perFileDiff: unused,
        setFileReviewed: unused,
      });
    }),
  ).pipe(
    Layer.provideMerge(
      ProductStoreLive.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
    ),
  );
}

function plan(planId = "plan-1", changes: Partial<StructuredPlan> = {}): StructuredPlan {
  return {
    planId,
    objective: "repair the same task",
    createdAt: NOW,
    approval: { state: "approved", approvedAt: NOW, approvedBy: "operator" },
    requestedPermissions: [],
    risks: [],
    steps: [
      {
        id: "impl",
        objective: "implement",
        roles: ["implementer"],
        target: {
          providerInstanceId: "codex",
          providerDriver: "codex",
          providerModelId: "model-1",
          reasoning: "high",
          agentProfile: "implementer",
          worktreePolicy: { mode: "existing", worktreePath: "C:/repo" },
          sessionPolicy: { mode: "fresh", restartSafe: false },
        },
        dependencies: [],
        requestedPermissions: [],
        risks: [],
        requiredChecks: ["check-1"],
      },
    ],
    ...changes,
  };
}

const seed = Effect.fn("seedAffordability")(function* (
  definition = plan(),
  options: {
    run?: Partial<ProductRunRecord>;
    usage?: NormalizedUsage | null;
    accepted?: boolean;
    decisionStep?: string;
    receiptSession?: string;
    receiptKind?: "completed" | "failed";
  } = {},
) {
  const store = yield* ProductStore;
  yield* store.savePlan(definition);
  const sessionId = `session-${definition.planId}`;
  const run: ProductRunRecord = {
    runId: definition.planId,
    planId: definition.planId,
    stepId: "impl",
    planFingerprint: computePlanFingerprint(definition),
    commandId: `command-${definition.planId}`,
    projectId: "project-1",
    harnessSessionId: sessionId,
    worktreePath: "C:/repo",
    providerInstanceId: "codex",
    providerModelId: "model-1",
    providerVersion: "0.153.4",
    reasoningEffort: "high",
    baselineRef: START,
    baselineClean: true,
    message: "implement",
    state: "completed",
    createdAt: NOW,
    updatedAt: NOW,
    terminalAt: "2026-10-03T00:00:05Z",
    ...options.run,
  };
  yield* store.saveRunState(run);
  const config = {
    checkId: "check-1",
    command: ["git", "status"],
    directory: "C:/repo",
    timeoutMs: 1000,
    environment: [],
    required: true,
  };
  const check: TrustedCheckConfig = { ...config, definitionHash: computeDefinitionHash(config) };
  yield* store.saveCheckDefinition(check, NOW);
  const usage =
    options.usage === undefined ? USAGE : options.usage === null ? undefined : options.usage;
  yield* store.saveRunEvent(
    definition.planId,
    options.receiptKind === "failed"
      ? {
          kind: "failed",
          id: `terminal-${definition.planId}`,
          sessionId: options.receiptSession ?? sessionId,
          at: run.terminalAt ?? NOW,
          error: "failed",
          usage,
        }
      : {
          kind: "completed",
          id: `terminal-${definition.planId}`,
          sessionId: options.receiptSession ?? sessionId,
          at: run.terminalAt ?? NOW,
          usage,
        },
  );
  const evidence: VerificationEvidence = {
    evidenceId: `evidence-${definition.planId}`,
    runId: definition.planId,
    stepId: "impl",
    sessionId,
    providerInstanceId: "codex",
    providerModelId: "model-1",
    projectId: "project-1",
    worktreePath: "C:/repo",
    baseRef: START,
    currentRef: "working-tree",
    diffFingerprint: FP,
    changedFiles: ["file.ts"],
    conflicts: [],
    reviewFindings: [],
    trustedCheckResults: [
      {
        checkId: "check-1",
        definitionHash: check.definitionHash,
        command: config.command,
        directory: config.directory,
        timeoutMs: 1000,
        status: "passed",
        exitCode: 0,
        boundFingerprint: FP,
      },
    ],
    capturedAt: NOW,
  };
  yield* store.saveEvidence(evidence);
  yield* store.saveAcceptance({
    runId: definition.planId,
    planId: definition.planId,
    stepId: options.decisionStep ?? "impl",
    accepted: options.accepted ?? true,
    diffFingerprint: FP,
    decidedBy: "operator",
    decidedAt: NOW,
  });
});

it.effect(
  "captures complete server receipts and exact current human acceptance without pricing tokens",
  () =>
    Effect.gen(function* () {
      yield* seed();
      const measurement = yield* captureAppAffordabilityMeasurement(request, "app-1", NOW);
      assert.equal(measurement.coverage, "complete");
      assert.equal(measurement.quality.accepted, true);
      assert.equal(measurement.taskFingerprint, hashText("repair the same task"));
      assert.equal(measurement.buckets[0]?.usage.totalTokens, 120);
      assert.equal(measurement.buckets[0]?.usage.cacheCreationTokens, null);
      assert.equal(measurement.buckets[0]?.usage.quotaUnits, null);
      assert.equal(measurement.buckets[0]?.usage.costUsd, null);
      assert.deepEqual(measurement.counts, {
        turns: 1,
        retries: 0,
        corrections: 0,
        failedTurns: 0,
      });
      assert.deepEqual(yield* (yield* ProductStore).listAffordabilityRecords(), []);
    }).pipe(Effect.provide(testLayer())),
);

it.effect(
  "automatically retains failed ancestors and unselected correction descendants in whole-task usage",
  () =>
    Effect.gen(function* () {
      yield* seed(plan(), { run: { state: "failed" }, receiptKind: "failed", accepted: false });
      yield* seed(
        plan("correction-1", {
          objective: "fix the identified problem",
          parentRunId: "plan-1",
          parentStepId: "impl",
        }),
        {
          run: { baselineClean: false },
          usage: { ...USAGE, inputTokens: 200, totalCostUsd: 0.03 },
        },
      );
      const measurement = yield* captureAppAffordabilityMeasurement(
        {
          ...request,
          planIds: ["correction-1"],
          paymentModes: [{ providerInstanceId: "codex", paymentMode: "api" }],
        },
        "app-1",
        NOW,
      );
      assert.equal(measurement.coverage, "complete");
      assert.equal(measurement.quality.accepted, true);
      assert.deepEqual(measurement.planIds, ["plan-1", "correction-1"]);
      assert.equal(measurement.buckets[0]?.usage.totalTokens, 340);
      assert.equal(measurement.buckets[0]?.usage.costUsd, 0.04);
      assert.deepEqual(measurement.counts, {
        turns: 2,
        retries: 0,
        corrections: 1,
        failedTurns: 1,
      });
      const fromRoot = yield* captureAppAffordabilityMeasurement(request, "app-2", NOW);
      assert.deepEqual(fromRoot.planIds, measurement.planIds);
    }).pipe(Effect.provide(testLayer())),
);

it.effect("records failed provider turns and retries even when the final run succeeds", () =>
  Effect.gen(function* () {
    yield* seed();
    yield* (yield* ProductStore).saveRunEvent("plan-1", {
      kind: "failed",
      id: "failed-earlier",
      sessionId: "session-plan-1",
      at: NOW,
      error: "earlier failure",
      usage: { ...USAGE, inputTokens: 50, totalCostUsd: 0.02 },
    });
    const measurement = yield* captureAppAffordabilityMeasurement(
      { ...request, paymentModes: [{ providerInstanceId: "codex", paymentMode: "api" }] },
      "app-1",
      NOW,
    );
    assert.equal(measurement.coverage, "complete");
    assert.equal(measurement.buckets[0]?.usage.totalTokens, 190);
    assert.equal(measurement.buckets[0]?.usage.costUsd, 0.03);
    assert.deepEqual(measurement.counts, { turns: 2, retries: 1, corrections: 0, failedTurns: 1 });
  }).pipe(Effect.provide(testLayer())),
);

it.effect(
  "makes missing failed-turn data, partial subagent data and unattested external work inconclusive",
  () =>
    Effect.gen(function* () {
      yield* seed(plan(), { usage: { ...USAGE, status: "partial" } });
      const partial = yield* captureAppAffordabilityMeasurement(request, "app-1", NOW);
      assert.equal(partial.coverage, "partial");
      assert.equal(partial.buckets[0]?.usage.totalTokens, 120);
      const store = yield* ProductStore;
      yield* store.saveRunEvent("plan-1", {
        kind: "failed",
        id: "missing-usage",
        sessionId: "session-plan-1",
        at: NOW,
        error: "failure",
      });
      const missing = yield* captureAppAffordabilityMeasurement(
        { ...request, includesAllWork: false },
        "app-2",
        NOW,
      );
      assert.equal(missing.buckets[0]?.usage.totalTokens, null);
      assert.equal(missing.buckets[0]?.usage.costUsd, null);
      assert.match(missing.confounders.join(" "), /all work.*missing or partial/);
    }).pipe(Effect.provide(testLayer())),
);

it.effect("refuses caller-forged task/check fingerprints and missing or unrelated plans", () =>
  Effect.gen(function* () {
    yield* seed();
    yield* seed(plan("other", { objective: "another task" }));
    for (const changes of [
      { taskFingerprint: "e".repeat(64) },
      { completionChecksFingerprint: "e".repeat(64) },
      { planIds: ["missing"] },
      { planIds: ["plan-1", "other"] },
    ]) {
      const result = yield* Effect.exit(
        captureAppAffordabilityMeasurement({ ...request, ...changes }, "app-1", NOW),
      );
      assert.equal(Exit.isFailure(result), true);
    }
  }).pipe(Effect.provide(testLayer())),
);

it.effect(
  "keeps legacy version/effort/baseline identity, wrong session and unresolved runs visibly incomplete",
  () =>
    Effect.gen(function* () {
      yield* seed(plan(), {
        run: {
          providerVersion: undefined,
          reasoningEffort: undefined,
          baselineRef: undefined,
          baselineClean: undefined,
          state: "running",
          terminalAt: undefined,
        },
        receiptSession: "foreign-session",
      });
      const measurement = yield* captureAppAffordabilityMeasurement(request, "app-1", NOW);
      assert.equal(measurement.coverage, "partial");
      assert.equal(measurement.quality.accepted, false);
      assert.equal(measurement.buckets[0]?.providerVersion, null);
      assert.equal(measurement.buckets[0]?.usage.totalTokens, null);
      assert.match(measurement.confounders.join(" "), /version.*unresolved.*Git baseline.*clean/);
    }).pipe(Effect.provide(testLayer())),
);

it.effect("flags coordinator overhead and unfinished descendants that an operator omitted", () =>
  Effect.gen(function* () {
    yield* seed();
    const store = yield* ProductStore;
    yield* store.saveConversation({
      conversationId: "conversation-1",
      projectId: "project-1",
      objective: "task",
      coordinatorModel: { providerInstanceId: "codex", providerModelId: "model-1" },
      state: "approved",
      activePlanId: "plan-1",
      createdAt: NOW,
      updatedAt: NOW,
    });
    yield* store.savePlan(plan("correction-1", { parentRunId: "plan-1", parentStepId: "impl" }));
    const measurement = yield* captureAppAffordabilityMeasurement(request, "app-1", NOW);
    assert.equal(measurement.coverage, "partial");
    assert.equal(measurement.quality.accepted, false);
    assert.match(measurement.confounders.join(" "), /planning consumed.*no recorded execution/);
  }).pipe(Effect.provide(testLayer())),
);

it.effect("never treats sibling acceptance as acceptance of a writer step", () =>
  Effect.gen(function* () {
    yield* seed(plan(), { decisionStep: "different-step" });
    const measurement = yield* captureAppAffordabilityMeasurement(request, "app-1", NOW);
    assert.equal(measurement.quality.accepted, false);
  }).pipe(Effect.provide(testLayer())),
);

it.effect("rejects stale accepted evidence when Git has changed", () =>
  Effect.gen(function* () {
    yield* seed();
    const measurement = yield* captureAppAffordabilityMeasurement(request, "app-1", NOW);
    assert.equal(measurement.quality.accepted, false);
    assert.equal(measurement.coverage, "partial");
  }).pipe(Effect.provide(testLayer({ current: "e".repeat(64) }))),
);

it.effect("checks current trusted readiness even when accepted evidence fingerprints match", () =>
  Effect.gen(function* () {
    yield* seed();
    const measurement = yield* captureAppAffordabilityMeasurement(request, "app-1", NOW);
    assert.equal(measurement.quality.accepted, false);
  }).pipe(Effect.provide(testLayer({ gate: false }))),
);

it.effect(
  "captures an additional reviewer without requiring human acceptance of a read-only review step",
  () =>
    Effect.gen(function* () {
      const initial = plan();
      const reviewStep = {
        ...initial.steps[0]!,
        id: "review",
        roles: ["reviewer"],
        target: {
          ...initial.steps[0]!.target,
          agentProfile: "reviewer",
          providerModelId: "review-model",
        },
      };
      const definition = { ...initial, steps: [...initial.steps, reviewStep] };
      yield* seed(definition);
      const store = yield* ProductStore;
      yield* store.saveRunState({
        runId: "plan-1",
        planId: "plan-1",
        stepId: "review",
        planFingerprint: computePlanFingerprint(definition),
        commandId: "review-command",
        projectId: "project-1",
        harnessSessionId: "review-session",
        worktreePath: "C:/repo",
        providerInstanceId: "codex",
        providerModelId: "review-model",
        providerVersion: "0.153.4",
        reasoningEffort: "high",
        baselineRef: START,
        baselineClean: true,
        message: "review",
        state: "completed",
        createdAt: NOW,
        updatedAt: NOW,
        terminalAt: "2026-10-03T00:00:10Z",
      });
      yield* store.saveRunEvent("plan-1", {
        kind: "completed",
        id: "review-terminal",
        sessionId: "review-session",
        at: NOW,
        usage: USAGE,
      });
      const measurement = yield* captureAppAffordabilityMeasurement(
        { ...request, workflow: "additional-review" },
        "app-1",
        NOW,
      );
      assert.equal(measurement.coverage, "complete");
      assert.equal(measurement.quality.accepted, true);
      assert.equal(measurement.buckets.length, 2);
      assert.equal(measurement.counts.turns, 2);
    }).pipe(Effect.provide(testLayer())),
);

it.effect(
  "keeps legacy main-agent subagent receipts partial even when they claim complete status",
  () =>
    Effect.gen(function* () {
      yield* seed(plan(), {
        usage: { ...USAGE, status: "complete", usageScope: "main_agent", hasSubagents: true },
      });
      const measurement = yield* captureAppAffordabilityMeasurement(request, "app-1", NOW);
      assert.equal(measurement.coverage, "partial");
      assert.match(measurement.confounders.join(" "), /Subagent consumption/);
    }).pipe(Effect.provide(testLayer())),
);

it.effect("requires reported API spend while leaving subscription dollars unknown", () =>
  Effect.gen(function* () {
    yield* seed(plan(), { usage: { ...USAGE, totalCostUsd: undefined } });
    const api = yield* captureAppAffordabilityMeasurement(
      { ...request, paymentModes: [{ providerInstanceId: "codex", paymentMode: "api" }] },
      "api-1",
      NOW,
    );
    assert.equal(api.coverage, "partial");
    assert.equal(api.buckets[0]?.usage.costUsd, null);
    const subscription = yield* captureAppAffordabilityMeasurement(request, "subscription-1", NOW);
    assert.equal(subscription.coverage, "complete");
    assert.equal(subscription.buckets[0]?.usage.costUsd, null);
  }).pipe(Effect.provide(testLayer())),
);
