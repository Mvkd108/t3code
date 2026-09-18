/**
 * Product HTTP surface: wire schemas, errors, and the `ProductHttpApi`
 * contract for the durable plan/approval/dispatch flow.
 *
 * The handler layer lives in the host (`apps/server/src/product/http.ts`); this
 * module is the fork-thin wire contract a client (or the future operator UI)
 * imports, so the durable flow is exposed over real HTTP and typed end to end.
 */

import * as Schema from "effect/Schema";
import * as HttpApi from "effect/unstable/httpapi/HttpApi";
import * as HttpApiEndpoint from "effect/unstable/httpapi/HttpApiEndpoint";
import * as HttpApiGroup from "effect/unstable/httpapi/HttpApiGroup";
import * as HttpServerRespondable from "effect/unstable/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";
import { EnvironmentAuthenticatedAuth, EnvironmentScopeRequiredError } from "@t3tools/contracts";

// ---- Wire schemas (mirror the product-domain shapes) ----

export const PermissionRequestWire = Schema.Struct({
  permission: Schema.String,
  justification: Schema.String,
});

export const RiskNoteWire = Schema.Struct({
  risk: Schema.String,
  mitigation: Schema.optional(Schema.String),
});

export const WorktreePolicyWire = Schema.Union([
  Schema.Struct({ mode: Schema.Literal("existing"), worktreePath: Schema.String }),
  Schema.Struct({ mode: Schema.Literal("create-isolated") }),
]);

export const SessionPolicyWire = Schema.Struct({
  mode: Schema.Union([Schema.Literal("resume"), Schema.Literal("fresh")]),
  restartSafe: Schema.Boolean,
});

export const ResolvedExecutionTargetWire = Schema.Struct({
  providerInstanceId: Schema.String,
  providerDriver: Schema.String,
  providerModelId: Schema.String,
  displayModelName: Schema.optional(Schema.String),
  reasoning: Schema.optional(Schema.String),
  agentProfile: Schema.String,
  projectId: Schema.optional(Schema.String),
  worktreePolicy: WorktreePolicyWire,
  sessionPolicy: SessionPolicyWire,
});

export const PlanStepWire = Schema.Struct({
  id: Schema.String,
  objective: Schema.String,
  roles: Schema.Array(Schema.String),
  target: ResolvedExecutionTargetWire,
  dependencies: Schema.Array(Schema.String),
  parallelGroup: Schema.optional(Schema.String),
  requestedPermissions: Schema.Array(PermissionRequestWire),
  risks: Schema.Array(RiskNoteWire),
  /**
   * Server-owned trusted check ids. Required checks gate acceptance; advisory
   * checks are recorded and shown but never block. Omitting these from the wire
   * silently stripped a plan's check contract, so a plan saved through the API
   * could never gate on a check.
   */
  requiredChecks: Schema.optional(Schema.Array(Schema.String)),
  advisoryChecks: Schema.optional(Schema.Array(Schema.String)),
});

export const PlanApprovalWire = Schema.Struct({
  state: Schema.Union([
    Schema.Literal("draft"),
    Schema.Literal("awaiting-approval"),
    Schema.Literal("approved"),
    Schema.Literal("rejected"),
    Schema.Literal("revised"),
  ]),
  approvedAt: Schema.optional(Schema.String),
  approvedBy: Schema.optional(Schema.String),
  rejectionReason: Schema.optional(Schema.String),
  revisionOf: Schema.optional(Schema.String),
  revisedAt: Schema.optional(Schema.String),
  planFingerprint: Schema.optional(Schema.String),
});

export const StructuredPlanWire = Schema.Struct({
  planId: Schema.String,
  objective: Schema.String,
  createdAt: Schema.String,
  steps: Schema.Array(PlanStepWire),
  approval: PlanApprovalWire,
  requestedPermissions: Schema.Array(PermissionRequestWire),
  risks: Schema.Array(RiskNoteWire),
});

export const TrustedCheckConfigWire = Schema.Struct({
  checkId: Schema.String,
  command: Schema.Array(Schema.String),
  directory: Schema.String,
  timeoutMs: Schema.Number,
  environment: Schema.Array(Schema.String),
  required: Schema.Boolean,
  definitionHash: Schema.String,
});

/**
 * A check result as the operator's client sees it.
 *
 * Deliberately excludes the captured `stdout`/`stderr`. A trusted check is an
 * operator-authored command, but its output is still arbitrary process output
 * and must not reach UI state, exports, or screenshots. Everything needed to
 * act on a blocked acceptance — which check, against which evidence, how it
 * ended, and how long it took — is carried without it.
 */
export const TrustedCheckResultWire = Schema.Struct({
  checkId: Schema.String,
  definitionHash: Schema.String,
  command: Schema.Array(Schema.String),
  directory: Schema.String,
  timeoutMs: Schema.Number,
  status: Schema.Union([
    Schema.Literal("missing"),
    Schema.Literal("running"),
    Schema.Literal("passed"),
    Schema.Literal("failed"),
    Schema.Literal("stale"),
  ]),
  exitCode: Schema.optional(Schema.Number),
  startedAt: Schema.optional(Schema.String),
  finishedAt: Schema.optional(Schema.String),
  boundFingerprint: Schema.String,
  /**
   * How the check ended. Without these the operator could see that a required
   * check blocked acceptance but not whether it failed or simply ran out of
   * time.
   */
  durationMs: Schema.optional(Schema.Number),
  timedOut: Schema.optional(Schema.Boolean),
});

export const ConflictRecordWire = Schema.Struct({
  path: Schema.String,
  message: Schema.String,
});

export const ReviewFindingWire = Schema.Struct({
  id: Schema.String,
  severity: Schema.Union([
    Schema.Literal("note"),
    Schema.Literal("warning"),
    Schema.Literal("blocking"),
  ]),
  summary: Schema.String,
  path: Schema.optional(Schema.String),
  correctionRunId: Schema.optional(Schema.String),
});

export const VerificationEvidenceWire = Schema.Struct({
  evidenceId: Schema.String,
  runId: Schema.String,
  sessionId: Schema.optional(Schema.String),
  providerInstanceId: Schema.optional(Schema.String),
  providerModelId: Schema.optional(Schema.String),
  projectId: Schema.String,
  worktreePath: Schema.String,
  baseRef: Schema.String,
  currentRef: Schema.String,
  diffFingerprint: Schema.String,
  changedFiles: Schema.Array(Schema.String),
  conflicts: Schema.Array(ConflictRecordWire),
  trustedCheckResults: Schema.Array(TrustedCheckResultWire),
  reviewFindings: Schema.Array(ReviewFindingWire),
  capturedAt: Schema.String,
});

export const HumanAcceptanceWire = Schema.Struct({
  runId: Schema.String,
  stepId: Schema.optional(Schema.String),
  accepted: Schema.Boolean,
  decidedAt: Schema.String,
  decidedBy: Schema.String,
  note: Schema.optional(Schema.String),
  planId: Schema.optional(Schema.String),
});

export const PrepareDispatchRequestWire = Schema.Struct({
  planId: Schema.String,
  stepId: Schema.String,
  threadId: Schema.String,
  commandId: Schema.String,
  now: Schema.String,
  worktreePath: Schema.optional(Schema.String),
  agentProfiles: Schema.Array(Schema.String),
  capabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))),
});

export const PreparedDispatchWire = Schema.Struct({
  runId: Schema.String,
  stepId: Schema.String,
  planId: Schema.String,
  commandId: Schema.String,
  threadId: Schema.String,
  worktreePath: Schema.String,
  providerInstanceId: Schema.String,
  providerModelId: Schema.String,
  modelSelection: Schema.Struct({
    instanceId: Schema.String,
    model: Schema.String,
  }),
});

export const CompleteDispatchRequestWire = Schema.Struct({
  runId: Schema.String,
  stepId: Schema.String,
  status: Schema.Union([Schema.Literal("completed"), Schema.Literal("failed")]),
  finishedAt: Schema.String,
  detail: Schema.optional(Schema.String),
});

export const ReconcileResultWire = Schema.Struct({
  inFlightDispatches: Schema.Array(
    Schema.Struct({
      runId: Schema.String,
      stepId: Schema.String,
      commandId: Schema.String,
      worktreePath: Schema.String,
      providerInstanceId: Schema.String,
      providerModelId: Schema.String,
      dispatchedAt: Schema.String,
    }),
  ),
  activeLeases: Schema.Array(
    Schema.Struct({
      leaseId: Schema.String,
      worktreePath: Schema.String,
      kind: Schema.Union([Schema.Literal("writer"), Schema.Literal("reader")]),
      holderId: Schema.String,
      acquiredAt: Schema.String,
      heartbeatAt: Schema.String,
    }),
  ),
});

// ---- Run surface wire schemas ----

export const RunStateWire = Schema.Struct({
  runId: Schema.String,
  planId: Schema.String,
  stepId: Schema.String,
  commandId: Schema.String,
  projectId: Schema.optional(Schema.String),
  harnessSessionId: Schema.optional(Schema.String),
  worktreePath: Schema.String,
  providerInstanceId: Schema.String,
  providerModelId: Schema.String,
  message: Schema.String,
  state: Schema.Union([
    Schema.Literal("prepared"),
    Schema.Literal("dispatching"),
    Schema.Literal("accepted"),
    Schema.Literal("running"),
    Schema.Literal("blocked-on-question"),
    Schema.Literal("blocked-on-permission"),
    Schema.Literal("needs-recovery-decision"),
    Schema.Literal("completed"),
    Schema.Literal("failed"),
    Schema.Literal("cancelled"),
  ]),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  terminalAt: Schema.optional(Schema.String),
  errorDetail: Schema.optional(Schema.String),
});

const NormalizedEventBase = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  sessionId: Schema.String,
});

export const NormalizedEventWire = Schema.Union([
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("session-created"),
    providerInstanceId: Schema.String,
    providerModelId: Schema.String,
    worktreePath: Schema.String,
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("message-accepted"),
    operationId: Schema.String,
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("activity"),
    summary: Schema.String,
    tone: Schema.Union([
      Schema.Literal("info"),
      Schema.Literal("tool"),
      Schema.Literal("approval"),
      Schema.Literal("error"),
    ]),
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("assistant-message"),
    text: Schema.String,
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("tool-activity"),
    summary: Schema.String,
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("question"),
    requestId: Schema.String,
    questions: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        prompt: Schema.String,
        options: Schema.optional(
          Schema.Array(
            Schema.Struct({
              value: Schema.String,
              label: Schema.optional(Schema.String),
            }),
          ),
        ),
      }),
    ),
    prompt: Schema.String,
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("permission-request"),
    requestId: Schema.String,
    permission: Schema.String,
    justification: Schema.optional(Schema.String),
    options: Schema.Array(
      Schema.Struct({
        decision: Schema.String,
        label: Schema.optional(Schema.String),
      }),
    ),
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("warning"),
    message: Schema.String,
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("failed"),
    error: Schema.String,
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("cancelled"),
    reason: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("completed"),
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("recovery-decision"),
    decision: Schema.Union([
      Schema.Literal("resume"),
      Schema.Literal("fail"),
      Schema.Literal("complete"),
      Schema.Literal("cancel"),
    ]),
    reason: Schema.String,
  }),
]);

export const RunSummaryWire = Schema.Struct({
  run: RunStateWire,
  events: Schema.Array(NormalizedEventWire),
});

export const StepPipelineStatusWire = Schema.Struct({
  stepId: Schema.String,
  state: Schema.String,
  runState: Schema.optional(Schema.String),
  dependencies: Schema.Array(Schema.String),
  worktreePath: Schema.optional(Schema.String),
  errorDetail: Schema.optional(Schema.String),
});

export const PipelineStatusWire = Schema.Struct({
  planId: Schema.String,
  state: Schema.String,
  approvalState: Schema.String,
  startedAt: Schema.optional(Schema.String),
  terminalAt: Schema.optional(Schema.String),
  steps: Schema.Array(StepPipelineStatusWire),
});

export const StartRunRequestWire = Schema.Struct({
  planId: Schema.String,
  stepId: Schema.String,
  commandId: Schema.String,
  projectId: Schema.optional(Schema.String),
});

export const AnswerQuestionRequestWire = Schema.Struct({
  requestId: Schema.String,
  /** One answer per native question id; legacy single-value answers use "question". */
  answers: Schema.Array(Schema.Struct({ questionId: Schema.String, answer: Schema.Unknown })),
});

export const AnswerPermissionRequestWire = Schema.Struct({
  requestId: Schema.String,
  decision: Schema.String,
});

export const DecideRecoveryRequestWire = Schema.Struct({
  decision: Schema.Union([
    Schema.Literal("resume"),
    Schema.Literal("fail"),
    Schema.Literal("complete"),
    Schema.Literal("cancel"),
  ]),
  reason: Schema.String,
});

export const ReviewedFileWire = Schema.Struct({
  filePath: Schema.String,
  patchHash: Schema.String,
  reviewedAt: Schema.String,
  current: Schema.Boolean,
});

/** Current working-tree status for a recorded changed file; `gone` if removed. */
export const FileStatusWire = Schema.Struct({
  filePath: Schema.String,
  status: Schema.String,
});

export const MergeReadinessWire = Schema.Struct({
  ready: Schema.Boolean,
  reasons: Schema.Array(Schema.String),
});

export const ReviewDetailWire = Schema.Struct({
  evidence: VerificationEvidenceWire,
  reviewedFiles: Schema.Array(ReviewedFileWire),
  /** The step's required trusted-check contract; everything else is advisory. */
  requiredCheckIds: Schema.Array(Schema.String),
  fileStatuses: Schema.Array(FileStatusWire),
  mergeReadiness: MergeReadinessWire,
});

export const DiffResultWire = Schema.Struct({
  path: Schema.String,
  diff: Schema.String,
});

export const SetReviewedRequestWire = Schema.Struct({
  path: Schema.String,
  reviewed: Schema.Boolean,
});

export const ArchiveWorktreeRequestWire = Schema.Struct({
  worktreePath: Schema.String,
});

export const WorktreeStateWire = Schema.Struct({
  worktreePath: Schema.String,
  head: Schema.String,
  branch: Schema.String,
  dirty: Schema.Boolean,
  dirtyCount: Schema.Number,
  ahead: Schema.Number,
  behind: Schema.Number,
  archived: Schema.Boolean,
  archivedAt: Schema.optional(Schema.String),
});

export const RunReviewEntryWire = Schema.Struct({
  runId: Schema.String,
  stepId: Schema.String,
  planId: Schema.String,
  state: Schema.String,
  providerInstanceId: Schema.String,
  providerModelId: Schema.String,
  createdAt: Schema.String,
  terminalAt: Schema.optional(Schema.String),
  errorDetail: Schema.optional(Schema.String),
  evidenceStale: Schema.optional(Schema.Boolean),
  accepted: Schema.optional(Schema.Boolean),
  decidedAt: Schema.optional(Schema.String),
});

export const AttentionItemWire = Schema.Struct({
  kind: Schema.String,
  planId: Schema.String,
  stepId: Schema.optional(Schema.String),
  worktreePath: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
  planFingerprint: Schema.optional(Schema.String),
});

export const ProjectOverviewWire = Schema.Struct({
  projectId: Schema.String,
  workspaceRoot: Schema.String,
  worktrees: Schema.Array(WorktreeStateWire),
  runs: Schema.Array(RunReviewEntryWire),
  attention: Schema.Array(AttentionItemWire),
});

export const CreateCorrectionRequestWire = Schema.Struct({
  /** Plan id for the new correction plan (draft, awaiting approval). */
  planId: Schema.String,
  /** Review finding ids this correction addresses. */
  findingIds: Schema.Array(Schema.String),
  objective: Schema.String,
});

export const FrameworkDefinitionWire = Schema.Struct({
  frameworkId: Schema.String,
  version: Schema.Number,
  name: Schema.String,
  description: Schema.optional(Schema.String),
  roles: Schema.Struct({
    planner: Schema.Struct({
      selector: Schema.Unknown,
      alias: Schema.optional(Schema.String),
    }),
    prompter: Schema.Struct({
      selector: Schema.Unknown,
      alias: Schema.optional(Schema.String),
    }),
    implementers: Schema.Array(
      Schema.Struct({ selector: Schema.Unknown, alias: Schema.optional(Schema.String) }),
    ),
    reviewer: Schema.Struct({
      selector: Schema.Unknown,
      alias: Schema.optional(Schema.String),
    }),
  }),
  stages: Schema.Array(
    Schema.Struct({
      role: Schema.String,
      count: Schema.optional(Schema.Number),
      dependencies: Schema.optional(Schema.Array(Schema.String)),
      parallelGroup: Schema.optional(Schema.String),
    }),
  ),
  worktreeStrategy: Schema.String,
  policy: Schema.Unknown,
  createdAt: Schema.String,
});

export const BuildFrameworkPlanRequestWire = Schema.Struct({
  objective: Schema.String,
  planId: Schema.String,
  projectId: Schema.optional(Schema.String),
});

export const RunHistoryEntryWire = Schema.Struct({
  runId: Schema.String,
  stepId: Schema.String,
  state: Schema.String,
  providerInstanceId: Schema.String,
  providerModelId: Schema.String,
  worktreePath: Schema.String,
  createdAt: Schema.String,
  terminalAt: Schema.optional(Schema.String),
  errorDetail: Schema.optional(Schema.String),
});

export const ReconcileRunsWire = Schema.Array(
  Schema.Struct({
    runId: Schema.String,
    stepId: Schema.String,
    state: RunStateWire.fields.state,
  }),
);

export const AcceptanceGateWire = Schema.Struct({
  allowed: Schema.Boolean,
  reasons: Schema.Array(Schema.String),
});

export const CoordinatorModelSelectionWire = Schema.Struct({
  providerInstanceId: Schema.String,
  providerModelId: Schema.String,
});

export const CoordinatorConversationWire = Schema.Struct({
  conversationId: Schema.String,
  projectId: Schema.String,
  objective: Schema.String,
  coordinatorModel: CoordinatorModelSelectionWire,
  state: Schema.String,
  activePlanId: Schema.optional(Schema.String),
  coordinatorSessionId: Schema.optional(Schema.String),
  pendingPermissionRequestId: Schema.optional(Schema.String),
  pendingQuestionRequestId: Schema.optional(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export const CoordinatorMessageWire = Schema.Struct({
  messageId: Schema.String,
  conversationId: Schema.String,
  role: Schema.String,
  content: Schema.String,
  createdAt: Schema.String,
});

export const ConversationViewWire = Schema.Struct({
  conversation: CoordinatorConversationWire,
  messages: Schema.Array(CoordinatorMessageWire),
});

export const CoordinatorOutputWire = Schema.Union([
  Schema.Struct({ type: Schema.Literal("proposal") }),
  Schema.Struct({ type: Schema.Literal("chat"), message: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("question"),
    question: Schema.String,
    reason: Schema.String,
  }),
]);

export const ProjectInfoWire = Schema.Struct({
  projectId: Schema.String,
  workspaceRoot: Schema.String,
});

export const StartConversationRequestWire = Schema.Struct({
  conversationId: Schema.String,
  projectId: Schema.String,
  objective: Schema.String,
  coordinatorModel: CoordinatorModelSelectionWire,
});

export const SendMessageRequestWire = Schema.Struct({
  conversationId: Schema.String,
  content: Schema.String,
});

export const AnswerConversationQuestionRequestWire = Schema.Struct({
  requestId: Schema.String,
  answers: Schema.Array(Schema.Struct({ questionId: Schema.String, answer: Schema.Unknown })),
});

export const AnswerConversationPermissionRequestWire = Schema.Struct({
  requestId: Schema.String,
  decision: Schema.String,
});

export const ConversationTurnResultWire = Schema.Struct({
  messageId: Schema.String,
  reply: Schema.String,
  output: CoordinatorOutputWire,
  conversation: CoordinatorConversationWire,
  draftPlan: Schema.optional(StructuredPlanWire),
  draftPlanFingerprint: Schema.optional(Schema.String),
  unresolvedQuestions: Schema.Array(
    Schema.Struct({ question: Schema.String, reason: Schema.String }),
  ),
  rejection: Schema.optional(Schema.String),
});

export const ProviderWire = Schema.Struct({
  instanceId: Schema.String,
  driver: Schema.String,
  displayName: Schema.String,
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  status: Schema.Union([
    Schema.Literal("ready"),
    Schema.Literal("warning"),
    Schema.Literal("error"),
    Schema.Literal("disabled"),
    Schema.Literal("unknown"),
  ]),
  detail: Schema.optional(Schema.String),
  capabilities: Schema.optional(Schema.Array(Schema.String)),
  models: Schema.Array(
    Schema.Struct({
      slug: Schema.String,
      name: Schema.String,
      aliases: Schema.optional(Schema.Array(Schema.String)),
      available: Schema.Boolean,
      isDefault: Schema.optional(Schema.Boolean),
      supportedReasoningSettings: Schema.optional(Schema.Array(Schema.String)),
      capabilities: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
});

export const ProviderCatalogueWire = Schema.Array(ProviderWire);

// ---- Product HTTP errors ----

export class ProductHttpValidationError extends Schema.TaggedErrorClass<ProductHttpValidationError>()(
  "ProductHttpValidationError",
  {
    code: Schema.Literal("product_invalid_request"),
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(ProductHttpValidationError)(this, { status: 400 });
  }
}

export class ProductHttpNotFoundError extends Schema.TaggedErrorClass<ProductHttpNotFoundError>()(
  "ProductHttpNotFoundError",
  {
    code: Schema.Literal("product_not_found"),
    resource: Schema.String,
  },
  { httpApiStatus: 404 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(ProductHttpNotFoundError)(this, { status: 404 });
  }
}

export class ProductHttpConflictError extends Schema.TaggedErrorClass<ProductHttpConflictError>()(
  "ProductHttpConflictError",
  {
    code: Schema.Literal("product_conflict"),
    reason: Schema.String,
  },
  { httpApiStatus: 409 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(ProductHttpConflictError)(this, { status: 409 });
  }
}

export class ProductHttpInternalError extends Schema.TaggedErrorClass<ProductHttpInternalError>()(
  "ProductHttpInternalError",
  {
    code: Schema.Literal("product_internal_error"),
    message: Schema.String,
  },
  { httpApiStatus: 500 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(ProductHttpInternalError)(this, { status: 500 });
  }
}

export const ProductHttpErrors = [
  ProductHttpValidationError,
  ProductHttpNotFoundError,
  ProductHttpConflictError,
  ProductHttpInternalError,
  EnvironmentScopeRequiredError,
] as const;

// ---- API contract ----

export class ProductProductHttpApi extends HttpApiGroup.make("product")
  .add(
    HttpApiEndpoint.post("savePlan", "/api/product/plans", {
      payload: StructuredPlanWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("loadPlan", "/api/product/plans/:planId", {
      params: Schema.Struct({ planId: Schema.String }),
      success: StructuredPlanWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("saveApproval", "/api/product/plans/:planId/approval", {
      params: Schema.Struct({ planId: Schema.String }),
      payload: PlanApprovalWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("loadApproval", "/api/product/plans/:planId/approval", {
      params: Schema.Struct({ planId: Schema.String }),
      success: PlanApprovalWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("saveCheckDefinition", "/api/product/check-definitions", {
      payload: TrustedCheckConfigWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("listCheckDefinitions", "/api/product/check-definitions", {
      success: Schema.Array(TrustedCheckConfigWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("saveEvidence", "/api/product/evidence", {
      payload: VerificationEvidenceWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("loadEvidenceByRun", "/api/product/evidence/:runId", {
      params: Schema.Struct({ runId: Schema.String }),
      success: Schema.Array(VerificationEvidenceWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("saveAcceptance", "/api/product/acceptance", {
      payload: HumanAcceptanceWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("loadAcceptance", "/api/product/acceptance/:runId", {
      params: Schema.Struct({ runId: Schema.String }),
      success: Schema.NullOr(HumanAcceptanceWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("prepareDispatch", "/api/product/dispatch/prepare", {
      payload: PrepareDispatchRequestWire,
      success: PreparedDispatchWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("completeDispatch", "/api/product/dispatch/complete", {
      payload: CompleteDispatchRequestWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("reconcile", "/api/product/reconcile", {
      success: ReconcileResultWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("providers", "/api/product/providers", {
      success: Schema.Array(ProviderWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("projects", "/api/product/projects", {
      success: Schema.Array(ProjectInfoWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("projectOverview", "/api/product/projects/:projectId/overview", {
      params: Schema.Struct({ projectId: Schema.String }),
      success: ProjectOverviewWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("archiveWorktree", "/api/product/projects/:projectId/worktrees/archive", {
      params: Schema.Struct({ projectId: Schema.String }),
      payload: ArchiveWorktreeRequestWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("restoreWorktree", "/api/product/projects/:projectId/worktrees/restore", {
      params: Schema.Struct({ projectId: Schema.String }),
      payload: ArchiveWorktreeRequestWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("startConversation", "/api/product/conversations/start", {
      payload: StartConversationRequestWire,
      success: ConversationTurnResultWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("sendConversationMessage", "/api/product/conversations/message", {
      payload: SendMessageRequestWire,
      success: ConversationTurnResultWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post(
      "answerConversationQuestion",
      "/api/product/conversations/:conversationId/question/answer",
      {
        params: Schema.Struct({ conversationId: Schema.String }),
        payload: AnswerConversationQuestionRequestWire,
        success: ConversationTurnResultWire,
        error: ProductHttpErrors,
      },
    ).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post(
      "answerConversationPermission",
      "/api/product/conversations/:conversationId/permission/answer",
      {
        params: Schema.Struct({ conversationId: Schema.String }),
        payload: AnswerConversationPermissionRequestWire,
        success: ConversationTurnResultWire,
        error: ProductHttpErrors,
      },
    ).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("getConversation", "/api/product/conversations/:conversationId", {
      params: Schema.Struct({ conversationId: Schema.String }),
      success: ConversationViewWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("startRun", "/api/product/runs/start", {
      payload: StartRunRequestWire,
      success: RunSummaryWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("getRun", "/api/product/runs/:planId/:stepId", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      success: RunSummaryWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("answerQuestion", "/api/product/runs/:planId/:stepId/question/answer", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      payload: AnswerQuestionRequestWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post(
      "answerPermission",
      "/api/product/runs/:planId/:stepId/permission/answer",
      {
        params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
        payload: AnswerPermissionRequestWire,
        success: Schema.Void,
        error: ProductHttpErrors,
      },
    ).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("reviewDetail", "/api/product/runs/:planId/:stepId/review", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      success: ReviewDetailWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("perFileDiff", "/api/product/runs/:planId/:stepId/diff", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      payload: Schema.Struct({ path: Schema.String }),
      success: DiffResultWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("setFileReviewed", "/api/product/runs/:planId/:stepId/files/reviewed", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      payload: SetReviewedRequestWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("cancelRun", "/api/product/runs/:planId/:stepId/cancel", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("decideRecovery", "/api/product/runs/:planId/:stepId/recovery", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      payload: DecideRecoveryRequestWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("reconcileRuns", "/api/product/runs/reconcile", {
      success: ReconcileRunsWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("listPlanRuns", "/api/product/plans/:planId/runs", {
      params: Schema.Struct({ planId: Schema.String }),
      success: Schema.Array(RunHistoryEntryWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("verifyRun", "/api/product/runs/:planId/:stepId/verify", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      success: VerificationEvidenceWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("latestEvidence", "/api/product/runs/:planId/:stepId/evidence", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      success: VerificationEvidenceWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("acceptanceGate", "/api/product/runs/:planId/:stepId/acceptance-gate", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      success: AcceptanceGateWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("addReviewFinding", "/api/product/runs/:planId/:stepId/review-findings", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      payload: ReviewFindingWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("createCorrection", "/api/product/runs/:planId/:stepId/correction", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      payload: CreateCorrectionRequestWire,
      success: Schema.Struct({ planId: Schema.String }),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("saveFramework", "/api/product/frameworks", {
      payload: FrameworkDefinitionWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("listFrameworks", "/api/product/frameworks", {
      success: Schema.Array(FrameworkDefinitionWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("getFramework", "/api/product/frameworks/:frameworkId", {
      params: Schema.Struct({ frameworkId: Schema.String }),
      success: Schema.Array(FrameworkDefinitionWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("buildFrameworkPlan", "/api/product/frameworks/:frameworkId/build", {
      params: Schema.Struct({ frameworkId: Schema.String }),
      payload: BuildFrameworkPlanRequestWire,
      success: Schema.Struct({
        plan: Schema.Unknown,
        planFingerprint: Schema.String,
      }),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("startPipeline", "/api/product/plans/:planId/start", {
      params: Schema.Struct({ planId: Schema.String }),
      success: PipelineStatusWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("getPipeline", "/api/product/plans/:planId/pipeline", {
      params: Schema.Struct({ planId: Schema.String }),
      success: Schema.Option(PipelineStatusWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("cancelPipeline", "/api/product/plans/:planId/cancel", {
      params: Schema.Struct({ planId: Schema.String }),
      success: PipelineStatusWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  ) {}

export class ProductHttpApi extends HttpApi.make("product").add(ProductProductHttpApi) {}
