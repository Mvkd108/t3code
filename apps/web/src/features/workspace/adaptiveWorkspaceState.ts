/**
 * Adaptive Workspace — live state for the `/workspace` surface.
 *
 * Owns the authenticated product data the surface needs and derives
 * `AdaptiveWorkspaceFacts` through the adapter boundary. This is a data and
 * action module only: it never renders, never calls a provider during render,
 * and keeps the double-submission guard and operator overrides in one place so
 * `WorkspacePage` stays composition, not a monolith.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  toAdaptiveWorkspaceFacts,
  type AdaptiveWorkspaceWireBundle,
} from "../adaptive-workspace-v2/factsAdapter";
import type { AdaptiveWorkspaceFacts } from "../adaptive-workspace-v2/facts";
import type { AdaptiveCallbacks } from "../adaptive-workspace-v2/components";
import {
  ACTION_KEYS,
  EMPTY_OVERRIDES,
  reduceOverrides,
  type OperatorOverrides,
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
  readonly clearNotice: () => void;
  readonly refreshProjectOverview: () => Promise<void>;
  readonly announce: {
    readonly error: (message: string) => void;
    readonly notice: (message: string) => void;
  };
  readonly callbacks: AdaptiveCallbacks;
}

const REFRESH_MS = 4000;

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
  const [notice, setNotice] = useState<string | null>(null);
  const pendingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    productApi
      .providers()
      .then(setProviders)
      .catch(() => {});
    productApi.projects().then((catalogue) => {
      setProjects(catalogue);
      if (catalogue[0]?.projectId) setSelectedProjectId(catalogue[0].projectId);
    });
  }, []);

  const refreshOverview = useCallback(async (projectId: string) => {
    if (!projectId) return null;
    try {
      const next = await productApi.projectOverview(projectId);
      setOverview((current) => (current?.projectId === next.projectId ? next : next));
      return next;
    } catch {
      return null;
    }
  }, []);

  const refreshRun = useCallback(async (key: SelectedRunKey | null) => {
    if (!key) return;
    const planId = key.planId;
    const stepId = key.stepId;
    try {
      setRunDetail(await productApi.getRun(planId, stepId));
    } catch {
      // The run may not have started yet; ignore transient misses.
    }
    try {
      setPlan(await productApi.loadPlan(planId));
    } catch {
      // The plan may not be visible yet; ignore.
    }
    try {
      setPipeline(await productApi.getPipeline(planId));
    } catch {
      // No pipeline record yet; ignore.
    }
    try {
      const latest = await productApi.latestEvidence(planId, stepId);
      setEvidence(latest);
      setGate(await productApi.acceptanceGate(planId, stepId));
    } catch {
      // No evidence captured yet; ignore.
    }
  }, []);

  // Load the overview for the selected project, then select a sensible run.
  useEffect(() => {
    if (!selectedProjectId) {
      setOverview(null);
      return;
    }
    void refreshOverview(selectedProjectId);
  }, [selectedProjectId, refreshOverview]);

  useEffect(() => {
    if (!overview) return;
    const runs = overview.runs;
    if (runs.length === 0) {
      setSelectedRunKey(null);
      setRunDetail(null);
      return;
    }
    setSelectedRunKey((current) => {
      if (
        current &&
        runs.some((run) => run.planId === current.planId && run.stepId === current.stepId)
      ) {
        return current;
      }
      const active = runs.find((run) => run.state === "running" || run.state.startsWith("blocked"));
      const chosen = active ?? runs[0]!;
      return { planId: chosen.planId, stepId: chosen.stepId };
    });
  }, [overview]);

  useEffect(() => {
    void refreshRun(selectedRunKey);
  }, [selectedRunKey, refreshRun]);

  // Periodic refresh keeps the surface live as the event consumer and
  // scheduler advance runs in the background.
  useEffect(() => {
    if (!selectedProjectId) return;
    const timer = window.setInterval(() => {
      void refreshOverview(selectedProjectId).then((next) => {
        if (!next) return;
        setSelectedRunKey((current) => {
          if (current) return current;
          const runs = next.runs;
          if (runs.length === 0) return null;
          const active = runs.find(
            (run) => run.state === "running" || run.state.startsWith("blocked"),
          );
          const chosen = active ?? runs[0]!;
          return { planId: chosen.planId, stepId: chosen.stepId };
        });
        void refreshRun(selectedRunKey);
      });
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [selectedProjectId, refreshOverview, refreshRun, selectedRunKey]);

  const runAction = useCallback((key: string, action: () => Promise<void>) => {
    if (pendingRef.current.has(key)) return;
    pendingRef.current.add(key);
    setPending(new Set(pendingRef.current));
    void action().finally(() => {
      pendingRef.current.delete(key);
      setPending(new Set(pendingRef.current));
    });
  }, []);

  // The identity frame must describe the run the operator selected. Reading
  // the first run in the overview made the header and the plan block name a
  // different run than the evidence below them, which is exactly the kind of
  // mismatch the safety frame exists to prevent.
  const taskLabel = useMemo(
    () => runDetail?.run.planId ?? selectedRunKey?.planId ?? "",
    [runDetail, selectedRunKey],
  );
  const providerLabel = useMemo(() => {
    const instanceId = runDetail?.run.providerInstanceId ?? "";
    return providers.find((provider) => provider.instanceId === instanceId)?.displayName ?? "";
  }, [providers, runDetail]);
  const modelLabel = useMemo(() => {
    const modelId = runDetail?.run.providerModelId ?? "";
    const provider = providers.find(
      (candidate) =>
        candidate.instanceId === runDetail?.run.providerInstanceId &&
        candidate.models.some((model) => model.slug === modelId),
    );
    return provider?.models.find((model) => model.slug === modelId)?.name ?? "";
  }, [providers, runDetail]);

  const facts = useMemo<AdaptiveWorkspaceFacts | null>(() => {
    if (!overview) return null;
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
  }, [
    overview,
    projects,
    selectedProjectId,
    selectedRunKey,
    runDetail,
    plan,
    pipeline,
    evidence,
    gate,
    providerLabel,
    modelLabel,
    taskLabel,
  ]);

  const selectedKeyRef = useRef(selectedRunKey);
  selectedKeyRef.current = selectedRunKey;

  const callbacks = useMemo<AdaptiveCallbacks>(() => {
    const key = selectedKeyRef.current;
    const planId = key?.planId ?? "";
    const stepId = key?.stepId ?? "";
    const awaitingApproval = overview?.attention.find(
      (item) => item.kind === "awaiting-approval" && item.planId === planId,
    );
    return {
      approvePlan: (projectId) => {
        void runAction(ACTION_KEYS.approvePlan, async () => {
          try {
            // The operator approves the exact plan they reviewed: the
            // fingerprint is server-computed from the stored plan, never
            // re-derived or invented by the client.
            await productApi.saveApproval(planId, {
              state: "approved",
              approvedBy: "operator",
              planFingerprint: awaitingApproval?.planFingerprint,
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
          try {
            const separator = requestId.indexOf("::");
            const request =
              separator >= 0
                ? {
                    requestId: requestId.slice(0, separator),
                    answers: [{ questionId: requestId.slice(separator + 2), answer }],
                  }
                : { requestId, answers: [{ questionId: requestId, answer }] };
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
            const findingIds = (evidence?.reviewFindings ?? []).map((finding) => finding.id);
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
  }, [runAction, refreshOverview, refreshRun, selectedProjectId, evidence, overview]);

  const selectProject = useCallback((projectId: string) => {
    setSelectedProjectId(projectId);
    setSelectedRunKey(null);
  }, []);

  const selectRun = useCallback((planId: string, stepId: string) => {
    setSelectedRunKey({ planId, stepId });
  }, []);

  const setMode = useCallback(
    (mode: WorkspaceMode) => {
      setOverrides((current) =>
        reduceOverrides(current, { type: "set-mode", mode }, emptyFactsFor(facts)),
      );
    },
    [facts],
  );

  const resetOverrides = useCallback(() => {
    setOverrides(EMPTY_OVERRIDES);
  }, []);

  const clearNotice = useCallback(() => setNotice(null), []);

  const refreshProjectOverview = useCallback(async () => {
    await refreshOverview(selectedProjectId);
  }, [refreshOverview, selectedProjectId]);

  const announce = useMemo(
    () => ({
      error: (message: string) => setError(message),
      notice: (message: string) => setNotice(message),
    }),
    [],
  );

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
    error,
    notice,
    selectProject,
    selectRun,
    setMode,
    resetOverrides,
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
