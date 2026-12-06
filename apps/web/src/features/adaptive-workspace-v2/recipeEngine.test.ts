import { describe, expect, it } from "vite-plus/test";

import { evaluateCandidate } from "./evaluateCandidate";
import { factsFingerprint } from "./facts";
import { generateRecipe } from "./generateRecipe";
import {
  blockMeta,
  RECIPE_REGIONS,
  requiredBlocksFor,
  standardRecipe,
  validateCandidate,
  validateRecipeForFacts,
  validateRecipeStructure,
} from "./recipeSchema";
import { FIXTURE_NAMES, fixtureFacts, largeChangeFacts } from "./fixtures";

const everyFixture = () => FIXTURE_NAMES.map(fixtureFacts);

describe("the recipe engine covers every required product state", () => {
  it("produces a valid recipe for every fixture state", () => {
    for (const facts of everyFixture()) {
      const decision = generateRecipe(facts);
      const check = validateRecipeForFacts(decision.recipe, facts);
      expect(
        check.ok,
        `${facts.identity.taskLabel} produced an invalid recipe: ${check.errors.join("; ")}`,
      ).toBe(true);
    }
  });

  it("honours every fact-driven required block", () => {
    for (const facts of everyFixture()) {
      const recipe = generateRecipe(facts).recipe;
      const present = new Set(recipe.blocks.map((block) => block.blockId));
      for (const blockId of requiredBlocksFor(facts)) {
        expect(present.has(blockId), `recipe dropped required block ${blockId}`).toBe(true);
      }
    }
  });

  it("never places a critical state below the primary region", () => {
    for (const facts of everyFixture()) {
      const recipe = generateRecipe(facts).recipe;
      for (const block of recipe.blocks) {
        const meta = blockMeta(block.blockId);
        expect(meta.allowedRegions, `block ${block.blockId} left its allowed regions`).toContain(
          block.region,
        );
      }
      const check = validateRecipeForFacts(recipe, facts);
      expect(check.ok).toBe(true);
    }
  });

  it("keeps every generated recipe within the block-count bound", () => {
    for (const facts of everyFixture()) {
      const recipe = generateRecipe(facts).recipe;
      expect(recipe.blocks.length).toBeLessThanOrEqual(16);
    }
  });

  it("treats change size as one signal, not the whole layout", () => {
    // A large change still puts stale evidence and failed required checks in
    // the critical band instead of letting the map dominate.
    const facts = {
      ...largeChangeFacts(500),
      evidence: {
        captured: true,
        current: false,
        stale: true,
        fingerprint: "fp-old",
        capturedAt: "",
      },
      checks: {
        required: [{ checkId: "tests", label: "Unit tests", state: "failed" as const }],
        advisory: [],
      },
    };
    const recipe = generateRecipe(facts).recipe;
    const critical = recipe.blocks
      .filter((block) => block.region === "critical")
      .map((block) => block.blockId);
    expect(critical).toContain("verification-freshness");
    expect(critical).toContain("required-checks");
    expect(recipe.blocks.some((block) => block.blockId === "large-change-map")).toBe(true);
  });
});

describe("determinism", () => {
  it("produces the identical recipe for identical facts", () => {
    for (const facts of everyFixture()) {
      expect(generateRecipe(facts).recipe).toEqual(generateRecipe(facts).recipe);
    }
  });

  it("produces the identical fingerprint for identical facts", () => {
    for (const facts of everyFixture()) {
      expect(factsFingerprint(facts)).toBe(factsFingerprint(facts));
    }
  });

  it("records the same reason codes and trace for identical facts", () => {
    const facts = fixtureFacts("awaiting-approval");
    const first = generateRecipe(facts);
    const second = generateRecipe(facts);
    expect(first.trace).toEqual(second.trace);
    expect(first.recipe.reasonCodes).toEqual(second.recipe.reasonCodes);
  });

  it("produces a stable standard recipe for the same facts", () => {
    const facts = fixtureFacts("verified");
    expect(standardRecipe(facts)).toEqual(standardRecipe(facts));
  });
});

describe("strict recipe validation", () => {
  const valid = () => {
    const decision = generateRecipe(fixtureFacts("awaiting-approval"));
    return decision.recipe;
  };

  it("rejects unknown top-level recipe properties", () => {
    const candidate = { ...valid(), rationale: "because I said so" };
    const result = validateRecipeStructure(candidate);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toMatch(/unknown recipe property "rationale"/);
  });

  it("rejects arbitrary note text anywhere in the recipe", () => {
    const candidate = { ...valid(), note: "looks good to me" };
    expect(validateRecipeStructure(candidate).ok).toBe(false);
  });

  it("rejects unknown block kinds", () => {
    const candidate = {
      ...valid(),
      blocks: [{ blockId: "shiny-new-block", region: "primary", prominence: "normal" }],
    };
    const result = validateRecipeStructure(candidate);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toMatch(/unknown blockId/);
  });

  it("rejects recipe-provided counts, statuses, and actions", () => {
    const withCount = {
      ...valid(),
      blocks: [{ blockId: "required-checks", region: "primary", prominence: "normal", count: 5 }],
    };
    expect(validateRecipeStructure(withCount).ok).toBe(false);
    const withStatus = {
      ...valid(),
      blocks: [
        { blockId: "focused-diff", region: "primary", prominence: "normal", status: "passed" },
      ],
    };
    expect(validateRecipeStructure(withStatus).ok).toBe(false);
    const withAction = {
      ...valid(),
      blocks: [
        {
          blockId: "next-action",
          region: "primary",
          prominence: "normal",
          action: { type: "accept" },
        },
      ],
    };
    expect(validateRecipeStructure(withAction).ok).toBe(false);
  });

  it("rejects blocks outside the bounded region set", () => {
    const candidate = {
      ...valid(),
      blocks: [{ blockId: "plan-routing", region: "huge", prominence: "normal" }],
    };
    expect(validateRecipeStructure(candidate).ok).toBe(false);
  });

  it("rejects a recipe that exceeds the maximum block count", () => {
    const ids = [
      "next-action",
      "plan-routing",
      "pipeline-status",
      "agent-activity",
      "acceptance-history",
      "advisory-checks",
      "correction-status",
      "review-findings",
      "verification-freshness",
      "focused-diff",
      "large-change-map",
      "required-checks",
      "conflicts",
      "pending-questions",
      "pending-permissions",
      "recovery-decision",
    ] as const;
    const blocks = Array.from({ length: 17 }, (_, index) => ({
      blockId: ids[index] ?? "next-action",
      region: "primary" as const,
      prominence: "normal" as const,
    }));
    const result = validateRecipeStructure({ ...valid(), blocks });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toMatch(/maximum/);
  });

  it("rejects duplicate blocks", () => {
    const candidate = {
      ...valid(),
      blocks: [
        { blockId: "plan-routing", region: "primary", prominence: "normal" },
        { blockId: "plan-routing", region: "secondary", prominence: "compact" },
      ],
    };
    const result = validateRecipeStructure(candidate);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toMatch(/duplicate/);
  });

  it("rejects unknown reason codes", () => {
    const candidate = { ...valid(), reasonCodes: ["i-made-this-up"] };
    expect(validateRecipeStructure(candidate).ok).toBe(false);
  });

  it("rejects a recipe missing a fact-required block", () => {
    const facts = fixtureFacts("waiting-on-question");
    const recipe = generateRecipe(facts).recipe;
    const stripped = {
      ...recipe,
      blocks: recipe.blocks.filter((block) => block.blockId !== "pending-questions"),
    };
    const result = validateRecipeForFacts(stripped, facts);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.errors.join(" ")).toMatch(/required block "pending-questions" is missing/);
  });

  it("rejects a critical block demoted to a secondary region", () => {
    const facts = fixtureFacts("ambiguous-delivery");
    const recipe = generateRecipe(facts).recipe;
    const demoted = {
      ...recipe,
      blocks: recipe.blocks.map((block) =>
        block.blockId === "recovery-decision" ? { ...block, region: "secondary" as const } : block,
      ),
    };
    const result = validateRecipeForFacts(demoted, facts);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toMatch(/critical block "recovery-decision"/);
  });

  it("accepts a well-formed candidate when it respects every invariant", () => {
    const facts = fixtureFacts("verified");
    const recipe = generateRecipe(facts).recipe;
    const result = validateCandidate(recipe, facts);
    expect(result.ok).toBe(true);
  });
});

describe("the model shadow boundary falls back deterministically", () => {
  it("falls back for garbage candidates", () => {
    const facts = fixtureFacts("verified");
    const comparison = evaluateCandidate({ blocks: [] }, facts);
    expect(comparison.outcome).toBe("fallback");
    expect(comparison.fallbackReason).not.toBeNull();
    expect(comparison.recipe).toEqual(comparison.deterministic);
  });

  it("falls back for a candidate that hides a required block", () => {
    const facts = fixtureFacts("stale-evidence");
    const recipe = generateRecipe(facts).recipe;
    const sneaky = {
      ...recipe,
      blocks: recipe.blocks.filter((block) => block.blockId !== "verification-freshness"),
    };
    const comparison = evaluateCandidate(sneaky, facts, { adopt: true });
    expect(comparison.outcome).toBe("fallback");
    expect(comparison.fallbackReason).toMatch(/required block "verification-freshness"/);
    expect(comparison.recipe).toEqual(comparison.deterministic);
  });

  it("never adopts a candidate that would place a critical state in context", () => {
    const facts = fixtureFacts("blocking-finding");
    const recipe = generateRecipe(facts).recipe;
    const sneaky = {
      ...recipe,
      blocks: recipe.blocks.map((block) =>
        block.blockId === "review-findings" ? { ...block, region: "context" as const } : block,
      ),
    };
    const comparison = evaluateCandidate(sneaky, facts, { adopt: true });
    expect(comparison.outcome).toBe("fallback");
    expect(comparison.recipe).toEqual(comparison.deterministic);
  });

  it("reports a valid candidate in shadow mode without rendering it", () => {
    const facts = fixtureFacts("small-change");
    const recipe = generateRecipe(facts).recipe;
    const comparison = evaluateCandidate(recipe, facts);
    expect(comparison.outcome).toBe("deterministic");
    expect(comparison.candidate).not.toBeNull();
    expect(comparison.recipe).toEqual(comparison.deterministic);
  });
});

describe("standard mode", () => {
  it("produces a deterministic recipe labelled as the fallback", () => {
    const facts = fixtureFacts("awaiting-approval");
    const recipe = standardRecipe(facts);
    expect(recipe.reasonCodes).toContain("standard-fallback");
    expect(validateRecipeForFacts(recipe, facts).ok).toBe(true);
  });
});

describe("recipe shape constraints", () => {
  it("bounded regions and prominences are exhaustive", () => {
    expect(RECIPE_REGIONS).toEqual(["critical", "primary", "secondary", "context"]);
  });
});
