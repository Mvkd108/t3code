/**
 * Product store migrations.
 *
 * The durable product store lives in the T3 host's SQLite database but owns
 * its schema in a private migration table so it never collides with the
 * host's `effect_sql_migrations`. Every table is additive and namespaced
 * `review_*`.
 */

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrator from "effect/unstable/sql/Migrator";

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

export const runProductStoreMigrations = Effect.fn(function* () {
  yield* Migrator.make({})({
    loader: Migrator.fromRecord({
      "1_CreateReviewStore": createReviewStoreTables,
    }),
    table: REVIEW_MIGRATION_TABLE,
  });
});
