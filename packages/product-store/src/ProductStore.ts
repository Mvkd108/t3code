import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type {
  AffordabilityMeasurement,
  BrowserCheckEvidence,
  BrowserCheckRecipe,
  BudgetStatus,
  CoordinatorConversation,
  CoordinatorMessage,
  FrameworkDefinition,
  HumanAcceptance,
  LeaseError,
  PlanApproval,
  ReviewFinding,
  StructuredPlan,
  TrustedCheckConfig,
  VerificationEvidence,
  WorktreeLease,
} from "@review-workspace-next/product-domain";
import type { NormalizedEvent } from "@review-workspace-next/harness";
import type { ProductStoreFailure } from "./errors.ts";

/**
 * Dispatch state machine for a run of one approved step.
 *
 * "completed" means the provider turn ended. It must never imply review
 * passed, checks passed, merge readiness, or human acceptance.
 */
export type ProductRunState =
  | "prepared"
  | "dispatching"
  | "accepted"
  | "running"
  | "blocked-on-question"
  | "blocked-on-permission"
  | "needs-recovery-decision"
  | "completed"
  | "failed"
  | "cancelled";

export const TERMINAL_RUN_STATES: ReadonlySet<ProductRunState> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

export interface ProductRunRecord {
  /** Native Git HEAD before the provider was contacted. */
  readonly baselineRef?: string | undefined;
  readonly baselineClean?: boolean | undefined;
  readonly runId: string;
  readonly planId: string;
  readonly stepId: string;
  readonly planFingerprint: string;
  readonly commandId: string;
  readonly projectId?: string | undefined;
  readonly harnessSessionId?: string | undefined;
  readonly worktreePath: string;
  readonly providerInstanceId: string;
  readonly providerModelId: string;
  /** Provider-reported runtime version captured before dispatch; legacy runs are unknown. */
  readonly providerVersion?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly message: string;
  readonly state: ProductRunState;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly terminalAt?: string | undefined;
  readonly errorDetail?: string | undefined;
}

export type ApprovalError =
  | { readonly kind: "unknown-plan"; readonly planId: string }
  | { readonly kind: "invalid-transition"; readonly planId: string; readonly reason: string };

export interface DispatchRecord {
  readonly runId: string;
  readonly stepId: string;
  readonly planId: string;
  readonly commandId: string;
  readonly threadId: string;
  readonly worktreePath: string;
  readonly providerInstanceId: string;
  readonly providerModelId: string;
  readonly dispatchedAt: string;
  /** Writer lease held for this dispatch, so completion can release it. */
  readonly leaseId: string;
  readonly leaseHeartbeatToken: string;
  readonly outcomeStatus: "dispatched" | "completed" | "failed" | "cancelled" | null;
  readonly outcomeDetail?: string | undefined;
  readonly finishedAt?: string | undefined;
}

export type AcquireResult =
  | { readonly ok: true; readonly lease: WorktreeLease }
  | { readonly ok: false; readonly error: LeaseError };

/**
 * A deterministic route proposal recorded for the ledger. No secrets: the
 * decision is server-generated ids and a reason; outcome and cost are attached
 * after a real run.
 */
export interface RouteRecordRow {
  readonly recordId: string;
  readonly taskType: string;
  readonly decisionKind: "explicit" | "routed" | "no-route";
  readonly frameworkId?: string | undefined;
  readonly presetId?: string | undefined;
  readonly reason: string;
  readonly createdAt: string;
  readonly outcome?: "accepted" | "rejected" | "failed" | "cancelled" | undefined;
  readonly agentCalls?: number | undefined;
  readonly tokens?: number | undefined;
  readonly latencyMs?: number | undefined;
}

/** A durable, replayable browser-check recipe tied to a run and step. */
export interface BrowserCheckRecipeRow {
  readonly recipeId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly name?: string | undefined;
  readonly recipe: BrowserCheckRecipe;
  readonly recipeFingerprint: string;
  readonly createdAt: string;
}

/** A browser check's outcome, bound to the diff fingerprint it ran against. */
export interface BrowserCheckEvidenceRow {
  readonly evidenceId: string;
  readonly recipeId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly evidence: BrowserCheckEvidence;
  readonly result: "passed" | "failed" | "error";
  readonly diffFingerprint: string;
  readonly capturedAt: string;
}

export const PROJECT_BRIEF_MAX_CHARS = 2_000;

export interface ProjectBriefRecord {
  readonly projectId: string;
  readonly content: string;
  readonly updatedAt: string;
}

export interface ProductStoreShape {
  readonly recordRunIntent: (
    dispatch: DispatchRecord,
    run: ProductRunRecord,
  ) => Effect.Effect<void, ProductStoreFailure>;
  /** Serialize dispatch admission in the single local server, including allocation. */
  readonly withDispatchLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  readonly savePlan: (plan: StructuredPlan) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadPlan: (
    planId: string,
  ) => Effect.Effect<Option.Option<StructuredPlan>, ProductStoreFailure>;
  readonly saveApproval: (
    planId: string,
    approval: PlanApproval,
    now: string,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadApproval: (
    planId: string,
  ) => Effect.Effect<Option.Option<PlanApproval>, ProductStoreFailure>;
  readonly saveCheckDefinition: (
    config: TrustedCheckConfig,
    now: string,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadCheckDefinition: (
    checkId: string,
  ) => Effect.Effect<Option.Option<TrustedCheckConfig>, ProductStoreFailure>;
  readonly listCheckDefinitions: () => Effect.Effect<
    ReadonlyArray<TrustedCheckConfig>,
    ProductStoreFailure
  >;
  readonly saveEvidence: (
    evidence: VerificationEvidence,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadEvidenceByRun: (
    runId: string,
    stepId?: string,
  ) => Effect.Effect<ReadonlyArray<VerificationEvidence>, ProductStoreFailure>;
  /** Append a review finding to the latest evidence for a run. */
  readonly appendReviewFinding: (
    runId: string,
    finding: ReviewFinding,
    stepId?: string,
  ) => Effect.Effect<void, ProductStoreFailure>;
  /** Link correction intent; resolution still requires verified human acceptance. */
  readonly markFindingsCorrected: (
    runId: string,
    findingIds: ReadonlyArray<string>,
    correctionRunId: string,
    stepId?: string,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly saveAcceptance: (
    acceptance: HumanAcceptance,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadAcceptance: (
    runId: string,
    stepId?: string,
  ) => Effect.Effect<Option.Option<HumanAcceptance>, ProductStoreFailure>;

  /** One writer per canonical worktree path, enforced by a unique index. */
  readonly acquireWriter: (
    worktreePath: string,
    holderId: string,
    now: string,
  ) => Effect.Effect<AcquireResult, ProductStoreFailure>;
  readonly acquireReader: (
    worktreePath: string,
    holderId: string,
    now: string,
  ) => Effect.Effect<AcquireResult, ProductStoreFailure>;
  readonly heartbeat: (
    leaseId: string,
    heartbeatToken: string,
    now: string,
  ) => Effect.Effect<AcquireResult, ProductStoreFailure>;
  readonly release: (
    leaseId: string,
    heartbeatToken: string,
    now: string,
  ) => Effect.Effect<AcquireResult, ProductStoreFailure>;
  readonly isWriterHeld: (worktreePath: string) => Effect.Effect<boolean, ProductStoreFailure>;
  readonly loadActiveLeases: () => Effect.Effect<ReadonlyArray<WorktreeLease>, ProductStoreFailure>;

  /** Record a dispatch. Fails when the run/step is already dispatched. */
  readonly recordDispatch: (record: DispatchRecord) => Effect.Effect<void, ProductStoreFailure>;
  readonly getDispatch: (
    runId: string,
    stepId: string,
  ) => Effect.Effect<Option.Option<DispatchRecord>, ProductStoreFailure>;
  readonly listDispatches: (
    runId: string,
  ) => Effect.Effect<ReadonlyArray<DispatchRecord>, ProductStoreFailure>;
  readonly markDispatchOutcome: (
    runId: string,
    stepId: string,
    status: "completed" | "failed" | "cancelled",
    finishedAt: string,
    detail?: string | undefined,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly listInFlightDispatches: () => Effect.Effect<
    ReadonlyArray<DispatchRecord>,
    ProductStoreFailure
  >;

  /**
   * Persist the plan transition and the approval record in one transaction. A
   * failed transition leaves neither record partially updated.
   */
  readonly saveApprovalAtomic: (
    planId: string,
    approval: PlanApproval,
    now: string,
  ) => Effect.Effect<StructuredPlan, ApprovalError | ProductStoreFailure>;

  readonly saveRunState: (run: ProductRunRecord) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadRunState: (
    runId: string,
    stepId: string,
  ) => Effect.Effect<Option.Option<ProductRunRecord>, ProductStoreFailure>;
  readonly listRunsByPlan: (
    planId: string,
  ) => Effect.Effect<ReadonlyArray<ProductRunRecord>, ProductStoreFailure>;
  readonly listInFlightRuns: () => Effect.Effect<
    ReadonlyArray<ProductRunRecord>,
    ProductStoreFailure
  >;
  readonly saveRunEvent: (
    runId: string,
    event: NormalizedEvent,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly listRunEvents: (
    runId: string,
  ) => Effect.Effect<ReadonlyArray<NormalizedEvent>, ProductStoreFailure>;

  /** Persist the approved-plan pipeline lifecycle state. */
  readonly setPipelineState: (
    planId: string,
    state: "planned" | "running" | "complete" | "failed" | "cancelled",
    now: string,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadPipelineState: (planId: string) => Effect.Effect<
    Option.Option<{
      readonly state: "planned" | "running" | "complete" | "failed" | "cancelled";
      readonly startedAt?: string | undefined;
      readonly terminalAt?: string | undefined;
    }>,
    ProductStoreFailure
  >;

  readonly saveConversation: (
    conversation: CoordinatorConversation,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadConversation: (
    conversationId: string,
  ) => Effect.Effect<Option.Option<CoordinatorConversation>, ProductStoreFailure>;
  readonly listConversationsByPlan: (
    planId: string,
  ) => Effect.Effect<ReadonlyArray<CoordinatorConversation>, ProductStoreFailure>;
  readonly appendCoordinatorMessage: (
    message: CoordinatorMessage,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly listCoordinatorMessages: (
    conversationId: string,
  ) => Effect.Effect<ReadonlyArray<CoordinatorMessage>, ProductStoreFailure>;
  /** Bounded previous-plan summaries for the coordinator context. */
  readonly listPlanSummaries: (
    projectId?: string,
  ) => Effect.Effect<ReadonlyArray<string>, ProductStoreFailure>;
  /** All persisted plan ids, for the pipeline scheduler's background scan. */
  readonly listPlanIds: () => Effect.Effect<ReadonlyArray<string>, ProductStoreFailure>;
  /** Bounded previous-run summaries for the coordinator context. */
  readonly listRunSummaries: (
    projectId?: string,
  ) => Effect.Effect<ReadonlyArray<string>, ProductStoreFailure>;
  /** Bounded project-scoped rejection notes and unresolved blocking findings. */
  readonly listProjectFeedbackSummaries: (
    projectId: string,
  ) => Effect.Effect<ReadonlyArray<string>, ProductStoreFailure>;
  /** Inspectable, bounded per-project operator brief for the coordinator context. */
  readonly loadProjectBrief: (
    projectId: string,
  ) => Effect.Effect<Option.Option<ProjectBriefRecord>, ProductStoreFailure>;
  readonly saveProjectBrief: (
    record: ProjectBriefRecord,
  ) => Effect.Effect<void, ProductStoreFailure>;

  /** Record that an operator archived a worktree (never deletes or cleans it). */
  readonly saveArchivedWorktree: (
    worktreePath: string,
    projectId: string,
    archivedAt: string,
    archivedBy?: string,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly listArchivedWorktrees: () => Effect.Effect<
    ReadonlyArray<{
      readonly worktreePath: string;
      readonly projectId: string;
      readonly archivedAt: string;
      readonly archivedBy?: string;
    }>,
    ProductStoreFailure
  >;
  readonly removeArchivedWorktree: (
    worktreePath: string,
  ) => Effect.Effect<void, ProductStoreFailure>;

  /** Hash-bound per-file reviewed state for a run. */
  readonly saveReviewedFile: (
    runId: string,
    filePath: string,
    patchHash: string,
    reviewedAt: string,
    stepId?: string,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadReviewedFiles: (
    runId: string,
    stepId?: string,
  ) => Effect.Effect<
    ReadonlyArray<{
      readonly filePath: string;
      readonly patchHash: string;
      readonly reviewedAt: string;
    }>,
    ProductStoreFailure
  >;
  readonly removeReviewedFile: (
    runId: string,
    filePath: string,
    stepId?: string,
  ) => Effect.Effect<void, ProductStoreFailure>;

  /** Write a framework version; a version that already exists is refused (immutable). */
  readonly putFramework: (
    framework: FrameworkDefinition,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly getFramework: (
    frameworkId: string,
    version: number,
  ) => Effect.Effect<Option.Option<FrameworkDefinition>, ProductStoreFailure>;
  /** Most recently written version per framework id. */
  readonly listFrameworks: () => Effect.Effect<
    ReadonlyArray<FrameworkDefinition>,
    ProductStoreFailure
  >;
  readonly listFrameworkVersions: (
    frameworkId: string,
  ) => Effect.Effect<ReadonlyArray<FrameworkDefinition>, ProductStoreFailure>;

  /** Append a deterministic route proposal to the ledger. */
  readonly appendRouteRecord: (record: RouteRecordRow) => Effect.Effect<void, ProductStoreFailure>;
  /** Immutable whole-task measurements; no prompts, provider credentials or raw logs. */
  readonly appendAffordabilityRecord: (
    record: AffordabilityMeasurement,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly listAffordabilityRecords: (
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<AffordabilityMeasurement>, ProductStoreFailure>;
  /** Most recent route proposals first, bounded by `limit`. */
  readonly listRouteRecords: (
    limit: number,
  ) => Effect.Effect<ReadonlyArray<RouteRecordRow>, ProductStoreFailure>;
  /** Attach the run outcome and whole-task cost to a recorded route. */
  readonly recordRouteOutcome: (
    recordId: string,
    outcome: "accepted" | "rejected" | "failed" | "cancelled",
    cost?:
      | {
          readonly agentCalls?: number | undefined;
          readonly tokens?: number | undefined;
          readonly latencyMs?: number | undefined;
        }
      | undefined,
  ) => Effect.Effect<void, ProductStoreFailure>;
  /**
   * Record a provisional outcome (e.g. a failed run) only when the route has no
   * outcome yet. An acceptance/rejection always wins over an earlier failure.
   */
  readonly recordRouteOutcomeIfUnset: (
    recordId: string,
    outcome: "accepted" | "rejected" | "failed" | "cancelled",
    cost?:
      | {
          readonly agentCalls?: number | undefined;
          readonly tokens?: number | undefined;
          readonly latencyMs?: number | undefined;
        }
      | undefined,
  ) => Effect.Effect<void, ProductStoreFailure>;

  /** Persist a host-owned browser-check recipe (idempotent by recipe id). */
  readonly saveBrowserRecipe: (
    row: BrowserCheckRecipeRow,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadBrowserRecipe: (
    recipeId: string,
  ) => Effect.Effect<Option.Option<BrowserCheckRecipeRow>, ProductStoreFailure>;
  readonly listBrowserRecipes: (
    runId: string,
    stepId: string,
  ) => Effect.Effect<ReadonlyArray<BrowserCheckRecipeRow>, ProductStoreFailure>;
  /** Persist a browser check result; a later run on the same diff replaces it. */
  readonly saveBrowserEvidence: (
    row: BrowserCheckEvidenceRow,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly listBrowserEvidence: (
    runId: string,
    stepId: string,
  ) => Effect.Effect<ReadonlyArray<BrowserCheckEvidenceRow>, ProductStoreFailure>;

  /** Record the operator's approval to exceed a plan's execution budget. */
  readonly saveBudgetOverride: (
    planId: string,
    now: string,
    reason: string,
    grantedBy?: string,
  ) => Effect.Effect<void, ProductStoreFailure>;
  readonly loadBudgetOverride: (planId: string) => Effect.Effect<
    Option.Option<{
      readonly grantedAt: string;
      readonly grantedBy?: string | undefined;
      readonly reason: string;
    }>,
    ProductStoreFailure
  >;
  /**
   * Evaluate a plan's execution budget against what has actually dispatched and
   * been reported. Shared by every dispatch path so the ceiling is enforced in
   * one place.
   */
  readonly evaluatePlanBudget: (planId: string) => Effect.Effect<BudgetStatus, ProductStoreFailure>;
}

export class ProductStore extends Context.Service<ProductStore, ProductStoreShape>()(
  "@review-workspace-next/product-store/ProductStore",
) {}
