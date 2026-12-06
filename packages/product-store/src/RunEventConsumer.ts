import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { NormalizedEvent } from "@review-workspace-next/harness";
import { Harness } from "@review-workspace-next/harness";

import { ProductRun } from "./ProductRun.ts";
import { ProductStore, TERMINAL_RUN_STATES, type ProductRunRecord } from "./ProductStore.ts";

const STREAM_RETRY_DELAY = Duration.seconds(1);
const DAEMON_SCAN_INTERVAL = Duration.seconds(2);

/** Typed stop. Stream failures stay retryable; this one must not restart the fiber. */
class RunConsumerFinished {
  readonly _tag = "RunConsumerFinished";
}

function isRunConsumerFinished(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "RunConsumerFinished"
  );
}

export interface RunEventConsumerShape {
  /**
   * One pass: catch up every in-flight run (restart windows), then subscribe
   * to the harness event stream for each still-active run and apply events.
   * With the real harness this is long-running; with a deterministic scripted
   * harness it completes after the scripted stream ends.
   */
  readonly consumeActiveRuns: Effect.Effect<void, never, never>;
  /** The production daemon: scan for in-flight runs and keep one consumer fiber per active run. */
  readonly start: Effect.Effect<void, never, Scope.Scope>;
}

export class RunEventConsumer extends Context.Service<RunEventConsumer, RunEventConsumerShape>()(
  "@review-workspace-next/product-store/RunEventConsumer",
) {}

function runKey(record: ProductRunRecord): string {
  return `${record.runId}/${record.stepId}`;
}

function refreshInput(
  record: ProductRunRecord,
  now: string,
): {
  readonly runId: string;
  readonly stepId: string;
  readonly now: string;
} {
  return { runId: record.runId, stepId: record.stepId, now };
}

const makeRunEventConsumer = Effect.gen(function* () {
  const store = yield* ProductStore;
  const productRun = yield* ProductRun;
  const harness = yield* Harness;

  const applyEvent = Effect.fn("consumer.applyEvent")(function* (
    record: ProductRunRecord,
    event: NormalizedEvent,
  ) {
    // A session can contain another operation. Stream signals never establish
    // which operation stopped or owns a question; the scoped snapshot does.
    if (
      event.kind === "completed" ||
      event.kind === "failed" ||
      event.kind === "cancelled" ||
      event.kind === "question" ||
      event.kind === "permission-request"
    ) {
      yield* productRun.refreshRun({ runId: record.runId, stepId: record.stepId, now: event.at });
      return;
    }
    if (event.kind === "message-accepted" && event.operationId !== record.commandId) return;
    const current = yield* store.loadRunState(record.runId, record.stepId);
    if (Option.isNone(current)) return;
    const run = current.value;
    if (TERMINAL_RUN_STATES.has(run.state)) return;
    // Idempotent persistence: the event id is the primary key.
    yield* store.saveRunEvent(record.runId, event);

    switch (event.kind) {
      case "message-accepted":
        yield* store.saveRunState({ ...run, state: "running", updatedAt: event.at });
        return;
      default:
        // activity / assistant-message / tool-activity / warning /
        // session-created: already persisted; no state transition.
        return;
    }
  });

  const releaseIfTerminal = Effect.fn("consumer.releaseIfTerminal")(function* (
    record: ProductRunRecord,
  ) {
    const current = yield* store.loadRunState(record.runId, record.stepId);
    // Missing is abandoned. Anything short of a stored terminal state keeps the
    // subscription, including an uncertain stop that must retain the writer lock.
    if (Option.isNone(current) || TERMINAL_RUN_STATES.has(current.value.state)) {
      return yield* Effect.fail(new RunConsumerFinished());
    }
  });

  const consumeRun = Effect.fn("consumer.consumeRun")(function* (record: ProductRunRecord) {
    if (!record.harnessSessionId) return;
    yield* harness.streamEvents(record.harnessSessionId).pipe(
      Stream.runForEach((event) =>
        applyEvent(record, event).pipe(Effect.flatMap(() => releaseIfTerminal(record))),
      ),
      // Recover from temporary stream failure; idempotent application makes
      // a re-subscribe safe (no duplicate state advancement).
      Effect.retry({
        while: (error) => !isRunConsumerFinished(error),
        schedule: Schedule.spaced(STREAM_RETRY_DELAY),
      }),
      Effect.catch(() => Effect.void),
    );
  });

  const consumeActiveRuns: RunEventConsumerShape["consumeActiveRuns"] = Effect.gen(function* () {
    // 1. Catch up every in-flight run (restart windows: no session → create +
    //    send; delivered-but-unrecorded → never resend; terminal → record).
    const inFlight = yield* store.listInFlightRuns();
    const now = yield* Effect.map(DateTime.now, DateTime.formatIso);
    for (const record of inFlight) {
      yield* productRun.refreshRun(refreshInput(record, now)).pipe(Effect.catch(() => Effect.void));
    }
    // 2. Subscribe to the still-active runs' live event streams.
    const active = yield* store.listInFlightRuns();
    const withSessions = active.filter((record) => record.harnessSessionId !== undefined);
    yield* Effect.forEach(withSessions, consumeRun, { concurrency: "unbounded" });
  }).pipe(Effect.catch(() => Effect.void));

  const start: RunEventConsumerShape["start"] = Effect.gen(function* () {
    const activeFibers = yield* Ref.make(new Map<string, Fiber.Fiber<unknown, unknown>>());
    const forget = (key: string, fiber: Fiber.Fiber<unknown, unknown>) =>
      Ref.update(activeFibers, (map) => {
        if (map.get(key) !== fiber) return map;
        const next = new Map(map);
        next.delete(key);
        return next;
      });
    yield* Effect.forever(
      Effect.gen(function* () {
        const inFlight = yield* store.listInFlightRuns();
        const now = yield* Effect.map(DateTime.now, DateTime.formatIso);
        for (const record of inFlight) {
          const key = runKey(record);
          // Catch up even with an active stream: projection persistence can
          // follow its notification, and no further provider event is required.
          yield* productRun
            .refreshRun(refreshInput(record, now))
            .pipe(Effect.catch(() => Effect.void));
          if ((yield* Ref.get(activeFibers)).has(key)) continue;
          const fresh = yield* store.loadRunState(record.runId, record.stepId);
          if (Option.isNone(fresh)) continue;
          const current = fresh.value;
          if (TERMINAL_RUN_STATES.has(current.state) || !current.harnessSessionId) continue;
          yield* Effect.forkScoped(
            Effect.withFiber((fiber) =>
              Ref.update(activeFibers, (map) => new Map(map).set(key, fiber)).pipe(
                Effect.flatMap(() => consumeRun(current)),
                Effect.ensuring(forget(key, fiber)),
              ),
            ),
          );
        }
        // Same scan, after refresh: a silent Stream.never has no event to end
        // itself. Interrupt only the fibers whose runs are no longer in-flight.
        const live = new Set((yield* store.listInFlightRuns()).map(runKey));
        for (const [key, fiber] of yield* Ref.get(activeFibers)) {
          if (!live.has(key)) yield* Fiber.interrupt(fiber);
        }
        yield* Effect.sleep(DAEMON_SCAN_INTERVAL);
      }).pipe(Effect.catch(() => Effect.void)),
    ).pipe(Effect.forkScoped);
  });

  return { consumeActiveRuns, start };
});

export const RunEventConsumerLive = Layer.effect(RunEventConsumer, makeRunEventConsumer);

/**
 * The production daemon: run `RunEventConsumer.start` under the server scope
 * so each active run gets a persistent consumer fiber and new runs are picked
 * up on the scan interval.
 */
export const RunEventConsumerDaemonLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const consumer = yield* RunEventConsumer;
    yield* consumer.start;
  }),
);
