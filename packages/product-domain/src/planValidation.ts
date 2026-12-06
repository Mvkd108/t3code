import type { PlanStep, StructuredPlan } from "./structuredPlan.ts";
import type { ResolvedExecutionTarget } from "./executionTarget.ts";
import type { ProviderCatalogue } from "@review-workspace-next/harness";
import { worktreeIdentity } from "./leases.ts";

export type TargetCatalogueError =
  | {
      readonly kind: "target-unknown-provider";
      readonly providerInstanceId: string;
      readonly stepId: string;
    }
  | {
      readonly kind: "target-unknown-model";
      readonly providerInstanceId: string;
      readonly providerModelId: string;
      readonly stepId: string;
    }
  | {
      readonly kind: "target-model-unavailable";
      readonly providerInstanceId: string;
      readonly providerModelId: string;
      readonly stepId: string;
    };

/**
 * Confirm every step's pinned execution target still exists in the current
 * server catalogue. The catalogue is server-derived (harness discovery), so a
 * forged client claim can never satisfy this check and a catalogue change can
 * never silently substitute a different target.
 */
export function validatePlanTargetsAgainstCatalogue(
  plan: StructuredPlan,
  catalogue: ProviderCatalogue,
): ReadonlyArray<TargetCatalogueError> {
  const errors: Array<TargetCatalogueError> = [];
  for (const step of plan.steps) {
    const target = step.target;
    const provider = catalogue.find(
      (candidate) => candidate.instanceId === target.providerInstanceId,
    );
    if (!provider) {
      errors.push({
        kind: "target-unknown-provider",
        providerInstanceId: target.providerInstanceId,
        stepId: step.id,
      });
      continue;
    }
    const model = provider.models.find((candidate) => candidate.slug === target.providerModelId);
    if (!model) {
      errors.push({
        kind: "target-unknown-model",
        providerInstanceId: target.providerInstanceId,
        providerModelId: target.providerModelId,
        stepId: step.id,
      });
      continue;
    }
    if (!model.available) {
      errors.push({
        kind: "target-model-unavailable",
        providerInstanceId: target.providerInstanceId,
        providerModelId: target.providerModelId,
        stepId: step.id,
      });
    }
  }
  return errors;
}

export type ValidationError =
  | { readonly kind: "invalid-timeout"; readonly step: string }
  | { readonly kind: "no-steps" }
  | { readonly kind: "unknown-agent-profile"; readonly profile: string }
  | { readonly kind: "unknown-step-dependency"; readonly step: string; readonly dependency: string }
  | { readonly kind: "dependency-cycle"; readonly step: string }
  | { readonly kind: "self-dependency"; readonly step: string }
  | {
      readonly kind: "two-writers-one-worktree";
      readonly worktree: string;
      readonly steps: ReadonlyArray<string>;
    }
  | { readonly kind: "unapproved"; readonly state: StructuredPlan["approval"]["state"] }
  | { readonly kind: "missing-capability"; readonly capability: string; readonly step: string }
  | { readonly kind: "ambiguous-target"; readonly step: string };

export interface ValidationContext {
  readonly agentProfiles: ReadonlySet<string>;
  readonly capabilities?: ReadonlyMap<string, ReadonlySet<string>>;
}

export function validatePlan(
  plan: StructuredPlan,
  context: ValidationContext,
): ReadonlyArray<ValidationError> {
  const errors: Array<ValidationError> = [];

  if (plan.steps.length === 0) {
    errors.push({ kind: "no-steps" });
  }

  if (plan.approval.state !== "approved") {
    errors.push({ kind: "unapproved", state: plan.approval.state });
  }

  for (const step of plan.steps) {
    if (
      step.executionTimeoutMs !== undefined &&
      (!Number.isSafeInteger(step.executionTimeoutMs) || step.executionTimeoutMs <= 0)
    )
      errors.push({ kind: "invalid-timeout", step: step.id });
    for (const profile of step.roles) {
      if (!context.agentProfiles.has(profile)) {
        errors.push({ kind: "unknown-agent-profile", profile });
      }
    }
    if (step.dependencies.includes(step.id)) {
      errors.push({ kind: "self-dependency", step: step.id });
    }
    for (const dependency of step.dependencies) {
      if (!plan.steps.some((candidate) => candidate.id === dependency)) {
        errors.push({ kind: "unknown-step-dependency", step: step.id, dependency });
      }
    }
    if (hasCycle(plan.steps, step.id)) {
      errors.push({ kind: "dependency-cycle", step: step.id });
    }
    if (context.capabilities) {
      const required = requiredCapabilities(step.target);
      for (const capability of required) {
        const owned = context.capabilities.get(step.target.providerInstanceId) ?? new Set<string>();
        if (!owned.has(capability)) {
          errors.push({ kind: "missing-capability", capability, step: step.id });
        }
      }
    }
  }

  // One writer per worktree: steps that resolve to the same existing
  // worktree in write mode collide.
  const writersByWorktree = new Map<string, string[]>();
  for (const step of plan.steps) {
    if (!step.roles.includes("implementer")) continue;
    const worktree =
      step.target.worktreePolicy.mode === "existing"
        ? step.target.worktreePolicy.worktreePath
        : undefined;
    if (worktree === undefined) continue;
    const key = worktreeIdentity(worktree);
    const list = writersByWorktree.get(key) ?? [];
    list.push(step.id);
    writersByWorktree.set(key, list);
  }
  for (const [worktree, steps] of writersByWorktree) {
    const dependsOn = (
      stepId: string,
      dependency: string,
      visited = new Set<string>(),
    ): boolean => {
      if (visited.has(stepId)) return false;
      visited.add(stepId);
      const deps = plan.steps.find((step) => step.id === stepId)?.dependencies ?? [];
      return deps.includes(dependency) || deps.some((id) => dependsOn(id, dependency, visited));
    };
    if (
      steps.some((a, index) =>
        steps.slice(index + 1).some((b) => !dependsOn(a, b) && !dependsOn(b, a)),
      )
    ) {
      errors.push({ kind: "two-writers-one-worktree", worktree, steps });
    }
  }

  return errors;
}

export function requiredCapabilities(target: ResolvedExecutionTarget): ReadonlyArray<string> {
  const required = new Set<string>();
  if (target.sessionPolicy.restartSafe) {
    required.add("restart-safe");
  }
  if (target.sessionPolicy.mode === "resume") {
    required.add("session-resume");
  }
  if (target.reasoning) {
    required.add("reasoning");
  }
  return [...required];
}

function hasCycle(steps: ReadonlyArray<PlanStep>, start: string): boolean {
  const visit = (stepId: string, trail: ReadonlySet<string>): boolean => {
    if (trail.has(stepId)) return true;
    const step = steps.find((candidate) => candidate.id === stepId);
    if (!step) return false;
    const nextTrail = new Set(trail).add(stepId);
    return step.dependencies.some((dependency) => visit(dependency, nextTrail));
  };
  return visit(start, new Set());
}
