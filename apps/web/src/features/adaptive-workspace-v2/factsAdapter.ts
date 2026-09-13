/**
 * Adaptive Workspace V2 — real product facts adapter.
 *
 * This is the single boundary where the product HTTP wire types from
 * `apps/web/src/features/workspace/productApi.ts` are mapped into the
 * provider-neutral `AdaptiveWorkspaceFacts`. The adaptive policy and recipe
 * engine (`facts.ts`, `recipeSchema.ts`, `policies.ts`, `generateRecipe.ts`,
 * `operatorControls.ts`, `evaluateCandidate.ts`) never import wire types; they
 * only ever see facts, so a recipe can rearrange blocks but can never assert a
 * fact. Approval, cancellation, recovery, and final-acceptance controls are
 * derived here into `facts.actions` and stay in the fixed safety frame.
 *
 * The mapping is pure data transformation: it performs no provider call, and
 * plan preview never contacts a provider.
 */

import type { AdaptiveWorkspaceFacts, CheckState, FindingSeverity, RunState } from "./facts";
import type {
  AcceptanceGateWire,
  PipelineStatusWire,
  PlanWire,
  ProjectInfoWire,
  ProjectOverviewWire,
  RunSummaryWire,
  VerificationEvidenceWire,
} from "../workspace/productApi";

export interface FactsAdapter {
  /** Maps the product wire picture into normalized facts. Input is unknown by design. */
  readonly toFacts: (wire: unknown) => AdaptiveWorkspaceFacts;
  /** Human label for the wire shape this adapter understands. */
  readonly wireLabel: string;
}

/** The bundle of authenticated product wire data the workspace has loaded. */
export interface AdaptiveWorkspaceWireBundle {
  readonly project: ProjectInfoWire | null;
  readonly worktree: ProjectOverviewWire["worktrees"][number] | null;
  readonly run: ProjectOverviewWire["runs"][number] | null;
  readonly runDetail: RunSummaryWire | null;
  readonly plan: PlanWire | null;
  readonly pipeline: PipelineStatusWire | null;
  readonly evidence: VerificationEvidenceWire | null;
  readonly gate: AcceptanceGateWire | null;
  /** Human step labels keyed by step id, from the draft plan when available. */
  readonly stepLabels: Readonly<Record<string, string>>;
  /** Human labels for the pinned provider/model, from the live catalogue. */
  readonly providerLabel: string;
  readonly modelLabel: string;
  /** Optional human task label (e.g. the framework plan objective). */
  readonly taskLabel: string;
  readonly frameworkLabel: string;
}

const EMPTY_STEP_LABELS: Readonly<Record<string, string>> = {};

// ---------------------------------------------------------------------------
// Small deterministic mappings.
// ---------------------------------------------------------------------------

function basename(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

function approvalState(wire: string | undefined): AdaptiveWorkspaceFacts["plan"]["approvalState"] {
  switch (wire) {
    case "awaiting-approval":
    case "awaiting_approval":
      return "awaiting-approval";
    case "approved":
      return "approved";
    case "rejected":
      return "rejected";
    case "revised":
      return "revised";
    default:
      return "none";
  }
}

function pipelineState(wire: string | undefined): AdaptiveWorkspaceFacts["pipeline"]["state"] {
  switch (wire) {
    case "planned":
    case "awaiting-approval":
    case "running":
    case "blocked":
    case "cancelled":
    case "failed":
    case "complete":
      return wire;
    default:
      return "none";
  }
}

function stepState(
  state: string,
  runState: string | undefined,
): AdaptiveWorkspaceFacts["pipeline"]["steps"][number]["state"] {
  const effective = runState ?? state;
  switch (effective) {
    case "completed":
    case "complete":
      return "completed";
    case "running":
    case "in-flight":
    case "accepted":
    case "dispatching":
      return "running";
    case "blocked":
    case "blocked-on-question":
    case "blocked-on-permission":
    case "needs-recovery-decision":
      return "blocked";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "pending";
  }
}

function runState(wire: string | undefined): RunState {
  switch (wire) {
    case "prepared":
    case "accepted":
    case "dispatching":
      return "dispatching";
    case "running":
      return "running";
    case "blocked-on-question":
      return "blocked-on-question";
    case "blocked-on-permission":
      return "blocked-on-permission";
    case "needs-recovery-decision":
      return "needs-recovery-decision";
    case "completed":
    case "complete":
      return "complete";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "none";
  }
}

function checkState(wire: string): CheckState {
  switch (wire) {
    case "missing":
    case "running":
    case "passed":
    case "failed":
    case "stale":
      return wire;
    default:
      return "missing";
  }
}

function findingSeverity(wire: string): FindingSeverity {
  switch (wire) {
    case "blocking":
      return "blocking";
    case "warning":
      return "warning";
    default:
      return "info";
  }
}

// ---------------------------------------------------------------------------
// Real mapping.
// ---------------------------------------------------------------------------

export function toAdaptiveWorkspaceFacts(
  bundle: AdaptiveWorkspaceWireBundle,
): AdaptiveWorkspaceFacts {
  const run = bundle.run;
  const runDetail = bundle.runDetail;
  const plan = bundle.plan;
  const evidence = bundle.evidence;
  const pipeline = bundle.pipeline;
  const project = bundle.project;
  const worktree = bundle.worktree;

  const effectiveRunState = runState(runDetail?.run.state ?? run?.state);
  const approval = approvalState(plan?.approval.state ?? pipeline?.approvalState);
  const needsRecovery = effectiveRunState === "needs-recovery-decision";

  // Delivery certainty: only what the durable run state actually proves.
  // `needs-recovery-decision` is ambiguous; a terminal failure with a
  // confirmed-rejection detail is provably rejected; otherwise a failed run is
  // a known pre-delivery failure; anything else is confirmed delivery.
  let certainty: AdaptiveWorkspaceFacts["delivery"]["certainty"] = "confirmed";
  if (needsRecovery) certainty = "ambiguous";
  else if (effectiveRunState === "failed") {
    const detail = (runDetail?.run.errorDetail ?? run?.errorDetail ?? "").toLowerCase();
    certainty =
      detail.includes("not accepted") || detail.includes("rejected")
        ? "confirmed-rejected"
        : "known-failed";
  }

  const worktreePath = runDetail?.run.worktreePath ?? worktree?.worktreePath ?? "";
  const evidenceCaptured = evidence !== null;
  const evidenceStale = run?.evidenceStale === true;

  const stepLabels = bundle.stepLabels ?? EMPTY_STEP_LABELS;
  const pipelineSteps = (pipeline?.steps ?? []).map((step) => ({
    stepId: step.stepId,
    label: stepLabels[step.stepId] ?? step.stepId,
    state: stepState(step.state, step.runState),
    dependencies: step.dependencies,
  }));

  const questions = questionsFromEvents(runDetail);
  const permissions = permissionsFromEvents(runDetail);

  return {
    factsSchemaVersion: 1,
    identity: {
      projectId: project?.projectId ?? "",
      projectLabel: project ? basename(project.workspaceRoot) : "",
      worktreePath,
      worktreeLabel: basename(worktreePath),
      branch: worktree?.branch ?? "",
      baseRef: evidence?.baseRef ?? "",
      taskLabel: bundle.taskLabel,
      frameworkLabel: bundle.frameworkLabel,
      providerLabel: bundle.providerLabel,
      modelLabel: bundle.modelLabel,
      runLabel: runDetail?.run.stepId ?? run?.stepId ?? "",
    },
    plan: {
      approvalState: approval,
      riskLevel: "low",
      materialRisks: (plan?.risks ?? []).map((risk) => ({
        code: risk.risk,
        label: risk.risk,
        detail: risk.mitigation ?? "",
      })),
    },
    pipeline: {
      state: pipelineState(pipeline?.state),
      steps: pipelineSteps,
    },
    run: {
      state: effectiveRunState,
      message: runDetail?.run.message ?? "",
      errorDetail: runDetail?.run.errorDetail ?? run?.errorDetail ?? "",
    },
    delivery: {
      certainty,
      recoveryState: needsRecovery ? "needs-recovery-decision" : "none",
    },
    questions,
    permissions,
    change: {
      files: (evidence?.changedFiles ?? []).map((path) => ({
        path,
        patchHash: "",
        reviewed: false,
        status: "modified",
        additions: 0,
        deletions: 0,
      })),
      sensitivePaths: [],
      generatedFiles: [],
    },
    evidence: {
      captured: evidenceCaptured,
      current: evidenceCaptured && !evidenceStale,
      stale: evidenceCaptured && evidenceStale,
      fingerprint: evidence?.diffFingerprint ?? "",
      capturedAt: evidence?.capturedAt ?? "",
    },
    checks: {
      required: (evidence?.trustedCheckResults ?? []).map((result) => ({
        checkId: result.checkId,
        label: result.checkId,
        state: checkState(result.status),
      })),
      advisory: [],
    },
    conflicts: evidence?.conflicts ?? [],
    findings: (evidence?.reviewFindings ?? []).map((finding) => ({
      id: finding.id,
      severity: findingSeverity(finding.severity),
      summary: finding.summary,
      path: finding.path ?? "",
    })),
    agentActivity: {
      state: "none",
      claims: [],
    },
    acceptance: {
      state: run?.accepted === true ? "accepted" : run?.decidedAt ? "rejected" : "none",
      history: run?.decidedAt
        ? [
            {
              at: run.decidedAt,
              accepted: run.accepted === true,
              note: run.accepted === true ? "Accepted by the operator" : "Rejected by the operator",
            },
          ]
        : [],
    },
    corrections: [],
    actions: {
      approvePlan: approval === "awaiting-approval",
      cancel:
        effectiveRunState !== "none" &&
        effectiveRunState !== "complete" &&
        effectiveRunState !== "failed" &&
        effectiveRunState !== "cancelled",
      requestRecovery: needsRecovery,
      accept: bundle.gate?.allowed === true,
    },
  };
}

function questionsFromEvents(
  runDetail: RunSummaryWire | null,
): AdaptiveWorkspaceFacts["questions"] {
  if (!runDetail) return [];
  const questions: Array<AdaptiveWorkspaceFacts["questions"][number]> = [];
  for (const event of runDetail.events) {
    if (event.kind !== "question") continue;
    const requestId = event.requestId;
    const list = event.questions;
    if (list.length === 1) {
      questions.push({
        requestId,
        prompt: list[0]!.prompt,
        options: (list[0]!.options ?? []).map((option) => option.value),
      });
    } else if (list.length > 1) {
      for (const question of list) {
        questions.push({
          requestId: `${requestId}::${question.id}`,
          prompt: question.prompt,
          options: (question.options ?? []).map((option) => option.value),
        });
      }
    } else {
      questions.push({ requestId, prompt: event.prompt, options: [] });
    }
  }
  return questions;
}

function permissionsFromEvents(
  runDetail: RunSummaryWire | null,
): AdaptiveWorkspaceFacts["permissions"] {
  if (!runDetail) return [];
  const permissions: Array<AdaptiveWorkspaceFacts["permissions"][number]> = [];
  for (const event of runDetail.events) {
    if (event.kind !== "permission-request") continue;
    permissions.push({ requestId: event.requestId, prompt: event.permission });
  }
  return permissions;
}

export const productFactsAdapter: FactsAdapter = {
  wireLabel: "product-api",
  toFacts: (wire) => toAdaptiveWorkspaceFacts(wire as AdaptiveWorkspaceWireBundle),
};
