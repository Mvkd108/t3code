/**
 * Minimal general-purpose controller.
 *
 * A controller converts a natural-language objective into a validated,
 * structured plan. It reads the provider/model catalogue and asks only what
 * materially changes execution. It never executes raw free-form model output:
 * the plan it produces is validated by `validatePlan`, and the executor
 * re-checks authorisation before dispatch.
 *
 * The initial supported shape is a constrained request grammar:
 *
 *   "Use <model> to plan, <model> to implement, and <model> to review:
 *    <objective>"
 *
 * Named-provider and named-model instructions work through the same request
 * fields. A future model-based controller must produce the same
 * `StructuredPlan` and is validated identically.
 */

import * as Result from "effect/Result";

import type { ModelCatalogue, ModelSelectionRequest } from "./modelSelection.ts";
import { resolveModelSelection, type ResolutionError } from "./resolution.ts";
import type { AgentProfile } from "./agentProfile.ts";
import type { PlanStep, StructuredPlan } from "./structuredPlan.ts";
import { validatePlan } from "./planValidation.ts";

export interface ControllerRequest {
  readonly objective: string;
  /** Natural-language request string; role clauses parsed when present. */
  readonly request?: string | undefined;
  readonly planner?: ModelSelectionRequest | undefined;
  readonly implementers?: ReadonlyArray<ModelSelectionRequest> | undefined;
  readonly reviewer?: ModelSelectionRequest | undefined;
}

export type ControllerError =
  | { readonly kind: "empty-objective" }
  | { readonly kind: "no-implementers" }
  | { readonly kind: "malformed-request"; readonly reason: string }
  | { readonly kind: "resolution-failed"; readonly role: string; readonly error: ResolutionError }
  | { readonly kind: "invalid-plan"; readonly errors: ReadonlyArray<{ readonly kind: string }> };

export type ControllerResult = Result.Result<StructuredPlan, ControllerError>;

const PROFILE_PLANNER: AgentProfile = { id: "planner", kind: "planner", label: "Planner" };
const PROFILE_IMPLEMENTER: AgentProfile = {
  id: "implementer",
  kind: "implementer",
  label: "Implementer",
};
const PROFILE_REVIEWER: AgentProfile = { id: "reviewer", kind: "reviewer", label: "Reviewer" };
const PROFILE_PROMPT_CREATOR: AgentProfile = {
  id: "prompt-creator",
  kind: "prompt-creator",
  label: "Prompt creator",
};

export const DEFAULT_AGENT_PROFILES: ReadonlyArray<AgentProfile> = [
  PROFILE_PLANNER,
  PROFILE_PROMPT_CREATOR,
  PROFILE_IMPLEMENTER,
  PROFILE_REVIEWER,
];

export function planFromRequest(
  input: ControllerRequest,
  catalogue: ModelCatalogue,
  planId: string,
  now: string,
): ControllerResult {
  const objective = input.objective.trim();
  if (!objective) {
    return Result.fail({ kind: "empty-objective" });
  }

  const parsed = parseRoleClauses(input.request);
  if (parsed === undefined && input.request !== undefined && input.request.trim().length > 0) {
    return Result.fail({ kind: "malformed-request", reason: "role clauses could not be parsed" });
  }

  const implementers = input.implementers ?? parsed?.implementers;
  if (!implementers || implementers.length === 0) {
    return Result.fail({ kind: "no-implementers" });
  }

  const planner = input.planner ?? parsed?.planner;
  const reviewer = input.reviewer ?? parsed?.reviewer;

  const steps: Array<PlanStep> = [];
  if (planner) {
    const resolved = resolveModelSelection(planner, catalogue);
    if (Result.isFailure(resolved)) {
      return Result.fail({ kind: "resolution-failed", role: "planner", error: resolved.failure });
    }
    steps.push(stepFor("plan", "plan the implementation", "planner", resolved.success, []));
  }

  const planStepId = steps[0]?.id;
  implementers.forEach((request, index) => {
    const resolved = resolveModelSelection(request, catalogue);
    if (Result.isFailure(resolved)) {
      return Result.fail({
        kind: "resolution-failed",
        role: `implementer-${index}`,
        error: resolved.failure,
      });
    }
    steps.push(
      stepFor(
        `impl-${index}`,
        `implement: ${objective}`,
        "implementer",
        resolved.success,
        planStepId ? [planStepId] : [],
      ),
    );
  });

  const implementerIds = steps.map((step) => step.id).filter((id) => id.startsWith("impl-"));
  if (reviewer) {
    const resolved = resolveModelSelection(reviewer, catalogue);
    if (Result.isFailure(resolved)) {
      return Result.fail({ kind: "resolution-failed", role: "reviewer", error: resolved.failure });
    }
    steps.push(
      stepFor("review", "review the change", "reviewer", resolved.success, implementerIds),
    );
  }

  const plan: StructuredPlan = {
    planId,
    objective,
    createdAt: now,
    steps,
    approval: { state: "draft" },
    requestedPermissions: [
      { permission: "worktree-write", justification: "implementers edit isolated worktrees" },
    ],
    risks: [],
  };

  const validation = validatePlan(plan, {
    agentProfiles: new Set(DEFAULT_AGENT_PROFILES.map((p) => p.id)),
  });
  // The controller checks structure, not the approval gate: a draft plan is
  // expected to be unapproved. Dispatch enforcement happens at the executor.
  const structuralErrors = validation.filter((error) => error.kind !== "unapproved");
  if (structuralErrors.length > 0) {
    return Result.fail({ kind: "invalid-plan", errors: structuralErrors });
  }
  return Result.succeed(plan);
}

interface ParsedClauses {
  readonly planner?: ModelSelectionRequest | undefined;
  readonly implementers?: ReadonlyArray<ModelSelectionRequest> | undefined;
  readonly reviewer?: ModelSelectionRequest | undefined;
}

/**
 * Parses "Use <a> to plan, <b> to implement, and <c> to review: <objective>".
 * Returns `undefined` when the request is not a role-clause request (the
 * caller then uses the structured fields).
 */
export function parseRoleClauses(request: string | undefined): ParsedClauses | undefined {
  if (request === undefined) return undefined;
  const match =
    /^use\s+(.+?)\s+to\s+plan,\s+(.+?)\s+to\s+implement,\s+and\s+(.+?)\s+to\s+review:\s+(.+)$/i.exec(
      request.trim(),
    );
  if (!match) return undefined;
  return {
    planner: { model: match[1]!.trim() },
    implementers: [{ model: match[2]!.trim() }],
    reviewer: { model: match[3]!.trim() },
  };
}

function stepFor(
  id: string,
  objective: string,
  profile: string,
  target: PlanStep["target"],
  dependencies: ReadonlyArray<string>,
): PlanStep {
  return {
    id,
    objective,
    roles: [profile],
    target,
    dependencies,
    requestedPermissions: [],
    risks: [],
  };
}
