/**
 * Adaptive Workspace V2 — strict, versioned recipe contract.
 *
 * A recipe is a pure arrangement: which registered blocks appear, in which
 * bounded region, with which bounded prominence. It carries no markup, no CSS,
 * no arbitrary text, no counts, no statuses, no paths, no URLs, no commands,
 * no action payloads, no dynamic component names, and no agent labels. Every
 * displayed fact is derived from `AdaptiveWorkspaceFacts`, never from the
 * recipe, so a recipe can only be wrong about emphasis — never about facts.
 *
 * The validator is runtime and strict: it rejects unknown properties and
 * invalid per-block shapes, so an untrusted candidate (a future model proposal)
 * can never smuggle content into the surface. Invalid candidates fall back to
 * the deterministic standard recipe.
 */

import {
  factsFingerprint,
  hasBlockingFindings,
  hasFailedRequiredChecks,
  needsRecovery,
  type AdaptiveWorkspaceFacts,
} from "./facts";
import { ADAPTIVE_POLICY, POLICY_VERSION, GENERATOR_VERSION } from "./policies";

export const RECIPE_VERSION = 1 as const;
export const MAX_RECIPE_BLOCKS = ADAPTIVE_POLICY.layout.maxRecipeBlocks;

export type RecipeRegion = "critical" | "primary" | "secondary" | "context";
export type RecipeProminence = "featured" | "normal" | "compact";

export const RECIPE_REGIONS: readonly RecipeRegion[] = [
  "critical",
  "primary",
  "secondary",
  "context",
];
export const RECIPE_PROMINENCES: readonly RecipeProminence[] = ["featured", "normal", "compact"];

export type ReasonCode =
  | "empty-workspace"
  | "awaiting-approval"
  | "plan-approved"
  | "plan-rejected"
  | "run-running"
  | "operator-question-pending"
  | "operator-permission-pending"
  | "pre-delivery-failure"
  | "confirmed-rejection"
  | "ambiguous-delivery"
  | "recovery-decision-required"
  | "run-cancelled"
  | "completed-unverified"
  | "small-change-set"
  | "medium-change-set"
  | "large-change-set"
  | "required-check-failed"
  | "advisory-check-failed"
  | "stale-evidence"
  | "conflict-present"
  | "blocking-finding"
  | "correction-pending"
  | "verified-evidence"
  | "evidence-current"
  | "change-accepted"
  | "change-rejected"
  | "agent-working"
  | "agent-stalled"
  | "no-action-needed"
  | "critical-block-forced"
  | "standard-fallback";

export const REASON_CODES: readonly ReasonCode[] = [
  "empty-workspace",
  "awaiting-approval",
  "plan-approved",
  "plan-rejected",
  "run-running",
  "operator-question-pending",
  "operator-permission-pending",
  "pre-delivery-failure",
  "confirmed-rejection",
  "ambiguous-delivery",
  "recovery-decision-required",
  "run-cancelled",
  "completed-unverified",
  "small-change-set",
  "medium-change-set",
  "large-change-set",
  "required-check-failed",
  "advisory-check-failed",
  "stale-evidence",
  "conflict-present",
  "blocking-finding",
  "correction-pending",
  "verified-evidence",
  "evidence-current",
  "change-accepted",
  "change-rejected",
  "agent-working",
  "agent-stalled",
  "no-action-needed",
  "critical-block-forced",
  "standard-fallback",
];

export const REASON_CODE_SET: ReadonlySet<string> = new Set(REASON_CODES);

export type BlockId =
  | "next-action"
  | "recovery-decision"
  | "plan-routing"
  | "pipeline-status"
  | "pending-questions"
  | "pending-permissions"
  | "verification-freshness"
  | "conflicts"
  | "required-checks"
  | "advisory-checks"
  | "review-findings"
  | "focused-diff"
  | "large-change-map"
  | "agent-activity"
  | "correction-status"
  | "acceptance-history";

export interface RecipeBlock {
  readonly blockId: BlockId;
  readonly region: RecipeRegion;
  readonly prominence: RecipeProminence;
}

export interface Recipe {
  readonly recipeVersion: 1;
  readonly policyVersion: string;
  readonly generatorVersion: string;
  readonly fingerprint: string;
  readonly blocks: readonly RecipeBlock[];
  readonly reasonCodes: readonly ReasonCode[];
}

export interface BlockMeta {
  readonly id: BlockId;
  /** Deterministic human label for the block. A recipe cannot supply one. */
  readonly label: string;
  readonly defaultRegion: RecipeRegion;
  readonly allowedRegions: readonly RecipeRegion[];
  /**
   * Blocks whose region is restricted to critical/primary. These represent
   * safety-critical states and can never be demoted by a recipe, an override,
   * or the generator itself.
   */
  readonly safetyBound: boolean;
}

export const BLOCK_REGISTRY: readonly BlockMeta[] = [
  {
    id: "next-action",
    label: "Next action",
    defaultRegion: "primary",
    allowedRegions: ["critical", "primary", "secondary", "context"],
    safetyBound: false,
  },
  {
    id: "recovery-decision",
    label: "Recovery decision",
    defaultRegion: "critical",
    allowedRegions: ["critical", "primary"],
    safetyBound: true,
  },
  {
    id: "plan-routing",
    label: "Plan and routing",
    defaultRegion: "primary",
    allowedRegions: ["primary", "secondary", "context"],
    safetyBound: false,
  },
  {
    id: "pipeline-status",
    label: "Pipeline",
    defaultRegion: "secondary",
    allowedRegions: ["primary", "secondary", "context"],
    safetyBound: false,
  },
  {
    id: "pending-questions",
    label: "Pending questions",
    defaultRegion: "critical",
    allowedRegions: ["critical", "primary"],
    safetyBound: true,
  },
  {
    id: "pending-permissions",
    label: "Pending permissions",
    defaultRegion: "critical",
    allowedRegions: ["critical", "primary"],
    safetyBound: true,
  },
  {
    id: "verification-freshness",
    label: "Evidence freshness",
    defaultRegion: "critical",
    allowedRegions: ["critical", "primary", "secondary"],
    safetyBound: false,
  },
  {
    id: "conflicts",
    label: "Conflicts",
    defaultRegion: "critical",
    allowedRegions: ["critical", "primary"],
    safetyBound: true,
  },
  {
    id: "required-checks",
    label: "Required checks",
    defaultRegion: "primary",
    allowedRegions: ["critical", "primary", "secondary"],
    safetyBound: false,
  },
  {
    id: "advisory-checks",
    label: "Advisory checks",
    defaultRegion: "secondary",
    allowedRegions: ["primary", "secondary", "context"],
    safetyBound: false,
  },
  {
    id: "review-findings",
    label: "Review findings",
    defaultRegion: "primary",
    allowedRegions: ["critical", "primary", "secondary"],
    safetyBound: false,
  },
  {
    id: "focused-diff",
    label: "Focused diff",
    defaultRegion: "primary",
    allowedRegions: ["primary", "secondary"],
    safetyBound: false,
  },
  {
    id: "large-change-map",
    label: "Change map",
    defaultRegion: "primary",
    allowedRegions: ["primary", "secondary"],
    safetyBound: false,
  },
  {
    id: "agent-activity",
    label: "Agent activity",
    defaultRegion: "secondary",
    allowedRegions: ["primary", "secondary", "context"],
    safetyBound: false,
  },
  {
    id: "correction-status",
    label: "Correction status",
    defaultRegion: "primary",
    allowedRegions: ["primary", "secondary"],
    safetyBound: false,
  },
  {
    id: "acceptance-history",
    label: "Acceptance history",
    defaultRegion: "secondary",
    allowedRegions: ["primary", "secondary", "context"],
    safetyBound: false,
  },
];

export const BLOCK_IDS: readonly BlockId[] = BLOCK_REGISTRY.map((meta) => meta.id);
export const BLOCK_ID_SET: ReadonlySet<string> = new Set(BLOCK_IDS);

export function blockMeta(blockId: BlockId): BlockMeta {
  const meta = BLOCK_REGISTRY.find((entry) => entry.id === blockId);
  if (!meta) throw new Error(`unregistered block id: ${blockId}`);
  return meta;
}

// ---------------------------------------------------------------------------
// Fact-driven required and critical placements. Shared by the generator, the
// validator, and the operator-override logic so all three enforce the same
// invariants.
// ---------------------------------------------------------------------------

/** Blocks that must be present for the current facts; the recipe may not hide them. */
export function requiredBlocksFor(facts: AdaptiveWorkspaceFacts): readonly BlockId[] {
  const required: BlockId[] = [];
  if (facts.questions.length > 0) required.push("pending-questions");
  if (facts.permissions.length > 0) required.push("pending-permissions");
  if (needsRecovery(facts)) required.push("recovery-decision");
  if (facts.evidence.captured && (facts.evidence.stale || !facts.evidence.current)) {
    required.push("verification-freshness");
  }
  if (facts.conflicts.length > 0) required.push("conflicts");
  if (facts.findings.length > 0) required.push("review-findings");
  if (facts.checks.required.length > 0) required.push("required-checks");
  return required;
}

/**
 * Blocks that may not sit in secondary/context for the current facts. Covers
 * the launch-contract critical states: pending questions, pending permissions,
 * ambiguous delivery and recovery decisions, failed required checks, stale
 * evidence, conflicts, and blocking findings.
 */
export function mustPlaceInCriticalRegion(
  facts: AdaptiveWorkspaceFacts,
  blockId: BlockId,
): boolean {
  switch (blockId) {
    case "pending-questions":
      return facts.questions.length > 0;
    case "pending-permissions":
      return facts.permissions.length > 0;
    case "recovery-decision":
      return needsRecovery(facts);
    case "verification-freshness":
      return facts.evidence.captured && (facts.evidence.stale || !facts.evidence.current);
    case "conflicts":
      return facts.conflicts.length > 0;
    case "review-findings":
      return hasBlockingFindings(facts);
    case "required-checks":
      return hasFailedRequiredChecks(facts);
    default:
      return false;
  }
}

/** A region that keeps a block visible and primary. */
export function isPrimaryRegion(region: RecipeRegion): boolean {
  return region === "critical" || region === "primary";
}

// ---------------------------------------------------------------------------
// Strict runtime validation. Used for every untrusted recipe (a future model
// candidate) and as a self-check after generation.
// ---------------------------------------------------------------------------

export interface RecipeValidation {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export type RecipeValidationResult =
  | { readonly ok: true; readonly recipe: Recipe }
  | { readonly ok: false; readonly errors: readonly string[] };

const RECIPE_KEYS: ReadonlySet<string> = new Set([
  "recipeVersion",
  "policyVersion",
  "generatorVersion",
  "fingerprint",
  "blocks",
  "reasonCodes",
]);
const BLOCK_KEYS: ReadonlySet<string> = new Set(["blockId", "region", "prominence"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(errors: readonly string[]): RecipeValidationResult {
  return { ok: false, errors };
}

function validateRecipeBlock(
  value: unknown,
  index: number,
): { ok: true; block: RecipeBlock } | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: `block ${index} must be an object` };
  for (const key of Object.keys(value)) {
    if (!BLOCK_KEYS.has(key))
      return { ok: false, error: `block ${index} has unknown property "${key}"` };
  }
  const { blockId, region, prominence } = value;
  if (typeof blockId !== "string" || !BLOCK_ID_SET.has(blockId)) {
    return { ok: false, error: `block ${index} has unknown blockId` };
  }
  if (typeof region !== "string" || !RECIPE_REGIONS.includes(region as RecipeRegion)) {
    return { ok: false, error: `block ${index} has invalid region` };
  }
  if (
    typeof prominence !== "string" ||
    !RECIPE_PROMINENCES.includes(prominence as RecipeProminence)
  ) {
    return { ok: false, error: `block ${index} has invalid prominence` };
  }
  return {
    ok: true,
    block: {
      blockId: blockId as BlockId,
      region: region as RecipeRegion,
      prominence: prominence as RecipeProminence,
    },
  };
}

/** Structural validation only: shape, registered ids, bounded regions, bounded prominence. */
export function validateRecipeStructure(input: unknown): RecipeValidationResult {
  if (!isRecord(input)) return fail(["recipe must be a plain object"]);
  for (const key of Object.keys(input)) {
    if (!RECIPE_KEYS.has(key)) return fail([`unknown recipe property "${key}"`]);
  }
  if (input.recipeVersion !== RECIPE_VERSION) {
    return fail([`unsupported recipeVersion ${String(input.recipeVersion)}`]);
  }
  if (typeof input.policyVersion !== "string" || input.policyVersion.trim() === "") {
    return fail(["policyVersion must be a non-empty string"]);
  }
  if (typeof input.generatorVersion !== "string" || input.generatorVersion.trim() === "") {
    return fail(["generatorVersion must be a non-empty string"]);
  }
  if (typeof input.fingerprint !== "string" || input.fingerprint.trim() === "") {
    return fail(["fingerprint must be a non-empty string"]);
  }
  if (!Array.isArray(input.blocks) || input.blocks.length === 0) {
    return fail(["recipe must contain at least one block"]);
  }
  if (input.blocks.length > MAX_RECIPE_BLOCKS) {
    return fail([`recipe exceeds the maximum of ${MAX_RECIPE_BLOCKS} blocks`]);
  }
  const blocks: RecipeBlock[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < input.blocks.length; index += 1) {
    const result = validateRecipeBlock(input.blocks[index], index);
    if (!result.ok) return fail([result.error]);
    if (seen.has(result.block.blockId)) return fail([`duplicate block "${result.block.blockId}"`]);
    seen.add(result.block.blockId);
    blocks.push(result.block);
  }
  if (!Array.isArray(input.reasonCodes)) return fail(["reasonCodes must be an array"]);
  const reasonCodes: ReasonCode[] = [];
  const codeSeen = new Set<string>();
  for (const code of input.reasonCodes) {
    if (typeof code !== "string" || !REASON_CODE_SET.has(code)) {
      return fail([`unknown reason code "${String(code)}"`]);
    }
    if (!codeSeen.has(code)) {
      codeSeen.add(code);
      reasonCodes.push(code as ReasonCode);
    }
  }
  const recipe: Recipe = {
    recipeVersion: 1,
    policyVersion: input.policyVersion,
    generatorVersion: input.generatorVersion,
    fingerprint: input.fingerprint,
    blocks,
    reasonCodes,
  };
  return { ok: true, recipe };
}

/** Fact-driven invariants over an already-valid structure. */
export function validateRecipeForFacts(
  recipe: Recipe,
  facts: AdaptiveWorkspaceFacts,
): RecipeValidation {
  const errors: string[] = [];
  const present = new Set(recipe.blocks.map((block) => block.blockId));

  for (const blockId of requiredBlocksFor(facts)) {
    if (!present.has(blockId)) errors.push(`required block "${blockId}" is missing`);
  }

  for (const block of recipe.blocks) {
    const meta = blockMeta(block.blockId);
    if (!meta.allowedRegions.includes(block.region)) {
      errors.push(`block "${block.blockId}" cannot sit in region "${block.region}"`);
    }
    if (mustPlaceInCriticalRegion(facts, block.blockId) && !isPrimaryRegion(block.region)) {
      errors.push(
        `critical block "${block.blockId}" placed in non-critical region "${block.region}"`,
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

/** Full candidate validation: strict structure, then fact-driven invariants. */
export function validateCandidate(
  candidate: unknown,
  facts: AdaptiveWorkspaceFacts,
): RecipeValidationResult {
  const structure = validateRecipeStructure(candidate);
  if (!structure.ok) return structure;
  const invariants = validateRecipeForFacts(structure.recipe, facts);
  if (!invariants.ok) return { ok: false, errors: invariants.errors };
  return { ok: true, recipe: structure.recipe };
}

// ---------------------------------------------------------------------------
// Deterministic standard recipe — the fallback for invalid candidates and the
// body of Standard mode. Never model-authored; a fixed, legible arrangement
// that still honours every fact-driven invariant.
// ---------------------------------------------------------------------------

export function standardRecipe(facts: AdaptiveWorkspaceFacts): Recipe {
  const blocks: RecipeBlock[] = [];
  const add = (blockId: BlockId, region: RecipeRegion, prominence: RecipeProminence) => {
    if (blocks.some((block) => block.blockId === blockId)) return;
    blocks.push({ blockId, region, prominence });
  };

  const required = requiredBlocksFor(facts);
  for (const blockId of required) {
    const meta = blockMeta(blockId);
    const region = mustPlaceInCriticalRegion(facts, blockId) ? "critical" : meta.defaultRegion;
    add(blockId, region, "normal");
  }

  add("next-action", "primary", "normal");
  if (facts.plan.approvalState !== "none" || facts.plan.materialRisks.length > 0) {
    add("plan-routing", "primary", "normal");
  }
  if (facts.pipeline.state !== "none") add("pipeline-status", "secondary", "normal");
  if (facts.checks.advisory.length > 0) add("advisory-checks", "secondary", "normal");
  if (facts.agentActivity.state !== "none") add("agent-activity", "context", "compact");
  if (facts.corrections.length > 0) add("correction-status", "primary", "normal");
  if (facts.acceptance.state !== "none" || facts.acceptance.history.length > 0) {
    add("acceptance-history", "secondary", "normal");
  }
  if (facts.evidence.captured) add("verification-freshness", "secondary", "normal");

  const fileCount = facts.change.files.length;
  if (fileCount > 0 && fileCount < ADAPTIVE_POLICY.change.largeFileCount) {
    add("focused-diff", "primary", "normal");
  } else if (fileCount >= ADAPTIVE_POLICY.change.largeFileCount) {
    add("large-change-map", "primary", "normal");
  }

  const reasonCodes: ReasonCode[] = ["standard-fallback"];
  return {
    recipeVersion: 1,
    policyVersion: POLICY_VERSION,
    generatorVersion: GENERATOR_VERSION,
    fingerprint: factsFingerprint(facts),
    blocks,
    reasonCodes,
  };
}
