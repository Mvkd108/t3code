/**
 * Review Workspace command surface.
 *
 * A project-centred workspace for supervising coding agents: the coordinator
 * conversation and draft plan, the run workspace, and the verify/acceptance
 * surface. This is the product's own interface — not a clone of the T3 chat —
 * built on the authenticated product HTTP endpoints.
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
import { Separator } from "~/components/ui/separator";
import { Textarea } from "~/components/ui/textarea";

import {
  productApi,
  type AcceptanceGateWire,
  type ConversationResultWire,
  type ConversationViewWire,
  type PipelineStatusWire,
  type ProjectInfoWire,
  type ProjectOverviewWire,
  type ProviderWire,
  type RunEntryWire,
  type RunHistoryEntryWire,
  type RunSummaryWire,
  type VerificationEvidenceWire,
} from "./productApi";

type Tab = "projects" | "command" | "plan" | "run" | "verify";

interface PlanStepWire {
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

interface DraftPlanWire {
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

export function WorkspacePage() {
  const [tab, setTab] = useState<Tab>("command");
  const [providers, setProviders] = useState<ReadonlyArray<ProviderWire>>([]);
  const [projects, setProjects] = useState<ReadonlyArray<ProjectInfoWire>>([]);
  const [projectId, setProjectId] = useState("project-1");
  const [model, setModel] = useState<string>("");
  const [objective, setObjective] = useState("");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversation, setConversation] = useState<ConversationViewWire | null>(null);
  const [lastResult, setLastResult] = useState<ConversationResultWire | null>(null);
  const [runs, setRuns] = useState<ReadonlyArray<RunEntryWire>>([]);
  const [runDetail, setRunDetail] = useState<RunSummaryWire | null>(null);
  const [evidence, setEvidence] = useState<VerificationEvidenceWire | null>(null);
  const [gate, setGate] = useState<AcceptanceGateWire | null>(null);
  const [pipeline, setPipeline] = useState<PipelineStatusWire | null>(null);
  const [runHistory, setRunHistory] = useState<ReadonlyArray<RunHistoryEntryWire>>([]);
  const [projectOverview, setProjectOverview] = useState<ProjectOverviewWire | null>(null);
  const [projectBusy, setProjectBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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
    productApi.projects().then((catalogue) => {
      setProjects(catalogue);
      if (catalogue[0]?.projectId) setProjectId(catalogue[0].projectId);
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

  const askCoordinator = async () => {
    if (!objective.trim() || !model) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const [instanceId, modelId] = model.split("/");
      const id = conversationId ?? `conv-${Date.now().toString(36)}`;
      const result = conversationId
        ? await productApi.sendMessage({ conversationId: id, content: objective })
        : await productApi.startConversation({
            conversationId: id,
            projectId,
            objective,
            coordinatorModel: { providerInstanceId: instanceId, providerModelId: modelId },
          });
      setConversationId(id);
      setLastResult(result);
      if (result.draftPlan) setTab("plan");
      setObjective("");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const approvePlan = async (planId: string) => {
    setBusy(true);
    setError(null);
    try {
      await productApi.saveApproval(planId, {
        state: "approved",
        approvedBy: "operator",
        planFingerprint: lastResult?.draftPlanFingerprint ?? undefined,
      });
      setNotice(`Plan ${planId} approved. Start the run from the Run tab.`);
      setTab("run");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const rejectPlan = async (planId: string) => {
    setBusy(true);
    setError(null);
    try {
      await productApi.saveApproval(planId, {
        state: "rejected",
        approvedBy: "operator",
        rejectionReason: "rejected from the workspace",
      });
      setNotice(`Plan ${planId} rejected.`);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const startRun = async (planId: string, stepId: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await productApi.startRun({
        planId,
        stepId,
        commandId: `cmd-${Date.now().toString(36)}`,
        projectId,
      });
      setRunDetail(result);
      await refreshRuns();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const answer = async (kind: "question" | "permission", requestId: string, answer: unknown) => {
    if (!runDetail) return;
    setBusy(true);
    setError(null);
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
      setError(messageOf(cause));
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
      setError(messageOf(cause));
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
    setError(null);
    try {
      await productApi.decideRecovery(planId, stepId, { decision, reason });
      setNotice(
        decision === "resume"
          ? "Delivery confirmed; the run continues."
          : `Run ended (${decision}).`,
      );
      await refreshRuns();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (planId: string, stepId: string) => {
    setBusy(true);
    setError(null);
    try {
      const evidence = await productApi.verifyRun(planId, stepId);
      setEvidence(evidence);
      setGate(await productApi.acceptanceGate(planId, stepId));
      setTab("verify");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const accept = async (accepted: boolean) => {
    if (!runDetail) return;
    setBusy(true);
    setError(null);
    try {
      await productApi.saveAcceptance({
        runId: runDetail.run.planId,
        stepId: runDetail.run.stepId,
        accepted,
        decidedBy: "operator",
        note: accepted ? "accepted from the workspace" : "rejected from the workspace",
      });
      setNotice(accepted ? "Result accepted." : "Result rejected.");
      setGate(await productApi.acceptanceGate(runDetail.run.planId, runDetail.run.stepId));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const refreshProjectOverview = useCallback(async (id: string) => {
    setProjectBusy(true);
    try {
      setProjectOverview(await productApi.projectOverview(id));
    } catch {
      // The project may not be registered yet; ignore transient misses.
    } finally {
      setProjectBusy(false);
    }
  }, []);

  const setWorktreeArchived = async (worktreePath: string, archived: boolean) => {
    if (!projectOverview) return;
    setProjectBusy(true);
    setError(null);
    try {
      if (archived) {
        await productApi.archiveWorktree(projectOverview.projectId, worktreePath);
      } else {
        await productApi.restoreWorktree(projectOverview.projectId, worktreePath);
      }
      setNotice(archived ? "Worktree archived (files untouched)." : "Worktree restored.");
      await refreshProjectOverview(projectOverview.projectId);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setProjectBusy(false);
    }
  };

  useEffect(() => {
    if (projectId && tab === "projects") void refreshProjectOverview(projectId);
  }, [projectId, tab, refreshProjectOverview]);

  const draftPlan = useMemo<DraftPlanWire | undefined>(() => {
    if (!lastResult?.draftPlan) return undefined;
    return lastResult.draftPlan as unknown as DraftPlanWire;
  }, [lastResult]);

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

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-6 py-4">
          <div className="flex items-baseline gap-2">
            <h1 className="text-lg font-semibold tracking-tight">Review Workspace</h1>
            <span className="text-xs text-muted-foreground">supervised coding agents</span>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <Label className="text-xs text-muted-foreground">Project</Label>
            {projects.length > 0 ? (
              <Select
                value={projectId}
                onValueChange={(value) => {
                  if (value) setProjectId(value);
                }}
                aria-label="Project"
              >
                {projects.map((project) => (
                  <SelectItem key={project.projectId} value={project.projectId}>
                    {project.workspaceRoot}
                  </SelectItem>
                ))}
              </Select>
            ) : (
              <Input
                className="w-40"
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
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
              {" "}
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
            <Badge
              variant={
                runs.some((entry) => entry.state.startsWith("blocked")) ? "warning" : "outline"
              }
            >
              {runs.some((entry) => entry.state.startsWith("blocked"))
                ? "Action needed"
                : "Monitoring"}
            </Badge>
          </div>
        </div>
      </header>

      <nav className="border-b border-border">
        <div
          className="mx-auto flex max-w-6xl gap-1 px-6 py-2"
          role="tablist"
          aria-label="Workspace sections"
        >
          {(
            [
              ["projects", "Projects"],
              ["command", "Command"],
              ["plan", "Plan"],
              ["run", "Run"],
              ["verify", "Verify"],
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

      <main className="mx-auto max-w-6xl px-6 py-6">
        {error ? (
          <div
            className="mb-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive-foreground"
            role="alert"
          >
            {error}
          </div>
        ) : null}
        {notice ? (
          <div
            className="mb-4 rounded-lg border border-success/40 bg-success/5 p-3 text-sm text-success-foreground"
            role="status"
          >
            {notice}
          </div>
        ) : null}

        {tab === "projects" ? (
          <section aria-label="Projects workspace">
            <ProjectsPanel
              projects={projects}
              selectedProjectId={projectId}
              overview={projectOverview}
              busy={projectBusy}
              onSelectProject={(id) => setProjectId(id)}
              onArchive={(worktreePath, archived) =>
                void setWorktreeArchived(worktreePath, archived)
              }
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
                      <Badge variant={stateTone(entry.state)}>{stateText(entry.state)}</Badge>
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
                    .catch((cause) => setError(messageOf(cause)))
                    .finally(() => setBusy(false));
                }}
                onCancel={(planId) => {
                  setBusy(true);
                  void productApi
                    .cancelPipeline(planId)
                    .then((status) => setPipeline(status))
                    .catch((cause) => setError(messageOf(cause)))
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
              />
            </div>
            {runHistory.length > 0 ? (
              <div className="mt-4 rounded-lg border border-border bg-card p-4">
                <h3 className="text-sm font-medium">Run history</h3>
                <ul className="mt-2 space-y-1">
                  {runHistory.map((entry) => (
                    <li
                      key={`${entry.runId}/${entry.stepId}`}
                      className="flex flex-wrap items-center gap-2 text-sm"
                    >
                      <Badge variant={stateTone(entry.state)}>{stateText(entry.state)}</Badge>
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
            {evidence ? (
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold">Verification evidence</h2>
                  <Badge variant="outline">{evidence.currentRef}</Badge>
                  <Badge variant="outline">{evidence.baseRef}</Badge>
                </div>
                <p className="mt-1 font-mono text-xs text-muted-foreground">
                  {evidence.diffFingerprint}
                </p>
                <Separator className="my-3" />
                <h3 className="text-sm font-medium">Changed files</h3>
                <ul className="mt-1 space-y-1">
                  {evidence.changedFiles.length === 0 ? (
                    <li className="text-sm text-muted-foreground">No working-tree changes.</li>
                  ) : (
                    evidence.changedFiles.map((file) => (
                      <li key={file} className="font-mono text-xs">
                        {file}
                      </li>
                    ))
                  )}
                </ul>
                {evidence.conflicts.length > 0 ? (
                  <div className="mt-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
                    <div className="text-sm font-medium text-destructive-foreground">
                      Unresolved conflicts
                    </div>
                    {evidence.conflicts.map((conflict) => (
                      <div key={conflict.path} className="font-mono text-xs">
                        {conflict.path}
                      </div>
                    ))}
                  </div>
                ) : null}
                <Separator className="my-3" />
                <h3 className="text-sm font-medium">Trusted checks</h3>
                <ul className="mt-1 space-y-1">
                  {evidence.trustedCheckResults.length === 0 ? (
                    <li className="text-sm text-muted-foreground">
                      No required checks were configured.
                    </li>
                  ) : (
                    evidence.trustedCheckResults.map((result) => (
                      <li key={result.checkId} className="flex items-center gap-2 text-sm">
                        <Badge variant={result.status === "passed" ? "success" : "destructive"}>
                          {result.status}
                        </Badge>
                        {result.checkId}
                        {typeof result.exitCode === "number" ? ` (exit ${result.exitCode})` : ""}
                      </li>
                    ))
                  )}
                </ul>
                {evidence.reviewFindings.length > 0 ? (
                  <>
                    <Separator className="my-3" />
                    <h3 className="text-sm font-medium">Review findings</h3>
                    <ul className="mt-1 space-y-1">
                      {evidence.reviewFindings.map((finding) => (
                        <li key={finding.id} className="text-sm">
                          <Badge
                            variant={finding.severity === "blocking" ? "destructive" : "warning"}
                          >
                            {finding.severity}
                          </Badge>{" "}
                          {finding.summary}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                <Separator className="my-3" />
                {gate ? (
                  <div className="mb-3">
                    <div className="text-sm">
                      {gate.allowed ? (
                        <span className="text-success-foreground">Ready for your decision.</span>
                      ) : (
                        <span className="text-warning-foreground">Acceptance is blocked:</span>
                      )}
                    </div>
                    {!gate.allowed ? (
                      <ul className="mt-1 list-inside list-disc text-xs text-muted-foreground">
                        {gate.reasons.map((reason, index) => (
                          <li key={index}>{reason}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy} onClick={() => void accept(true)}>
                    Accept the result
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={() => void accept(false)}>
                    Reject with a note
                  </Button>
                  <Button variant="ghost" disabled={busy} onClick={() => setTab("command")}>
                    Request correction
                  </Button>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                No evidence yet. Run a step and press Verify.
              </div>
            )}
          </section>
        ) : null}
      </main>
    </div>
  );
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

function messageOf(cause: unknown): string {
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    return String((cause as { readonly message: unknown }).message);
  }
  return String(cause);
}
