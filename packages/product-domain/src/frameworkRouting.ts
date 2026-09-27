/**
 * Framework routing: turn a framework definition into an approval-gated plan.
 *
 * Every role selector resolves against the live catalogue. An exact selector
 * must name a provider instance and model that exist and are available; a
 * capability selector resolves to the first available model that declares the
 * capability. Missing, ambiguous, or unavailable models stop at plan preview
 * with an explicit substitution choice — never a silent substitution. Plan
 * policy can narrow the framework policy but never widens a denial.
 */

import type { ModelCatalogue } from "./modelSelection.ts";
import type { ModelSelection } from "@review-workspace-next/harness";
import type { FrameworkDefinition, FrameworkModelSelector } from "./framework.ts";
import type { StructuredPlan } from "./structuredPlan.ts";
import type { ExecutionBudget } from "./budget.ts";

export type FrameworkResolutionError =
  | {
      readonly kind: "provider-not-found";
      readonly frameworkId: string;
      readonly providerInstanceId: string;
    }
  | {
      readonly kind: "model-not-found";
      readonly frameworkId: string;
      readonly providerModelId: string;
      readonly providerInstanceId: string;
    }
  | {
      readonly kind: "model-unavailable";
      readonly frameworkId: string;
      readonly providerModelId: string;
      readonly providerInstanceId: string;
    }
  | {
      readonly kind: "no-model-for-capability";
      readonly frameworkId: string;
      readonly capability: string;
    };

export type FrameworkPlanResult =
  | { readonly ok: true; readonly plan: StructuredPlan }
  | { readonly ok: false; readonly error: FrameworkResolutionError };

/** Resolve one role selector to an exact, available model selection. */
export function resolveFrameworkSelector(
  framework: FrameworkDefinition,
  selector: FrameworkModelSelector,
  catalogue: ModelCatalogue,
):
  | { readonly ok: true; readonly selection: ModelSelection }
  | { readonly ok: false; readonly error: FrameworkResolutionError } {
  if (selector.kind === "exact") {
    const provider = catalogue.find((entry) => entry.instanceId === selector.providerInstanceId);
    if (!provider) {
      return {
        ok: false,
        error: {
          kind: "provider-not-found",
          frameworkId: framework.frameworkId,
          providerInstanceId: selector.providerInstanceId,
        },
      };
    }
    const model = provider.models.find((entry) => entry.slug === selector.providerModelId);
    if (!model) {
      return {
        ok: false,
        error: {
          kind: "model-not-found",
          frameworkId: framework.frameworkId,
          providerModelId: selector.providerModelId,
          providerInstanceId: selector.providerInstanceId,
        },
      };
    }
    if (!model.available) {
      return {
        ok: false,
        error: {
          kind: "model-unavailable",
          frameworkId: framework.frameworkId,
          providerModelId: selector.providerModelId,
          providerInstanceId: selector.providerInstanceId,
        },
      };
    }
    return {
      ok: true,
      selection: {
        providerInstanceId: selector.providerInstanceId,
        providerModelId: selector.providerModelId,
      },
    };
  }
  // Capability selector: first available model on any ready provider that
  // declares the capability.
  for (const provider of catalogue) {
    if (!provider.enabled || provider.status !== "ready") continue;
    const model = provider.models.find(
      (entry) => entry.available && entry.capabilities?.includes(selector.capability),
    );
    if (model) {
      return {
        ok: true,
        selection: {
          providerInstanceId: provider.instanceId,
          providerModelId: model.slug,
        },
      };
    }
  }
  return {
    ok: false,
    error: {
      kind: "no-model-for-capability",
      frameworkId: framework.frameworkId,
      capability: selector.capability,
    },
  };
}

export interface BuildFrameworkPlanInput {
  readonly framework: FrameworkDefinition;
  readonly catalogue: ModelCatalogue;
  readonly objective: string;
  readonly planId: string;
  readonly projectId?: string | undefined;
  /** The route proposal this plan implements, if it came from a suggestion. */
  readonly routeRecordId?: string | undefined;
  /** The operator's call/spend ceiling for this plan. */
  readonly budget?: ExecutionBudget | undefined;
  readonly createdAt: string;
}

/**
 * Build the approval-gated draft plan from a framework. Planner and prompter
 * are conversation roles (the coordinator model); implementers become writer
 * steps (isolated worktrees, or one shared worktree when the framework is
 * single-shared), and the reviewer becomes a dependent step.
 */
export function buildFrameworkPlan(input: BuildFrameworkPlanInput): FrameworkPlanResult {
  const { framework, catalogue, objective, planId, projectId, createdAt } = input;

  const implementerSelections: ModelSelection[] = [];
  for (const role of framework.roles.implementers) {
    const resolved = resolveFrameworkSelector(framework, role.selector, catalogue);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    implementerSelections.push(resolved.selection);
  }
  // A framework that declares stages is authoritative about which stages run. A
  // framework with no declared stages keeps the default shape (reviewer
  // included). This is what lets a manual-parity preset omit the reviewer and
  // its model call entirely.
  const declaresStages = framework.stages.length > 0;
  const includeReviewer =
    !declaresStages || framework.stages.some((stage) => stage.role === "reviewer");
  let reviewerSelection: ModelSelection | undefined;
  if (includeReviewer) {
    const reviewer = resolveFrameworkSelector(
      framework,
      framework.roles.reviewer.selector,
      catalogue,
    );
    if (!reviewer.ok) return { ok: false, error: reviewer.error };
    reviewerSelection = reviewer.selection;
  }

  // An explicit prompt handoff runs the prompter role as a real step whose
  // bounded output is composed into the implementer's message. When it is absent
  // the prompter stays saved configuration with no model call.
  const promptHandoff =
    framework.policy.promptHandoff === "explicit" &&
    declaresStages &&
    framework.stages.some((stage) => stage.role === "prompter");
  let promptSelection: ModelSelection | undefined;
  if (promptHandoff) {
    const prompter = resolveFrameworkSelector(
      framework,
      framework.roles.prompter.selector,
      catalogue,
    );
    if (!prompter.ok) return { ok: false, error: prompter.error };
    promptSelection = prompter.selection;
  }

  const shared = framework.worktreeStrategy === "single-shared";
  const sharedWorktree = projectId !== undefined ? `${projectId}-worktree` : undefined;
  if (shared && sharedWorktree === undefined) {
    return {
      ok: false,
      error: {
        kind: "no-model-for-capability",
        frameworkId: framework.frameworkId,
        capability: "single-shared-worktree-without-project",
      },
    };
  }

  const steps: Array<StructuredPlan["steps"][number]> = [];
  const writerStepIds: Array<string> = [];
  const promptStepId = promptSelection !== undefined ? "prompt" : undefined;
  if (promptSelection !== undefined) {
    steps.push({
      id: "prompt",
      objective: `produce a concise implementation prompt for: ${objective}`,
      roles: ["prompt-creator"],
      target: {
        providerInstanceId: promptSelection.providerInstanceId,
        providerDriver: promptSelection.providerInstanceId,
        providerModelId: promptSelection.providerModelId,
        ...(framework.roles.prompter.effort !== undefined
          ? { reasoning: framework.roles.prompter.effort }
          : {}),
        agentProfile: "prompt-creator",
        ...(projectId !== undefined ? { projectId } : {}),
        // The prompter never writes: it runs in the project root under a reader
        // lease, with no throwaway worktree.
        worktreePolicy: { mode: "project-workspace" },
        sessionPolicy: { mode: "fresh", restartSafe: false },
      },
      dependencies: [],
      requestedPermissions: [],
      risks: [],
    });
  }
  framework.roles.implementers.forEach((role, index) => {
    const selection = implementerSelections[index]!;
    const stepId = `impl-${index}`;
    writerStepIds.push(stepId);
    steps.push({
      id: stepId,
      objective,
      roles: ["implementer"],
      target: {
        providerInstanceId: selection.providerInstanceId,
        providerDriver: selection.providerInstanceId,
        providerModelId: selection.providerModelId,
        ...(role.effort !== undefined ? { reasoning: role.effort } : {}),
        agentProfile: "implementer",
        ...(projectId !== undefined ? { projectId } : {}),
        worktreePolicy: shared
          ? { mode: "existing", worktreePath: sharedWorktree! }
          : { mode: "create-isolated" },
        sessionPolicy: { mode: "fresh", restartSafe: false },
      },
      dependencies: promptStepId !== undefined ? [promptStepId] : [],
      requestedPermissions: framework.policy.requiredPermissions.map((permission) => ({
        permission,
        justification: `framework ${framework.frameworkId} requires ${permission}`,
      })),
      risks: [],
      ...(framework.policy.trustedChecks.length > 0
        ? { requiredChecks: [...framework.policy.trustedChecks] }
        : {}),
    });
  });

  if (reviewerSelection !== undefined) {
    steps.push({
      id: "review",
      objective: `review the implementation for ${objective}`,
      roles: ["reviewer"],
      target: {
        providerInstanceId: reviewerSelection.providerInstanceId,
        providerDriver: reviewerSelection.providerInstanceId,
        providerModelId: reviewerSelection.providerModelId,
        ...(framework.roles.reviewer.effort !== undefined
          ? { reasoning: framework.roles.reviewer.effort }
          : {}),
        agentProfile: "reviewer",
        ...(projectId !== undefined ? { projectId } : {}),
        worktreePolicy: shared
          ? { mode: "existing", worktreePath: sharedWorktree! }
          : { mode: "create-isolated" },
        sessionPolicy: { mode: "fresh", restartSafe: false },
      },
      dependencies: [...writerStepIds],
      requestedPermissions: [],
      risks: [],
    });
  }

  const plan: StructuredPlan = {
    planId,
    objective,
    createdAt,
    steps,
    approval: { state: "draft" },
    requestedPermissions: framework.policy.requiredPermissions.map((permission) => ({
      permission,
      justification: `framework ${framework.frameworkId} requires ${permission}`,
    })),
    risks: [],
    ...(input.routeRecordId !== undefined ? { routeRecordId: input.routeRecordId } : {}),
    ...(input.budget !== undefined ? { budget: input.budget } : {}),
  };
  return { ok: true, plan };
}
