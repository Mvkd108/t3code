/**
 * Versioned policy thresholds for the Adaptive Workspace V2 generator.
 *
 * Thresholds live here — a versioned object — rather than as unexplained
 * module constants, so a policy change is an explicit versioned decision and
 * the same facts plus the same policy version always produce the same recipe.
 */

export const POLICY_VERSION = "adaptive-policy-1";
export const GENERATOR_VERSION = "adaptive-generator-2";

export interface AdaptivePolicyV1 {
  readonly policyVersion: "adaptive-policy-1";
  readonly generatorVersion: "adaptive-generator-2";
  readonly change: {
    /** At or below this file count, the focused per-file diff is the primary surface. */
    readonly smallFileCount: number;
    /** At or above this file count, the large-change map replaces per-file reading. */
    readonly largeFileCount: number;
    /** How many areas the large-change map shows before collapsing the rest. */
    readonly maxMappedAreas: number;
  };
  readonly layout: {
    /** How many critical/primary blocks may be promoted to `featured` prominence. */
    readonly featuredBlockLimit: number;
    /** Maximum number of blocks a recipe may contain. */
    readonly maxRecipeBlocks: number;
  };
  readonly evidence: {
    /**
     * Region a stale-evidence indicator is forced into. Bounded to the
     * critical/primary set by the recipe validator regardless of this value.
     */
    readonly staleEvidenceRegion: "critical";
  };
}

export const ADAPTIVE_POLICY: AdaptivePolicyV1 = {
  policyVersion: "adaptive-policy-1",
  generatorVersion: "adaptive-generator-2",
  change: {
    smallFileCount: 25,
    largeFileCount: 100,
    maxMappedAreas: 8,
  },
  layout: {
    featuredBlockLimit: 3,
    maxRecipeBlocks: 16,
  },
  evidence: {
    staleEvidenceRegion: "critical",
  },
};
