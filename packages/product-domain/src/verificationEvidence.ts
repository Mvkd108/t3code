import type { TrustedCheckResult } from "./trustedCheck.ts";
import { isStale } from "./fingerprint.ts";

export interface ConflictRecord {
  readonly path: string;
  readonly message: string;
}

export interface ReviewFinding {
  readonly id: string;
  readonly severity: "note" | "warning" | "blocking";
  readonly summary: string;
  readonly path?: string | undefined;
  readonly correctionRunId?: string | undefined;
}

export interface VerificationEvidence {
  readonly stepId?: string | undefined;
  readonly evidenceId: string;
  readonly runId: string;
  readonly sessionId?: string | undefined;
  readonly providerInstanceId?: string | undefined;
  readonly providerModelId?: string | undefined;
  readonly projectId: string;
  readonly worktreePath: string;
  readonly baseRef: string;
  readonly currentRef: string;
  readonly diffFingerprint: string;
  readonly changedFiles: ReadonlyArray<string>;
  readonly conflicts: ReadonlyArray<ConflictRecord>;
  readonly trustedCheckResults: ReadonlyArray<TrustedCheckResult>;
  readonly reviewFindings: ReadonlyArray<ReviewFinding>;
  readonly capturedAt: string;
}

export function isEvidenceStale(
  evidence: VerificationEvidence,
  currentFingerprint: string,
): boolean {
  return isStale(currentFingerprint, evidence.diffFingerprint);
}
