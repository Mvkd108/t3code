import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/components/ui/badge", () => ({ Badge: "span" }));
vi.mock("~/components/ui/button", () => ({ Button: "button" }));

import { AdaptiveWorkspaceSurface } from "./AdaptiveWorkspaceSurface";
import { candidateFrom, compareLayouts, summarizeProposals } from "./aiLayout";
import type { AdaptiveCallbacks } from "./components";
import { evaluateCandidate } from "./evaluateCandidate";
import { fixtureFacts } from "./fixtures";
import { generateRecipe } from "./generateRecipe";

const noop = () => {};
const callbacks = new Proxy({}, { get: () => noop }) as AdaptiveCallbacks;

const failed = fixtureFacts("failed-required-check");
const rules = generateRecipe(failed).recipe;
const asProposal = rules.blocks.map(({ blockId, region, prominence }) => ({
  blockId,
  region,
  prominence,
}));

describe("AI-suggested layouts", () => {
  it("adopts a valid proposal only when asked, and says so", () => {
    const candidate = candidateFrom(asProposal, failed);
    expect(evaluateCandidate(candidate, failed).outcome).toBe("deterministic");
    expect(evaluateCandidate(candidate, failed, { adopt: true }).outcome).toBe("adopted");
    const markup = renderToStaticMarkup(
      <AdaptiveWorkspaceSurface
        facts={failed}
        callbacks={callbacks}
        candidate={candidate}
        adoptCandidate
      />,
    );
    expect(markup).toContain("AI-suggested layout, checked against the safety rules.");
  });

  it("falls back when a proposal demotes a failed required check", () => {
    const demoted = asProposal.map((block) =>
      block.blockId === "required-checks" ? { ...block, region: "context" } : block,
    );
    const result = evaluateCandidate(candidateFrom(demoted, failed), failed, { adopt: true });
    expect(result.outcome).toBe("fallback");
    expect(result.recipe).toEqual(result.deterministic);
  });

  it("rejects a proposal made for earlier facts", () => {
    const stale = candidateFrom(asProposal, fixtureFacts("running"));
    expect(evaluateCandidate(stale, failed, { adopt: true }).fallbackReason).toBe(
      "candidate was made for different facts",
    );
  });

  it("rejects unknown blocks and invented text", () => {
    const smuggled = candidateFrom(
      [...asProposal, { blockId: "free-text", region: "primary", prominence: "featured" }],
      failed,
    );
    expect(evaluateCandidate(smuggled, failed, { adopt: true }).outcome).toBe("fallback");
  });

  it("scores agreement with the rules and tallies the log", () => {
    const valid = evaluateCandidate(candidateFrom(asProposal, failed), failed).candidate!;
    expect(compareLayouts(rules, valid)).toEqual({ agreement: 1, sameLead: true });
    const base = { fingerprint: "f", model: "m", fallbackReason: null, agreement: 1 };
    expect(
      summarizeProposals([
        { type: "candidate-evaluated", ...base, valid: true, sameLead: true, adopted: true },
        { type: "candidate-evaluated", ...base, valid: false, sameLead: false, adopted: false },
        { type: "mode-changed", mode: "adaptive" },
      ]),
    ).toEqual({ proposed: 2, valid: 1, sameLead: 1, adopted: 1 });
  });
});
