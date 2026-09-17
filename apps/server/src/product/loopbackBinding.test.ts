/**
 * Loopback-only binding policy.
 *
 * The product surface must refuse any host that is reachable from outside this
 * machine. A wildcard bind is the dangerous case: it looks unconfigured but
 * reaches every interface, so it is tested explicitly alongside real LAN
 * addresses.
 */

import { describe, expect, it } from "vite-plus/test";

import { isLoopbackHost, refuseNonLoopbackBinding } from "./loopbackBinding.ts";

describe("isLoopbackHost", () => {
  it("accepts the loopback addresses the server can default to", () => {
    for (const host of [
      undefined,
      "",
      "   ",
      "localhost",
      "LOCALHOST",
      "127.0.0.1",
      "127.0.0.2",
      "127.255.255.254",
      "::1",
      "[::1]",
    ]) {
      expect(isLoopbackHost(host), `${String(host)} should be loopback`).toBe(true);
    }
  });

  it("rejects wildcard binds and real network addresses", () => {
    for (const host of [
      "0.0.0.0",
      "::",
      "192.168.1.10",
      "10.0.0.4",
      "172.16.3.9",
      "100.64.0.1",
      "example.com",
      "my-machine.local",
      "128.0.0.1",
      "27.0.0.1",
    ]) {
      expect(isLoopbackHost(host), `${host} should not be loopback`).toBe(false);
    }
  });

  it("does not mistake a malformed address for loopback", () => {
    for (const host of ["127.0.0", "127.0.0.1.1", "127.0.0.999", "127x0x0x1"]) {
      expect(isLoopbackHost(host), `${host} should not be loopback`).toBe(false);
    }
  });
});

describe("refuseNonLoopbackBinding", () => {
  it("allows a loopback bind", () => {
    expect(refuseNonLoopbackBinding("127.0.0.1")).toBe(null);
    expect(refuseNonLoopbackBinding(undefined)).toBe(null);
  });

  it("names the configured host and what to do instead", () => {
    const refusal = refuseNonLoopbackBinding("0.0.0.0");
    expect(refusal).not.toBe(null);
    expect(refusal?.host).toBe("0.0.0.0");
    expect(refusal?.reason).toContain("0.0.0.0");
    expect(refusal?.reason).toContain("loopback-only");
    expect(refusal?.reason).toContain("127.0.0.1");
  });
});
