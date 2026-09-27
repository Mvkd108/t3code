/**
 * Run event consumer tests.
 *
 * Normal operation advances runs from the server-owned background consumer,
 * not from UI-driven refreshes: events are persisted as they arrive, applied
 * idempotently in order, and terminal outcomes release leases. Restart and
 * resume, callback question/permission mapping, cancellation, and provider
 * failure are all covered against a deterministic fake harness.
 */

// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Domain from "@review-workspace-next/product-domain";
import {
  Harness,
  makeFakeHarness,
  makeFakeHarnessState,
  summarizeRunUsage,
  type FakeHarnessState,
  type NormalizedEvent,
} from "@review-workspace-next/harness";
import { ProductRun, ProductRunLive, ProductStore, ProductStoreLive } from "./index.ts";
import type { ProductStoreFailure } from "./errors.ts";
import { RunEventConsumer, RunEventConsumerLive } from "./RunEventConsumer.ts";

const NOW = "2026-09-11T00:00:00.000Z";
const WORKTREE = "C:/repo/consumer-worktree";
const PROJECT_ID = "project-1";
const PROJECT_ROOT = "C:/repo";

const CATALOGUE: Domain.ModelCatalogue = [
  {
    instanceId: "fictional-orbit",
    driver: "orbit",
    displayName: "Orbit",
    enabled: true,
    installed: true,
    status: "ready",
    capabilities: ["session-resume", "question"],
    models: [{ slug: "orbit-nova-9", name: "Nova 9", aliases: ["astra"], available: true }],
  },
];

function makeState(): FakeHarnessState {
  return makeFakeHarnessState({
    catalogue: CATALOGUE,
    projects: new Map([[PROJECT_ID, { projectId: PROJECT_ID, workspaceRoot: PROJECT_ROOT }]]),
  });
}

function approvedPlan(): {
  readonly plan: Domain.StructuredPlan;
  readonly approvalRecord: Domain.PlanApproval;
} {
  const draft: Domain.StructuredPlan = {
    planId: "plan-consumer-1",
    objective: "add a small feature",
    createdAt: NOW,
    steps: [
      {
        id: "impl-0",
        objective: "implement: add a small feature",
        roles: ["implementer"],
        target: {
          providerInstanceId: "fictional-orbit",
          providerDriver: "orbit",
          providerModelId: "orbit-nova-9",
          agentProfile: "implementer",
          worktreePolicy: { mode: "existing", worktreePath: WORKTREE },
          sessionPolicy: { mode: "fresh", restartSafe: false },
        },
        dependencies: [],
        requestedPermissions: [],
        risks: [],
      },
    ],
    approval: { state: "draft" },
    requestedPermissions: [],
    risks: [],
  };
  const awaiting = Domain.requestApproval(draft);
  if (!awaiting.ok) throw new Error("expected approval request");
  const approved = Domain.approve(awaiting.plan, "operator", NOW);
  if (!approved.ok) throw new Error("expected approval");
  const approvalRecord: Domain.PlanApproval = {
    ...approved.plan.approval,
    planFingerprint: Domain.computePlanFingerprint(approved.plan),
  };
  return { plan: approved.plan, approvalRecord };
}

function seed(store: ProductStore["Service"]): Effect.Effect<void, ProductStoreFailure> {
  return Effect.gen(function* () {
    const { plan, approvalRecord } = approvedPlan();
    yield* store.savePlan(plan);
    yield* store.saveApproval(plan.planId, approvalRecord, NOW);
  });
}

function consumerLayer(state: FakeHarnessState, db?: string) {
  const sqlite = db ? NodeSqliteClient.layer({ filename: db }) : NodeSqliteClient.layerMemory();
  return RunEventConsumerLive.pipe(
    Layer.provideMerge(ProductRunLive),
    Layer.provideMerge(ProductStoreLive),
    Layer.provideMerge(Layer.succeed(Harness, makeFakeHarness(state))),
    Layer.provideMerge(sqlite),
  );
}

function runWith<A, E>(
  build: (
    state: FakeHarnessState,
  ) => Effect.Effect<A, E, RunEventConsumer | ProductRun | ProductStore>,
): Effect.Effect<A, E> {
  return Effect.gen(function* () {
    const state = makeState();
    return yield* build(state).pipe(Effect.provide(consumerLayer(state)), Effect.orDie);
  });
}

function event(
  kind: NormalizedEvent["kind"],
  id: string,
  extra: Record<string, unknown> = {},
): NormalizedEvent {
  return {
    kind,
    id,
    at: NOW,
    sessionId: "fake-session-1",
    ...extra,
  } as NormalizedEvent;
}

function startArgs() {
  return {
    planId: "plan-consumer-1",
    stepId: "impl-0",
    commandId: "cmd-consumer-1",
    projectId: PROJECT_ID,
    now: NOW,
  };
}

it.effect("background events advance the run without UI polling", () =>
  runWith((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const runService = yield* ProductRun;
      const consumer = yield* RunEventConsumer;
      yield* seed(store);
      const summary = yield* runService.startRun(startArgs());
      assert.equal(summary.run.state, "running");
      assert.equal(yield* store.isWriterHeld(WORKTREE), true);

      // The terminal arrives through the harness stream, never through a UI
      // refresh: the fake session has no latestTurn, so refreshRun alone would
      // never mark it terminal.
      state.queuedEvents = [
        event("assistant-message", "ev-1", { text: "done" }),
        event("completed", "ev-2"),
      ];
      yield* consumer.consumeActiveRuns;

      const final = yield* store.loadRunState("plan-consumer-1", "impl-0");
      assert.equal(Option.isSome(final), true);
      if (Option.isSome(final)) assert.equal(final.value.state, "completed");
      assert.equal(yield* store.isWriterHeld(WORKTREE), false);
      const events = yield* store.listRunEvents("plan-consumer-1");
      assert.equal(
        events.some((entry) => entry.kind === "assistant-message"),
        true,
      );
      assert.equal(
        events.some((entry) => entry.kind === "completed"),
        true,
      );
    }),
  ),
);

it.effect("duplicate events are applied idempotently and in order", () =>
  runWith((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const runService = yield* ProductRun;
      const consumer = yield* RunEventConsumer;
      yield* seed(store);
      yield* runService.startRun(startArgs());
      // The same event id twice, then the terminal. Only one copy persists.
      state.queuedEvents = [
        event("assistant-message", "ev-same", { text: "first" }),
        event("assistant-message", "ev-same", { text: "duplicate" }),
        event("tool-activity", "ev-tool", { summary: "ran tests" }),
        event("completed", "ev-done"),
      ];
      yield* consumer.consumeActiveRuns;

      const events = yield* store.listRunEvents("plan-consumer-1");
      const assistant = events.filter((entry) => entry.kind === "assistant-message");
      assert.equal(assistant.length, 1);
      const tool = events.filter((entry) => entry.kind === "tool-activity");
      assert.equal(tool.length, 1);
      assert.equal(
        events.some((entry) => entry.kind === "completed"),
        true,
      );
    }),
  ),
);

it.effect("provider usage on the terminal event is persisted and summed", () =>
  runWith((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const runService = yield* ProductRun;
      const consumer = yield* RunEventConsumer;
      yield* seed(store);
      yield* runService.startRun(startArgs());
      state.queuedEvents = [
        event("completed", "ev-usage", {
          usage: {
            status: "complete",
            inputTokens: 1200,
            outputTokens: 300,
            cachedInputTokens: 800,
            totalCostUsd: 0.05,
          },
        }),
      ];
      yield* consumer.consumeActiveRuns;

      const events = yield* store.listRunEvents("plan-consumer-1");
      const totals = summarizeRunUsage(events);
      assert.equal(totals?.inputTokens, 1200);
      assert.equal(totals?.outputTokens, 300);
      assert.equal(totals?.cachedInputTokens, 800);
      assert.equal(totals?.totalCostUsd, 0.05);
      assert.equal(totals?.status, "complete");
    }),
  ),
);

it.effect("a question event blocks the run and maps the native request id", () =>
  runWith((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const runService = yield* ProductRun;
      const consumer = yield* RunEventConsumer;
      yield* seed(store);
      const summary = yield* runService.startRun(startArgs());
      state.queuedEvents = [
        event("question", "ev-q", { requestId: "q-native-1", prompt: "continue?" }),
      ];
      yield* consumer.consumeActiveRuns;

      const blocked = yield* store.loadRunState("plan-consumer-1", "impl-0");
      if (Option.isSome(blocked)) assert.equal(blocked.value.state, "blocked-on-question");
      const events = yield* store.listRunEvents("plan-consumer-1");
      const question = events.find((entry) => entry.kind === "question");
      assert.equal(question?.kind === "question" ? question.requestId : "", "q-native-1");

      yield* runService.answerQuestion({
        runId: "plan-consumer-1",
        stepId: "impl-0",
        requestId: "q-native-1",
        answers: [{ questionId: "q-native-1", answer: "yes" }],
      });
      assert.equal(state.calls.answerQuestion[0]!.sessionId, summary.run.harnessSessionId);
      assert.equal(state.calls.answerQuestion[0]!.requestId, "q-native-1");
    }),
  ),
);

it.effect("a permission event blocks the run and maps the native request id", () =>
  runWith((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const runService = yield* ProductRun;
      const consumer = yield* RunEventConsumer;
      yield* seed(store);
      const summary = yield* runService.startRun(startArgs());
      state.queuedEvents = [
        event("permission-request", "ev-p", {
          requestId: "perm-native-1",
          permission: "run tests",
          options: [],
        }),
      ];
      yield* consumer.consumeActiveRuns;

      const blocked = yield* store.loadRunState("plan-consumer-1", "impl-0");
      if (Option.isSome(blocked)) assert.equal(blocked.value.state, "blocked-on-permission");
      yield* runService.answerPermission({
        runId: "plan-consumer-1",
        stepId: "impl-0",
        requestId: "perm-native-1",
        decision: "accept",
      });
      assert.equal(state.calls.answerPermission[0]!.sessionId, summary.run.harnessSessionId);
      assert.equal(state.calls.answerPermission[0]!.requestId, "perm-native-1");
    }),
  ),
);

it.effect("provider failure is persisted and releases the lease", () =>
  runWith((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const runService = yield* ProductRun;
      const consumer = yield* RunEventConsumer;
      yield* seed(store);
      yield* runService.startRun(startArgs());
      state.queuedEvents = [event("failed", "ev-f", { error: "boom" })];
      yield* consumer.consumeActiveRuns;

      const final = yield* store.loadRunState("plan-consumer-1", "impl-0");
      if (Option.isSome(final)) assert.equal(final.value.state, "failed");
      assert.equal(yield* store.isWriterHeld(WORKTREE), false);
      const events = yield* store.listRunEvents("plan-consumer-1");
      assert.equal(
        events.some((entry) => entry.kind === "failed"),
        true,
      );
    }),
  ),
);

it.effect(
  "cancellation targets the original session and the terminal path releases the lease",
  () =>
    runWith((state) =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const runService = yield* ProductRun;
        const consumer = yield* RunEventConsumer;
        yield* seed(store);
        const summary = yield* runService.startRun(startArgs());
        yield* runService.cancelRun({ runId: "plan-consumer-1", stepId: "impl-0", now: NOW });
        assert.equal(state.calls.cancelOperation[0]!.sessionId, summary.run.harnessSessionId);
        state.queuedEvents = [event("cancelled", "ev-c", { reason: "operator cancelled" })];
        yield* consumer.consumeActiveRuns;

        const final = yield* store.loadRunState("plan-consumer-1", "impl-0");
        if (Option.isSome(final)) assert.equal(final.value.state, "cancelled");
        assert.equal(yield* store.isWriterHeld(WORKTREE), false);
      }),
    ),
);

it.effect("restart resumes active runs and never resends after acknowledgement", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "consumer-"));
      const dbPath = NodePath.join(dir, "state.sqlite");
      const state = makeState();
      const layerA = consumerLayer(state, dbPath);
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const runService = yield* ProductRun;
          yield* seed(store);
          yield* runService.startRun(startArgs());
          assert.equal(state.calls.sendMessage.length, 1);
        }),
        layerA,
      );

      // "Restart": a fresh consumer and harness over the same database and the
      // same fake session state. The acknowledged message is never resent.
      state.queuedEvents = [
        event("assistant-message", "ev-r1", { text: "final" }),
        event("completed", "ev-r2"),
      ];
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const consumer = yield* RunEventConsumer;
          const resumed = yield* store.loadRunState("plan-consumer-1", "impl-0");
          if (Option.isSome(resumed)) assert.equal(resumed.value.state, "running");
          yield* consumer.consumeActiveRuns;
          assert.equal(state.calls.sendMessage.length, 1);
          const final = yield* store.loadRunState("plan-consumer-1", "impl-0");
          if (Option.isSome(final)) assert.equal(final.value.state, "completed");
          assert.equal(yield* store.isWriterHeld(WORKTREE), false);
        }),
        consumerLayer(state, dbPath),
      );
    }),
  ),
);
