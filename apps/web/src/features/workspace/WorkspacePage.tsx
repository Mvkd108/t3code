/**
 * Review Workspace command surface.
 *
 * The principal work/review surface is the adaptive workspace
 * (`AdaptiveWorkspaceSurface`), driven by live authenticated product data
 * through `useAdaptiveWorkspace`. The specialized sections (Command, Plan,
 * Run, Verify, Projects) remain available beside it for their focused roles.
 * This page is composition only; the panels and the adaptive state live in
 * dedicated modules.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";

import { AdaptiveWorkspaceSurface } from "../adaptive-workspace-v2/AdaptiveWorkspaceSurface";

import {
  productApi,
  type ConversationResultWire,
  type ConversationViewWire,
  type PipelineStatusWire,
  type PlanBudgetWire,
  type ProjectInfoWire,
  type ProjectOverviewWire,
  type ProviderWire,
  type RunEntryWire,
  type RunHistoryEntryWire,
  type PlanWire,
  type RunSummaryWire,
  type VerificationEvidenceWire,
} from "./productApi";
import { FrameworkBuilderPanel } from "./frameworkBuilder";
import { useAdaptiveWorkspace } from "./adaptiveWorkspaceState";
import { ReviewDetailPanel } from "./reviewDetailPanel";
import { useReviewDetail } from "./reviewDetailState";
import {
  BudgetPanel,
  PipelinePanel,
  PlanPreview,
  ProjectsPanel,
  ProvidersPanel,
  RunPanel,
} from "./workspacePanels";
// `DraftPlanWire` is a type. Importing or re-exporting it in a value position
// compiles but throws at runtime in the browser, because the emitted module has
// no such export — which is what kept this route from ever loading.
import type { DraftPlanWire } from "./workspacePanels";

export { PipelinePanel, PlanPreview, ProjectsPanel, RunPanel } from "./workspacePanels";
export { ReviewDetailPanel } from "./reviewDetailPanel";
export type { ReviewDetailPanelProps } from "./reviewDetailPanel";
export type {
  DraftPlanWire,
  PlanPreviewProps,
  PipelinePanelProps,
  ProjectsPanelProps,
  RunPanelProps,
  PlanStepWire,
} from "./workspacePanels";

type Tab = "workspace" | "projects" | "command" | "frameworks" | "plan" | "run" | "verify";

function messageOf(cause: unknown): string {
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    return String((cause as { readonly message: unknown }).message);
  }
  return String(cause);
}

export function WorkspacePage() {
  const adaptive = useAdaptiveWorkspace();
  const [tab, setTab] = useState<Tab>("workspace");
  const [providers, setProviders] = useState<ReadonlyArray<ProviderWire>>([]);
  const [model, setModel] = useState<string>("");
  const [objective, setObjective] = useState("");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversation, setConversation] = useState<ConversationViewWire | null>(null);
  const [lastResult, setLastResult] = useState<ConversationResultWire | null>(null);
  const [runs, setRuns] = useState<ReadonlyArray<RunEntryWire>>([]);
  const [runDetail, setRunDetail] = useState<RunSummaryWire | null>(null);
  const [planBudget, setPlanBudget] = useState<PlanBudgetWire | null>(null);
  const [evidence, setEvidence] = useState<VerificationEvidenceWire | null>(null);
  const [pipeline, setPipeline] = useState<PipelineStatusWire | null>(null);
  const [runHistory, setRunHistory] = useState<ReadonlyArray<RunHistoryEntryWire>>([]);
  const [builtPlan, setBuiltPlan] = useState<{
    readonly plan: PlanWire;
    readonly fingerprint: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const { selectedProjectId, projects, selectProject } = adaptive;

  const refreshPipeline = useCallback(async (planId: string | null) => {
    if (!planId) return;
    try {
      setPipeline(await productApi.getPipeline(planId));
    } catch {
      // The plan may not have a pipeline record yet; ignore.
    }
  }, []);

  const refreshConversation = useCallback(async (id: string | null) => {
    if (!id) return;
    try {
      setConversation(await productApi.getConversation(id));
    } catch {
      // The conversation view may not exist yet; ignore transient misses.
    }
  }, []);

  const refreshRuns = useCallback(async () => {
    try {
      const reconciled = await productApi.reconcileRuns();
      setRuns(reconciled);
      for (const entry of reconciled) {
        if (entry.state === "running" || entry.state.startsWith("blocked")) {
          const detail = await productApi.getRun(entry.runId, entry.stepId);
          setRunDetail(detail);
          break;
        }
      }
    } catch {
      // Not ready yet.
    }
  }, []);

  useEffect(() => {
    productApi.providers().then((catalogue) => {
      setProviders(catalogue);
      const first = catalogue.flatMap((provider) =>
        provider.models
          .filter((model) => model.available)
          .map((model) => `${provider.instanceId}/${model.slug}`),
      )[0];
      if (first) setModel(first);
    });
  }, []);

  useEffect(() => {
    if (conversationId) void refreshConversation(conversationId);
  }, [conversationId, refreshConversation, lastResult]);

  useEffect(() => {
    void refreshRuns();
    const timer = window.setInterval(() => void refreshRuns(), 3000);
    return () => window.clearInterval(timer);
  }, [refreshRuns]);

  const refreshPlanBudget = useCallback(async (planId: string | null) => {
    if (!planId) {
      setPlanBudget(null);
      return;
    }
    try {
      setPlanBudget(await productApi.planBudget(planId));
    } catch {
      setPlanBudget(null);
    }
  }, []);

  useEffect(() => {
    void refreshPlanBudget(runDetail?.run.planId ?? null);
  }, [runDetail?.run.planId, refreshPlanBudget]);

  const grantBudgetOverride = async (reason: string) => {
    if (!runDetail) return;
    setBusy(true);
    try {
      await productApi.grantBudgetOverride(runDetail.run.planId, {
        reason,
        grantedBy: "operator",
      });
      await refreshPlanBudget(runDetail.run.planId);
    } finally {
      setBusy(false);
    }
  };

  const askCoordinator = async () => {
    if (!objective.trim() || !model) return;
    setBusy(true);
    try {
      const [instanceId, modelId] = model.split("/");
      const id = conversationId ?? `conv-${Date.now().toString(36)}`;
      const result = conversationId
        ? await productApi.sendMessage({ conversationId: id, content: objective })
        : await productApi.startConversation({
            conversationId: id,
            projectId: selectedProjectId,
            objective,
            coordinatorModel: { providerInstanceId: instanceId, providerModelId: modelId },
          });
      setConversationId(id);
      setLastResult(result);
      if (result.draftPlan) setTab("plan");
      setObjective("");
    } catch (cause) {
      adaptive.announce.error(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const reportError = (cause: unknown) => adaptive.announce.error(messageOf(cause));

  const approvePlan = async (planId: string) => {
    setBusy(true);
    try {
      await productApi.saveApproval(planId, {
        state: "approved",
        approvedBy: "operator",
        planFingerprint: builtPlan?.fingerprint ?? lastResult?.draftPlanFingerprint,
      });
      setTab("run");
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const rejectPlan = async (planId: string) => {
    setBusy(true);
    try {
      await productApi.saveApproval(planId, {
        state: "rejected",
        approvedBy: "operator",
        rejectionReason: "rejected from the workspace",
      });
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const startRun = async (planId: string, stepId: string) => {
    setBusy(true);
    try {
      const result = await productApi.startRun({
        planId,
        stepId,
        commandId: `cmd-${Date.now().toString(36)}`,
        projectId: selectedProjectId,
      });
      setRunDetail(result);
      await refreshRuns();
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const answer = async (kind: "question" | "permission", requestId: string, answer: unknown) => {
    if (!runDetail) return;
    setBusy(true);
    try {
      if (kind === "question") {
        await productApi.answerQuestion(runDetail.run.planId, runDetail.run.stepId, {
          requestId,
          answers: [{ questionId: requestId, answer }],
        });
      } else {
        await productApi.answerPermission(runDetail.run.planId, runDetail.run.stepId, {
          requestId,
          decision: String(answer),
        });
      }
      await refreshRuns();
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const cancelRun = async (planId: string, stepId: string) => {
    setBusy(true);
    try {
      await productApi.cancelRun(planId, stepId);
      await refreshRuns();
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const decideRecovery = async (
    planId: string,
    stepId: string,
    decision: "resume" | "fail" | "complete" | "cancel",
    reason: string,
  ) => {
    setBusy(true);
    try {
      await productApi.decideRecovery(planId, stepId, { decision, reason });
      await refreshRuns();
      setRunDetail(await productApi.getRun(planId, stepId));
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const forceTerminate = async (
    planId: string,
    stepId: string,
    decision: "cancelled" | "failed",
    reason: string,
  ) => {
    setBusy(true);
    try {
      await productApi.forceTerminateRun(planId, stepId, {
        decision,
        reason,
        acknowledgeProviderMayBeLive: true,
      });
      await refreshRuns();
      setRunDetail(await productApi.getRun(planId, stepId));
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const confirmProviderStop = async (planId: string, stepId: string) => {
    setBusy(true);
    try {
      const released = await productApi.confirmProviderStop(planId, stepId);
      await refreshRuns();
      setRunDetail(await productApi.getRun(planId, stepId));
      if (!released)
        adaptive.announce.error("Provider stop is not confirmed. The worktree remains locked.");
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const openRun = async (planId: string, stepId: string) => {
    setBusy(true);
    try {
      setRunDetail(await productApi.getRun(planId, stepId));
      setTab("run");
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (planId: string, stepId: string) => {
    setBusy(true);
    try {
      setEvidence(await productApi.verifyRun(planId, stepId));
      setTab("verify");
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  // The run the operator selected on the workspace surface is the one they are
  // reviewing. `refreshRuns` only follows running and blocked runs, so without
  // this the Verify tab could never show a completed or failed run — the only
  // runs there is anything to review.
  const reviewRun = adaptive.runDetail ?? runDetail;

  const accept = async (accepted: boolean) => {
    if (!reviewRun) return;
    setBusy(true);
    try {
      await productApi.saveAcceptance({
        runId: reviewRun.run.planId,
        stepId: reviewRun.run.stepId,
        accepted,
        decidedBy: "operator",
        note: accepted ? "accepted from the workspace" : "rejected from the workspace",
      });
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const draftPlan = useMemo<DraftPlanWire | undefined>(() => {
    if (builtPlan) return builtPlan.plan as unknown as DraftPlanWire;
    if (!lastResult?.draftPlan) return undefined;
    return lastResult.draftPlan as unknown as DraftPlanWire;
  }, [lastResult, builtPlan]);

  useEffect(() => {
    if (draftPlan?.planId) void refreshPipeline(draftPlan.planId);
  }, [draftPlan?.planId, refreshPipeline, lastResult]);

  useEffect(() => {
    if (!draftPlan?.planId) return;
    let cancelled = false;
    void productApi.listPlanRuns(draftPlan.planId).then((runs) => {
      if (!cancelled) setRunHistory(runs);
    });
    return () => {
      cancelled = true;
    };
  }, [draftPlan?.planId, lastResult]);

  const selectedModels = useMemo(() => {
    const [instanceId] = model.split("/");
    return providers.filter((provider) => !instanceId || provider.instanceId === instanceId);
  }, [providers, model]);

  const attention = adaptive.overview?.attention ?? [];

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-5 py-3">
          <div className="flex items-baseline gap-2">
            <h1 className="text-lg font-semibold tracking-tight">Review Workspace</h1>
            <span className="text-xs text-muted-foreground">supervised coding agents</span>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <Label className="text-xs text-muted-foreground">Project</Label>
            {projects.length > 0 ? (
              <Select
                value={selectedProjectId}
                onValueChange={(value) => {
                  if (value) selectProject(value);
                }}
                aria-label="Project"
              >
                <SelectTrigger className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {projects.map((project) => (
                    <SelectItem key={project.projectId} value={project.projectId}>
                      {project.workspaceRoot}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : (
              <Input
                className="w-40"
                value={selectedProjectId}
                onChange={(event) => selectProject(event.target.value)}
                aria-label="Project id"
              />
            )}
            <Label className="text-xs text-muted-foreground">Coordinator model</Label>
            <Select
              value={model}
              onValueChange={(value) => {
                if (value) setModel(value);
              }}
              aria-label="Coordinator model"
            >
              <SelectTrigger className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {selectedModels.flatMap((provider) =>
                  provider.models
                    .filter((candidate) => candidate.available)
                    .map((candidate) => (
                      <SelectItem
                        key={candidate.slug}
                        value={`${provider.instanceId}/${candidate.slug}`}
                      >
                        {provider.displayName} — {candidate.name} ({candidate.slug})
                      </SelectItem>
                    )),
                )}
              </SelectPopup>
            </Select>
            <Badge variant={attention.length > 0 ? "warning" : "outline"}>
              {attention.length > 0
                ? `${attention.length} attention item${attention.length === 1 ? "" : "s"}`
                : "Monitoring"}
            </Badge>
          </div>
        </div>
      </header>

      <nav className="border-b border-border">
        <div
          className="mx-auto flex max-w-7xl gap-1 px-5 py-2"
          role="tablist"
          aria-label="Workspace sections"
        >
          {(
            [
              ["workspace", "Workspace"],
              ["command", "Command"],
              ["frameworks", "Frameworks"],
              ["plan", "Plan"],
              ["run", "Run"],
              ["verify", "Verify"],
              ["projects", "Projects"],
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
      </nav>

      <main className="mx-auto max-w-7xl px-5 py-4">
        {adaptive.error ? (
          <div
            className="mb-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive-foreground"
            role="alert"
          >
            {adaptive.error}
          </div>
        ) : null}
        {adaptive.notice ? (
          <div
            className="mb-4 rounded-lg border border-success/40 bg-success/5 p-3 text-sm text-success-foreground"
            role="status"
          >
            {adaptive.notice}
          </div>
        ) : null}

        {tab === "workspace" ? (
          <section aria-label="Adaptive workspace" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Arrangement
              </span>
              <div role="group" aria-label="Workspace mode" className="flex gap-1">
                {(["adaptive", "standard"] as const).map((candidate) => (
                  <button
                    key={candidate}
                    type="button"
                    aria-pressed={adaptive.overrides.mode === candidate}
                    onClick={() => adaptive.setMode(candidate)}
                    className={`rounded border px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      adaptive.overrides.mode === candidate
                        ? "border-primary bg-primary/10 font-medium"
                        : "border-border"
                    }`}
                  >
                    {candidate}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={adaptive.resetOverrides}
                className="rounded border border-border px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Reset overrides
              </button>
              <span className="ml-auto text-xs text-muted-foreground">
                {adaptive.runs.length > 0 ? (
                  <select
                    aria-label="Selected run"
                    value={
                      adaptive.selectedRunKey
                        ? `${adaptive.selectedRunKey.planId}/${adaptive.selectedRunKey.stepId}`
                        : ""
                    }
                    onChange={(event) => {
                      const [planId, stepId] = event.target.value.split("/");
                      if (planId && stepId) adaptive.selectRun(planId, stepId);
                    }}
                    className="h-7 rounded border border-border bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {adaptive.runs.map((run) => (
                      <option
                        key={`${run.planId}/${run.stepId}`}
                        value={`${run.planId}/${run.stepId}`}
                      >
                        {run.planId} / {run.stepId}
                      </option>
                    ))}
                  </select>
                ) : (
                  "No runs yet for this project."
                )}
              </span>
            </div>

            {adaptive.facts ? (
              <AdaptiveWorkspaceSurface
                facts={adaptive.facts}
                callbacks={adaptive.callbacks}
                overrides={adaptive.overrides}
                busyActions={adaptive.busyActions}
              />
            ) : (
              <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                Loading project data…
              </div>
            )}
          </section>
        ) : null}

        {tab === "projects" ? (
          <section aria-label="Projects workspace">
            <ProjectsPanel
              projects={projects}
              selectedProjectId={selectedProjectId}
              overview={adaptive.overview}
              busy={false}
              onSelectProject={(id) => selectProject(id)}
              onArchive={(worktreePath, archived) => {
                if (!adaptive.overview) return;
                void (
                  archived
                    ? productApi.archiveWorktree(adaptive.overview.projectId, worktreePath)
                    : productApi.restoreWorktree(adaptive.overview.projectId, worktreePath)
                ).then(() => void adaptive.refreshProjectOverview());
              }}
              onOpenRun={(planId, stepId) => void openRun(planId, stepId)}
            />
          </section>
        ) : null}

        {tab === "command" ? (
          <section aria-label="Command workspace">
            <div className="rounded-lg border border-border bg-card p-4">
              <Label htmlFor="objective" className="text-sm font-medium">
                What should the project do?
              </Label>
              <Textarea
                id="objective"
                className="mt-2 min-h-24"
                placeholder="Ask the coordinator for a safe, small coding change, e.g. add a small feature"
                value={objective}
                onChange={(event) => setObjective(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter")
                    void askCoordinator();
                }}
              />
              <div className="mt-3 flex items-center gap-2">
                <Button
                  disabled={busy || !objective.trim() || !model}
                  onClick={() => void askCoordinator()}
                >
                  {busy
                    ? "Working…"
                    : conversationId
                      ? "Send to coordinator"
                      : "Ask the coordinator"}
                </Button>
                {conversationId ? (
                  <Button variant="ghost" onClick={() => void refreshConversation(conversationId)}>
                    Refresh
                  </Button>
                ) : null}
              </div>
            </div>

            {conversation ? (
              <div className="mt-4 space-y-2" aria-live="polite">
                {conversation.messages.map((message) => (
                  <div
                    key={message.messageId}
                    className={`max-w-2xl rounded-lg border p-3 text-sm ${
                      message.role === "user"
                        ? "border-primary/30 bg-primary/5"
                        : "border-border bg-card"
                    }`}
                  >
                    <div className="mb-1 text-xs text-muted-foreground">
                      {message.role === "user"
                        ? "You"
                        : message.role === "assistant"
                          ? "Coordinator"
                          : "System"}
                    </div>
                    <pre className="whitespace-pre-wrap font-sans">{message.content}</pre>
                  </div>
                ))}
              </div>
            ) : null}

            {lastResult?.unresolvedQuestions && lastResult.unresolvedQuestions.length > 0 ? (
              <div className="mt-4 rounded-lg border border-warning/40 bg-warning/5 p-4">
                <div className="text-sm font-medium text-warning-foreground">
                  The coordinator needs your input
                </div>
                {lastResult.unresolvedQuestions.map((question, index) => (
                  <div key={index} className="mt-1 text-sm">
                    {question.question} — {question.reason}
                  </div>
                ))}
                <p className="mt-2 text-xs text-muted-foreground">
                  Reply in the box above and send it to the coordinator.
                </p>
              </div>
            ) : null}
          </section>
        ) : null}

        {tab === "frameworks" ? (
          <div className="space-y-4">
            <ProvidersPanel providers={providers} />
            <FrameworkBuilderPanel
              providers={providers}
              projectId={selectedProjectId}
              onPlanBuilt={(plan, fingerprint) => {
                setBuiltPlan({ plan, fingerprint });
                setTab("plan");
              }}
              onError={reportError}
            />
          </div>
        ) : null}

        {tab === "plan" ? (
          <section aria-label="Plan preview">
            {draftPlan ? (
              <PlanPreview
                plan={draftPlan}
                busy={busy}
                onApprove={(planId) => void approvePlan(planId)}
                onReject={(planId) => void rejectPlan(planId)}
                onRevise={() => setTab("command")}
              />
            ) : (
              <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                No draft plan yet. Ask the coordinator in the Command tab.
              </div>
            )}
          </section>
        ) : null}

        {tab === "run" ? (
          <section aria-label="Run workspace">
            <div className="rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold">Active runs</h2>
                <Button variant="ghost" size="sm" onClick={() => void refreshRuns()}>
                  Refresh
                </Button>
              </div>
              {runs.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  No runs yet. Approve a plan, then start a step here.
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {runs.map((entry) => (
                    <li
                      key={`${entry.runId}/${entry.stepId}`}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3"
                    >
                      <Badge variant="outline">{entry.state}</Badge>
                      <span className="font-mono text-xs text-muted-foreground">
                        {entry.runId}/{entry.stepId}
                      </span>
                      <div className="ml-auto flex gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void verify(entry.runId, entry.stepId)}
                        >
                          Verify
                        </Button>
                        {!["completed", "failed", "cancelled"].includes(entry.state) ? (
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={() => void cancelRun(entry.runId, entry.stepId)}
                          >
                            Cancel
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {draftPlan ? (
              <PipelinePanel
                plan={draftPlan}
                pipeline={pipeline}
                busy={busy}
                onResume={(planId) => {
                  setBusy(true);
                  void productApi
                    .startPipeline(planId)
                    .then((status) => setPipeline(status))
                    .catch((cause) => reportError(cause))
                    .finally(() => setBusy(false));
                }}
                onCancel={(planId) => {
                  setBusy(true);
                  void productApi
                    .cancelPipeline(planId)
                    .then((status) => setPipeline(status))
                    .catch((cause) => reportError(cause))
                    .finally(() => setBusy(false));
                }}
              />
            ) : null}

            <div className="mt-4">
              <RunPanel
                run={runDetail}
                onAnswer={(kind, requestId, value) => void answer(kind, requestId, value)}
                onCancel={(planId, stepId) => void cancelRun(planId, stepId)}
                onRecover={(planId, stepId, decision, reason) =>
                  void decideRecovery(planId, stepId, decision, reason)
                }
                onForceTerminate={(planId, stepId, decision, reason) =>
                  void forceTerminate(planId, stepId, decision, reason)
                }
                onConfirmProviderStop={(planId, stepId) => void confirmProviderStop(planId, stepId)}
              />
            </div>
            {runDetail ? (
              <BudgetPanel
                planId={runDetail.run.planId}
                budget={planBudget}
                onGrantOverride={(reason) => void grantBudgetOverride(reason)}
              />
            ) : null}
            {runHistory.length > 0 ? (
              <div className="mt-4 rounded-lg border border-border bg-card p-4">
                <h3 className="text-sm font-medium">Run history</h3>
                <ul className="mt-2 space-y-1">
                  {runHistory.map((entry) => (
                    <li
                      key={`${entry.runId}/${entry.stepId}`}
                      className="flex flex-wrap items-center gap-2 text-sm"
                    >
                      <Badge variant="outline">{entry.state}</Badge>
                      <span className="font-mono text-xs">{entry.stepId}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {entry.providerInstanceId}/{entry.providerModelId}
                      </span>
                      {entry.errorDetail ? (
                        <span className="text-xs text-destructive">{entry.errorDetail}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        ) : null}

        {tab === "verify" ? (
          <section aria-label="Verify workspace">
            {reviewRun ? (
              <ReviewSection
                key={`${reviewRun.run.planId}/${reviewRun.run.stepId}`}
                runDetail={reviewRun}
                accepted={adaptive.selectedRun?.accepted}
                decidedAt={adaptive.selectedRun?.decidedAt}
                busy={busy}
                onVerify={() => void verify(reviewRun.run.planId, reviewRun.run.stepId)}
                onAccept={(accepted) => void accept(accepted)}
              />
            ) : (
              <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                Select a run to review its Git evidence, checks, and acceptance history.
              </div>
            )}
          </section>
        ) : null}
      </main>
    </div>
  );
}

interface ReviewSectionProps {
  readonly runDetail: RunSummaryWire;
  readonly accepted: boolean | undefined;
  readonly decidedAt: string | undefined;
  readonly busy: boolean;
  readonly onVerify: () => void;
  readonly onAccept: (accepted: boolean) => void;
}

/**
 * Holds the review-detail state for one selected run. The hook is called from
 * a dedicated component so it runs unconditionally for whichever run is
 * selected, and switching runs remounts it with a clean per-file selection.
 */
function ReviewSection({
  runDetail,
  accepted,
  decidedAt,
  busy,
  onVerify,
  onAccept,
}: ReviewSectionProps) {
  const detail = useReviewDetail(runDetail.run.planId, runDetail.run.stepId);

  if (!detail.review) {
    return (
      <div className="rounded-lg border border-border bg-card p-4">
        <p className="text-sm text-muted-foreground">
          {detail.loading
            ? "Loading the review evidence…"
            : "No evidence captured for this run yet. Only fresh Git inspection can make the change review-ready."}
        </p>
        {detail.error && !detail.loading ? (
          <p className="mt-1 text-xs text-muted-foreground">{detail.error}</p>
        ) : null}
        <div className="mt-3">
          <Button disabled={busy || detail.loading} onClick={onVerify}>
            Verify against Git
          </Button>
        </div>
      </div>
    );
  }

  return (
    <ReviewDetailPanel
      planId={runDetail.run.planId}
      stepId={runDetail.run.stepId}
      worktreePath={runDetail.run.worktreePath}
      runState={runDetail.run.state}
      accepted={accepted}
      decidedAt={decidedAt}
      runDetail={runDetail}
      detail={detail}
      onVerify={onVerify}
      onAccept={onAccept}
      onRunBrowserCheck={(recipeId) => {
        void productApi
          .runBrowserCheck(runDetail.run.planId, runDetail.run.stepId, recipeId)
          .then(() => detail.refresh())
          .catch(() => detail.refresh());
      }}
    />
  );
}
