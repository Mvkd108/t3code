/**
 * Deterministic routing baseline.
 *
 * Chooses a versioned framework (a preset tier) for a task before any model is
 * called. It is deliberately *not* a model: given the same inputs it always
 * returns the same route, and it can explain the choice. The safety property
 * that matters is that an explicit operator choice always wins and a missing
 * named framework stops the route rather than substituting another.
 *
 * This baseline is the thing an opt-in learned router must later be compared
 * against; it never bypasses policy or approval. The model may propose a route;
 * the operator still approves it.
 */

import type { FrameworkPresetId } from "./frameworkPresets.ts";

export type TaskType =
  | "quick-edit"
  | "multi-file-change"
  | "review-only"
  | "investigation"
  | "unknown";

export interface RoutePreference {
  /** The operator named a framework; it always wins. */
  readonly frameworkId?: string | undefined;
  /** Pinned provider/model/effort are carried for the record, not re-resolved. */
  readonly providerInstanceId?: string | undefined;
  readonly providerModelId?: string | undefined;
  readonly effort?: string | undefined;
}

export interface RoutingBudget {
  /** Upper bound on provider sessions the route may dispatch. */
  readonly maxAgentCalls?: number | undefined;
}

export interface RoutingFramework {
  readonly frameworkId: string;
  readonly presetId?: string | undefined;
  readonly expectedAgentCalls: number;
}

export interface RoutingPolicy {
  /** Preset tiers preferred for a task type, most preferred first. */
  readonly preferredPresets: Record<TaskType, ReadonlyArray<FrameworkPresetId>>;
  readonly budget?: RoutingBudget | undefined;
}

export type RouteDecision =
  | {
      readonly kind: "explicit";
      readonly frameworkId: string;
      readonly preference: RoutePreference;
      readonly reason: string;
    }
  | {
      readonly kind: "routed";
      readonly frameworkId: string;
      readonly presetId: string;
      readonly expectedAgentCalls: number;
      readonly reason: string;
    }
  | { readonly kind: "no-route"; readonly reason: string };

export interface RoutingInput {
  readonly taskType: TaskType;
  readonly preference?: RoutePreference | undefined;
  readonly frameworks: ReadonlyArray<RoutingFramework>;
  readonly policy: RoutingPolicy;
}

export const DEFAULT_ROUTING_POLICY: RoutingPolicy = {
  preferredPresets: {
    "quick-edit": ["manual-parity", "balanced"],
    "multi-file-change": ["balanced", "full-review"],
    "review-only": ["balanced", "full-review"],
    investigation: ["manual-parity"],
    unknown: ["manual-parity", "balanced", "full-review"],
  },
};

/** A route proposal plus the outcome/cost filled in after the run. No secrets. */
export interface RouteRecord {
  readonly taskType: TaskType;
  readonly decision: RouteDecision;
  readonly at: string;
  readonly outcome?: "accepted" | "rejected" | "failed" | "cancelled" | undefined;
  readonly cost?:
    | {
        readonly agentCalls: number;
        readonly tokens?: number | undefined;
        readonly latencyMs?: number | undefined;
      }
    | undefined;
}

export function routeRecord(taskType: TaskType, decision: RouteDecision, at: string): RouteRecord {
  return { taskType, decision, at };
}

/**
 * Pick a framework for the task. Explicit operator choice wins; otherwise the
 * first preferred preset for the task type that fits the budget, breaking ties
 * by fewest expected calls then framework id so the result is deterministic.
 */
export function routeTask(input: RoutingInput): RouteDecision {
  const { taskType, preference, frameworks, policy } = input;

  if (preference?.frameworkId !== undefined) {
    const named = frameworks.find((entry) => entry.frameworkId === preference.frameworkId);
    if (!named) {
      return {
        kind: "no-route",
        reason: `operator named framework ${preference.frameworkId}, which is not registered`,
      };
    }
    return {
      kind: "explicit",
      frameworkId: named.frameworkId,
      preference,
      reason: "operator named the framework; explicit choice always wins",
    };
  }

  const budget = policy.budget?.maxAgentCalls;
  const ranked = rankFrameworkCandidates(input);
  const withinBudget = ranked.filter((candidate) => candidate.withinBudget);
  if (withinBudget.length === 0) {
    return {
      kind: "no-route",
      reason:
        budget === undefined
          ? "no frameworks are registered"
          : `no framework fits the ${budget}-call budget`,
    };
  }

  const chosen = withinBudget[0]!;
  return {
    kind: "routed",
    frameworkId: chosen.frameworkId,
    presetId: chosen.presetId,
    expectedAgentCalls: chosen.expectedAgentCalls,
    reason: `deterministic route for ${taskType}${
      budget === undefined ? "" : ` within a ${budget}-call budget`
    }`,
  };
}

export interface RoutedCandidate {
  readonly frameworkId: string;
  readonly presetId: string;
  readonly expectedAgentCalls: number;
  readonly withinBudget: boolean;
}

/**
 * Rank every registered framework for a task, most preferred first. Frameworks
 * within a budget outrank those over it; within that, the task type's preset
 * order decides, then fewest calls, then framework id, so the order is
 * deterministic and auditable.
 */
export function rankFrameworkCandidates(input: RoutingInput): ReadonlyArray<RoutedCandidate> {
  const budget = input.policy.budget?.maxAgentCalls;
  const order = input.policy.preferredPresets[input.taskType];
  return [...input.frameworks]
    .map((entry) => ({
      ...entry,
      withinBudget: budget === undefined || entry.expectedAgentCalls <= budget,
    }))
    .sort((left, right) => {
      if (left.withinBudget !== right.withinBudget) return left.withinBudget ? -1 : 1;
      const leftRank = order.indexOf((left.presetId ?? "") as FrameworkPresetId);
      const rightRank = order.indexOf((right.presetId ?? "") as FrameworkPresetId);
      const leftKey = leftRank === -1 ? order.length + 1 : leftRank;
      const rightKey = rightRank === -1 ? order.length + 1 : rightRank;
      if (leftKey !== rightKey) return leftKey - rightKey;
      if (left.expectedAgentCalls !== right.expectedAgentCalls) {
        return left.expectedAgentCalls - right.expectedAgentCalls;
      }
      return left.frameworkId.localeCompare(right.frameworkId);
    })
    .map((entry) => ({
      frameworkId: entry.frameworkId,
      presetId: entry.presetId ?? "unlabelled",
      expectedAgentCalls: entry.expectedAgentCalls,
      withinBudget: entry.withinBudget,
    }));
}

/** The decision plus the ranked candidates that produced it, for display. */
export function explainRoute(input: RoutingInput): {
  readonly decision: RouteDecision;
  readonly candidates: ReadonlyArray<RoutedCandidate>;
} {
  return { decision: routeTask(input), candidates: rankFrameworkCandidates(input) };
}
