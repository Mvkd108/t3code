/**
 * StructuredPlan is the validated, approval-gated unit of work.
 *
 * A controller produces one from a natural-language objective; the plan is
 * validated structurally, resolved to exact execution targets, rendered for
 * approval, and only then dispatched. An approved plan is immutable.
 */

import type { ResolvedExecutionTarget } from "./executionTarget.ts";
import type { ExecutionBudget } from "./budget.ts";

export type ApprovalAction = "approved" | "rejected" | "revised";

export interface PlanApproval {
  readonly state: "draft" | "awaiting-approval" | "approved" | "rejected" | "revised";
  readonly approvedAt?: string | undefined;
  readonly approvedBy?: string | undefined;
  readonly rejectionReason?: string | undefined;
  /** Plan id this plan revises. */
  readonly revisionOf?: string | undefined;
  readonly revisedAt?: string | undefined;
  /**
   * Fingerprint of the exact plan the operator reviewed. Dispatch compares the
   * stored plan's fingerprint against this so a plan edited after review can
   * never execute under a stale approval.
   */
  readonly planFingerprint?: string | undefined;
}

export interface PermissionRequest {
  readonly permission: string;
  readonly justification: string;
}

export interface RiskNote {
  readonly risk: string;
  readonly mitigation?: string | undefined;
}

export interface PlanStep {
  readonly executionTimeoutMs?: number | undefined;
  readonly id: string;
  readonly objective: string;
  readonly roles: ReadonlyArray<string>;
  readonly target: ResolvedExecutionTarget;
  readonly dependencies: ReadonlyArray<string>;
  /** Steps sharing a parallel group may execute concurrently. */
  readonly parallelGroup?: string | undefined;
  readonly requestedPermissions: ReadonlyArray<PermissionRequest>;
  readonly risks: ReadonlyArray<RiskNote>;
  /** Server-owned trusted check definition ids required for this step. */
  readonly requiredChecks?: ReadonlyArray<string> | undefined;
  /**
   * Server-owned trusted check ids run for information only. They are executed
   * and recorded exactly like required checks, and shown separately, but a
   * failure never blocks acceptance.
   */
  readonly advisoryChecks?: ReadonlyArray<string> | undefined;
}

export interface StructuredPlan {
  readonly framework?:
    | { readonly frameworkId: string; readonly version: number; readonly fingerprint: string }
    | undefined;
  readonly planId: string;
  readonly objective: string;
  readonly createdAt: string;
  readonly steps: ReadonlyArray<PlanStep>;
  readonly approval: PlanApproval;
  readonly requestedPermissions: ReadonlyArray<PermissionRequest>;
  readonly risks: ReadonlyArray<RiskNote>;
  /** Run/step this plan is a correction of, when created by the review loop. */
  readonly parentRunId?: string | undefined;
  /** The step of the parent run this plan corrects. */
  readonly parentStepId?: string | undefined;
  /**
   * The deterministic route proposal this plan implements, when built from a
   * routing suggestion. It links the plan (and its run outcome) back to the
   * route ledger. Provenance only: it is deliberately outside the plan
   * fingerprint, so routing metadata cannot change what was approved.
   */
  readonly routeRecordId?: string | undefined;
  /**
   * The operator's ceiling on additional agent calls and provider-reported
   * spend for this plan. Enforced at dispatch; exceeding it needs an explicit
   * approval. Part of the fingerprint because it bounds what was approved.
   */
  readonly budget?: ExecutionBudget | undefined;
}
