/**
 * Product dispatch: the durable dispatch gate.
 *
 * A step is dispatched only after the stored approved plan is re-validated,
 * a durable canonical worktree lease is held, and the exact provider/model
 * from the plan's immutable execution target is pinned. Dispatch is recorded
 * so replay surfaces in-flight steps instead of resending them, and a second
 * command for the same run/step is refused (duplicate-command behavior).
 */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

import type { ValidationError } from "@review-workspace-next/product-domain";

import type { ProductStoreFailure } from "./errors.ts";

export interface PrepareDispatchInput {
  readonly planId: string;
  readonly stepId: string;
  readonly threadId: string;
  readonly commandId: string;
  readonly now: string;
  /**
   * Worktree path for a `create-isolated` step. For an `existing` step the
   * pinned path from the approved plan is authoritative and this is ignored.
   */
  readonly worktreePath?: string | undefined;
  readonly agentProfiles: ReadonlySet<string>;
  /** Provider-instance → capability set, passed to `validatePlan`. */
  readonly capabilities?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
}

export interface PreparedDispatch {
  readonly runId: string;
  readonly stepId: string;
  readonly planId: string;
  readonly commandId: string;
  readonly threadId: string;
  readonly worktreePath: string;
  readonly providerInstanceId: string;
  readonly providerModelId: string;
  readonly modelSelection: { readonly instanceId: string; readonly model: string };
}

export interface CompleteDispatchInput {
  readonly runId: string;
  readonly stepId: string;
  readonly status: "completed" | "failed";
  readonly finishedAt: string;
  readonly detail?: string | undefined;
}

export type ProductDispatchError =
  | { readonly kind: "unknown-plan"; readonly planId: string }
  | { readonly kind: "unknown-step"; readonly stepId: string }
  | { readonly kind: "unapproved"; readonly planId: string }
  | {
      readonly kind: "invalid-plan";
      readonly planId: string;
      readonly errors: ReadonlyArray<ValidationError>;
    }
  | { readonly kind: "worktree-required"; readonly stepId: string }
  | {
      readonly kind: "budget-exceeded";
      readonly planId: string;
      readonly reasons: ReadonlyArray<string>;
    }
  | { readonly kind: "lease-held"; readonly worktreePath: string; readonly holderId: string }
  | {
      readonly kind: "already-dispatched";
      readonly runId: string;
      readonly stepId: string;
      readonly commandId: string;
    }
  | {
      readonly kind: "duplicate-command";
      readonly runId: string;
      readonly stepId: string;
      readonly commandId: string;
    };

export interface ReconcileResult {
  readonly inFlightDispatches: ReadonlyArray<{
    readonly runId: string;
    readonly stepId: string;
    readonly commandId: string;
    readonly worktreePath: string;
    readonly providerInstanceId: string;
    readonly providerModelId: string;
    readonly dispatchedAt: string;
  }>;
  readonly activeLeases: ReadonlyArray<{
    readonly leaseId: string;
    readonly worktreePath: string;
    readonly kind: "writer" | "reader";
    readonly holderId: string;
    readonly acquiredAt: string;
    readonly heartbeatAt: string;
  }>;
}

export interface ProductDispatchShape {
  /** Validate the stored approved plan, hold the durable lease, and record the dispatch. */
  readonly prepareDispatch: (
    input: PrepareDispatchInput,
  ) => Effect.Effect<PreparedDispatch, ProductDispatchError | ProductStoreFailure>;

  /** Mark a dispatched step terminal and release its writer lease. */
  readonly completeDispatch: (
    input: CompleteDispatchInput,
  ) => Effect.Effect<void, ProductDispatchError | ProductStoreFailure>;

  /** Replay surface after a host restart: in-flight dispatches and active leases. */
  readonly reconcile: () => Effect.Effect<ReconcileResult, ProductStoreFailure>;
}

export class ProductDispatch extends Context.Service<ProductDispatch, ProductDispatchShape>()(
  "@review-workspace-next/product-store/ProductDispatch",
) {}
