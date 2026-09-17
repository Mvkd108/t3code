/**
 * Loopback-only binding policy for the product surface.
 *
 * Review Workspace is a single-operator, single-machine product: the review
 * surface controls plan approvals, dispatch to coding agents, worktree writes,
 * and final human acceptance. None of that is safe to expose beyond the
 * machine, so LAN and hosted control are out of scope and the product surface
 * refuses to serve when the host is not a loopback address.
 *
 * The refusal is deliberately scoped to the product API. The T3 foundation this
 * is built on serves other surfaces and keeps its own remote capabilities; this
 * policy only stops the review surface from being one of them.
 */

/** Addresses that only ever reach the local machine. */
const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0:0:0:0:0:0:0:1"]);

/**
 * A host is loopback when it is unset (the server's own loopback default), a
 * known loopback name, or anywhere in `127.0.0.0/8`. Wildcard binds such as
 * `0.0.0.0` and `::` are not loopback: they reach every interface.
 */
export function isLoopbackHost(host: string | undefined): boolean {
  if (host === undefined) return true;

  const normalized = host.trim().toLowerCase();
  if (normalized.length === 0) return true;
  if (LOOPBACK_NAMES.has(normalized)) return true;

  const octets = normalized.split(".");
  if (octets.length !== 4) return false;
  if (!octets.every((octet) => /^\d{1,3}$/u.test(octet) && Number(octet) <= 255)) return false;
  return octets[0] === "127";
}

export interface LoopbackBindingRefusal {
  readonly host: string;
  readonly reason: string;
}

/**
 * Returns the refusal for a non-loopback host, or `null` when the bind is
 * allowed. The message names the configured host so the operator knows exactly
 * what to change.
 */
export function refuseNonLoopbackBinding(host: string | undefined): LoopbackBindingRefusal | null {
  if (isLoopbackHost(host)) return null;
  const configured = host ?? "";
  return {
    host: configured,
    reason:
      `the review workspace product surface refuses to serve on '${configured}': it is ` +
      `loopback-only, and LAN or hosted control of approvals, dispatch, worktrees, and ` +
      `human acceptance is out of scope. Bind to 127.0.0.1 (or leave the host unset).`,
  };
}
