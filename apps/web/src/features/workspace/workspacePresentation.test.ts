import { describe, expect, it } from "vite-plus/test";
import {
  acceptedFacts,
  completedUnverifiedFacts,
  verifiedFacts,
} from "../adaptive-workspace-v2/fixtures";
import { custodyChain, projectName } from "./workspacePresentation";

const marks = (facts: Parameters<typeof custodyChain>[0]) =>
  custodyChain(facts).map((link) => link.mark);

describe("chain of custody", () => {
  it("draws a finished agent as a claim, never as proof", () => {
    expect(marks(completedUnverifiedFacts()).slice(1)).toEqual([
      "claimed",
      "claimed",
      "open",
      "open",
    ]);
    const verified = marks(verifiedFacts());
    expect(verified[3]).toBe("proven");
    expect(verified[4]).not.toBe("proven");
  });
  it("demotes reviewed, checked and accepted links when evidence is stale", () => {
    const accepted = acceptedFacts();
    expect(marks(accepted).slice(3)).toEqual(["proven", "proven"]);
    const stale = { ...accepted, evidence: { ...accepted.evidence, stale: true } };
    expect(marks(stale).slice(2)).toEqual(["claimed", "claimed", "claimed"]);
    expect(custodyChain(stale)[4]?.detail).toBe("Accepted an earlier revision");
  });
  it("never turns missing checks or an empty change set into proof", () => {
    const verified = verifiedFacts();
    const empty = {
      ...verified,
      checks: { required: [], advisory: [] },
      change: { ...verified.change, files: [] },
    };
    expect(marks(empty).slice(2, 4)).toEqual(["open", "open"]);
    expect(marks(null).includes("proven")).toBe(false);
  });
  it("identifies Windows, WSL and Unix project folders without changing stored paths", () => {
    expect(projectName("C:\\work\\review-workspace\\")).toBe("review-workspace");
    expect(projectName("\\\\wsl$\\Ubuntu\\home\\me\\project")).toBe("project");
    expect(projectName("/home/me/project/")).toBe("project");
    expect(projectName("C:/work/repo", "My named project")).toBe("My named project");
    expect(projectName("C:/work/repo", "  ")).toBe("repo");
  });
});
