/**
 * The Playwright-backed implementation of `BrowserCheckExecutor`.
 *
 * It maps a recipe's deterministic locators and actions onto the host's existing
 * preview automation broker (`navigate` / `click` / `type` / `press` /
 * `waitFor` / `evaluate`). It is host-owned: the scope it uses is the server's
 * own environment with a synthetic provider-session id, so it targets the
 * desktop preview runtime connected for this environment.
 *
 * A screenshot is persisted as a bounded PNG artifact under the server's state
 * directory; it is never merge authority and only informs review. Only the
 * artifact path leaves this module — raw page data is not stored in evidence.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  screenshotArtifactFileName,
  screenshotWithinLimit,
  type BrowserCheckSession,
  type BrowserLocator,
} from "@review-workspace-next/product-domain";

import { ServerConfig } from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import {
  BrowserCheckExecutor,
  type BrowserCheckExecutorError,
  type BrowserCheckExecutorShape,
} from "./browserChecks.ts";

/** Where bounded browser-check screenshots live, below the server state dir. */
export const BROWSER_CHECK_ARTIFACT_DIRNAME = "browser-artifacts";

/** A synthetic provider-session id so browser checks do not borrow an agent session. */
const BROWSER_CHECK_SESSION = "product-browser-check";

const quote = (value: string): string => JSON.stringify(value);

/** Translate a host-owned locator into the broker's Playwright selector string. */
export function locatorToSelector(locator: BrowserLocator): string {
  switch (locator.kind) {
    case "role":
      return locator.name === undefined
        ? `role=${locator.role}`
        : `role=${locator.role}[name=${quote(locator.name)}]`;
    case "text":
      return locator.exact === true ? `text=${quote(locator.text)}` : `text=${locator.text}`;
    case "testId":
      return `[data-testid=${quote(locator.testId)}]`;
    case "css":
      return locator.selector;
  }
}

const classify = (cause: unknown): BrowserCheckExecutorError => {
  const tag =
    typeof cause === "object" && cause !== null && "_tag" in cause
      ? String((cause as { _tag: unknown })._tag)
      : "";
  if (tag.includes("NoAvailableHost")) {
    return {
      kind: "no-host",
      detail: "no preview runtime is connected for this environment",
    };
  }
  return {
    kind: "execution-failed",
    detail: cause instanceof Error ? cause.message : String(cause),
  };
};

const makePreviewBrowserCheckExecutor = Effect.gen(function* () {
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const config = yield* ServerConfig;
  const artifactDir = NodePath.join(config.stateDir, BROWSER_CHECK_ARTIFACT_DIRNAME);

  /** Decode, bound, and durably persist a screenshot; null when unusable. */
  const persistScreenshot = async (recipeId: string, base64: string): Promise<string | null> => {
    if (!screenshotWithinLimit(base64)) return null;
    try {
      await NodeFS.promises.mkdir(artifactDir, { recursive: true });
      const fileName = screenshotArtifactFileName(
        recipeId,
        NodeCrypto.randomBytes(6).toString("hex"),
      );
      const filePath = NodePath.join(artifactDir, fileName);
      await NodeFS.promises.writeFile(filePath, Buffer.from(base64, "base64"));
      return filePath;
    } catch {
      return null;
    }
  };

  const open: BrowserCheckExecutorShape["open"] = (input) =>
    Effect.gen(function* () {
      const recipe = input;
      const environmentId = yield* environment.getEnvironmentId;
      const issuedAt = yield* Clock.currentTimeMillis;
      const scope: McpInvocationContext.McpInvocationScope = {
        environmentId,
        threadId: ThreadId.make(BROWSER_CHECK_SESSION),
        providerSessionId: BROWSER_CHECK_SESSION,
        providerInstanceId: ProviderInstanceId.make(BROWSER_CHECK_SESSION),
        capabilities: new Set(["preview"]),
        issuedAt,
      };

      const invoke = <A>(operation: string, input: unknown): Promise<A> =>
        Effect.runPromise(
          broker.invoke<A>({
            scope,
            operation: operation as Parameters<typeof broker.invoke>[0]["operation"],
            input,
          }),
        );

      const browserVersion = yield* Effect.tryPromise({
        try: () => invoke<string>("evaluate", { expression: "navigator.userAgent" }),
        catch: classify,
      }).pipe(Effect.catch(() => Effect.succeed("unknown")));

      // A recipe's `environment-port` start is meaningful to the host only as
      // its native target, not as a raw loopback URL (the desktop maps the port
      // to the preview it is serving). Translate the derived start URL back.
      const startPort = recipe.start.kind === "environment-port" ? recipe.start.port : undefined;
      const startUrl = startPort === undefined ? undefined : `http://127.0.0.1:${startPort}`;
      let viewportApplied = false;

      const session: BrowserCheckSession = {
        browserVersion,
        navigate: async (url) => {
          if (
            startPort !== undefined &&
            startUrl !== undefined &&
            url.replace(/\/+$/, "") === startUrl
          ) {
            await invoke("navigate", { target: { kind: "environment-port", port: startPort } });
          } else {
            await invoke("navigate", { url });
          }
          // Apply the recipe viewport once, best-effort: a host that cannot
          // resize still runs the checks rather than failing the run.
          if (!viewportApplied) {
            viewportApplied = true;
            try {
              await invoke("resize", {
                mode: "freeform",
                width: recipe.viewport.width,
                height: recipe.viewport.height,
              });
            } catch {
              // best-effort only
            }
          }
        },
        click: (locator) => invoke("click", { locator: locatorToSelector(locator) }),
        fill: (locator, value) =>
          invoke("type", { locator: locatorToSelector(locator), text: value, clear: true }),
        press: (key) => invoke("press", { key }),
        pageUrl: () => invoke<string>("evaluate", { expression: "location.href" }),
        assertVisible: async (locator) => {
          try {
            await invoke("waitFor", { locator: locatorToSelector(locator) });
            return true;
          } catch {
            return false;
          }
        },
        assertText: async (locator, contains) => {
          try {
            await invoke("waitFor", {
              locator: locatorToSelector(locator),
              text: contains,
            });
            return true;
          } catch {
            return false;
          }
        },
        // The snapshot's base64 PNG becomes a bounded artifact path, never raw
        // page data in evidence. A capture failure is a null artifact.
        captureScreenshot: async () => {
          try {
            const snapshot = await invoke<{ screenshot?: { data?: unknown } }>("snapshot", {});
            const data = snapshot?.screenshot?.data;
            if (typeof data !== "string" || data.length === 0) return null;
            return await persistScreenshot(recipe.recipeId, data);
          } catch {
            return null;
          }
        },
      };
      return session;
    });

  return { open };
});

export const PreviewBrowserCheckExecutorLive = Layer.effect(
  BrowserCheckExecutor,
  makePreviewBrowserCheckExecutor,
);
