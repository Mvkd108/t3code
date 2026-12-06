/** V2 domain updates wake the consumer; operation-linked snapshots establish terminal proof. */
import { EventId, ThreadId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { Harness } from "@review-workspace-next/harness";
import { T3Runtime, type T3RuntimeShape } from "./backend.ts";
import { T3HarnessLive } from "./T3Harness.ts";
import { AT, message, projection, run, startFailure } from "./testing.ts";

const failedRun = run("current", "failed");
const FAILURE: OrchestrationV2DomainEvent = {
  id: EventId.make("turn-start-failed:activity-1"),
  threadId: ThreadId.make("session"),
  occurredAt: AT,
  type: "run.updated",
  payload: failedRun,
};
function runtimeWithFailure(): T3RuntimeShape {
  return {
    listProviders: Effect.succeed([]),
    getProject: () => Effect.succeed(Option.none()),
    listProjects: () => Effect.succeed([]),
    getThread: () =>
      Effect.succeed(
        Option.some(
          projection({
            runs: [failedRun],
            messages: [message("current", "current-run")],
            providerTurns: [],
            turnItems: [startFailure("current")],
          }),
        ),
      ),
    dispatch: () => Effect.succeed({ sequence: 1 }),
    isOperationQuiescent: () => Effect.succeed(true),
    streamDomainEvents: Stream.make(FAILURE),
    inspectWorktree: () => Effect.succeed({ head: "fixture-baseline" }),
    createWorktree: () => Effect.die("unused"),
  };
}
it.effect(
  "a turn-start failure wakes its session and is recovered from an exact failed-run receipt",
  () =>
    Effect.gen(function* () {
      const harness = yield* Harness;
      const events = yield* harness.streamEvents("session").pipe(Stream.runCollect);
      assert.equal(events.length, 1);
      const event = events[0]!;
      assert.equal(event.kind, "activity");
      assert.equal(event.sessionId, "session");
      assert.equal(event.id, FAILURE.id);
      assert.deepEqual(
        yield* harness.inspectTerminalOutcome({
          sessionId: "session",
          operationId: "current",
          message: "same prompt",
        }),
        Option.some("failed"),
      );
      const snapshot = yield* harness.inspectSession("session", "current");
      assert.equal(
        Option.isSome(snapshot)
          ? snapshot.value.latestTurn?.error?.includes("not supported")
          : false,
        true,
      );
    }).pipe(
      Effect.provide(
        T3HarnessLive.pipe(Layer.provide(Layer.succeed(T3Runtime, runtimeWithFailure()))),
      ),
    ),
);
it.effect("a turn-start failure for another session is filtered out", () =>
  Effect.gen(function* () {
    const harness = yield* Harness;
    const events = yield* harness.streamEvents("some-other-session").pipe(Stream.runCollect);
    assert.equal(events.length, 0);
  }).pipe(
    Effect.provide(
      T3HarnessLive.pipe(Layer.provide(Layer.succeed(T3Runtime, runtimeWithFailure()))),
    ),
  ),
);
