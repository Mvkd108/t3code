import { useEffect, useRef, useState } from "react";

import {
  toAdaptiveWorkspaceFacts,
  type AdaptiveWorkspaceWireBundle,
} from "../adaptive-workspace-v2/factsAdapter";
import { factsFingerprint, type AdaptiveWorkspaceFacts } from "../adaptive-workspace-v2/facts";
import { candidateFrom, compareLayouts, layoutRequestFor } from "../adaptive-workspace-v2/aiLayout";
import { evaluateCandidate } from "../adaptive-workspace-v2/evaluateCandidate";
import { generateRecipe } from "../adaptive-workspace-v2/generateRecipe";
import type { AdaptiveCallbacks } from "../adaptive-workspace-v2/components";
import {
  ACTION_KEYS,
  EMPTY_OVERRIDES,
  reduceOverrides,
  type AdaptiveWorkspaceEventSink,
  type OperatorOverrides,
  type OverrideAction,
  type WorkspaceMode,
} from "../adaptive-workspace-v2/operatorControls";

import {
  productApi,
  type AcceptanceGateWire,
  type PipelineStatusWire,
  type PlanWire,
  type ProjectInfoWire,
  type ProjectOverviewWire,
  type ProviderWire,
  type RunSummaryWire,
  type VerificationEvidenceWire,
} from "./productApi";
import {
  loadAiLayoutSettings,
  loadOverrides,
  recordLayoutEvent,
  saveAiLayoutSettings,
  saveOverrides,
  type AiLayoutSettings,
} from "./layoutLog";

export interface SelectedRunKey {
  readonly planId: string;
  readonly stepId: string;
}

export interface AdaptiveWorkspaceState {
  readonly facts: AdaptiveWorkspaceFacts | null;
  readonly projects: ReadonlyArray<ProjectInfoWire>;
  readonly selectedProjectId: string;
  readonly overview: ProjectOverviewWire | null;
  readonly runs: ProjectOverviewWire["runs"];
  readonly selectedRunKey: SelectedRunKey | null;
  readonly selectedRun: ProjectOverviewWire["runs"][number] | null;
  readonly runDetail: RunSummaryWire | null;
  readonly overrides: OperatorOverrides;
  readonly busyActions: ReadonlySet<string>;
  readonly error: string | null;
  readonly notice: string | null;
  readonly selectProject: (projectId: string) => void;
  readonly selectRun: (planId: string, stepId: string) => void;
  readonly setMode: (mode: WorkspaceMode) => void;
  readonly resetOverrides: () => void;
  readonly applyOverride: (action: OverrideAction) => void;
  readonly onEvent: AdaptiveWorkspaceEventSink;
  readonly providers: ReadonlyArray<ProviderWire>;
  readonly aiLayout: AiLayoutSettings;
  readonly setAiLayout: (settings: AiLayoutSettings) => void;
  /** A model proposal for the current facts, untrusted until the surface validates it. */
  readonly aiCandidate: unknown;
  readonly aiStatus: string | null;
  readonly clearNotice: () => void;
  readonly refreshProjectOverview: () => Promise<void>;
  readonly announce: {
    readonly error: (message: string) => void;
    readonly notice: (message: string) => void;
  };
  readonly callbacks: AdaptiveCallbacks;
}

const REFRESH_MS = 4000;
/** ponytail: one proposal per facts fingerprint, at most this often; a budget cap if usage matters. */
const AI_MIN_INTERVAL_MS = 60_000;

export function useAdaptiveWorkspace(): AdaptiveWorkspaceState {
  const [providers, setProviders] = useState<ReadonlyArray<ProviderWire>>([]);
  const [projects, setProjects] = useState<ReadonlyArray<ProjectInfoWire>>([]);
  // No project is selected until the catalogue names one. A placeholder id here
  // makes the surface poll an overview that cannot exist, so every refresh 404s
  // while the operator is shown nothing.
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [overview, setOverview] = useState<ProjectOverviewWire | null>(null);
  const [selectedRunKey, setSelectedRunKey] = useState<SelectedRunKey | null>(null);
  const [runDetail, setRunDetail] = useState<RunSummaryWire | null>(null);
  const [plan, setPlan] = useState<PlanWire | null>(null);
  const [pipeline, setPipeline] = useState<PipelineStatusWire | null>(null);
  const [evidence, setEvidence] = useState<VerificationEvidenceWire | null>(null);
  const [gate, setGate] = useState<AcceptanceGateWire | null>(null);
  const [overrides, setOverrides] = useState<OperatorOverrides>(EMPTY_OVERRIDES);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pendingRef = useRef<Set<string>>(new Set());
  const projectRef = useRef(selectedProjectId);
  const selectedKeyRef = useRef<SelectedRunKey | null>(null);

  const chooseProject = (projectId: string) => {
    projectRef.current = projectId;
    setSelectedProjectId(projectId);
    setOverrides(loadOverrides(projectId));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the provider list and project catalogue from the server once on mount
  useEffect(() => {
    productApi
      .providers()
      .then(setProviders)
      .catch(() => {});
    productApi
      .projects()
      .then((catalogue) => {
        setProjects(catalogue);
        if (catalogue[0]?.projectId) chooseProject(catalogue[0].projectId);
      })
      .catch((cause) => setDataError(`Could not load projects: ${messageOf(cause)}`));
  }, [chooseProject]);

  const refreshRun = async (key: SelectedRunKey | null) => {
    if (!key) return;
    const planId = key.planId;
    const stepId = key.stepId;
    const stillSelected = () =>
      selectedKeyRef.current?.planId === planId && selectedKeyRef.current?.stepId === stepId;
    try {
      const detail = await productApi.getRun(planId, stepId);
      if (!stillSelected()) return;
      setRunDetail(detail);
    } catch {
      // The run may not have started yet; ignore transient misses.
    }
    try {
      const nextPlan = await productApi.loadPlan(planId);
      if (!stillSelected()) return;
      setPlan(nextPlan);
    } catch {
      // The plan may not be visible yet; ignore.
    }
    try {
      const nextPipeline = await productApi.getPipeline(planId);
      if (!stillSelected()) return;
      setPipeline(nextPipeline);
    } catch {
      // No pipeline record yet; ignore.
    }
    try {
      const latest = await productApi.latestEvidence(planId, stepId);
      if (!stillSelected()) return;
      setEvidence(latest);
      const nextGate = await productApi.acceptanceGate(planId, stepId);
      if (stillSelected()) setGate(nextGate);
    } catch {
      // No evidence captured yet; ignore.
    }
  };

  const chooseRun = (key: SelectedRunKey | null) => {
    selectedKeyRef.current = key;
    setSelectedRunKey(key);
    setRunDetail(null);
    setPlan(null);
    setPipeline(null);
    setEvidence(null);
    setGate(null);
    void refreshRun(key);
  };

  const reconcileSelectedRun = (runs: ProjectOverviewWire["runs"]) => {
    const current = selectedKeyRef.current;
    if (runs.length === 0) {
      if (current) chooseRun(null);
      else setRunDetail(null);
      return;
    }
    if (
      current &&
      runs.some((run) => run.planId === current.planId && run.stepId === current.stepId)
    ) {
      return;
    }
    const active = runs.find((run) => run.state === "running" || run.state.startsWith("blocked"));
    const chosen = active ?? runs[0]!;
    chooseRun({ planId: chosen.planId, stepId: chosen.stepId });
  };

  const refreshOverview = async (projectId: string) => {
    if (!projectId) return null;
    try {
      const next = await productApi.projectOverview(projectId);
      if (projectRef.current !== projectId) return null;
      setOverview(next);
      setDataError(null);
      reconcileSelectedRun(next.runs);
      return next;
    } catch (cause) {
      if (projectRef.current === projectId) {
        setOverview(null);
        setDataError(`Could not refresh project: ${messageOf(cause)}`);
      }
      return null;
    }
  };

  // Load the overview for the selected project, then select a sensible run.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected project's overview from the server whenever the selection changes
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- state changes only after the server answers the overview request
    if (selectedProjectId) void refreshOverview(selectedProjectId);
  }, [selectedProjectId, refreshOverview]);

  // Periodic refresh keeps the surface live as the event consumer and
  // scheduler advance runs in the background.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server on an interval timer while a project is selected and clears the timer on change
  useEffect(() => {
    if (!selectedProjectId) return;
    const timer = window.setInterval(() => {
      void refreshOverview(selectedProjectId).then((next) => {
        if (!next) return;
        void refreshRun(selectedRunKey);
      });
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [selectedProjectId, refreshOverview, refreshRun, selectedRunKey]);

  const runAction = (key: string, action: () => Promise<void>) => {
    if (pendingRef.current.has(key)) return;
    pendingRef.current.add(key);
    setPending(new Set(pendingRef.current));
    void action().finally(() => {
      pendingRef.current.delete(key);
      setPending(new Set(pendingRef.current));
    });
  };

  // The identity frame must describe the run the operator selected. Reading
  // the first run in the overview made the header and the plan block name a
  // different run than the evidence below them, which is exactly the kind of
  // mismatch the safety frame exists to prevent.
  const taskLabel = runDetail?.run.planId ?? selectedRunKey?.planId ?? "";
  const instanceId = runDetail?.run.providerInstanceId ?? "";
  const providerLabel =
    providers.find((provider) => provider.instanceId === instanceId)?.displayName ?? "";
  const modelId = runDetail?.run.providerModelId ?? "";
  const modelProvider = providers.find(
    (candidate) =>
      candidate.instanceId === runDetail?.run.providerInstanceId &&
      candidate.models.some((model) => model.slug === modelId),
  );
  const modelLabel = modelProvider?.models.find((model) => model.slug === modelId)?.name ?? "";

  function deriveFacts(): AdaptiveWorkspaceFacts | null {
    if (!overview || overview.projectId !== selectedProjectId) return null;
    if (
      selectedRunKey &&
      (runDetail?.run.planId !== selectedRunKey.planId ||
        runDetail.run.stepId !== selectedRunKey.stepId)
    )
      return null;
    const project = projects.find((candidate) => candidate.projectId === selectedProjectId) ?? null;
    const run =
      overview.runs.find(
        (candidate) =>
          candidate.planId === selectedRunKey?.planId &&
          candidate.stepId === selectedRunKey?.stepId,
      ) ?? null;
    const runWorktreePath = runDetail?.run.worktreePath ?? "";
    const worktree = runWorktreePath
      ? (overview.worktrees.find((candidate) => candidate.worktreePath === runWorktreePath) ?? null)
      : (overview.worktrees[0] ?? null);
    const stepLabels: Record<string, string> = {};
    for (const step of plan?.steps ?? []) stepLabels[step.id] = step.objective;
    const bundle: AdaptiveWorkspaceWireBundle = {
      project,
      worktree,
      run,
      runDetail,
      plan,
      pipeline,
      evidence,
      gate,
      stepLabels,
      providerLabel,
      modelLabel,
      taskLabel,
      frameworkLabel: "",
    };
    return toAdaptiveWorkspaceFacts(bundle);
  }
  const facts = deriveFacts();

  const planId = selectedRunKey?.planId ?? "";
  const stepId = selectedRunKey?.stepId ?? "";
  const awaitingApproval = overview?.attention.find(
    (item) => item.kind === "awaiting-approval" && item.planId === planId,
  );
  const planFingerprint = awaitingApproval?.planFingerprint;
  const findingIds = (evidence?.reviewFindings ?? []).map((finding) => finding.id);
  const callbacks: AdaptiveCallbacks = {
    approvePlan: (projectId) => {
      void runAction(ACTION_KEYS.approvePlan, async () => {
        try {
          // The operator approves the exact plan they reviewed: the
          // fingerprint is server-computed from the stored plan, never
          // re-derived or invented by the client.
          await productApi.saveApproval(planId, {
            state: "approved",
            approvedBy: "operator",
            planFingerprint,
          });
          setNotice("Plan approved; the pipeline launches automatically.");
          await refreshOverview(projectId);
        } catch (cause) {
          setError(messageOf(cause));
        }
      });
    },
    rejectPlan: (projectId) => {
      void runAction(ACTION_KEYS.rejectPlan, async () => {
        try {
          await productApi.saveApproval(planId, {
            state: "rejected",
            approvedBy: "operator",
            rejectionReason: "rejected from the adaptive workspace",
          });
          setNotice("Plan rejected.");
          await refreshOverview(projectId);
        } catch (cause) {
          setError(messageOf(cause));
        }
      });
    },
    cancel: () => {
      void runAction(ACTION_KEYS.cancel, async () => {
        try {
          await productApi.cancelRun(planId, stepId);
          setNotice("Run cancelled.");
          await refreshOverview(selectedProjectId);
        } catch (cause) {
          setError(messageOf(cause));
        }
      });
    },
    answerQuestion: (requestId, answer) => {
      void runAction(ACTION_KEYS.answerQuestion, async () => {
        const separator = requestId.indexOf("::");
        const request =
          separator >= 0
            ? {
                requestId: requestId.slice(0, separator),
                answers: [{ questionId: requestId.slice(separator + 2), answer }],
              }
            : { requestId, answers: [{ questionId: requestId, answer }] };
        try {
          await productApi.answerQuestion(planId, stepId, request);
          await refreshRun(selectedKeyRef.current);
        } catch (cause) {
          setError(messageOf(cause));
        }
      });
    },
    grantPermission: (requestId, decision) => {
      void runAction(ACTION_KEYS.grantPermission, async () => {
        try {
          await productApi.answerPermission(planId, stepId, { requestId, decision });
          await refreshRun(selectedKeyRef.current);
        } catch (cause) {
          setError(messageOf(cause));
        }
      });
    },
    decideRecovery: (decision) => {
      void runAction(
        decision === "resume" ? ACTION_KEYS.recoveryResume : ACTION_KEYS.recoveryFail,
        async () => {
          try {
            await productApi.decideRecovery(planId, stepId, {
              decision,
              reason: `operator decision from the adaptive workspace: ${decision}`,
            });
            setNotice(`Recovery decision recorded: ${decision}.`);
            await refreshOverview(selectedProjectId);
          } catch (cause) {
            setError(messageOf(cause));
          }
        },
      );
    },
    accept: () => {
      void runAction(ACTION_KEYS.accept, async () => {
        try {
          await productApi.saveAcceptance({
            runId: planId,
            stepId,
            accepted: true,
            decidedBy: "operator",
            note: "accepted from the adaptive workspace",
          });
          setNotice("Result accepted.");
          await refreshOverview(selectedProjectId);
        } catch (cause) {
          setError(messageOf(cause));
        }
      });
    },
    reject: () => {
      void runAction(ACTION_KEYS.reject, async () => {
        try {
          await productApi.saveAcceptance({
            runId: planId,
            stepId,
            accepted: false,
            decidedBy: "operator",
            note: "rejected from the adaptive workspace",
          });
          setNotice("Result rejected.");
          await refreshOverview(selectedProjectId);
        } catch (cause) {
          setError(messageOf(cause));
        }
      });
    },
    verify: () => {
      void runAction(ACTION_KEYS.verify, async () => {
        try {
          const captured = await productApi.verifyRun(planId, stepId);
          setEvidence(captured);
          setGate(await productApi.acceptanceGate(planId, stepId));
          setNotice("Verification captured.");
        } catch (cause) {
          setError(messageOf(cause));
        }
      });
    },
    requestCorrection: () => {
      void runAction(ACTION_KEYS.requestCorrection, async () => {
        try {
          await productApi.createCorrection(planId, stepId, {
            planId: `corr-${planId}`,
            findingIds,
            objective: `correct ${planId} after review`,
          });
          setNotice("Correction plan created; it awaits approval.");
        } catch (cause) {
          setError(messageOf(cause));
        }
      });
    },
  };

  const selectProject = (projectId: string) => {
    chooseProject(projectId);
    setOverview(null);
    if (selectedKeyRef.current) chooseRun(null);
  };

  const selectRun = (planId: string, stepId: string) => {
    chooseRun({ planId, stepId });
  };

  const [aiLayout, setAiLayoutState] = useState<AiLayoutSettings>(loadAiLayoutSettings);
  const [aiProposal, setAiProposal] = useState<{ fingerprint: string; candidate: unknown } | null>(
    null,
  );
  const [aiStatus, setAiStatus] = useState<string | null>(null);
  const aiRequestRef = useRef<{ fingerprint: string; at: number } | null>(null);

  const setAiLayout = (settings: AiLayoutSettings) => {
    setAiLayoutState(settings);
    saveAiLayoutSettings(settings);
    setAiStatus(null);
  };

  // Ask the chosen model for a proposal when the review state changes. Never
  // while a run is streaming (the state changes every few seconds) and never
  // during render; the surface validates whatever comes back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the chosen model on the server for a layout proposal when the review facts change
  useEffect(() => {
    if (aiLayout.mode === "off" || !aiLayout.instanceId || !aiLayout.model || !facts) return;
    if (facts.run.state === "running") return;
    const fingerprint = factsFingerprint(facts);
    const last = aiRequestRef.current;
    if (last && (last.fingerprint === fingerprint || Date.now() - last.at < AI_MIN_INTERVAL_MS)) {
      return;
    }
    aiRequestRef.current = { fingerprint, at: Date.now() };
    const projectId = projectRef.current;
    const settings = aiLayout;
    setAiStatus("Asking the model for a layout…");
    productApi
      .suggestLayout({
        instanceId: settings.instanceId,
        model: settings.model,
        ...layoutRequestFor(facts),
      })
      .then((reply) => {
        const candidate = candidateFrom(reply.blocks, facts);
        const evaluated = evaluateCandidate(candidate, facts);
        const rules = generateRecipe(facts).recipe;
        const fit = evaluated.candidate ? compareLayouts(rules, evaluated.candidate) : null;
        recordLayoutEvent(projectId, {
          type: "candidate-evaluated",
          fingerprint,
          model: `${settings.instanceId}/${settings.model}`,
          valid: evaluated.validation.ok,
          fallbackReason: evaluated.fallbackReason,
          agreement: fit?.agreement ?? 0,
          sameLead: fit?.sameLead ?? false,
          adopted: settings.mode === "suggest" && evaluated.validation.ok,
        });
        setAiProposal({ fingerprint, candidate });
        setAiStatus(
          evaluated.validation.ok
            ? null
            : `The model's layout failed the safety check: ${evaluated.fallbackReason ?? "invalid"}.`,
        );
      })
      .catch((cause) => setAiStatus(`No AI layout: ${messageOf(cause)}`));
  }, [aiLayout, facts]);

  const aiCandidate =
    aiLayout.mode === "suggest" && facts && aiProposal?.fingerprint === factsFingerprint(facts)
      ? aiProposal.candidate
      : undefined;

  const onEvent: AdaptiveWorkspaceEventSink = (event) =>
    recordLayoutEvent(projectRef.current, event);

  const applyOverride = (action: OverrideAction) => {
    const projectId = projectRef.current;
    const next = reduceOverrides(overrides, action, emptyFactsFor(facts));
    if (next === overrides) return;
    setOverrides(next);
    saveOverrides(projectId, next);
    recordLayoutEvent(
      projectId,
      action.type === "set-mode"
        ? { type: "mode-changed", mode: action.mode }
        : { type: "arrangement-overridden", overrides: next },
    );
  };

  const setMode = (mode: WorkspaceMode) => applyOverride({ type: "set-mode", mode });

  const resetOverrides = () => applyOverride({ type: "reset" });

  const clearNotice = () => setNotice(null);

  const refreshProjectOverview = async () => {
    if (!selectedProjectId) {
      const catalogue = await productApi.projects().catch((cause: unknown) => {
        setDataError(`Could not load projects: ${messageOf(cause)}`);
        return null;
      });
      if (!catalogue) return;
      setProjects(catalogue);
      setDataError(null);
      const firstProjectId = catalogue[0]?.projectId;
      if (!projectRef.current && firstProjectId) chooseProject(firstProjectId);
      return;
    }
    await refreshOverview(selectedProjectId);
  };

  const announce = {
    error: (message: string) => setError(message),
    notice: (message: string) => setNotice(message),
  };

  const runs = overview?.runs ?? [];
  const selectedRun =
    runs.find(
      (candidate) =>
        candidate.planId === selectedRunKey?.planId && candidate.stepId === selectedRunKey?.stepId,
    ) ?? null;

  return {
    facts,
    projects,
    selectedProjectId,
    overview,
    runs,
    selectedRunKey,
    selectedRun,
    runDetail,
    overrides,
    busyActions: pending,
    error: dataError ?? error,
    notice,
    selectProject,
    selectRun,
    setMode,
    resetOverrides,
    applyOverride,
    onEvent,
    providers,
    aiLayout,
    setAiLayout,
    aiCandidate,
    aiStatus,
    clearNotice,
    refreshProjectOverview,
    announce,
    callbacks,
  };
}

function emptyFactsFor(facts: AdaptiveWorkspaceFacts | null): AdaptiveWorkspaceFacts {
  if (facts) return facts;
  return {
    factsSchemaVersion: 1,
    identity: {
      projectId: "",
      projectLabel: "",
      worktreePath: "",
      worktreeLabel: "",
      branch: "",
      baseRef: "",
      taskLabel: "",
      frameworkLabel: "",
      providerLabel: "",
      modelLabel: "",
      runLabel: "",
    },
    plan: { approvalState: "none", riskLevel: "low", materialRisks: [] },
    pipeline: { state: "none", steps: [] },
    run: { state: "none", message: "", errorDetail: "" },
    delivery: { certainty: "confirmed", recoveryState: "none" },
    questions: [],
    permissions: [],
    change: { files: [], sensitivePaths: [], generatedFiles: [] },
    evidence: { captured: false, current: false, stale: false, fingerprint: "", capturedAt: "" },
    checks: { required: [], advisory: [] },
    conflicts: [],
    findings: [],
    agentActivity: { state: "none", claims: [] },
    acceptance: { state: "none", history: [] },
    corrections: [],
    actions: { approvePlan: false, cancel: false, requestRecovery: false, accept: false },
  };
}

function messageOf(cause: unknown): string {
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    return String((cause as { readonly message: unknown }).message);
  }
  return String(cause);
}
