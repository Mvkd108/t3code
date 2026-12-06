import { describe, expect, it } from "vite-plus/test";

import { fixtureFacts } from "./fixtures";
import { generateRecipe } from "./generateRecipe";
import { layoutStory, leadBlockId } from "./layoutStory";
import { EMPTY_OVERRIDES } from "./operatorControls";

const story = (name: string) =>
  layoutStory(generateRecipe(fixtureFacts(name)).trace, EMPTY_OVERRIDES);

describe("layout story", () => {
  it("tells the highest-priority rule, not a supporting one", () => {
    expect(story("awaiting-approval")).toMatchObject({ code: "awaiting-approval", focus: "plan" });
    expect(story("failed-required-check")).toMatchObject({
      code: "required-check-failed",
      focus: "checks",
    });
    expect(story("waiting-on-question").focus).toBe("run");
    expect(story("completed-unverified").sentence).toContain("Git has not confirmed it");
  });

  it("never turns a finished agent into an acceptance story", () => {
    expect(story("completed-unverified").focus).not.toBe("acceptance");
  });

  it("says when the standard layout or pins are in force", () => {
    const trace = generateRecipe(fixtureFacts("running")).trace;
    expect(layoutStory(trace, { ...EMPTY_OVERRIDES, mode: "standard" }).sentence).toMatch(
      /^Standard layout/,
    );
    expect(
      layoutStory(trace, {
        ...EMPTY_OVERRIDES,
        pinnedBlocks: [{ blockId: "agent-activity", region: "primary" }],
      }).sentence,
    ).toContain("Your pins are applied.");
  });

  it("gives the lead slot to the plan, not the next-action echo, while approval waits", () => {
    expect(leadBlockId(generateRecipe(fixtureFacts("awaiting-approval")).recipe)).toBe(
      "plan-routing",
    );
    expect(leadBlockId(generateRecipe(fixtureFacts("large-change")).recipe)).not.toBe(
      "next-action",
    );
  });
});
