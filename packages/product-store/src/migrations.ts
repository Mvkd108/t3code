import * as Effect from "effect/Effect";
import { Platform as HostProcessPlatform } from "@t3tools/shared/HostProcess";
import { hostWorktreeIdentity } from "./worktreeIdentity.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as Migrator from "effect/sql/Migrator";

import { ProductStoreError } from "./errors.ts";

export const REVIEW_MIGRATION_TABLE = "review_migrations";

const createReviewStoreTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_plans (
      plan_id TEXT PRIMARY KEY,
      plan_json TEXT NOT NULL,
      approval_state TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_approvals (
      plan_id TEXT PRIMARY KEY,
      approval_json TEXT NOT NULL,
      decided_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_check_definitions (
      check_id TEXT PRIMARY KEY,
      definition_json TEXT NOT NULL,
      definition_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_evidence (
      evidence_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      captured_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_review_evidence_run_id
    ON review_evidence(run_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_acceptances (
      run_id TEXT PRIMARY KEY,
      acceptance_json TEXT NOT NULL,
      decided_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_leases (
      lease_id TEXT PRIMARY KEY,
      worktree_path TEXT NOT NULL,
      kind TEXT NOT NULL,
      holder_id TEXT NOT NULL,
      acquired_at TEXT NOT NULL,
      heartbeat_at TEXT NOT NULL,
      heartbeat_token TEXT NOT NULL,
      released_at TEXT
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_review_leases_writer_active
    ON review_leases(worktree_path, kind)
    WHERE released_at IS NULL AND kind = 'writer'
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_dispatches (
      run_id TEXT NOT NULL,
      step_id TEXT NOT NULL,
      plan_id TEXT NOT NULL,
      command_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      worktree_path TEXT NOT NULL,
      provider_instance_id TEXT NOT NULL,
      provider_model_id TEXT NOT NULL,
      dispatched_at TEXT NOT NULL,
      lease_id TEXT NOT NULL,
      lease_heartbeat_token TEXT NOT NULL,
      outcome_status TEXT,
      outcome_detail TEXT,
      finished_at TEXT,
      PRIMARY KEY (run_id, step_id)
    )
  `;
});

const createReviewRunTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_runs (
      run_id TEXT NOT NULL,
      plan_id TEXT NOT NULL,
      step_id TEXT NOT NULL,
      plan_fingerprint TEXT NOT NULL,
      command_id TEXT NOT NULL,
      project_id TEXT,
      harness_session_id TEXT,
      worktree_path TEXT NOT NULL,
      provider_instance_id TEXT NOT NULL,
      provider_model_id TEXT NOT NULL,
      message TEXT NOT NULL,
      state TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      terminal_at TEXT,
      error_detail TEXT,
      PRIMARY KEY (run_id, step_id)
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_run_events (
      event_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      event_json TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_review_run_events_run_id
    ON review_run_events(run_id)
  `;
});

const createCoordinatorTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_coordinator_conversations (
      conversation_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      objective TEXT NOT NULL,
      coordinator_instance_id TEXT NOT NULL,
      coordinator_model_id TEXT NOT NULL,
      state TEXT NOT NULL,
      active_plan_id TEXT,
      active_proposal_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS review_coordinator_messages (
      message_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_review_coordinator_messages_conversation
    ON review_coordinator_messages(conversation_id)
  `;
});

// The first revision of `review_plans` stored the objective only inside the
// plan_json blob; the plan-summary query (used by the live coordinator context
// supplier) reads it as a column. Add the column and backfill existing rows.
const addReviewPlanObjective = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE review_plans ADD COLUMN objective TEXT
  `;
  yield* sql`
    UPDATE review_plans SET objective = json_extract(plan_json, '$.objective')
    WHERE objective IS NULL
  `;
});

// Approved-plan pipeline state: the durable scheduler needs a persisted,
// restart-safe pipeline lifecycle on the plan itself, separate from the
// per-step run records.
const addReviewPlanPipelineState = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE review_plans ADD COLUMN pipeline_state TEXT
  `;
  yield* sql`
    ALTER TABLE review_plans ADD COLUMN pipeline_started_at TEXT
  `;
  yield* sql`
    ALTER TABLE review_plans ADD COLUMN pipeline_terminal_at TEXT
  `;
});

// Versioned framework definitions: (framework_id, version) is the primary key
// so editing always writes a new version and old versions stay readable.
const createReviewFrameworks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS review_frameworks (
      framework_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      name TEXT NOT NULL,
      definition_json TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (framework_id, version)
    )
  `;
});

// The coordinator persists its harness session so a blocked permission or
// question can be answered back into the same provider session.
const addCoordinatorSessionId = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE review_coordinator_conversations ADD COLUMN coordinator_session_id TEXT
  `;
});

const addCoordinatorPendingRequestIds = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE review_coordinator_conversations ADD COLUMN pending_permission_request_id TEXT
  `;
  yield* sql`
    ALTER TABLE review_coordinator_conversations ADD COLUMN pending_question_request_id TEXT
  `;
});

export const runProductStoreMigrations = Effect.fn(function* () {
  // Worktree archive flags: an operator-visible read-and-restore surface. The
  // product never deletes, resets, cleans, or overwrites an archived worktree —
  // this table only records that the operator moved it out of the active surface.
  const createReviewArchivedWorktrees = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
    CREATE TABLE IF NOT EXISTS review_archived_worktrees (
      worktree_path TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      archived_at TEXT NOT NULL,
      archived_by TEXT
    )
  `;
  });

  // Per-file reviewed state, bound to the patch hash the reviewer actually saw.
  // When the patch changes (or the file leaves the change set), the reviewed row
  // is reset — a reviewed marker is only valid while the reviewed patch is
  // unchanged.
  const createReviewReviewedFiles = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
    CREATE TABLE IF NOT EXISTS review_reviewed_files (
      run_id TEXT NOT NULL,
      file_path TEXT NOT NULL,
      patch_hash TEXT NOT NULL,
      reviewed_at TEXT NOT NULL,
      PRIMARY KEY (run_id, file_path)
    )
  `;
  });

  // Deterministic routing ledger. Every proposed route is recorded with its
  // reason; outcome and cost are filled in when a real run links to it. No
  // secrets: the route is server-generated ids and a reason string.
  const createReviewRouteRecords = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
    CREATE TABLE IF NOT EXISTS review_route_records (
      record_id TEXT PRIMARY KEY,
      task_type TEXT NOT NULL,
      decision_kind TEXT NOT NULL,
      framework_id TEXT,
      preset_id TEXT,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL,
      outcome TEXT,
      agent_calls INTEGER,
      tokens INTEGER,
      latency_ms INTEGER
    )
  `;
  });

  // Browser-check recipes and their bounded evidence. A recipe is host-owned and
  // replayable; evidence is bound to the Git diff fingerprint it ran against, so
  // a changed code revision makes it stale. No secrets: URLs are sanitized before
  // they reach a recipe or an evidence record.
  const createReviewBrowserChecks = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
    CREATE TABLE IF NOT EXISTS review_browser_recipes (
      recipe_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      step_id TEXT NOT NULL,
      name TEXT,
      recipe_json TEXT NOT NULL,
      recipe_fingerprint TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
    yield* sql`
    CREATE INDEX IF NOT EXISTS review_browser_recipes_run
      ON review_browser_recipes (run_id, step_id)
  `;
    yield* sql`
    CREATE TABLE IF NOT EXISTS review_browser_evidence (
      evidence_id TEXT PRIMARY KEY,
      recipe_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      step_id TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      result TEXT NOT NULL,
      diff_fingerprint TEXT NOT NULL,
      captured_at TEXT NOT NULL
    )
  `;
    yield* sql`
    CREATE INDEX IF NOT EXISTS review_browser_evidence_run
      ON review_browser_evidence (run_id, step_id)
  `;
  });

  // Operator approvals to exceed a plan's execution budget. A granted override
  // lifts the ceiling for that plan; it is durable and auditable, never a silent
  // bypass.
  const createReviewBudgetOverrides = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
    CREATE TABLE IF NOT EXISTS review_budget_overrides (
      plan_id TEXT PRIMARY KEY,
      granted_at TEXT NOT NULL,
      granted_by TEXT,
      reason TEXT NOT NULL
    )
  `;
  });

  const scopeReviewDecisions = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE review_acceptances RENAME TO review_acceptances_legacy`;
    yield* sql`CREATE TABLE review_acceptances (
      run_id TEXT NOT NULL, step_id TEXT NOT NULL DEFAULT '', acceptance_json TEXT NOT NULL,
      decided_at TEXT NOT NULL, PRIMARY KEY (run_id, step_id))`;
    yield* sql`INSERT INTO review_acceptances SELECT run_id,
      COALESCE(json_extract(acceptance_json, '$.stepId'), ''), acceptance_json, decided_at
      FROM review_acceptances_legacy`;
    yield* sql`DROP TABLE review_acceptances_legacy`;
    yield* sql`ALTER TABLE review_reviewed_files RENAME TO review_reviewed_files_legacy`;
    yield* sql`CREATE TABLE review_reviewed_files (
      run_id TEXT NOT NULL, step_id TEXT NOT NULL DEFAULT '', file_path TEXT NOT NULL,
      patch_hash TEXT NOT NULL, reviewed_at TEXT NOT NULL, PRIMARY KEY (run_id, step_id, file_path))`;
    // Old markers have no trustworthy step identity. Preserve them without applying them to a sibling.
    yield* sql`INSERT INTO review_reviewed_files SELECT run_id, '', file_path, patch_hash, reviewed_at
      FROM review_reviewed_files_legacy`;
    yield* sql`DROP TABLE review_reviewed_files_legacy`;
  });

  const createReviewAffordabilityRecords = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE review_affordability_records (
      record_id TEXT PRIMARY KEY,
      comparison_id TEXT NOT NULL,
      measurement_json TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    )`;
    yield* sql`CREATE INDEX review_affordability_comparison
      ON review_affordability_records (comparison_id, recorded_at)`;
  });

  const migrations = {
    "1_CreateReviewStore": createReviewStoreTables,
    "2_CreateReviewRuns": createReviewRunTables,
    "3_CreateCoordinatorTables": createCoordinatorTables,
    "4_AddReviewPlanObjective": addReviewPlanObjective,
    "5_AddReviewPlanPipelineState": addReviewPlanPipelineState,
    "6_CreateReviewFrameworks": createReviewFrameworks,
    "7_AddCoordinatorSessionId": addCoordinatorSessionId,
    "8_AddCoordinatorPendingRequestIds": addCoordinatorPendingRequestIds,
    "9_CreateReviewArchivedWorktrees": createReviewArchivedWorktrees,
    "10_CreateReviewReviewedFiles": createReviewReviewedFiles,
    "11_CreateReviewRouteRecords": createReviewRouteRecords,
    "12_CreateReviewBrowserChecks": createReviewBrowserChecks,
    "13_CreateReviewBudgetOverrides": createReviewBudgetOverrides,
    "14_ScopeReviewDecisions": scopeReviewDecisions,
    "15_AddRunBaseline": Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE review_runs ADD COLUMN baseline_ref TEXT`;
    }),
    "16_AddPhysicalLeaseIdentity": Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const platform = yield* HostProcessPlatform;
      yield* sql`ALTER TABLE review_leases ADD COLUMN path_identity TEXT NOT NULL DEFAULT ''`;
      const leases = yield* sql<{
        lease_id: string;
        worktree_path: string;
      }>`SELECT lease_id, worktree_path FROM review_leases`;
      for (const lease of leases) {
        const identity = yield* Effect.try(() =>
          hostWorktreeIdentity(lease.worktree_path, platform),
        );
        yield* sql`UPDATE review_leases SET path_identity = ${identity} WHERE lease_id = ${lease.lease_id}`;
      }
      // Conflicting legacy aliases fail closed; never free or delete an operator's live lease.
      yield* sql`CREATE UNIQUE INDEX review_one_physical_writer ON review_leases(path_identity)
        WHERE kind = 'writer' AND released_at IS NULL`;
    }),
    "17_CreateReviewAffordabilityRecords": createReviewAffordabilityRecords,
    "18_AddRunMeasurementMetadata": Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`ALTER TABLE review_runs ADD COLUMN provider_version TEXT`;
      yield* sql`ALTER TABLE review_runs ADD COLUMN reasoning_effort TEXT`;
      yield* sql`ALTER TABLE review_runs ADD COLUMN baseline_clean INTEGER`;
    }),
    "19_CreateReviewProjectBriefs": Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE IF NOT EXISTS review_project_briefs (
          project_id TEXT PRIMARY KEY,
          content TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;
    }),
  };

  yield* Migrator.make({})({
    loader: Migrator.fromRecord(migrations),
    table: REVIEW_MIGRATION_TABLE,
  });

  yield* refuseNewerSchema(Object.keys(migrations).length);
});

const refuseNewerSchema = Effect.fn("productStore.refuseNewerSchema")(function* (
  highestKnownMigration: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM ${sql(REVIEW_MIGRATION_TABLE)}
     WHERE migration_id > ${highestKnownMigration}
     ORDER BY migration_id`;

  if (rows.length === 0) return;

  const unknown = rows.map((row) => `${row.migration_id}_${row.name}`).join(", ");
  return yield* Effect.fail(
    new ProductStoreError({
      operation: "ProductStore.migrate",
      detail:
        `the product database was written by a newer build (schema ${rows.at(-1)?.migration_id} ` +
        `> ${highestKnownMigration}) and will not be opened: ${unknown}`,
    }),
  );
});
