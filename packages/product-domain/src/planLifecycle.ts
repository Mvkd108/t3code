/**
 * Plan lifecycle: approval, rejection, and revision.
 *
 * The central guarantee: once a plan is approved, its steps and resolved
 * execution targets are immutable, and no provider dispatch may happen before
 * approval. Rejection and revision are recorded so the review trail is
 * auditable.
 */

import type { PlanApproval, StructuredPlan } from "./structuredPlan.ts";

export type LifecycleError =
  | { readonly kind: "already-approved"; readonly approvedAt: string }
  | { readonly kind: "not-awaiting-approval"; readonly state: PlanApproval["state"] }
  | { readonly kind: "approve-without-content"; readonly reason: string }
  | { readonly kind: "revision-of-unapproved" }
  | { readonly kind: "immutable"; readonly reason: string };

export type PlanLifecycleResult =
  | { readonly ok: true; readonly plan: StructuredPlan }
  | { readonly ok: false; readonly error: LifecycleError };

export function withState(plan: StructuredPlan, approval: PlanApproval): StructuredPlan {
  return { ...plan, approval };
}

export function requestApproval(plan: StructuredPlan): PlanLifecycleResult {
  if (plan.approval.state === "approved") {
    return {
      ok: false,
      error: { kind: "already-approved", approvedAt: plan.approval.approvedAt ?? "" },
    };
  }
  if (plan.approval.state !== "draft" && plan.approval.state !== "revised") {
    return { ok: false, error: { kind: "not-awaiting-approval", state: plan.approval.state } };
  }
  return { ok: true, plan: withState(plan, { state: "awaiting-approval" }) };
}

export function approve(
  plan: StructuredPlan,
  approvedBy: string,
  now: string,
): PlanLifecycleResult {
  if (plan.approval.state === "approved") {
    return {
      ok: false,
      error: { kind: "already-approved", approvedAt: plan.approval.approvedAt ?? "" },
    };
  }
  if (plan.approval.state !== "awaiting-approval") {
    return { ok: false, error: { kind: "not-awaiting-approval", state: plan.approval.state } };
  }
  return {
    ok: true,
    plan: withState(plan, { state: "approved", approvedAt: now, approvedBy }),
  };
}

/**
 * Apply a client-provided approval decision to a plan through the lifecycle
 * state machine. Rejects the transition when the request is out of order
 * (e.g. approving a draft, or approving twice).
 */
export function applyApproval(
  plan: StructuredPlan,
  approval: PlanApproval,
  now: string,
): PlanLifecycleResult {
  switch (approval.state) {
    case "approved": {
      if (plan.approval.state === "approved") {
        return {
          ok: false,
          error: { kind: "already-approved", approvedAt: plan.approval.approvedAt ?? "" },
        };
      }
      const awaiting =
        plan.approval.state === "awaiting-approval"
          ? { ok: true as const, plan }
          : requestApproval(plan);
      if (!awaiting.ok) {
        return awaiting;
      }
      return approve(awaiting.plan, approval.approvedBy ?? "operator", now);
    }
    case "rejected":
      return reject(plan, approval.approvedBy ?? "operator", approval.rejectionReason ?? "", now);
    case "draft":
    case "awaiting-approval":
      return requestApproval(plan);
    case "revised":
      return { ok: false, error: { kind: "not-awaiting-approval", state: plan.approval.state } };
  }
}

export function reject(
  plan: StructuredPlan,
  rejectedBy: string,
  reason: string,
  now: string,
): PlanLifecycleResult {
  if (plan.approval.state === "approved") {
    return { ok: false, error: { kind: "immutable", reason: "approved plans cannot be rejected" } };
  }
  if (plan.approval.state !== "awaiting-approval" && plan.approval.state !== "draft") {
    return { ok: false, error: { kind: "not-awaiting-approval", state: plan.approval.state } };
  }
  if (!reason.trim()) {
    return {
      ok: false,
      error: { kind: "approve-without-content", reason: "rejection needs a reason" },
    };
  }
  return {
    ok: true,
    plan: withState(plan, {
      state: "rejected",
      rejectionReason: reason,
      approvedBy: rejectedBy,
      approvedAt: now,
    }),
  };
}

export function revise(
  plan: StructuredPlan,
  revision: StructuredPlan,
  now: string,
): PlanLifecycleResult {
  if (plan.approval.state === "approved") {
    return { ok: false, error: { kind: "immutable", reason: "approved plans cannot be revised" } };
  }
  if (revision.planId === plan.planId) {
    return { ok: false, error: { kind: "revision-of-unapproved" } };
  }
  return {
    ok: true,
    plan: withState(revision, {
      state: "awaiting-approval",
      revisionOf: plan.planId,
      revisedAt: now,
    }),
  };
}

export function isApproved(plan: StructuredPlan): boolean {
  return plan.approval.state === "approved";
}
