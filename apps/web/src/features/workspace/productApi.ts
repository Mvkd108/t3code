/**
 * Product API client for the Review Workspace command surface.
 *
 * Talks to the authenticated product HTTP endpoints (`/api/product/*`).
 * Same-origin browser requests carry the environment session cookie; the
 * product endpoints require `EnvironmentAuthenticatedAuth`.
 */

export interface ProductApiFailure {
  readonly status: number;
  readonly kind?: string | undefined;
  readonly message: string;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  const body = (await response.json().catch(() => null)) as
    | (T & { readonly message?: string | undefined; readonly code?: string | undefined })
    | { readonly message?: string | undefined; readonly code?: string | undefined }
    | null;
  if (!response.ok || body === null) {
    const failure: ProductApiFailure = {
      status: response.status,
      message:
        (body as { readonly message?: string | undefined } | null)?.message ??
        `request failed with status ${response.status}`,
    };
    throw failure;
  }
  return body as T;
}

const post = <T>(path: string, payload: unknown): Promise<T> =>
  api<T>(path, { method: "POST", body: JSON.stringify(payload) });

const get = <T>(path: string): Promise<T> => api<T>(path);

export interface ProviderWire {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly status: string;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly name: string;
    readonly aliases?: ReadonlyArray<string> | undefined;
    readonly available: boolean;
  }>;
}

export const productApi = {
  providers: (): Promise<ReadonlyArray<ProviderWire>> => get("/api/product/providers"),
  projects: (): Promise<ReadonlyArray<ProjectInfoWire>> => get("/api/product/projects"),
  projectOverview: (projectId: string) =>
    get<ProjectOverviewWire>(`/api/product/projects/${projectId}/overview`),
  archiveWorktree: (projectId: string, worktreePath: string) =>
    post<null>(`/api/product/projects/${projectId}/worktrees/archive`, { worktreePath }),
  restoreWorktree: (projectId: string, worktreePath: string) =>
    post<null>(`/api/product/projects/${projectId}/worktrees/restore`, { worktreePath }),
  startConversation: (payload: unknown) =>
    post<ConversationResultWire>("/api/product/conversations/start", payload),
  sendMessage: (payload: unknown) =>
    post<ConversationResultWire>("/api/product/conversations/message", payload),
  getConversation: (conversationId: string) =>
    get<ConversationViewWire>(`/api/product/conversations/${conversationId}`),
  saveApproval: (planId: string, payload: unknown) =>
    post<null>(`/api/product/plans/${planId}/approval`, payload),
  startRun: (payload: unknown) => post<RunSummaryWire>("/api/product/runs/start", payload),
  getRun: (planId: string, stepId: string) =>
    get<RunSummaryWire>(`/api/product/runs/${planId}/${stepId}`),
  answerQuestion: (planId: string, stepId: string, payload: unknown) =>
    post<null>(`/api/product/runs/${planId}/${stepId}/question/answer`, payload),
  answerPermission: (planId: string, stepId: string, payload: unknown) =>
    post<null>(`/api/product/runs/${planId}/${stepId}/permission/answer`, payload),
  cancelRun: (planId: string, stepId: string) =>
    post<null>(`/api/product/runs/${planId}/${stepId}/cancel`, {}),
  decideRecovery: (planId: string, stepId: string, payload: unknown) =>
    post<null>(`/api/product/runs/${planId}/${stepId}/recovery`, payload),
  reconcileRuns: () => get<ReadonlyArray<RunEntryWire>>("/api/product/runs/reconcile"),
  listPlanRuns: (planId: string) =>
    get<ReadonlyArray<RunHistoryEntryWire>>(`/api/product/plans/${planId}/runs`),
  verifyRun: (planId: string, stepId: string) =>
    post<VerificationEvidenceWire>(`/api/product/runs/${planId}/${stepId}/verify`, {}),
  latestEvidence: (planId: string, stepId: string) =>
    get<VerificationEvidenceWire>(`/api/product/runs/${planId}/${stepId}/evidence`),
  acceptanceGate: (planId: string, stepId: string) =>
    get<AcceptanceGateWire>(`/api/product/runs/${planId}/${stepId}/acceptance-gate`),
  saveAcceptance: (payload: unknown) => post<null>("/api/product/acceptance", payload),
  startPipeline: (planId: string) =>
    post<PipelineStatusWire>(`/api/product/plans/${planId}/start`, {}),
  getPipeline: (planId: string) => get<PipelineStatusWire>(`/api/product/plans/${planId}/pipeline`),
  cancelPipeline: (planId: string) =>
    post<PipelineStatusWire>(`/api/product/plans/${planId}/cancel`, {}),
};

export interface StepPipelineStatusWire {
  readonly stepId: string;
  readonly state: string;
  readonly runState?: string | undefined;
  readonly dependencies: ReadonlyArray<string>;
  readonly worktreePath?: string | undefined;
  readonly errorDetail?: string | undefined;
}

export interface ProjectInfoWire {
  readonly projectId: string;
  readonly workspaceRoot: string;
}

export interface ProjectOverviewWire {
  readonly projectId: string;
  readonly workspaceRoot: string;
  readonly worktrees: ReadonlyArray<{
    readonly worktreePath: string;
    readonly head: string;
    readonly branch: string;
    readonly dirty: boolean;
    readonly dirtyCount: number;
    readonly ahead: number;
    readonly behind: number;
    readonly archived: boolean;
    readonly archivedAt?: string | undefined;
  }>;
  readonly runs: ReadonlyArray<{
    readonly runId: string;
    readonly stepId: string;
    readonly planId: string;
    readonly state: string;
    readonly providerInstanceId: string;
    readonly providerModelId: string;
    readonly createdAt: string;
    readonly terminalAt?: string | undefined;
    readonly errorDetail?: string | undefined;
    readonly evidenceStale?: boolean | undefined;
    readonly accepted?: boolean | undefined;
    readonly decidedAt?: string | undefined;
  }>;
  readonly attention: ReadonlyArray<{
    readonly kind: string;
    readonly planId: string;
    readonly stepId?: string | undefined;
    readonly worktreePath?: string | undefined;
    readonly detail?: string | undefined;
  }>;
}

export interface RunHistoryEntryWire {
  readonly runId: string;
  readonly stepId: string;
  readonly state: string;
  readonly providerInstanceId: string;
  readonly providerModelId: string;
  readonly worktreePath: string;
  readonly createdAt: string;
  readonly terminalAt?: string | undefined;
  readonly errorDetail?: string | undefined;
}

export interface PipelineStatusWire {
  readonly planId: string;
  readonly state: string;
  readonly approvalState: string;
  readonly startedAt?: string | undefined;
  readonly terminalAt?: string | undefined;
  readonly steps: ReadonlyArray<StepPipelineStatusWire>;
}

export interface ConversationResultWire {
  readonly messageId: string;
  readonly reply: string;
  readonly output: {
    readonly type: "proposal" | "chat" | "question";
    readonly message?: string | undefined;
    readonly question?: string | undefined;
    readonly reason?: string | undefined;
  };
  readonly conversation: {
    readonly conversationId: string;
    readonly projectId: string;
    readonly objective: string;
    readonly state: string;
    readonly activePlanId?: string | undefined;
  };
  readonly draftPlan?: unknown;
  readonly draftPlanFingerprint?: string | undefined;
  readonly unresolvedQuestions: ReadonlyArray<{
    readonly question: string;
    readonly reason: string;
  }>;
  readonly rejection?: string | undefined;
}

export interface ConversationViewWire {
  readonly conversation: {
    readonly conversationId: string;
    readonly projectId: string;
    readonly objective: string;
    readonly state: string;
    readonly activePlanId?: string | undefined;
    readonly coordinatorModel: {
      readonly providerInstanceId: string;
      readonly providerModelId: string;
    };
  };
  readonly messages: ReadonlyArray<{
    readonly messageId: string;
    readonly role: string;
    readonly content: string;
    readonly createdAt: string;
  }>;
}

export interface RunEntryWire {
  readonly runId: string;
  readonly stepId: string;
  readonly state: string;
}

export interface RunSummaryWire {
  readonly run: {
    readonly runId: string;
    readonly planId: string;
    readonly stepId: string;
    readonly state: string;
    readonly worktreePath: string;
    readonly providerInstanceId: string;
    readonly providerModelId: string;
    readonly harnessSessionId?: string | undefined;
    readonly message: string;
    readonly createdAt: string;
    readonly terminalAt?: string | undefined;
    readonly errorDetail?: string | undefined;
  };
  readonly events: ReadonlyArray<{ readonly kind: string; readonly at: string }>;
}

export interface VerificationEvidenceWire {
  readonly evidenceId: string;
  readonly runId: string;
  readonly worktreePath: string;
  readonly baseRef: string;
  readonly currentRef: string;
  readonly diffFingerprint: string;
  readonly changedFiles: ReadonlyArray<string>;
  readonly conflicts: ReadonlyArray<{ readonly path: string; readonly message: string }>;
  readonly trustedCheckResults: ReadonlyArray<{
    readonly checkId: string;
    readonly status: string;
    readonly exitCode?: number | undefined;
    readonly boundFingerprint: string;
  }>;
  readonly reviewFindings: ReadonlyArray<{
    readonly id: string;
    readonly severity: string;
    readonly summary: string;
    readonly path?: string | undefined;
  }>;
  readonly capturedAt: string;
}

export interface AcceptanceGateWire {
  readonly allowed: boolean;
  readonly reasons: ReadonlyArray<string>;
}
