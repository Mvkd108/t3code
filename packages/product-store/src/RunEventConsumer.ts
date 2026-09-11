/**
 * Server-owned background run event consumer.
 *
 * Normal operation must not depend on the UI repeatedly requesting refreshes.
 * This service subscribes to the provider-neutral harness event stream,
 * persists normalized events as they arrive (idempotent by event id),
 * advances the run state machine durably, releases leases on every terminal
 * outcome, resumes active runs after a restart, and recovers from temporary
 * stream failure. It never resends a completed operation and never executes a
 * step twice merely because an acknowledgement was lost.
 */

import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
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

function refreshInput(record: ProductRunRecord): {
  readonly runId: string;
  readonly stepId: string;
  readonly now: string;
} {
  return { runId: record.runId, stepId: record.stepId, now: record.updatedAt };
}

const makeRunEventConsumer = Effect.gen(function* () {
  const store = yield* ProductStore;
  const productRun = yield* ProductRun;
  const harness = yield* Harness;

  const applyEvent = Effect.fn("consumer.applyEvent")(function* (
    record: ProductRunRecord,
    event: NormalizedEvent,
  ) {
    // Idempotent persistence: the event id is the primary key.
    yield* store.saveRunEvent(record.runId, event);
    const current = yield* store.loadRunState(record.runId, record.stepId);
    if (Option.isNone(current)) return;
    const run = current.value;
    if (TERMINAL_RUN_STATES.has(run.state)) return;

    switch (event.kind) {
      case "message-accepted":
        yield* store.saveRunState({ ...run, state: "running", updatedAt: event.at });
        return;
      case "question":
        yield* store.saveRunState({ ...run, state: "blocked-on-question", updatedAt: event.at });
        return;
      case "permission-request":
        yield* store.saveRunState({ ...run, state: "blocked-on-permission", updatedAt: event.at });
        return;
      case "completed":
      case "failed":
      case "cancelled": {
        const dispatch = yield* store.getDispatch(run.runId, run.stepId);
        yield* store.markDispatchOutcome(
          run.runId,
          run.stepId,
          event.kind,
          event.at,
          event.kind === "failed" ? event.error : undefined,
        );
        if (Option.isSome(dispatch)) {
          yield* store.release(
            dispatch.value.leaseId,
            dispatch.value.leaseHeartbeatToken,
            event.at,
          );
        }
        yield* store.saveRunState({
          ...run,
          state: event.kind,
          terminalAt: event.at,
          updatedAt: event.at,
        });
        return;
      }
      default:
        // activity / assistant-message / tool-activity / warning /
        // session-created: already persisted; no state transition.
        return;
    }
  });

  const consumeRun = Effect.fn("consumer.consumeRun")(function* (record: ProductRunRecord) {
    if (!record.harnessSessionId) return;
    yield* harness.streamEvents(record.harnessSessionId).pipe(
      Stream.runForEach((event) => applyEvent(record, event)),
      // Recover from temporary stream failure; idempotent application makes
      // a re-subscribe safe (no duplicate state advancement).
      Effect.retry({
        while: () => true,
        schedule: Schedule.spaced(STREAM_RETRY_DELAY),
      }),
      Effect.catch(() => Effect.void),
    );
  });

  const consumeActiveRuns: RunEventConsumerShape["consumeActiveRuns"] = Effect.gen(function* () {
    // 1. Catch up every in-flight run (restart windows: no session → create +
    //    send; delivered-but-unrecorded → never resend; terminal → record).
    const inFlight = yield* store.listInFlightRuns();
    for (const record of inFlight) {
      yield* productRun.refreshRun(refreshInput(record)).pipe(Effect.catch(() => Effect.void));
    }
    // 2. Subscribe to the still-active runs' live event streams.
    const active = yield* store.listInFlightRuns();
    const withSessions = active.filter((record) => record.harnessSessionId !== undefined);
    yield* Effect.forEach(withSessions, consumeRun, { concurrency: "unbounded" });
  }).pipe(Effect.catch(() => Effect.void));

  const start: RunEventConsumerShape["start"] = Effect.gen(function* () {
    const activeFibers = yield* Ref.make(new Set<string>());
    yield* Effect.forever(
      Effect.gen(function* () {
        const inFlight = yield* store.listInFlightRuns();
        for (const record of inFlight) {
          const key = runKey(record);
          const seen = yield* Ref.get(activeFibers);
          if (seen.has(key)) continue;
          // Catch up this run (restart windows) before subscribing.
          yield* productRun.refreshRun(refreshInput(record)).pipe(Effect.catch(() => Effect.void));
          const fresh = yield* store.loadRunState(record.runId, record.stepId);
          if (Option.isNone(fresh)) continue;
          const current = fresh.value;
          if (TERMINAL_RUN_STATES.has(current.state)) continue;
          if (!current.harnessSessionId) continue;
          yield* Ref.update(activeFibers, (set) => new Set(set).add(key));
          yield* Effect.forkScoped(
            consumeRun(current).pipe(
              Effect.ensuring(
                Ref.update(activeFibers, (set) => {
                  const next = new Set(set);
                  next.delete(key);
                  return next;
                }),
              ),
            ),
          );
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
