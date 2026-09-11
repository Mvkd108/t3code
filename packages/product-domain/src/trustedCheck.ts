/**
 * Trusted checks.
 *
 * A trusted check is explicitly configured, host-owned, and safe to run:
 * - command is an argv array executed with `shell: false`,
 * - environment is an allowlist carried in the configuration,
 * - a timeout bounds execution,
 * - the result records command identity, exit code, and timing, and
 * - every result is bound to the exact diff fingerprint it ran against.
 *
 * Results distinguish missing, running, passed, failed, and stale. An agent's
 * textual claim that checks passed is never trusted.
 */

import * as NodeCrypto from "node:crypto";

export type CheckStatus = "missing" | "running" | "passed" | "failed" | "stale";

export interface TrustedCheckConfig {
  readonly checkId: string;
  /** argv, executed with shell:false. */
  readonly command: ReadonlyArray<string>;
  readonly directory: string;
  readonly timeoutMs: number;
  /** Allowlisted environment: only these keys are passed to the child. */
  readonly environment: ReadonlyArray<string>;
  /** A check whose status is "required" blocks merge readiness until current. */
  readonly required: boolean;
  /** Content hash of this definition; a changed definition is a new check. */
  readonly definitionHash: string;
}

export interface TrustedCheckResult {
  readonly checkId: string;
  /** Approved definition used for execution. Legacy results without it are stale. */
  readonly definitionHash: string;
  readonly command: ReadonlyArray<string>;
  readonly directory: string;
  readonly timeoutMs: number;
  readonly status: CheckStatus;
  readonly exitCode?: number | undefined;
  readonly startedAt?: string | undefined;
  readonly finishedAt?: string | undefined;
  /** Diff fingerprint this result ran against. */
  readonly boundFingerprint: string;
  /** Bounded stdout captured from the process (capped). */
  readonly stdout?: string | undefined;
  /** Bounded stderr captured from the process (capped). */
  readonly stderr?: string | undefined;
  readonly durationMs?: number | undefined;
  /** True when the run was killed by the timeout; a timed-out check never passes. */
  readonly timedOut?: boolean | undefined;
}

export function computeDefinitionHash(config: Omit<TrustedCheckConfig, "definitionHash">): string {
  const canonical = JSON.stringify({
    checkId: config.checkId,
    command: config.command,
    directory: config.directory,
    timeoutMs: config.timeoutMs,
    environment: config.environment,
    required: config.required,
  });
  return NodeCrypto.createHash("sha256").update(canonical).digest("hex");
}

export function isCurrentResult(
  config: TrustedCheckConfig,
  result: TrustedCheckResult,
  currentFingerprint: string,
): boolean {
  return statusOf(config, result, currentFingerprint) === "passed";
}

export function statusOf(
  config: TrustedCheckConfig,
  result: TrustedCheckResult | undefined,
  currentFingerprint: string,
): CheckStatus {
  if (!result || result.checkId !== config.checkId) return "missing";
  if (
    !result.definitionHash ||
    result.definitionHash !== config.definitionHash ||
    result.boundFingerprint !== currentFingerprint
  )
    return "stale";
  if (result.status === "passed" && result.exitCode !== 0) return "failed";
  return result.status;
}
