import { factsFingerprint, type AdaptiveWorkspaceFacts } from "./facts";
import { leadBlockId } from "./layoutStory";
import type { AdaptiveWorkspaceEvent } from "./operatorControls";
import { POLICY_VERSION } from "./policies";
import {
  BLOCK_REGISTRY,
  mustPlaceInCriticalRegion,
  requiredBlocksFor,
  type Recipe,
} from "./recipeSchema";

export type AiLayoutMode = "off" | "shadow" | "suggest";

export const MODEL_GENERATOR_VERSION = "model-suggestion-1";

export interface ProposedBlock {
  readonly blockId: string;
  readonly region: string;
  readonly prominence: string;
}

/** What the server forwards to the model: facts plus the hard constraints. */
export function layoutRequestFor(facts: AdaptiveWorkspaceFacts) {
  return {
    facts: {
      facts,
      requiredBlocks: requiredBlocksFor(facts),
      criticalBlocks: BLOCK_REGISTRY.filter((meta) =>
        mustPlaceInCriticalRegion(facts, meta.id),
      ).map((meta) => meta.id),
    },
    blocks: BLOCK_REGISTRY.map((meta) => ({
      id: meta.id,
      label: meta.label,
      allowedRegions: [...meta.allowedRegions],
    })),
  };
}

/** Wraps a model's placements as an untrusted candidate for these facts. */
export function candidateFrom(
  blocks: readonly ProposedBlock[],
  facts: AdaptiveWorkspaceFacts,
): unknown {
  return {
    recipeVersion: 1,
    policyVersion: POLICY_VERSION,
    generatorVersion: MODEL_GENERATOR_VERSION,
    fingerprint: factsFingerprint(facts),
    blocks: blocks.map(({ blockId, region, prominence }) => ({ blockId, region, prominence })),
    reasonCodes: [],
  };
}

/** How far a valid proposal agrees with the rules: shared regions and lead. */
export function compareLayouts(rules: Recipe, proposal: Recipe) {
  const regionOf = new Map(rules.blocks.map((block) => [block.blockId, block.region]));
  const same = proposal.blocks.filter((block) => regionOf.get(block.blockId) === block.region);
  return {
    agreement: rules.blocks.length === 0 ? 0 : same.length / rules.blocks.length,
    sameLead: leadBlockId(rules) === leadBlockId(proposal),
  };
}

type CandidateEvent = Extract<AdaptiveWorkspaceEvent, { type: "candidate-evaluated" }>;

/** Totals over logged proposals, for the toolbar and the kill-test review. */
export function summarizeProposals(events: readonly AdaptiveWorkspaceEvent[]) {
  const proposals = events.filter(
    (event): event is CandidateEvent => event.type === "candidate-evaluated",
  );
  const valid = proposals.filter((event) => event.valid);
  return {
    proposed: proposals.length,
    valid: valid.length,
    sameLead: valid.filter((event) => event.sameLead).length,
    adopted: proposals.filter((event) => event.adopted).length,
  };
}
