/**
 * Product HTTP authentication gate.
 *
 * Every product endpoint is operator-only. This walks the declared API rather
 * than a sample of routes, so an endpoint added later without the authenticated
 * middleware fails here instead of shipping open. State-changing endpoints are
 * checked separately, because those are the ones an unauthenticated caller
 * could use to approve a plan, dispatch work, or record an acceptance.
 */

import { describe, expect, it } from "vite-plus/test";

import { ProductHttpApi } from "./http.ts";

interface DeclaredEndpoint {
  readonly identifier: string;
  readonly path: string;
  readonly method: string;
  readonly middlewares: ReadonlySet<{ readonly key: string }>;
}

const endpoints: ReadonlyArray<DeclaredEndpoint> = Object.values(
  (ProductHttpApi as unknown as { readonly groups: Record<string, { endpoints: unknown }> }).groups,
).flatMap((group) => {
  const declared = group.endpoints;
  return (
    Array.isArray(declared) ? declared : Object.values(declared as Record<string, unknown>)
  ) as ReadonlyArray<DeclaredEndpoint>;
});

const authKeys = (endpoint: DeclaredEndpoint): ReadonlyArray<string> =>
  [...endpoint.middlewares].map((middleware) => middleware.key);

describe("product HTTP surface", () => {
  it("declares endpoints at all", () => {
    // Guards against the walk silently finding nothing and passing vacuously.
    expect(endpoints.length).toBeGreaterThan(20);
  });

  it("requires an authenticated environment principal on every endpoint", () => {
    const open = endpoints
      .filter((endpoint) => !authKeys(endpoint).includes("EnvironmentAuthenticatedAuth"))
      .map((endpoint) => `${endpoint.method} ${endpoint.path}`);

    expect(open).toEqual([]);
  });

  it("requires it on every state-changing endpoint", () => {
    const mutating = endpoints.filter((endpoint) => endpoint.method !== "GET");
    expect(mutating.length).toBeGreaterThan(0);

    const open = mutating
      .filter((endpoint) => !authKeys(endpoint).includes("EnvironmentAuthenticatedAuth"))
      .map((endpoint) => `${endpoint.method} ${endpoint.path}`);

    expect(open).toEqual([]);
  });

  it("serves the whole product surface under /api/product", () => {
    const stray = endpoints
      .filter((endpoint) => !endpoint.path.startsWith("/api/product/"))
      .map((endpoint) => endpoint.path);

    expect(stray).toEqual([]);
  });
});
