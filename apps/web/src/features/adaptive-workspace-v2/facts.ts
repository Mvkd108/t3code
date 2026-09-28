/**
 * Adaptive Workspace V2 — authoritative, provider-neutral facts contract.
 *
 * Everything a surface can show is derived from an `AdaptiveWorkspaceFacts`.
 * Facts are normalized product facts, never copied from a recipe and never
 * imported from mutable wire types. Recipes may move blocks around; they may
 * not assert a single count, status, path, or label. The integration agent
 * maps the final product HTTP wire types into this contract at the adapter
 * boundary (`factsAdapter.ts`).
 *
 * The contract deliberately mirrors the product vocabulary frozen in the
 * launch contract (run lifecycle, approval, recovery, acceptance, checks) so a
 * fact is either a product truth or a labelled advisory claim, and the surface
 * keeps those two apart.
 */

export const ADAPTIVE_WORKSPACE_FACTS_SCHEMA_VERSION = 1 as const;

export type ApprovalState = "none" | "awaiting-approval" | "approved" | "rejected" | "revised";
export type RiskLevel = "low" | "medium" | "high";
export type PipelineState =
  | "none"
  | "planned"
  | "awaiting-approval"
  | "running"
  | "blocked"
  | "cancelled"
  | "failed"
  | "complete";
export type StepState = "pending" | "running" | "blocked" | "completed" | "failed" | "cancelled";
export type RunState =
  | "none"
  | "planned"
  | "dispatching"
  | "running"
  | "blocked-on-question"
  | "blocked-on-permission"
  | "needs-recovery-decision"
  | "failed"
  | "cancelled"
  | "complete";
export type DeliveryCertainty = "known-failed" | "confirmed-rejected" | "ambiguous" | "confirmed";
export type RecoveryState = "none" | "needs-recovery-decision";
export type CheckState = "missing" | "running" | "passed" | "failed" | "stale";
export type FindingSeverity = "blocking" | "warning" | "info";
export type AgentActivityState = "working" | "stalled" | "idle" | "unknown" | "none";
export type AcceptanceState = "none" | "accepted" | "rejected";

export interface MaterialRisk {
  readonly code: string;
  readonly label: string;
  readonly detail: string;
}

export interface ChangedFile {
  readonly path: string;
  readonly patchHash: string;
  readonly reviewed: boolean;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface Question {
  readonly requestId: string;
  readonly prompt: string;
  readonly options: readonly string[];
}

export interface Permission {
  readonly requestId: string;
  readonly prompt: string;
}

export interface CheckResult {
  readonly checkId: string;
  readonly label: string;
  readonly state: CheckState;
}

export interface Conflict {
  readonly path: string;
  readonly message: string;
}

export interface Finding {
  readonly id: string;
  readonly severity: FindingSeverity;
  readonly summary: string;
  readonly path: string;
}

export interface AgentClaim {
  readonly agent: string;
  readonly claim: string;
}

export interface AcceptanceRecord {
  readonly at: string;
  readonly accepted: boolean;
  readonly note: string;
}

export interface Correction {
  readonly runId: string;
  readonly label: string;
  readonly state: RunState;
}

export interface PipelineStep {
  readonly stepId: string;
  readonly label: string;
  readonly state: StepState;
  readonly dependencies: readonly string[];
}

/**
 * The normalized, provider-neutral product picture. All fields are required so
 * an adapter cannot accidentally omit a fact; empty strings and empty arrays
 * are the explicit "absent" encoding.
 */
export interface AdaptiveWorkspaceFacts {
  readonly factsSchemaVersion: 1;
  readonly identity: {
    readonly projectId: string;
    readonly projectLabel: string;
    readonly worktreePath: string;
    readonly worktreeLabel: string;
    readonly branch: string;
    readonly baseRef: string;
    readonly taskLabel: string;
    readonly frameworkLabel: string;
    readonly providerLabel: string;
    readonly modelLabel: string;
    readonly runLabel: string;
  };
  readonly plan: {
    readonly approvalState: ApprovalState;
    readonly riskLevel: RiskLevel;
    readonly materialRisks: readonly MaterialRisk[];
  };
  readonly pipeline: {
    readonly state: PipelineState;
    readonly steps: readonly PipelineStep[];
  };
  readonly run: {
    readonly state: RunState;
    readonly message: string;
    readonly errorDetail: string;
  };
  readonly delivery: {
    readonly certainty: DeliveryCertainty;
    readonly recoveryState: RecoveryState;
  };
  readonly questions: readonly Question[];
  readonly permissions: readonly Permission[];
  readonly change: {
    readonly files: readonly ChangedFile[];
    readonly sensitivePaths: readonly string[];
    readonly generatedFiles: readonly string[];
  };
  readonly evidence: {
    readonly captured: boolean;
    readonly current: boolean;
    readonly stale: boolean;
    readonly fingerprint: string;
    readonly capturedAt: string;
  };
  readonly checks: {
    readonly required: readonly CheckResult[];
    readonly advisory: readonly CheckResult[];
  };
  readonly conflicts: readonly Conflict[];
  readonly findings: readonly Finding[];
  readonly agentActivity: {
    readonly state: AgentActivityState;
    readonly claims: readonly AgentClaim[];
  };
  readonly acceptance: {
    readonly state: AcceptanceState;
    readonly history: readonly AcceptanceRecord[];
  };
  readonly corrections: readonly Correction[];
  readonly actions: {
    readonly approvePlan: boolean;
    readonly cancel: boolean;
    readonly requestRecovery: boolean;
    readonly accept: boolean;
  };
}

// ---------------------------------------------------------------------------
// Derived evidence helpers. These are the only places a surface may turn facts
// into a verdict; nothing derived here ever reads a recipe.
// ---------------------------------------------------------------------------

export function changedFileCount(facts: AdaptiveWorkspaceFacts): number {
  return facts.change.files.length;
}

export function hasFailedRequiredChecks(facts: AdaptiveWorkspaceFacts): boolean {
  return facts.checks.required.some((check) => check.state === "failed");
}

export function hasFailedAdvisoryChecks(facts: AdaptiveWorkspaceFacts): boolean {
  return facts.checks.advisory.some((check) => check.state === "failed");
}

export function hasBlockingFindings(facts: AdaptiveWorkspaceFacts): boolean {
  return facts.findings.some((finding) => finding.severity === "blocking");
}

export function needsRecovery(facts: AdaptiveWorkspaceFacts): boolean {
  return (
    facts.delivery.recoveryState === "needs-recovery-decision" ||
    facts.delivery.certainty === "ambiguous"
  );
}

export function hasEvidence(facts: AdaptiveWorkspaceFacts): boolean {
  return facts.evidence.captured;
}

export function evidenceIsCurrent(facts: AdaptiveWorkspaceFacts): boolean {
  return facts.evidence.captured && facts.evidence.current && !facts.evidence.stale;
}

export function hasProductActivity(facts: AdaptiveWorkspaceFacts): boolean {
  return (
    facts.plan.approvalState !== "none" ||
    facts.run.state !== "none" ||
    facts.pipeline.state !== "none" ||
    changedFileCount(facts) > 0 ||
    facts.checks.required.length > 0 ||
    facts.checks.advisory.length > 0 ||
    facts.evidence.captured ||
    facts.questions.length > 0 ||
    facts.permissions.length > 0 ||
    facts.corrections.length > 0 ||
    facts.findings.length > 0 ||
    facts.conflicts.length > 0
  );
}

/**
 * Whether final acceptance is offered. Derived strictly from verified evidence
 * and gate state — never from agent claims, never from a recipe. Blocking
 * findings, failed required checks, conflicts, and stale evidence all prevent
 * an acceptance-ready presentation.
 */
export function acceptanceAllowed(facts: AdaptiveWorkspaceFacts): boolean {
  return (
    facts.run.state === "complete" &&
    facts.evidence.captured &&
    facts.evidence.current &&
    !facts.evidence.stale &&
    !hasBlockingFindings(facts) &&
    !hasFailedRequiredChecks(facts) &&
    facts.conflicts.length === 0 &&
    facts.acceptance.state !== "accepted"
  );
}

// ---------------------------------------------------------------------------
// Required next action. Deterministic, first-match-wins, and shown in the fixed
// safety frame so a recipe can never hide it.
// ---------------------------------------------------------------------------

export type NextActionKind =
  | "none"
  | "start-work"
  | "approve-plan"
  | "answer-question"
  | "grant-permission"
  | "decide-recovery"
  | "handle-dispatch-failure"
  | "fix-failed-check"
  | "resolve-conflict"
  | "address-blocking-finding"
  | "re-verify"
  | "review-change"
  | "accept-change"
  | "monitor"
  | "investigate-stall"
  | "decide-next"
  | "correction-review";

export interface RequiredNextAction {
  readonly kind: NextActionKind;
  readonly label: string;
}

interface NextActionRule {
  readonly kind: NextActionKind;
  readonly label: string;
  readonly test: (facts: AdaptiveWorkspaceFacts) => boolean;
}

const NEXT_ACTION_RULES: readonly NextActionRule[] = [
  {
    kind: "decide-recovery",
    label: "Decide how to resolve the ambiguous delivery",
    test: (facts) => facts.delivery.recoveryState === "needs-recovery-decision",
  },
  {
    kind: "decide-recovery",
    label: "Confirm or fail the ambiguous delivery",
    test: (facts) => facts.delivery.certainty === "ambiguous",
  },
  {
    kind: "handle-dispatch-failure",
    label: "Decide next steps after the dispatch failed",
    test: (facts) => facts.delivery.certainty === "known-failed",
  },
  {
    kind: "handle-dispatch-failure",
    label: "Confirm the rejection and decide next steps",
    test: (facts) => facts.delivery.certainty === "confirmed-rejected",
  },
  {
    kind: "approve-plan",
    label: "Approve or revise the plan",
    test: (facts) => facts.plan.approvalState === "awaiting-approval",
  },
  {
    kind: "answer-question",
    label: "Answer the agent's question",
    test: (facts) => facts.run.state === "blocked-on-question",
  },
  {
    kind: "grant-permission",
    label: "Grant or deny the pending permission",
    test: (facts) => facts.run.state === "blocked-on-permission",
  },
  {
    kind: "address-blocking-finding",
    label: "Address the blocking review finding",
    test: (facts) => hasBlockingFindings(facts),
  },
  {
    kind: "resolve-conflict",
    label: "Resolve the merge conflicts",
    test: (facts) => facts.conflicts.length > 0,
  },
  {
    kind: "fix-failed-check",
    label: "Fix the failed required check",
    test: (facts) => hasFailedRequiredChecks(facts),
  },
  {
    kind: "re-verify",
    label: "Re-verify against current evidence",
    test: (facts) =>
      hasProductActivity(facts) &&
      facts.evidence.captured &&
      (facts.evidence.stale || !facts.evidence.current),
  },
  {
    // A silent run must not read like a working one. The run state stays
    // `running` (the product cannot prove the provider stopped), but the
    // required action names the silence and points at stop/recovery.
    kind: "investigate-stall",
    label: "The run has gone silent — inspect or cancel it",
    test: (facts) => facts.run.state === "running" && facts.agentActivity.state === "stalled",
  },
  {
    kind: "monitor",
    label: "Monitor the running step",
    test: (facts) => facts.run.state === "running",
  },
  {
    kind: "monitor",
    label: "Monitor the dispatching step",
    test: (facts) => facts.run.state === "dispatching" || facts.run.state === "planned",
  },
  {
    kind: "handle-dispatch-failure",
    label: "Acknowledge the failed run",
    test: (facts) => facts.run.state === "failed",
  },
  {
    kind: "decide-next",
    label: "Decide what to do next",
    test: (facts) => facts.run.state === "cancelled",
  },
  {
    kind: "accept-change",
    label: "Accept the reviewed change",
    test: (facts) =>
      facts.run.state === "complete" &&
      evidenceIsCurrent(facts) &&
      !hasBlockingFindings(facts) &&
      !hasFailedRequiredChecks(facts) &&
      facts.conflicts.length === 0 &&
      facts.acceptance.state === "none",
  },
  {
    kind: "none",
    label: "The change has been accepted",
    test: (facts) => facts.acceptance.state === "accepted",
  },
  {
    kind: "decide-next",
    label: "Decide next steps after the rejection",
    test: (facts) => facts.acceptance.state === "rejected",
  },
  {
    // A completed run with no evidence yet has not been reviewed by Git; the
    // required action is to verify it, not to claim a review that never ran.
    kind: "re-verify",
    label: "Verify the completed run against Git",
    test: (facts) => facts.run.state === "complete" && !facts.evidence.captured,
  },
  {
    kind: "correction-review",
    label: "Review the correction run",
    test: (facts) => facts.corrections.length > 0 && facts.acceptance.state === "none",
  },
  {
    kind: "review-change",
    label: "Review the change",
    test: (facts) => changedFileCount(facts) > 0 && facts.acceptance.state === "none",
  },
  {
    kind: "start-work",
    label: "Start work on this project",
    test: () => true,
  },
];

export function requiredNextAction(facts: AdaptiveWorkspaceFacts): RequiredNextAction {
  for (const rule of NEXT_ACTION_RULES) {
    if (rule.test(facts)) return { kind: rule.kind, label: rule.label };
  }
  return { kind: "none", label: "Nothing requires your attention" };
}

// ---------------------------------------------------------------------------
// Deterministic source-state fingerprint. The same facts must always produce
// the same recipe, so the fingerprint is a canonical serialization of facts.
// ---------------------------------------------------------------------------

function canonicalSort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSort);
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .map((key) => [key, canonicalSort(record[key])] as const);
  }
  return value;
}

export function factsFingerprint(facts: AdaptiveWorkspaceFacts): string {
  return JSON.stringify(canonicalSort(facts));
}
