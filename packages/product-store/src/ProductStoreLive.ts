// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import { isSqlError, UniqueViolation } from "effect/sql/SqlError";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  AffordabilityMeasurementSchema,
  applyApproval,
  budgetStatus,
  canonicalPath,
  computePlanFingerprint,
  frameworkFingerprint,
  type BrowserCheckEvidence,
  type BrowserCheckRecipe,
  type CoordinatorConversation,
  type CoordinatorMessage,
  type FrameworkDefinition,
  type HumanAcceptance,
  type PlanApproval,
  type StructuredPlan,
  type TrustedCheckConfig,
  type VerificationEvidence,
  type WorktreeLease,
} from "@review-workspace-next/product-domain";
import { summarizeRunUsage, type NormalizedEvent } from "@review-workspace-next/harness";

import { runProductStoreMigrations } from "./migrations.ts";
import { Platform as HostProcessPlatform } from "@t3tools/shared/HostProcess";
import { hostWorktreeIdentity } from "./worktreeIdentity.ts";
import {
  PROJECT_BRIEF_MAX_CHARS,
  ProductStore,
  type ApprovalError,
  type BrowserCheckEvidenceRow,
  type BrowserCheckRecipeRow,
  type DispatchRecord,
  type ProductRunRecord,
  type ProductStoreShape,
  type ProjectBriefRecord,
  type RouteRecordRow,
} from "./ProductStore.ts";
import { ProductStoreDecodeError, ProductStoreError } from "./errors.ts";

const toSqlError = (operation: string) => (cause: unknown) =>
  new ProductStoreError({ operation, cause });

const toStoreError = (operation: string) => (cause: unknown) =>
  Schema.isSchemaError(cause)
    ? ProductStoreDecodeError.fromSchemaError(operation, cause)
    : new ProductStoreError({ operation, cause });

const isUniqueViolationSchema = Schema.is(UniqueViolation);

const isUniqueViolation = (cause: unknown): boolean =>
  isSqlError(cause) && isUniqueViolationSchema(cause.reason);

const json = (value: unknown) => JSON.stringify(value);
const decodeAffordabilityMeasurement = Schema.decodeUnknownEffect(AffordabilityMeasurementSchema);

// Input schemas carry the JSON blobs as opaque values; result schemas decode
// them with `fromJsonString`.
const SavePlanRequest = Schema.Struct({
  planId: Schema.String,
  planJson: Schema.Unknown,
  approvalState: Schema.String,
  objective: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

const SaveApprovalRequest = Schema.Struct({
  planId: Schema.String,
  approvalJson: Schema.Unknown,
  decidedAt: Schema.String,
});

const SaveCheckDefinitionRequest = Schema.Struct({
  checkId: Schema.String,
  definitionJson: Schema.Unknown,
  definitionHash: Schema.String,
  createdAt: Schema.String,
});

const SaveEvidenceRequest = Schema.Struct({
  evidenceId: Schema.String,
  runId: Schema.String,
  evidenceJson: Schema.Unknown,
  capturedAt: Schema.String,
});

const SaveAcceptanceRequest = Schema.Struct({
  runId: Schema.String,
  stepId: Schema.String,
  acceptanceJson: Schema.Unknown,
  decidedAt: Schema.String,
});

const LeaseRequest = Schema.Struct({
  leaseId: Schema.String,
  worktreePath: Schema.String,
  kind: Schema.String,
  holderId: Schema.String,
  acquiredAt: Schema.String,
  heartbeatAt: Schema.String,
  heartbeatToken: Schema.String,
  releasedAt: Schema.NullOr(Schema.String),
});

const DispatchRequest = Schema.Struct({
  runId: Schema.String,
  stepId: Schema.String,
  planId: Schema.String,
  commandId: Schema.String,
  threadId: Schema.String,
  worktreePath: Schema.String,
  providerInstanceId: Schema.String,
  providerModelId: Schema.String,
  dispatchedAt: Schema.String,
  leaseId: Schema.String,
  leaseHeartbeatToken: Schema.String,
  outcomeStatus: Schema.NullOr(Schema.String),
  outcomeDetail: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
});

const PlanRow = Schema.Struct({
  planId: Schema.String,
  planJson: Schema.fromJsonString(Schema.Unknown),
  approvalState: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

const ApprovalRow = Schema.Struct({
  planId: Schema.String,
  approvalJson: Schema.fromJsonString(Schema.Unknown),
  decidedAt: Schema.String,
});

const CheckDefinitionRow = Schema.Struct({
  checkId: Schema.String,
  definitionJson: Schema.fromJsonString(Schema.Unknown),
  definitionHash: Schema.String,
  createdAt: Schema.String,
});

const EvidenceRow = Schema.Struct({
  evidenceId: Schema.String,
  runId: Schema.String,
  evidenceJson: Schema.fromJsonString(Schema.Unknown),
  capturedAt: Schema.String,
});

const AcceptanceRow = Schema.Struct({
  runId: Schema.String,
  acceptanceJson: Schema.fromJsonString(Schema.Unknown),
  decidedAt: Schema.String,
});

const BrowserRecipeRow = Schema.Struct({
  recipeId: Schema.String,
  runId: Schema.String,
  stepId: Schema.String,
  name: Schema.NullOr(Schema.String),
  recipeJson: Schema.fromJsonString(Schema.Unknown),
  recipeFingerprint: Schema.String,
  createdAt: Schema.String,
});

const BrowserEvidenceRow = Schema.Struct({
  evidenceId: Schema.String,
  recipeId: Schema.String,
  runId: Schema.String,
  stepId: Schema.String,
  evidenceJson: Schema.fromJsonString(Schema.Unknown),
  result: Schema.String,
  diffFingerprint: Schema.String,
  capturedAt: Schema.String,
});

const BudgetOverrideRow = Schema.Struct({
  planId: Schema.String,
  grantedAt: Schema.String,
  grantedBy: Schema.NullOr(Schema.String),
  reason: Schema.String,
});

const LeaseRow = Schema.Struct({
  leaseId: Schema.String,
  worktreePath: Schema.String,
  kind: Schema.String,
  holderId: Schema.String,
  acquiredAt: Schema.String,
  heartbeatAt: Schema.String,
  heartbeatToken: Schema.String,
  releasedAt: Schema.NullOr(Schema.String),
});

const DispatchRow = Schema.Struct({
  runId: Schema.String,
  stepId: Schema.String,
  planId: Schema.String,
  commandId: Schema.String,
  threadId: Schema.String,
  worktreePath: Schema.String,
  providerInstanceId: Schema.String,
  providerModelId: Schema.String,
  dispatchedAt: Schema.String,
  leaseId: Schema.String,
  leaseHeartbeatToken: Schema.String,
  outcomeStatus: Schema.NullOr(Schema.String),
  outcomeDetail: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
});

const PlanIdRequest = Schema.Struct({ planId: Schema.String });
const RunIdRequest = Schema.Struct({ runId: Schema.String });
const WorktreeRequest = Schema.Struct({ worktreePath: Schema.String });
const LeaseIdRequest = Schema.Struct({ leaseId: Schema.String });
const DispatchKeyRequest = Schema.Struct({ runId: Schema.String, stepId: Schema.String });
const BrowserRecipeIdRequest = Schema.Struct({ recipeId: Schema.String });
const BrowserChecksRunRequest = Schema.Struct({ runId: Schema.String, stepId: Schema.String });

const toBrowserCheckRecipeRow = (row: typeof BrowserRecipeRow.Type): BrowserCheckRecipeRow => ({
  recipeId: row.recipeId,
  runId: row.runId,
  stepId: row.stepId,
  ...(row.name !== null ? { name: row.name } : {}),
  recipe: row.recipeJson as BrowserCheckRecipe,
  recipeFingerprint: row.recipeFingerprint,
  createdAt: row.createdAt,
});

const toBrowserCheckEvidenceRow = (
  row: typeof BrowserEvidenceRow.Type,
): BrowserCheckEvidenceRow => ({
  evidenceId: row.evidenceId,
  recipeId: row.recipeId,
  runId: row.runId,
  stepId: row.stepId,
  evidence: row.evidenceJson as BrowserCheckEvidence,
  result: row.result as BrowserCheckEvidenceRow["result"],
  diffFingerprint: row.diffFingerprint,
  capturedAt: row.capturedAt,
});

const RunRow = Schema.Struct({
  baselineRef: Schema.NullOr(Schema.String),
  baselineClean: Schema.NullOr(Schema.Number),
  providerVersion: Schema.NullOr(Schema.String),
  reasoningEffort: Schema.NullOr(Schema.String),
  runId: Schema.String,
  planId: Schema.String,
  stepId: Schema.String,
  planFingerprint: Schema.String,
  commandId: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  harnessSessionId: Schema.NullOr(Schema.String),
  worktreePath: Schema.String,
  providerInstanceId: Schema.String,
  providerModelId: Schema.String,
  message: Schema.String,
  state: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  terminalAt: Schema.NullOr(Schema.String),
  errorDetail: Schema.NullOr(Schema.String),
});

const RunEventRow = Schema.Struct({
  eventId: Schema.String,
  runId: Schema.String,
  eventJson: Schema.fromJsonString(Schema.Unknown),
  occurredAt: Schema.String,
});

const ConversationRow = Schema.Struct({
  conversationId: Schema.String,
  projectId: Schema.String,
  objective: Schema.String,
  coordinatorInstanceId: Schema.String,
  coordinatorModelId: Schema.String,
  state: Schema.String,
  activePlanId: Schema.NullOr(Schema.String),
  activeProposalJson: Schema.NullOr(Schema.fromJsonString(Schema.Unknown)),
  coordinatorSessionId: Schema.NullOr(Schema.String),
  pendingPermissionRequestId: Schema.NullOr(Schema.String),
  pendingQuestionRequestId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

const CoordinatorMessageRow = Schema.Struct({
  messageId: Schema.String,
  conversationId: Schema.String,
  role: Schema.String,
  content: Schema.String,
  createdAt: Schema.String,
});

function toConversation(row: Schema.Schema.Type<typeof ConversationRow>): CoordinatorConversation {
  return {
    conversationId: row.conversationId,
    projectId: row.projectId,
    objective: row.objective,
    coordinatorModel: {
      providerInstanceId: row.coordinatorInstanceId,
      providerModelId: row.coordinatorModelId,
    },
    state: row.state as CoordinatorConversation["state"],
    ...(row.activePlanId !== null ? { activePlanId: row.activePlanId } : {}),
    ...(row.activeProposalJson !== null
      ? { activeProposal: row.activeProposalJson as CoordinatorConversation["activeProposal"] }
      : {}),
    ...(row.coordinatorSessionId !== null
      ? { coordinatorSessionId: row.coordinatorSessionId }
      : {}),
    ...(row.pendingPermissionRequestId !== null
      ? { pendingPermissionRequestId: row.pendingPermissionRequestId }
      : {}),
    ...(row.pendingQuestionRequestId !== null
      ? { pendingQuestionRequestId: row.pendingQuestionRequestId }
      : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toRunRecord(row: Schema.Schema.Type<typeof RunRow>): ProductRunRecord {
  return {
    ...(row.baselineRef !== null ? { baselineRef: row.baselineRef } : {}),
    ...(row.baselineClean !== null ? { baselineClean: row.baselineClean === 1 } : {}),
    ...(row.providerVersion !== null ? { providerVersion: row.providerVersion } : {}),
    ...(row.reasoningEffort !== null ? { reasoningEffort: row.reasoningEffort } : {}),
    runId: row.runId,
    planId: row.planId,
    stepId: row.stepId,
    planFingerprint: row.planFingerprint,
    commandId: row.commandId,
    ...(row.projectId !== null ? { projectId: row.projectId } : {}),
    ...(row.harnessSessionId !== null ? { harnessSessionId: row.harnessSessionId } : {}),
    worktreePath: row.worktreePath,
    providerInstanceId: row.providerInstanceId,
    providerModelId: row.providerModelId,
    message: row.message,
    state: row.state as ProductRunRecord["state"],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.terminalAt !== null ? { terminalAt: row.terminalAt } : {}),
    ...(row.errorDetail !== null ? { errorDetail: row.errorDetail } : {}),
  };
}

function toWorktreeLease(row: Schema.Schema.Type<typeof LeaseRow>): WorktreeLease {
  return {
    leaseId: row.leaseId,
    worktreePath: row.worktreePath,
    kind: row.kind as WorktreeLease["kind"],
    holderId: row.holderId,
    acquiredAt: row.acquiredAt,
    heartbeatAt: row.heartbeatAt,
    heartbeatToken: row.heartbeatToken,
    ...(row.releasedAt !== null ? { releasedAt: row.releasedAt } : {}),
  };
}

function toDispatchRecord(row: Schema.Schema.Type<typeof DispatchRow>): DispatchRecord {
  return {
    runId: row.runId,
    stepId: row.stepId,
    planId: row.planId,
    commandId: row.commandId,
    threadId: row.threadId,
    worktreePath: row.worktreePath,
    providerInstanceId: row.providerInstanceId,
    providerModelId: row.providerModelId,
    dispatchedAt: row.dispatchedAt,
    leaseId: row.leaseId,
    leaseHeartbeatToken: row.leaseHeartbeatToken,
    outcomeStatus: row.outcomeStatus as DispatchRecord["outcomeStatus"],
    ...(row.outcomeDetail !== null ? { outcomeDetail: row.outcomeDetail } : {}),
    ...(row.finishedAt !== null ? { finishedAt: row.finishedAt } : {}),
  };
}

const makeProductStore = Effect.gen(function* () {
  // ponytail: one local server owns admission; use database reservations before supporting multiple hosts.
  const dispatchLock = yield* Semaphore.make(1);
  const sql = yield* SqlClient.SqlClient;
  const platform = yield* HostProcessPlatform;
  yield* runProductStoreMigrations();

  const savePlan = SqlSchema.void({
    Request: SavePlanRequest,
    execute: (row) =>
      sql`INSERT INTO review_plans (plan_id, plan_json, approval_state, objective, created_at, updated_at)
          VALUES (${row.planId}, ${json(row.planJson)}, ${row.approvalState}, ${row.objective}, ${row.createdAt}, ${row.updatedAt})
          ON CONFLICT (plan_id) DO UPDATE SET
            plan_json = excluded.plan_json,
            approval_state = excluded.approval_state,
            objective = excluded.objective,
            updated_at = excluded.updated_at`,
  });

  const loadPlan = SqlSchema.findOneOption({
    Request: PlanIdRequest,
    Result: PlanRow,
    execute: ({ planId }) =>
      sql`SELECT plan_id AS "planId", plan_json AS "planJson", approval_state AS "approvalState",
                 created_at AS "createdAt", updated_at AS "updatedAt"
          FROM review_plans WHERE plan_id = ${planId}`,
  });

  const saveApproval = SqlSchema.void({
    Request: SaveApprovalRequest,
    execute: (row) =>
      sql`INSERT INTO review_approvals (plan_id, approval_json, decided_at)
          VALUES (${row.planId}, ${json(row.approvalJson)}, ${row.decidedAt})
          ON CONFLICT (plan_id) DO UPDATE SET
            approval_json = excluded.approval_json,
            decided_at = excluded.decided_at`,
  });

  const loadApproval = SqlSchema.findOneOption({
    Request: PlanIdRequest,
    Result: ApprovalRow,
    execute: ({ planId }) =>
      sql`SELECT plan_id AS "planId", approval_json AS "approvalJson", decided_at AS "decidedAt"
          FROM review_approvals WHERE plan_id = ${planId}`,
  });

  const saveCheckDefinition = SqlSchema.void({
    Request: SaveCheckDefinitionRequest,
    execute: (row) =>
      sql`INSERT INTO review_check_definitions (check_id, definition_json, definition_hash, created_at)
          VALUES (${row.checkId}, ${json(row.definitionJson)}, ${row.definitionHash}, ${row.createdAt})
          ON CONFLICT (check_id) DO UPDATE SET
            definition_json = excluded.definition_json,
            definition_hash = excluded.definition_hash`,
  });

  const loadCheckDefinition = SqlSchema.findOneOption({
    Request: Schema.Struct({ checkId: Schema.String }),
    Result: CheckDefinitionRow,
    execute: ({ checkId }) =>
      sql`SELECT check_id AS "checkId", definition_json AS "definitionJson",
                 definition_hash AS "definitionHash", created_at AS "createdAt"
          FROM review_check_definitions WHERE check_id = ${checkId}`,
  });

  const listCheckDefinitions = SqlSchema.findAll({
    Request: Schema.Void,
    Result: CheckDefinitionRow,
    execute: () =>
      sql`SELECT check_id AS "checkId", definition_json AS "definitionJson",
                 definition_hash AS "definitionHash", created_at AS "createdAt"
          FROM review_check_definitions ORDER BY check_id ASC`,
  });

  const saveEvidence = SqlSchema.void({
    Request: SaveEvidenceRequest,
    execute: (row) =>
      sql`INSERT INTO review_evidence (evidence_id, run_id, evidence_json, captured_at)
          VALUES (${row.evidenceId}, ${row.runId}, ${json(row.evidenceJson)}, ${row.capturedAt})
          ON CONFLICT (evidence_id) DO UPDATE SET
            run_id = excluded.run_id,
            evidence_json = excluded.evidence_json,
            captured_at = excluded.captured_at`,
  });

  const loadEvidenceByRun = SqlSchema.findAll({
    Request: RunIdRequest,
    Result: EvidenceRow,
    execute: ({ runId }) =>
      sql`SELECT evidence_id AS "evidenceId", run_id AS "runId", evidence_json AS "evidenceJson",
                 captured_at AS "capturedAt"
          FROM review_evidence WHERE run_id = ${runId} ORDER BY captured_at ASC, rowid ASC`,
  });

  const saveAcceptance = SqlSchema.void({
    Request: SaveAcceptanceRequest,
    execute: (row) =>
      sql`INSERT INTO review_acceptances (run_id, step_id, acceptance_json, decided_at)
          VALUES (${row.runId}, ${row.stepId}, ${json(row.acceptanceJson)}, ${row.decidedAt})
          ON CONFLICT (run_id, step_id) DO UPDATE SET
            acceptance_json = excluded.acceptance_json,
            decided_at = excluded.decided_at`,
  });

  const loadAcceptance = SqlSchema.findOneOption({
    Request: Schema.Struct({ runId: Schema.String, stepId: Schema.NullOr(Schema.String) }),
    Result: AcceptanceRow,
    execute: ({ runId, stepId }) =>
      sql`SELECT run_id AS "runId", acceptance_json AS "acceptanceJson", decided_at AS "decidedAt"
          FROM review_acceptances WHERE run_id = ${runId}
            AND (${stepId} IS NULL OR step_id = ${stepId})
            AND (${stepId} IS NOT NULL OR (SELECT COUNT(*) FROM review_acceptances WHERE run_id = ${runId}) = 1)`,
  });

  const loadBrowserRecipe = SqlSchema.findOneOption({
    Request: BrowserRecipeIdRequest,
    Result: BrowserRecipeRow,
    execute: ({ recipeId }) =>
      sql`SELECT recipe_id AS "recipeId", run_id AS "runId", step_id AS "stepId", name,
                 recipe_json AS "recipeJson", recipe_fingerprint AS "recipeFingerprint",
                 created_at AS "createdAt"
          FROM review_browser_recipes WHERE recipe_id = ${recipeId}`,
  });

  const listBrowserRecipes = SqlSchema.findAll({
    Request: BrowserChecksRunRequest,
    Result: BrowserRecipeRow,
    execute: ({ runId, stepId }) =>
      sql`SELECT recipe_id AS "recipeId", run_id AS "runId", step_id AS "stepId", name,
                 recipe_json AS "recipeJson", recipe_fingerprint AS "recipeFingerprint",
                 created_at AS "createdAt"
          FROM review_browser_recipes
          WHERE run_id = ${runId} AND step_id = ${stepId}
          ORDER BY created_at ASC, rowid ASC`,
  });

  const listBrowserEvidence = SqlSchema.findAll({
    Request: BrowserChecksRunRequest,
    Result: BrowserEvidenceRow,
    execute: ({ runId, stepId }) =>
      sql`SELECT evidence_id AS "evidenceId", recipe_id AS "recipeId", run_id AS "runId",
                 step_id AS "stepId", evidence_json AS "evidenceJson", result,
                 diff_fingerprint AS "diffFingerprint", captured_at AS "capturedAt"
          FROM review_browser_evidence
          WHERE run_id = ${runId} AND step_id = ${stepId}
          ORDER BY captured_at ASC, rowid ASC`,
  });

  const loadBudgetOverride = SqlSchema.findOneOption({
    Request: PlanIdRequest,
    Result: BudgetOverrideRow,
    execute: ({ planId }) =>
      sql`SELECT plan_id AS "planId", granted_at AS "grantedAt", granted_by AS "grantedBy", reason
          FROM review_budget_overrides WHERE plan_id = ${planId}`,
  });

  const findActiveWriter = SqlSchema.findOneOption({
    Request: WorktreeRequest,
    Result: LeaseRow,
    execute: ({ worktreePath }) =>
      Effect.try({
        try: () => hostWorktreeIdentity(worktreePath, platform),
        catch: toSqlError("ProductStore.worktreeIdentity"),
      }).pipe(
        Effect.flatMap(
          (identity) => sql`SELECT lease_id AS "leaseId", worktree_path AS "worktreePath", kind,
                 holder_id AS "holderId", acquired_at AS "acquiredAt", heartbeat_at AS "heartbeatAt",
                 heartbeat_token AS "heartbeatToken", released_at AS "releasedAt"
          FROM review_leases
          WHERE path_identity = ${identity} AND kind = 'writer' AND released_at IS NULL`,
        ),
      ),
  });

  const insertLease = SqlSchema.void({
    Request: LeaseRequest,
    execute: (row) =>
      Effect.try({
        try: () => hostWorktreeIdentity(row.worktreePath, platform),
        catch: toSqlError("ProductStore.worktreeIdentity"),
      }).pipe(
        Effect.flatMap(
          (
            identity,
          ) => sql`INSERT INTO review_leases (lease_id, worktree_path, path_identity, kind, holder_id, acquired_at, heartbeat_at, heartbeat_token, released_at)
          VALUES (${row.leaseId}, ${row.worktreePath}, ${identity}, ${row.kind}, ${row.holderId}, ${row.acquiredAt}, ${row.heartbeatAt}, ${row.heartbeatToken}, ${row.releasedAt})`,
        ),
      ),
  });

  const findLeaseById = SqlSchema.findOneOption({
    Request: LeaseIdRequest,
    Result: LeaseRow,
    execute: ({ leaseId }) =>
      sql`SELECT lease_id AS "leaseId", worktree_path AS "worktreePath", kind,
                 holder_id AS "holderId", acquired_at AS "acquiredAt", heartbeat_at AS "heartbeatAt",
                 heartbeat_token AS "heartbeatToken", released_at AS "releasedAt"
          FROM review_leases WHERE lease_id = ${leaseId}`,
  });

  const updateLeaseHeartbeat = SqlSchema.void({
    Request: LeaseRequest,
    execute: (row) =>
      sql`UPDATE review_leases SET heartbeat_at = ${row.heartbeatAt} WHERE lease_id = ${row.leaseId}`,
  });

  const updateLeaseReleased = SqlSchema.void({
    Request: LeaseRequest,
    execute: (row) =>
      sql`UPDATE review_leases SET released_at = ${row.releasedAt} WHERE lease_id = ${row.leaseId}`,
  });

  const listActiveLeases = SqlSchema.findAll({
    Request: Schema.Void,
    Result: LeaseRow,
    execute: () =>
      sql`SELECT lease_id AS "leaseId", worktree_path AS "worktreePath", kind,
                 holder_id AS "holderId", acquired_at AS "acquiredAt", heartbeat_at AS "heartbeatAt",
                 heartbeat_token AS "heartbeatToken", released_at AS "releasedAt"
          FROM review_leases WHERE released_at IS NULL ORDER BY worktree_path ASC, lease_id ASC`,
  });

  const insertDispatch = SqlSchema.void({
    Request: DispatchRequest,
    execute: (row) =>
      sql`INSERT INTO review_dispatches (run_id, step_id, plan_id, command_id, thread_id, worktree_path, provider_instance_id, provider_model_id, dispatched_at, lease_id, lease_heartbeat_token, outcome_status, outcome_detail, finished_at)
          VALUES (${row.runId}, ${row.stepId}, ${row.planId}, ${row.commandId}, ${row.threadId}, ${row.worktreePath}, ${row.providerInstanceId}, ${row.providerModelId}, ${row.dispatchedAt}, ${row.leaseId}, ${row.leaseHeartbeatToken}, ${row.outcomeStatus}, ${row.outcomeDetail}, ${row.finishedAt})`,
  });

  const findDispatch = SqlSchema.findOneOption({
    Request: DispatchKeyRequest,
    Result: DispatchRow,
    execute: ({ runId, stepId }) =>
      sql`SELECT run_id AS "runId", step_id AS "stepId", plan_id AS "planId", command_id AS "commandId",
                 thread_id AS "threadId", worktree_path AS "worktreePath",
                 provider_instance_id AS "providerInstanceId", provider_model_id AS "providerModelId",
                 dispatched_at AS "dispatchedAt", lease_id AS "leaseId",
                 lease_heartbeat_token AS "leaseHeartbeatToken",
                 outcome_status AS "outcomeStatus",
                 outcome_detail AS "outcomeDetail", finished_at AS "finishedAt"
          FROM review_dispatches WHERE run_id = ${runId} AND step_id = ${stepId}`,
  });

  const listDispatches = SqlSchema.findAll({
    Request: RunIdRequest,
    Result: DispatchRow,
    execute: ({ runId }) =>
      sql`SELECT run_id AS "runId", step_id AS "stepId", plan_id AS "planId", command_id AS "commandId",
                 thread_id AS "threadId", worktree_path AS "worktreePath",
                 provider_instance_id AS "providerInstanceId", provider_model_id AS "providerModelId",
                 dispatched_at AS "dispatchedAt", lease_id AS "leaseId",
                 lease_heartbeat_token AS "leaseHeartbeatToken",
                 outcome_status AS "outcomeStatus",
                 outcome_detail AS "outcomeDetail", finished_at AS "finishedAt"
          FROM review_dispatches WHERE run_id = ${runId} ORDER BY step_id ASC`,
  });

  const listInFlightDispatches = SqlSchema.findAll({
    Request: Schema.Void,
    Result: DispatchRow,
    execute: () =>
      sql`SELECT run_id AS "runId", step_id AS "stepId", plan_id AS "planId", command_id AS "commandId",
                 thread_id AS "threadId", worktree_path AS "worktreePath",
                 provider_instance_id AS "providerInstanceId", provider_model_id AS "providerModelId",
                 dispatched_at AS "dispatchedAt", lease_id AS "leaseId",
                 lease_heartbeat_token AS "leaseHeartbeatToken",
                 outcome_status AS "outcomeStatus",
                 outcome_detail AS "outcomeDetail", finished_at AS "finishedAt"
          FROM review_dispatches WHERE outcome_status IS NULL ORDER BY dispatched_at ASC`,
  });

  const markDispatchOutcome = SqlSchema.void({
    Request: DispatchRequest,
    execute: (row) =>
      sql`UPDATE review_dispatches
          SET outcome_status = ${row.outcomeStatus}, outcome_detail = ${row.outcomeDetail}, finished_at = ${row.finishedAt}
          WHERE run_id = ${row.runId} AND step_id = ${row.stepId}`,
  });

  const insertRun = SqlSchema.void({
    Request: Schema.Struct({
      baselineRef: Schema.NullOr(Schema.String),
      baselineClean: Schema.NullOr(Schema.Number),
      providerVersion: Schema.NullOr(Schema.String),
      reasoningEffort: Schema.NullOr(Schema.String),
      runId: Schema.String,
      planId: Schema.String,
      stepId: Schema.String,
      planFingerprint: Schema.String,
      commandId: Schema.String,
      projectId: Schema.NullOr(Schema.String),
      harnessSessionId: Schema.NullOr(Schema.String),
      worktreePath: Schema.String,
      providerInstanceId: Schema.String,
      providerModelId: Schema.String,
      message: Schema.String,
      state: Schema.String,
      createdAt: Schema.String,
      updatedAt: Schema.String,
      terminalAt: Schema.NullOr(Schema.String),
      errorDetail: Schema.NullOr(Schema.String),
    }),
    execute: (row) =>
      sql`INSERT INTO review_runs (baseline_ref, baseline_clean, provider_version, reasoning_effort, run_id, plan_id, step_id, plan_fingerprint, command_id, project_id, harness_session_id, worktree_path, provider_instance_id, provider_model_id, message, state, created_at, updated_at, terminal_at, error_detail)
          VALUES (${row.baselineRef}, ${row.baselineClean}, ${row.providerVersion}, ${row.reasoningEffort}, ${row.runId}, ${row.planId}, ${row.stepId}, ${row.planFingerprint}, ${row.commandId}, ${row.projectId}, ${row.harnessSessionId}, ${row.worktreePath}, ${row.providerInstanceId}, ${row.providerModelId}, ${row.message}, ${row.state}, ${row.createdAt}, ${row.updatedAt}, ${row.terminalAt}, ${row.errorDetail})
          ON CONFLICT (run_id, step_id) DO UPDATE SET
            baseline_clean = COALESCE(review_runs.baseline_clean, excluded.baseline_clean),
            provider_version = COALESCE(review_runs.provider_version, excluded.provider_version),
            reasoning_effort = COALESCE(review_runs.reasoning_effort, excluded.reasoning_effort),
            project_id = excluded.project_id,
            harness_session_id = excluded.harness_session_id,
            state = excluded.state,
            updated_at = excluded.updated_at,
            terminal_at = excluded.terminal_at,
            error_detail = excluded.error_detail`,
  });

  const findRun = SqlSchema.findOneOption({
    Request: DispatchKeyRequest,
    Result: RunRow,
    execute: ({ runId, stepId }) =>
      sql`SELECT baseline_ref AS "baselineRef", baseline_clean AS "baselineClean", provider_version AS "providerVersion", reasoning_effort AS "reasoningEffort",
                 run_id AS "runId", plan_id AS "planId", step_id AS "stepId",
                 plan_fingerprint AS "planFingerprint", command_id AS "commandId",
                 project_id AS "projectId", harness_session_id AS "harnessSessionId",
                 worktree_path AS "worktreePath",
                 provider_instance_id AS "providerInstanceId", provider_model_id AS "providerModelId",
                 message, state, created_at AS "createdAt", updated_at AS "updatedAt",
                 terminal_at AS "terminalAt", error_detail AS "errorDetail"
          FROM review_runs WHERE run_id = ${runId} AND step_id = ${stepId}`,
  });

  const listInFlightRuns = SqlSchema.findAll({
    Request: Schema.Void,
    Result: RunRow,
    execute: () =>
      sql`SELECT baseline_ref AS "baselineRef", baseline_clean AS "baselineClean", provider_version AS "providerVersion", reasoning_effort AS "reasoningEffort",
                 run_id AS "runId", plan_id AS "planId", step_id AS "stepId",
                 plan_fingerprint AS "planFingerprint", command_id AS "commandId",
                 project_id AS "projectId", harness_session_id AS "harnessSessionId",
                 worktree_path AS "worktreePath",
                 provider_instance_id AS "providerInstanceId", provider_model_id AS "providerModelId",
                 message, state, created_at AS "createdAt", updated_at AS "updatedAt",
                 terminal_at AS "terminalAt", error_detail AS "errorDetail"
          FROM review_runs
          WHERE state NOT IN ('completed', 'failed', 'cancelled')
          ORDER BY created_at ASC`,
  });

  const listRunsByPlan = SqlSchema.findAll({
    Request: Schema.Struct({ planId: Schema.String }),
    Result: RunRow,
    execute: ({ planId }) =>
      sql`SELECT baseline_ref AS "baselineRef", baseline_clean AS "baselineClean", provider_version AS "providerVersion", reasoning_effort AS "reasoningEffort",
                 run_id AS "runId", plan_id AS "planId", step_id AS "stepId",
                 plan_fingerprint AS "planFingerprint", command_id AS "commandId",
                 project_id AS "projectId", harness_session_id AS "harnessSessionId",
                 worktree_path AS "worktreePath",
                 provider_instance_id AS "providerInstanceId", provider_model_id AS "providerModelId",
                 message, state, created_at AS "createdAt", updated_at AS "updatedAt",
                 terminal_at AS "terminalAt", error_detail AS "errorDetail"
          FROM review_runs WHERE plan_id = ${planId} ORDER BY created_at ASC`,
  });

  const PipelineStateRow = Schema.Struct({
    pipelineState: Schema.NullOr(Schema.String),
    pipelineStartedAt: Schema.NullOr(Schema.String),
    pipelineTerminalAt: Schema.NullOr(Schema.String),
  });

  const loadPipelineState = SqlSchema.findOneOption({
    Request: Schema.Struct({ planId: Schema.String }),
    Result: PipelineStateRow,
    execute: ({ planId }) =>
      sql`SELECT pipeline_state AS "pipelineState",
                 pipeline_started_at AS "pipelineStartedAt",
                 pipeline_terminal_at AS "pipelineTerminalAt"
          FROM review_plans WHERE plan_id = ${planId}`,
  });

  const setPipelineState = SqlSchema.void({
    Request: Schema.Struct({
      planId: Schema.String,
      pipelineState: Schema.String,
      pipelineStartedAt: Schema.NullOr(Schema.String),
      pipelineTerminalAt: Schema.NullOr(Schema.String),
    }),
    execute: (row) =>
      sql`UPDATE review_plans SET
            pipeline_state = ${row.pipelineState},
            pipeline_started_at = COALESCE(pipeline_started_at, ${row.pipelineStartedAt}),
            pipeline_terminal_at = CASE
              WHEN ${row.pipelineTerminalAt} IS NOT NULL THEN ${row.pipelineTerminalAt}
              ELSE pipeline_terminal_at
            END
          WHERE plan_id = ${row.planId}
            AND (pipeline_state IS NULL OR pipeline_state <> 'cancelled' OR ${row.pipelineState} = 'cancelled')`,
  });

  const FrameworkRow = Schema.Struct({
    frameworkId: Schema.String,
    version: Schema.Number,
    name: Schema.String,
    definitionJson: Schema.fromJsonString(Schema.Unknown),
  });

  const insertFramework = SqlSchema.void({
    Request: Schema.Struct({
      frameworkId: Schema.String,
      version: Schema.Number,
      name: Schema.String,
      definitionJson: Schema.Unknown,
      fingerprint: Schema.String,
      createdAt: Schema.String,
    }),
    execute: (row) =>
      sql`INSERT INTO review_frameworks
            (framework_id, version, name, definition_json, fingerprint, created_at)
          VALUES (${row.frameworkId}, ${row.version}, ${row.name},
                  ${json(row.definitionJson)}, ${row.fingerprint}, ${row.createdAt})`,
  });

  const findFramework = SqlSchema.findOneOption({
    Request: Schema.Struct({ frameworkId: Schema.String, version: Schema.Number }),
    Result: FrameworkRow,
    execute: ({ frameworkId, version }) =>
      sql`SELECT framework_id AS "frameworkId", version, name,
                 definition_json AS "definitionJson"
          FROM review_frameworks WHERE framework_id = ${frameworkId} AND version = ${version}`,
  });

  const listFrameworkVersions = SqlSchema.findAll({
    Request: Schema.Struct({ frameworkId: Schema.String }),
    Result: FrameworkRow,
    execute: ({ frameworkId }) =>
      sql`SELECT framework_id AS "frameworkId", version, name,
                 definition_json AS "definitionJson"
          FROM review_frameworks WHERE framework_id = ${frameworkId} ORDER BY version DESC`,
  });

  const listLatestFrameworks = SqlSchema.findAll({
    Request: Schema.Void,
    Result: FrameworkRow,
    execute: () =>
      sql`SELECT framework_id AS "frameworkId", version, name,
                 definition_json AS "definitionJson"
          FROM review_frameworks f
          WHERE version = (SELECT MAX(version) FROM review_frameworks g
                           WHERE g.framework_id = f.framework_id)
          ORDER BY framework_id ASC`,
  });

  const insertRunEvent = SqlSchema.void({
    Request: Schema.Struct({
      eventId: Schema.String,
      runId: Schema.String,
      eventJson: Schema.Unknown,
      occurredAt: Schema.String,
    }),
    execute: (row) =>
      sql`INSERT INTO review_run_events (event_id, run_id, event_json, occurred_at)
          VALUES (${row.eventId}, ${row.runId}, ${json(row.eventJson)}, ${row.occurredAt})
          ON CONFLICT (event_id) DO UPDATE SET event_json = excluded.event_json
          WHERE review_run_events.run_id = excluded.run_id
            AND json_extract(excluded.event_json, '$.usage') IS NOT NULL
            AND (json_extract(review_run_events.event_json, '$.usage') IS NULL
              OR (json_extract(review_run_events.event_json, '$.usage.status') != 'complete'
                AND json_extract(excluded.event_json, '$.usage.status') = 'complete'))`,
  });

  const listRunEvents = SqlSchema.findAll({
    Request: RunIdRequest,
    Result: RunEventRow,
    execute: ({ runId }) =>
      sql`SELECT event_id AS "eventId", run_id AS "runId", event_json AS "eventJson",
                 occurred_at AS "occurredAt"
          FROM review_run_events WHERE run_id = ${runId} ORDER BY occurred_at ASC, event_id ASC`,
  });

  const insertConversation = SqlSchema.void({
    Request: Schema.Struct({
      conversationId: Schema.String,
      projectId: Schema.String,
      objective: Schema.String,
      coordinatorInstanceId: Schema.String,
      coordinatorModelId: Schema.String,
      state: Schema.String,
      activePlanId: Schema.NullOr(Schema.String),
      activeProposalJson: Schema.NullOr(Schema.Unknown),
      coordinatorSessionId: Schema.NullOr(Schema.String),
      pendingPermissionRequestId: Schema.NullOr(Schema.String),
      pendingQuestionRequestId: Schema.NullOr(Schema.String),
      createdAt: Schema.String,
      updatedAt: Schema.String,
    }),
    execute: (row) =>
      sql`INSERT INTO review_coordinator_conversations (conversation_id, project_id, objective, coordinator_instance_id, coordinator_model_id, state, active_plan_id, active_proposal_json, coordinator_session_id, pending_permission_request_id, pending_question_request_id, created_at, updated_at)
          VALUES (${row.conversationId}, ${row.projectId}, ${row.objective}, ${row.coordinatorInstanceId}, ${row.coordinatorModelId}, ${row.state}, ${row.activePlanId}, ${row.activeProposalJson}, ${row.coordinatorSessionId}, ${row.pendingPermissionRequestId}, ${row.pendingQuestionRequestId}, ${row.createdAt}, ${row.updatedAt})
          ON CONFLICT (conversation_id) DO UPDATE SET
            state = excluded.state,
            active_plan_id = excluded.active_plan_id,
            active_proposal_json = excluded.active_proposal_json,
            coordinator_session_id = excluded.coordinator_session_id,
            pending_permission_request_id = excluded.pending_permission_request_id,
            pending_question_request_id = excluded.pending_question_request_id,
            updated_at = excluded.updated_at`,
  });

  const findConversation = SqlSchema.findOneOption({
    Request: Schema.Struct({ conversationId: Schema.String }),
    Result: ConversationRow,
    execute: ({ conversationId }) =>
      sql`SELECT conversation_id AS "conversationId", project_id AS "projectId", objective,
                 coordinator_instance_id AS "coordinatorInstanceId",
                 coordinator_model_id AS "coordinatorModelId", state,
                 active_plan_id AS "activePlanId", active_proposal_json AS "activeProposalJson",
                 coordinator_session_id AS "coordinatorSessionId",
                 pending_permission_request_id AS "pendingPermissionRequestId",
                 pending_question_request_id AS "pendingQuestionRequestId",
                 created_at AS "createdAt", updated_at AS "updatedAt"
          FROM review_coordinator_conversations WHERE conversation_id = ${conversationId}`,
  });

  const listConversationsByPlan = SqlSchema.findAll({
    Request: PlanIdRequest,
    Result: ConversationRow,
    execute: ({ planId }) =>
      sql`SELECT conversation_id AS "conversationId", project_id AS "projectId", objective,
                 coordinator_instance_id AS "coordinatorInstanceId",
                 coordinator_model_id AS "coordinatorModelId", state,
                 active_plan_id AS "activePlanId", active_proposal_json AS "activeProposalJson",
                 coordinator_session_id AS "coordinatorSessionId",
                 pending_permission_request_id AS "pendingPermissionRequestId",
                 pending_question_request_id AS "pendingQuestionRequestId",
                 created_at AS "createdAt", updated_at AS "updatedAt"
          FROM review_coordinator_conversations WHERE active_plan_id = ${planId}
            OR (substr(${planId}, 1, length(conversation_id) + 6) = 'plan-' || conversation_id || '-'
              AND length(substr(${planId}, length(conversation_id) + 7)) > 0
              AND substr(${planId}, length(conversation_id) + 7) NOT GLOB '*[^0-9]*')
          ORDER BY created_at, conversation_id`,
  });

  const insertCoordinatorMessage = SqlSchema.void({
    Request: Schema.Struct({
      messageId: Schema.String,
      conversationId: Schema.String,
      role: Schema.String,
      content: Schema.String,
      createdAt: Schema.String,
    }),
    execute: (row) =>
      sql`INSERT INTO review_coordinator_messages (message_id, conversation_id, role, content, created_at)
          VALUES (${row.messageId}, ${row.conversationId}, ${row.role}, ${row.content}, ${row.createdAt})
          ON CONFLICT (message_id) DO NOTHING`,
  });

  const listCoordinatorMessages = SqlSchema.findAll({
    Request: Schema.Struct({ conversationId: Schema.String }),
    Result: CoordinatorMessageRow,
    execute: ({ conversationId }) =>
      sql`SELECT message_id AS "messageId", conversation_id AS "conversationId", role, content, created_at AS "createdAt"
          FROM review_coordinator_messages WHERE conversation_id = ${conversationId} ORDER BY created_at ASC, message_id ASC`,
  });

  const PlanSummaryRow = Schema.Struct({
    planId: Schema.String,
    objective: Schema.String,
    approvalState: Schema.String,
  });

  const RunSummaryRow = Schema.Struct({
    runId: Schema.String,
    stepId: Schema.String,
    state: Schema.String,
    providerModelId: Schema.String,
  });

  const listPlanSummaries = SqlSchema.findAll({
    Request: Schema.Void,
    Result: PlanSummaryRow,
    execute: () =>
      sql`SELECT plan_id AS "planId", objective, approval_state AS "approvalState"
          FROM review_plans ORDER BY created_at DESC LIMIT 20`,
  });

  const listPlanSummariesByProject = SqlSchema.findAll({
    Request: Schema.Struct({ projectId: Schema.String }),
    Result: PlanSummaryRow,
    execute: ({ projectId }) =>
      sql`SELECT plan_id AS "planId", objective, approval_state AS "approvalState"
          FROM review_plans
          WHERE EXISTS (
            SELECT 1 FROM json_each(plan_json, '$.steps')
            WHERE json_extract(value, '$.target.projectId') = ${projectId}
          )
          ORDER BY created_at DESC LIMIT 20`,
  });

  const listPlanIds = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ planId: Schema.String }),
    execute: () => sql`SELECT plan_id AS "planId" FROM review_plans`,
  });

  const listRunSummaries = SqlSchema.findAll({
    Request: Schema.Void,
    Result: RunSummaryRow,
    execute: () =>
      sql`SELECT run_id AS "runId", step_id AS "stepId", state, provider_model_id AS "providerModelId"
          FROM review_runs ORDER BY created_at DESC LIMIT 20`,
  });

  const listRunSummariesByProject = SqlSchema.findAll({
    Request: Schema.Struct({ projectId: Schema.String }),
    Result: RunSummaryRow,
    execute: ({ projectId }) =>
      sql`SELECT run_id AS "runId", step_id AS "stepId", state, provider_model_id AS "providerModelId"
          FROM review_runs
          WHERE project_id = ${projectId}
          ORDER BY created_at DESC LIMIT 20`,
  });

  const listRejectedAcceptancesByProject = SqlSchema.findAll({
    Request: Schema.Struct({ projectId: Schema.String }),
    Result: Schema.Struct({
      runId: Schema.String,
      stepId: Schema.String,
      acceptanceJson: Schema.fromJsonString(Schema.Unknown),
    }),
    execute: ({ projectId }) =>
      sql`SELECT a.run_id AS "runId", a.step_id AS "stepId", a.acceptance_json AS "acceptanceJson"
          FROM review_acceptances a
          INNER JOIN review_runs r
            ON r.run_id = a.run_id AND (a.step_id = '' OR r.step_id = a.step_id)
          WHERE r.project_id = ${projectId}
            AND json_extract(a.acceptance_json, '$.accepted') = 0
          ORDER BY a.decided_at DESC LIMIT 5`,
  });

  const listRecentEvidenceByProject = SqlSchema.findAll({
    Request: Schema.Struct({ projectId: Schema.String }),
    Result: Schema.Struct({
      runId: Schema.String,
      evidenceJson: Schema.fromJsonString(Schema.Unknown),
    }),
    execute: ({ projectId }) =>
      sql`SELECT e.run_id AS "runId", e.evidence_json AS "evidenceJson"
          FROM review_evidence e
          WHERE json_extract(e.evidence_json, '$.projectId') = ${projectId}
          ORDER BY e.captured_at DESC, e.rowid DESC LIMIT 25`,
  });

  const findProjectBrief = SqlSchema.findOneOption({
    Request: Schema.Struct({ projectId: Schema.String }),
    Result: Schema.Struct({
      projectId: Schema.String,
      content: Schema.String,
      updatedAt: Schema.String,
    }),
    execute: ({ projectId }) =>
      sql`SELECT project_id AS "projectId", content, updated_at AS "updatedAt"
          FROM review_project_briefs WHERE project_id = ${projectId}`,
  });

  const saveApprovalAtomic: ProductStoreShape["saveApprovalAtomic"] = (planId, approval, now) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const stored = yield* loadPlan({ planId });
          if (Option.isNone(stored)) {
            return yield* Effect.fail({
              kind: "unknown-plan",
              planId,
            } satisfies ApprovalError);
          }
          const plan = stored.value.planJson as StructuredPlan;
          if (plan.approval.state === approval.state) {
            yield* saveApproval({ planId, approvalJson: approval, decidedAt: now });
            return plan;
          }
          const transition = applyApproval(plan, approval, now);
          if (!transition.ok) {
            return yield* Effect.fail({
              kind: "invalid-transition",
              planId,
              reason: transition.error.kind,
            } satisfies ApprovalError);
          }
          yield* savePlan({
            planId: transition.plan.planId,
            planJson: transition.plan,
            approvalState: transition.plan.approval.state,
            objective: transition.plan.objective,
            createdAt: transition.plan.createdAt,
            updatedAt: now,
          });
          yield* saveApproval({ planId, approvalJson: approval, decidedAt: now });
          return transition.plan;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          typeof cause === "object" &&
          cause !== null &&
          "kind" in cause &&
          (cause.kind === "unknown-plan" || cause.kind === "invalid-transition")
            ? (cause as ApprovalError)
            : toStoreError("ProductStore.saveApprovalAtomic")(cause),
        ),
      );

  const acquireWriter: ProductStoreShape["acquireWriter"] = (worktreePath, holderId, now) => {
    const attempt = Effect.gen(function* () {
      const key = canonicalPath(worktreePath);
      const held = yield* findActiveWriter({ worktreePath: key });
      if (Option.isSome(held)) {
        return {
          ok: false,
          error: { kind: "writer-held", worktreePath: key, holderId: held.value.holderId },
        } as const;
      }
      const lease: WorktreeLease = {
        leaseId: nextLeaseId(),
        worktreePath: key,
        kind: "writer",
        holderId,
        acquiredAt: now,
        heartbeatAt: now,
        heartbeatToken: nextLeaseId(),
      };
      yield* insertLease({ ...lease, releasedAt: null });
      return { ok: true, lease } as const;
    });
    return attempt.pipe(
      Effect.catchIf(isUniqueViolation, () => attempt),
      Effect.mapError(toSqlError("ProductStore.acquireWriter")),
    );
  };

  const acquireReader: ProductStoreShape["acquireReader"] = (worktreePath, holderId, now) => {
    const attempt = Effect.gen(function* () {
      const key = canonicalPath(worktreePath);
      const held = yield* findActiveWriter({ worktreePath: key });
      if (Option.isSome(held)) {
        return {
          ok: false,
          error: { kind: "writer-held", worktreePath: key, holderId: held.value.holderId },
        } as const;
      }
      const lease: WorktreeLease = {
        leaseId: nextLeaseId(),
        worktreePath: key,
        kind: "reader",
        holderId,
        acquiredAt: now,
        heartbeatAt: now,
        heartbeatToken: nextLeaseId(),
      };
      yield* insertLease({ ...lease, releasedAt: null });
      return { ok: true, lease } as const;
    });
    return attempt.pipe(
      Effect.catchIf(isUniqueViolation, () => attempt),
      Effect.mapError(toSqlError("ProductStore.acquireReader")),
    );
  };

  const heartbeat: ProductStoreShape["heartbeat"] = Effect.fn("ProductStore.heartbeat")(
    function* (leaseId, heartbeatToken, now) {
      const lease = yield* findLeaseById({ leaseId });
      if (Option.isNone(lease) || lease.value.releasedAt !== null) {
        return { ok: false, error: { kind: "unknown-lease", leaseId } } as const;
      }
      if (lease.value.heartbeatToken !== heartbeatToken) {
        return { ok: false, error: { kind: "bad-heartbeat-token", leaseId } } as const;
      }
      yield* updateLeaseHeartbeat({ ...lease.value, heartbeatAt: now });
      return { ok: true, lease: { ...toWorktreeLease(lease.value), heartbeatAt: now } } as const;
    },
    Effect.mapError(toSqlError("ProductStore.heartbeat")),
  );

  const release: ProductStoreShape["release"] = Effect.fn("ProductStore.release")(
    function* (leaseId, heartbeatToken, now) {
      const lease = yield* findLeaseById({ leaseId });
      if (Option.isNone(lease) || lease.value.releasedAt !== null) {
        return { ok: false, error: { kind: "unknown-lease", leaseId } } as const;
      }
      if (lease.value.heartbeatToken !== heartbeatToken) {
        return { ok: false, error: { kind: "bad-heartbeat-token", leaseId } } as const;
      }
      yield* updateLeaseReleased({ ...lease.value, releasedAt: now });
      return { ok: true, lease: toWorktreeLease({ ...lease.value, releasedAt: now }) } as const;
    },
    Effect.mapError(toSqlError("ProductStore.release")),
  );

  const recordDispatch: ProductStoreShape["recordDispatch"] = (record) =>
    insertDispatch({
      runId: record.runId,
      stepId: record.stepId,
      planId: record.planId,
      commandId: record.commandId,
      threadId: record.threadId,
      worktreePath: record.worktreePath,
      providerInstanceId: record.providerInstanceId,
      providerModelId: record.providerModelId,
      dispatchedAt: record.dispatchedAt,
      leaseId: record.leaseId,
      leaseHeartbeatToken: record.leaseHeartbeatToken,
      outcomeStatus: record.outcomeStatus,
      outcomeDetail: record.outcomeDetail ?? null,
      finishedAt: record.finishedAt ?? null,
    }).pipe(Effect.mapError(toStoreError("ProductStore.recordDispatch")));

  const stepEvidence = Effect.fn("productStore.stepEvidence")(function* (
    runId: string,
    stepId?: string,
  ) {
    const rows = yield* loadEvidenceByRun({ runId }).pipe(
      Effect.mapError(toStoreError("ProductStore.loadEvidenceByRun")),
    );
    const evidence = rows.map((row) => row.evidenceJson as VerificationEvidence);
    if (stepId === undefined) return evidence;
    const runs = yield* listRunsByPlan({ planId: runId }).pipe(
      Effect.mapError(toStoreError("ProductStore.loadEvidenceByRun")),
    );
    return evidence.filter((entry) => {
      if (entry.stepId !== undefined) return entry.stepId === stepId;
      const owners = runs.filter((run) => {
        const value = toRunRecord(run);
        return entry.sessionId !== undefined && value.harnessSessionId !== undefined
          ? entry.sessionId === value.harnessSessionId
          : canonicalPath(entry.worktreePath) === canonicalPath(value.worktreePath);
      });
      return owners.length === 1 && owners[0]!.stepId === stepId;
    });
  });

  const store: ProductStoreShape = {
    recordRunIntent: (dispatch, run) =>
      sql
        .withTransaction(
          store.recordDispatch(dispatch).pipe(Effect.andThen(store.saveRunState(run))),
        )
        .pipe(Effect.mapError(toStoreError("ProductStore.recordRunIntent"))),
    withDispatchLock: dispatchLock.withPermit,
    savePlan: Effect.fn("ProductStore.savePlan")(
      function* (plan) {
        // An approved plan is immutable at rest: refusing the overwrite here
        // keeps the stored plan identical to what the operator reviewed. The
        // execution gate additionally refuses a stale approval via the
        // fingerprint, but no path may silently replace an approved plan.
        const existing = yield* loadPlan({ planId: plan.planId });
        if (Option.isSome(existing)) {
          const stored = existing.value.planJson as StructuredPlan;
          if (
            stored.approval.state === "approved" &&
            computePlanFingerprint(stored) !== computePlanFingerprint(plan)
          ) {
            return yield* Effect.fail(
              new ProductStoreError({
                operation: "ProductStore.savePlan",
                detail: `plan ${plan.planId} is approved and immutable`,
              }),
            );
          }
        }
        yield* savePlan({
          planId: plan.planId,
          planJson: plan,
          approvalState: plan.approval.state,
          objective: plan.objective,
          createdAt: plan.createdAt,
          updatedAt: plan.createdAt,
        });
      },
      Effect.mapError(toStoreError("ProductStore.savePlan")),
    ),
    loadPlan: (planId) =>
      loadPlan({ planId }).pipe(
        Effect.map((row) => Option.map(row, (value) => value.planJson as StructuredPlan)),
        Effect.mapError(toStoreError("ProductStore.loadPlan")),
      ),
    saveApproval: (planId, approval, now) =>
      saveApproval({ planId, approvalJson: approval, decidedAt: now }).pipe(
        Effect.mapError(toStoreError("ProductStore.saveApproval")),
      ),
    loadApproval: (planId) =>
      loadApproval({ planId }).pipe(
        Effect.map((row) => Option.map(row, (value) => value.approvalJson as PlanApproval)),
        Effect.mapError(toStoreError("ProductStore.loadApproval")),
      ),
    saveCheckDefinition: (config, now) =>
      saveCheckDefinition({
        checkId: config.checkId,
        definitionJson: config,
        definitionHash: config.definitionHash,
        createdAt: now,
      }).pipe(Effect.mapError(toStoreError("ProductStore.saveCheckDefinition"))),
    loadCheckDefinition: (checkId) =>
      loadCheckDefinition({ checkId }).pipe(
        Effect.map((row) => Option.map(row, (value) => value.definitionJson as TrustedCheckConfig)),
        Effect.mapError(toStoreError("ProductStore.loadCheckDefinition")),
      ),
    listCheckDefinitions: () =>
      listCheckDefinitions(undefined).pipe(
        Effect.map((rows) => rows.map((row) => row.definitionJson as TrustedCheckConfig)),
        Effect.mapError(toStoreError("ProductStore.listCheckDefinitions")),
      ),
    saveEvidence: (evidence) =>
      saveEvidence({
        evidenceId: evidence.evidenceId,
        runId: evidence.runId,
        evidenceJson: evidence,
        capturedAt: evidence.capturedAt,
      }).pipe(Effect.mapError(toStoreError("ProductStore.saveEvidence"))),
    loadEvidenceByRun: stepEvidence,
    appendReviewFinding: Effect.fn("ProductStore.appendReviewFinding")(
      function* (runId, finding, stepId) {
        const rows = yield* stepEvidence(runId, stepId);
        const latest = rows.at(-1);
        if (!latest) {
          return yield* Effect.fail(
            new ProductStoreError({
              operation: "ProductStore.appendReviewFinding",
              detail: `no evidence for run ${runId}`,
            }),
          );
        }
        const evidence = latest;
        const updated: VerificationEvidence = {
          ...evidence,
          reviewFindings: [...evidence.reviewFindings, finding],
        };
        yield* saveEvidence({
          evidenceId: evidence.evidenceId,
          runId,
          evidenceJson: updated,
          capturedAt: evidence.capturedAt,
        }).pipe(Effect.mapError(toStoreError("ProductStore.appendReviewFinding")));
      },
    ),
    markFindingsCorrected: Effect.fn("ProductStore.markFindingsCorrected")(
      function* (runId, findingIds, correctionRunId, stepId) {
        const rows = yield* stepEvidence(runId, stepId);
        const latest = rows.at(-1);
        if (!latest) {
          return yield* Effect.fail(
            new ProductStoreError({
              operation: "ProductStore.markFindingsCorrected",
              detail: `no evidence for run ${runId}`,
            }),
          );
        }
        const evidence = latest;
        const wanted = new Set(findingIds);
        const updated: VerificationEvidence = {
          ...evidence,
          reviewFindings: evidence.reviewFindings.map((finding) =>
            wanted.has(finding.id) ? { ...finding, correctionRunId } : finding,
          ),
        };
        yield* saveEvidence({
          evidenceId: evidence.evidenceId,
          runId,
          evidenceJson: updated,
          capturedAt: evidence.capturedAt,
        }).pipe(Effect.mapError(toStoreError("ProductStore.markFindingsCorrected")));
      },
    ),
    saveAcceptance: (acceptance) =>
      saveAcceptance({
        runId: acceptance.runId,
        stepId: acceptance.stepId ?? "",
        acceptanceJson: acceptance,
        decidedAt: acceptance.decidedAt,
      }).pipe(Effect.mapError(toStoreError("ProductStore.saveAcceptance"))),
    loadAcceptance: (runId, stepId) =>
      loadAcceptance({ runId, stepId: stepId ?? null }).pipe(
        Effect.map((row) => Option.map(row, (value) => value.acceptanceJson as HumanAcceptance)),
        Effect.mapError(toStoreError("ProductStore.loadAcceptance")),
      ),
    acquireWriter,
    acquireReader,
    heartbeat,
    release,
    isWriterHeld: (worktreePath) =>
      findActiveWriter({ worktreePath: canonicalPath(worktreePath) }).pipe(
        Effect.map(Option.isSome),
        Effect.mapError(toSqlError("ProductStore.isWriterHeld")),
      ),
    loadActiveLeases: () =>
      listActiveLeases(undefined).pipe(
        Effect.map((rows) => rows.map(toWorktreeLease)),
        Effect.mapError(toSqlError("ProductStore.loadActiveLeases")),
      ),
    recordDispatch,
    getDispatch: (runId, stepId) =>
      findDispatch({ runId, stepId }).pipe(
        Effect.map(Option.map(toDispatchRecord)),
        Effect.mapError(toSqlError("ProductStore.getDispatch")),
      ),
    listDispatches: (runId) =>
      listDispatches({ runId }).pipe(
        Effect.map((rows) => rows.map(toDispatchRecord)),
        Effect.mapError(toSqlError("ProductStore.listDispatches")),
      ),
    markDispatchOutcome: (runId, stepId, status, finishedAt, detail) =>
      markDispatchOutcome({
        runId,
        stepId,
        planId: "",
        commandId: "",
        threadId: "",
        worktreePath: "",
        providerInstanceId: "",
        providerModelId: "",
        dispatchedAt: "",
        leaseId: "",
        leaseHeartbeatToken: "",
        outcomeStatus: status,
        outcomeDetail: detail ?? null,
        finishedAt,
      }).pipe(Effect.mapError(toStoreError("ProductStore.markDispatchOutcome"))),
    listInFlightDispatches: () =>
      listInFlightDispatches(undefined).pipe(
        Effect.map((rows) => rows.map(toDispatchRecord)),
        Effect.mapError(toSqlError("ProductStore.listInFlightDispatches")),
      ),
    saveApprovalAtomic,
    saveRunState: (run) =>
      insertRun({
        baselineRef: run.baselineRef ?? null,
        baselineClean: run.baselineClean === undefined ? null : run.baselineClean ? 1 : 0,
        providerVersion: run.providerVersion ?? null,
        reasoningEffort: run.reasoningEffort ?? null,
        runId: run.runId,
        planId: run.planId,
        stepId: run.stepId,
        planFingerprint: run.planFingerprint,
        commandId: run.commandId,
        projectId: run.projectId ?? null,
        harnessSessionId: run.harnessSessionId ?? null,
        worktreePath: run.worktreePath,
        providerInstanceId: run.providerInstanceId,
        providerModelId: run.providerModelId,
        message: run.message,
        state: run.state,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
        terminalAt: run.terminalAt ?? null,
        errorDetail: run.errorDetail ?? null,
      }).pipe(Effect.mapError(toStoreError("ProductStore.saveRunState"))),
    loadRunState: (runId, stepId) =>
      findRun({ runId, stepId }).pipe(
        Effect.map(Option.map(toRunRecord)),
        Effect.mapError(toStoreError("ProductStore.loadRunState")),
      ),
    listInFlightRuns: () =>
      listInFlightRuns(undefined).pipe(
        Effect.map((rows) => rows.map(toRunRecord)),
        Effect.mapError(toStoreError("ProductStore.listInFlightRuns")),
      ),
    listRunsByPlan: (planId) =>
      listRunsByPlan({ planId }).pipe(
        Effect.map((rows) => rows.map(toRunRecord)),
        Effect.mapError(toStoreError("ProductStore.listRunsByPlan")),
      ),
    setPipelineState: (planId, state, now) =>
      setPipelineState({
        planId,
        pipelineState: state,
        pipelineStartedAt: state === "planned" || state === "running" ? now : null,
        pipelineTerminalAt:
          state === "complete" || state === "failed" || state === "cancelled" ? now : null,
      }).pipe(Effect.mapError(toStoreError("ProductStore.setPipelineState"))),
    loadPipelineState: (planId) =>
      loadPipelineState({ planId }).pipe(
        Effect.map((row) =>
          Option.map(row, (value) => ({
            state: value.pipelineState as
              | "planned"
              | "running"
              | "complete"
              | "failed"
              | "cancelled",
            ...(value.pipelineStartedAt !== null ? { startedAt: value.pipelineStartedAt } : {}),
            ...(value.pipelineTerminalAt !== null ? { terminalAt: value.pipelineTerminalAt } : {}),
          })),
        ),
        Effect.mapError(toStoreError("ProductStore.loadPipelineState")),
      ),
    saveRunEvent: (runId, event) =>
      insertRunEvent({
        eventId: event.id,
        runId,
        eventJson: event,
        occurredAt: event.at,
      }).pipe(Effect.mapError(toStoreError("ProductStore.saveRunEvent"))),
    listRunEvents: (runId) =>
      listRunEvents({ runId }).pipe(
        Effect.map((rows) => rows.map((row) => row.eventJson as NormalizedEvent)),
        Effect.mapError(toStoreError("ProductStore.listRunEvents")),
      ),
    saveConversation: (conversation) =>
      insertConversation({
        conversationId: conversation.conversationId,
        projectId: conversation.projectId,
        objective: conversation.objective,
        coordinatorInstanceId: conversation.coordinatorModel.providerInstanceId,
        coordinatorModelId: conversation.coordinatorModel.providerModelId,
        state: conversation.state,
        activePlanId: conversation.activePlanId ?? null,
        activeProposalJson:
          conversation.activeProposal !== undefined ? json(conversation.activeProposal) : null,
        coordinatorSessionId: conversation.coordinatorSessionId ?? null,
        pendingPermissionRequestId: conversation.pendingPermissionRequestId ?? null,
        pendingQuestionRequestId: conversation.pendingQuestionRequestId ?? null,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
      }).pipe(Effect.mapError(toStoreError("ProductStore.saveConversation"))),
    loadConversation: (conversationId) =>
      findConversation({ conversationId }).pipe(
        Effect.map(Option.map(toConversation)),
        Effect.mapError(toStoreError("ProductStore.loadConversation")),
      ),
    listConversationsByPlan: (planId) =>
      listConversationsByPlan({ planId }).pipe(
        Effect.map((rows) => rows.map(toConversation)),
        Effect.mapError(toStoreError("ProductStore.listConversationsByPlan")),
      ),
    appendCoordinatorMessage: (message) =>
      insertCoordinatorMessage({
        messageId: message.messageId,
        conversationId: message.conversationId,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
      }).pipe(Effect.mapError(toStoreError("ProductStore.appendCoordinatorMessage"))),
    listCoordinatorMessages: (conversationId) =>
      listCoordinatorMessages({ conversationId }).pipe(
        Effect.map((rows) =>
          rows.map((row): CoordinatorMessage => ({
            messageId: row.messageId,
            conversationId: row.conversationId,
            role: row.role as CoordinatorMessage["role"],
            content: row.content,
            createdAt: row.createdAt,
          })),
        ),
        Effect.mapError(toStoreError("ProductStore.listCoordinatorMessages")),
      ),
    listPlanSummaries: (projectId) =>
      (projectId !== undefined
        ? listPlanSummariesByProject({ projectId })
        : listPlanSummaries(undefined)
      ).pipe(
        Effect.map((rows) =>
          rows.map((row) => `${row.planId} (${row.approvalState}): ${row.objective}`),
        ),
        Effect.mapError(toStoreError("ProductStore.listPlanSummaries")),
      ),
    listPlanIds: () =>
      listPlanIds(undefined).pipe(
        Effect.map((rows) => rows.map((row) => row.planId)),
        Effect.mapError(toStoreError("ProductStore.listPlanIds")),
      ),
    putFramework: (framework) =>
      insertFramework({
        frameworkId: framework.frameworkId,
        version: framework.version,
        name: framework.name,
        definitionJson: framework,
        fingerprint: frameworkFingerprint(framework),
        createdAt: framework.createdAt,
      }).pipe(Effect.mapError(toStoreError("ProductStore.putFramework"))),
    getFramework: (frameworkId, version) =>
      findFramework({ frameworkId, version }).pipe(
        Effect.map((row) =>
          Option.map(row, (value) => value.definitionJson as FrameworkDefinition),
        ),
        Effect.mapError(toStoreError("ProductStore.getFramework")),
      ),
    listFrameworks: () =>
      listLatestFrameworks(undefined).pipe(
        Effect.map((rows) => rows.map((row) => row.definitionJson as FrameworkDefinition)),
        Effect.mapError(toStoreError("ProductStore.listFrameworks")),
      ),
    listFrameworkVersions: (frameworkId) =>
      listFrameworkVersions({ frameworkId }).pipe(
        Effect.map((rows) => rows.map((row) => row.definitionJson as FrameworkDefinition)),
        Effect.mapError(toStoreError("ProductStore.listFrameworkVersions")),
      ),
    listRunSummaries: (projectId) =>
      (projectId !== undefined
        ? listRunSummariesByProject({ projectId })
        : listRunSummaries(undefined)
      ).pipe(
        Effect.map((rows) =>
          rows.map(
            (row) => `${row.runId}/${row.stepId} [${row.state}] model ${row.providerModelId}`,
          ),
        ),
        Effect.mapError(toStoreError("ProductStore.listRunSummaries")),
      ),
    listProjectFeedbackSummaries: Effect.fn("ProductStore.listProjectFeedbackSummaries")(
      function* (projectId) {
        const rejections = yield* listRejectedAcceptancesByProject({ projectId });
        const evidenceRows = yield* listRecentEvidenceByProject({ projectId });
        const lines: string[] = [];
        for (const row of rejections) {
          const acceptance = row.acceptanceJson as HumanAcceptance;
          const note = acceptance.note?.trim();
          const target = row.stepId ? `${row.runId}/${row.stepId}` : row.runId;
          const clipped = note && note.length > 240 ? `${note.slice(0, 240)}...` : note;
          lines.push(`Rejected ${target}: ${clipped ?? "no note recorded"}`);
        }
        const seenSteps = new Set<string>();
        let findingCount = 0;
        for (const row of evidenceRows) {
          if (findingCount >= 5) break;
          const evidence = row.evidenceJson as VerificationEvidence;
          const stepKey = `${row.runId}::${evidence.stepId ?? ""}`;
          if (seenSteps.has(stepKey)) continue;
          seenSteps.add(stepKey);
          for (const finding of evidence.reviewFindings ?? []) {
            if (findingCount >= 5) break;
            if (finding.severity !== "blocking") continue;
            const target = evidence.stepId ? `${row.runId}/${evidence.stepId}` : row.runId;
            const location = finding.path ? ` (${finding.path})` : "";
            const summary =
              finding.summary.length > 240
                ? `${finding.summary.slice(0, 240)}...`
                : finding.summary;
            lines.push(`Blocking finding on ${target}${location}: ${summary}`);
            findingCount += 1;
          }
        }
        return lines;
      },
      Effect.mapError(toStoreError("ProductStore.listProjectFeedbackSummaries")),
    ),
    loadProjectBrief: (projectId) =>
      findProjectBrief({ projectId }).pipe(
        Effect.map((row) => Option.map(row, (value): ProjectBriefRecord => value)),
        Effect.mapError(toStoreError("ProductStore.loadProjectBrief")),
      ),
    saveProjectBrief: Effect.fn("ProductStore.saveProjectBrief")(
      function* (record) {
        const trimmed = record.content.trim();
        if (trimmed.length > PROJECT_BRIEF_MAX_CHARS) {
          return yield* new ProductStoreError({
            operation: "ProductStore.saveProjectBrief",
            cause: `project brief exceeds ${PROJECT_BRIEF_MAX_CHARS} characters`,
          });
        }
        if (trimmed.length === 0) {
          yield* sql`DELETE FROM review_project_briefs WHERE project_id = ${record.projectId}`;
          return;
        }
        yield* sql`
          INSERT INTO review_project_briefs (project_id, content, updated_at)
          VALUES (${record.projectId}, ${trimmed}, ${record.updatedAt})
          ON CONFLICT (project_id) DO UPDATE SET
            content = excluded.content,
            updated_at = excluded.updated_at
        `;
      },
      Effect.mapError(toStoreError("ProductStore.saveProjectBrief")),
    ),
    saveArchivedWorktree: (worktreePath, projectId, archivedAt, archivedBy) =>
      sql`
        INSERT INTO review_archived_worktrees (worktree_path, project_id, archived_at, archived_by)
        VALUES (${worktreePath}, ${projectId}, ${archivedAt}, ${archivedBy ?? null})
        ON CONFLICT (worktree_path) DO UPDATE SET
          project_id = excluded.project_id,
          archived_at = excluded.archived_at,
          archived_by = excluded.archived_by
      `.pipe(Effect.mapError(toStoreError("ProductStore.saveArchivedWorktree"))),
    listArchivedWorktrees: () => {
      const rows = SqlSchema.findAll({
        Request: Schema.Void,
        Result: Schema.Struct({
          worktreePath: Schema.String,
          projectId: Schema.String,
          archivedAt: Schema.String,
          archivedBy: Schema.NullOr(Schema.String),
        }),
        execute: () =>
          sql`
            SELECT worktree_path AS "worktreePath", project_id AS "projectId", archived_at AS "archivedAt", archived_by AS "archivedBy"
            FROM review_archived_worktrees
            ORDER BY archived_at ASC
          `,
      });
      return rows(undefined).pipe(
        Effect.map((all) =>
          all.map((row) => ({
            worktreePath: row.worktreePath,
            projectId: row.projectId,
            archivedAt: row.archivedAt,
            ...(row.archivedBy !== null && row.archivedBy !== undefined
              ? { archivedBy: row.archivedBy }
              : {}),
          })),
        ),
        Effect.mapError(toStoreError("ProductStore.listArchivedWorktrees")),
      );
    },
    removeArchivedWorktree: (worktreePath) =>
      sql`
        DELETE FROM review_archived_worktrees WHERE worktree_path = ${worktreePath}
      `.pipe(Effect.mapError(toStoreError("ProductStore.removeArchivedWorktree"))),
    appendRouteRecord: (record) =>
      sql`
        INSERT INTO review_route_records
          (record_id, task_type, decision_kind, framework_id, preset_id, reason, created_at,
           outcome, agent_calls, tokens, latency_ms)
        VALUES (
          ${record.recordId}, ${record.taskType}, ${record.decisionKind},
          ${record.frameworkId ?? null}, ${record.presetId ?? null}, ${record.reason},
          ${record.createdAt}, ${record.outcome ?? null}, ${record.agentCalls ?? null},
          ${record.tokens ?? null}, ${record.latencyMs ?? null}
        )
      `.pipe(Effect.mapError(toStoreError("ProductStore.appendRouteRecord"))),
    appendAffordabilityRecord: Effect.fn("ProductStore.appendAffordabilityRecord")(
      function* (record) {
        const validated = yield* decodeAffordabilityMeasurement(record);
        yield* sql`INSERT INTO review_affordability_records
          (record_id, comparison_id, measurement_json, recorded_at)
          VALUES (${validated.recordId}, ${validated.comparisonId}, ${json(validated)}, ${validated.recordedAt})`;
      },
      Effect.mapError(toStoreError("ProductStore.appendAffordabilityRecord")),
    ),
    listAffordabilityRecords: (limit = 500) =>
      SqlSchema.findAll({
        Request: Schema.Struct({ limit: Schema.Number }),
        Result: Schema.Struct({
          measurement: Schema.fromJsonString(AffordabilityMeasurementSchema),
        }),
        execute: ({ limit: rowLimit }) => sql`
          SELECT measurement_json AS measurement FROM review_affordability_records
          ORDER BY recorded_at DESC, rowid DESC LIMIT ${rowLimit}`,
      })({
        limit: Math.max(1, Math.min(500, Number.isFinite(limit) ? Math.floor(limit) : 500)),
      }).pipe(
        Effect.map((rows) => rows.map((row) => row.measurement)),
        Effect.mapError(toStoreError("ProductStore.listAffordabilityRecords")),
      ),
    listRouteRecords: (limit) =>
      SqlSchema.findAll({
        Request: Schema.Struct({ limit: Schema.Number }),
        Result: Schema.Struct({
          recordId: Schema.String,
          taskType: Schema.String,
          decisionKind: Schema.String,
          frameworkId: Schema.NullOr(Schema.String),
          presetId: Schema.NullOr(Schema.String),
          reason: Schema.String,
          createdAt: Schema.String,
          outcome: Schema.NullOr(Schema.String),
          agentCalls: Schema.NullOr(Schema.Number),
          tokens: Schema.NullOr(Schema.Number),
          latencyMs: Schema.NullOr(Schema.Number),
        }),
        execute: ({ limit: rowLimit }) =>
          sql`
            SELECT record_id AS "recordId", task_type AS "taskType",
                   decision_kind AS "decisionKind", framework_id AS "frameworkId",
                   preset_id AS "presetId", reason, created_at AS "createdAt",
                   outcome, agent_calls AS "agentCalls", tokens, latency_ms AS "latencyMs"
            FROM review_route_records
            ORDER BY created_at DESC, rowid DESC
            LIMIT ${rowLimit}
          `,
      })({ limit }).pipe(
        Effect.map((rows) =>
          rows.map((row): RouteRecordRow => ({
            recordId: row.recordId,
            taskType: row.taskType,
            decisionKind: row.decisionKind as RouteRecordRow["decisionKind"],
            ...(row.frameworkId !== null ? { frameworkId: row.frameworkId } : {}),
            ...(row.presetId !== null ? { presetId: row.presetId } : {}),
            reason: row.reason,
            createdAt: row.createdAt,
            ...(row.outcome !== null
              ? { outcome: row.outcome as NonNullable<RouteRecordRow["outcome"]> }
              : {}),
            ...(row.agentCalls !== null ? { agentCalls: row.agentCalls } : {}),
            ...(row.tokens !== null ? { tokens: row.tokens } : {}),
            ...(row.latencyMs !== null ? { latencyMs: row.latencyMs } : {}),
          })),
        ),
        Effect.mapError(toStoreError("ProductStore.listRouteRecords")),
      ),
    recordRouteOutcome: (recordId, outcome, cost) =>
      sql`
        UPDATE review_route_records SET
          outcome = ${outcome},
          agent_calls = COALESCE(${cost?.agentCalls ?? null}, agent_calls),
          tokens = COALESCE(${cost?.tokens ?? null}, tokens),
          latency_ms = COALESCE(${cost?.latencyMs ?? null}, latency_ms)
        WHERE record_id = ${recordId}
      `.pipe(Effect.mapError(toStoreError("ProductStore.recordRouteOutcome"))),
    recordRouteOutcomeIfUnset: (recordId, outcome, cost) =>
      sql`
        UPDATE review_route_records SET
          outcome = ${outcome},
          agent_calls = COALESCE(${cost?.agentCalls ?? null}, agent_calls),
          tokens = COALESCE(${cost?.tokens ?? null}, tokens),
          latency_ms = COALESCE(${cost?.latencyMs ?? null}, latency_ms)
        WHERE record_id = ${recordId} AND outcome IS NULL
      `.pipe(Effect.mapError(toStoreError("ProductStore.recordRouteOutcomeIfUnset"))),
    saveBrowserRecipe: (row) =>
      sql`
        INSERT INTO review_browser_recipes
          (recipe_id, run_id, step_id, name, recipe_json, recipe_fingerprint, created_at)
        VALUES (
          ${row.recipeId}, ${row.runId}, ${row.stepId}, ${row.name ?? null},
          ${json(row.recipe)}, ${row.recipeFingerprint}, ${row.createdAt}
        )
        ON CONFLICT (recipe_id) DO UPDATE SET
          name = excluded.name,
          recipe_json = excluded.recipe_json,
          recipe_fingerprint = excluded.recipe_fingerprint,
          created_at = excluded.created_at
      `.pipe(Effect.mapError(toStoreError("ProductStore.saveBrowserRecipe"))),
    loadBrowserRecipe: (recipeId) =>
      loadBrowserRecipe({ recipeId }).pipe(
        Effect.map((row) => Option.map(row, toBrowserCheckRecipeRow)),
        Effect.mapError(toStoreError("ProductStore.loadBrowserRecipe")),
      ),
    listBrowserRecipes: (runId, stepId) =>
      listBrowserRecipes({ runId, stepId }).pipe(
        Effect.map((rows) => rows.map(toBrowserCheckRecipeRow)),
        Effect.mapError(toStoreError("ProductStore.listBrowserRecipes")),
      ),
    saveBrowserEvidence: (row) =>
      sql`
        INSERT INTO review_browser_evidence
          (evidence_id, recipe_id, run_id, step_id, evidence_json, result, diff_fingerprint, captured_at)
        VALUES (
          ${row.evidenceId}, ${row.recipeId}, ${row.runId}, ${row.stepId},
          ${json(row.evidence)}, ${row.result}, ${row.diffFingerprint}, ${row.capturedAt}
        )
        ON CONFLICT (evidence_id) DO UPDATE SET
          evidence_json = excluded.evidence_json,
          result = excluded.result,
          diff_fingerprint = excluded.diff_fingerprint,
          captured_at = excluded.captured_at
      `.pipe(Effect.mapError(toStoreError("ProductStore.saveBrowserEvidence"))),
    listBrowserEvidence: (runId, stepId) =>
      listBrowserEvidence({ runId, stepId }).pipe(
        Effect.map((rows) => rows.map(toBrowserCheckEvidenceRow)),
        Effect.mapError(toStoreError("ProductStore.listBrowserEvidence")),
      ),
    saveBudgetOverride: (planId, now, reason, grantedBy) =>
      sql`
        INSERT INTO review_budget_overrides (plan_id, granted_at, granted_by, reason)
        VALUES (${planId}, ${now}, ${grantedBy ?? null}, ${reason})
        ON CONFLICT (plan_id) DO UPDATE SET
          granted_at = excluded.granted_at,
          granted_by = excluded.granted_by,
          reason = excluded.reason
      `.pipe(Effect.mapError(toStoreError("ProductStore.saveBudgetOverride"))),
    loadBudgetOverride: (planId) =>
      loadBudgetOverride({ planId }).pipe(
        Effect.map((row) =>
          Option.map(row, (value) => ({
            grantedAt: value.grantedAt,
            ...(value.grantedBy !== null ? { grantedBy: value.grantedBy } : {}),
            reason: value.reason,
          })),
        ),
        Effect.mapError(toStoreError("ProductStore.loadBudgetOverride")),
      ),
    evaluatePlanBudget: Effect.fn("ProductStore.evaluatePlanBudget")(function* (planId) {
      const planOption = yield* loadPlan({ planId }).pipe(
        Effect.map((row) => Option.map(row, (value) => value.planJson as StructuredPlan)),
        Effect.mapError(toStoreError("ProductStore.evaluatePlanBudget")),
      );
      const plan = Option.getOrUndefined(planOption);
      if (plan === undefined || plan.budget === undefined) {
        return { exceeded: false, reasons: [] };
      }
      const runs = yield* listRunsByPlan({ planId }).pipe(
        Effect.mapError(toStoreError("ProductStore.evaluatePlanBudget")),
      );
      const dispatches = yield* listDispatches({ runId: planId }).pipe(
        Effect.mapError(toStoreError("ProductStore.evaluatePlanBudget")),
      );
      let reportedCostUsd: number | undefined;
      for (const runId of new Set(runs.map((run) => run.runId))) {
        const events = yield* listRunEvents({ runId }).pipe(
          Effect.mapError(toStoreError("ProductStore.evaluatePlanBudget")),
        );
        const totals = summarizeRunUsage(events.map((row) => row.eventJson as NormalizedEvent));
        if (totals?.totalCostUsd !== undefined) {
          reportedCostUsd = (reportedCostUsd ?? 0) + totals.totalCostUsd;
        }
      }
      const override = yield* loadBudgetOverride({ planId }).pipe(
        Effect.mapError(toStoreError("ProductStore.evaluatePlanBudget")),
      );
      return budgetStatus({
        budget: plan.budget,
        dispatchedCalls: new Set([
          ...dispatches.map((row) => row.stepId),
          ...runs.filter((row) => row.harnessSessionId !== null).map((row) => row.stepId),
        ]).size,
        ...(reportedCostUsd !== undefined ? { reportedCostUsd } : {}),
        overrideGranted: Option.isSome(override),
      });
    }),
    saveReviewedFile: (runId, filePath, patchHash, reviewedAt, stepId = "") =>
      sql`
        INSERT INTO review_reviewed_files (run_id, step_id, file_path, patch_hash, reviewed_at)
        VALUES (${runId}, ${stepId}, ${filePath}, ${patchHash}, ${reviewedAt})
        ON CONFLICT (run_id, step_id, file_path) DO UPDATE SET
          patch_hash = excluded.patch_hash,
          reviewed_at = excluded.reviewed_at
      `.pipe(Effect.mapError(toStoreError("ProductStore.saveReviewedFile"))),
    loadReviewedFiles: (runId, stepId = "") => {
      const rows = SqlSchema.findAll({
        Request: Schema.Void,
        Result: Schema.Struct({
          filePath: Schema.String,
          patchHash: Schema.String,
          reviewedAt: Schema.String,
        }),
        execute: () =>
          sql`
            SELECT file_path AS "filePath", patch_hash AS "patchHash", reviewed_at AS "reviewedAt"
            FROM review_reviewed_files WHERE run_id = ${runId} AND step_id = ${stepId}
            ORDER BY file_path ASC
          `,
      });
      return rows(undefined).pipe(Effect.mapError(toStoreError("ProductStore.loadReviewedFiles")));
    },
    removeReviewedFile: (runId, filePath, stepId = "") =>
      sql`
        DELETE FROM review_reviewed_files WHERE run_id = ${runId} AND step_id = ${stepId} AND file_path = ${filePath}
      `.pipe(Effect.mapError(toStoreError("ProductStore.removeReviewedFile"))),
  };

  return store;
});

function nextLeaseId(): string {
  return NodeCrypto.randomBytes(16).toString("hex");
}

export const ProductStoreLive = Layer.effect(ProductStore, makeProductStore);
