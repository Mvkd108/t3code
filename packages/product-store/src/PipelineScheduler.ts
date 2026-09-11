/**
 * Durable pipeline scheduler.
 *
 * An approved multi-step plan runs as one pipeline: the scheduler dispatches
 * dependency-free steps, starts dependent steps only after their prerequisites
 * complete successfully, runs independent steps concurrently when safe, and
 * stops downstream work when a dependency fails. Every writer gets its own
 * registered worktree; one writer lease per canonical worktree is enforced at
 * dispatch. Dispatch intent is persisted by `ProductRun` before provider
 * delivery, so restart reconciliation never duplicates a step. The pipeline
 * pauses only on a defined question, permission, or review gate, and it never
 * creates human acceptance. Cancellation stops the pipeline without claiming
 * that committed side effects were reverted.
 */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { PlanApproval, StructuredPlan } from "@review-workspace-next/product-domain";

import type { ProductRunRecord, ProductRunState } from "./ProductStore.ts";
import type { ProductStoreFailure } from "./errors.ts";

export type PipelineState = "planned" | "running" | "complete" | "failed" | "cancelled";

export interface StepPipelineStatus {
  readonly stepId: string;
  readonly state: "pending" | "in-flight" | "completed" | "failed" | "cancelled" | "blocked";
  readonly runState: ProductRunState | undefined;
  readonly dependencies: ReadonlyArray<string>;
  readonly worktreePath: string | undefined;
  readonly errorDetail: string | undefined;
}

export interface PipelineStatus {
  readonly planId: string;
  readonly state: PipelineState;
  readonly approvalState: PlanApproval["state"];
  readonly startedAt: string | undefined;
  readonly terminalAt: string | undefined;
  readonly steps: ReadonlyArray<StepPipelineStatus>;
}

export type PipelineSchedulerError =
  | { readonly kind: "unknown-plan"; readonly planId: string }
  | { readonly kind: "unapproved"; readonly planId: string }
  | {
      readonly kind: "dispatch-failed";
      readonly planId: string;
      readonly stepId: string;
      readonly detail: string;
    };

export interface PipelineSchedulerShape {
  /**
   * Kick an approved plan's pipeline: dispatch every currently-ready step
   * (idempotent; a step that already has a run record is never re-dispatched).
   */
  readonly startPipeline: (
    planId: string,
    now: string,
  ) => Effect.Effect<PipelineStatus, PipelineSchedulerError | ProductStoreFailure>;

  /** Background pass: schedule ready steps for every approved plan. */
  readonly reconcileAll: (now: string) => Effect.Effect<void, ProductStoreFailure>;

  readonly getPipeline: (
    planId: string,
  ) => Effect.Effect<Option.Option<PipelineStatus>, ProductStoreFailure>;

  /** Cancel every non-terminal step. Committed side effects are not reverted. */
  readonly cancelPipeline: (
    planId: string,
    now: string,
  ) => Effect.Effect<PipelineStatus, PipelineSchedulerError | ProductStoreFailure>;
}

export class PipelineScheduler extends Context.Service<PipelineScheduler, PipelineSchedulerShape>()(
  "@review-workspace-next/product-store/PipelineScheduler",
) {}

/** Stable idempotency identity per approved step. */
export function stepCommandId(planId: string, stepId: string): string {
  return `${planId}::${stepId}`;
}

/** Derive a step's pipeline state from its run record. */
export function stepPipelineState(run: ProductRunRecord | undefined): StepPipelineStatus["state"] {
  if (!run) return "pending";
  switch (run.state) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "blocked-on-question":
    case "blocked-on-permission":
      return "blocked";
    default:
      return "in-flight";
  }
}

/** A step is ready when it has no run yet and every dependency completed. */
export function isStepReady(
  step: { readonly id: string; readonly dependencies: ReadonlyArray<string> },
  runs: ReadonlyMap<string, ProductRunRecord>,
): boolean {
  if (runs.has(step.id)) return false;
  return step.dependencies.every((dependency) => {
    const run = runs.get(dependency);
    return run !== undefined && run.state === "completed";
  });
}

/**
 * Derive the plan-level pipeline state from its steps. A step blocked on a
 * question or permission keeps the pipeline `running`; a failed or cancelled
 * step makes the pipeline `failed` or `cancelled`; every step completed makes
 * it `complete`; otherwise it stays `planned` (nothing dispatched yet).
 */
export function derivePipelineState(
  plan: StructuredPlan,
  runs: ReadonlyMap<string, ProductRunRecord>,
  cancelled: boolean,
): PipelineState {
  if (cancelled) return "cancelled";
  const statuses = plan.steps.map((step) => stepPipelineState(runs.get(step.id)));
  if (statuses.some((status) => status === "failed")) return "failed";
  if (statuses.some((status) => status === "cancelled")) return "cancelled";
  if (statuses.some((status) => status === "in-flight" || status === "blocked")) return "running";
  if (statuses.length > 0 && statuses.every((status) => status === "completed")) return "complete";
  return "planned";
}

export function buildPipelineStatus(
  plan: StructuredPlan,
  runs: ReadonlyMap<string, ProductRunRecord>,
  state: PipelineState,
  cancelled: boolean,
  startedAt: string | undefined,
  terminalAt: string | undefined,
): PipelineStatus {
  return {
    planId: plan.planId,
    state: cancelled ? "cancelled" : state,
    approvalState: plan.approval.state,
    startedAt,
    terminalAt,
    steps: plan.steps.map((step) => {
      const run = runs.get(step.id);
      return {
        stepId: step.id,
        state: stepPipelineState(run),
        runState: run?.state,
        dependencies: step.dependencies,
        worktreePath: run?.worktreePath,
        errorDetail: run?.errorDetail,
      };
    }),
  };
}
