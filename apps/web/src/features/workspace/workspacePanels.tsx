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
  PlanBudgetWire,
  ProjectInfoWire,
  ProjectOverviewWire,
  ReviewDetailWire,
  RunSummaryWire,
} from "./productApi";
import { runUsageFromEvents } from "./productApi";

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
        Plan {plan.planId} — {plan.steps.length} agent step
        {plan.steps.length === 1 ? "" : "s"} will run after approval; exact models are pinned and
        nothing runs before approval.
      </p>
      {plan.steps.some((step) => step.roles.includes("prompt-creator")) ? (
        <p className="mt-1 text-xs text-muted-foreground">
          A prompt-generation step runs first; the implementer's message is composed from its
          bounded output and pinned by content hash at dispatch.
        </p>
      ) : null}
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
  /**
   * Operator recovery for a run whose provider went silent and never
   * acknowledged a cancel. Ends the run while locking its worktree, without
   * resending anything; requires an explicit acknowledgement.
   */
  readonly onForceTerminate?: (
    planId: string,
    stepId: string,
    decision: "cancelled" | "failed",
    reason: string,
  ) => void;
  readonly onConfirmProviderStop?: (planId: string, stepId: string) => void;
}

const FORCE_TERMINATE_STATES: ReadonlySet<string> = new Set([
  "dispatching",
  "accepted",
  "running",
  "blocked-on-question",
  "blocked-on-permission",
]);

function ForceTerminateControl({
  planId,
  stepId,
  onForceTerminate,
}: {
  readonly planId: string;
  readonly stepId: string;
  readonly onForceTerminate: NonNullable<RunPanelProps["onForceTerminate"]>;
}) {
  const [reason, setReason] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const ready = acknowledged && reason.trim().length > 0;
  return (
    <div
      className="mt-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3"
      role="region"
      aria-label="Force terminate a silent run"
    >
      <p className="text-sm">
        If Cancel never lands because the provider went silent, force-terminating ends the run. The
        worktree stays locked because the provider may still be writing. Use a fresh isolated
        worktree for more work. Nothing is resent to the provider.
      </p>
      <label className="mt-2 block text-xs text-muted-foreground">
        Reason (required)
        <Input
          className="mt-1"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          aria-label="Force terminate reason"
        />
      </label>
      <label className="mt-2 flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(event) => setAcknowledged(event.target.checked)}
        />
        I understand the provider session may still be running.
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="destructive"
          disabled={!ready}
          onClick={() => onForceTerminate(planId, stepId, "cancelled", reason.trim())}
        >
          Force terminate as cancelled
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={!ready}
          onClick={() => onForceTerminate(planId, stepId, "failed", reason.trim())}
        >
          Force terminate as failed
        </Button>
      </div>
    </div>
  );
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
  /** Open the run behind an attention item; the stalled item needs this most. */
  readonly onOpenRun?: ((planId: string, stepId: string) => void) | undefined;
}

const attentionKindLabel: Record<string, string> = {
  "awaiting-approval": "Plan awaiting approval",
  "blocked-on-question": "Waiting on a question",
  "blocked-on-permission": "Waiting on permission",
  "needs-recovery-decision": "Needs a recovery decision",
  "stale-evidence": "Evidence is stale",
  "acceptance-blocked": "Completed but not accepted",
  stalled: "Run has gone silent",
  failed: "Run failed",
};

export interface ProvidersPanelProps {
  readonly providers: ReadonlyArray<{
    readonly instanceId: string;
    readonly displayName: string;
    readonly status: string;
    readonly enabled: boolean;
    readonly installed: boolean;
    readonly detail?: string | undefined;
    readonly models: ReadonlyArray<{ readonly slug: string; readonly available: boolean }>;
  }>;
}

function providerTone(
  status: string,
): "default" | "success" | "warning" | "destructive" | "info" | "outline" {
  if (status === "ready") return "success";
  if (status === "error") return "destructive";
  if (status === "warning") return "warning";
  if (status === "disabled") return "outline";
  return "default";
}

/**
 * Provider diagnostics: built for first-run troubleshooting. Each provider
 * shows its live status, its available model count, and — when the host has
 * one — the actionable diagnostic rather than an opaque failure.
 */
export function ProvidersPanel({ providers }: ProvidersPanelProps) {
  return (
    <section
      aria-label="Provider diagnostics"
      className="rounded-lg border border-border bg-card p-4"
    >
      <h2 className="text-sm font-medium">Providers</h2>
      {providers.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">No providers discovered yet.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {providers.map((provider) => {
            const availableModels = provider.models.filter((model) => model.available).length;
            return (
              <li key={provider.instanceId} className="rounded-md border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{provider.displayName}</span>
                  <Badge variant={providerTone(provider.status)}>{provider.status}</Badge>
                  <span className="text-xs text-muted-foreground">
                    {availableModels} model{availableModels === 1 ? "" : "s"} available
                  </span>
                </div>
                {!provider.enabled ? (
                  <p className="mt-1 text-xs text-muted-foreground">Disabled in settings.</p>
                ) : null}
                {provider.detail ? (
                  <p className="mt-1 text-xs text-destructive-foreground">{provider.detail}</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function ProjectsPanel({
  projects,
  selectedProjectId,
  overview,
  busy,
  onSelectProject,
  onArchive,
  onOpenRun,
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
                      {onOpenRun && item.stepId ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="ml-auto"
                          onClick={() => onOpenRun(item.planId, item.stepId!)}
                        >
                          Open run
                        </Button>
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

export function RunPanel({
  run,
  onAnswer,
  onCancel,
  onRecover,
  onForceTerminate,
  onConfirmProviderStop,
}: RunPanelProps) {
  const activeQuestions =
    run?.events.filter(
      (event) => event.kind === "question" || event.kind === "permission-request",
    ) ?? [];
  const usage = run ? runUsageFromEvents(run.events) : undefined;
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
      {usage ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Usage: {usage.inputTokens} in / {usage.outputTokens} out
          {usage.cachedInputTokens > 0 ? ` · ${usage.cachedInputTokens} cached` : ""}
          {usage.totalCostUsd !== undefined ? ` · $${usage.totalCostUsd.toFixed(4)}` : ""}
          {usage.status !== "complete" ? " · partial (provider did not report everything)" : ""}
        </p>
      ) : run.run.state === "completed" || run.run.state === "cancelled" ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Usage: the provider reported no token counts for this run.
        </p>
      ) : null}
      {onConfirmProviderStop &&
      run.run.errorDetail?.includes("provider stop unconfirmed, worktree remains locked") ? (
        <Button
          className="mt-2"
          size="sm"
          variant="secondary"
          onClick={() => onConfirmProviderStop(run.run.planId, run.run.stepId)}
        >
          Recheck provider and unlock if stopped
        </Button>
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
      {onForceTerminate && FORCE_TERMINATE_STATES.has(run.run.state) ? (
        <ForceTerminateControl
          planId={run.run.planId}
          stepId={run.run.stepId}
          onForceTerminate={onForceTerminate}
        />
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

export interface BudgetPanelProps {
  readonly planId: string;
  readonly budget: PlanBudgetWire | null;
  /** Grant the operator's approval to exceed the ceiling. */
  readonly onGrantOverride: (reason: string) => void;
}

/**
 * The plan's execution ceiling and what has actually run against it. Exceeding
 * it is a deliberate operator decision, recorded with a reason, never a silent
 * bypass.
 */
export function BudgetPanel({ planId, budget, onGrantOverride }: BudgetPanelProps) {
  const [reason, setReason] = useState("");
  if (!budget || budget.budget === undefined) {
    return (
      <div className="mt-4 rounded-lg border border-border bg-card p-4">
        <h3 className="text-sm font-medium">Execution budget</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          No ceiling set for {planId}. Dispatch is not bounded by a budget.
        </p>
      </div>
    );
  }
  const ceiling = budget.budget;
  const blockedByCalls =
    ceiling.maxAgentCalls !== undefined && budget.dispatchedCalls >= ceiling.maxAgentCalls;
  const blockedByCost =
    ceiling.maxCostUsd !== undefined &&
    budget.reportedCostUsd !== undefined &&
    budget.reportedCostUsd >= ceiling.maxCostUsd;
  const exceeded = blockedByCalls || blockedByCost;
  return (
    <div className="mt-4 rounded-lg border border-border bg-card p-4" aria-live="polite">
      <h3 className="text-sm font-medium">Execution budget</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Ceiling:{" "}
        {ceiling.maxAgentCalls !== undefined
          ? `${ceiling.maxAgentCalls} agent calls`
          : "no call limit"}
        {ceiling.maxCostUsd !== undefined ? ` · $${ceiling.maxCostUsd} reported cost` : ""}. Spent:{" "}
        {budget.dispatchedCalls} calls
        {budget.reportedCostUsd !== undefined
          ? ` · $${budget.reportedCostUsd.toFixed(4)}`
          : " · cost not reported"}
        .
      </p>
      {budget.override ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Exceeding approved by {budget.override.grantedBy ?? "operator"} at{" "}
          {budget.override.grantedAt}: {budget.override.reason}
        </p>
      ) : exceeded ? (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="text-xs text-muted-foreground">
            Reason to exceed the ceiling
            <Input
              className="mt-1"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <Button
            size="sm"
            variant="secondary"
            disabled={reason.trim().length === 0}
            onClick={() => onGrantOverride(reason.trim())}
          >
            Approve exceeding
          </Button>
        </div>
      ) : null}
    </div>
  );
}
