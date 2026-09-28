/**
 * A real browser-check run against a real local preview.
 *
 * This is the dogfood proof that the browser-check core runs a live page (not a
 * jsdom stub): a local HTTP server serves a page, a real Chromium/Edge browser
 * drives it through the provider-neutral `BrowserCheckSession` port, and the
 * result becomes a bounded screenshot artifact bound to a diff fingerprint. It
 * is deliberately advisory evidence, never merge authority.
 *
 * It skips when no Chromium-based browser is installed (e.g. headless CI); the
 * behavior it covers is also unit-tested with a fake session.
 */

// @effect-diagnostics nodeBuiltinImport:off globalDateInEffect:off preferSchemaOverJson:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { chromium, type Browser, type Page } from "playwright-core";

import {
  runBrowserCheck,
  screenshotArtifactFileName,
  screenshotWithinLimit,
  type BrowserCheckRecipe,
  type BrowserCheckSession,
  type BrowserLocator,
} from "@review-workspace-next/product-domain";

import { locatorToSelector } from "./previewBrowserCheckExecutor.ts";

const CHROMIUM_PATHS = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];
const executablePath = CHROMIUM_PATHS.find((candidate) => NodeFS.existsSync(candidate));

const PAGE = `<!doctype html>
<html><head><title>Preview</title></head>
<body>
  <h1 data-testid="title">Preview</h1>
  <input data-testid="name" />
  <button data-testid="save">Save</button>
  <p data-testid="status">Saved</p>
</body></html>`;

function sessionFor(page: Page, browser: Browser, artifactDir: string): BrowserCheckSession {
  const selector = (locator: BrowserLocator) => locatorToSelector(locator);
  return {
    browserVersion: browser.version(),
    navigate: (url) => page.goto(url, { waitUntil: "domcontentloaded" }).then(() => undefined),
    click: (locator) => page.locator(selector(locator)).click(),
    fill: (locator, value) => page.locator(selector(locator)).fill(value),
    press: (key) => page.keyboard.press(key),
    pageUrl: () => Promise.resolve(page.url()),
    assertVisible: (locator) => page.locator(selector(locator)).isVisible(),
    assertText: (locator, contains) =>
      page
        .locator(selector(locator))
        .innerText()
        .then((text) => text.includes(contains)),
    captureScreenshot: async () => {
      const buffer = await page.screenshot({ type: "png" });
      const base64 = buffer.toString("base64");
      if (!screenshotWithinLimit(base64)) return null;
      await NodeFS.promises.mkdir(artifactDir, { recursive: true });
      const file = NodePath.join(
        artifactDir,
        screenshotArtifactFileName("real-preview", NodeCrypto.randomUUID()),
      );
      await NodeFS.promises.writeFile(file, buffer);
      return file;
    },
  };
}

const REAL_TEST_NAME =
  "runs a real recipe against a real local preview and records bounded evidence";

const runRealTest = () =>
  Effect.promise(async () => {
    if (executablePath === undefined) throw new Error("no Chromium browser available");
    const server = NodeHttp.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no server port");
    const url = `http://127.0.0.1:${address.port}/`;

    const artifactDir = await NodeFS.promises.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "t3-browser-check-real-"),
    );
    const browser = await chromium.launch({ executablePath, headless: true });
    try {
      const page = await browser.newPage();
      const recipe: BrowserCheckRecipe = {
        recipeId: "real-preview",
        runId: "plan-real",
        stepId: "impl-0",
        name: "Real preview loads",
        worktreePath: artifactDir,
        start: { kind: "url", url },
        viewport: { width: 1024, height: 768 },
        actions: [{ kind: "fill", locator: { kind: "testId", testId: "name" }, value: "Ada" }],
        assertions: [
          { kind: "visible", locator: { kind: "testId", testId: "status" } },
          {
            kind: "text",
            locator: { kind: "testId", testId: "status" },
            contains: "Saved",
          },
        ],
        screenshotPolicy: "always",
      };

      const evidence = await runBrowserCheck(recipe, sessionFor(page, browser, artifactDir), {
        diffFingerprint: "real-fp-1",
        capturedAt: new Date().toISOString(),
      });

      assert.equal(evidence.result, "passed");
      assert.equal(evidence.artifacts.length, 1);
      const artifact = evidence.artifacts[0] as string;
      const stat = await NodeFS.promises.stat(artifact);
      assert.equal(stat.size > 0, true);
      assert.equal(stat.size <= 2_000_000, true);
      assert.equal(evidence.browserVersion.length > 0, true);

      // The evidence record is the deliverable; print it for the handoff.
      process.stdout.write(`REAL_BROWSER_EVIDENCE ${JSON.stringify(evidence)}\n`);
    } finally {
      await browser.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFS.promises.rm(artifactDir, { recursive: true, force: true });
    }
  });

if (executablePath === undefined) {
  it.skip(REAL_TEST_NAME, () => {});
} else {
  it.live(REAL_TEST_NAME, runRealTest);
}
