/**
 * Browser-check recipes and their evidence.
 *
 * A recipe is a host-owned, replayable UI check tied to a run, worktree, and Git
 * diff fingerprint. It prefers deterministic locators and structured
 * assertions; a screenshot is captured only when the policy or a visual
 * assertion requires it, so replaying an unchanged page costs no model call.
 * Assertion outcomes become evidence only when they are bound to the current
 * diff fingerprint; a changed code revision makes the evidence stale.
 *
 * The recipe never carries secrets: URLs are sanitized before they enter a
 * fingerprint or an evidence record, and raw page state is never stored here.
 */

import * as NodeCrypto from "node:crypto";

export type BrowserLocator =
  | { readonly kind: "role"; readonly role: string; readonly name?: string | undefined }
  | { readonly kind: "text"; readonly text: string; readonly exact?: boolean | undefined }
  | { readonly kind: "testId"; readonly testId: string }
  | { readonly kind: "css"; readonly selector: string };

export interface BrowserViewport {
  readonly width: number;
  readonly height: number;
}

export type BrowserAction =
  | { readonly kind: "goto"; readonly url: string }
  | { readonly kind: "click"; readonly locator: BrowserLocator }
  | { readonly kind: "fill"; readonly locator: BrowserLocator; readonly value: string }
  | { readonly kind: "press"; readonly key: string };

export type BrowserAssertion =
  | { readonly kind: "visible"; readonly locator: BrowserLocator }
  | { readonly kind: "text"; readonly locator: BrowserLocator; readonly contains: string }
  | { readonly kind: "url"; readonly contains: string }
  /** Visual assertions are the only ones that may require a screenshot. */
  | { readonly kind: "visual"; readonly description: string };

export type ScreenshotPolicy = "never" | "on-failure" | "always";

export interface BrowserCheckRecipe {
  readonly recipeId: string;
  readonly runId: string;
  readonly stepId: string;
  /** Operator-facing label; falls back to the recipe id when absent. */
  readonly name?: string | undefined;
  readonly worktreePath: string;
  readonly start:
    | { readonly kind: "environment-port"; readonly port: number }
    | { readonly kind: "url"; readonly url: string };
  readonly viewport: BrowserViewport;
  readonly actions: ReadonlyArray<BrowserAction>;
  readonly assertions: ReadonlyArray<BrowserAssertion>;
  readonly screenshotPolicy: ScreenshotPolicy;
}

export type BrowserCheckResult = "passed" | "failed" | "error";

export interface BrowserCheckEvidence {
  readonly recipeId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly result: BrowserCheckResult;
  /** The diff fingerprint the check ran against; a mismatch is stale. */
  readonly diffFingerprint: string;
  readonly browserVersion: string;
  readonly capturedAt: string;
  readonly failureReason?: string | undefined;
  readonly artifacts: ReadonlyArray<string>;
  /** Set when the recipe replayed without a model call. */
  readonly replayRecipeFingerprint?: string | undefined;
}

const SECRET_QUERY_KEYS = new Set(["token", "key", "apikey", "secret", "password", "access_token"]);

/** Strip credentials and secret query values before a URL is fingerprinted or stored. */
export function sanitizeBrowserUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return raw;
  }
  parsed.username = "";
  parsed.password = "";
  for (const name of [...parsed.searchParams.keys()]) {
    if (SECRET_QUERY_KEYS.has(name.toLowerCase())) {
      parsed.searchParams.set(name, "REDACTED");
    }
  }
  return parsed.toString();
}

function startUrl(recipe: BrowserCheckRecipe): string {
  return recipe.start.kind === "url"
    ? sanitizeBrowserUrl(recipe.start.url)
    : `http://127.0.0.1:${recipe.start.port}`;
}

/** Deterministic locators resolve to one element without a model's guess. */
export function locatorIsDeterministic(locator: BrowserLocator): boolean {
  return locator.kind !== "css";
}

/** Stable canonical fingerprint of a recipe's behavior (URLs sanitized). */
export function browserRecipeFingerprint(recipe: BrowserCheckRecipe): string {
  const canonical = {
    start: recipe.start.kind === "url" ? { kind: "url", url: startUrl(recipe) } : recipe.start,
    viewport: recipe.viewport,
    actions: recipe.actions.map((action) =>
      action.kind === "goto" ? { ...action, url: sanitizeBrowserUrl(action.url) } : action,
    ),
    assertions: recipe.assertions,
  };
  return NodeCrypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** A screenshot is taken only when the policy or a visual assertion requires it. */
export function shouldCaptureScreenshot(
  recipe: BrowserCheckRecipe,
  result: BrowserCheckResult,
): boolean {
  if (recipe.screenshotPolicy === "always") return true;
  if (recipe.screenshotPolicy === "never") {
    // A visual assertion cannot be evaluated without one, so the recipe is
    // invalid; surfacing the capture is the honest fallback rather than a pass.
    return recipe.assertions.some((assertion) => assertion.kind === "visual");
  }
  return result !== "passed";
}

/**
 * Host-owned validation. Returns human-readable issues; an empty array means the
 * recipe may run as a trusted check. The check is never allowed to override Git
 * or trusted checks — this only decides whether it can run at all.
 */
export function browserRecipeIssues(recipe: BrowserCheckRecipe): ReadonlyArray<string> {
  const issues: string[] = [];
  if (recipe.assertions.length === 0) issues.push("the recipe has no assertions");
  const allLocators: Array<[string, BrowserLocator]> = [];
  for (const action of recipe.actions) {
    if (action.kind === "click" || action.kind === "fill")
      allLocators.push([action.kind, action.locator]);
  }
  for (const assertion of recipe.assertions) {
    if (assertion.kind === "visible" || assertion.kind === "text") {
      allLocators.push([assertion.kind, assertion.locator]);
    }
  }
  for (const [where, locator] of allLocators) {
    if (!locatorIsDeterministic(locator)) {
      issues.push(`${where} uses a CSS selector; prefer a role, text, or testId locator`);
    }
  }
  const hasVisual = recipe.assertions.some((assertion) => assertion.kind === "visual");
  if (hasVisual && recipe.screenshotPolicy === "never") {
    issues.push("a visual assertion requires a screenshot policy other than never");
  }
  return issues;
}

/** Evidence is valid only against the diff fingerprint it captured. */
export function browserEvidenceIsStale(
  evidence: BrowserCheckEvidence,
  currentDiffFingerprint: string,
): boolean {
  return evidence.diffFingerprint !== currentDiffFingerprint;
}

export interface BrowserEvidenceInput {
  readonly recipe: BrowserCheckRecipe;
  readonly result: BrowserCheckResult;
  readonly diffFingerprint: string;
  readonly browserVersion: string;
  readonly capturedAt: string;
  readonly failureReason?: string | undefined;
  readonly artifacts?: ReadonlyArray<string> | undefined;
  /** True when the recipe replayed on unchanged code with no model call. */
  readonly replayed?: boolean | undefined;
}

/** Build a bounded evidence record; artifact paths are the only page-derived data kept. */
export function browserEvidenceRecord(input: BrowserEvidenceInput): BrowserCheckEvidence {
  const { recipe } = input;
  const artifacts = (input.artifacts ?? []).map((path) => sanitizeBrowserUrl(path));
  return {
    recipeId: recipe.recipeId,
    runId: recipe.runId,
    stepId: recipe.stepId,
    result: input.result,
    diffFingerprint: input.diffFingerprint,
    browserVersion: input.browserVersion,
    capturedAt: input.capturedAt,
    ...(input.failureReason !== undefined ? { failureReason: input.failureReason } : {}),
    artifacts,
    ...(input.replayed === true
      ? { replayRecipeFingerprint: browserRecipeFingerprint(recipe) }
      : {}),
  };
}

/**
 * The host-owned browser surface a recipe runs against. It is a port: the
 * server implements it over the existing Playwright preview broker; tests use a
 * deterministic fake. Nothing here calls a model.
 */
export interface BrowserCheckSession {
  readonly browserVersion: string;
  readonly navigate: (url: string) => Promise<void>;
  readonly click: (locator: BrowserLocator) => Promise<void>;
  readonly fill: (locator: BrowserLocator, value: string) => Promise<void>;
  readonly press: (key: string) => Promise<void>;
  readonly pageUrl: () => Promise<string>;
  /** True when the locator resolves to a visible element. */
  readonly assertVisible: (locator: BrowserLocator) => Promise<boolean>;
  /** True when the locator resolves and its text contains the substring. */
  readonly assertText: (locator: BrowserLocator, contains: string) => Promise<boolean>;
  /** Capture a screenshot artifact path, or null when capture is unavailable. */
  readonly captureScreenshot: () => Promise<string | null>;
}

export interface BrowserCheckRunContext {
  /** The Git diff fingerprint the check runs against. */
  readonly diffFingerprint: string;
  readonly capturedAt: string;
  /** True when a prior evidence record on unchanged code was reused. */
  readonly replayed?: boolean | undefined;
}

export function describeBrowserLocator(locator: BrowserLocator): string {
  switch (locator.kind) {
    case "role":
      return locator.name === undefined
        ? `role=${locator.role}`
        : `role=${locator.role} name="${locator.name}"`;
    case "text":
      return `text "${locator.text}"`;
    case "testId":
      return `testId=${locator.testId}`;
    case "css":
      return `css "${locator.selector}"`;
  }
}

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

/**
 * Execute a recipe against a browser session and produce bounded evidence.
 *
 * Actions run in order, then every non-visual assertion is evaluated — the
 * first failure stops the check. A `visual` assertion cannot be decided without
 * a model or a human, so a recipe that contains one always ends `error` with a
 * reason, and the screenshot is captured for review. A thrown session error is
 * recorded as `error`, never a pass.
 */
export async function runBrowserCheck(
  recipe: BrowserCheckRecipe,
  session: BrowserCheckSession,
  context: BrowserCheckRunContext,
): Promise<BrowserCheckEvidence> {
  const artifacts: Array<string> = [];
  let result: BrowserCheckResult = "passed";
  let failureReason: string | undefined;

  try {
    await session.navigate(startUrl(recipe));
    for (const action of recipe.actions) {
      switch (action.kind) {
        case "goto":
          await session.navigate(sanitizeBrowserUrl(action.url));
          break;
        case "click":
          await session.click(action.locator);
          break;
        case "fill":
          await session.fill(action.locator, action.value);
          break;
        case "press":
          await session.press(action.key);
          break;
      }
    }

    let hasVisual = false;
    for (const assertion of recipe.assertions) {
      if (assertion.kind === "visual") {
        hasVisual = true;
        continue;
      }
      if (assertion.kind === "visible") {
        if (!(await session.assertVisible(assertion.locator))) {
          result = "failed";
          failureReason = `expected ${describeBrowserLocator(assertion.locator)} to be visible`;
          break;
        }
      } else if (assertion.kind === "text") {
        if (!(await session.assertText(assertion.locator, assertion.contains))) {
          result = "failed";
          failureReason = `expected ${describeBrowserLocator(assertion.locator)} to contain "${assertion.contains}"`;
          break;
        }
      } else {
        const url = await session.pageUrl();
        if (!url.includes(assertion.contains)) {
          result = "failed";
          failureReason = `expected the URL to contain "${assertion.contains}"`;
          break;
        }
      }
    }
    if (result === "passed" && hasVisual) {
      result = "error";
      failureReason = "a visual assertion requires a screenshot review";
    }
  } catch (cause) {
    result = "error";
    failureReason = errorMessage(cause);
  }

  if (shouldCaptureScreenshot(recipe, result)) {
    try {
      const shot = await session.captureScreenshot();
      if (shot !== null) artifacts.push(shot);
    } catch (cause) {
      if (result === "passed") {
        result = "error";
        failureReason = `screenshot capture failed: ${errorMessage(cause)}`;
      }
    }
  }

  return browserEvidenceRecord({
    recipe,
    result,
    diffFingerprint: context.diffFingerprint,
    browserVersion: session.browserVersion,
    capturedAt: context.capturedAt,
    ...(failureReason !== undefined ? { failureReason } : {}),
    artifacts,
    ...(context.replayed === true ? { replayed: true } : {}),
  });
}

/** Hard bound on a persisted screenshot artifact, independent of the provider. */
export const BROWSER_SCREENSHOT_MAX_BYTES = 2_000_000;

/** Decoded byte length of base64 data, without allocating the bytes. */
export function base64DecodedByteLength(data: string): number {
  const trimmed = data.replace(/\s+/g, "");
  if (trimmed.length === 0) return 0;
  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0;
  return Math.floor((trimmed.length * 3) / 4) - padding;
}

/** A screenshot is persisted only when it fits the bounded budget. */
export function screenshotWithinLimit(
  base64: string,
  maxBytes: number = BROWSER_SCREENSHOT_MAX_BYTES,
): boolean {
  return base64DecodedByteLength(base64) <= maxBytes;
}

/** A secret-free, filesystem-safe artifact filename for a captured screenshot. */
export function screenshotArtifactFileName(recipeId: string, unique: string): string {
  const safe = (value: string) =>
    value
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .replace(/\.{2,}/g, "_")
      .replace(/^_+/, "")
      .slice(0, 80);
  return `browser-check-${safe(recipeId) || "recipe"}-${safe(unique) || "shot"}.png`;
}

/** A recipe paired with the stable fingerprint of its behavior. */
export interface BrowserCheckEntry {
  readonly recipe: BrowserCheckRecipe;
  readonly recipeFingerprint: string;
}

/**
 * What Verify shows for one recipe: its latest result (or `not-run`), and
 * whether that result is stale against the current diff fingerprint. A recipe
 * with no evidence is never stale; it has simply not run.
 */
export interface BrowserCheckSummary {
  readonly recipeId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly name: string;
  readonly recipeFingerprint: string;
  readonly result: BrowserCheckResult | "not-run";
  readonly stale: boolean;
  readonly browserVersion?: string | undefined;
  readonly capturedAt?: string | undefined;
  readonly diffFingerprint?: string | undefined;
  readonly failureReason?: string | undefined;
  readonly artifacts?: ReadonlyArray<string> | undefined;
  readonly replayRecipeFingerprint?: string | undefined;
}

export function browserCheckSummary(
  entry: BrowserCheckEntry,
  evidence: ReadonlyArray<BrowserCheckEvidence>,
  currentDiffFingerprint: string,
): BrowserCheckSummary {
  const latest = [...evidence]
    .filter((candidate) => candidate.recipeId === entry.recipe.recipeId)
    .at(-1);
  if (latest === undefined) {
    return {
      recipeId: entry.recipe.recipeId,
      runId: entry.recipe.runId,
      stepId: entry.recipe.stepId,
      name: entry.recipe.name ?? entry.recipe.recipeId,
      recipeFingerprint: entry.recipeFingerprint,
      result: "not-run",
      stale: false,
    };
  }
  return {
    recipeId: latest.recipeId,
    runId: latest.runId,
    stepId: latest.stepId,
    name: entry.recipe.name ?? entry.recipe.recipeId,
    recipeFingerprint: entry.recipeFingerprint,
    result: latest.result,
    stale: browserEvidenceIsStale(latest, currentDiffFingerprint),
    browserVersion: latest.browserVersion,
    capturedAt: latest.capturedAt,
    diffFingerprint: latest.diffFingerprint,
    ...(latest.failureReason !== undefined ? { failureReason: latest.failureReason } : {}),
    artifacts: latest.artifacts,
    ...(latest.replayRecipeFingerprint !== undefined
      ? { replayRecipeFingerprint: latest.replayRecipeFingerprint }
      : {}),
  };
}

export function browserCheckSummaries(
  entries: ReadonlyArray<BrowserCheckEntry>,
  evidence: ReadonlyArray<BrowserCheckEvidence>,
  currentDiffFingerprint: string,
): ReadonlyArray<BrowserCheckSummary> {
  return entries.map((entry) => browserCheckSummary(entry, evidence, currentDiffFingerprint));
}
