/**
 * Durable pipeline scheduler implementation.
 *
 * The scheduler never guesses about delivery: it relies on `ProductRun`'s
 * persisted dispatch intent and restart reconciliation, and it only dispatches
 * a step that has no run record. A step whose dispatch fails without creating
 * a run is recorded as a failed run so downstream work is blocked and the
 * failure is visible. The background pass reconciles every approved plan on
 * the scan interval, so a restart neither loses nor repeats a step.
 */

import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { computePlanFingerprint, type StructuredPlan } from "@review-workspace-next/product-domain";

import type { ProductRunRecord } from "./ProductStore.ts";
import { ProductStore } from "./ProductStore.ts";
import { ProductRun } from "./ProductRun.ts";
import {
  buildPipelineStatus,
  derivePipelineState,
  isStepReady,
  PipelineScheduler,
  stepCommandId,
  type PipelineSchedulerShape,
  type PipelineState,
  type PipelineStatus,
} from "./PipelineScheduler.ts";
import type { ProductStoreFailure } from "./errors.ts";

const DISPATCH_CONCURRENCY = 4;
const DAEMON_SCAN_INTERVAL = Duration.seconds(2);

type LoadedPipeline = {
  readonly state: "planned" | "running" | "complete" | "failed" | "cancelled";
  readonly startedAt?: string | undefined;
  readonly terminalAt?: string | undefined;
};

function runsByStep(runs: ReadonlyArray<ProductRunRecord>): ReadonlyMap<string, ProductRunRecord> {
  return new Map(runs.map((run) => [run.stepId, run]));
}

function isTerminalPipeline(state: PipelineState | undefined): boolean {
  return state === "complete" || state === "failed" || state === "cancelled";
}

function recordDispatchFailure(
  store: ProductStore["Service"],
  plan: StructuredPlan,
  stepId: string,
  now: string,
  detail: string,
): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const step = plan.steps.find((candidate) => candidate.id === stepId);
    if (!step) return;
    const existing = yield* store
      .loadRunState(plan.planId, stepId)
      .pipe(Effect.catch(() => Effect.succeed(Option.none<ProductRunRecord>())));
    // A run already exists (e.g. a restart race surfaced already-dispatched):
    // the step is in flight, never overwrite it with a failure.
    if (Option.isSome(existing)) return;
    yield* store
      .saveRunState({
        runId: plan.planId,
        planId: plan.planId,
        stepId,
        planFingerprint: computePlanFingerprint(plan),
        commandId: stepCommandId(plan.planId, stepId),
        ...(step.target.projectId !== undefined ? { projectId: step.target.projectId } : {}),
        worktreePath:
          step.target.worktreePolicy.mode === "existing"
            ? step.target.worktreePolicy.worktreePath
            : "",
        providerInstanceId: step.target.providerInstanceId,
        providerModelId: step.target.providerModelId,
        message: step.objective,
        state: "failed",
        createdAt: now,
        updatedAt: now,
        terminalAt: now,
        errorDetail: detail,
      })
      .pipe(Effect.catch(() => Effect.void));
  });
}

function startStep(
  store: ProductStore["Service"],
  productRun: ProductRun["Service"],
  plan: StructuredPlan,
  stepId: string,
  now: string,
): Effect.Effect<void, never> {
  return productRun
    .startRun({
      planId: plan.planId,
      stepId,
      commandId: stepCommandId(plan.planId, stepId),
      projectId: plan.steps.find((candidate) => candidate.id === stepId)?.target.projectId,
      now,
    })
    .pipe(
      Effect.matchEffect({
        onSuccess: () => Effect.void,
        onFailure: (error) =>
          recordDispatchFailure(
            store,
            plan,
            stepId,
            now,
            typeof error === "object" && error !== null && "kind" in error
              ? String((error as { readonly kind: string }).kind)
              : String(error),
          ),
      }),
    );
}

const makePipelineScheduler = Effect.gen(function* () {
  const store = yield* ProductStore;
  const productRun = yield* ProductRun;

  const reconcile = (
    planId: string,
    now: string,
  ): Effect.Effect<PipelineStatus, ProductStoreFailure> =>
    Effect.gen(function* () {
      const stored = yield* store.loadPlan(planId);
      if (Option.isNone(stored)) {
        return {
          planId,
          state: "planned",
          approvalState: "draft",
          startedAt: undefined,
          terminalAt: undefined,
          steps: [],
        } satisfies PipelineStatus;
      }
      const plan = stored.value;
      const pipeline = yield* store.loadPipelineState(planId);
      const loadedPipeline: LoadedPipeline | undefined = Option.getOrUndefined(pipeline);
      const previousState: PipelineState | undefined = loadedPipeline?.state;
      const terminal = isTerminalPipeline(previousState);

      if (plan.approval.state === "approved" && !terminal) {
        const runs = yield* store.listRunsByPlan(planId);
        const byStep = runsByStep(runs);

        const ready = plan.steps.filter((step) => isStepReady(step, byStep));
        yield* Effect.forEach(ready, (step) => startStep(store, productRun, plan, step.id, now), {
          concurrency: DISPATCH_CONCURRENCY,
        });

        const freshRuns = yield* store.listRunsByPlan(planId);
        const freshByStep = runsByStep(freshRuns);
        const cancelled = previousState === "cancelled";
        const state = derivePipelineState(plan, freshByStep, cancelled);
        if (state !== previousState) {
          yield* store.setPipelineState(planId, state, now);
        }
        return buildPipelineStatus(
          plan,
          freshByStep,
          state,
          cancelled,
          loadedPipeline?.startedAt ?? now,
          state === "complete" || state === "failed" || state === "cancelled" ? now : undefined,
        );
      }

      const runs = yield* store.listRunsByPlan(planId);
      return buildPipelineStatus(
        plan,
        runsByStep(runs),
        loadedPipeline?.state ?? "planned",
        loadedPipeline?.state === "cancelled",
        loadedPipeline?.startedAt,
        loadedPipeline?.terminalAt,
      );
    });

  const startPipeline: PipelineSchedulerShape["startPipeline"] = (planId, now) =>
    Effect.gen(function* () {
      const stored = yield* store.loadPlan(planId);
      if (Option.isNone(stored)) {
        return yield* Effect.fail({ kind: "unknown-plan", planId } as const);
      }
      if (stored.value.approval.state !== "approved") {
        return yield* Effect.fail({ kind: "unapproved", planId } as const);
      }
      return yield* reconcile(planId, now);
    });

  const reconcileAll: PipelineSchedulerShape["reconcileAll"] = (now) =>
    Effect.gen(function* () {
      const planIds = yield* store.listPlanIds();
      yield* Effect.forEach(
        planIds,
        (planId) => reconcile(planId, now).pipe(Effect.catch(() => Effect.void)),
        { concurrency: 2 },
      );
    });

  const getPipeline: PipelineSchedulerShape["getPipeline"] = (planId) =>
    Effect.gen(function* () {
      const stored = yield* store.loadPlan(planId);
      if (Option.isNone(stored)) return Option.none();
      const pipeline = yield* store.loadPipelineState(planId);
      const loadedPipeline = Option.getOrUndefined(pipeline);
      const runs = yield* store.listRunsByPlan(planId);
      return Option.some(
        buildPipelineStatus(
          stored.value,
          runsByStep(runs),
          loadedPipeline?.state ?? "planned",
          loadedPipeline?.state === "cancelled",
          loadedPipeline?.startedAt,
          loadedPipeline?.terminalAt,
        ),
      );
    });

  const cancelPipeline: PipelineSchedulerShape["cancelPipeline"] = (planId, now) =>
    Effect.gen(function* () {
      const stored = yield* store.loadPlan(planId);
      if (Option.isNone(stored)) {
        return yield* Effect.fail({ kind: "unknown-plan", planId } as const);
      }
      if (stored.value.approval.state !== "approved") {
        return yield* Effect.fail({ kind: "unapproved", planId } as const);
      }
      const runs = yield* store.listRunsByPlan(planId);
      const inFlight = runs.filter(
        (run) => !["completed", "failed", "cancelled"].includes(run.state),
      );
      yield* Effect.forEach(
        inFlight,
        (run) =>
          Effect.gen(function* () {
            yield* productRun
              .cancelRun({ runId: run.runId, stepId: run.stepId, now })
              .pipe(Effect.catch(() => Effect.void));
            // Pull the cancelled terminal turn into durable run state. In
            // production the event consumer does this; do it here so the
            // pipeline state is immediately accurate and restart-safe.
            yield* productRun
              .refreshRun({ runId: run.runId, stepId: run.stepId, now })
              .pipe(Effect.catch(() => Effect.void));
          }),
        { concurrency: DISPATCH_CONCURRENCY },
      );
      yield* store.setPipelineState(planId, "cancelled", now);
      const fresh = yield* store.listRunsByPlan(planId);
      return buildPipelineStatus(
        stored.value,
        runsByStep(fresh),
        "cancelled",
        true,
        undefined,
        now,
      );
    });

  return { startPipeline, reconcileAll, getPipeline, cancelPipeline };
});

export const PipelineSchedulerLive = Layer.effect(PipelineScheduler, makePipelineScheduler);

/**
 * The production scheduler daemon: reconcile every approved plan on the scan
 * interval so the approved pipeline advances without the operator pressing
 * Start per step and survives restarts without losing or repeating a step.
 */
export const PipelineSchedulerDaemonLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const scheduler = yield* PipelineScheduler;
    yield* Effect.forever(
      scheduler.reconcileAll(DateTime.formatIso(yield* DateTime.now)).pipe(
        Effect.andThen(Effect.sleep(DAEMON_SCAN_INTERVAL)),
        Effect.catch(() => Effect.void),
      ),
    ).pipe(Effect.forkScoped);
  }),
);
