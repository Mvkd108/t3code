/**
 * A failed provider `turn/start` is recorded by T3 orchestration as an activity
 * but never emitted as a `ProviderRuntimeEvent`; without surfacing it, a
 * dispatched run stays silent after `message-accepted`. `streamEvents` must turn
 * each turn-start failure into a normalized `failed` event for its session.
 */

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { Harness } from "@review-workspace-next/harness";
import { T3Runtime, type T3RuntimeShape } from "./backend.ts";
import { T3HarnessLive } from "./T3Harness.ts";

const FAILURE = {
  eventId: "turn-start-failed:activity-1",
  threadId: "product-thread-1",
  detail: "The 'gpt-6-sol' model is not supported when using Codex with a ChatGPT account.",
  at: "2026-09-27T00:00:00.000Z",
};

function runtimeWithFailure(): T3RuntimeShape {
  return {
    listProviders: Effect.succeed([]),
    getProject: () => Effect.succeed(Option.none()),
    listProjects: () => Effect.succeed([]),
    getThread: () => Effect.succeed(Option.none()),
    dispatch: () => Effect.succeed({ sequence: 1 }),
    streamProviderRuntimeEvents: Stream.empty,
    streamTurnStartFailures: Stream.make(FAILURE),
    createWorktree: () => Effect.die("unused"),
  } as T3RuntimeShape;
}

it.effect("a turn-start failure becomes a normalized failed event for its session", () =>
  Effect.gen(function* () {
    const harness = yield* Harness;
    const events = yield* harness.streamEvents("product-thread-1").pipe(Stream.runCollect);
    assert.equal(events.length, 1);
    const event = events[0]!;
    assert.equal(event.kind, "failed");
    assert.equal(event.sessionId, "product-thread-1");
    if (event.kind === "failed") {
      assert.equal(event.error.includes("not supported"), true);
      assert.equal(event.id, FAILURE.eventId);
    }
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
