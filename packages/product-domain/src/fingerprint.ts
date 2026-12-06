// Persisted fingerprints use the existing synchronous SHA-256 contract.
// @effect-diagnostics nodeBuiltinImport:off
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
