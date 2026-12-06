import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import type {
  HumanAcceptance,
  StructuredPlan,
  TrustedCheckConfig,
  VerificationEvidence,
} from "@review-workspace-next/product-domain";

import {
  HumanAcceptanceWire,
  StructuredPlanWire,
  TrustedCheckConfigWire,
  VerificationEvidenceWire,
} from "./http.ts";

const NOW = "2026-09-18T00:00:00.000Z";

/** Every optional field is populated, so an omission cannot hide. */
const plan: StructuredPlan = {
  planId: "plan-1",
  objective: "add a feature",
  createdAt: NOW,
  steps: [
    {
      id: "impl-0",
      objective: "implement",
      roles: ["implementer", "reviewer"],
      target: {
        providerInstanceId: "codex",
        providerDriver: "codex",
        providerModelId: "gpt-5-codex",
        displayModelName: "GPT-5 Codex",
        reasoning: "high",
        agentProfile: "implementer",
        projectId: "project-1",
        worktreePolicy: { mode: "existing", worktreePath: "C:/repo/wt" },
        sessionPolicy: { mode: "resume", restartSafe: true },
      },
      dependencies: ["plan-0"],
      parallelGroup: "writers",
      requestedPermissions: [{ permission: "worktree-write", justification: "edits files" }],
      risks: [{ risk: "touches migrations", mitigation: "reviewer checks the schema" }],
      requiredChecks: ["git-status", "unit-tests"],
      advisoryChecks: ["lint"],
    },
  ],
  approval: {
    state: "approved",
    approvedAt: NOW,
    approvedBy: "operator",
    planFingerprint: "a".repeat(64),
  },
  requestedPermissions: [{ permission: "run-commands", justification: "runs the test suite" }],
  risks: [{ risk: "large change", mitigation: "split review by file" }],
};

const evidence: VerificationEvidence = {
  evidenceId: "ev-1",
  runId: "plan-1",
  sessionId: "session-1",
  providerInstanceId: "codex",
  providerModelId: "gpt-5-codex",
  projectId: "project-1",
  worktreePath: "C:/repo/wt",
  baseRef: "abc1234",
  currentRef: "working-tree",
  diffFingerprint: "b".repeat(64),
  changedFiles: ["calc.py", "notes.py"],
  conflicts: [{ path: "calc.py", message: "unmerged" }],
  trustedCheckResults: [
    {
      checkId: "git-status",
      definitionHash: "c".repeat(64),
      command: ["git", "status", "--porcelain"],
      directory: "C:/repo/wt",
      timeoutMs: 30_000,
      boundFingerprint: "b".repeat(64),
      startedAt: NOW,
      finishedAt: NOW,
      status: "failed",
      exitCode: 1,
      stdout: "out",
      stderr: "err",
      timedOut: true,
      durationMs: 12,
    },
  ],
  reviewFindings: [
    {
      id: "finding-1",
      severity: "blocking",
      summary: "breaks a test",
      path: "calc.py",
      correctionRunId: "plan-2",
    },
  ],
  capturedAt: NOW,
};

const acceptance: HumanAcceptance = {
  runId: "plan-1",
  stepId: "impl-0",
  accepted: true,
  decidedAt: NOW,
  decidedBy: "operator",
  note: "looks right",
  planId: "plan-1",
};

const checkConfig: TrustedCheckConfig = {
  checkId: "git-status",
  command: ["git", "status", "--porcelain"],
  directory: "C:/repo/wt",
  timeoutMs: 30_000,
  environment: ["PATH"],
  required: true,
  definitionHash: "d".repeat(64),
};

const decodeVerificationEvidenceWire = Schema.decodeUnknownSync(VerificationEvidenceWire);

const roundTripCases: ReadonlyArray<readonly [string, (input: unknown) => unknown, unknown]> = [
  ["StructuredPlanWire", Schema.decodeUnknownSync(StructuredPlanWire), plan],
  ["HumanAcceptanceWire", Schema.decodeUnknownSync(HumanAcceptanceWire), acceptance],
  ["TrustedCheckConfigWire", Schema.decodeUnknownSync(TrustedCheckConfigWire), checkConfig],
];

describe("product wire schemas preserve every domain field", () => {
  it.each(roundTripCases)("%s round-trips without dropping a field", (_name, decode, value) => {
    expect(decode(value)).toEqual(value);
  });

  it("VerificationEvidenceWire keeps everything except a check's captured output", () => {
    const decoded = decodeVerificationEvidenceWire(evidence) as unknown as VerificationEvidence;

    const withoutOutput = {
      ...evidence,
      trustedCheckResults: evidence.trustedCheckResults.map((result) => {
        const { stdout: _stdout, stderr: _stderr, ...rest } = result;
        return rest;
      }),
    };
    expect(decoded).toEqual(withoutOutput);
  });

  it("deliberately withholds captured process output from the client", () => {
    const decoded = decodeVerificationEvidenceWire(evidence) as unknown as VerificationEvidence;
    const result = decoded.trustedCheckResults[0];

    // A trusted check's output is arbitrary process output and must not reach
    // UI state or exports. Everything needed to act on it still crosses.
    expect(result).not.toHaveProperty("stdout");
    expect(result).not.toHaveProperty("stderr");
    expect(result?.exitCode).toBe(1);
    expect(result?.timedOut).toBe(true);
    expect(result?.durationMs).toBe(12);
    expect(result?.boundFingerprint).toBe("b".repeat(64));
  });
});
