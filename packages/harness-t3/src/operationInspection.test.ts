import {
  type OrchestrationV2Command,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { Harness } from "@review-workspace-next/harness";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { T3Runtime, type T3RuntimeShape } from "./backend.ts";
import { T3HarnessLive } from "./T3Harness.ts";
import { AT, message, projection, requests, run } from "./testing.ts";

const INPUT = { sessionId: "session", operationId: "current", message: "same prompt" };
function layer(
  snapshot?: OrchestrationV2ThreadProjection,
  dispatched?: OrchestrationV2Command[],
  quiescent = true,
) {
  const runtime: T3RuntimeShape = {
    listProviders: Effect.succeed([]),
    getProject: () => Effect.succeed(Option.none()),
    listProjects: () => Effect.succeed([]),
    getThread: () => Effect.succeed(Option.fromUndefinedOr(snapshot)),
    isOperationQuiescent: (_threadId, runId) => {
      assert.equal(runId, "current-run");
      return Effect.succeed(quiescent);
    },
    dispatch: (command) => {
      if (dispatched === undefined) return Effect.die("inspection must never dispatch");
      dispatched.push(command);
      return Effect.succeed({ sequence: 1 });
    },
    streamDomainEvents: Stream.empty,
    inspectWorktree: () => Effect.succeed({ head: "baseline" }),
    createWorktree: () => Effect.die("inspection must never create a worktree"),
  };
  return T3HarnessLive.pipe(Layer.provide(Layer.succeed(T3Runtime, runtime)));
}
function current(status: OrchestrationV2ThreadProjection["runs"][number]["status"] = "running") {
  return projection({
    messages: [message("current", "current-run")],
    runs: [run("current", status)],
  });
}
it.effect.each([
  {
    acknowledged: true,
    name: "native stop acknowledgement proves cancellation and terminal usage",
  },
  {
    acknowledged: false,
    name: "an interrupt request alone cannot prove cancellation or terminal usage",
  },
])("$name", ({ acknowledged }) => {
  const snapshot = current("interrupted");
  return Effect.gen(function* () {
    const harness = yield* Harness;
    assert.deepEqual(
      yield* harness.inspectTerminalOutcome(INPUT),
      acknowledged ? Option.some("cancelled") : Option.none(),
    );
    const scoped = yield* harness.inspectSession(INPUT.sessionId, INPUT.operationId);
    assert.equal(
      Option.isSome(scoped) ? scoped.value.session.state : "missing",
      acknowledged ? "cancelled" : "running",
    );
    assert.equal(
      Option.isSome(scoped) ? scoped.value.latestTurn?.state : "missing",
      acknowledged ? "cancelled" : undefined,
    );
    assert.equal(
      Option.isSome(scoped) ? scoped.value.latestTurn?.usage?.inputTokens : "missing",
      acknowledged ? 7 : undefined,
    );
  }).pipe(
    Effect.provide(
      layer(
        {
          ...snapshot,
          providerTurns: snapshot.providerTurns.map((turn) => ({
            ...turn,
            turnTokenUsage: {
              usageScope: "main_agent",
              usageStatus: "complete",
              inputTokens: 7,
              outputTokens: 3,
              hasSubagents: false,
            },
          })),
        },
        undefined,
        acknowledged,
      ),
    ),
  );
});
it.effect("queued cancellation pins its original run and never sends an unscoped interrupt", () => {
  const dispatched: OrchestrationV2Command[] = [];
  return Effect.gen(function* () {
    const harness = yield* Harness;
    yield* harness.cancelOperation(INPUT);
    assert.equal(dispatched.length, 1);
    const command = dispatched[0];
    assert.equal(command?.type, "run.interrupt");
    assert.equal(command?.type === "run.interrupt" ? command.runId : undefined, "current-run");
  }).pipe(Effect.provide(layer(current("queued"), dispatched)));
});
it.effect("cancelling an earlier operation never targets a newer run", () => {
  const dispatched: OrchestrationV2Command[] = [];
  return Effect.gen(function* () {
    const harness = yield* Harness;
    yield* harness.cancelOperation(INPUT);
    const command = dispatched[0];
    assert.equal(command?.type === "run.interrupt" ? command.runId : undefined, "current-run");
  }).pipe(
    Effect.provide(
      layer(
        projection({
          messages: [message("current", "current-run"), message("later", "later-run")],
          runs: [run("current"), run("later", "running", 2)],
        }),
        dispatched,
      ),
    ),
  );
});
it.effect("cancellation pins the current operation run", () => {
  const dispatched: OrchestrationV2Command[] = [];
  return Effect.gen(function* () {
    const harness = yield* Harness;
    yield* harness.cancelOperation(INPUT);
    const command = dispatched[0];
    assert.equal(command?.type, "run.interrupt");
    assert.equal(command?.type === "run.interrupt" ? command.runId : undefined, "current-run");
  }).pipe(Effect.provide(layer(current(), dispatched)));
});
it.effect("cancelling an already completed operation does not send an interrupt", () => {
  const dispatched: OrchestrationV2Command[] = [];
  return Effect.gen(function* () {
    const harness = yield* Harness;
    yield* harness.cancelOperation(INPUT);
    assert.equal(dispatched.length, 0);
  }).pipe(Effect.provide(layer(current("completed"), dispatched)));
});
it.effect("cancelling an unavailable operation refuses without dispatch", () => {
  const dispatched: OrchestrationV2Command[] = [];
  return Effect.gen(function* () {
    const harness = yield* Harness;
    assert.equal(Result.isFailure(yield* Effect.result(harness.cancelOperation(INPUT))), true);
    assert.equal(dispatched.length, 0);
  }).pipe(Effect.provide(layer(projection(), dispatched)));
});
it.effect("an absent session cannot prove that its operation was never delivered", () =>
  Effect.gen(function* () {
    const harness = yield* Harness;
    assert.equal(yield* harness.inspectDelivery(INPUT), "unknown");
    assert.deepEqual(yield* harness.inspectTerminalOutcome(INPUT), Option.none());
  }).pipe(Effect.provide(layer())),
);
it.effect("a deleted session cannot prove delivery or completion", () => {
  const snapshot = current("completed");
  return Effect.gen(function* () {
    const harness = yield* Harness;
    assert.equal(yield* harness.inspectDelivery(INPUT), "unknown");
    assert.deepEqual(yield* harness.inspectTerminalOutcome(INPUT), Option.none());
    const scoped = yield* harness.inspectSession(INPUT.sessionId, INPUT.operationId);
    assert.equal(
      Option.isSome(scoped) ? scoped.value.session.state : "missing",
      "needs-recovery-decision",
    );
  }).pipe(Effect.provide(layer({ ...snapshot, thread: { ...snapshot.thread, deletedAt: AT } })));
});
it.effect("an earlier unfinished operation cannot use a newer terminal receipt", () =>
  Effect.gen(function* () {
    const harness = yield* Harness;
    const scoped = yield* harness.inspectSession(INPUT.sessionId, INPUT.operationId);
    assert.equal(Option.isSome(scoped) ? scoped.value.latestTurn : "missing", undefined);
    assert.equal(Option.isSome(scoped) ? scoped.value.session.state : "missing", "running");
    assert.deepEqual(yield* harness.inspectTerminalOutcome(INPUT), Option.none());
  }).pipe(
    Effect.provide(
      layer(
        projection({
          messages: [message("current", "current-run"), message("later", "later-run")],
          runs: [run("current"), run("later", "completed", 2)],
        }),
      ),
    ),
  ),
);
it.effect("a different operation with identical text cannot prove delivery or completion", () =>
  Effect.gen(function* () {
    const harness = yield* Harness;
    assert.equal(yield* harness.inspectDelivery(INPUT), "unknown");
    assert.deepEqual(yield* harness.inspectTerminalOutcome(INPUT), Option.none());
    const scoped = yield* harness.inspectSession(INPUT.sessionId, INPUT.operationId);
    assert.equal(Option.isSome(scoped) ? scoped.value.latestTurn : "missing", undefined);
    assert.equal(Option.isSome(scoped) ? scoped.value.pendingQuestion : "missing", undefined);
    assert.equal(Option.isSome(scoped) ? scoped.value.pendingPermission : "missing", undefined);
    assert.equal(Option.isSome(scoped) ? scoped.value.messages.length : -1, 0);
    assert.equal(
      Option.isSome(scoped) ? scoped.value.session.state : "missing",
      "needs-recovery-decision",
    );
  }).pipe(
    Effect.provide(
      layer(
        projection({
          messages: [message("old", "old-run")],
          runs: [run("old", "completed")],
          ...requests("old"),
        }),
      ),
    ),
  ),
);
it.effect(
  "scoped inspection preserves current questions while excluding unrelated requests",
  () => {
    const own = requests("current");
    const unrelated = requests("old");
    return Effect.gen(function* () {
      const harness = yield* Harness;
      const scoped = yield* harness.inspectSession(INPUT.sessionId, INPUT.operationId);
      assert.equal(
        Option.isSome(scoped) ? scoped.value.pendingQuestion?.requestId : "missing",
        "question-current",
      );
      assert.equal(
        Option.isSome(scoped) ? scoped.value.pendingPermission?.requestId : "missing",
        "permission-current",
      );
      assert.equal(Option.isSome(scoped) ? scoped.value.activities.length : -1, 2);
    }).pipe(
      Effect.provide(
        layer({
          ...current(),
          runtimeRequests: [...own.runtimeRequests, ...unrelated.runtimeRequests],
          turnItems: [...own.turnItems, ...unrelated.turnItems],
        }),
      ),
    );
  },
);
it.effect("an empty created session proves absence of delivery", () =>
  Effect.gen(function* () {
    const harness = yield* Harness;
    assert.equal(yield* harness.inspectDelivery(INPUT), "not-delivered");
    assert.deepEqual(yield* harness.inspectTerminalOutcome(INPUT), Option.none());
  }).pipe(Effect.provide(layer(projection()))),
);
it.effect("a resolved durable request clears its linked operation question", () => {
  const pending = requests("current");
  return Effect.gen(function* () {
    const harness = yield* Harness;
    const scoped = yield* harness.inspectSession(INPUT.sessionId, INPUT.operationId);
    assert.equal(Option.isSome(scoped) ? scoped.value.pendingQuestion : "missing", undefined);
    assert.equal(
      Option.isSome(scoped) ? scoped.value.pendingPermission?.requestId : "missing",
      "permission-current",
    );
  }).pipe(
    Effect.provide(
      layer({
        ...current(),
        ...pending,
        runtimeRequests: pending.runtimeRequests.map((request) =>
          request.kind === "user_input"
            ? { ...request, status: "resolved", resolvedAt: AT }
            : request,
        ),
      }),
    ),
  );
});
it.effect(
  "the durable operation message and its exact provider turn prove delivery and completion",
  () =>
    Effect.gen(function* () {
      const harness = yield* Harness;
      assert.equal(yield* harness.inspectDelivery(INPUT), "delivered");
      assert.deepEqual(yield* harness.inspectTerminalOutcome(INPUT), Option.some("completed"));
      const scoped = yield* harness.inspectSession(INPUT.sessionId, INPUT.operationId);
      assert.equal(
        Option.isSome(scoped) ? scoped.value.latestTurn?.turnId : "missing",
        "current-run-turn",
      );
    }).pipe(Effect.provide(layer(current("completed")))),
);
it.effect("a queued current operation cannot inherit the previous run's terminal state", () =>
  Effect.gen(function* () {
    const harness = yield* Harness;
    assert.equal(yield* harness.inspectDelivery(INPUT), "delivered");
    assert.deepEqual(yield* harness.inspectTerminalOutcome(INPUT), Option.none());
    const scoped = yield* harness.inspectSession(INPUT.sessionId, INPUT.operationId);
    assert.equal(Option.isSome(scoped) ? scoped.value.latestTurn : "missing", undefined);
    assert.notEqual(
      Option.isSome(scoped) ? scoped.value.session.state : "missing",
      "needs-recovery-decision",
    );
  }).pipe(
    Effect.provide(
      layer(
        projection({
          messages: [message("current", "current-run")],
          runs: [run("old", "completed"), run("current", "queued", 2)],
        }),
      ),
    ),
  ),
);
it.effect("a mismatched prompt or unavailable operation identity remains unproven", () =>
  Effect.gen(function* () {
    const harness = yield* Harness;
    assert.equal(yield* harness.inspectDelivery(INPUT), "unknown");
    assert.deepEqual(yield* harness.inspectTerminalOutcome(INPUT), Option.none());
    assert.equal(
      yield* harness.inspectDelivery({ ...INPUT, operationId: "missing", message: undefined }),
      "unknown",
    );
  }).pipe(
    Effect.provide(
      layer(
        projection({
          messages: [message("current", "current-run", "different prompt")],
          runs: [run("current", "completed")],
        }),
      ),
    ),
  ),
);
