/**
 * Adaptive Workspace V2 — facts fixtures for every required product state.
 *
 * Deterministic, isolated facts used by the gallery and by behavioral tests.
 * Each fixture exercises one distinct decision the policy engine must make.
 */

import type { AdaptiveWorkspaceFacts, CheckState, FindingSeverity, StepState } from "./facts";

const IDENTITY = {
  projectId: "project-1",
  projectLabel: "acme/checkout",
  worktreePath: "C:/worktrees/acme-feature",
  worktreeLabel: "acme-feature",
  branch: "feature/review-surface",
  baseRef: "main",
  taskLabel: "Build the adaptive workspace",
  frameworkLabel: "Review Framework 1",
  providerLabel: "OpenCode",
  modelLabel: "deepseek-v4-flash",
  runLabel: "impl-0",
};

interface FactsOverrides {
  readonly identity?: Partial<AdaptiveWorkspaceFacts["identity"]>;
  readonly plan?: Partial<AdaptiveWorkspaceFacts["plan"]>;
  readonly pipeline?: Partial<AdaptiveWorkspaceFacts["pipeline"]>;
  readonly run?: Partial<AdaptiveWorkspaceFacts["run"]>;
  readonly delivery?: Partial<AdaptiveWorkspaceFacts["delivery"]>;
  readonly questions?: AdaptiveWorkspaceFacts["questions"];
  readonly permissions?: AdaptiveWorkspaceFacts["permissions"];
  readonly change?: Partial<AdaptiveWorkspaceFacts["change"]>;
  readonly evidence?: Partial<AdaptiveWorkspaceFacts["evidence"]>;
  readonly checks?: Partial<AdaptiveWorkspaceFacts["checks"]>;
  readonly conflicts?: AdaptiveWorkspaceFacts["conflicts"];
  readonly findings?: AdaptiveWorkspaceFacts["findings"];
  readonly agentActivity?: Partial<AdaptiveWorkspaceFacts["agentActivity"]>;
  readonly acceptance?: Partial<AdaptiveWorkspaceFacts["acceptance"]>;
  readonly corrections?: AdaptiveWorkspaceFacts["corrections"];
  readonly actions?: Partial<AdaptiveWorkspaceFacts["actions"]>;
}

export function buildFacts(overrides: FactsOverrides = {}): AdaptiveWorkspaceFacts {
  const defaultChange = {
    files: [] as AdaptiveWorkspaceFacts["change"]["files"],
    sensitivePaths: [] as readonly string[],
    generatedFiles: [] as readonly string[],
  };
  return {
    factsSchemaVersion: 1,
    identity: { ...IDENTITY, ...overrides.identity },
    plan: {
      approvalState: "none",
      riskLevel: "low",
      materialRisks: [],
      ...overrides.plan,
    },
    pipeline: { state: "none", steps: [], ...overrides.pipeline },
    run: { state: "none", message: "", errorDetail: "", ...overrides.run },
    delivery: { certainty: "confirmed", recoveryState: "none", ...overrides.delivery },
    questions: overrides.questions ?? [],
    permissions: overrides.permissions ?? [],
    change: { ...defaultChange, ...overrides.change },
    evidence: {
      captured: false,
      current: false,
      stale: false,
      fingerprint: "",
      capturedAt: "",
      ...overrides.evidence,
    },
    checks: { required: [], advisory: [], ...overrides.checks },
    conflicts: overrides.conflicts ?? [],
    findings: overrides.findings ?? [],
    agentActivity: { state: "none", claims: [], ...overrides.agentActivity },
    acceptance: { state: "none", history: [], ...overrides.acceptance },
    corrections: overrides.corrections ?? [],
    actions: {
      approvePlan: false,
      cancel: false,
      requestRecovery: false,
      accept: false,
      ...overrides.actions,
    },
  };
}

function step(
  stepId: string,
  label: string,
  state: StepState,
  dependencies: readonly string[] = [],
) {
  return { stepId, label, state, dependencies };
}

function file(path: string, status = "modified", reviewed = false) {
  return {
    path,
    patchHash: `patch-${path.replaceAll("/", "-")}`,
    reviewed,
    status,
    additions: 12,
    deletions: 2,
  };
}

function check(checkId: string, state: CheckState, label = checkId) {
  return { checkId, label, state };
}

function finding(id: string, severity: FindingSeverity, summary: string, path = "") {
  return { id, severity, summary, path };
}

export function emptyFacts(): AdaptiveWorkspaceFacts {
  return buildFacts();
}

export function awaitingApprovalFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: {
      approvalState: "awaiting-approval",
      riskLevel: "medium",
      materialRisks: [
        { code: "plan.scope", label: "Scope", detail: "Edits app code and adds a migration" },
      ],
    },
    pipeline: { state: "awaiting-approval", steps: [step("impl-0", "Implement", "pending")] },
    actions: { approvePlan: true, cancel: true },
  });
}

export function runningFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: {
      state: "running",
      steps: [
        step("impl-0", "Implement", "running"),
        step("impl-1", "Review", "pending", ["impl-0"]),
      ],
    },
    run: { state: "running", message: "implementing", errorDetail: "" },
    evidence: {
      captured: true,
      current: false,
      stale: false,
      fingerprint: "fp-before",
      capturedAt: "2026-09-13T10:00:00Z",
    },
    actions: { cancel: true },
  });
}

/**
 * A run whose provider went silent: `run.state` stays `running` (the product
 * cannot prove the provider stopped) but agent activity is `stalled`, so the
 * surface must not present it as healthy progress.
 */
export function silentRunFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "running", steps: [step("impl-0", "Implement", "running")] },
    run: { state: "running", message: "implementing", errorDetail: "" },
    agentActivity: {
      state: "stalled",
      claims: [{ agent: "codex", claim: "still working on the change" }],
    },
    actions: { cancel: true },
  });
}

/** A terminally failed run whose provider error must be visible, not swallowed. */
export function erroredRunFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "failed", steps: [step("impl-0", "Implement", "failed")] },
    run: {
      state: "failed",
      message: "",
      errorDetail: "provider turn failed: model not supported on this account",
    },
    agentActivity: { state: "unknown", claims: [] },
  });
}

export function waitingOnQuestionFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "blocked", steps: [step("impl-0", "Implement", "blocked")] },
    run: { state: "blocked-on-question", message: "asked a question", errorDetail: "" },
    questions: [
      {
        requestId: "q-1",
        prompt: "Should the migration be applied automatically?",
        options: ["yes", "no"],
      },
    ],
    actions: { cancel: true },
  });
}

export function waitingOnPermissionFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "blocked", steps: [step("impl-0", "Implement", "blocked")] },
    run: { state: "blocked-on-permission", message: "needs edit permission", errorDetail: "" },
    permissions: [{ requestId: "perm-1", prompt: "Allow editing apps/web/src/main.ts?" }],
    actions: { cancel: true },
  });
}

export function preDeliveryFailureFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "medium", materialRisks: [] },
    pipeline: { state: "failed", steps: [step("impl-0", "Implement", "failed")] },
    run: { state: "failed", message: "", errorDetail: "session creation failed" },
    delivery: { certainty: "known-failed", recoveryState: "none" },
  });
}

export function confirmedRejectionFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "medium", materialRisks: [] },
    pipeline: { state: "failed", steps: [step("impl-0", "Implement", "failed")] },
    run: { state: "failed", message: "", errorDetail: "provider rejected the message" },
    delivery: { certainty: "confirmed-rejected", recoveryState: "none" },
  });
}

export function ambiguousDeliveryFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "medium", materialRisks: [] },
    pipeline: { state: "blocked", steps: [step("impl-0", "Implement", "blocked")] },
    run: { state: "needs-recovery-decision", message: "delivery unproven", errorDetail: "" },
    delivery: { certainty: "ambiguous", recoveryState: "needs-recovery-decision" },
    actions: { requestRecovery: true, cancel: true },
  });
}

export function needsRecoveryDecisionFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "medium", materialRisks: [] },
    pipeline: { state: "blocked", steps: [step("impl-0", "Implement", "blocked")] },
    run: { state: "needs-recovery-decision", message: "delivery unproven", errorDetail: "" },
    delivery: { certainty: "confirmed", recoveryState: "needs-recovery-decision" },
    actions: { requestRecovery: true, cancel: true },
  });
}

export function cancelledFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "cancelled", steps: [step("impl-0", "Implement", "cancelled")] },
    run: { state: "cancelled", message: "", errorDetail: "" },
    evidence: {
      captured: true,
      current: true,
      stale: false,
      fingerprint: "fp-cancelled",
      capturedAt: "2026-09-13T09:00:00Z",
    },
  });
}

export function completedUnverifiedFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: { files: [file("apps/web/src/main.ts")], sensitivePaths: [], generatedFiles: [] },
    evidence: { captured: false, current: false, stale: false, fingerprint: "", capturedAt: "" },
  });
}

export function smallChangeFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: {
      files: [file("apps/web/src/features/workspace/WorkspacePage.tsx"), file("README.md")],
      sensitivePaths: [],
      generatedFiles: [],
    },
    evidence: {
      captured: true,
      current: true,
      stale: false,
      fingerprint: "fp-small",
      capturedAt: "2026-09-13T10:30:00Z",
    },
    checks: {
      required: [check("git-status", "passed", "Git status")],
      advisory: [check("lint", "passed", "Lint")],
    },
    actions: { accept: true },
  });
}

export function largeChangeFacts(fileCount = 500): AdaptiveWorkspaceFacts {
  const files = Array.from({ length: fileCount }, (_, index) =>
    file(`packages/pkg-${index % 20}/src/module-${index}.ts`),
  );
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "medium", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: { files, sensitivePaths: [], generatedFiles: ["packages/pkg-0/src/gen.ts"] },
    evidence: {
      captured: true,
      current: true,
      stale: false,
      fingerprint: "fp-large",
      capturedAt: "2026-09-13T10:30:00Z",
    },
    checks: { required: [check("git-status", "passed", "Git status")], advisory: [] },
    actions: { accept: true },
  });
}

export function failedRequiredCheckFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "high", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: { files: [file("src/index.ts")], sensitivePaths: [], generatedFiles: [] },
    evidence: {
      captured: true,
      current: true,
      stale: false,
      fingerprint: "fp-check",
      capturedAt: "2026-09-13T11:00:00Z",
    },
    checks: { required: [check("tests", "failed", "Unit tests")], advisory: [] },
  });
}

export function failedAdvisoryCheckFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "medium", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: { files: [file("src/index.ts")], sensitivePaths: [], generatedFiles: [] },
    evidence: {
      captured: true,
      current: true,
      stale: false,
      fingerprint: "fp-adv",
      capturedAt: "2026-09-13T11:00:00Z",
    },
    checks: {
      required: [check("git-status", "passed", "Git status")],
      advisory: [check("coverage", "failed", "Coverage")],
    },
    actions: { accept: true },
  });
}

export function staleEvidenceFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: { files: [file("src/index.ts")], sensitivePaths: [], generatedFiles: [] },
    evidence: {
      captured: true,
      current: false,
      stale: true,
      fingerprint: "fp-old",
      capturedAt: "2026-09-12T09:00:00Z",
    },
    checks: { required: [check("git-status", "stale", "Git status")], advisory: [] },
  });
}

export function conflictFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "high", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: { files: [file("src/index.ts")], sensitivePaths: [], generatedFiles: [] },
    evidence: {
      captured: true,
      current: true,
      stale: false,
      fingerprint: "fp-conflict",
      capturedAt: "2026-09-13T11:00:00Z",
    },
    conflicts: [{ path: "src/index.ts", message: "both branches changed the same region" }],
    checks: { required: [check("git-status", "failed", "Git status")], advisory: [] },
  });
}

export function blockingFindingFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "high", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: { files: [file("src/auth.ts")], sensitivePaths: ["src/auth.ts"], generatedFiles: [] },
    evidence: {
      captured: true,
      current: true,
      stale: false,
      fingerprint: "fp-block",
      capturedAt: "2026-09-13T11:00:00Z",
    },
    findings: [
      finding("f-1", "blocking", "Credentials are written to the log", "src/auth.ts"),
      finding("f-2", "warning", "Error path is untested", "src/auth.ts"),
    ],
    checks: { required: [check("git-status", "passed", "Git status")], advisory: [] },
  });
}

export function correctionPendingFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "medium", materialRisks: [] },
    pipeline: { state: "running", steps: [step("impl-0", "Implement", "running")] },
    run: { state: "running", message: "correction run", errorDetail: "" },
    change: { files: [file("src/auth.ts")], sensitivePaths: [], generatedFiles: [] },
    evidence: {
      captured: true,
      current: false,
      stale: true,
      fingerprint: "fp-correction",
      capturedAt: "2026-09-13T10:00:00Z",
    },
    corrections: [{ runId: "run-2", label: "Correction for finding f-1", state: "running" }],
    actions: { cancel: true },
  });
}

export function verifiedFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: {
      files: [file("src/index.ts"), file("README.md")],
      sensitivePaths: [],
      generatedFiles: [],
    },
    evidence: {
      captured: true,
      current: true,
      stale: false,
      fingerprint: "fp-verified",
      capturedAt: "2026-09-13T11:30:00Z",
    },
    checks: { required: [check("git-status", "passed", "Git status")], advisory: [] },
    actions: { accept: true },
  });
}

export function acceptedFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: { files: [file("src/index.ts")], sensitivePaths: [], generatedFiles: [] },
    evidence: {
      captured: true,
      current: true,
      stale: false,
      fingerprint: "fp-accepted",
      capturedAt: "2026-09-13T11:30:00Z",
    },
    checks: { required: [check("git-status", "passed", "Git status")], advisory: [] },
    acceptance: {
      state: "accepted",
      history: [
        { at: "2026-09-13T12:00:00Z", accepted: true, note: "accepted after verification" },
      ],
    },
  });
}

export function rejectedFacts(): AdaptiveWorkspaceFacts {
  return buildFacts({
    plan: { approvalState: "approved", riskLevel: "medium", materialRisks: [] },
    pipeline: { state: "complete", steps: [step("impl-0", "Implement", "completed")] },
    run: { state: "complete", message: "", errorDetail: "" },
    change: { files: [file("src/index.ts")], sensitivePaths: [], generatedFiles: [] },
    evidence: {
      captured: true,
      current: true,
      stale: false,
      fingerprint: "fp-rejected",
      capturedAt: "2026-09-13T11:30:00Z",
    },
    checks: { required: [check("git-status", "passed", "Git status")], advisory: [] },
    acceptance: {
      state: "rejected",
      history: [{ at: "2026-09-13T11:45:00Z", accepted: false, note: "rejected with a note" }],
    },
  });
}

export const FIXTURE_FACTS: Readonly<Record<string, () => AdaptiveWorkspaceFacts>> = {
  "empty-workspace": emptyFacts,
  "awaiting-approval": awaitingApprovalFacts,
  running: runningFacts,
  "silent-run": silentRunFacts,
  "errored-run": erroredRunFacts,
  "waiting-on-question": waitingOnQuestionFacts,
  "waiting-on-permission": waitingOnPermissionFacts,
  "pre-delivery-failure": preDeliveryFailureFacts,
  "confirmed-rejection": confirmedRejectionFacts,
  "ambiguous-delivery": ambiguousDeliveryFacts,
  "needs-recovery-decision": needsRecoveryDecisionFacts,
  cancelled: cancelledFacts,
  "completed-unverified": completedUnverifiedFacts,
  "small-change": smallChangeFacts,
  "large-change": largeChangeFacts,
  "failed-required-check": failedRequiredCheckFacts,
  "failed-advisory-check": failedAdvisoryCheckFacts,
  "stale-evidence": staleEvidenceFacts,
  conflict: conflictFacts,
  "blocking-finding": blockingFindingFacts,
  "correction-pending": correctionPendingFacts,
  verified: verifiedFacts,
  accepted: acceptedFacts,
  rejected: rejectedFacts,
};

export const FIXTURE_NAMES: readonly string[] = Object.keys(FIXTURE_FACTS);

export function fixtureFacts(name: string): AdaptiveWorkspaceFacts {
  const builder = FIXTURE_FACTS[name];
  if (!builder) throw new Error(`unknown fixture "${name}"`);
  return builder();
}
