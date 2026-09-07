/**
 * One complete fake-provider acceptance scenario.
 *
 * This drives the full product loop against a scripted fake provider, exactly
 * as the vertical slice must behave with a real provider:
 *
 *   request → structured plan → exact model resolution → approval →
 *   isolated worktree (writer lease) → implementation → Git verification →
 *   trusted checks → review → human acceptance
 *
 * Every result in this file is a unit/protocol-simulation result. A fake
 * provider can never satisfy the real-provider criterion; that is covered
 * separately by a real Codex run when authenticated access is available.
 */

import { describe, expect, it } from "vite-plus/test";
import * as Result from "effect/Result";

import type { ModelCatalogue } from "./modelSelection.ts";
import { resolveModelSelection } from "./resolution.ts";
import type { PlanStep, StructuredPlan } from "./structuredPlan.ts";
import { approve, requestApproval, isApproved } from "./planLifecycle.ts";
import { validatePlan } from "./planValidation.ts";
import { LeaseRegistry } from "./leases.ts";
import { computeDiffFingerprint, type ChangedFileIdentity } from "./fingerprint.ts";
import { statusOf, type TrustedCheckConfig } from "./trustedCheck.ts";
import {
  isEvidenceStale,
  type VerificationEvidence,
  type ReviewFinding,
} from "./verificationEvidence.ts";
import { isAccepted, type HumanAcceptance } from "./humanAcceptance.ts";

const catalogue: ModelCatalogue = [
  {
    instanceId: "fake",
    driver: "fakeDriver",
    displayName: "Fake",
    enabled: true,
    installed: true,
    status: "ready",
    models: [
      { slug: "fake-fable-1", name: "Fake Fable 1", aliases: ["fable"], available: true },
      { slug: "fake-plan-1", name: "Fake Plan 1", aliases: ["planner"], available: true },
      { slug: "fake-review-1", name: "Fake Review 1", aliases: ["reviewer"], available: true },
    ],
  },
];

interface FakeChange {
  readonly files: ReadonlyArray<ChangedFileIdentity>;
}

function fakeImplementation(worktreePath: string): FakeChange {
  // A scripted fake provider "implements" by producing a diff identity, which
  // stands in for the Git inspection a real Verify pass performs.
  return {
    files: [
      { path: "feature.ts", status: "modified", patchHash: "patch-1" },
      { path: "feature.test.ts", status: "added", patchHash: "patch-2" },
    ],
  };
}

describe("fake-provider acceptance scenario", () => {
  it("runs the full loop with approval before dispatch and distinct human acceptance", () => {
    const now = () => "2026-09-07T00:00:00.000Z";

    // 1. Request → exact model resolution.
    const request = { model: "fable" };
    const resolved = resolveModelSelection(request, catalogue);
    expect(Result.isSuccess(resolved)).toBe(true);
    if (!Result.isSuccess(resolved)) throw new Error("expected resolution");
    expect(resolved.success.providerInstanceId).toBe("fake");
    expect(resolved.success.providerModelId).toBe("fake-fable-1");

    // 2. Controller produces a structured plan.
    const implStep: PlanStep = {
      id: "impl",
      objective: "implement the feature",
      roles: ["implementer"],
      target: resolved.success,
      dependencies: [],
      parallelGroup: "g1",
      requestedPermissions: [
        { permission: "worktree-write", justification: "the implementer edits the worktree" },
      ],
      risks: [],
    };
    const plan: StructuredPlan = {
      planId: "plan-accept-1",
      objective: "build the feature",
      createdAt: now(),
      steps: [implStep],
      approval: { state: "draft" },
      requestedPermissions: [
        { permission: "worktree-write", justification: "one writer in the worktree" },
      ],
      risks: [],
    };

    // 3. Validation gates free-form controller output. The plan is not yet
    // approved, so validation reports exactly that and nothing structural.
    const preApproval = validatePlan(plan, {
      agentProfiles: new Set(["implementer"]),
      capabilities: new Map([["fake", new Set(["restart-safe", "session-resume", "reasoning"])]]),
    });
    expect(preApproval).toEqual([{ kind: "unapproved", state: "draft" }]);

    // 4. Dispatch before approval is prohibited.
    expect(isApproved(plan)).toBe(false);
    const dispatchBlocked = assertDispatchGate(plan);
    expect(dispatchBlocked).toBe(false);

    // 5. Approval, then structural + approval validation passes.
    const awaiting = requestApproval(plan);
    if (!awaiting.ok) throw new Error("expected approval request");
    const approved = approve(awaiting.plan, "operator", now());
    if (!approved.ok) throw new Error("expected approval");
    expect(isApproved(approved.plan)).toBe(true);
    const postApproval = validatePlan(approved.plan, {
      agentProfiles: new Set(["implementer"]),
      capabilities: new Map([["fake", new Set(["restart-safe", "session-resume", "reasoning"])]]),
    });
    expect(postApproval).toEqual([]);

    // 6. Isolated worktree with a one-writer lease.
    const leases = new LeaseRegistry();
    const lease = leases.acquireWriter("C:/tmp/workspace/worktree-1", approved.plan.planId, now());
    expect(lease.ok).toBe(true);
    if (!lease.ok) throw new Error("expected lease");

    // 7. Dispatch (simulated provider session, then implementation).
    const fakeResult = fakeImplementation("C:/tmp/workspace/worktree-1");

    // 8. Git verification: exact evidence linked to run/session/worktree.
    const baseRef = "main";
    const currentRef = "HEAD";
    const fingerprint = computeDiffFingerprint({
      baseRef,
      currentRef,
      files: fakeResult.files,
    });
    const evidence: VerificationEvidence = {
      evidenceId: "ev-accept-1",
      runId: approved.plan.planId,
      sessionId: "fake-session-1",
      providerInstanceId: resolved.success.providerInstanceId,
      providerModelId: resolved.success.providerModelId,
      projectId: "project-1",
      worktreePath: "C:/tmp/workspace/worktree-1",
      baseRef,
      currentRef,
      diffFingerprint: fingerprint,
      changedFiles: fakeResult.files.map((f) => f.path),
      conflicts: [],
      trustedCheckResults: [],
      reviewFindings: [],
      capturedAt: now(),
    };
    expect(evidence.diffFingerprint).toMatch(/^[0-9a-f]{64}$/u);

    // 9. Trusted check bound to the diff fingerprint.
    const check: TrustedCheckConfig = {
      checkId: "typecheck",
      command: ["pnpm", "typecheck"],
      directory: "C:/tmp/workspace/worktree-1",
      timeoutMs: 60_000,
      environment: ["PATH", "HOME"],
      required: true,
      definitionHash: "def-hash",
    };
    const result = {
      checkId: check.checkId,
      definitionHash: check.definitionHash,
      command: check.command,
      directory: check.directory,
      timeoutMs: check.timeoutMs,
      status: "passed" as const,
      exitCode: 0,
      startedAt: now(),
      finishedAt: now(),
      boundFingerprint: fingerprint,
    };
    expect(statusOf(check, result, fingerprint)).toBe("passed");

    // 10. Review findings preserved.
    const finding: ReviewFinding = {
      id: "finding-1",
      severity: "note",
      summary: "rename the local variable",
    };
    const withFindings: VerificationEvidence = { ...evidence, reviewFindings: [finding] };
    expect(withFindings.reviewFindings[0]!.summary).toBe("rename the local variable");

    // 11. Human acceptance is distinct from checks passing.
    const acceptance: HumanAcceptance = {
      runId: approved.plan.planId,
      accepted: true,
      decidedAt: now(),
      decidedBy: "operator",
      planId: approved.plan.planId,
    };
    expect(isAccepted(acceptance)).toBe(true);
    expect(acceptance.accepted).toBe(true);
    // Checks passing alone does not imply acceptance.
    expect(isAccepted(undefined)).toBe(false);

    // 12. Staleness: a change after acceptance invalidates the evidence.
    const changedFingerprint = computeDiffFingerprint({
      baseRef,
      currentRef,
      files: [...fakeResult.files, { path: "new.ts", status: "added", patchHash: "patch-3" }],
    });
    expect(isEvidenceStale(evidence, changedFingerprint)).toBe(true);
  });
});

/** The product gate: no dispatch before the plan is approved. */
function assertDispatchGate(plan: StructuredPlan): boolean {
  return (
    plan.approval.state === "approved" &&
    validatePlan(plan, {
      agentProfiles: new Set(["implementer"]),
    }).length === 0
  );
}
