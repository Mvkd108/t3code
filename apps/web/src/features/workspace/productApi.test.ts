/**
 * Product API client transport behaviour.
 *
 * The safety-critical actions — approval, acceptance, cancellation, recovery
 * decisions, reviewed markers — all return an empty body on success. Treating
 * an empty body as a failure made every one of them throw after the work had
 * already landed, so the follow-up refresh never ran and the operator was shown
 * an error for a request that succeeded.
 */

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { productApi, type ProductApiFailure } from "./productApi";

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
});

describe("product API transport", () => {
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
