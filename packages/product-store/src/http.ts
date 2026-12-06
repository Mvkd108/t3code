import * as Schema from "effect/Schema";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { EnvironmentAuthenticatedAuth, EnvironmentScopeRequiredError } from "@t3tools/contracts";
import { AffordabilityMeasurementSchema } from "@review-workspace-next/product-domain";
import { PROJECT_BRIEF_MAX_CHARS } from "./ProductStore.ts";

export const ProjectBriefWire = Schema.Struct({
  projectId: Schema.String,
  content: Schema.String,
  updatedAt: Schema.String,
});

export const SaveProjectBriefRequestWire = Schema.Struct({
  content: Schema.String.check(Schema.isMaxLength(PROJECT_BRIEF_MAX_CHARS)),
});

const measurementFields = AffordabilityMeasurementSchema.fields;
export const ManualAffordabilityRequestWire = Schema.Struct({
  comparisonId: measurementFields.comparisonId,
  taskCategory: measurementFields.taskCategory,
  taskFingerprint: measurementFields.taskFingerprint,
  startingGitRef: measurementFields.startingGitRef,
  completionChecksFingerprint: measurementFields.completionChecksFingerprint,
  workflow: measurementFields.workflow,
  coverage: measurementFields.coverage,
  confounders: measurementFields.confounders,
  planIds: measurementFields.planIds,
  quality: measurementFields.quality,
  counts: measurementFields.counts,
  buckets: measurementFields.buckets,
  elapsedMs: measurementFields.elapsedMs,
  operatorMinutes: measurementFields.operatorMinutes,
});
export const AppAffordabilityRequestWire = Schema.Struct({
  comparisonId: measurementFields.comparisonId,
  taskCategory: measurementFields.taskCategory,
  taskFingerprint: Schema.optional(measurementFields.taskFingerprint),
  startingGitRef: measurementFields.startingGitRef,
  completionChecksFingerprint: Schema.optional(measurementFields.completionChecksFingerprint),
  workflow: measurementFields.workflow,
  planIds: measurementFields.planIds.check(Schema.isMinLength(1)),
  operatorMinutes: measurementFields.operatorMinutes,
  regressions: measurementFields.quality.fields.regressions,
  includesAllWork: Schema.Boolean,
  paymentModes: Schema.Array(
    Schema.Struct({
      providerInstanceId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      paymentMode: Schema.Literals(["subscription", "api"]),
    }),
  ).check(Schema.isMaxLength(32)),
});

const affordabilityWorkflow = Schema.Literals(["direct", "manual-parity", "additional-review"]);
export const AffordabilityPlanChoiceWire = Schema.Struct({
  planId: Schema.String,
  objective: Schema.String,
  workflow: affordabilityWorkflow,
  startingGitRef: Schema.NullOr(Schema.String),
  unresolved: Schema.Boolean,
});
export const AffordabilityConditionsWire = Schema.Struct({
  planId: Schema.String,
  relatedPlanIds: Schema.Array(Schema.String),
  objective: Schema.String,
  taskFingerprint: Schema.String,
  completionChecksFingerprint: Schema.String,
  startingGitRef: Schema.NullOr(Schema.String),
  workflow: affordabilityWorkflow,
  buckets: Schema.Array(
    Schema.Struct({
      providerInstanceId: Schema.String,
      providerModelId: Schema.String,
      providerVersion: Schema.NullOr(Schema.String),
      effort: Schema.NullOr(Schema.String),
    }),
  ),
  notes: Schema.Array(Schema.String),
});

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
  Schema.Struct({ mode: Schema.Literal("project-shared") }),
  Schema.Struct({ mode: Schema.Literal("project-workspace") }),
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
  executionTimeoutMs: Schema.optional(Schema.Number),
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

export const ExecutionBudgetWire = Schema.Struct({
  maxAgentCalls: Schema.optional(Schema.Number),
  maxCostUsd: Schema.optional(Schema.Number),
});

export const StructuredPlanWire = Schema.Struct({
  framework: Schema.optional(
    Schema.Struct({
      frameworkId: Schema.String,
      version: Schema.Number,
      fingerprint: Schema.String,
    }),
  ),
  parentRunId: Schema.optional(Schema.String),
  parentStepId: Schema.optional(Schema.String),
  planId: Schema.String,
  objective: Schema.String,
  createdAt: Schema.String,
  steps: Schema.Array(PlanStepWire),
  approval: PlanApprovalWire,
  requestedPermissions: Schema.Array(PermissionRequestWire),
  risks: Schema.Array(RiskNoteWire),
  /** Links this plan to the deterministic route proposal it implements. */
  routeRecordId: Schema.optional(Schema.String),
  /** The operator's ceiling on additional agent calls and reported spend. */
  budget: Schema.optional(ExecutionBudgetWire),
});

export const PlanBudgetWire = Schema.Struct({
  budget: Schema.optional(ExecutionBudgetWire),
  dispatchedCalls: Schema.Number,
  reportedCostUsd: Schema.optional(Schema.Number),
  override: Schema.optional(
    Schema.Struct({
      grantedAt: Schema.String,
      grantedBy: Schema.optional(Schema.String),
      reason: Schema.String,
    }),
  ),
});

export const BudgetOverrideRequestWire = Schema.Struct({
  reason: Schema.String,
  grantedBy: Schema.optional(Schema.String),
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
  stepId: Schema.optional(Schema.String),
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
  diffFingerprint: Schema.optional(Schema.String),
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

export const RunStateWire = Schema.Struct({
  baselineRef: Schema.optional(Schema.String),
  baselineClean: Schema.optional(Schema.Boolean),
  providerVersion: Schema.optional(Schema.String),
  reasoningEffort: Schema.optional(Schema.String),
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

/** Provider-reported usage for one turn; every count is optional and honest. */
export const NormalizedUsageWire = Schema.Struct({
  status: Schema.Union([
    Schema.Literal("complete"),
    Schema.Literal("partial"),
    Schema.Literal("unavailable"),
  ]),
  usageScope: Schema.optional(Schema.Literal("main_agent")),
  hasSubagents: Schema.optional(Schema.Boolean),
  inputTokens: Schema.optional(Schema.Number),
  outputTokens: Schema.optional(Schema.Number),
  cachedInputTokens: Schema.optional(Schema.Number),
  cacheCreationTokens: Schema.optional(Schema.Number),
  reasoningTokens: Schema.optional(Schema.Number),
  totalCostUsd: Schema.optional(Schema.Number),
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
    usage: Schema.optional(NormalizedUsageWire),
  }),
  Schema.Struct({
    ...NormalizedEventBase.fields,
    kind: Schema.Literal("completed"),
    usage: Schema.optional(NormalizedUsageWire),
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

export const ForceTerminateRequestWire = Schema.Struct({
  decision: Schema.Union([Schema.Literal("cancelled"), Schema.Literal("failed")]),
  reason: Schema.String,
  acknowledgeProviderMayBeLive: Schema.Boolean,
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

const BrowserLocatorWire = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("role"),
    role: Schema.String,
    name: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("text"),
    text: Schema.String,
    exact: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({ kind: Schema.Literal("testId"), testId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("css"), selector: Schema.String }),
]);

const BrowserActionWire = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("goto"), url: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("click"), locator: BrowserLocatorWire }),
  Schema.Struct({
    kind: Schema.Literal("fill"),
    locator: BrowserLocatorWire,
    value: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("press"), key: Schema.String }),
]);

const BrowserAssertionWire = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("visible"), locator: BrowserLocatorWire }),
  Schema.Struct({
    kind: Schema.Literal("text"),
    locator: BrowserLocatorWire,
    contains: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("url"), contains: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("visual"), description: Schema.String }),
]);

const ScreenshotPolicyWire = Schema.Union([
  Schema.Literal("never"),
  Schema.Literal("on-failure"),
  Schema.Literal("always"),
]);

/** A host-owned, replayable browser-check recipe saved against a run and step. */
export const BrowserCheckRecipeWire = Schema.Struct({
  recipeId: Schema.String,
  runId: Schema.String,
  stepId: Schema.String,
  name: Schema.optional(Schema.String),
  worktreePath: Schema.String,
  start: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("environment-port"), port: Schema.Number }),
    Schema.Struct({ kind: Schema.Literal("url"), url: Schema.String }),
  ]),
  viewport: Schema.Struct({ width: Schema.Number, height: Schema.Number }),
  actions: Schema.Array(BrowserActionWire),
  assertions: Schema.Array(BrowserAssertionWire),
  screenshotPolicy: ScreenshotPolicyWire,
});

export const BrowserCheckResultWire = Schema.Union([
  Schema.Literal("passed"),
  Schema.Literal("failed"),
  Schema.Literal("error"),
  Schema.Literal("not-run"),
]);

/** What Verify shows for one recipe: its latest result and staleness. */
export const BrowserCheckSummaryWire = Schema.Struct({
  recipeId: Schema.String,
  runId: Schema.String,
  stepId: Schema.String,
  name: Schema.String,
  recipeFingerprint: Schema.String,
  result: BrowserCheckResultWire,
  stale: Schema.Boolean,
  browserVersion: Schema.optional(Schema.String),
  capturedAt: Schema.optional(Schema.String),
  diffFingerprint: Schema.optional(Schema.String),
  failureReason: Schema.optional(Schema.String),
  artifacts: Schema.optional(Schema.Array(Schema.String)),
  replayRecipeFingerprint: Schema.optional(Schema.String),
});

export const ReviewDetailWire = Schema.Struct({
  evidence: VerificationEvidenceWire,
  evidenceCurrent: Schema.optional(Schema.Boolean),
  reviewedFiles: Schema.Array(ReviewedFileWire),
  /** The step's required trusted-check contract; everything else is advisory. */
  requiredCheckIds: Schema.Array(Schema.String),
  fileStatuses: Schema.Array(FileStatusWire),
  mergeReadiness: MergeReadinessWire,
  /** Host-owned browser checks with their latest (and possibly stale) result. */
  browserChecks: Schema.Array(BrowserCheckSummaryWire),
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

export const ProjectSessionActivityWire = Schema.Struct({
  projectId: Schema.String,
  workspaceRoot: Schema.String,
  runs: Schema.Array(RunReviewEntryWire),
  attention: Schema.Array(
    Schema.Struct({ ...AttentionItemWire.fields, requestId: Schema.optional(Schema.String) }),
  ),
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
  presetId: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  roles: Schema.Struct({
    planner: Schema.Struct({
      selector: Schema.Unknown,
      alias: Schema.optional(Schema.String),
      effort: Schema.optional(Schema.String),
    }),
    prompter: Schema.Struct({
      selector: Schema.Unknown,
      alias: Schema.optional(Schema.String),
      effort: Schema.optional(Schema.String),
    }),
    implementers: Schema.Array(
      Schema.Struct({
        selector: Schema.Unknown,
        alias: Schema.optional(Schema.String),
        effort: Schema.optional(Schema.String),
      }),
    ),
    reviewer: Schema.Struct({
      selector: Schema.Unknown,
      alias: Schema.optional(Schema.String),
      effort: Schema.optional(Schema.String),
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
  /** The route proposal this plan implements, when built from a suggestion. */
  routeRecordId: Schema.optional(Schema.String),
  /** The operator's call/spend ceiling for this plan. */
  budget: Schema.optional(ExecutionBudgetWire),
});

export const FrameworkSelectorWire = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("exact"),
    providerInstanceId: Schema.String,
    providerModelId: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("capability"), capability: Schema.String }),
]);

export const FrameworkPresetRequestWire = Schema.Struct({
  presetId: Schema.Union([
    Schema.Literal("manual-parity"),
    Schema.Literal("manual-parity-two-call"),
    Schema.Literal("balanced"),
    Schema.Literal("full-review"),
  ]),
  frameworkId: Schema.String,
  version: Schema.Number,
  alias: Schema.optional(Schema.String),
  selectors: Schema.Struct({
    prompter: FrameworkSelectorWire,
    implementer: FrameworkSelectorWire,
    reviewer: Schema.optional(FrameworkSelectorWire),
    secondaryImplementer: Schema.optional(FrameworkSelectorWire),
    efforts: Schema.optional(
      Schema.Struct({
        prompter: Schema.optional(Schema.String),
        implementer: Schema.optional(Schema.String),
        reviewer: Schema.optional(Schema.String),
        secondaryImplementer: Schema.optional(Schema.String),
      }),
    ),
  }),
});

export const RouteSuggestRequestWire = Schema.Struct({
  taskType: Schema.Union([
    Schema.Literal("quick-edit"),
    Schema.Literal("multi-file-change"),
    Schema.Literal("review-only"),
    Schema.Literal("investigation"),
    Schema.Literal("unknown"),
  ]),
  frameworkId: Schema.optional(Schema.String),
  maxAgentCalls: Schema.optional(Schema.Number),
});

export const LayoutSuggestionRequestWire = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  /** Review facts as produced by the client adapter. Data only. */
  facts: Schema.Unknown,
  blocks: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      allowedRegions: Schema.Array(Schema.String),
    }),
  ),
});

export const LayoutSuggestionWire = Schema.Struct({
  blocks: Schema.Array(
    Schema.Struct({ blockId: Schema.String, region: Schema.String, prominence: Schema.String }),
  ),
});

export const RouteRecordWire = Schema.Struct({
  recordId: Schema.String,
  taskType: Schema.String,
  decisionKind: Schema.String,
  frameworkId: Schema.optional(Schema.String),
  presetId: Schema.optional(Schema.String),
  reason: Schema.String,
  createdAt: Schema.String,
  outcome: Schema.optional(Schema.String),
  agentCalls: Schema.optional(Schema.Number),
  tokens: Schema.optional(Schema.Number),
  latencyMs: Schema.optional(Schema.Number),
});

export const FrameworkPresetWire = Schema.Struct({
  presetId: Schema.String,
  name: Schema.String,
  description: Schema.String,
  expectedModelCalls: Schema.Number,
  definition: FrameworkDefinitionWire,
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
  title: Schema.optional(Schema.String),
});

export const StartConversationRequestWire = Schema.Struct({
  conversationId: Schema.String,
  projectId: Schema.String,
  objective: Schema.String,
  coordinatorModel: CoordinatorModelSelectionWire,
  budget: Schema.optional(ExecutionBudgetWire),
});

export const SendMessageRequestWire = Schema.Struct({
  conversationId: Schema.String,
  content: Schema.String,
  budget: Schema.optional(ExecutionBudgetWire),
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
  version: Schema.optional(Schema.String),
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

export class ProductHttpValidationError extends Schema.TaggedError<ProductHttpValidationError>()(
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

export class ProductHttpNotFoundError extends Schema.TaggedError<ProductHttpNotFoundError>()(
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

export class ProductHttpConflictError extends Schema.TaggedError<ProductHttpConflictError>()(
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

export class ProductHttpInternalError extends Schema.TaggedError<ProductHttpInternalError>()(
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

export class ProductProductHttpApi extends HttpApiGroup.make("product")
  .add(
    HttpApiEndpoint.post(
      "saveManualAffordabilityMeasurement",
      "/api/product/affordability/measurements",
      {
        payload: ManualAffordabilityRequestWire,
        success: AffordabilityMeasurementSchema,
        error: ProductHttpErrors,
      },
    ).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get(
      "listAffordabilityMeasurements",
      "/api/product/affordability/measurements",
      {
        success: Schema.Array(AffordabilityMeasurementSchema),
        error: ProductHttpErrors,
      },
    ).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post(
      "captureAppAffordabilityMeasurement",
      "/api/product/affordability/capture",
      {
        payload: AppAffordabilityRequestWire,
        success: AffordabilityMeasurementSchema,
        error: ProductHttpErrors,
      },
    ).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("affordabilityReport", "/api/product/affordability/report", {
      query: Schema.Struct({ comparisonId: Schema.optional(measurementFields.comparisonId) }),
      success: Schema.Unknown,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("listAffordabilityPlans", "/api/product/affordability/plans", {
      success: Schema.Array(AffordabilityPlanChoiceWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("affordabilityConditions", "/api/product/affordability/conditions", {
      query: Schema.Struct({ planId: Schema.String }),
      success: AffordabilityConditionsWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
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
      query: Schema.Struct({ stepId: Schema.optional(Schema.String) }),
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
    HttpApiEndpoint.get("sessionActivity", "/api/product/session-activity", {
      success: Schema.Array(ProjectSessionActivityWire),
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
    HttpApiEndpoint.post("saveBrowserCheck", "/api/product/runs/:planId/:stepId/browser-checks", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      payload: BrowserCheckRecipeWire,
      success: BrowserCheckSummaryWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get(
      "browserScreenshot",
      "/api/product/runs/:planId/:stepId/browser-checks/:recipeId/artifacts/:index",
      {
        params: Schema.Struct({
          planId: Schema.String,
          stepId: Schema.String,
          recipeId: Schema.String,
          index: Schema.NumberFromString,
        }),
        success: Schema.String,
        error: ProductHttpErrors,
      },
    ).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post(
      "runBrowserCheck",
      "/api/product/runs/:planId/:stepId/browser-checks/:recipeId/run",
      {
        params: Schema.Struct({
          planId: Schema.String,
          stepId: Schema.String,
          recipeId: Schema.String,
        }),
        success: BrowserCheckSummaryWire,
        error: ProductHttpErrors,
      },
    ).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("planBudget", "/api/product/plans/:planId/budget", {
      params: Schema.Struct({ planId: Schema.String }),
      success: PlanBudgetWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("grantBudgetOverride", "/api/product/plans/:planId/budget-override", {
      params: Schema.Struct({ planId: Schema.String }),
      payload: BudgetOverrideRequestWire,
      success: Schema.Void,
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
    HttpApiEndpoint.post("forceTerminateRun", "/api/product/runs/:planId/:stepId/force-terminate", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      payload: ForceTerminateRequestWire,
      success: Schema.Void,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("confirmProviderStop", "/api/product/runs/:planId/:stepId/provider-stop", {
      params: Schema.Struct({ planId: Schema.String, stepId: Schema.String }),
      success: Schema.Boolean,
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
    HttpApiEndpoint.post("instantiateFrameworkPreset", "/api/product/frameworks/presets", {
      payload: FrameworkPresetRequestWire,
      success: FrameworkPresetWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("suggestRoute", "/api/product/routing/suggest", {
      payload: RouteSuggestRequestWire,
      success: Schema.Unknown,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("suggestLayout", "/api/product/adaptive/layout-suggestion", {
      payload: LayoutSuggestionRequestWire,
      success: LayoutSuggestionWire,
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("listRouteRecords", "/api/product/routing/records", {
      success: Schema.Array(RouteRecordWire),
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
  )
  .add(
    HttpApiEndpoint.get("getProjectBrief", "/api/product/projects/:projectId/brief", {
      params: Schema.Struct({ projectId: Schema.String }),
      success: Schema.Option(ProjectBriefWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.put("saveProjectBrief", "/api/product/projects/:projectId/brief", {
      params: Schema.Struct({ projectId: Schema.String }),
      payload: SaveProjectBriefRequestWire,
      success: Schema.Option(ProjectBriefWire),
      error: ProductHttpErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  ) {}

export class ProductHttpApi extends HttpApi.make("product").add(ProductProductHttpApi) {}
