import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { productApi, runUsageFromEvents, type ProductApiFailure } from "./productApi";

vi.mock("~/environments/primary/desktopAuth", () => ({
  readDesktopPrimaryBearerToken: async () => "test-desktop-token",
}));
vi.mock("~/environments/primary/target", () => ({
  resolvePrimaryEnvironmentHttpUrl: () => "http://127.0.0.1:3775/",
}));

const originalFetch = globalThis.fetch;

function stubFetch(status: number, body: string, contentType = "application/json") {
  globalThis.fetch = vi.fn(async () =>
    body.length > 0
      ? new Response(body, { status, headers: { "content-type": contentType } })
      : new Response(null, { status }),
  ) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("product API transport", () => {
  it("rejects missing GET data rather than publishing undefined catalogs", async () => {
    stubFetch(200, "");
    await expect(productApi.providers()).rejects.toMatchObject({
      kind: "product_invalid_response",
    });
    stubFetch(200, "<!doctype html><html>app fallback</html>", "text/html");
    await expect(productApi.projects()).rejects.toMatchObject({ kind: "product_invalid_response" });
  });

  it("does not treat an HTML fallback as a successful approval", async () => {
    stubFetch(200, "<!doctype html><html>app fallback</html>", "text/html");
    await expect(productApi.saveApproval("plan-1", {})).rejects.toMatchObject({
      kind: "product_invalid_response",
    });
  });

  it("uses the managed desktop origin and bearer token, preserving queries", async () => {
    vi.stubGlobal("window", { desktopBridge: {} });
    stubFetch(200, "[]");
    await productApi.affordabilityReport("task / one&two");
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "http://127.0.0.1:3775/api/product/affordability/report?comparisonId=task%20%2F%20one%26two",
      expect.objectContaining({
        credentials: "omit",
        headers: { Authorization: "Bearer test-desktop-token" },
      }),
    );
  });

  it("resolves a successful request that returns no body", async () => {
    stubFetch(200, "");
    await expect(
      productApi.setFileReviewed("plan-1", "impl-0", "calc.py", true),
    ).resolves.toBeUndefined();
  });

  it("resolves a 204 with no body", async () => {
    stubFetch(204, "");
    await expect(productApi.saveApproval("plan-1", { state: "approved" })).resolves.toBeUndefined();
  });

  it("returns the parsed body when there is one", async () => {
    stubFetch(200, JSON.stringify({ path: "calc.py", diff: "@@ -1 +1 @@" }));
    await expect(productApi.perFileDiff("plan-1", "impl-0", "calc.py")).resolves.toEqual({
      path: "calc.py",
      diff: "@@ -1 +1 @@",
    });
  });

  it("surfaces the server's message and code on a refused request", async () => {
    stubFetch(
      400,
      JSON.stringify({
        code: "product_invalid_request",
        message: "path is not part of the verified change set: ../etc/passwd",
      }),
    );

    const failure = await productApi
      .perFileDiff("plan-1", "impl-0", "../etc/passwd")
      .then(() => null)
      .catch((cause: ProductApiFailure) => cause);

    expect(failure?.status).toBe(400);
    expect(failure?.kind).toBe("product_invalid_request");
    expect(failure?.message).toContain("not part of the verified change set");
  });

  it("sends a force-terminate decision to its own endpoint", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      productApi.forceTerminateRun("plan-1", "impl-0", {
        decision: "cancelled",
        reason: "provider silent",
        acknowledgeProviderMayBeLive: true,
      }),
    ).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/api/product/runs/plan-1/impl-0/force-terminate");
    expect(init?.method).toBe("POST");
  });

  it("rechecks provider stop through the dedicated endpoint", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response("false", { status: 200 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await expect(productApi.confirmProviderStop("plan-1", "impl-0")).resolves.toBe(false);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/api/product/runs/plan-1/impl-0/provider-stop",
    );
  });

  it("posts a framework preset request to the presets endpoint", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ presetId: "manual-parity", expectedModelCalls: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      productApi.instantiateFrameworkPreset({ presetId: "manual-parity" }),
    ).resolves.toEqual({ presetId: "manual-parity", expectedModelCalls: 1 });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/api/product/frameworks/presets");
    expect(init?.method).toBe("POST");
  });

  it("posts a route suggestion to the routing endpoint", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ kind: "no-route", reason: "none" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(productApi.suggestRoute({ taskType: "quick-edit" })).resolves.toEqual({
      kind: "no-route",
      reason: "none",
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/api/product/routing/suggest");
    expect(init?.method).toBe("POST");
  });

  it("fetches the route ledger from the records endpoint", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify([{ recordId: "route-1", decisionKind: "routed" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(productApi.listRouteRecords()).resolves.toEqual([
      { recordId: "route-1", decisionKind: "routed" },
    ]);
    const [url] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/api/product/routing/records");
  });

  it("loads affordability evidence and encodes comparison identifiers", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ comparisons: [] }), { status: 200 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await productApi.affordabilityReport("task / one&two");
    await productApi.listAffordabilityMeasurements();
    expect(fetchMock.mock.calls).toHaveLength(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "/api/product/affordability/report?comparisonId=task%20%2F%20one%26two",
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("/api/product/affordability/measurements");
  });

  it("runs a browser check by recipe id and returns its summary", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ recipeId: "recipe-1", result: "passed", stale: false }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(productApi.runBrowserCheck("plan-1", "impl-0", "recipe-1")).resolves.toEqual({
      recipeId: "recipe-1",
      result: "passed",
      stale: false,
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/api/product/runs/plan-1/impl-0/browser-checks/recipe-1/run");
    expect(init?.method).toBe("POST");
  });

  it("sums provider usage across terminal events and flags partial data", () => {
    const events = [
      {
        kind: "completed",
        id: "e1",
        at: "2026-09-27T00:00:00.000Z",
        sessionId: "s",
        usage: {
          status: "complete",
          inputTokens: 10,
          outputTokens: 2,
          cachedInputTokens: 4,
          totalCostUsd: 0.01,
        },
      },
      {
        kind: "cancelled",
        id: "e2",
        at: "2026-09-27T00:00:01.000Z",
        sessionId: "s",
        usage: { status: "partial", inputTokens: 5, outputTokens: 1 },
      },
    ] as unknown as Parameters<typeof runUsageFromEvents>[0];
    const totals = runUsageFromEvents(events);
    expect(totals?.inputTokens).toBe(15);
    expect(totals?.outputTokens).toBe(3);
    expect(totals?.cachedInputTokens).toBe(4);
    expect(totals?.totalCostUsd).toBe(0.01);
    expect(totals?.status).toBe("partial");
    expect(runUsageFromEvents([])).toBeUndefined();
  });

  it("still fails on an error status with an empty body", async () => {
    stubFetch(500, "");

    const failure = await productApi
      .reviewDetail("plan-1", "impl-0")
      .then(() => null)
      .catch((cause: ProductApiFailure) => cause);

    expect(failure?.status).toBe(500);
    expect(failure?.message).toContain("500");
  });
});

it("shows failed-turn spend and partial totals when another turn has no usage", () => {
  const totals = runUsageFromEvents([
    {
      kind: "failed",
      id: "spend",
      at: "now",
      sessionId: "a",
      error: "failed",
      usage: { status: "complete", inputTokens: 10, outputTokens: 2, totalCostUsd: 0.5 },
    },
    { kind: "completed", id: "unknown", at: "now", sessionId: "b" },
  ]);
  expect(totals?.inputTokens).toBe(10);
  expect(totals?.totalCostUsd).toBe(0.5);
  expect(totals?.status).toBe("partial");
});
