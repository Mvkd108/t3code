/**
 * Framework presets: the three affordability tiers the product offers.
 *
 * Presets are plain `FrameworkDefinition` values, so they flow through the
 * existing versioned-framework path with no extra machinery. The approved
 * plan currently dispatches implementers and reviewers only:
 *
 *   manual-parity (displayed as "Direct implementation") — one implementer. No
 *   reviewer stage or retries. "Manual parity" is reserved for a future
 *   two-call prompter-plus-implementer workflow; the prompter role is saved but
 *   not dispatched by this builder yet.
 *   balanced      — one implementer plus a dependent reviewer.
 *   full-review   — two isolated implementers plus a dependent reviewer.
 *
 * A preset cannot invent model availability; the caller supplies the exact
 * selectors the operator chose, and the normal build path still stops at plan
 * preview when one is missing.
 */

import type { FrameworkDefinition, FrameworkModelSelector, FrameworkRole } from "./framework.ts";

export type FrameworkPresetId =
  | "manual-parity"
  | "manual-parity-two-call"
  | "balanced"
  | "full-review";

export interface FrameworkPresetSelectors {
  /** The prompt-generation / planning model (the coordinator call). */
  readonly prompter: FrameworkModelSelector;
  readonly implementer: FrameworkModelSelector;
  /** Required for balanced and full-review; ignored by manual-parity. */
  readonly reviewer?: FrameworkModelSelector;
  /** Second isolated writer, used by full-review only. */
  readonly secondaryImplementer?: FrameworkModelSelector;
  /** Optional reasoning/effort option id per role, where the model supports it. */
  readonly efforts?: {
    readonly prompter?: string | undefined;
    readonly implementer?: string | undefined;
    readonly reviewer?: string | undefined;
    readonly secondaryImplementer?: string | undefined;
  };
}

export interface FrameworkPresetInput {
  readonly frameworkId: string;
  readonly version: number;
  readonly createdAt: string;
  readonly selectors: FrameworkPresetSelectors;
  readonly alias?: string | undefined;
}

export interface FrameworkPreset {
  readonly presetId: FrameworkPresetId;
  readonly name: string;
  readonly description: string;
  /** Provider sessions the approved plan will dispatch. */
  readonly expectedModelCalls: number;
  readonly definition: FrameworkDefinition;
}

/** Instantiate the preset named by `presetId` from the operator's selectors. */
export function instantiateFrameworkPreset(
  input: FrameworkPresetInput & { readonly presetId: FrameworkPresetId },
): FrameworkPreset {
  switch (input.presetId) {
    case "manual-parity":
      return manualParityPreset(input);
    case "manual-parity-two-call":
      return manualParityTwoCallPreset(input);
    case "balanced":
      return balancedPreset(input);
    case "full-review":
      return fullReviewPreset(input);
  }
}

/**
 * Count the provider sessions an approved framework plan will dispatch. The
 * builder does not run planner/prompter roles yet; counting them would falsely
 * claim both a model call and an implemented handoff.
 */
export function expectedFrameworkCalls(framework: FrameworkDefinition): number {
  const declaredStages = framework.stages.length > 0;
  const reviewerCall =
    !declaredStages || framework.stages.some((stage) => stage.role === "reviewer") ? 1 : 0;
  const promptCall =
    framework.policy.promptHandoff === "explicit" &&
    declaredStages &&
    framework.stages.some((stage) => stage.role === "prompter")
      ? 1
      : 0;
  return promptCall + framework.roles.implementers.length + reviewerCall;
}

function role(selector: FrameworkModelSelector, alias?: string, effort?: string): FrameworkRole {
  return {
    selector,
    ...(alias !== undefined ? { alias } : {}),
    ...(effort !== undefined ? { effort } : {}),
  };
}

const BASE_POLICY = {
  approvalGates: ["worktree-write"],
  trustedChecks: ["git-status"],
  questionRouting: {
    implementerToRoles: ["reviewer", "planner"] as ReadonlyArray<"planner" | "reviewer">,
    escalateToOperator: ["scope"],
  },
  correctionRouting: "same-worktree" as const,
  fallback: { allowUnavailableFallbackToDefault: false },
};

export function manualParityPreset(input: FrameworkPresetInput): FrameworkPreset {
  const { selectors } = input;
  const definition: FrameworkDefinition = {
    frameworkId: input.frameworkId,
    version: input.version,
    presetId: "manual-parity",
    name: "Direct implementation",
    description:
      "One implementer, no reviewer or retries. The default budget path. The prompter role is saved configuration but is not run yet, so this preset is not a two-call parity workflow.",
    roles: {
      planner: role(selectors.prompter, input.alias, selectors.efforts?.prompter),
      prompter: role(selectors.prompter, input.alias, selectors.efforts?.prompter),
      implementers: [role(selectors.implementer, undefined, selectors.efforts?.implementer)],
      reviewer: role(
        selectors.reviewer ?? selectors.implementer,
        undefined,
        selectors.efforts?.reviewer,
      ),
    },
    stages: [{ role: "prompter" }, { role: "implementer", count: 1 }],
    worktreeStrategy: "isolated-per-writer",
    policy: {
      requiredPermissions: ["worktree-write"],
      approvalGates: [...BASE_POLICY.approvalGates],
      trustedChecks: [...BASE_POLICY.trustedChecks],
      retryLimit: 0,
      timeoutMs: 120_000,
      questionRouting: {
        implementerToRoles: [...BASE_POLICY.questionRouting.implementerToRoles],
        escalateToOperator: [...BASE_POLICY.questionRouting.escalateToOperator],
      },
      correctionRouting: BASE_POLICY.correctionRouting,
      fallback: { ...BASE_POLICY.fallback },
    },
    createdAt: input.createdAt,
  };
  return {
    presetId: "manual-parity",
    name: definition.name,
    description: definition.description!,
    expectedModelCalls: expectedFrameworkCalls(definition),
    definition,
  };
}

export function manualParityTwoCallPreset(input: FrameworkPresetInput): FrameworkPreset {
  const { selectors } = input;
  const definition: FrameworkDefinition = {
    frameworkId: input.frameworkId,
    version: input.version,
    presetId: "manual-parity-two-call",
    name: "Manual parity",
    description:
      "One prompt-generation call and one implementer. The prompter's bounded output is composed into the implementer's message. No reviewer or retries.",
    roles: {
      planner: role(selectors.prompter, input.alias, selectors.efforts?.prompter),
      prompter: role(selectors.prompter, input.alias, selectors.efforts?.prompter),
      implementers: [role(selectors.implementer, undefined, selectors.efforts?.implementer)],
      reviewer: role(
        selectors.reviewer ?? selectors.implementer,
        undefined,
        selectors.efforts?.reviewer,
      ),
    },
    stages: [{ role: "prompter" }, { role: "implementer", count: 1 }],
    worktreeStrategy: "isolated-per-writer",
    policy: {
      requiredPermissions: ["worktree-write"],
      approvalGates: [...BASE_POLICY.approvalGates],
      trustedChecks: [...BASE_POLICY.trustedChecks],
      retryLimit: 0,
      timeoutMs: 180_000,
      questionRouting: {
        implementerToRoles: [...BASE_POLICY.questionRouting.implementerToRoles],
        escalateToOperator: [...BASE_POLICY.questionRouting.escalateToOperator],
      },
      correctionRouting: BASE_POLICY.correctionRouting,
      fallback: { ...BASE_POLICY.fallback },
      promptHandoff: "explicit",
    },
    createdAt: input.createdAt,
  };
  return {
    presetId: "manual-parity-two-call",
    name: definition.name,
    description: definition.description!,
    expectedModelCalls: expectedFrameworkCalls(definition),
    definition,
  };
}

export function balancedPreset(input: FrameworkPresetInput): FrameworkPreset {
  const { selectors } = input;
  if (selectors.reviewer === undefined) {
    throw new Error("balancedPreset requires a reviewer selector");
  }
  const definition: FrameworkDefinition = {
    frameworkId: input.frameworkId,
    version: input.version,
    presetId: "balanced",
    name: "Budget balanced",
    description: "One implementer plus a dependent reviewer.",
    roles: {
      planner: role(selectors.prompter, input.alias, selectors.efforts?.prompter),
      prompter: role(selectors.prompter, input.alias, selectors.efforts?.prompter),
      implementers: [role(selectors.implementer, undefined, selectors.efforts?.implementer)],
      reviewer: role(selectors.reviewer, undefined, selectors.efforts?.reviewer),
    },
    stages: [
      { role: "planner" },
      { role: "prompter" },
      { role: "implementer", count: 1 },
      { role: "reviewer", dependencies: ["impl-0"] },
    ],
    worktreeStrategy: "isolated-per-writer",
    policy: {
      requiredPermissions: ["worktree-write"],
      approvalGates: [...BASE_POLICY.approvalGates],
      trustedChecks: [...BASE_POLICY.trustedChecks],
      retryLimit: 1,
      timeoutMs: 120_000,
      questionRouting: {
        implementerToRoles: [...BASE_POLICY.questionRouting.implementerToRoles],
        escalateToOperator: [...BASE_POLICY.questionRouting.escalateToOperator],
      },
      correctionRouting: BASE_POLICY.correctionRouting,
      fallback: { ...BASE_POLICY.fallback },
    },
    createdAt: input.createdAt,
  };
  return {
    presetId: "balanced",
    name: definition.name,
    description: definition.description!,
    expectedModelCalls: expectedFrameworkCalls(definition),
    definition,
  };
}

export function fullReviewPreset(input: FrameworkPresetInput): FrameworkPreset {
  const { selectors } = input;
  if (selectors.reviewer === undefined) {
    throw new Error("fullReviewPreset requires a reviewer selector");
  }
  const second = selectors.secondaryImplementer ?? selectors.implementer;
  const definition: FrameworkDefinition = {
    frameworkId: input.frameworkId,
    version: input.version,
    presetId: "full-review",
    name: "Full review",
    description: "Two isolated implementers plus a dependent reviewer.",
    roles: {
      planner: role(selectors.prompter, input.alias, selectors.efforts?.prompter),
      prompter: role(selectors.prompter, input.alias, selectors.efforts?.prompter),
      implementers: [
        role(selectors.implementer, undefined, selectors.efforts?.implementer),
        role(second, undefined, selectors.efforts?.secondaryImplementer),
      ],
      reviewer: role(selectors.reviewer, undefined, selectors.efforts?.reviewer),
    },
    stages: [
      { role: "planner" },
      { role: "prompter" },
      { role: "implementer", count: 2 },
      { role: "reviewer", dependencies: ["impl-0", "impl-1"] },
    ],
    worktreeStrategy: "isolated-per-writer",
    policy: {
      requiredPermissions: ["worktree-write"],
      approvalGates: [...BASE_POLICY.approvalGates],
      trustedChecks: [...BASE_POLICY.trustedChecks],
      retryLimit: 2,
      timeoutMs: 180_000,
      questionRouting: {
        implementerToRoles: [...BASE_POLICY.questionRouting.implementerToRoles],
        escalateToOperator: [...BASE_POLICY.questionRouting.escalateToOperator],
      },
      correctionRouting: BASE_POLICY.correctionRouting,
      fallback: { ...BASE_POLICY.fallback },
    },
    createdAt: input.createdAt,
  };
  return {
    presetId: "full-review",
    name: definition.name,
    description: definition.description!,
    expectedModelCalls: expectedFrameworkCalls(definition),
    definition,
  };
}
