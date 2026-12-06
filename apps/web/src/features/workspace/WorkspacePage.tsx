import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { Skeleton } from "~/components/ui/skeleton";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectGroup,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { useStableCallback } from "~/hooks/useStableCallback";

import { AdaptiveWorkspaceSurface } from "../adaptive-workspace-v2/AdaptiveWorkspaceSurface";

import {
  productApi,
  type ConversationResultWire,
  type ConversationViewWire,
  type PipelineStatusWire,
  type PlanBudgetWire,
  type ProviderWire,
  type RunEntryWire,
  type RunHistoryEntryWire,
  type PlanWire,
  type RunSummaryWire,
} from "./productApi";
import { FrameworkBuilderPanel } from "./frameworkBuilder";
import { AffordabilityPanel } from "./affordabilityPanel";
import { useAdaptiveWorkspace } from "./adaptiveWorkspaceState";
import { exportLayoutLog, readLayoutLog } from "./layoutLog";
import { summarizeProposals } from "../adaptive-workspace-v2/aiLayout";
import { ReviewDetailPanel } from "./reviewDetailPanel";
import { useReviewDetail } from "./reviewDetailState";
import { WorkspaceShell } from "./WorkspaceShell";
import { projectName, type WorkspaceTab } from "./workspacePresentation";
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

function messageOf(cause: unknown): string {
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    return String((cause as { readonly message: unknown }).message);
  }
  return String(cause);
}

export function WorkspacePage() {
  const adaptive = useAdaptiveWorkspace();
  const [tab, setTab] = useState<WorkspaceTab>("workspace");
  const [providers, setProviders] = useState<ReadonlyArray<ProviderWire>>([]);
  const [model, setModel] = useState<string>("");
  const [objective, setObjective] = useState("");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversation, setConversation] = useState<ConversationViewWire | null>(null);
  const [lastResult, setLastResult] = useState<ConversationResultWire | null>(null);
  const [runs, setRuns] = useState<ReadonlyArray<RunEntryWire>>([]);
  const [loadedRunDetail, setRunDetail] = useState<RunSummaryWire | null>(null);
  const runDetail =
    adaptive.overview?.projectId === adaptive.selectedProjectId &&
    loadedRunDetail?.run.planId === adaptive.selectedRunKey?.planId &&
    loadedRunDetail?.run.stepId === adaptive.selectedRunKey?.stepId
      ? loadedRunDetail
      : null;
  const [loadedBudget, setLoadedBudget] = useState<{
    readonly planId: string;
    readonly budget: PlanBudgetWire | null;
  } | null>(null);
  const planBudget =
    loadedBudget && loadedBudget.planId === runDetail?.run.planId ? loadedBudget.budget : null;
  const [pipeline, setPipeline] = useState<PipelineStatusWire | null>(null);
  const [runHistory, setRunHistory] = useState<ReadonlyArray<RunHistoryEntryWire>>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyReload, setHistoryReload] = useState(0);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [builtPlan, setBuiltPlan] = useState<{
    readonly plan: PlanWire;
    readonly fingerprint: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const { selectedProjectId, projects, selectProject, selectRun, announce } = adaptive;
  const [scopedProjectId, setScopedProjectId] = useState(selectedProjectId);
  if (scopedProjectId !== selectedProjectId) {
    setScopedProjectId(selectedProjectId);
    setConversationId(null);
    setConversation(null);
    setLastResult(null);
    setBuiltPlan(null);
    setRunDetail(null);
    setRuns([]);
    setPipeline(null);
  }
  const notificationTarget = useSearch({ from: "/workspace" });
  const selectedProjectRef = useRef(selectedProjectId);
  const sending = useRef(false);
  const planRequest = useRef(0);
  const runRequest = useRef(0);
  const providerRequest = useRef(0);
  const projectRunsRef = useRef(adaptive.runs);
  const selectedRunRef = useRef(adaptive.selectedRunKey);
  const openedNotification = useRef<string | null>(null);
  const selectedNotificationProject = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed project and run selection to refs read by async handlers
  useLayoutEffect(() => {
    selectedProjectRef.current = selectedProjectId;
    projectRunsRef.current = adaptive.runs;
    selectedRunRef.current = adaptive.selectedRunKey;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- selects the project named by the notification URL once the project list contains it
  useEffect(() => {
    const projectId = notificationTarget.workspaceProjectId;
    if (!projectId || !projects.some((project) => project.projectId === projectId)) return;
    const key = JSON.stringify(notificationTarget);
    if (selectedNotificationProject.current === key) return;
    selectedNotificationProject.current = key;
    selectProject(projectId);
  }, [notificationTarget, projects, selectProject]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the run or plan named by the notification URL once that project's snapshot has loaded
  useEffect(() => {
    const { workspaceProjectId: projectId, planId, stepId } = notificationTarget;
    if (
      !projectId ||
      !planId ||
      selectedProjectId !== projectId ||
      adaptive.overview?.projectId !== projectId
    )
      return;
    const key = JSON.stringify(notificationTarget);
    if (openedNotification.current === key) return;
    // The URL selects a target; the current project snapshot supplies its authority.
    const run = adaptive.runs.find((item) => item.planId === planId && item.stepId === stepId);
    const approval = adaptive.overview.attention.find(
      (item) => item.planId === planId && item.kind === "awaiting-approval",
    );
    if (stepId && run) {
      openedNotification.current = key;
      selectRun(planId, stepId);
      // oxlint-disable-next-line react/set-state-in-effect -- A notification URL that names a run opens the workspace tab that shows it.
      setTab("workspace");
    } else if (!stepId && approval) {
      let cancelled = false;
      void productApi
        .loadPlan(planId)
        .then((plan) => {
          if (cancelled || selectedProjectRef.current !== projectId) return;
          openedNotification.current = key;
          setBuiltPlan({ plan, fingerprint: approval.planFingerprint ?? "" });
          setTab("plan");
        })
        .catch((cause) => {
          if (!cancelled) announce.error(messageOf(cause));
        });
      return () => {
        cancelled = true;
      };
    }
  }, [
    notificationTarget,
    selectedProjectId,
    adaptive.overview,
    adaptive.runs,
    selectRun,
    announce,
  ]);

  const refreshPipeline = useStableCallback(async (planId: string | null) => {
    if (!planId) return;
    try {
      setPipeline(await productApi.getPipeline(planId));
    } catch {
      // The plan may not have a pipeline record yet; ignore.
    }
  });

  const refreshConversation = async (id: string | null) => {
    if (!id) return;
    const projectId = selectedProjectRef.current;
    try {
      const next = await productApi.getConversation(id);
      if (selectedProjectRef.current === projectId) setConversation(next);
    } catch {
      // The conversation view may not exist yet; ignore transient misses.
    }
  };

  const refreshRuns = useStableCallback(async () => {
    const projectId = selectedProjectRef.current;
    try {
      const reconciled = await productApi.reconcileRuns();
      if (selectedProjectRef.current !== projectId) return;
      const scoped = reconciled.filter((entry) =>
        projectRunsRef.current.some(
          (run) => run.planId === entry.runId && run.stepId === entry.stepId,
        ),
      );
      setRuns(scoped);
      const selected = selectedRunRef.current;
      const entry = scoped.find(
        (run) => run.runId === selected?.planId && run.stepId === selected.stepId,
      );
      if (entry) {
        const detail = await productApi.getRun(entry.runId, entry.stepId);
        if (
          selectedProjectRef.current === projectId &&
          selectedRunRef.current?.planId === entry.runId &&
          selectedRunRef.current.stepId === entry.stepId
        ) {
          setRunDetail(detail);
        }
      }
    } catch {
      // Not ready yet.
    }
  });

  const loadProviders = useStableCallback(() => {
    const request = ++providerRequest.current;
    void productApi
      .providers()
      .then((catalogue) => {
        if (providerRequest.current !== request) return;
        setProviders(catalogue);
        const options = catalogue.flatMap((provider) =>
          provider.enabled && provider.status === "ready"
            ? provider.models
                .filter((model) => model.available)
                .map((model) => `${provider.instanceId}/${model.slug}`)
            : [],
        );
        setModel((current) => (options.includes(current) ? current : (options[0] ?? "")));
      })
      .catch((cause) => {
        if (providerRequest.current !== request) return;
        setProviders([]);
        setModel("");
        setProviderError(`Could not load accounts and models: ${messageOf(cause)}`);
      })
      .finally(() => {
        if (providerRequest.current === request) setProvidersLoading(false);
      });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the account and model catalogue from the server once when the page mounts
  useEffect(() => {
    loadProviders();
  }, [loadProviders]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server's run reconciliation on an interval while the page is mounted
  useEffect(() => {
    void refreshRuns();
    const timer = window.setInterval(() => void refreshRuns(), 3000);
    return () => window.clearInterval(timer);
  }, [refreshRuns]);

  const refreshPlanBudget = useStableCallback(async (planId: string) => {
    try {
      setLoadedBudget({ planId, budget: await productApi.planBudget(planId) });
    } catch {
      setLoadedBudget({ planId, budget: null });
    }
  });

  const budgetPlanId = runDetail?.run.planId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the server's budget for the selected run's plan whenever that plan changes
  useEffect(() => {
    if (budgetPlanId) void refreshPlanBudget(budgetPlanId);
  }, [budgetPlanId, refreshPlanBudget]);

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
    if (
      !objective.trim() ||
      !model ||
      !selectedProjectId ||
      sending.current ||
      busy ||
      providersLoading ||
      providerError
    )
      return;
    sending.current = true;
    const projectId = selectedProjectId;
    setBusy(true);
    try {
      const separator = model.indexOf("/");
      const instanceId = model.slice(0, separator);
      const modelId = model.slice(separator + 1);
      const id = conversationId ?? `conv-${Date.now().toString(36)}`;
      const result = conversationId
        ? await productApi.sendMessage({ conversationId: id, content: objective })
        : await productApi.startConversation({
            conversationId: id,
            projectId: selectedProjectId,
            objective,
            coordinatorModel: { providerInstanceId: instanceId, providerModelId: modelId },
          });
      if (selectedProjectRef.current !== projectId) return;
      setConversationId(id);
      setLastResult(result);
      void refreshConversation(id);
      if (result.draftPlan) setTab("plan");
      setObjective("");
    } catch (cause) {
      if (selectedProjectRef.current === projectId) adaptive.announce.error(messageOf(cause));
    } finally {
      sending.current = false;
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
    const projectId = selectedProjectId;
    const request = ++runRequest.current;
    adaptive.selectRun(planId, stepId);
    setBusy(true);
    try {
      const detail = await productApi.getRun(planId, stepId);
      if (selectedProjectRef.current !== projectId || runRequest.current !== request) return;
      setRunDetail(detail);
      setTab("run");
    } catch (cause) {
      if (selectedProjectRef.current === projectId && runRequest.current === request)
        reportError(cause);
    } finally {
      if (runRequest.current === request) setBusy(false);
    }
  };

  const verify = async (planId: string, stepId: string) => {
    setBusy(true);
    try {
      await productApi.verifyRun(planId, stepId);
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

  const draftPlan: DraftPlanWire | undefined = builtPlan
    ? (builtPlan.plan as unknown as DraftPlanWire)
    : lastResult?.draftPlan
      ? (lastResult.draftPlan as unknown as DraftPlanWire)
      : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the server's pipeline status for the draft plan when the plan or the coordinator reply changes
  useEffect(() => {
    if (draftPlan?.planId) void refreshPipeline(draftPlan.planId);
  }, [
    draftPlan?.planId,
    refreshPipeline,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new coordinator reply can revise the plan, so its pipeline status reloads.
    lastResult,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the draft plan's run history from the server, ignoring answers for a plan no longer shown
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- A new history request clears the previous history and error.
    setRunHistory([]);
    setHistoryError(null);
    if (!draftPlan?.planId) return;
    let cancelled = false;
    void productApi
      .listPlanRuns(draftPlan.planId)
      .then((runs) => {
        if (!cancelled) setRunHistory(runs);
      })
      .catch((cause) => {
        if (!cancelled) setHistoryError(`Run history is unavailable: ${messageOf(cause)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [
    draftPlan?.planId,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new coordinator reply or a retry bump reloads the plan history.
    lastResult,
    historyReload,
  ]);

  const modelOptions = providers.flatMap((provider) =>
    provider.models
      .filter((candidate) => candidate.available && provider.enabled && provider.status === "ready")
      .map((candidate) => ({
        value: `${provider.instanceId}/${candidate.slug}`,
        label: `${provider.displayName} · ${candidate.name}`,
      })),
  );

  const idle = Boolean(
    adaptive.facts &&
    adaptive.overview &&
    adaptive.runs.length === 0 &&
    adaptive.overview.attention.length === 0 &&
    adaptive.facts.run.state === "none" &&
    adaptive.facts.plan.approvalState === "none" &&
    !adaptive.facts.evidence.captured &&
    !builtPlan &&
    !draftPlan &&
    !adaptive.error,
  );

  return (
    <WorkspaceShell
      adaptive={adaptive}
      tab={tab}
      onSelectTab={setTab}
      onOpenRun={(planId, stepId) => void openRun(planId, stepId)}
      onOpenPlan={(planId, fingerprint) => {
        const projectId = selectedProjectId;
        const request = ++planRequest.current;
        void productApi
          .loadPlan(planId)
          .then((plan) => {
            if (selectedProjectRef.current !== projectId || planRequest.current !== request) return;
            setBuiltPlan({ plan, fingerprint: fingerprint ?? "" });
            setTab("plan");
          })
          .catch((cause) => {
            if (selectedProjectRef.current === projectId && planRequest.current === request)
              reportError(cause);
          });
      }}
      modelPicker={
        <>
          <Label htmlFor="coordinator-model">Coordinator model</Label>
          <Select
            items={modelOptions}
            value={model}
            onValueChange={(value) => {
              if (value) setModel(value);
            }}
            aria-label="Coordinator model"
          >
            <SelectTrigger id="coordinator-model">
              <SelectValue placeholder="Choose a model" />
            </SelectTrigger>
            <SelectPopup>
              <SelectGroup>
                {modelOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectPopup>
          </Select>
        </>
      }
    >
      {adaptive.error ? (
        <div
          className="mb-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive-foreground"
          role="alert"
        >
          {adaptive.error}
          <div className="mt-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void adaptive.refreshProjectOverview()}
            >
              Retry workspace
            </Button>
          </div>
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
        <section aria-label="Adaptive workspace" className="flex flex-col gap-5">
          {idle ? null : (
            <div data-rw="desk-tools">
              <span className="text-xs text-muted-foreground">Layout</span>
              <ToggleGroup
                size="sm"
                aria-label="Workspace mode"
                value={[adaptive.overrides.mode]}
                onValueChange={(values) => {
                  const next = values[0];
                  if (next === "adaptive" || next === "standard") adaptive.setMode(next);
                }}
              >
                <ToggleGroupItem value="adaptive">Adaptive</ToggleGroupItem>
                <ToggleGroupItem value="standard">Standard</ToggleGroupItem>
              </ToggleGroup>
              <Button size="sm" variant="ghost" onClick={adaptive.resetOverrides}>
                Reset layout
              </Button>
              <Button size="sm" variant="ghost" onClick={exportLayoutLog}>
                Export layout log
              </Button>
              <AiLayoutControls adaptive={adaptive} />
              <div className="ml-auto max-w-full text-xs text-muted-foreground">
                {adaptive.runs.length > 0 ? (
                  <Select
                    items={adaptive.runs.map((run) => ({
                      value: `${run.planId}/${run.stepId}`,
                      label: `${run.planId} / ${run.stepId}`,
                    }))}
                    value={
                      adaptive.selectedRunKey
                        ? `${adaptive.selectedRunKey.planId}/${adaptive.selectedRunKey.stepId}`
                        : ""
                    }
                    onValueChange={(value) => {
                      const [planId, stepId] = (value ?? "").split("/");
                      if (planId && stepId) adaptive.selectRun(planId, stepId);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label="Selected run">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectGroup>
                        {adaptive.runs.map((run) => (
                          <SelectItem
                            key={`${run.planId}/${run.stepId}`}
                            value={`${run.planId}/${run.stepId}`}
                          >
                            {run.planId} / {run.stepId}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectPopup>
                  </Select>
                ) : (
                  "No runs yet for this project."
                )}
              </div>
            </div>
          )}

          {idle ? (
            <div>
              <h2 className="sr-only">Ready for your first task</h2>
              <div data-rw="desk">
                <div data-rw="desk-lane" data-primary="true">
                  <h3>Describe a change</h3>
                  <p>
                    Say what the project should do. The coordinator drafts a plan, and nothing runs
                    until you approve it.
                  </p>
                  <Button size="lg" onClick={() => setTab("command")}>
                    Write a task
                  </Button>
                </div>
                <div data-rw="desk-lane">
                  <h3>Start from a template</h3>
                  <p>
                    Direct implementation, or your usual planner-to-implementer handoff. No planning
                    call.
                  </p>
                  <Button variant="outline" size="lg" onClick={() => setTab("frameworks")}>
                    Choose a template
                  </Button>
                </div>
              </div>
              <div data-rw="desk-note">
                <span>No active run. Existing files and chats stay in place.</span>
                <button type="button" onClick={() => setTab("projects")}>
                  Browse worktrees
                </button>
              </div>
              {adaptive.overview && adaptive.overview.worktrees.some((tree) => !tree.archived) ? (
                <section data-rw="trees" aria-labelledby="rw-trees-title">
                  <h2 id="rw-trees-title">Repository state</h2>
                  <ul>
                    {adaptive.overview.worktrees
                      .filter((tree) => !tree.archived)
                      .map((tree) => (
                        <li key={tree.worktreePath}>
                          <button
                            type="button"
                            data-rw="tree-row"
                            onClick={() => setTab("projects")}
                            aria-label={`Inspect worktree ${tree.worktreePath}`}
                          >
                            <code>{tree.branch || "detached"}</code>
                            <span data-rw="tree-folder">{projectName(tree.worktreePath)}</span>
                            <span data-rw="tree-state" data-dirty={tree.dirty}>
                              {tree.dirty ? `${tree.dirtyCount} uncommitted` : "Clean"}
                            </span>
                            <span data-rw="tree-sync">
                              {tree.ahead || tree.behind
                                ? `${tree.ahead} ahead, ${tree.behind} behind`
                                : "In step"}
                            </span>
                            <span data-rw="tree-head">{tree.head.slice(0, 7)}</span>
                          </button>
                        </li>
                      ))}
                  </ul>
                </section>
              ) : null}
            </div>
          ) : adaptive.facts ? (
            <AdaptiveWorkspaceSurface
              facts={adaptive.facts}
              callbacks={adaptive.callbacks}
              overrides={adaptive.overrides}
              busyActions={adaptive.busyActions}
              onOverride={adaptive.applyOverride}
              onEvent={adaptive.onEvent}
              candidate={adaptive.aiCandidate}
              adoptCandidate={adaptive.aiLayout.mode === "suggest"}
            />
          ) : projects.length > 0 && !adaptive.error ? (
            <div
              role="status"
              aria-label="Loading project evidence"
              className="flex flex-col gap-4 rounded-xl border border-border p-6"
            >
              <span className="text-sm text-muted-foreground">Loading project evidence…</span>
              <Skeleton className="h-8 w-2/3" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : null}
        </section>
      ) : null}

      {tab === "projects" ? (
        <section aria-label="Projects workspace">
          <ProjectsPanel
            projects={projects}
            overview={adaptive.overview}
            busy={false}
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
          {!selectedProjectId ? (
            <p role="status" className="mb-4 text-sm text-muted-foreground">
              Select a project first.{" "}
              <Link to="/" className="underline">
                Open Chats to add a project and link its folder.
              </Link>
            </p>
          ) : null}
          {providersLoading ? (
            <p role="status">Loading accounts and models…</p>
          ) : providerError ? (
            <div role="alert" className="mb-4 space-y-2">
              <p>{providerError}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setProvidersLoading(true);
                  setProviderError(null);
                  loadProviders();
                }}
              >
                Retry accounts
              </Button>
            </div>
          ) : !model ? (
            <p role="status" className="mb-4 text-sm text-muted-foreground">
              Connect an account with an available model in{" "}
              <Link to="/settings/providers" className="underline">
                Accounts & models
              </Link>
              .
            </p>
          ) : null}
          <div data-rw="composer">
            <Label htmlFor="objective">What should the project do?</Label>
            <Textarea
              id="objective"
              unstyled
              placeholder="Describe a safe, small coding change. For example: add a retry button to the failed-run notice."
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter")
                  void askCoordinator();
              }}
            />
            <div data-rw="composer-foot">
              <p>Ctrl or ⌘ + Enter to send. You approve the plan before implementation starts.</p>
              {conversationId ? (
                <Button variant="ghost" onClick={() => void refreshConversation(conversationId)}>
                  Refresh
                </Button>
              ) : null}
              <Button
                size="lg"
                disabled={
                  busy || !objective.trim() || !model || !selectedProjectId || providersLoading
                }
                onClick={() => void askCoordinator()}
              >
                {busy ? "Working…" : conversationId ? "Send to coordinator" : "Ask the coordinator"}
              </Button>
            </div>
          </div>
          <div data-rw="composer-alt">
            <span>Prefer a fixed workflow? A template skips the planning call.</span>
            <Button variant="outline" onClick={() => setTab("frameworks")}>
              Choose a template
            </Button>
            <Link to="/settings/providers" data-rw="link">
              Accounts & models
            </Link>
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
              {lastResult.unresolvedQuestions.map((question) => (
                <div
                  key={JSON.stringify([question.question, question.reason])}
                  className="mt-1 text-sm"
                >
                  {question.question}: {question.reason}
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
        <div data-rw="templates" className="space-y-4">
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

      {tab === "consumption" ? <AffordabilityPanel /> : null}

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
              No draft plan yet. Choose a template or describe a change in New task.
            </div>
          )}
          {historyError ? (
            <div
              role="alert"
              className="mt-4 space-y-2 rounded-lg border border-border bg-card p-4"
            >
              <p>{historyError}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setHistoryReload((value) => value + 1)}
              >
                Retry run history
              </Button>
            </div>
          ) : null}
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
    </WorkspaceShell>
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

const AI_MODE_LABELS = {
  off: "AI layout: off",
  shadow: "AI layout: log only",
  suggest: "AI layout: use when safe",
} as const;

/** Off by default. Shadow logs proposals; suggest renders those that pass the check. */
function AiLayoutControls({ adaptive }: { adaptive: ReturnType<typeof useAdaptiveWorkspace> }) {
  const models = adaptive.providers
    .filter((provider) => provider.enabled && provider.installed)
    .flatMap((provider) =>
      provider.models.map((model) => ({
        value: `${provider.instanceId}::${model.slug}`,
        label: `${provider.displayName} · ${model.name}`,
      })),
    );
  const { mode, instanceId, model } = adaptive.aiLayout;
  const tally = mode === "off" ? null : summarizeProposals(readLayoutLog().map((e) => e.event));
  return (
    <div data-rw="ai-layout">
      <Select
        items={Object.entries(AI_MODE_LABELS).map(([value, label]) => ({ value, label }))}
        value={mode}
        onValueChange={(value) => {
          if (value === "off" || value === "shadow" || value === "suggest") {
            adaptive.setAiLayout({ ...adaptive.aiLayout, mode: value });
          }
        }}
      >
        <SelectTrigger size="sm" aria-label="AI layout mode">
          <SelectValue />
        </SelectTrigger>
        <SelectPopup>
          <SelectGroup>
            {Object.entries(AI_MODE_LABELS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectPopup>
      </Select>
      {mode === "off" ? null : (
        <Select
          items={models}
          value={instanceId && model ? `${instanceId}::${model}` : ""}
          onValueChange={(value) => {
            const [nextInstance, nextModel] = (value ?? "").split("::");
            if (nextInstance && nextModel) {
              adaptive.setAiLayout({ mode, instanceId: nextInstance, model: nextModel });
            }
          }}
        >
          <SelectTrigger size="sm" aria-label="Model for AI layouts">
            <SelectValue placeholder="Choose a model" />
          </SelectTrigger>
          <SelectPopup>
            <SelectGroup>
              {models.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectPopup>
        </Select>
      )}
      {tally ? (
        <span className="text-xs text-muted-foreground">
          {tally.proposed} proposed · {tally.valid} passed the safety check · {tally.sameLead} led
          with the same panel as the rules
        </span>
      ) : null}
      {adaptive.aiStatus ? (
        <span role="status" className="text-xs text-muted-foreground">
          {adaptive.aiStatus}
        </span>
      ) : null}
    </div>
  );
}
