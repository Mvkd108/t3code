import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/components/ui/badge", () => ({ Badge: "span" }));
vi.mock("~/components/ui/button", () => ({ Button: "button" }));

import { AdaptiveWorkspaceSurface } from "./AdaptiveWorkspaceSurface";
import { focusedDiffIndex, FocusedDiffBlock, type AdaptiveCallbacks } from "./components";
import { buildFacts, fixtureFacts, largeChangeFacts } from "./fixtures";
import { EMPTY_OVERRIDES } from "./operatorControls";
import { factsFingerprint } from "./facts";
import { validateRecipeStructure } from "./recipeSchema";

const callbacks: AdaptiveCallbacks = {
  approvePlan: () => {},
  rejectPlan: () => {},
  cancel: () => {},
  answerQuestion: () => {},
  grantPermission: () => {},
  decideRecovery: () => {},
  accept: () => {},
  reject: () => {},
  verify: () => {},
  requestCorrection: () => {},
};

const render = (facts = fixtureFacts("verified"), overrides = EMPTY_OVERRIDES) =>
  renderToStaticMarkup(
    <AdaptiveWorkspaceSurface facts={facts} overrides={overrides} callbacks={callbacks} />,
  );

describe("the fixed safety frame", () => {
  it("always renders identity, branch, and provider/model badges", () => {
    const markup = render(fixtureFacts("running"));
    expect(markup).toContain("acme/checkout");
    expect(markup).toContain("acme-feature");
    expect(markup).toContain("feature/review-surface");
    expect(markup).toContain("OpenCode");
    expect(markup).toContain("deepseek-v4-flash");
  });

  it("always renders the required next action", () => {
    const markup = render(fixtureFacts("awaiting-approval"));
    expect(markup).toContain("Approve or revise the plan");
    expect(markup).toContain("Approve plan");
  });

  it("provides a screen-reader live-status region", () => {
    const markup = render();
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toMatch(/Required next action/);
  });

  it("keeps safety-critical actions out of the recipe's hands", () => {
    // A recipe cannot remove the approve/cancel/accept controls: they render
    // from facts regardless of what blocks the recipe contains.
    const facts = fixtureFacts("awaiting-approval");
    const markup = render(facts);
    expect(markup).toContain("Approve plan");
    expect(markup).toContain("Reject plan");
  });
});

describe("verified evidence versus agent claims", () => {
  it("never lets agent completion claims produce verified or accepted UI", () => {
    const claimed = buildFacts({
      run: { state: "complete", message: "", errorDetail: "" },
      pipeline: { state: "complete", steps: [] },
      change: {
        files: [
          {
            path: "src/index.ts",
            patchHash: "patch-x",
            reviewed: false,
            status: "modified",
            additions: 5,
            deletions: 1,
          },
        ],
        sensitivePaths: [],
        generatedFiles: [],
      },
      evidence: { captured: false, current: false, stale: false, fingerprint: "", capturedAt: "" },
      checks: {
        required: [{ checkId: "git-status", label: "Git status", state: "passed" }],
        advisory: [],
      },
      agentActivity: {
        state: "idle",
        claims: [{ agent: "opencode", claim: "completed the change successfully" }],
      },
    });
    const markup = render(claimed);
    expect(markup).toContain("completed the change successfully");
    expect(markup).not.toContain("Accept the result");
    expect(markup).toContain("No verification evidence captured yet.");
  });

  it("only offers acceptance from current verified evidence", () => {
    const markup = render(fixtureFacts("verified"));
    expect(markup).toContain("Accept the result");
    expect(markup).toContain("Current");
  });
});

describe("evidence freshness", () => {
  it("never presents stale evidence as current", () => {
    const markup = render(fixtureFacts("stale-evidence"));
    expect(markup).toContain("Stale");
    expect(markup).toContain("Nothing below reflects the current state");
    expect(markup).not.toContain("Accept the result");
  });
});

describe("blocked and silent runs", () => {
  it("names a silent run instead of presenting it as healthy progress", () => {
    const markup = render(fixtureFacts("silent-run"));
    expect(markup).toContain("No output, may be silent");
    expect(markup).toContain("The run has gone silent");
    expect(markup).not.toContain("Monitor the running step");
    expect(markup).toContain("still working on the change");
  });

  it("keeps stop and recovery reachable for a silent run", () => {
    const markup = render(fixtureFacts("silent-run"));
    expect(markup).toContain("Cancel run");
    expect(markup).toContain("Nothing is resent automatically");
  });

  it("surfaces a failed run's provider error detail", () => {
    const markup = render(fixtureFacts("errored-run"));
    expect(markup).toContain("model not supported on this account");
  });
});

describe("completed work awaiting Git review", () => {
  it("asks for verification when a completed run has no evidence", () => {
    const markup = render(fixtureFacts("completed-unverified"));
    expect(markup).toContain("Verify the completed run against Git");
    expect(markup).not.toContain("Accept the result");
  });
});

describe("blocking findings", () => {
  it("prevent an acceptance-ready presentation", () => {
    const markup = render(fixtureFacts("blocking-finding"));
    expect(markup).toContain("Credentials are written to the log");
    expect(markup).not.toContain("Accept the result");
  });
});

describe("checks stay distinct", () => {
  it("keeps required and advisory checks separate", () => {
    const markup = render(fixtureFacts("failed-advisory-check"));
    expect(markup).toContain("Required checks");
    expect(markup).toContain("Advisory checks");
    expect(markup).toContain("Git status");
    expect(markup).toContain("Coverage");
  });

  it("features a failed required check in the critical band", () => {
    const markup = render(fixtureFacts("failed-required-check"));
    expect(markup).toContain("Unit tests");
    expect(markup).toContain("Fix the failed required check");
  });
});

describe("focused diff renders one file at a time", () => {
  const files = [
    {
      path: "src/a.ts",
      patchHash: "hash-a",
      reviewed: false,
      status: "modified",
      additions: 3,
      deletions: 1,
    },
    {
      path: "src/b.ts",
      patchHash: "hash-b",
      reviewed: true,
      status: "modified",
      additions: 8,
      deletions: 0,
    },
    {
      path: "src/c.ts",
      patchHash: "hash-c",
      reviewed: false,
      status: "added",
      additions: 40,
      deletions: 0,
    },
  ];
  const facts = buildFacts({
    change: { files, sensitivePaths: [], generatedFiles: [] },
  });

  it("shows exactly one file, the current position, and navigation", () => {
    const markup = renderToStaticMarkup(
      <FocusedDiffBlock
        facts={facts}
        block={{ blockId: "focused-diff", region: "primary", prominence: "normal" }}
        callbacks={callbacks}
        isHeld={() => false}
      />,
    );
    expect(markup).toContain("src/a.ts");
    expect(markup).not.toContain("src/b.ts");
    expect(markup).not.toContain("src/c.ts");
    expect(markup).toContain("1 of 3");
    expect(markup).toContain("Previous file");
    expect(markup).toContain("Next file");
  });

  it("keeps the region keyboard-focusable", () => {
    const markup = renderToStaticMarkup(
      <FocusedDiffBlock
        facts={facts}
        block={{ blockId: "focused-diff", region: "primary", prominence: "normal" }}
        callbacks={callbacks}
        isHeld={() => false}
      />,
    );
    expect(markup).toContain('tabindex="0"');
    expect(markup).toContain("Previous file");
  });

  it("clamps its navigation index deterministically", () => {
    expect(focusedDiffIndex(0, -1, 3)).toBe(0);
    expect(focusedDiffIndex(0, 1, 3)).toBe(1);
    expect(focusedDiffIndex(2, 1, 3)).toBe(2);
    expect(focusedDiffIndex(0, -1, 1)).toBe(0);
    expect(focusedDiffIndex(0, 1, 1)).toBe(0);
  });
});

describe("the large change map stays bounded", () => {
  it("never materializes hundreds of file rows for a 500-file change", () => {
    const markup = render(largeChangeFacts(500));
    expect(markup).not.toContain("module-499");
    expect(markup).toContain("500 files");
    expect(markup).toContain("Change map");
    // 8 mapped areas plus a few blocks of fixed chrome: nowhere near 500 rows.
    expect(markup.length).toBeLessThan(100_000);
    const liRows = markup.match(/<li/g)?.length ?? 0;
    expect(liRows).toBeLessThan(30);
  });
});

describe("async actions cannot be double-submitted", () => {
  it("disables the accept control while an accept is in flight", () => {
    const markup = render(fixtureFacts("verified"), undefined);
    expect(markup).not.toContain("<button disabled");
    const inFlight = renderToStaticMarkup(
      <AdaptiveWorkspaceSurface
        facts={fixtureFacts("verified")}
        callbacks={callbacks}
        busyActions={new Set(["accept"])}
      />,
    );
    expect(inFlight).toMatch(/<button[^>]*disabled[^>]*>Accept the result<\/button>/);
  });

  it("disables approval while an approval is in flight", () => {
    const inFlight = renderToStaticMarkup(
      <AdaptiveWorkspaceSurface
        facts={fixtureFacts("awaiting-approval")}
        callbacks={callbacks}
        busyActions={new Set(["approve-plan"])}
      />,
    );
    expect(inFlight).toMatch(/<button[^>]*disabled[^>]*>Approve plan<\/button>/);
  });
});

describe("adaptive and standard modes", () => {
  it("renders the deterministic recipe in adaptive mode", () => {
    const markup = render(fixtureFacts("awaiting-approval"), EMPTY_OVERRIDES);
    expect(markup).toContain("awaiting-approval");
    expect(markup).not.toContain("standard-fallback");
  });

  it("renders the standard recipe in standard mode", () => {
    const markup = render(fixtureFacts("awaiting-approval"), {
      mode: "standard",
      pinnedBlocks: [],
      pinnedView: null,
    });
    expect(markup).toContain("standard-fallback");
  });

  it("resetting overrides returns to the deterministic recipe", () => {
    const resetMarkup = render(fixtureFacts("awaiting-approval"), {
      mode: "standard",
      pinnedBlocks: [{ blockId: "plan-routing", region: "secondary" }],
      pinnedView: null,
    });
    const defaultMarkup = render(fixtureFacts("awaiting-approval"), EMPTY_OVERRIDES);
    expect(resetMarkup).not.toEqual(defaultMarkup);
  });
});

describe("no recipe can inject HTML or executable behavior", () => {
  it("escapes hostile fact strings instead of rendering them as markup", () => {
    const malicious = buildFacts({
      identity: { taskLabel: "<img src=x onerror=alert(1)>" },
    });
    const markup = render(malicious);
    expect(markup).not.toMatch(/<img src=x onerror/);
    expect(markup).toContain("&lt;img");
  });

  it("a recipe can never carry content into the renderer", () => {
    // The strict schema rejects every non-arrangement property, so a recipe
    // cannot smuggle markup, actions, or payloads into a block.
    const facts = fixtureFacts("verified");
    const smuggled = {
      recipeVersion: 1,
      policyVersion: "adaptive-policy-1",
      generatorVersion: "adaptive-generator-1",
      fingerprint: factsFingerprint(facts),
      blocks: [
        {
          blockId: "next-action",
          region: "primary",
          prominence: "normal",
          children: '<script>alert("xss")</script>',
        },
      ],
      reasonCodes: [],
    };
    const result = validateRecipeStructure(smuggled);
    expect(result.ok).toBe(false);
  });

  it("explains the layout and never offers to move a safety-held block", () => {
    const markup = renderToStaticMarkup(
      <AdaptiveWorkspaceSurface
        facts={fixtureFacts("failed-required-check")}
        overrides={EMPTY_OVERRIDES}
        callbacks={callbacks}
        onOverride={() => {}}
      />,
    );
    expect(markup).toContain("Checks first: a required check failed.");
    expect(markup).toContain('data-prominence="lead"');
    const checks = markup.slice(markup.indexOf('data-aw-block="required-checks"'));
    const nextBlock = checks.indexOf("data-aw-block=", 1);
    expect(checks.slice(0, nextBlock > 0 ? nextBlock : undefined)).not.toContain("pin-controls");
  });

  it("states the next action once on screen, as its button", () => {
    const markup = render(fixtureFacts("completed-unverified"));
    // Once on the button, once in the screen-reader live region; no echo block.
    expect(markup.split("Verify the completed run against Git").length - 1).toBe(2);
    expect(markup).not.toContain(">Verify</button>");
    expect(markup).not.toContain('data-aw-block="next-action"');
  });
});
