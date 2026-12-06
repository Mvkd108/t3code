/**
 * Product API client for the Review Workspace command surface.
 *
 * Talks to the authenticated product HTTP endpoints (`/api/product/*`).
 * Same-origin browser requests carry the environment session cookie; the
 * product endpoints require `EnvironmentAuthenticatedAuth`.
 */

import { readDesktopPrimaryBearerToken } from "~/environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "~/environments/primary/target";

export interface ProductApiFailure {
  readonly status: number;
  readonly kind?: string | undefined;
  readonly message: string;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const desktop = typeof window !== "undefined" && window.desktopBridge !== undefined;
  const token = desktop ? await readDesktopPrimaryBearerToken() : null;
  const url = desktop ? new URL(path, resolvePrimaryEnvironmentHttpUrl("/")).href : path;
  const response = await fetch(url, {
    ...init,
    credentials: desktop ? "omit" : "include",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const text = await response.text();
  const body = text.length > 0 ? parseJson(text) : null;

  if (!response.ok) {
    const failure: ProductApiFailure = {
      status: response.status,
      ...(typeof (body as { readonly code?: unknown } | null)?.code === "string"
        ? { kind: (body as { readonly code: string }).code }
        : {}),
      message:
        (typeof (body as { readonly message?: unknown } | null)?.message === "string"
          ? (body as { readonly message: string }).message
          : undefined) ??
        (typeof (body as { readonly reason?: unknown } | null)?.reason === "string"
          ? (body as { readonly reason: string }).reason
          : undefined) ??
        `request failed with status ${response.status}`,
    };
    throw failure;
  }

  // A successful endpoint that returns nothing (approval, acceptance, cancel,
  // recovery, reviewed markers) sends an empty body. Treating that as a failure
  // made every one of those calls throw after succeeding, so the follow-up
  // refresh never ran and the operator was shown an error for work that landed.
  if (body === null) {
    if (init.method !== "POST" || (text.trim() !== "" && text.trim() !== "null")) {
      throw {
        status: response.status,
        kind: "product_invalid_response",
        message: "The workspace server did not return the expected data.",
      } satisfies ProductApiFailure;
    }
    return undefined as T;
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
  /** Actionable diagnostic when the provider is not ready. */
  readonly detail?: string | undefined;
  readonly capabilities?: ReadonlyArray<string> | undefined;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly name: string;
    readonly aliases?: ReadonlyArray<string> | undefined;
    readonly available: boolean;
    readonly isDefault?: boolean | undefined;
    readonly supportedReasoningSettings?: ReadonlyArray<string> | undefined;
  }>;
}

export const productApi = {
  providers: (): Promise<ReadonlyArray<ProviderWire>> => get("/api/product/providers"),
  projects: (): Promise<ReadonlyArray<ProjectInfoWire>> => get("/api/product/projects"),
  sessionActivity: (): Promise<ReadonlyArray<ProjectSessionActivityWire>> =>
    get("/api/product/session-activity"),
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
  forceTerminateRun: (planId: string, stepId: string, payload: unknown) =>
    post<null>(`/api/product/runs/${planId}/${stepId}/force-terminate`, payload),
  confirmProviderStop: (planId: string, stepId: string) =>
    post<boolean>(`/api/product/runs/${planId}/${stepId}/provider-stop`, {}),
  reconcileRuns: () => get<ReadonlyArray<RunEntryWire>>("/api/product/runs/reconcile"),
  listPlanRuns: (planId: string) =>
    get<ReadonlyArray<RunHistoryEntryWire>>(`/api/product/plans/${planId}/runs`),
  loadPlan: (planId: string) => get<PlanWire>(`/api/product/plans/${planId}`),
  verifyRun: (planId: string, stepId: string) =>
    post<VerificationEvidenceWire>(`/api/product/runs/${planId}/${stepId}/verify`, {}),
  reviewDetail: (planId: string, stepId: string) =>
    get<ReviewDetailWire>(`/api/product/runs/${planId}/${stepId}/review`),
  perFileDiff: (planId: string, stepId: string, path: string) =>
    post<DiffResultWire>(`/api/product/runs/${planId}/${stepId}/diff`, { path }),
  setFileReviewed: (planId: string, stepId: string, path: string, reviewed: boolean) =>
    post<null>(`/api/product/runs/${planId}/${stepId}/files/reviewed`, { path, reviewed }),
  runBrowserCheck: (planId: string, stepId: string, recipeId: string) =>
    post<BrowserCheckSummaryWire>(
      `/api/product/runs/${planId}/${stepId}/browser-checks/${recipeId}/run`,
      {},
    ),
  saveBrowserCheck: (planId: string, stepId: string, recipe: unknown) =>
    post<unknown>(`/api/product/runs/${planId}/${stepId}/browser-checks`, recipe),
  browserScreenshot: (planId: string, stepId: string, recipeId: string, index: number) =>
    get<string>(
      `/api/product/runs/${planId}/${stepId}/browser-checks/${encodeURIComponent(recipeId)}/artifacts/${index}`,
    ),
  latestEvidence: (planId: string, stepId: string) =>
    get<VerificationEvidenceWire>(`/api/product/runs/${planId}/${stepId}/evidence`),
  acceptanceGate: (planId: string, stepId: string) =>
    get<AcceptanceGateWire>(`/api/product/runs/${planId}/${stepId}/acceptance-gate`),
  saveAcceptance: (payload: unknown) => post<null>("/api/product/acceptance", payload),
  createCorrection: (planId: string, stepId: string, payload: unknown) =>
    post<PlanWire>(`/api/product/runs/${planId}/${stepId}/correction`, payload),
  listCheckDefinitions: () =>
    get<ReadonlyArray<CheckDefinitionWire>>("/api/product/check-definitions"),
  listFrameworks: () => get<ReadonlyArray<FrameworkWire>>("/api/product/frameworks"),
  getFramework: (frameworkId: string) =>
    get<FrameworkWire>(`/api/product/frameworks/${frameworkId}`),
  saveFramework: (definition: unknown) => post<null>("/api/product/frameworks", definition),
  instantiateFrameworkPreset: (payload: unknown) =>
    post<FrameworkPresetWire>("/api/product/frameworks/presets", payload),
  suggestLayout: (payload: {
    instanceId: string;
    model: string;
    facts: unknown;
    blocks: ReadonlyArray<{ id: string; label: string; allowedRegions: string[] }>;
  }) =>
    post<{ blocks: ReadonlyArray<{ blockId: string; region: string; prominence: string }> }>(
      "/api/product/adaptive/layout-suggestion",
      payload,
    ),
  suggestRoute: (payload: unknown) =>
    post<RouteSuggestionWire>("/api/product/routing/suggest", payload),
  listRouteRecords: () => get<ReadonlyArray<RouteRecordWire>>("/api/product/routing/records"),
  planBudget: (planId: string) => get<PlanBudgetWire>(`/api/product/plans/${planId}/budget`),
  grantBudgetOverride: (planId: string, payload: unknown) =>
    post<null>(`/api/product/plans/${planId}/budget-override`, payload),
  buildFrameworkPlan: (frameworkId: string, payload: unknown) =>
    post<{ readonly plan: PlanWire; readonly planFingerprint: string }>(
      `/api/product/frameworks/${frameworkId}/build`,
      payload,
    ),
  startPipeline: (planId: string) =>
    post<PipelineStatusWire>(`/api/product/plans/${planId}/start`, {}),
  getPipeline: (planId: string) => get<PipelineStatusWire>(`/api/product/plans/${planId}/pipeline`),
  cancelPipeline: (planId: string) =>
    post<PipelineStatusWire>(`/api/product/plans/${planId}/cancel`, {}),
  listAffordabilityMeasurements: () =>
    get<ReadonlyArray<AffordabilityMeasurementWire>>("/api/product/affordability/measurements"),
  saveManualAffordabilityMeasurement: (payload: ManualAffordabilityInputWire) =>
    post<AffordabilityMeasurementWire>("/api/product/affordability/measurements", payload),
  captureAppAffordabilityMeasurement: (payload: AppAffordabilityInputWire) =>
    post<AffordabilityMeasurementWire>("/api/product/affordability/capture", payload),
  affordabilityReport: (comparisonId?: string) =>
    get<AffordabilityReportWire>(
      `/api/product/affordability/report${comparisonId ? `?comparisonId=${encodeURIComponent(comparisonId)}` : ""}`,
    ),
  listAffordabilityPlans: () =>
    get<ReadonlyArray<AffordabilityPlanChoiceWire>>("/api/product/affordability/plans"),
  affordabilityConditions: (planId: string) =>
    get<AffordabilityConditionsWire>(
      `/api/product/affordability/conditions?planId=${encodeURIComponent(planId)}`,
    ),
};

export type AffordabilityCategoryWire =
  | "small-fix"
  | "bounded-feature"
  | "multi-file-change"
  | "ui-change"
  | "correction";
export type AffordabilityWorkflowWire = "direct" | "manual-parity" | "additional-review";

export interface AffordabilityPlanChoiceWire {
  readonly planId: string;
  readonly objective: string;
  readonly workflow: AffordabilityWorkflowWire;
  readonly startingGitRef: string | null;
  readonly unresolved: boolean;
}

export interface AffordabilityConditionsWire {
  readonly planId: string;
  readonly relatedPlanIds: ReadonlyArray<string>;
  readonly objective: string;
  readonly taskFingerprint: string;
  readonly completionChecksFingerprint: string;
  readonly startingGitRef: string | null;
  readonly workflow: AffordabilityWorkflowWire;
  readonly buckets: ReadonlyArray<{
    readonly providerInstanceId: string;
    readonly providerModelId: string;
    readonly providerVersion: string | null;
    readonly effort: string | null;
  }>;
  readonly notes: ReadonlyArray<string>;
}
export type AffordabilityPaymentWire = "subscription" | "api";

export interface AffordabilityBucketWire {
  readonly providerInstanceId: string;
  readonly providerVersion: string | null;
  readonly providerModelId: string;
  readonly effort: string | null;
  readonly paymentMode: AffordabilityPaymentWire;
  readonly usage: {
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly reasoningTokens: number | null;
    readonly cachedInputTokens: number | null;
    readonly cacheCreationTokens: number | null;
    readonly totalTokens: number | null;
    readonly costUsd: number | null;
    readonly quotaUnits: number | null;
  };
  readonly quotaUnit: string | null;
}

export interface ManualAffordabilityInputWire {
  readonly comparisonId: string;
  readonly taskCategory: AffordabilityCategoryWire;
  readonly taskFingerprint: string;
  readonly startingGitRef: string;
  readonly completionChecksFingerprint: string;
  readonly workflow: AffordabilityWorkflowWire;
  readonly coverage: "complete" | "partial" | "unknown";
  readonly confounders: ReadonlyArray<string>;
  readonly planIds: ReadonlyArray<string>;
  readonly quality: { readonly accepted: boolean; readonly regressions: number | null };
  readonly counts: {
    readonly turns: number;
    readonly retries: number;
    readonly corrections: number;
    readonly failedTurns: number;
  };
  readonly buckets: ReadonlyArray<AffordabilityBucketWire>;
  readonly elapsedMs: number | null;
  readonly operatorMinutes: number | null;
}

export interface AffordabilityMeasurementWire extends ManualAffordabilityInputWire {
  readonly recordId: string;
  readonly recordedAt: string;
  readonly mode: "manual" | "app";
  readonly source: "manual-attested" | "app-recorded";
}

export interface AppAffordabilityInputWire {
  readonly comparisonId: string;
  readonly taskCategory: AffordabilityCategoryWire;
  readonly taskFingerprint?: string;
  readonly startingGitRef: string;
  readonly completionChecksFingerprint?: string;
  readonly workflow: AffordabilityWorkflowWire;
  readonly planIds: ReadonlyArray<string>;
  readonly operatorMinutes: number | null;
  readonly regressions: number | null;
  readonly includesAllWork: boolean;
  readonly paymentModes: ReadonlyArray<{
    readonly providerInstanceId: string;
    readonly paymentMode: AffordabilityPaymentWire;
  }>;
}

export interface AffordabilityMetricWire {
  readonly manual: number | null;
  readonly app: number | null;
  readonly delta: number | null;
}

export interface AffordabilityComparisonWire {
  readonly comparisonId: string;
  readonly taskCategory: AffordabilityCategoryWire | null;
  readonly verdict: "pass" | "fail" | "inconclusive";
  readonly reasons: ReadonlyArray<string>;
  readonly recordIds: ReadonlyArray<string>;
  readonly buckets: ReadonlyArray<{
    readonly providerInstanceId: string;
    readonly providerModelId: string;
    readonly effort: string | null;
    readonly paymentMode: AffordabilityPaymentWire;
    readonly quotaUnit: string | null;
    readonly metrics: {
      readonly [K in keyof AffordabilityBucketWire["usage"]]: AffordabilityMetricWire;
    };
  }>;
  readonly elapsedMs: AffordabilityMetricWire;
  readonly operatorMinutes: AffordabilityMetricWire;
}

export interface AffordabilityReportWire {
  readonly comparisons: ReadonlyArray<AffordabilityComparisonWire>;
  readonly categories: ReadonlyArray<{
    readonly taskCategory: AffordabilityCategoryWire;
    readonly comparisons: number;
    readonly passes: number;
  }>;
  readonly pilotPass: boolean;
  readonly scope: string;
  readonly truncated: boolean;
}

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
  readonly title?: string | undefined;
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
    readonly planFingerprint?: string | undefined;
  }>;
}

export interface RiskNoteWire {
  readonly risk: string;
  readonly mitigation?: string | undefined;
}

export type ProjectSessionActivityWire = Omit<ProjectOverviewWire, "worktrees" | "attention"> & {
  readonly attention: ReadonlyArray<
    ProjectOverviewWire["attention"][number] & { readonly requestId?: string }
  >;
};

export interface ResolvedExecutionTargetWire {
  readonly providerInstanceId: string;
  readonly providerDriver: string;
  readonly providerModelId: string;
  readonly displayModelName: string;
  readonly agentProfile: string;
  readonly projectId?: string | undefined;
  readonly worktreePolicy:
    | { readonly mode: "existing"; readonly worktreePath: string }
    | { readonly mode: "create-isolated" };
  readonly sessionPolicy: { readonly mode: string; readonly restartSafe?: boolean | undefined };
}

export interface PlanStepWire {
  readonly id: string;
  readonly objective: string;
  readonly roles: ReadonlyArray<string>;
  readonly target: ResolvedExecutionTargetWire;
  readonly dependencies: ReadonlyArray<string>;
  readonly parallelGroup?: string | undefined;
  readonly requestedPermissions: ReadonlyArray<unknown>;
  readonly risks: ReadonlyArray<RiskNoteWire>;
}

export interface PlanApprovalWire {
  readonly state: "draft" | "awaiting-approval" | "approved" | "rejected" | "revised";
  readonly approvedAt?: string | undefined;
  readonly approvedBy?: string | undefined;
  readonly rejectionReason?: string | undefined;
  readonly revisionOf?: string | undefined;
  readonly revisedAt?: string | undefined;
}

export interface ExecutionBudgetWire {
  readonly maxAgentCalls?: number | undefined;
  readonly maxCostUsd?: number | undefined;
}

export interface PlanWire {
  readonly planId: string;
  readonly objective: string;
  readonly createdAt: string;
  readonly steps: ReadonlyArray<PlanStepWire>;
  readonly approval: PlanApprovalWire;
  readonly requestedPermissions: ReadonlyArray<unknown>;
  readonly risks: ReadonlyArray<RiskNoteWire>;
  /** The route proposal this plan implements, when built from a suggestion. */
  readonly routeRecordId?: string | undefined;
  /** The operator's ceiling on additional agent calls and reported spend. */
  readonly budget?: ExecutionBudgetWire | undefined;
}

export interface PlanBudgetWire {
  readonly budget?: ExecutionBudgetWire | undefined;
  readonly dispatchedCalls: number;
  readonly reportedCostUsd?: number | undefined;
  readonly override?:
    | {
        readonly grantedAt: string;
        readonly grantedBy?: string | undefined;
        readonly reason: string;
      }
    | undefined;
}

export interface CheckDefinitionWire {
  readonly checkId: string;
  readonly command: ReadonlyArray<string>;
  readonly directory: string;
  readonly timeoutMs: number;
  readonly environment: ReadonlyArray<string>;
  readonly required: boolean;
  readonly definitionHash: string;
}

export interface FrameworkRoleWire {
  readonly selector: unknown;
  readonly alias?: string | undefined;
  readonly effort?: string | undefined;
}

export interface FrameworkWire {
  readonly frameworkId: string;
  readonly version: number;
  readonly name: string;
  readonly presetId?: string | undefined;
  readonly description?: string | undefined;
  readonly roles: {
    readonly planner: FrameworkRoleWire;
    readonly prompter: FrameworkRoleWire;
    readonly implementers: ReadonlyArray<FrameworkRoleWire>;
    readonly reviewer: FrameworkRoleWire;
  };
  readonly stages: ReadonlyArray<{
    readonly role: string;
    readonly count?: number | undefined;
    readonly dependencies?: ReadonlyArray<string> | undefined;
    readonly parallelGroup?: string | undefined;
  }>;
  readonly worktreeStrategy: string;
  readonly policy: unknown;
  readonly createdAt: string;
}

export type FrameworkSelectorWire =
  | {
      readonly kind: "exact";
      readonly providerInstanceId: string;
      readonly providerModelId: string;
    }
  | { readonly kind: "capability"; readonly capability: string };

export type RouteDecisionWire =
  | { readonly kind: "explicit"; readonly frameworkId: string; readonly reason: string }
  | {
      readonly kind: "routed";
      readonly frameworkId: string;
      readonly presetId: string;
      readonly expectedAgentCalls: number;
      readonly reason: string;
    }
  | { readonly kind: "no-route"; readonly reason: string };

export interface RoutedCandidateWire {
  readonly frameworkId: string;
  readonly presetId: string;
  readonly expectedAgentCalls: number;
  readonly withinBudget: boolean;
}

export interface RouteSuggestionWire {
  readonly decision: RouteDecisionWire;
  readonly candidates: ReadonlyArray<RoutedCandidateWire>;
  readonly recordId: string;
}

export interface RouteRecordWire {
  readonly recordId: string;
  readonly taskType: string;
  readonly decisionKind: string;
  readonly frameworkId?: string | undefined;
  readonly presetId?: string | undefined;
  readonly reason: string;
  readonly createdAt: string;
  readonly outcome?: string | undefined;
  readonly agentCalls?: number | undefined;
  readonly tokens?: number | undefined;
  readonly latencyMs?: number | undefined;
}

export interface FrameworkPresetWire {
  readonly presetId: string;
  readonly name: string;
  readonly description: string;
  readonly expectedModelCalls: number;
  readonly definition: FrameworkWire;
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

export interface RunUsageWire {
  readonly status: "complete" | "partial" | "unavailable";
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly cachedInputTokens?: number | undefined;
  readonly cacheCreationTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
  readonly totalCostUsd?: number | undefined;
}

export type RunEventWire =
  | {
      readonly kind: "session-created";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly providerInstanceId: string;
      readonly providerModelId: string;
      readonly worktreePath: string;
    }
  | {
      readonly kind: "message-accepted";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly operationId: string;
    }
  | {
      readonly kind: "activity";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly summary: string;
      readonly tone: string;
    }
  | {
      readonly kind: "assistant-message";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly text: string;
    }
  | {
      readonly kind: "tool-activity";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly summary: string;
    }
  | {
      readonly kind: "question";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly requestId: string;
      readonly questions: ReadonlyArray<{
        readonly id: string;
        readonly prompt: string;
        readonly options?:
          | ReadonlyArray<{ readonly value: string; readonly label?: string | undefined }>
          | undefined;
      }>;
      readonly prompt: string;
    }
  | {
      readonly kind: "permission-request";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly requestId: string;
      readonly permission: string;
      readonly justification?: string | undefined;
      readonly options: ReadonlyArray<{
        readonly decision: string;
        readonly label?: string | undefined;
      }>;
    }
  | {
      readonly kind: "warning";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly message: string;
    }
  | {
      readonly kind: "failed";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly error: string;
      readonly usage?: RunUsageWire | undefined;
    }
  | {
      readonly kind: "cancelled";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly reason?: string | undefined;
      readonly usage?: RunUsageWire | undefined;
    }
  | {
      readonly kind: "completed";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly usage?: RunUsageWire | undefined;
    }
  | {
      readonly kind: "recovery-decision";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly decision: "resume" | "fail" | "complete" | "cancel";
      readonly reason: string;
    };

export interface RunSummaryWire {
  readonly run: {
    readonly runId: string;
    readonly planId: string;
    readonly stepId: string;
    readonly state: string;
    readonly worktreePath: string;
    readonly baselineRef?: string | undefined;
    readonly providerInstanceId: string;
    readonly providerModelId: string;
    readonly harnessSessionId?: string | undefined;
    readonly reasoningEffort?: string | undefined;
    readonly message: string;
    readonly createdAt: string;
    readonly terminalAt?: string | undefined;
    readonly errorDetail?: string | undefined;
  };
  readonly events: ReadonlyArray<RunEventWire>;
}

export interface RunUsageSummaryWire {
  readonly status: "complete" | "partial" | "unavailable";
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly totalCostUsd?: number | undefined;
}

/**
 * Sum provider-reported usage across a run's terminal events, or undefined when
 * no event carried any. Mirrors the server so display and ledger agree; a
 * partially-reported sum is labelled partial, never shown as exact.
 */
export function runUsageFromEvents(
  events: ReadonlyArray<RunEventWire>,
): RunUsageSummaryWire | undefined {
  const entries = events.flatMap((event) =>
    (event.kind === "completed" || event.kind === "cancelled" || event.kind === "failed") &&
    event.usage !== undefined
      ? [event.usage]
      : [],
  );
  if (entries.length === 0) return undefined;
  let status: RunUsageSummaryWire["status"] =
    entries.length ===
    events.filter(
      (event) =>
        event.kind === "completed" || event.kind === "cancelled" || event.kind === "failed",
    ).length
      ? "complete"
      : "partial";
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let totalCostUsd: number | undefined;
  for (const usage of entries) {
    if (usage.status !== "complete") status = "partial";
    inputTokens += usage.inputTokens ?? 0;
    outputTokens += usage.outputTokens ?? 0;
    cachedInputTokens += usage.cachedInputTokens ?? 0;
    if (usage.totalCostUsd === undefined) {
      status = "partial";
    } else {
      totalCostUsd = (totalCostUsd ?? 0) + usage.totalCostUsd;
    }
  }
  return {
    status,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
  };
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
    readonly definitionHash?: string | undefined;
    readonly durationMs?: number | undefined;
    /** A timed-out check never passes, and reads differently from a failure. */
    readonly timedOut?: boolean | undefined;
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

export interface ReviewedFileWire {
  readonly filePath: string;
  readonly patchHash: string;
  readonly reviewedAt: string;
  readonly current: boolean;
}

export interface MergeReadinessWire {
  readonly ready: boolean;
  readonly reasons: ReadonlyArray<string>;
}

export type BrowserCheckResultWire = "passed" | "failed" | "error" | "not-run";

/** A host-owned browser check's latest result, with staleness against the diff. */
export interface BrowserCheckSummaryWire {
  readonly recipeId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly name: string;
  readonly recipeFingerprint: string;
  readonly result: BrowserCheckResultWire;
  readonly stale: boolean;
  readonly browserVersion?: string | undefined;
  readonly capturedAt?: string | undefined;
  readonly diffFingerprint?: string | undefined;
  readonly failureReason?: string | undefined;
  readonly artifacts?: ReadonlyArray<string> | undefined;
  readonly replayRecipeFingerprint?: string | undefined;
}

export interface ReviewDetailWire {
  readonly evidence: VerificationEvidenceWire;
  readonly evidenceCurrent?: boolean | undefined;
  readonly reviewedFiles: ReadonlyArray<ReviewedFileWire>;
  /** The step's required trusted-check contract; everything else is advisory. */
  readonly requiredCheckIds: ReadonlyArray<string>;
  /** Current working-tree status per recorded changed file; `gone` if removed. */
  readonly fileStatuses: ReadonlyArray<{
    readonly filePath: string;
    readonly status: string;
  }>;
  readonly mergeReadiness: MergeReadinessWire;
  readonly browserChecks: ReadonlyArray<BrowserCheckSummaryWire>;
}

export interface DiffResultWire {
  readonly path: string;
  readonly diff: string;
}

export interface ReviewDetailWire {
  readonly evidence: VerificationEvidenceWire;
  readonly reviewedFiles: ReadonlyArray<{
    readonly filePath: string;
    readonly patchHash: string;
    readonly reviewedAt: string;
    readonly current: boolean;
  }>;
  readonly mergeReadiness: {
    readonly ready: boolean;
    readonly reasons: ReadonlyArray<string>;
  };
  readonly browserChecks: ReadonlyArray<BrowserCheckSummaryWire>;
}

export interface DiffResultWire {
  readonly path: string;
  readonly diff: string;
}
