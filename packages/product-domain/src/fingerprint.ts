/**
 * Diff fingerprints and staleness.
 *
 * A fingerprint is a stable SHA-256 over the identity of a diff: base ref,
 * current ref, and every changed file's path, status, and patch hash. Reviews
 * and trusted-check results are bound to the fingerprint at capture time and
 * marked stale when the current fingerprint no longer matches.
 */

import * as NodeCrypto from "node:crypto";

export interface ChangedFileIdentity {
  readonly path: string;
  readonly status: string;
  readonly patchHash: string;
}

export interface DiffIdentityInput {
  readonly baseRef: string;
  readonly currentRef: string;
  readonly files: ReadonlyArray<ChangedFileIdentity>;
}

export function computeDiffFingerprint(input: DiffIdentityInput): string {
  const sortedFiles = [...input.files].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const canonical = JSON.stringify({
    baseRef: input.baseRef,
    currentRef: input.currentRef,
    files: sortedFiles,
  });
  return NodeCrypto.createHash("sha256").update(canonical).digest("hex");
}

export function isStale(currentFingerprint: string, recordedFingerprint: string): boolean {
  return currentFingerprint !== recordedFingerprint;
}

/** Stable SHA-256 over arbitrary text; used to pin a handoff's exact content. */
export function hashText(text: string): string {
  return NodeCrypto.createHash("sha256").update(text).digest("hex");
}
