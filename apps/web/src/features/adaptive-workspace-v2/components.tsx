/**
 * Adaptive Workspace V2 — registered adaptive-region components.
 *
 * Every component draws exclusively from `AdaptiveWorkspaceFacts`; a block only
 * says which component appears and with what emphasis. Counts, statuses, and
 * labels are always derived from facts at render time, never copied from a
 * recipe, so a recipe cannot lie about a fact. Safety-critical actions
 * (approval, cancellation, recovery, acceptance) never live here — they are
 * rendered by the fixed safety frame in `AdaptiveWorkspaceSurface`.
 */

import { useState } from "react";
import type { ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import {
  evidenceIsCurrent,
  hasFailedRequiredChecks,
  requiredNextAction,
  type AdaptiveWorkspaceFacts,
} from "./facts";
import { ADAPTIVE_POLICY } from "./policies";
import { blockMeta, type RecipeBlock } from "./recipeSchema";

export interface AdaptiveCallbacks {
  readonly approvePlan: (projectId: string) => void;
  readonly rejectPlan: (projectId: string) => void;
  readonly cancel: () => void;
  readonly answerQuestion: (requestId: string, answer: string) => void;
  readonly grantPermission: (requestId: string, decision: string) => void;
  readonly decideRecovery: (decision: "resume" | "fail" | "complete" | "cancel") => void;
  readonly accept: () => void;
  readonly reject: () => void;
  readonly verify: () => void;
  readonly requestCorrection: () => void;
}

export interface BlockComponentProps {
  readonly facts: AdaptiveWorkspaceFacts;
  readonly block: RecipeBlock;
  readonly callbacks: AdaptiveCallbacks;
  /** True when the named async action is in flight and must not be re-submitted. */
  readonly isHeld: (key: string) => boolean;
}

export function Panel({
  title,
  children,
  className = "",
  aside,
}: {
  title: string;
  children: ReactNode;
  className?: string;
  aside?: ReactNode;
}) {
  return (
    <section className={`rounded-lg border border-border bg-card ${className}`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
        {aside}
      </header>
      <div className="px-3 py-2.5">{children}</div>
    </section>
  );
}

function MutedLabel({ text }: { text: string }) {
  return (
    <span className="font-mono text-[10px] tracking-tight text-muted-foreground/70">{text}</span>
  );
}

// ---------------------------------------------------------------------------
// next-action
// ---------------------------------------------------------------------------

export function NextActionBlock({ facts }: BlockComponentProps) {
  const next = requiredNextAction(facts);
  return (
    <Panel title="Required next action">
      <div className="flex items-center gap-2">
        <Badge variant={next.kind === "none" ? "outline" : "warning"}>{next.label}</Badge>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// recovery-decision
// ---------------------------------------------------------------------------

export function RecoveryDecisionBlock({ facts, callbacks, isHeld }: BlockComponentProps) {
  return (
    <Panel title="Recovery decision" aside={<Badge variant="warning">Unproven delivery</Badge>}>
      <p className="text-sm text-muted-foreground">
        Delivery of the dispatched step cannot be proven. Choose whether the message reached the
        provider. Nothing is resent automatically.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={isHeld("recovery-resume")}
          onClick={() => callbacks.decideRecovery("resume")}
        >
          Confirm delivery
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={isHeld("recovery-complete")}
          onClick={() => callbacks.decideRecovery("complete")}
        >
          Mark complete
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={isHeld("recovery-fail")}
          onClick={() => callbacks.decideRecovery("fail")}
        >
          Fail the run
        </Button>
        <Button
          size="sm"
          variant="destructive"
          disabled={isHeld("recovery-cancel")}
          onClick={() => callbacks.decideRecovery("cancel")}
        >
          Cancel
        </Button>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// plan-routing
// ---------------------------------------------------------------------------

export function PlanRoutingBlock({ facts }: BlockComponentProps) {
  const approvalLabel: Record<string, string> = {
    none: "No plan",
    "awaiting-approval": "Awaiting approval",
    approved: "Approved",
    rejected: "Rejected",
    revised: "Revised",
  };
  const approvalVariant =
    facts.plan.approvalState === "approved"
      ? "success"
      : facts.plan.approvalState === "awaiting-approval"
        ? "warning"
        : facts.plan.approvalState === "rejected"
          ? "destructive"
          : "outline";
  const risks = facts.plan.materialRisks;
  return (
    <Panel
      title="Plan and routing"
      aside={
        <Badge variant={approvalVariant}>
          {approvalLabel[facts.plan.approvalState] ?? facts.plan.approvalState}
        </Badge>
      }
    >
      {facts.identity.frameworkLabel || facts.identity.taskLabel ? (
        <p className="text-sm">
          {facts.identity.taskLabel ? <span>{facts.identity.taskLabel}</span> : null}
          {facts.identity.frameworkLabel ? (
            <span className="ml-1 text-muted-foreground">via {facts.identity.frameworkLabel}</span>
          ) : null}
        </p>
      ) : null}
      {risks.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {risks.map((risk) => (
            <li key={risk.code} className="flex items-start gap-2 text-xs">
              <Badge variant={facts.plan.riskLevel === "high" ? "destructive" : "warning"}>
                {risk.label}
              </Badge>
              <span className="text-muted-foreground">{risk.detail}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No material risks on the current plan.</p>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// pipeline-status
// ---------------------------------------------------------------------------

function stepTone(
  state: string,
): "default" | "success" | "warning" | "destructive" | "info" | "outline" {
  if (state === "completed") return "success";
  if (state === "failed" || state === "cancelled") return "destructive";
  if (state === "blocked") return "warning";
  if (state === "running") return "info";
  return "outline";
}

function stepLabel(state: string): string {
  return state.charAt(0).toUpperCase() + state.slice(1);
}

export function PipelineStatusBlock({ facts }: BlockComponentProps) {
  const steps = facts.pipeline.steps;
  return (
    <Panel
      title="Pipeline"
      aside={
        <Badge
          variant={
            facts.pipeline.state === "complete"
              ? "success"
              : facts.pipeline.state === "running"
                ? "info"
                : facts.pipeline.state === "blocked"
                  ? "warning"
                  : facts.pipeline.state === "failed"
                    ? "destructive"
                    : "outline"
          }
        >
          {stepLabel(facts.pipeline.state)}
        </Badge>
      }
    >
      {steps.length === 0 ? (
        <p className="text-xs text-muted-foreground">No pipeline steps yet.</p>
      ) : (
        <ol className="space-y-1">
          {steps.map((step) => (
            <li key={step.stepId} className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant={stepTone(step.state)}>{stepLabel(step.state)}</Badge>
              <span className="text-sm">{step.label}</span>
              <MutedLabel text={step.stepId} />
              {step.dependencies.length > 0 ? (
                <span className="text-muted-foreground/70">
                  after {step.dependencies.join(", ")}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// pending-questions
// ---------------------------------------------------------------------------

export function PendingQuestionsBlock({ facts, callbacks, isHeld }: BlockComponentProps) {
  return (
    <Panel
      title="Pending questions"
      aside={<Badge variant="warning">{facts.questions.length}</Badge>}
    >
      {facts.questions.length === 0 ? (
        <p className="text-xs text-muted-foreground">No pending questions.</p>
      ) : (
        <ul className="space-y-2">
          {facts.questions.map((question) => (
            <li
              key={question.requestId}
              className="rounded border border-warning/30 bg-warning/5 p-2"
            >
              <p className="text-sm">{question.prompt}</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {(question.options.length > 0 ? question.options : ["yes", "no"]).map((option) => (
                  <Button
                    key={option}
                    size="micro"
                    variant="outline"
                    disabled={isHeld("answer-question")}
                    onClick={() => callbacks.answerQuestion(question.requestId, option)}
                  >
                    {option}
                  </Button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// pending-permissions
// ---------------------------------------------------------------------------

export function PendingPermissionsBlock({ facts, callbacks, isHeld }: BlockComponentProps) {
  return (
    <Panel
      title="Pending permissions"
      aside={<Badge variant="warning">{facts.permissions.length}</Badge>}
    >
      {facts.permissions.length === 0 ? (
        <p className="text-xs text-muted-foreground">No pending permissions.</p>
      ) : (
        <ul className="space-y-2">
          {facts.permissions.map((permission) => (
            <li
              key={permission.requestId}
              className="rounded border border-warning/30 bg-warning/5 p-2"
            >
              <p className="text-sm">{permission.prompt}</p>
              <div className="mt-1.5 flex gap-1.5">
                <Button
                  size="micro"
                  disabled={isHeld("grant-permission")}
                  onClick={() => callbacks.grantPermission(permission.requestId, "accept")}
                >
                  Allow
                </Button>
                <Button
                  size="micro"
                  variant="outline"
                  disabled={isHeld("grant-permission")}
                  onClick={() => callbacks.grantPermission(permission.requestId, "deny")}
                >
                  Deny
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// verification-freshness
// ---------------------------------------------------------------------------

export function VerificationFreshnessBlock({ facts }: BlockComponentProps) {
  const current = evidenceIsCurrent(facts);
  return (
    <Panel
      title="Evidence freshness"
      aside={
        <Badge variant={current ? "success" : facts.evidence.stale ? "destructive" : "warning"}>
          {current ? "Current" : facts.evidence.stale ? "Stale" : "Missing"}
        </Badge>
      }
    >
      <p className="text-xs text-muted-foreground">
        {current
          ? `Evidence matches the current working tree (${facts.evidence.fingerprint.slice(0, 10)}…).`
          : facts.evidence.stale
            ? `Evidence was captured for a different working tree. Nothing below reflects the current state until it is re-verified.`
            : `No verification evidence has been captured for this change yet.`}
      </p>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// conflicts
// ---------------------------------------------------------------------------

export function ConflictsBlock({ facts }: BlockComponentProps) {
  return (
    <Panel title="Conflicts" aside={<Badge variant="destructive">{facts.conflicts.length}</Badge>}>
      {facts.conflicts.length === 0 ? (
        <p className="text-xs text-muted-foreground">No unresolved conflicts.</p>
      ) : (
        <ul className="space-y-1">
          {facts.conflicts.map((conflict) => (
            <li key={conflict.path} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono text-[11px]">{conflict.path}</span>
              <span className="text-muted-foreground">{conflict.message}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// required-checks / advisory-checks
// ---------------------------------------------------------------------------

function CheckBadge({ state }: { state: string }) {
  const variant =
    state === "passed"
      ? "success"
      : state === "failed"
        ? "destructive"
        : state === "running"
          ? "info"
          : state === "stale"
            ? "warning"
            : "outline";
  return <Badge variant={variant}>{state.charAt(0).toUpperCase() + state.slice(1)}</Badge>;
}

export function RequiredChecksBlock({ facts }: BlockComponentProps) {
  const checks = facts.checks.required;
  return (
    <Panel
      title="Required checks"
      aside={
        <Badge variant={hasFailedRequiredChecks(facts) ? "destructive" : "outline"}>
          {checks.length}
        </Badge>
      }
    >
      {checks.length === 0 ? (
        <p className="text-xs text-muted-foreground">No required checks configured.</p>
      ) : (
        <ul className="space-y-1">
          {checks.map((check) => (
            <li key={check.checkId} className="flex flex-wrap items-center gap-2 text-xs">
              <CheckBadge state={check.state} />
              <span className="text-sm">{check.label}</span>
              <MutedLabel text={check.checkId} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function AdvisoryChecksBlock({ facts }: BlockComponentProps) {
  const checks = facts.checks.advisory;
  return (
    <Panel title="Advisory checks" aside={<Badge variant="outline">{checks.length}</Badge>}>
      {checks.length === 0 ? (
        <p className="text-xs text-muted-foreground">No advisory checks configured.</p>
      ) : (
        <ul className="space-y-1">
          {checks.map((check) => (
            <li key={check.checkId} className="flex flex-wrap items-center gap-2 text-xs">
              <CheckBadge state={check.state} />
              <span className="text-sm">{check.label}</span>
              <MutedLabel text={check.checkId} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// review-findings
// ---------------------------------------------------------------------------

export function ReviewFindingsBlock({ facts }: BlockComponentProps) {
  return (
    <Panel title="Review findings" aside={<Badge variant="outline">{facts.findings.length}</Badge>}>
      {facts.findings.length === 0 ? (
        <p className="text-xs text-muted-foreground">No review findings.</p>
      ) : (
        <ul className="space-y-1">
          {facts.findings.map((finding) => (
            <li key={finding.id} className="flex flex-wrap items-start gap-2 text-xs">
              <Badge
                variant={
                  finding.severity === "blocking"
                    ? "destructive"
                    : finding.severity === "warning"
                      ? "warning"
                      : "outline"
                }
              >
                {finding.severity}
              </Badge>
              <span className="text-sm">{finding.summary}</span>
              {finding.path ? <MutedLabel text={finding.path} /> : null}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// focused-diff — exactly one file at a time.
// ---------------------------------------------------------------------------

/** Pure navigation reducer for the focused-diff index (clamped, not wrapping). */
export function focusedDiffIndex(current: number, delta: 1 | -1, fileCount: number): number {
  if (fileCount <= 1) return 0;
  const next = current + delta;
  if (next < 0) return 0;
  if (next >= fileCount) return fileCount - 1;
  return next;
}

export function FocusedDiffBlock({ facts }: BlockComponentProps) {
  const files = facts.change.files;
  const [index, setIndex] = useState(0);
  const clamped = files.length === 0 ? 0 : Math.min(index, files.length - 1);
  const current = files[clamped];

  if (!current) {
    return (
      <Panel title="Focused diff">
        <p className="text-xs text-muted-foreground">No changed files to read.</p>
      </Panel>
    );
  }

  return (
    <Panel
      title="Focused diff"
      aside={
        <MutedLabel
          text={`${clamped + 1} of ${files.length} · ${files.length} file${files.length === 1 ? "" : "s"}`}
        />
      }
    >
      <div
        role="region"
        aria-label={`Changed file ${clamped + 1} of ${files.length}`}
        tabIndex={0}
        className="rounded border border-border p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
            event.preventDefault();
            setIndex((currentIndex) => focusedDiffIndex(currentIndex, -1, files.length));
          } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
            event.preventDefault();
            setIndex((currentIndex) => focusedDiffIndex(currentIndex, 1, files.length));
          }
        }}
      >
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="outline">{current.status}</Badge>
          <span className="font-mono text-[11px]">{current.path}</span>
          {current.reviewed ? <Badge variant="success">Reviewed</Badge> : null}
        </div>
        <p className="mt-1 font-mono text-[10px] text-muted-foreground/70">
          patch {current.patchHash.slice(0, 10)}… · +{current.additions} −{current.deletions}
        </p>
      </div>
      <div className="mt-2 flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={clamped === 0}
          onClick={() =>
            setIndex((currentIndex) => focusedDiffIndex(currentIndex, -1, files.length))
          }
        >
          Previous file
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={clamped === files.length - 1}
          onClick={() =>
            setIndex((currentIndex) => focusedDiffIndex(currentIndex, 1, files.length))
          }
        >
          Next file
        </Button>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// large-change-map — a bounded area rollup, never 500 file rows.
// ---------------------------------------------------------------------------

export function LargeChangeMapBlock({ facts }: BlockComponentProps) {
  const files = facts.change.files;
  const areas = new Map<string, { files: number; additions: number; deletions: number }>();
  for (const file of files) {
    const area = file.path.split("/")[0] ?? file.path;
    const entry = areas.get(area) ?? { files: 0, additions: 0, deletions: 0 };
    entry.files += 1;
    entry.additions += file.additions;
    entry.deletions += file.deletions;
    areas.set(area, entry);
  }
  const ranked = [...areas.entries()]
    .sort((a, b) => b[1].files - a[1].files)
    .slice(0, ADAPTIVE_POLICY.change.maxMappedAreas);
  return (
    <Panel
      title="Change map"
      aside={<MutedLabel text={`${files.length} files across ${areas.size} areas`} />}
    >
      {ranked.length === 0 ? (
        <p className="text-xs text-muted-foreground">No changed files.</p>
      ) : (
        <ul className="space-y-1">
          {ranked.map(([area, entry]) => (
            <li key={area} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="w-40 truncate font-mono text-[11px]">{area}</span>
              <Badge variant="outline">{entry.files} files</Badge>
              <span className="font-mono text-[10px] text-success">+{entry.additions}</span>
              <span className="font-mono text-[10px] text-destructive">−{entry.deletions}</span>
            </li>
          ))}
        </ul>
      )}
      {areas.size > ranked.length ? (
        <p className="mt-2 text-[10px] text-muted-foreground/70">
          {areas.size - ranked.length} further areas not shown.
        </p>
      ) : null}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// agent-activity — always advisory, clearly separated from evidence.
// ---------------------------------------------------------------------------

export function AgentActivityBlock({ facts }: BlockComponentProps) {
  const state = facts.agentActivity.state;
  return (
    <Panel
      title="Agent activity"
      aside={<Badge variant={state === "stalled" ? "warning" : "outline"}>{state}</Badge>}
    >
      {state === "stalled" ? (
        <p className="mb-2 rounded border border-warning/30 bg-warning/5 p-2 text-xs">
          No output has been received recently. The run looks active but may be silent; the status
          frame offers cancel, and the Run tab offers a guarded force-terminate. Nothing is resent
          automatically.
        </p>
      ) : state === "unknown" ? (
        <p className="mb-2 text-xs text-muted-foreground">
          Activity is unknown: the transcript could not be read. Do not treat this as progress.
        </p>
      ) : state === "none" ? (
        <p className="mb-2 text-xs text-muted-foreground">No agent is working here yet.</p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Advisory. A transcript reports what an agent said it did; only Git and verified evidence say
        what changed.
      </p>
      {facts.agentActivity.claims.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {facts.agentActivity.claims.map((claim, index) => (
            <li key={index} className="text-xs">
              <span className="font-medium">{claim.agent}</span>:{" "}
              <span className="text-muted-foreground">{claim.claim}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// correction-status
// ---------------------------------------------------------------------------

export function CorrectionStatusBlock({ facts }: BlockComponentProps) {
  return (
    <Panel
      title="Correction status"
      aside={<Badge variant="outline">{facts.corrections.length}</Badge>}
    >
      {facts.corrections.length === 0 ? (
        <p className="text-xs text-muted-foreground">No correction runs.</p>
      ) : (
        <ul className="space-y-1">
          {facts.corrections.map((correction) => (
            <li key={correction.runId} className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="info">{stepLabel(correction.state)}</Badge>
              <span className="text-sm">{correction.label}</span>
              <MutedLabel text={correction.runId} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// acceptance-history
// ---------------------------------------------------------------------------

export function AcceptanceHistoryBlock({ facts }: BlockComponentProps) {
  const history = facts.acceptance.history;
  return (
    <Panel
      title="Acceptance history"
      aside={
        <Badge
          variant={
            facts.acceptance.state === "accepted"
              ? "success"
              : facts.acceptance.state === "rejected"
                ? "destructive"
                : "outline"
          }
        >
          {facts.acceptance.state}
        </Badge>
      }
    >
      {history.length === 0 ? (
        <p className="text-xs text-muted-foreground">No acceptance decisions recorded yet.</p>
      ) : (
        <ul className="space-y-1">
          {history.map((record, index) => (
            <li key={index} className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant={record.accepted ? "success" : "destructive"}>
                {record.accepted ? "Accepted" : "Rejected"}
              </Badge>
              <span className="text-muted-foreground">{record.at}</span>
              <span className="text-sm">{record.note}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Registry: block id -> trusted component.
// ---------------------------------------------------------------------------

export type AdaptiveBlockComponent = (props: BlockComponentProps) => ReactNode;

export const ADAPTIVE_BLOCK_COMPONENTS: Readonly<Record<string, AdaptiveBlockComponent>> = {
  "next-action": NextActionBlock,
  "recovery-decision": RecoveryDecisionBlock,
  "plan-routing": PlanRoutingBlock,
  "pipeline-status": PipelineStatusBlock,
  "pending-questions": PendingQuestionsBlock,
  "pending-permissions": PendingPermissionsBlock,
  "verification-freshness": VerificationFreshnessBlock,
  conflicts: ConflictsBlock,
  "required-checks": RequiredChecksBlock,
  "advisory-checks": AdvisoryChecksBlock,
  "review-findings": ReviewFindingsBlock,
  "focused-diff": FocusedDiffBlock,
  "large-change-map": LargeChangeMapBlock,
  "agent-activity": AgentActivityBlock,
  "correction-status": CorrectionStatusBlock,
  "acceptance-history": AcceptanceHistoryBlock,
};

export function registeredBlockLabel(blockId: string): string {
  return blockMeta(blockId as Parameters<typeof blockMeta>[0]).label;
}
