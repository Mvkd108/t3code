import type { ModelCatalogue } from "./modelSelection.ts";
import type { ModelSelection } from "@review-workspace-next/harness";
import {
  frameworkFingerprint,
  type FrameworkDefinition,
  type FrameworkModelSelector,
} from "./framework.ts";
import type { StructuredPlan } from "./structuredPlan.ts";
import type { ExecutionBudget } from "./budget.ts";

export type FrameworkResolutionError =
  | { readonly kind: "unsupported-policy"; readonly frameworkId: string; readonly detail: string }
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
  const unsupported: string[] = [];
  if (framework.policy.retryLimit !== 0)
    unsupported.push("automatic retries are unsupported; use a human-approved correction");
  if (!Number.isSafeInteger(framework.policy.timeoutMs) || framework.policy.timeoutMs <= 0)
    unsupported.push("timeout must be a positive integer");
  if (framework.policy.questionRouting.implementerToRoles.length > 0)
    unsupported.push("questions must route to the operator");
  if (framework.policy.correctionRouting !== "same-worktree")
    unsupported.push("corrections require the original worktree");
  if (framework.policy.fallback.allowUnavailableFallbackToDefault)
    unsupported.push("model fallback is unsupported");
  if (framework.policy.approvalGates.some((gate) => gate !== "worktree-write"))
    unsupported.push("custom approval gates are unsupported");
  const implementerStages = framework.stages.filter((stage) => stage.role === "implementer");
  if (
    implementerStages.length > 1 ||
    (implementerStages.length === 1 &&
      (implementerStages[0]!.count ?? 1) !== framework.roles.implementers.length)
  )
    unsupported.push("implementer stage count must match the configured roles");
  if (unsupported.length > 0)
    return {
      ok: false,
      error: {
        kind: "unsupported-policy",
        frameworkId: framework.frameworkId,
        detail: unsupported.join("; "),
      },
    };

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
  if (shared && projectId === undefined) {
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
      executionTimeoutMs: framework.policy.timeoutMs,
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
      executionTimeoutMs: framework.policy.timeoutMs,
      objective,
      roles: ["implementer"],
      target: {
        providerInstanceId: selection.providerInstanceId,
        providerDriver: selection.providerInstanceId,
        providerModelId: selection.providerModelId,
        ...(role.effort !== undefined ? { reasoning: role.effort } : {}),
        agentProfile: "implementer",
        ...(projectId !== undefined ? { projectId } : {}),
        worktreePolicy: shared ? { mode: "project-shared" } : { mode: "create-isolated" },
        sessionPolicy: { mode: "fresh", restartSafe: false },
      },
      dependencies: [
        ...new Set([
          ...(implementerStages[0]?.dependencies ?? []),
          ...(promptStepId !== undefined ? [promptStepId] : []),
          ...(shared && index > 0 ? [`impl-${index - 1}`] : []),
        ]),
      ],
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
      executionTimeoutMs: framework.policy.timeoutMs,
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
        worktreePolicy: { mode: "project-workspace" },
        sessionPolicy: { mode: "fresh", restartSafe: false },
      },
      dependencies: framework.stages.find((stage) => stage.role === "reviewer")?.dependencies ?? [
        ...writerStepIds,
      ],
      requestedPermissions: [],
      risks: [],
    });
  }

  const plan: StructuredPlan = {
    framework: {
      frameworkId: framework.frameworkId,
      version: framework.version,
      fingerprint: frameworkFingerprint(framework),
    },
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
