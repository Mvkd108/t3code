import { describe, expect, it } from "vite-plus/test";

import { generateRecipe } from "./generateRecipe";
import { fixtureFacts } from "./fixtures";
import {
  applyOverrides,
  buildDecisionRecord,
  createSubmissionGuard,
  EMPTY_OVERRIDES,
  reduceOverrides,
  type AdaptiveWorkspaceEvent,
} from "./operatorControls";
import { factsFingerprint } from "./facts";

describe("operator overrides", () => {
  it("switches between adaptive and standard mode", () => {
    const overrides = reduceOverrides(
      EMPTY_OVERRIDES,
      { type: "set-mode", mode: "standard" },
      fixtureFacts("verified"),
    );
    expect(overrides.mode).toBe("standard");
    expect(overrides.pinnedBlocks).toEqual([]);
    expect(overrides.pinnedView).toBeNull();
  });

  it("pins a noncritical block into another allowed region", () => {
    const facts = fixtureFacts("small-change");
    const overrides = reduceOverrides(
      EMPTY_OVERRIDES,
      { type: "pin-block", blockId: "plan-routing", region: "secondary" },
      facts,
    );
    expect(overrides.pinnedBlocks).toEqual([{ blockId: "plan-routing", region: "secondary" }]);
  });

  it("unpins one block and leaves other pins alone", () => {
    const facts = fixtureFacts("small-change");
    const pinned = [
      { type: "pin-block", blockId: "plan-routing", region: "secondary" },
      { type: "pin-block", blockId: "pipeline-status", region: "primary" },
      { type: "unpin-block", blockId: "plan-routing" },
    ] as const;
    const overrides = pinned.reduce(
      (current, action) => reduceOverrides(current, action, facts),
      EMPTY_OVERRIDES,
    );
    expect(overrides.pinnedBlocks).toEqual([{ blockId: "pipeline-status", region: "primary" }]);
  });

  it("refuses to pin a block into a region it may not occupy", () => {
    const facts = fixtureFacts("small-change");
    const overrides = reduceOverrides(
      EMPTY_OVERRIDES,
      { type: "pin-block", blockId: "focused-diff", region: "context" },
      facts,
    );
    expect(overrides.pinnedBlocks).toEqual([]);
  });

  it("refuses to demote a block the current facts mark critical", () => {
    const facts = fixtureFacts("waiting-on-question");
    const overrides = reduceOverrides(
      EMPTY_OVERRIDES,
      { type: "pin-block", blockId: "pending-questions", region: "secondary" },
      facts,
    );
    expect(overrides.pinnedBlocks).toEqual([]);
  });

  it("resets overrides to the empty default", () => {
    const mid = reduceOverrides(
      reduceOverrides(
        EMPTY_OVERRIDES,
        { type: "pin-view", view: "focused-diff" },
        fixtureFacts("small-change"),
      ),
      { type: "pin-block", blockId: "plan-routing", region: "secondary" },
      fixtureFacts("small-change"),
    );
    expect(reduceOverrides(mid, { type: "reset" }, fixtureFacts("small-change"))).toEqual(
      EMPTY_OVERRIDES,
    );
  });

  it("applies a pin but never demotes a critical block", () => {
    const facts = fixtureFacts("ambiguous-delivery");
    const decision = generateRecipe(facts);
    const overrides = reduceOverrides(
      EMPTY_OVERRIDES,
      { type: "pin-block", blockId: "recovery-decision", region: "secondary" },
      facts,
    );
    const applied = applyOverrides(decision.recipe, facts, overrides);
    const recovery = applied.blocks.find((block) => block.blockId === "recovery-decision");
    expect(recovery?.region).toBe("critical");
  });

  it("applies an allowed pin", () => {
    const facts = fixtureFacts("small-change");
    const decision = generateRecipe(facts);
    const overrides = reduceOverrides(
      EMPTY_OVERRIDES,
      { type: "pin-block", blockId: "plan-routing", region: "secondary" },
      facts,
    );
    const applied = applyOverrides(decision.recipe, facts, overrides);
    const planRouting = applied.blocks.find((block) => block.blockId === "plan-routing");
    expect(planRouting?.region).toBe("secondary");
  });

  it("pins a preferred view into the primary region", () => {
    const facts = fixtureFacts("large-change");
    const decision = generateRecipe(facts);
    const overrides = reduceOverrides(
      EMPTY_OVERRIDES,
      { type: "pin-view", view: "focused-diff" },
      facts,
    );
    const applied = applyOverrides(decision.recipe, facts, overrides);
    expect(
      applied.blocks.some(
        (block) => block.blockId === "focused-diff" && block.region === "primary",
      ),
    ).toBe(true);
  });
});

describe("the submission guard", () => {
  it("does not double-submit an in-flight action", () => {
    const guard = createSubmissionGuard();
    expect(guard.acquire("accept")).toBe(true);
    expect(guard.acquire("accept")).toBe(false);
    expect(guard.acquire("accept")).toBe(false);
    guard.release("accept");
    expect(guard.acquire("accept")).toBe(true);
  });

  it("tracks distinct actions independently", () => {
    const guard = createSubmissionGuard();
    expect(guard.acquire("approve")).toBe(true);
    expect(guard.acquire("cancel")).toBe(true);
    expect(guard.acquire("approve")).toBe(false);
    expect(guard.isHeld("approve")).toBe(true);
    expect(guard.isHeld("cancel")).toBe(true);
    guard.release("approve");
    expect(guard.isHeld("approve")).toBe(false);
    expect(guard.isHeld("cancel")).toBe(true);
  });
});

describe("the decision record", () => {
  it("is serializable and carries recipe, versions, fingerprint, codes, and overrides", () => {
    const facts = fixtureFacts("stale-evidence");
    const decision = generateRecipe(facts);
    const record = buildDecisionRecord(
      facts,
      decision,
      decision.recipe,
      EMPTY_OVERRIDES,
      null,
      "2026-09-13T00:00:00Z",
    );
    expect(record.fingerprint).toBe(factsFingerprint(facts));
    expect(record.policyVersion).toBe("adaptive-policy-1");
    expect(record.generatorVersion).toBe("adaptive-generator-2");
    expect(record.reasonCodes).toContain("stale-evidence");
    expect(record.trace.length).toBeGreaterThan(0);
    expect(record.overrides).toEqual(EMPTY_OVERRIDES);
    expect(record.fallbackReason).toBeNull();
    expect(record.renderedRegionCounts.critical).toBeGreaterThan(0);
    expect(JSON.parse(JSON.stringify(record))).toEqual(record);
  });

  it("records a fallback reason", () => {
    const facts = fixtureFacts("verified");
    const decision = generateRecipe(facts);
    const record = buildDecisionRecord(
      facts,
      decision,
      decision.recipe,
      EMPTY_OVERRIDES,
      "candidate failed validation",
      "2026-09-13T00:00:00Z",
    );
    expect(record.fallbackReason).toBe("candidate failed validation");
  });
});

describe("the typed measurement contract", () => {
  it("exposes every required event shape", () => {
    const events: readonly AdaptiveWorkspaceEvent[] = [
      { type: "surface-shown", fingerprint: "fp", mode: "adaptive" },
      { type: "required-action-selected", action: "approve-plan", fingerprint: "fp" },
      { type: "mode-changed", mode: "standard" },
      { type: "arrangement-overridden", overrides: EMPTY_OVERRIDES },
      { type: "recipe-fallback", fallbackReason: "candidate failed validation" },
      { type: "review-completed", accepted: true, fingerprint: "fp" },
    ];
    expect(events).toHaveLength(6);
    expect(events.map((event) => event.type)).toEqual([
      "surface-shown",
      "required-action-selected",
      "mode-changed",
      "arrangement-overridden",
      "recipe-fallback",
      "review-completed",
    ]);
  });
});
