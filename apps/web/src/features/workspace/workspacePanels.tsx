import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Separator } from "~/components/ui/separator";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import type {
  PipelineStatusWire,
  PlanBudgetWire,
  ProjectInfoWire,
  ProjectOverviewWire,
  RunSummaryWire,
} from "./productApi";
import { runUsageFromEvents } from "./productApi";
import { projectName } from "./workspacePresentation";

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

/** Handoff header near the top of the sent prompt; never the patch body. */
export function sentContextNote(
  message: string | undefined,
  reasoningEffort: string | undefined,
): string | undefined {
  const header = message
    ?.split("\n")
    .slice(0, 8)
    .map((line) => line.trim())
    .find((line) => /^(Prompt|Review) handoff \(/i.test(line) && /chars/i.test(line));
  const handoff = header?.replace(/\.$/, "");
  const effort =
    reasoningEffort !== undefined && reasoningEffort.length > 0
      ? `Effort ${reasoningEffort} was set when this session started and does not change during the run`
      : undefined;
  if (handoff && effort) return `${handoff}. ${effort}.`;
  if (handoff) return `${handoff}.`;
  if (effort) return `${effort}.`;
  return undefined;
}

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
        Plan {plan.planId}: {plan.steps.length} agent step
        {plan.steps.length === 1 ? "" : "s"} will run after approval; exact models are pinned and
        nothing runs before approval.
      </p>
      {plan.steps.some((step) => step.roles.includes("prompt-creator")) ? (
        <p className="mt-1 text-xs text-muted-foreground">
          A prompt-generation step runs first; the implementer's message is composed from its
          bounded output and pinned by content hash at dispatch.
        </p>
      ) : null}
      {plan.steps.some((step) => step.roles.includes("reviewer")) ? (
        <p className="mt-1 text-xs text-muted-foreground">
          A reviewer receives each dependency's worktree, Git baseline, and patch hash. A patch is
          included only when it fits the 12,000 character budget; a larger patch is omitted and the
          reviewer is told to inspect that worktree. Character counts are payload size, not a token
          saving.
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
  readonly overview: ProjectOverviewWire | null;
  readonly busy: boolean;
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

const PROVIDER_STATUS_WORDS: Record<string, string> = {
  ready: "Ready",
  error: "Error",
  warning: "Needs attention",
  disabled: "Off",
};

/**
 * Provider diagnostics: built for first-run troubleshooting. Each enabled
 * provider shows its live status, its available model count, and — when the
 * host has one — the actionable diagnostic. Disabled providers collapse to
 * one line.
 */
export function ProvidersPanel({ providers }: ProvidersPanelProps) {
  const enabled = providers.filter((provider) => provider.enabled);
  const disabled = providers.filter((provider) => !provider.enabled);
  return (
    <section aria-label="Provider diagnostics" data-rw="providers">
      <div data-rw="providers-head">
        <h2>Providers</h2>
        <a href="/settings/providers" data-rw="link">
          Manage providers
        </a>
      </div>
      {providers.length === 0 ? (
        <p data-rw="quiet">No providers discovered yet.</p>
      ) : (
        <ul>
          {enabled.map((provider) => {
            const availableModels = provider.models.filter((model) => model.available).length;
            return (
              <li key={provider.instanceId} data-rw="provider-row">
                <span data-rw="provider-name">{provider.displayName}</span>
                <span data-rw="provider-status" data-tone={providerTone(provider.status)}>
                  {PROVIDER_STATUS_WORDS[provider.status] ?? provider.status}
                </span>
                <span data-rw="quiet">
                  {availableModels} model{availableModels === 1 ? "" : "s"} available
                </span>
                {provider.detail ? <p data-rw="provider-detail">{provider.detail}</p> : null}
              </li>
            );
          })}
        </ul>
      )}
      {disabled.length > 0 ? (
        <p data-rw="quiet">
          Off in settings: {disabled.map((provider) => provider.displayName).join(", ")}.
        </p>
      ) : null}
    </section>
  );
}

export function ProjectsPanel({
  projects,
  overview,
  busy,
  onArchive,
  onOpenRun,
}: ProjectsPanelProps) {
  if (projects.length === 0) {
    return (
      <p data-rw="quiet">No projects yet. Add a named project and link its folder in Chats.</p>
    );
  }
  if (!overview) {
    return (
      <p data-rw="quiet">{busy ? "Loading project…" : "Select a project to see its worktrees."}</p>
    );
  }
  return (
    <div data-rw="projects" aria-live="polite">
      {overview.attention.length > 0 ? (
        <section aria-label="Attention" data-rw="attention">
          <h2>Needs attention</h2>
          <ul>
            {overview.attention.map((item) => (
              <li
                key={JSON.stringify([
                  item.kind,
                  item.planId,
                  item.stepId,
                  item.worktreePath,
                  item.planFingerprint,
                  item.detail,
                ])}
                data-rw="attention-row"
              >
                <span data-rw="attention-kind">{attentionKindLabel[item.kind] ?? item.kind}</span>
                <span data-rw="mono">
                  {item.planId}
                  {item.stepId ? ` · ${item.stepId}` : ""}
                </span>
                {item.detail ? <span data-rw="quiet">{item.detail}</span> : null}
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
        </section>
      ) : null}

      <section aria-label="Worktrees" data-rw="worktree-table">
        <h2>
          Worktrees <span data-rw="quiet">{overview.worktrees.length}</span>
        </h2>
        {overview.worktrees.length === 0 ? (
          <p data-rw="quiet">No worktrees in this repository.</p>
        ) : (
          <ul>
            {overview.worktrees.map((worktree) => (
              <li
                key={worktree.worktreePath}
                data-rw="worktree-row"
                data-archived={worktree.archived}
              >
                <div data-rw="worktree-id">
                  <span data-rw="worktree-name">{projectName(worktree.worktreePath)}</span>
                  <Tooltip>
                    <TooltipTrigger render={<span data-rw="mono" />}>
                      {worktree.branch || "detached"} · {worktree.head.slice(0, 7)}
                    </TooltipTrigger>
                    <TooltipPopup>{worktree.worktreePath}</TooltipPopup>
                  </Tooltip>
                </div>
                <span data-rw="tree-state" data-dirty={worktree.dirty}>
                  {worktree.dirty ? `${worktree.dirtyCount} changed` : "clean"}
                </span>
                <span data-rw="quiet">
                  {worktree.ahead > 0 || worktree.behind > 0
                    ? `${worktree.ahead} ahead, ${worktree.behind} behind`
                    : "in sync"}
                </span>
                <div data-rw="worktree-action">
                  {worktree.archived ? <span data-rw="quiet">archived</span> : null}
                  <Button
                    size="sm"
                    variant={worktree.archived ? "secondary" : "outline"}
                    disabled={busy}
                    onClick={() => onArchive(worktree.worktreePath, !worktree.archived)}
                  >
                    {worktree.archived ? "Restore" : "Archive"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Runs" data-rw="worktree-table">
        <h2>
          Runs <span data-rw="quiet">{overview.runs.length}</span>
        </h2>
        {overview.runs.length === 0 ? (
          <p data-rw="quiet">No runs have touched this project yet.</p>
        ) : (
          <ul>
            {overview.runs.map((run) => (
              <li key={`${run.runId}/${run.stepId}`} data-rw="run-row">
                <Badge variant={stateTone(run.state)}>{stateText(run.state)}</Badge>
                <span data-rw="mono">
                  {run.planId} · {run.stepId}
                </span>
                <span data-rw="quiet">
                  {run.providerInstanceId} · {run.providerModelId}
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
  const contextNote = run ? sentContextNote(run.run.message, run.run.reasoningEffort) : undefined;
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
      {run.run.baselineRef ? (
        <p className="mt-2 break-all font-mono text-xs text-muted-foreground">
          Starting Git revision: {run.run.baselineRef}
        </p>
      ) : null}
      {contextNote ? <p className="mt-2 text-xs text-muted-foreground">{contextNote}</p> : null}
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
        {run.events.map((event) => (
          <div key={event.id} className="text-xs">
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
              <div
                key={question.id}
                className="rounded-lg border border-warning/40 bg-warning/5 p-3"
              >
                <div className="text-sm">
                  {question.kind === "question"
                    ? items.length > 1
                      ? "The agent asked several questions"
                      : "The agent asked a question"
                    : "A permission request is pending"}
                </div>
                {items.length > 0 ? (
                  <ul className="mt-2 space-y-1 text-sm">
                    {items.map((item) => (
                      <li key={item.prompt}>- {item.prompt}</li>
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
