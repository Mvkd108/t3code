// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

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
const WORKTREE_B = "C:/repo/consumer-worktree-b";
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

function makeStep(
  id: string,
  worktree: string,
  objective: string,
  executionTimeoutMs?: number,
): Domain.StructuredPlan["steps"][number] {
  return {
    id,
    objective,
    roles: ["implementer"],
    target: {
      providerInstanceId: "fictional-orbit",
      providerDriver: "orbit",
      providerModelId: "orbit-nova-9",
      agentProfile: "implementer",
      worktreePolicy: { mode: "existing", worktreePath: worktree },
      sessionPolicy: { mode: "fresh", restartSafe: false },
    },
    dependencies: [],
    requestedPermissions: [],
    risks: [],
    ...(executionTimeoutMs !== undefined ? { executionTimeoutMs } : {}),
  };
}

function approvedPlan(
  executionTimeoutMs?: number,
  secondWorktree?: string,
): {
  readonly plan: Domain.StructuredPlan;
  readonly approvalRecord: Domain.PlanApproval;
} {
  const draft: Domain.StructuredPlan = {
    planId: "plan-consumer-1",
    objective: "add a small feature",
    createdAt: NOW,
    steps: [
      makeStep("impl-0", WORKTREE, "implement: add a small feature", executionTimeoutMs),
      ...(secondWorktree === undefined
        ? []
        : [makeStep("impl-1", secondWorktree, "implement: add another feature")]),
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

function seed(
  store: ProductStore["Service"],
  executionTimeoutMs?: number,
  secondWorktree?: string,
): Effect.Effect<void, ProductStoreFailure> {
  return Effect.gen(function* () {
    const { plan, approvalRecord } = approvedPlan(executionTimeoutMs, secondWorktree);
    yield* store.savePlan(plan);
    yield* store.saveApproval(plan.planId, approvalRecord, NOW);
  });
}

type SubscriptionCounter = {
  count: number;
  bySession: Map<string, number>;
};

function trackSubscriptions<A, E, R>(
  sessionId: string | undefined,
  stream: Stream.Stream<A, E, R>,
  subscriptions: SubscriptionCounter | undefined,
  opened?: Deferred.Deferred<void>,
  openTarget = 1,
): Stream.Stream<A, E, R> {
  if (subscriptions === undefined) return stream;
  return Stream.concat(
    Stream.fromEffect(
      Effect.gen(function* () {
        subscriptions.count += 1;
        const id = sessionId ?? "";
        subscriptions.bySession.set(id, (subscriptions.bySession.get(id) ?? 0) + 1);
        if (opened !== undefined && subscriptions.count === openTarget) {
          yield* Deferred.succeed(opened, undefined);
        }
      }),
    ).pipe(Stream.drain),
    stream,
  ).pipe(
    Stream.ensuring(
      Effect.sync(() => {
        subscriptions.count -= 1;
        const id = sessionId ?? "";
        const next = (subscriptions.bySession.get(id) ?? 1) - 1;
        if (next <= 0) subscriptions.bySession.delete(id);
        else subscriptions.bySession.set(id, next);
      }),
    ),
  );
}

function consumerLayer(
  state: FakeHarnessState,
  db?: string,
  updateSnapshots = true,
  subscribed?: Deferred.Deferred<void>,
  options?: {
    readonly subscriptions?: SubscriptionCounter;
    readonly opened?: Deferred.Deferred<void>;
    readonly openTarget?: number;
    readonly holdOpen?: boolean;
  },
) {
  const sqlite = db
    ? NodeSqliteClient.layer({ filename: db })
    : NodeSqliteClient.layer({ filename: ":memory:" });
  const base = makeFakeHarness(state);
  const harness = {
    ...base,
    streamEvents: (sessionId?: string) => {
      const events = base.streamEvents(sessionId).pipe(
        Stream.tap((event) =>
          Effect.sync(() => {
            if (!updateSnapshots) return;
            const session = state.sessions.get(event.sessionId);
            if (!session) return;
            switch (event.kind) {
              case "completed":
              case "cancelled":
              case "failed":
                session.latestTurn = {
                  state: event.kind,
                  turnId: event.id,
                  at: event.at,
                  ...(event.usage !== undefined ? { usage: event.usage } : {}),
                  ...(event.kind === "failed" ? { error: event.error } : {}),
                };
                break;
              case "question":
                session.pendingQuestion = {
                  requestId: event.requestId,
                  prompt: event.prompt,
                  questions: event.questions ?? [{ id: event.requestId, prompt: event.prompt }],
                  at: event.at,
                };
                break;
              case "permission-request":
                session.pendingPermission = {
                  requestId: event.requestId,
                  permission: event.permission,
                  options: event.options,
                  at: event.at,
                };
                break;
            }
          }),
        ),
      );
      const open =
        subscribed !== undefined
          ? Stream.concat(
              events,
              Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                Stream.drain,
                Stream.concat(Stream.never),
              ),
            )
          : options?.holdOpen === true
            ? Stream.concat(events, Stream.never)
            : events;
      return trackSubscriptions(
        sessionId,
        open,
        options?.subscriptions,
        options?.opened,
        options?.openTarget,
      );
    },
  };
  return RunEventConsumerLive.pipe(
    Layer.provideMerge(ProductRunLive),
    Layer.provideMerge(ProductStoreLive),
    Layer.provideMerge(Layer.succeed(Harness, harness)),
    Layer.provideMerge(sqlite),
  );
}

function runWith<A, E>(
  build: (
    state: FakeHarnessState,
  ) => Effect.Effect<A, E, RunEventConsumer | ProductRun | ProductStore>,
  updateSnapshots = true,
): Effect.Effect<A, E> {
  return Effect.gen(function* () {
    const state = makeState();
    return yield* build(state).pipe(
      Effect.provide(consumerLayer(state, undefined, updateSnapshots)),
      Effect.orDie,
    );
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

function startArgs(stepId = "impl-0", commandId = "cmd-consumer-1") {
  return {
    planId: "plan-consumer-1",
    stepId,
    commandId,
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

      // The notification updates the controlled provider snapshot, then the
      // background consumer reconciles it without a UI refresh.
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

it.effect("a silent provider reaches its execution timeout using the current clock", () =>
  runWith((state) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW));
      const store = yield* ProductStore;
      const runService = yield* ProductRun;
      const consumer = yield* RunEventConsumer;
      yield* seed(store, 1000);
      yield* runService.startRun(startArgs());
      yield* TestClock.setTime(Date.parse(NOW) + 2000);
      yield* consumer.consumeActiveRuns;
      assert.equal(state.calls.cancelOperation.length, 1);
      assert.equal(state.calls.cancelOperation[0]?.operationId, startArgs().commandId);
    }),
  ),
);

it.effect("the daemon catches up a delayed terminal projection while its stream stays active", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const subscribed = yield* Deferred.make<void>();
      const subscriptions: SubscriptionCounter = { count: 0, bySession: new Map() };
      const state = makeState();
      yield* Effect.gen(function* () {
        const store = yield* ProductStore;
        const runService = yield* ProductRun;
        const consumer = yield* RunEventConsumer;
        yield* seed(store);
        const started = yield* runService.startRun(startArgs());
        yield* consumer.start;
        yield* Deferred.await(subscribed);
        state.sessions.get(started.run.harnessSessionId!)!.latestTurn = {
          state: "completed",
          turnId: "delayed-turn",
          at: NOW,
        };
        yield* TestClock.adjust("2 seconds");
        const final = yield* store.loadRunState("plan-consumer-1", "impl-0");
        assert.equal(Option.isSome(final) ? final.value.state : "missing", "completed");
        assert.equal(yield* store.isWriterHeld(WORKTREE), false);
        assert.equal(state.calls.sendMessage.length, 1);
        assert.equal(subscriptions.count, 0);
      }).pipe(
        Effect.provide(consumerLayer(state, undefined, false, subscribed, { subscriptions })),
      );
    }),
  ),
);

it.effect("a terminal event releases its subscription while the scripted stream stays open", () =>
  Effect.gen(function* () {
    const subscriptions: SubscriptionCounter = { count: 0, bySession: new Map() };
    const state = makeState();
    yield* Effect.gen(function* () {
      const store = yield* ProductStore;
      const runService = yield* ProductRun;
      const consumer = yield* RunEventConsumer;
      yield* seed(store);
      yield* runService.startRun(startArgs());
      state.queuedEvents = [
        event("assistant-message", "ev-1", { text: "done" }),
        event("completed", "ev-2"),
      ];
      yield* consumer.consumeActiveRuns;
      const final = yield* store.loadRunState("plan-consumer-1", "impl-0");
      assert.equal(Option.isSome(final) ? final.value.state : "missing", "completed");
      assert.equal(subscriptions.count, 0);
    }).pipe(
      Effect.provide(
        consumerLayer(state, undefined, true, undefined, { subscriptions, holdOpen: true }),
      ),
      Effect.orDie,
    );
  }),
);

it.effect("a terminal run releases only its own consumer", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>();
      const subscriptions: SubscriptionCounter = { count: 0, bySession: new Map() };
      const state = makeState();
      yield* Effect.gen(function* () {
        const store = yield* ProductStore;
        const runService = yield* ProductRun;
        const consumer = yield* RunEventConsumer;
        yield* seed(store, undefined, WORKTREE_B);
        const first = yield* runService.startRun(startArgs());
        const second = yield* runService.startRun(startArgs("impl-1", "cmd-consumer-2"));
        yield* consumer.start;
        yield* Deferred.await(opened);
        state.sessions.get(first.run.harnessSessionId!)!.latestTurn = {
          state: "completed",
          turnId: "delayed-turn",
          at: NOW,
        };
        yield* TestClock.adjust("2 seconds");
        assert.equal(subscriptions.bySession.get(first.run.harnessSessionId!) ?? 0, 0);
        assert.equal(subscriptions.bySession.get(second.run.harnessSessionId!) ?? 0, 1);
        const done = yield* store.loadRunState("plan-consumer-1", "impl-0");
        const live = yield* store.loadRunState("plan-consumer-1", "impl-1");
        assert.equal(Option.isSome(done) ? done.value.state : "missing", "completed");
        assert.equal(Option.isSome(live) ? live.value.state : "missing", "running");
        assert.equal(yield* store.isWriterHeld(WORKTREE), false);
        assert.equal(yield* store.isWriterHeld(WORKTREE_B), true);
        assert.equal(state.calls.sendMessage.length, 2);
      }).pipe(
        Effect.provide(
          consumerLayer(state, undefined, false, undefined, {
            subscriptions,
            opened,
            openTarget: 2,
            holdOpen: true,
          }),
        ),
      );
    }),
  ),
);

it.effect("closing the scope interrupts an active consumer", () =>
  Effect.gen(function* () {
    const subscriptions: SubscriptionCounter = { count: 0, bySession: new Map() };
    const subscribed = yield* Deferred.make<void>();
    const state = makeState();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const runService = yield* ProductRun;
        const consumer = yield* RunEventConsumer;
        yield* seed(store);
        yield* runService.startRun(startArgs());
        yield* consumer.start;
        yield* Deferred.await(subscribed);
        assert.equal(subscriptions.count, 1);
      }).pipe(
        Effect.provide(consumerLayer(state, undefined, false, subscribed, { subscriptions })),
      ),
    );
    assert.equal(subscriptions.count, 0);
  }),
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

it.effect(
  "unrelated stream receipts and requests cannot finish or block the active operation",
  () =>
    runWith(
      (state) =>
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const runService = yield* ProductRun;
          const consumer = yield* RunEventConsumer;
          yield* seed(store);
          yield* runService.startRun(startArgs());
          const usage = { status: "complete", inputTokens: 999, outputTokens: 99, totalCostUsd: 9 };
          state.queuedEvents = [
            event("completed", "old-completed", { usage }),
            event("failed", "old-failed", { usage, error: "old error" }),
            event("cancelled", "old-cancelled", { usage }),
            event("question", "old-question", {
              requestId: "old-q",
              prompt: "Unrelated?",
              questions: [],
            }),
            event("permission-request", "old-permission", {
              requestId: "old-p",
              permission: "Unrelated",
              options: [],
            }),
            event("message-accepted", "old-accepted", { operationId: "another-operation" }),
          ];
          yield* consumer.consumeActiveRuns;
          const final = yield* store.loadRunState("plan-consumer-1", "impl-0");
          assert.equal(Option.isSome(final) ? final.value.state : "missing", "running");
          assert.equal(yield* store.isWriterHeld(WORKTREE), true);
          const events = yield* store.listRunEvents("plan-consumer-1");
          assert.equal(
            events.some((entry) => entry.id.startsWith("old-")),
            false,
          );
          assert.equal(summarizeRunUsage(events), undefined);
          assert.equal(state.calls.sendMessage.length, 1);
        }),
      false,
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
