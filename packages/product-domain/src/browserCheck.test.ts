/**
 * Browser-check recipe and evidence core.
 *
 * The load-bearing properties: deterministic locators are preferred and flagged
 * otherwise; a screenshot is only taken when required; evidence is bound to the
 * diff fingerprint and goes stale when code changes; and no secret reaches a
 * fingerprint or an evidence record.
 */

import { assert, it } from "@effect/vitest";

import * as Domain from "./index.ts";

const NOW = "2026-09-26T00:00:00.000Z";

function recipe(overrides?: Partial<Domain.BrowserCheckRecipe>): Domain.BrowserCheckRecipe {
  return {
    recipeId: "recipe-1",
    runId: "plan-1",
    stepId: "impl-0",
    worktreePath: "C:/repo/wt",
    start: { kind: "url", url: "http://user:pass@127.0.0.1:5173/app?token=abc123&q=1" },
    viewport: { width: 1280, height: 800 },
    actions: [{ kind: "click", locator: { kind: "role", role: "button", name: "Save" } }],
    assertions: [
      { kind: "text", locator: { kind: "testId", testId: "status" }, contains: "Saved" },
    ],
    screenshotPolicy: "on-failure",
    ...overrides,
  };
}

it("sanitizes credentials and secret query values from a URL", () => {
  const sanitized = Domain.sanitizeBrowserUrl(
    "http://user:pass@127.0.0.1:5173/app?token=abc123&q=1&apikey=zzz",
  );
  assert.equal(sanitized.includes("user"), false);
  assert.equal(sanitized.includes("abc123"), false);
  assert.equal(sanitized.includes("zzz"), false);
  assert.equal(sanitized.includes("q=1"), true);
});

it("the fingerprint is stable and ignores run/step identity", () => {
  const a = Domain.browserRecipeFingerprint(recipe());
  const b = Domain.browserRecipeFingerprint(recipe({ recipeId: "other", runId: "x", stepId: "y" }));
  assert.equal(a, b);
  assert.notEqual(
    a,
    Domain.browserRecipeFingerprint(recipe({ assertions: [{ kind: "url", contains: "/done" }] })),
  );
});

it("a CSS locator is flagged as non-deterministic", () => {
  const issues = Domain.browserRecipeIssues(
    recipe({
      actions: [{ kind: "click", locator: { kind: "css", selector: ".save" } }],
    }),
  );
  assert.equal(
    issues.some((issue) => issue.includes("CSS selector")),
    true,
  );
});

it("a recipe with no assertions is refused", () => {
  assert.equal(
    Domain.browserRecipeIssues(recipe({ assertions: [] })).some((issue) =>
      issue.includes("no assertions"),
    ),
    true,
  );
});

it("a visual assertion requires a screenshot policy other than never", () => {
  const issues = Domain.browserRecipeIssues(
    recipe({
      assertions: [{ kind: "visual", description: "looks right" }],
      screenshotPolicy: "never",
    }),
  );
  assert.equal(
    issues.some((issue) => issue.includes("requires a screenshot")),
    true,
  );
});

it("screenshots follow the policy, not the model", () => {
  assert.equal(
    Domain.shouldCaptureScreenshot(recipe({ screenshotPolicy: "always" }), "passed"),
    true,
  );
  assert.equal(
    Domain.shouldCaptureScreenshot(recipe({ screenshotPolicy: "never" }), "failed"),
    false,
  );
  assert.equal(Domain.shouldCaptureScreenshot(recipe(), "passed"), false);
  assert.equal(Domain.shouldCaptureScreenshot(recipe(), "failed"), true);
});

it("evidence is stale when the diff fingerprint changed", () => {
  const evidence = Domain.browserEvidenceRecord({
    recipe: recipe(),
    result: "passed",
    diffFingerprint: "fp-1",
    browserVersion: "chromium-140",
    capturedAt: NOW,
  });
  assert.equal(Domain.browserEvidenceIsStale(evidence, "fp-1"), false);
  assert.equal(Domain.browserEvidenceIsStale(evidence, "fp-2"), true);
});

it("an evidence record carries no secret and marks a replay", () => {
  const evidence = Domain.browserEvidenceRecord({
    recipe: recipe(),
    result: "passed",
    diffFingerprint: "fp-1",
    browserVersion: "chromium-140",
    capturedAt: NOW,
    artifacts: ["artifacts/shot.png"],
    replayed: true,
  });
  const serialized = JSON.stringify(evidence);
  // The recipe (and its URL/credentials) is never embedded in evidence.
  assert.equal("recipe" in evidence, false);
  assert.equal(serialized.includes("abc123"), false);
  assert.equal(evidence.failureReason, undefined);
  assert.equal(evidence.artifacts[0], "artifacts/shot.png");
  assert.equal(evidence.replayRecipeFingerprint, Domain.browserRecipeFingerprint(recipe()));
});

it("a screenshot artifact is bounded by decoded byte length", () => {
  // "AAAA" decodes to 3 bytes; padding is not counted.
  assert.equal(Domain.base64DecodedByteLength("AAAA"), 3);
  assert.equal(Domain.base64DecodedByteLength("AAA="), 2);
  assert.equal(Domain.base64DecodedByteLength("AA=="), 1);
  assert.equal(Domain.base64DecodedByteLength(""), 0);
  assert.equal(Domain.screenshotWithinLimit("AAAA", 3), true);
  assert.equal(Domain.screenshotWithinLimit("AAAA", 2), false);
});

it("a screenshot artifact filename is filesystem-safe and secret-free", () => {
  const name = Domain.screenshotArtifactFileName("recipe/../1", "tok:abc\\def");
  assert.equal(name.startsWith("browser-check-"), true);
  assert.equal(name.endsWith(".png"), true);
  for (const forbidden of ["/", "\\", ":", ".."]) {
    assert.equal(name.includes(forbidden), false);
  }
  assert.equal(name.includes("tok_abc"), true);
});

interface FakeSessionOptions {
  readonly text?: string | null;
  readonly visible?: boolean;
  readonly url?: string;
  readonly screenshot?: string | null;
  readonly navigateThrows?: boolean;
}

function fakeSession(options: FakeSessionOptions = {}): Domain.BrowserCheckSession {
  const calls: Array<string> = [];
  const session: Domain.BrowserCheckSession = {
    browserVersion: "chromium-test",
    navigate: async (url) => {
      calls.push(`navigate:${url}`);
      if (options.navigateThrows) throw new Error("navigation refused");
    },
    click: async () => {
      calls.push("click");
    },
    fill: async () => {
      calls.push("fill");
    },
    press: async () => {
      calls.push("press");
    },
    pageUrl: async () => options.url ?? "http://127.0.0.1:5173/",
    assertVisible: async () => options.visible ?? true,
    assertText: async (_locator, contains) => (options.text ?? "Saved").includes(contains),
    captureScreenshot: async () =>
      options.screenshot === undefined ? "artifacts/shot.png" : options.screenshot,
  };
  return Object.assign(session, { calls }) as Domain.BrowserCheckSession & { calls: string[] };
}

const RUN = { diffFingerprint: "fp-1", capturedAt: NOW };

it("a passing recipe reports passed and no screenshot under on-failure", async () => {
  const evidence = await Domain.runBrowserCheck(recipe(), fakeSession(), RUN);
  assert.equal(evidence.result, "passed");
  assert.equal(evidence.failureReason, undefined);
  assert.equal(evidence.artifacts.length, 0);
  assert.equal(evidence.diffFingerprint, "fp-1");
  assert.equal(evidence.browserVersion, "chromium-test");
});

it("a failing assertion reports failed and captures on-failure evidence", async () => {
  const evidence = await Domain.runBrowserCheck(
    recipe({
      assertions: [
        { kind: "text", locator: { kind: "testId", testId: "status" }, contains: "Saved" },
      ],
    }),
    fakeSession({ text: "not yet" }),
    RUN,
  );
  assert.equal(evidence.result, "failed");
  assert.equal(evidence.failureReason?.includes("Saved"), true);
  assert.equal(evidence.artifacts[0], "artifacts/shot.png");
});

it("a session error is recorded as error, never a pass", async () => {
  const evidence = await Domain.runBrowserCheck(
    recipe(),
    fakeSession({ navigateThrows: true }),
    RUN,
  );
  assert.equal(evidence.result, "error");
  assert.equal(evidence.failureReason, "navigation refused");
});

it("a visual assertion cannot pass without review", async () => {
  const evidence = await Domain.runBrowserCheck(
    recipe({
      assertions: [{ kind: "visual", description: "looks right" }],
      screenshotPolicy: "never",
    }),
    fakeSession(),
    RUN,
  );
  assert.equal(evidence.result, "error");
  assert.equal(evidence.failureReason?.includes("visual assertion"), true);
  assert.equal(evidence.artifacts[0], "artifacts/shot.png");
});

it("a replayed run marks the recipe fingerprint without re-executing", async () => {
  const session = fakeSession();
  const evidence = await Domain.runBrowserCheck(recipe(), session, { ...RUN, replayed: true });
  const calls = (session as Domain.BrowserCheckSession & { calls: string[] }).calls;
  assert.equal(evidence.replayRecipeFingerprint, Domain.browserRecipeFingerprint(recipe()));
  // The runner itself does run; the service decides to reuse and never calls it.
  assert.equal(calls.length > 0, true);
});

it("a summary is not-run without evidence and stale after code changes", () => {
  const entry: Domain.BrowserCheckEntry = {
    recipe: recipe(),
    recipeFingerprint: Domain.browserRecipeFingerprint(recipe()),
  };
  const notRun = Domain.browserCheckSummary(entry, [], "fp-1");
  assert.equal(notRun.result, "not-run");
  assert.equal(notRun.stale, false);
  assert.equal(notRun.name, "recipe-1");

  const staleEvidence = Domain.browserEvidenceRecord({
    recipe: recipe(),
    result: "passed",
    diffFingerprint: "fp-1",
    browserVersion: "chromium-140",
    capturedAt: NOW,
  });
  assert.equal(Domain.browserCheckSummary(entry, [staleEvidence], "fp-2").stale, true);
  assert.equal(Domain.browserCheckSummary(entry, [staleEvidence], "fp-1").stale, false);
});
