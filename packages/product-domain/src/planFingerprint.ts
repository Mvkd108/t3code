/**
 * Plan fingerprint.
 *
 * The fingerprint covers everything an operator reviews: the objective, every
 * step with its resolved execution target, requested permissions, and risks.
 * The approval record pins the fingerprint of the exact plan that was
 * approved, so dispatch refuses a stored plan whose content changed after the
 * operator reviewed it. Approved plans are immutable; a revision is a new plan
 * identity or version that requires approval again.
 */

import * as NodeCrypto from "node:crypto";

import type { StructuredPlan } from "./structuredPlan.ts";

/** Canonical JSON: object keys are sorted recursively so the fingerprint is
 * independent of construction key order (e.g. controller-built plans vs the
 * same plan decoded from a wire schema). */
function canonicalStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalStringify(entry)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalStringify(entry)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

export function computePlanFingerprint(plan: StructuredPlan): string {
  const canonical = canonicalStringify({
    planId: plan.planId,
    objective: plan.objective,
    createdAt: plan.createdAt,
    steps: plan.steps,
    requestedPermissions: plan.requestedPermissions,
    risks: plan.risks,
    // Included only when set, so a plan without a budget keeps its fingerprint
    // and an operator budget bounds exactly what was approved.
    ...(plan.budget !== undefined ? { budget: plan.budget } : {}),
  });
  return NodeCrypto.createHash("sha256").update(canonical).digest("hex");
}
