import { describe, expect, it } from "vite-plus/test";

import { computeDiffFingerprint, isStale } from "./fingerprint.ts";
import {
  computeDefinitionHash,
  isCurrentResult,
  statusOf,
  type TrustedCheckConfig,
  type TrustedCheckResult,
} from "./trustedCheck.ts";
import { isEvidenceStale, type VerificationEvidence } from "./verificationEvidence.ts";
import { isAccepted, isRejected } from "./humanAcceptance.ts";

const identity = {
  baseRef: "main",
  currentRef: "HEAD",
  files: [
    { path: "src/a.ts", status: "modified", patchHash: "abc" },
    { path: "src/b.ts", status: "added", patchHash: "def" },
  ],
};

const config: TrustedCheckConfig = {
  checkId: "typecheck",
  command: ["pnpm", "typecheck"],
  directory: "C:/repo",
  timeoutMs: 60_000,
  environment: ["PATH", "HOME"],
  required: true,
  definitionHash: "hash",
};

function result(
  status: TrustedCheckResult["status"],
  boundFingerprint: string,
): TrustedCheckResult {
  return {
    checkId: "typecheck",
    definitionHash: config.definitionHash,
    command: config.command,
    directory: config.directory,
    timeoutMs: config.timeoutMs,
    status,
    boundFingerprint,
    exitCode: status === "passed" ? 0 : 1,
    startedAt: "2026-09-07T00:00:01.000Z",
    finishedAt: "2026-09-07T00:00:02.000Z",
  };
}

describe("diff fingerprint and staleness", () => {
  it("is stable for the same diff identity", () => {
    const one = computeDiffFingerprint(identity);
    const two = computeDiffFingerprint(identity);
    expect(one).toBe(two);
    expect(one).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("changes when the diff identity changes", () => {
    const before = computeDiffFingerprint(identity);
    const after = computeDiffFingerprint({
      ...identity,
      files: [...identity.files, { path: "src/c.ts", status: "deleted", patchHash: "aaa" }],
    });
    expect(isStale(after, before)).toBe(true);
    expect(isStale(before, before)).toBe(false);
  });

  it("marks evidence stale when the fingerprint changes", () => {
    const fp = computeDiffFingerprint(identity);
    const evidence: VerificationEvidence = {
      evidenceId: "ev-1",
      runId: "run-1",
      projectId: "project-1",
      worktreePath: "C:/repo/worktree",
      baseRef: "main",
      currentRef: "HEAD",
      diffFingerprint: fp,
      changedFiles: ["src/a.ts", "src/b.ts"],
      conflicts: [],
      trustedCheckResults: [],
      reviewFindings: [],
      capturedAt: "2026-09-07T00:00:01.000Z",
    };
    expect(isEvidenceStale(evidence, fp)).toBe(false);
    const changedFp = computeDiffFingerprint({ ...identity, files: identity.files.slice(0, 1) });
    expect(isEvidenceStale(evidence, changedFp)).toBe(true);
  });
});

describe("trusted checks", () => {
  it("invalidates a result when the approved definition changes", () => {
    const previous = result("passed", "fp");
    expect(statusOf({ ...config, definitionHash: "new-definition" }, previous, "fp")).toBe("stale");
  });

  it("does not use another check's result", () => {
    expect(statusOf(config, { ...result("passed", "fp"), checkId: "other" }, "fp")).toBe("missing");
  });

  it("treats legacy results without a definition identity as stale", () => {
    expect(statusOf(config, { ...result("passed", "fp"), definitionHash: "" }, "fp")).toBe("stale");
  });

  it("refuses a passed label when the process failed", () => {
    expect(statusOf(config, { ...result("passed", "fp"), exitCode: 1 }, "fp")).toBe("failed");
  });

  it("treats an absent result as missing", () => {
    expect(statusOf(config, undefined, "fp")).toBe("missing");
  });

  it("distinguishes passed, failed, running, and stale", () => {
    const fp = "current-fp";
    expect(statusOf(config, result("passed", fp), fp)).toBe("passed");
    expect(statusOf(config, result("failed", fp), fp)).toBe("failed");
    expect(statusOf(config, result("running", fp), fp)).toBe("running");
    expect(statusOf(config, result("passed", "old-fp"), fp)).toBe("stale");
  });

  it("a passed result is current only when bound to the current fingerprint", () => {
    expect(isCurrentResult(config, result("passed", "fp"), "fp")).toBe(true);
    expect(isCurrentResult(config, result("passed", "old"), "fp")).toBe(false);
    expect(isCurrentResult(config, result("failed", "fp"), "fp")).toBe(false);
  });

  it("an agent's textual claim never enters the result set", () => {
    const passed = result("passed", "fp");
    expect(passed.status).toBe("passed");
    expect(passed).not.toHaveProperty("agentClaim");
    expect(statusOf(config, passed, "fp")).toBe("passed");
  });

  it("definition hash is stable and changes with the definition", () => {
    const base = {
      checkId: "c",
      command: ["git", "status"],
      directory: "C:/repo",
      timeoutMs: 1000,
      environment: ["PATH"],
      required: true,
    };
    const one = computeDefinitionHash(base);
    const two = computeDefinitionHash(base);
    expect(one).toBe(two);
    const changed = computeDefinitionHash({ ...base, timeoutMs: 2000 });
    expect(changed).not.toBe(one);
  });
});

describe("human acceptance", () => {
  it("is distinct from checks passing", () => {
    expect(isAccepted(undefined)).toBe(false);
    expect(isRejected(undefined)).toBe(false);
    expect(
      isAccepted({
        runId: "r",
        accepted: true,
        decidedAt: "2026-09-07T00:00:01.000Z",
        decidedBy: "operator",
      }),
    ).toBe(true);
    expect(
      isRejected({
        runId: "r",
        accepted: false,
        decidedAt: "2026-09-07T00:00:01.000Z",
        decidedBy: "operator",
      }),
    ).toBe(true);
  });

  it("requires an explicit human decision; nothing defaults to accepted", () => {
    expect(
      isAccepted({
        runId: "r",
        accepted: false,
        decidedAt: "2026-09-07T00:00:01.000Z",
        decidedBy: "operator",
      }),
    ).toBe(false);
  });
});
