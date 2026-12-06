// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import type { AffordabilityMeasurement } from "@review-workspace-next/product-domain";
import { ProductStore, type ProductRunRecord } from "./ProductStore.ts";
import { ProductStoreLive } from "./ProductStoreLive.ts";

function record(recordId = "manual-1"): AffordabilityMeasurement {
  return {
    recordId,
    comparisonId: "comparison-1",
    taskCategory: "correction",
    mode: "manual",
    source: "manual-attested",
    taskFingerprint: "a".repeat(64),
    startingGitRef: "b".repeat(40),
    completionChecksFingerprint: "c".repeat(64),
    workflow: "manual-parity",
    coverage: "partial",
    confounders: ["one failed turn has no receipt"],
    planIds: [],
    quality: { accepted: true, regressions: 0 },
    counts: { turns: 3, retries: 1, corrections: 1, failedTurns: 1 },
    buckets: [
      {
        providerInstanceId: "codex",
        providerVersion: "0.153.4",
        providerModelId: "model-1",
        effort: "high",
        paymentMode: "subscription",
        quotaUnit: null,
        usage: {
          inputTokens: 100,
          outputTokens: null,
          reasoningTokens: null,
          cachedInputTokens: 20,
          cacheCreationTokens: null,
          totalTokens: null,
          costUsd: null,
          quotaUnits: null,
        },
      },
    ],
    elapsedMs: null,
    operatorMinutes: 2,
    recordedAt: "2026-10-03T00:00:00Z",
  };
}

const memoryStore = ProductStoreLive.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

function run(): ProductRunRecord {
  return {
    runId: "run-1",
    planId: "plan-1",
    stepId: "impl-1",
    planFingerprint: "fingerprint",
    commandId: "command-1",
    worktreePath: "C:/repo",
    providerInstanceId: "codex",
    providerModelId: "model-1",
    providerVersion: "0.153.4",
    reasoningEffort: "high",
    baselineClean: true,
    message: "implementation",
    state: "prepared",
    createdAt: "2026-10-03T00:00:00Z",
    updatedAt: "2026-10-03T00:00:00Z",
  };
}

it.effect(
  "affordability ledger retains failed-work counts and unknown usage without overwriting records",
  () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const measurement = record();
      yield* store.appendAffordabilityRecord(measurement);
      const duplicate = yield* Effect.exit(
        store.appendAffordabilityRecord({ ...measurement, coverage: "complete" }),
      );
      assert.equal(Exit.isFailure(duplicate), true);
      assert.deepEqual(yield* store.listAffordabilityRecords(), [measurement]);
      yield* store.appendAffordabilityRecord(record("manual-2"));
      assert.equal((yield* store.listAffordabilityRecords(1))[0]?.recordId, "manual-2");
    }).pipe(Effect.provide(memoryStore)),
);

it.effect(
  "affordability ledger rejects invalid usage and stores only the defined measurement fields",
  () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const invalid = yield* Effect.exit(
        store.appendAffordabilityRecord({ ...record(), elapsedMs: -1 }),
      );
      assert.equal(Exit.isFailure(invalid), true);
      yield* store.appendAffordabilityRecord({
        ...record(),
        rawPrompt: "must not persist",
      } as AffordabilityMeasurement);
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{
        measurement: string;
      }>`SELECT measurement_json AS measurement FROM review_affordability_records`;
      assert.equal(rows[0]?.measurement.includes("must not persist"), false);
      assert.deepEqual(yield* store.listAffordabilityRecords(), [record()]);
    }).pipe(Effect.provide(memoryStore)),
);

it.effect("affordability measurements survive an isolated database restart", () =>
  Effect.gen(function* () {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "product-affordability-"));
    const database = NodePath.join(dir, "state.sqlite");
    const layer = () =>
      ProductStoreLive.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: database })));
    yield* Effect.scoped(
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.appendAffordabilityRecord(record());
        yield* store.saveRunState(run());
      }).pipe(Effect.provide(layer())),
    );
    const loaded = yield* Effect.scoped(
      Effect.gen(function* () {
        const store = yield* ProductStore;
        assert.deepEqual(
          Option.getOrUndefined(yield* store.loadRunState("run-1", "impl-1")),
          run(),
        );
        return yield* store.listAffordabilityRecords();
      }).pipe(Effect.provide(layer())),
    );
    assert.deepEqual(loaded, [record()]);
  }),
);

it.effect("run measurement metadata survives state updates and every run read path", () =>
  Effect.gen(function* () {
    const store = yield* ProductStore;
    yield* store.saveRunState(run());
    yield* store.saveRunState({
      ...run(),
      state: "running",
      providerVersion: "different",
      reasoningEffort: "low",
      baselineClean: false,
    });
    const loaded = Option.getOrThrow(yield* store.loadRunState("run-1", "impl-1"));
    assert.equal(loaded.providerVersion, "0.153.4");
    assert.equal(loaded.reasoningEffort, "high");
    assert.equal(loaded.baselineClean, true);
    assert.deepEqual((yield* store.listRunsByPlan("plan-1"))[0], loaded);
    assert.deepEqual((yield* store.listInFlightRuns())[0], loaded);
    const legacy = {
      ...run(),
      runId: "legacy-1",
      providerVersion: undefined,
      reasoningEffort: undefined,
      baselineClean: undefined,
    };
    yield* store.saveRunState(legacy);
    const legacyRead = Option.getOrThrow(yield* store.loadRunState("legacy-1", "impl-1"));
    assert.equal(legacyRead.providerVersion, undefined);
    assert.equal(legacyRead.reasoningEffort, undefined);
    assert.equal(legacyRead.baselineClean, undefined);
    yield* store.saveRunState({ ...legacy, runId: "dirty-1", baselineClean: false });
    assert.equal(
      Option.getOrThrow(yield* store.loadRunState("dirty-1", "impl-1")).baselineClean,
      false,
    );
  }).pipe(Effect.provide(memoryStore)),
);

it.effect(
  "related coordinator conversations reveal unmeasured planning without including unrelated tasks",
  () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const conversation = {
        conversationId: "conversation-1",
        projectId: "project-1",
        objective: "task",
        coordinatorModel: { providerInstanceId: "codex", providerModelId: "model-1" },
        state: "approved" as const,
        activePlanId: "plan-1",
        coordinatorSessionId: "session-1",
        createdAt: "2026-10-03T00:00:00Z",
        updatedAt: "2026-10-03T00:00:00Z",
      };
      yield* store.saveConversation(conversation);
      yield* store.saveConversation({
        ...conversation,
        conversationId: "conversation-2",
        activePlanId: "other-plan",
      });
      assert.deepEqual(yield* store.listConversationsByPlan("plan-1"), [conversation]);
      assert.deepEqual(yield* store.listConversationsByPlan("plan-conversation-1-2"), [
        conversation,
      ]);
      yield* store.saveConversation({ ...conversation, activePlanId: "plan-conversation-1-5" });
      assert.equal(
        (yield* store.listConversationsByPlan("plan-conversation-1-2"))[0]?.conversationId,
        "conversation-1",
      );
      assert.deepEqual(yield* store.listConversationsByPlan("plan-conversation-1-other-2"), []);
      assert.deepEqual(yield* store.listConversationsByPlan("missing"), []);
    }).pipe(Effect.provide(memoryStore)),
);
