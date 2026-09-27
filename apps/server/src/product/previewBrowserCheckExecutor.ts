/**
 * The Playwright-backed implementation of `BrowserCheckExecutor`.
 *
 * It maps a recipe's deterministic locators and actions onto the host's existing
 * preview automation broker (`navigate` / `click` / `type` / `press` /
 * `waitFor` / `evaluate`). It is host-owned: the scope it uses is the server's
 * own environment with a synthetic provider-session id, so it targets the
 * desktop preview runtime connected for this environment.
 *
 * Known limit: a screenshot returns base64 page data, not a durable artifact
 * path, so `captureScreenshot` returns null until bounded artifact persistence
 * is added. The browser check is never merge authority; it only informs review.
 */

import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type {
  BrowserCheckRecipe,
  BrowserCheckSession,
  BrowserLocator,
} from "@review-workspace-next/product-domain";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import {
  BrowserCheckExecutor,
  type BrowserCheckExecutorError,
  type BrowserCheckExecutorShape,
} from "./browserChecks.ts";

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

  const open: BrowserCheckExecutorShape["open"] = (recipe: BrowserCheckRecipe) =>
    Effect.gen(function* () {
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
      void recipe;

      const session: BrowserCheckSession = {
        browserVersion,
        navigate: (url) => invoke("navigate", { url }),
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
        // See the file header: page data is not yet a durable artifact path.
        captureScreenshot: async () => null,
      };
      return session;
    });

  return { open };
});

export const PreviewBrowserCheckExecutorLive = Layer.effect(
  BrowserCheckExecutor,
  makePreviewBrowserCheckExecutor,
);
