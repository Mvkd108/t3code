/**
 * Product run: the production dispatch execution service.
 *
 * Runs an approved stored plan step to an actual provider turn through the
 * provider-neutral harness contract:
 *
 *   Approved stored plan → server validation → writer lease → durable dispatch
 *   intent → harness session/turn → normalized events → durable run state →
 *   terminal outcome and lease release.
 *
 * Everything that authorizes execution is server-derived. The client may only
 * supply the plan action and an idempotency key; forged capability sets,
 * arbitrary agent profiles, provider health claims, and worktree paths cannot
 * influence execution.
 */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import type { TargetCatalogueError, ValidationError } from "@review-workspace-next/product-domain";
import type { NormalizedEvent } from "@review-workspace-next/harness";
import type { ProductRunRecord, ProductRunState } from "./ProductStore.ts";
import type { ProductStoreFailure } from "./errors.ts";

export interface StartRunInput {
  readonly planId: string;
  readonly stepId: string;
  /** Client idempotency key; the only client-supplied execution identity. */
  readonly commandId: string;
  /** Client-requested target preference; the server validates it exists. */
  readonly projectId?: string | undefined;
  readonly now: string;
}

export interface RunKey {
  readonly runId: string;
  readonly stepId: string;
}

export interface RunSummary {
  readonly run: ProductRunRecord;
  readonly events: ReadonlyArray<NormalizedEvent>;
}

export interface AnswerQuestionInput extends RunKey {
  readonly requestId: string;
  /** One answer per native question id in the request. */
  readonly answers: ReadonlyArray<{ readonly questionId: string; readonly answer: unknown }>;
}

export interface AnswerPermissionInput extends RunKey {
  readonly requestId: string;
  readonly decision: string;
}

export interface CancelRunInput extends RunKey {
  readonly now: string;
}

/**
 * Operator recovery for a run whose provider is silent: the run cannot reach a
 * terminal state because the provider never acknowledges the interrupt, so its
 * writer lease is held. This path terminates the product run but retains its
 * writer lease until provider stop is confirmed. It sends nothing to the
 * provider and requires an explicit acknowledgement.
 */
export interface ForceTerminateRunInput extends RunKey {
  readonly decision: "cancelled" | "failed";
  readonly reason: string;
  readonly acknowledgeProviderMayBeLive: boolean;
  readonly now: string;
}

export interface DecideRecoveryInput extends RunKey {
  /**
   * "resume" records the message as delivered and continues monitoring the
   * same session (the operator confirms the provider has it). "fail",
   * "complete", and "cancel" end the run in that terminal state while
   * retaining the writer lease. Every decision is persisted as an event.
   */
  readonly decision: "resume" | "fail" | "complete" | "cancel";
  readonly reason: string;
  readonly now: string;
}

export interface RefreshRunInput extends RunKey {
  readonly now: string;
}

export interface ReconcileRunEntry {
  readonly runId: string;
  readonly stepId: string;
  readonly state: ProductRunState;
}

export type ProductRunError =
  | { readonly kind: "unknown-plan"; readonly planId: string }
  | { readonly kind: "unknown-step"; readonly stepId: string }
  | { readonly kind: "unapproved"; readonly planId: string }
  | { readonly kind: "stale-approval"; readonly planId: string }
  | {
      readonly kind: "invalid-plan";
      readonly planId: string;
      readonly errors: ReadonlyArray<ValidationError>;
    }
  | {
      readonly kind: "target-invalid";
      readonly planId: string;
      readonly errors: ReadonlyArray<TargetCatalogueError>;
    }
  | {
      readonly kind: "dependency-incomplete";
      readonly stepId: string;
      readonly dependencies: ReadonlyArray<string>;
    }
  | { readonly kind: "worktree-required"; readonly stepId: string }
  | { readonly kind: "project-required"; readonly detail: string }
  | { readonly kind: "lease-held"; readonly worktreePath: string; readonly holderId: string }
  | {
      readonly kind: "budget-exceeded";
      readonly planId: string;
      readonly reasons: ReadonlyArray<string>;
    }
  | {
      readonly kind: "already-dispatched";
      readonly planId: string;
      readonly stepId: string;
      readonly commandId: string;
    }
  | {
      readonly kind: "duplicate-command";
      readonly planId: string;
      readonly stepId: string;
      readonly commandId: string;
    }
  | { readonly kind: "harness-failed"; readonly operation: string; readonly detail: string }
  | { readonly kind: "run-not-found"; readonly runId: string; readonly stepId: string }
  | { readonly kind: "recovery-not-pending"; readonly runId: string; readonly stepId: string }
  | {
      readonly kind: "run-already-terminal";
      readonly runId: string;
      readonly stepId: string;
      readonly state: ProductRunState;
    }
  | { readonly kind: "operator-acknowledgement-required" }
  | { readonly kind: "reason-required" };

export interface ProductRunShape {
  /** Start an approved step: validate, lease, record intent, create the harness session, send the exact approved message. */
  readonly startRun: (
    input: StartRunInput,
  ) => Effect.Effect<RunSummary, ProductRunError | ProductStoreFailure>;

  readonly getRun: (key: RunKey) => Effect.Effect<Option.Option<RunSummary>, ProductStoreFailure>;

  /** Answer a blocked question on the run's original session. */
  readonly answerQuestion: (
    input: AnswerQuestionInput,
  ) => Effect.Effect<void, ProductRunError | ProductStoreFailure>;

  /** Answer a permission request on the run's original session. */
  readonly answerPermission: (
    input: AnswerPermissionInput,
  ) => Effect.Effect<void, ProductRunError | ProductStoreFailure>;

  /** Cancel the running operation on the run's original session. */
  readonly cancelRun: (
    input: CancelRunInput,
  ) => Effect.Effect<void, ProductRunError | ProductStoreFailure>;

  /**
   * Force a non-terminal run whose provider is silent to a terminal state.
   * Retains its writer lease because the provider may still be live. Sends
   * nothing to the provider and requires explicit acknowledgement.
   */
  readonly forceTerminateRun: (
    input: ForceTerminateRunInput,
  ) => Effect.Effect<void, ProductRunError | ProductStoreFailure>;

  /**
   * Resolve an ambiguous-delivery run explicitly: the operator either confirms
   * delivery (resume) or terminates the run (fail/complete/cancel). Persisted
   * as a recovery-decision event; terminal decisions retain the lease until
   * the provider is independently confirmed stopped.
   */
  readonly decideRecovery: (
    input: DecideRecoveryInput,
  ) => Effect.Effect<void, ProductRunError | ProductStoreFailure>;

  /** Release a quarantined lease only after the original provider reports a terminal turn. */
  readonly confirmProviderStop: (
    input: RefreshRunInput,
  ) => Effect.Effect<boolean, ProductRunError | ProductStoreFailure>;

  /** Pull current harness state into the durable run state (restart reconciliation). */
  readonly refreshRun: (
    input: RefreshRunInput,
  ) => Effect.Effect<RunSummary, ProductRunError | ProductStoreFailure>;

  /** Reconcile every in-flight run after a restart. */
  readonly reconcile: (
    now: string,
  ) => Effect.Effect<ReadonlyArray<ReconcileRunEntry>, ProductStoreFailure>;
}

export class ProductRun extends Context.Service<ProductRun, ProductRunShape>()(
  "@review-workspace-next/product-store/ProductRun",
) {}
