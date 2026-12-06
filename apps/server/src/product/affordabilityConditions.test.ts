import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { ProductStore, ProductStoreLive } from "@review-workspace-next/product-store";
import type { ProductRunRecord } from "@review-workspace-next/product-store";
import {
  canonicalStringify,
  computeDefinitionHash,
  computePlanFingerprint,
  hashText,
} from "@review-workspace-next/product-domain";
import type { StructuredPlan, TrustedCheckConfig } from "@review-workspace-next/product-domain";
import { affordabilityConditions, listAffordabilityPlans } from "./affordabilityConditions.ts";

const NOW = "2026-10-03T00:00:00Z";
const START = "b".repeat(40);
const layer = ProductStoreLive.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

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

const seed = Effect.fn("seedConditions")(function* (
  definition = plan(),
  runChanges: Partial<ProductRunRecord> = {},
) {
  const store = yield* ProductStore;
  yield* store.savePlan(definition);
  const run: ProductRunRecord = {
    runId: definition.planId,
    planId: definition.planId,
    stepId: "impl",
    planFingerprint: computePlanFingerprint(definition),
    commandId: `command-${definition.planId}`,
    harnessSessionId: `session-${definition.planId}`,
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
    terminalAt: NOW,
    ...runChanges,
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
  return check;
});

it.effect("copies recorded conditions and leaves measurements unfilled", () =>
  Effect.gen(function* () {
    const check = yield* seed();
    yield* seed(plan("correction-1", { parentRunId: "plan-1", parentStepId: "impl" }), {
      providerVersion: undefined,
      reasoningEffort: undefined,
      baselineRef: undefined,
    });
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
    yield* store.saveRunEvent("plan-1", {
      kind: "completed",
      id: "terminal-1",
      sessionId: "session-plan-1",
      at: NOW,
      usage: { status: "complete", inputTokens: 100, outputTokens: 20, hasSubagents: true },
    });
    const found = yield* affordabilityConditions("correction-1");
    assert.equal(found.ok, true);
    if (!found.ok) return;
    const conditions = found.value;
    assert.equal(conditions.planId, "plan-1");
    assert.deepEqual(conditions.relatedPlanIds, ["correction-1", "plan-1"]);
    assert.equal(conditions.taskFingerprint, hashText("repair the same task"));
    assert.equal(
      conditions.completionChecksFingerprint,
      hashText(canonicalStringify([{ checkId: "check-1", definitionHash: check.definitionHash }])),
    );
    assert.equal(conditions.startingGitRef, START);
    assert.equal(conditions.workflow, "direct");
    assert.equal(conditions.buckets.length, 2);
    assert.equal(
      conditions.buckets.every((bucket) => !("inputTokens" in bucket)),
      true,
    );
    assert.match(
      conditions.notes.join(" "),
      /Coordinator planning.*Subagent consumption.*effort.*version/,
    );
    const plans = yield* listAffordabilityPlans();
    assert.equal(plans.length, 2);
  }).pipe(Effect.provide(layer)),
);

it.effect("does not invent a Git baseline when root runs disagree", () =>
  Effect.gen(function* () {
    yield* seed(plan(), { baselineRef: "a".repeat(40) });
    const store = yield* ProductStore;
    yield* store.saveRunState({
      runId: "plan-1",
      planId: "plan-1",
      stepId: "impl-2",
      planFingerprint: computePlanFingerprint(plan()),
      commandId: "command-2",
      harnessSessionId: "session-2",
      worktreePath: "C:/repo",
      providerInstanceId: "codex",
      providerModelId: "model-1",
      providerVersion: "0.153.4",
      reasoningEffort: "high",
      baselineRef: "c".repeat(40),
      baselineClean: true,
      message: "again",
      state: "completed",
      createdAt: NOW,
      updatedAt: NOW,
    });
    const found = yield* affordabilityConditions("plan-1");
    assert.equal(found.ok, true);
    if (!found.ok) return;
    assert.equal(found.value.startingGitRef, null);
    assert.match(found.value.notes.join(" "), /Git baseline/);
  }).pipe(Effect.provide(layer)),
);

it.effect("a missing plan stays missing", () =>
  Effect.gen(function* () {
    const found = yield* affordabilityConditions("missing");
    assert.equal(found.ok, false);
    if (found.ok) return;
    assert.equal(found.detail, "A selected plan is not recorded.");
  }).pipe(Effect.provide(layer)),
);
