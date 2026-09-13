/**
 * Workspace panels: the specialized tab sections of `/workspace`.
 *
 * Extracted from `WorkspacePage` so the page stays composition — the adaptive
 * surface is the principal work/review surface, and these panels keep their
 * focused roles (command, plan preview, run, verify, projects) without turning
 * the page into a monolith.
 */

import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Separator } from "~/components/ui/separator";

import type {
  AcceptanceGateWire,
  DiffResultWire,
  PipelineStatusWire,
  ProjectInfoWire,
  ProjectOverviewWire,
  ReviewDetailWire,
  RunSummaryWire,
} from "./productApi";

export interface PlanStepWire {
  readonly id: string;
  readonly objective: string;
  readonly roles: ReadonlyArray<string>;
  readonly dependencies: ReadonlyArray<string>;
  readonly target: {
    readonly providerInstanceId: string;
    readonly providerModelId: string;
    readonly agentProfile: string;
  };
  readonly requiredChecks?: ReadonlyArray<string> | undefined;
}

export interface DraftPlanWire {
  readonly planId: string;
  readonly objective: string;
  readonly approval: { readonly state: string };
  readonly steps: ReadonlyArray<PlanStepWire>;
}

const stateLabel: Record<string, string> = {
  draft: "Draft",
  awaiting_approval: "Awaiting approval",
  "awaiting-approval": "Awaiting approval",
  needs_input: "Needs your input",
  "needs-input": "Needs your input",
  drafting: "Drafting",
  approved: "Approved",
  revised: "Revised",
  dispatching: "Dispatching",
  accepted: "Accepted",
  running: "Running",
  "blocked-on-question": "Waiting on you",
  "blocked-on-permission": "Waiting on permission",
  "needs-recovery-decision": "Needs a decision",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  planned: "Planned",
  complete: "Complete",
  "in-flight": "In flight",
  pending: "Waiting on dependency",
  blocked: "Blocked",
};

function stateTone(state: string): "default" | "success" | "warning" | "destructive" | "info" {
  if (state === "completed" || state === "approved" || state === "complete") return "success";
  if (
    state === "running" ||
    state === "accepted" ||
    state === "dispatching" ||
    state === "in-flight" ||
    state === "planned"
  ) {
    return "info";
  }
  if (
    state === "blocked-on-question" ||
    state === "blocked-on-permission" ||
    state === "blocked" ||
    state === "needs-input" ||
    state === "needs-recovery-decision" ||
    state === "awaiting-approval" ||
    state === "awaiting_approval"
  ) {
    return "warning";
  }
  if (state === "failed" || state === "cancelled") return "destructive";
  return "default";
}

const stateText = (state: string): string => stateLabel[state] ?? state;

export interface PlanPreviewProps {
  readonly plan: DraftPlanWire;
  readonly busy: boolean;
  readonly onApprove: (planId: string) => void;
  readonly onReject: (planId: string) => void;
  readonly onRevise: () => void;
}

export function PlanPreview({ plan, busy, onApprove, onReject, onRevise }: PlanPreviewProps) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{plan.objective}</h2>
        <Badge variant={stateTone(plan.approval.state)}>{stateText(plan.approval.state)}</Badge>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Plan {plan.planId} — exact models are pinned; nothing runs before approval.
      </p>
      <Separator className="my-3" />
      <ol className="space-y-3">
        {plan.steps.map((step) => (
          <li key={step.id} className="rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">{step.id}</span>
              <Badge variant="secondary">{step.roles[0]}</Badge>
              <Badge variant="outline">
                {step.target.providerInstanceId}/{step.target.providerModelId}
              </Badge>
            </div>
            <div className="mt-1 text-sm">{step.objective}</div>
            {step.dependencies.length > 0 ? (
              <div className="mt-1 text-xs text-muted-foreground">
                Depends on: {step.dependencies.join(", ")}
              </div>
            ) : null}
            {step.requiredChecks && step.requiredChecks.length > 0 ? (
              <div className="mt-1 text-xs text-muted-foreground">
                Required checks: {step.requiredChecks.join(", ")}
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          disabled={busy || plan.approval.state === "approved"}
          onClick={() => onApprove(plan.planId)}
        >
          Approve plan
        </Button>
        <Button
          variant="outline"
          disabled={busy || plan.approval.state === "approved"}
          onClick={() => onReject(plan.planId)}
        >
          Reject
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onRevise}>
          Ask the coordinator to revise
        </Button>
      </div>
    </div>
  );
}

export interface RunPanelProps {
  readonly run: RunSummaryWire | null;
  readonly onAnswer: (kind: "question" | "permission", requestId: string, answer: unknown) => void;
  readonly onCancel: (planId: string, stepId: string) => void;
  readonly onRecover: (
    planId: string,
    stepId: string,
    decision: "resume" | "fail" | "complete" | "cancel",
    reason: string,
  ) => void;
}

export interface PipelinePanelProps {
  readonly plan: DraftPlanWire;
  readonly pipeline: PipelineStatusWire | null;
  readonly busy: boolean;
  readonly onResume: (planId: string) => void;
  readonly onCancel: (planId: string) => void;
}

export interface ProjectsPanelProps {
  readonly projects: ReadonlyArray<ProjectInfoWire>;
  readonly selectedProjectId: string;
  readonly overview: ProjectOverviewWire | null;
  readonly busy: boolean;
  readonly onSelectProject: (projectId: string) => void;
  readonly onArchive: (worktreePath: string, archived: boolean) => void;
}

const attentionKindLabel: Record<string, string> = {
  "awaiting-approval": "Plan awaiting approval",
  "blocked-on-question": "Waiting on a question",
  "blocked-on-permission": "Waiting on permission",
  "needs-recovery-decision": "Needs a recovery decision",
  "stale-evidence": "Evidence is stale",
  "acceptance-blocked": "Completed but not accepted",
  failed: "Run failed",
};

export function ProjectsPanel({
  projects,
  selectedProjectId,
  overview,
  busy,
  onSelectProject,
  onArchive,
}: ProjectsPanelProps) {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(14rem,20rem)_1fr]" aria-live="polite">
      <nav aria-label="Projects" className="rounded-lg border border-border bg-card p-3">
        <h2 className="px-2 pb-2 text-sm font-semibold">Projects</h2>
        {projects.length === 0 ? (
          <p className="px-2 text-sm text-muted-foreground">
            No projects registered yet. Create one in the host.
          </p>
        ) : (
          <ul className="space-y-1">
            {projects.map((project) => (
              <li key={project.projectId}>
                <button
                  className={`w-full rounded-md px-2 py-1.5 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    project.projectId === selectedProjectId
                      ? "bg-accent text-accent-foreground"
                      : "text-foreground hover:bg-muted"
                  }`}
                  onClick={() => onSelectProject(project.projectId)}
                  aria-current={project.projectId === selectedProjectId ? "page" : undefined}
                >
                  <span className="block truncate font-medium">{project.workspaceRoot}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {project.projectId}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </nav>

      <div className="space-y-4">
        {busy && !overview ? (
          <p className="text-sm text-muted-foreground">Loading project…</p>
        ) : overview ? (
          <>
            <section aria-label="Attention" className="rounded-lg border border-border bg-card p-4">
              <h3 className="text-sm font-medium">Needs attention</h3>
              {overview.attention.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">Nothing needs your attention.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {overview.attention.map((item, index) => (
                    <li
                      key={index}
                      className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-sm"
                    >
                      <Badge variant="warning">{attentionKindLabel[item.kind] ?? item.kind}</Badge>
                      <span className="font-mono text-xs text-muted-foreground">{item.planId}</span>
                      {item.stepId ? (
                        <span className="font-mono text-xs text-muted-foreground">
                          {item.stepId}
                        </span>
                      ) : null}
                      {item.detail ? (
                        <span className="text-xs text-muted-foreground">{item.detail}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-label="Worktrees" className="rounded-lg border border-border bg-card p-4">
              <h3 className="text-sm font-medium">Worktrees</h3>
              {overview.worktrees.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  No worktrees in this repository.
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {overview.worktrees.map((worktree) => (
                    <li key={worktree.worktreePath} className="rounded-lg border border-border p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs text-muted-foreground">
                          {worktree.worktreePath}
                        </span>
                        {worktree.branch ? (
                          <Badge variant="outline">{worktree.branch}</Badge>
                        ) : null}
                        <Badge variant="outline">{worktree.head}</Badge>
                        {worktree.dirty ? (
                          <Badge variant="warning">{worktree.dirtyCount} changed</Badge>
                        ) : (
                          <Badge variant="outline">clean</Badge>
                        )}
                        {worktree.ahead > 0 || worktree.behind > 0 ? (
                          <Badge variant="outline">
                            ahead {worktree.ahead} / behind {worktree.behind}
                          </Badge>
                        ) : null}
                        {worktree.archived ? <Badge variant="secondary">archived</Badge> : null}
                        <div className="ml-auto">
                          <Button
                            size="sm"
                            variant={worktree.archived ? "secondary" : "outline"}
                            disabled={busy}
                            onClick={() => onArchive(worktree.worktreePath, !worktree.archived)}
                          >
                            {worktree.archived ? "Restore" : "Archive"}
                          </Button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-label="Runs" className="rounded-lg border border-border bg-card p-4">
              <h3 className="text-sm font-medium">Runs</h3>
              {overview.runs.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  No runs have touched this project yet.
                </p>
              ) : (
                <ul className="mt-2 space-y-1">
                  {overview.runs.map((run, index) => (
                    <li key={index} className="flex flex-wrap items-center gap-2 text-sm">
                      <Badge variant={stateTone(run.state)}>{stateText(run.state)}</Badge>
                      <span className="font-mono text-xs text-muted-foreground">{run.planId}</span>
                      <span className="font-mono text-xs text-muted-foreground">{run.stepId}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {run.providerInstanceId}/{run.providerModelId}
                      </span>
                      {run.evidenceStale === true ? (
                        <Badge variant="warning">stale evidence</Badge>
                      ) : null}
                      {run.accepted === true ? <Badge variant="success">accepted</Badge> : null}
                      {run.errorDetail ? (
                        <span className="text-xs text-destructive">{run.errorDetail}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Select a project to see its worktrees.</p>
        )}
      </div>
    </div>
  );
}

export function PipelinePanel({ plan, pipeline, busy, onResume, onCancel }: PipelinePanelProps) {
  return (
    <div className="mt-4 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">Pipeline</h3>
        {pipeline ? (
          <Badge variant={stateTone(pipeline.state)}>{stateText(pipeline.state)}</Badge>
        ) : (
          <Badge variant={stateTone(plan.approval.state)}>{stateText(plan.approval.state)}</Badge>
        )}
      </div>
      <div className="mt-3 space-y-2">
        {plan.steps.map((step) => {
          const stepStatus = pipeline?.steps.find((entry) => entry.stepId === step.id);
          const status =
            stepStatus?.state ?? (plan.approval.state === "approved" ? "pending" : "blocked");
          return (
            <div
              key={step.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3"
            >
              <span className="font-mono text-xs text-muted-foreground">{step.id}</span>
              <span className="text-sm">{step.objective}</span>
              <Badge variant={stateTone(status)}>{stateText(status)}</Badge>
              {stepStatus?.worktreePath ? (
                <span className="font-mono text-xs text-muted-foreground">
                  {stepStatus.worktreePath}
                </span>
              ) : null}
              {stepStatus?.errorDetail ? (
                <span className="text-xs text-destructive">{stepStatus.errorDetail}</span>
              ) : null}
            </div>
          );
        })}
      </div>
      {plan.approval.state !== "approved" ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Approval launches the whole pipeline; no step needs a manual start.
        </p>
      ) : null}
      {pipeline && pipeline.state !== "complete" && pipeline.state !== "cancelled" ? (
        <div className="mt-3 flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => onResume(plan.planId)}>
            Resume pipeline
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => onCancel(plan.planId)}
          >
            Cancel pipeline
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function RunPanel({ run, onAnswer, onCancel, onRecover }: RunPanelProps) {
  const activeQuestions =
    run?.events.filter(
      (event) => event.kind === "question" || event.kind === "permission-request",
    ) ?? [];
  if (!run) {
    return (
      <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
        No run selected yet.
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-border bg-card p-4" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={stateTone(run.run.state)}>{stateText(run.run.state)}</Badge>
        <Badge variant="outline">
          {run.run.providerInstanceId}/{run.run.providerModelId}
        </Badge>
        <span className="font-mono text-xs text-muted-foreground">{run.run.worktreePath}</span>
        <div className="ml-auto">
          <Button
            size="sm"
            variant="destructive"
            onClick={() => onCancel(run.run.planId, run.run.stepId)}
          >
            Cancel
          </Button>
        </div>
      </div>
      {run.run.errorDetail ? (
        <p className="mt-2 text-sm text-destructive-foreground">{run.run.errorDetail}</p>
      ) : null}
      {run.run.state === "needs-recovery-decision" ? (
        <div
          className="mt-3 rounded-lg border border-warning/40 bg-warning/5 p-3"
          role="region"
          aria-label="Recovery decision"
        >
          <p className="text-sm">
            The product cannot prove whether the agent received the message. It will not resend
            automatically. Decide how to continue.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() =>
                onRecover(run.run.planId, run.run.stepId, "resume", "operator confirmed delivery")
              }
            >
              Confirm delivered, continue
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                onRecover(
                  run.run.planId,
                  run.run.stepId,
                  "complete",
                  "operator confirmed completion",
                )
              }
            >
              Mark completed
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={() =>
                onRecover(run.run.planId, run.run.stepId, "fail", "operator confirmed failure")
              }
            >
              Mark failed
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={() =>
                onRecover(run.run.planId, run.run.stepId, "cancel", "operator cancelled")
              }
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      <Separator className="my-3" />
      <div className="space-y-1">
        {run.events.map((event, index) => (
          <div key={index} className="text-xs">
            <span className="text-muted-foreground">{event.at}</span>{" "}
            <Badge variant="outline" className="mx-1">
              {event.kind}
            </Badge>
          </div>
        ))}
      </div>
      {activeQuestions.length > 0 ? (
        <div className="mt-3 space-y-2">
          {activeQuestions.map((question, index) => {
            const items =
              question.kind === "question"
                ? ((question as { readonly questions?: ReadonlyArray<{ readonly prompt: string }> })
                    .questions ?? [])
                : [];
            return (
              <div key={index} className="rounded-lg border border-warning/40 bg-warning/5 p-3">
                <div className="text-sm">
                  {question.kind === "question"
                    ? items.length > 1
                      ? "The agent asked several questions"
                      : "The agent asked a question"
                    : "A permission request is pending"}
                </div>
                {items.length > 0 ? (
                  <ul className="mt-2 space-y-1 text-sm">
                    {items.map((item, itemIndex) => (
                      <li key={itemIndex}>- {item.prompt}</li>
                    ))}
                  </ul>
                ) : null}
                <div className="mt-2 flex gap-2">
                  <Input
                    className="max-w-64"
                    placeholder={question.kind === "question" ? "Your answer" : "accept"}
                    aria-label="Answer"
                    id={`answer-${index}`}
                  />
                  <Button
                    size="sm"
                    onClick={() =>
                      void (async () => {
                        const input = document.getElementById(
                          `answer-${index}`,
                        ) as HTMLInputElement | null;
                        await onAnswer(
                          question.kind === "question" ? "question" : "permission",
                          (question as { readonly requestId?: string }).requestId ?? "unknown",
                          input?.value ??
                            (question.kind === "permission-request" ? "accept" : "yes"),
                        );
                      })()
                    }
                  >
                    Answer
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export interface ReviewDetailPanelProps {
  readonly run: RunSummaryWire;
  readonly detail: ReviewDetailWire;
  readonly gate: AcceptanceGateWire | null;
  readonly selectedDiff: DiffResultWire | null;
  readonly busy: boolean;
  readonly onLoadReview: (planId: string, stepId: string) => void;
  readonly onSetReviewed: (planId: string, stepId: string, path: string, reviewed: boolean) => void;
  readonly onLoadDiff: (planId: string, stepId: string, path: string) => void;
  readonly onAccept: (accepted: boolean) => void;
}

type ReviewTab = "summary" | "files" | "diff" | "checks" | "activity" | "findings";

const PAGE_SIZE = 100;

/** One file at a time in the diff viewer; the full unified diff is secondary. */
export function ReviewDetailPanel({
  run,
  detail,
  gate,
  selectedDiff,
  busy,
  onLoadReview,
  onSetReviewed,
  onLoadDiff,
  onAccept,
}: ReviewDetailPanelProps) {
  const [tab, setTab] = useState<ReviewTab>("summary");
  const [page, setPage] = useState(0);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const evidence = detail.evidence;
  const reviewedSet = new Map(
    detail.reviewedFiles.filter((entry) => entry.current).map((entry) => [entry.filePath, entry]),
  );
  const pageCount = Math.max(1, Math.ceil(evidence.changedFiles.length / PAGE_SIZE));
  const pageFiles = evidence.changedFiles.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const openDiff = (path: string) => {
    setSelectedPath(path);
    setTab("diff");
    onLoadDiff(run.run.planId, run.run.stepId, path);
  };

  return (
    <div className="rounded-lg border border-border bg-card p-4" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">Review</h2>
        <Badge variant={detail.mergeReadiness.ready ? "success" : "warning"}>
          {detail.mergeReadiness.ready ? "Merge ready" : "Not ready"}
        </Badge>
        <Badge variant="outline">{evidence.diffFingerprint.slice(0, 12)}</Badge>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={busy}
            onClick={() => onLoadReview(run.run.planId, run.run.stepId)}
          >
            Re-verify
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onAccept(false)}>
            Reject
          </Button>
          <Button size="sm" disabled={busy || !gate?.allowed} onClick={() => onAccept(true)}>
            Accept the result
          </Button>
        </div>
      </div>
      {gate && !gate.allowed && gate.reasons.length > 0 ? (
        <p className="mt-2 text-sm text-destructive-foreground" role="status">
          {gate.reasons.join("; ")}
        </p>
      ) : null}
      {evidence.conflicts.length > 0 ? (
        <p className="mt-2 text-sm text-destructive" role="status">
          Conflicts: {evidence.conflicts.map((c) => c.path).join(", ")}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-1" role="tablist" aria-label="Review sections">
        {(
          [
            ["summary", "Summary"],
            ["files", "Files"],
            ["diff", "Diff"],
            ["checks", "Checks"],
            ["activity", "Activity"],
            ["findings", "Findings"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`rounded-md px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              tab === key
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "summary" ? (
        <div className="mt-3 space-y-2 text-sm">
          <p>
            <span className="font-medium">Worktree:</span>{" "}
            <span className="font-mono text-xs text-muted-foreground">{evidence.worktreePath}</span>
          </p>
          <p>
            <span className="font-medium">Base → current:</span>{" "}
            <span className="font-mono text-xs">
              {evidence.baseRef} → {evidence.currentRef}
            </span>
          </p>
          <p>
            <span className="font-medium">Diff fingerprint:</span>{" "}
            <span className="font-mono text-xs text-muted-foreground">
              {evidence.diffFingerprint}
            </span>
          </p>
          <p>
            <span className="font-medium">Changed files:</span> {evidence.changedFiles.length}
          </p>
          <p>
            <span className="font-medium">Captured:</span> {evidence.capturedAt}
          </p>
          {detail.mergeReadiness.reasons.length > 0 ? (
            <ul className="list-disc pl-5 text-destructive-foreground">
              {detail.mergeReadiness.reasons.map((reason, index) => (
                <li key={index}>{reason}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {tab === "files" ? (
        <div className="mt-3">
          {pageFiles.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No changed files in this evidence capture.
            </p>
          ) : (
            <ul className="space-y-1">
              {pageFiles.map((file) => {
                const reviewed = reviewedSet.has(file);
                return (
                  <li key={file} className="flex flex-wrap items-center gap-2 text-sm">
                    <Button size="sm" variant="ghost" onClick={() => openDiff(file)}>
                      {file}
                    </Button>
                    <Badge variant={reviewed ? "success" : "outline"}>
                      {reviewed ? "reviewed" : "unreviewed"}
                    </Badge>
                    <Button
                      size="sm"
                      variant={reviewed ? "outline" : "secondary"}
                      disabled={busy}
                      onClick={() => onSetReviewed(run.run.planId, run.run.stepId, file, !reviewed)}
                    >
                      {reviewed ? "Mark unreviewed" : "Mark reviewed"}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          {evidence.changedFiles.length > PAGE_SIZE ? (
            <div className="mt-3 flex items-center gap-2 text-sm">
              <Button
                size="sm"
                variant="outline"
                disabled={page === 0}
                onClick={() => setPage(page - 1)}
              >
                Previous
              </Button>
              <span className="text-muted-foreground">
                {page + 1} / {pageCount}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= pageCount - 1}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "diff" ? (
        <div className="mt-3">
          <div className="flex flex-wrap gap-1">
            {evidence.changedFiles.slice(0, 12).map((file) => (
              <Button
                key={file}
                size="sm"
                variant={selectedPath === file ? "secondary" : "ghost"}
                onClick={() => openDiff(file)}
              >
                {file.split("/").at(-1)}
              </Button>
            ))}
          </div>
          {selectedDiff ? (
            <pre className="mt-3 max-h-96 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
              {selectedDiff.diff.length > 0 ? selectedDiff.diff : "No diff (clean or binary)."}
            </pre>
          ) : selectedPath ? (
            <p className="mt-3 text-sm text-muted-foreground">Loading diff…</p>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">
              Select a changed file to view its diff.
            </p>
          )}
        </div>
      ) : null}

      {tab === "checks" ? (
        <ul className="mt-3 space-y-1">
          {evidence.trustedCheckResults.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No trusted checks were run for this evidence.
            </p>
          ) : (
            evidence.trustedCheckResults.map((check) => (
              <li key={check.checkId} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono text-xs">{check.checkId}</span>
                <Badge
                  variant={
                    check.status === "passed"
                      ? "success"
                      : check.status === "failed"
                        ? "destructive"
                        : "warning"
                  }
                >
                  {check.status}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  exit {check.exitCode ?? "n/a"}
                </span>
              </li>
            ))
          )}
        </ul>
      ) : null}

      {tab === "activity" ? (
        <ul className="mt-3 space-y-1">
          {run.events.length === 0 ? (
            <p className="text-sm text-muted-foreground">No activity recorded.</p>
          ) : (
            run.events.map((event, index) => (
              <li key={index} className="text-xs">
                <span className="text-muted-foreground">{event.at}</span>{" "}
                <Badge variant="outline" className="mx-1">
                  {event.kind}
                </Badge>
              </li>
            ))
          )}
        </ul>
      ) : null}

      {tab === "findings" ? (
        <ul className="mt-3 space-y-1">
          {evidence.reviewFindings.length === 0 ? (
            <p className="text-sm text-muted-foreground">No review findings recorded.</p>
          ) : (
            evidence.reviewFindings.map((finding) => (
              <li key={finding.id} className="rounded-md border border-border p-2 text-sm">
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
                </Badge>{" "}
                <span className="font-mono text-xs text-muted-foreground">
                  {finding.path ?? finding.id}
                </span>
                <span className="ml-2">{finding.summary}</span>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}
