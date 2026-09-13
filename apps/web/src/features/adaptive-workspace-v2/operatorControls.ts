/**
 * Adaptive Workspace V2 — operator control and learning boundary.
 *
 * Pure, serializable preference and override logic. Nothing here touches the
 * DOM, calls a provider, or reads a recipe's content. It decides which recipe
 * shape is rendered (adaptive vs standard), applies operator pins without ever
 * demoting a critical block, produces a serializable decision record, and
 * exposes the typed measurement-event contract. Event persistence is deferred:
 * this module only provides the contract and a no-op sink the integration
 * agent can replace with its analytics pipeline.
 */

import { factsFingerprint, type AdaptiveWorkspaceFacts } from "./facts";
import { GENERATOR_VERSION, POLICY_VERSION } from "./policies";
import {
  blockMeta,
  BLOCK_IDS,
  mustPlaceInCriticalRegion,
  RECIPE_REGIONS,
  type BlockId,
  type Recipe,
  type RecipeRegion,
} from "./recipeSchema";
import type { DecisionEntry, RecipeDecision } from "./generateRecipe";

export type WorkspaceMode = "adaptive" | "standard";

export type PinnedView = "focused-diff" | "large-change-map" | null;

export interface BlockPin {
  readonly blockId: BlockId;
  readonly region: RecipeRegion;
}

export interface OperatorOverrides {
  readonly mode: WorkspaceMode;
  readonly pinnedBlocks: readonly BlockPin[];
  readonly pinnedView: PinnedView;
}

export const EMPTY_OVERRIDES: OperatorOverrides = {
  mode: "adaptive",
  pinnedBlocks: [],
  pinnedView: null,
};

export type OverrideAction =
  | { readonly type: "set-mode"; readonly mode: WorkspaceMode }
  | { readonly type: "pin-block"; readonly blockId: BlockId; readonly region: RecipeRegion }
  | { readonly type: "pin-view"; readonly view: Exclude<PinnedView, null> }
  | { readonly type: "clear-view" }
  | { readonly type: "reset" };

/**
 * Pure override reducer. Pinning a critical block is refused when the target
 * region would hide or demote it, so operator control can never weaken a
 * safety invariant.
 */
export function reduceOverrides(
  overrides: OperatorOverrides,
  action: OverrideAction,
  facts: AdaptiveWorkspaceFacts,
): OperatorOverrides {
  switch (action.type) {
    case "set-mode":
      return { ...overrides, mode: action.mode };
    case "pin-block": {
      const meta = blockMeta(action.blockId);
      if (!meta.allowedRegions.includes(action.region)) return overrides;
      if (
        mustPlaceInCriticalRegion(facts, action.blockId) &&
        action.region !== "critical" &&
        action.region !== "primary"
      ) {
        return overrides;
      }
      const next = overrides.pinnedBlocks.filter((pin) => pin.blockId !== action.blockId);
      next.push({ blockId: action.blockId, region: action.region });
      return { ...overrides, pinnedBlocks: next };
    }
    case "pin-view":
      return { ...overrides, pinnedView: action.view };
    case "clear-view":
      return { ...overrides, pinnedView: null };
    case "reset":
      return EMPTY_OVERRIDES;
  }
}

/**
 * Applies operator pins to a recipe. Pins may move a block within its allowed
 * regions and may pin a preferred view into the primary region, but they can
 * never demote a block that the current facts mark critical.
 */
export function applyOverrides(
  recipe: Recipe,
  facts: AdaptiveWorkspaceFacts,
  overrides: OperatorOverrides,
): Recipe {
  if (overrides === EMPTY_OVERRIDES) return recipe;
  const byId = new Map(recipe.blocks.map((block) => [block.blockId, block]));

  for (const pin of overrides.pinnedBlocks) {
    const current = byId.get(pin.blockId);
    if (!current) continue;
    const meta = blockMeta(pin.blockId);
    if (!meta.allowedRegions.includes(pin.region)) continue;
    if (mustPlaceInCriticalRegion(facts, pin.blockId) && !isPrimary(pin.region)) continue;
    byId.set(pin.blockId, { ...current, region: pin.region });
  }

  if (overrides.pinnedView === "focused-diff") {
    const existing = byId.get("focused-diff");
    if (existing) byId.set("focused-diff", { ...existing, region: "primary" });
    else if (facts.change.files.length > 0)
      byId.set("focused-diff", {
        blockId: "focused-diff",
        region: "primary",
        prominence: "normal",
      });
  } else if (overrides.pinnedView === "large-change-map") {
    const existing = byId.get("large-change-map");
    if (existing) byId.set("large-change-map", { ...existing, region: "primary" });
    else if (facts.change.files.length > 0)
      byId.set("large-change-map", {
        blockId: "large-change-map",
        region: "primary",
        prominence: "normal",
      });
  }

  const blocks = [...byId.values()];
  const recipeWithOverrides: Recipe = { ...recipe, blocks };
  return recipeWithOverrides;
}

export function isPrimary(region: RecipeRegion): boolean {
  return region === "critical" || region === "primary";
}

// ---------------------------------------------------------------------------
// Recipe selection: mode + overrides -> the recipe the surface renders.
// ---------------------------------------------------------------------------

export type SelectedRecipe = {
  readonly recipe: Recipe;
  readonly trace: readonly DecisionEntry[];
  readonly overrides: OperatorOverrides;
};

export function selectRecipe(
  deterministic: RecipeDecision,
  standard: Recipe,
  overrides: OperatorOverrides,
  facts: AdaptiveWorkspaceFacts,
): SelectedRecipe {
  const base = overrides.mode === "standard" ? standard : deterministic.recipe;
  const recipe = applyOverrides(base, facts, overrides);
  return { recipe, trace: deterministic.trace, overrides };
}

// ---------------------------------------------------------------------------
// Serializable decision record.
// ---------------------------------------------------------------------------

export interface DecisionRecord {
  readonly recordedAt: string;
  readonly policyVersion: string;
  readonly generatorVersion: string;
  readonly fingerprint: string;
  readonly reasonCodes: readonly string[];
  readonly trace: readonly DecisionEntry[];
  readonly nextActionKind: string;
  readonly overrides: OperatorOverrides;
  readonly mode: WorkspaceMode;
  readonly fallbackReason: string | null;
  readonly renderedRegionCounts: Readonly<Record<string, number>>;
}

export function buildDecisionRecord(
  facts: AdaptiveWorkspaceFacts,
  decision: RecipeDecision,
  recipe: Recipe,
  overrides: OperatorOverrides,
  fallbackReason: string | null,
  recordedAt: string,
): DecisionRecord {
  const regionCounts: Record<string, number> = {
    critical: 0,
    primary: 0,
    secondary: 0,
    context: 0,
  };
  for (const block of recipe.blocks)
    regionCounts[block.region] = (regionCounts[block.region] ?? 0) + 1;
  return {
    recordedAt,
    policyVersion: POLICY_VERSION,
    generatorVersion: GENERATOR_VERSION,
    fingerprint: factsFingerprint(facts),
    reasonCodes: recipe.reasonCodes,
    trace: decision.trace,
    nextActionKind: decision.nextAction.kind,
    overrides,
    mode: overrides.mode,
    fallbackReason,
    renderedRegionCounts: regionCounts,
  };
}

// ---------------------------------------------------------------------------
// Submission guard: async operator actions cannot be double-submitted.
// ---------------------------------------------------------------------------

export interface SubmissionGuard {
  /** Returns false when the key is already in flight; nothing may run twice. */
  acquire(key: string): boolean;
  release(key: string): void;
  isHeld(key: string): boolean;
  readonly heldKeys: ReadonlySet<string>;
}

export function createSubmissionGuard(): SubmissionGuard {
  const held = new Set<string>();
  return {
    acquire(key: string): boolean {
      if (held.has(key)) return false;
      held.add(key);
      return true;
    },
    release(key: string): void {
      held.delete(key);
    },
    isHeld(key: string): boolean {
      return held.has(key);
    },
    get heldKeys() {
      return held;
    },
  };
}

// ---------------------------------------------------------------------------
// Typed measurement events. The surface reports through the sink; persistence
// is explicitly deferred to the integration agent.
// ---------------------------------------------------------------------------

export type AdaptiveWorkspaceEvent =
  | { readonly type: "surface-shown"; readonly fingerprint: string; readonly mode: WorkspaceMode }
  | {
      readonly type: "required-action-selected";
      readonly action: string;
      readonly fingerprint: string;
    }
  | { readonly type: "mode-changed"; readonly mode: WorkspaceMode }
  | { readonly type: "arrangement-overridden"; readonly overrides: OperatorOverrides }
  | { readonly type: "recipe-fallback"; readonly fallbackReason: string }
  | { readonly type: "review-completed"; readonly accepted: boolean; readonly fingerprint: string };

export type AdaptiveWorkspaceEventSink = (event: AdaptiveWorkspaceEvent) => void;

export const noopEventSink: AdaptiveWorkspaceEventSink = () => {};

/** Stable action keys the submission guard and busy rendering share. */
export const ACTION_KEYS = {
  approvePlan: "approve-plan",
  rejectPlan: "reject-plan",
  cancel: "cancel",
  recoveryResume: "recovery-resume",
  recoveryFail: "recovery-fail",
  recoveryComplete: "recovery-complete",
  recoveryCancel: "recovery-cancel",
  answerQuestion: "answer-question",
  grantPermission: "grant-permission",
  accept: "accept",
  reject: "reject",
  verify: "verify",
  requestCorrection: "request-correction",
} as const;

export type ActionKey = (typeof ACTION_KEYS)[keyof typeof ACTION_KEYS];

export const ACTION_KEY_SET: ReadonlySet<string> = new Set(Object.values(ACTION_KEYS));

export function isActionKey(value: string): value is ActionKey {
  return ACTION_KEY_SET.has(value);
}

// ---------------------------------------------------------------------------
// Registry helpers used by the surface to place blocks deterministically.
// ---------------------------------------------------------------------------

export function isRegisteredBlock(blockId: string): blockId is BlockId {
  return BLOCK_IDS.includes(blockId as BlockId);
}

export function regionLabel(region: RecipeRegion): string {
  switch (region) {
    case "critical":
      return "Critical";
    case "primary":
      return "Primary";
    case "secondary":
      return "Secondary";
    case "context":
      return "Context";
  }
}

export function isAllowedRegion(region: string): region is RecipeRegion {
  return (RECIPE_REGIONS as readonly string[]).includes(region);
}
