// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { FrameworkDefinition, StructuredPlan } from "@review-workspace-next/product-domain";

import { REVIEW_MIGRATION_TABLE } from "./migrations.ts";
import { ProductStore } from "./ProductStore.ts";
import { ProductStoreLive } from "./ProductStoreLive.ts";

const NOW = "2026-09-17T00:00:00.000Z";
const encodeUnknownJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Every migration the current build knows about, in order. */
const EXPECTED_MIGRATIONS = [
  "CreateReviewStore",
  "CreateReviewRuns",
  "CreateCoordinatorTables",
  "AddReviewPlanObjective",
  "AddReviewPlanPipelineState",
  "CreateReviewFrameworks",
  "AddCoordinatorSessionId",
  "AddCoordinatorPendingRequestIds",
  "CreateReviewArchivedWorktrees",
  "CreateReviewReviewedFiles",
  "CreateReviewRouteRecords",
  "CreateReviewBrowserChecks",
  "CreateReviewBudgetOverrides",
  "ScopeReviewDecisions",
  "AddRunBaseline",
  "AddPhysicalLeaseIdentity",
  "CreateReviewAffordabilityRecords",
  "AddRunMeasurementMetadata",
  "CreateReviewProjectBriefs",
];

function tempDbPath(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  return NodePath.join(dir, "state.sqlite");
}

function storeLayer(dbPath: string) {
  return ProductStoreLive.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })));
}

function plan(planId: string): StructuredPlan {
  return {
    planId,
    objective: "add a small feature",
    createdAt: NOW,
    steps: [
      {
        id: "impl-0",
        objective: "implement",
        roles: ["implementer"],
        target: {
          providerInstanceId: "codex",
          providerDriver: "codex",
          providerModelId: "gpt-5-codex",
          agentProfile: "implementer",
          worktreePolicy: { mode: "create-isolated" },
          sessionPolicy: { mode: "fresh", restartSafe: false },
        },
        dependencies: [],
        requestedPermissions: [],
        risks: [],
      },
    ],
    approval: { state: "approved", approvedAt: NOW, approvedBy: "operator" },
    requestedPermissions: [],
    risks: [],
  };
}

function framework(): FrameworkDefinition {
  const role = (providerModelId: string) => ({
    selector: { kind: "exact" as const, providerInstanceId: "codex", providerModelId },
  });
  return {
    frameworkId: "framework-migrate",
    version: 1,
    name: "Migrate",
    roles: {
      planner: role("sol"),
      prompter: role("mini"),
      implementers: [role("terra")],
      reviewer: role("opus"),
    },
    stages: [{ role: "planner" }, { role: "implementer" }, { role: "reviewer" }],
    worktreeStrategy: "isolated-per-writer",
    policy: {
      requiredPermissions: [],
      approvalGates: [],
      trustedChecks: [],
      retryLimit: 0,
      timeoutMs: 60_000,
      questionRouting: { implementerToRoles: [], escalateToOperator: [] },
      correctionRouting: "same-worktree",
      fallback: { allowUnavailableFallbackToDefault: false },
    },
    createdAt: NOW,
  };
}

it.effect("applies every migration in order on a fresh database", () =>
  Effect.gen(function* () {
    const dbPath = tempDbPath("product-migrate-fresh-");
    const applied = yield* Effect.scoped(
      Effect.provide(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{
            readonly migration_id: number;
            readonly name: string;
          }>`SELECT migration_id, name FROM ${sql(REVIEW_MIGRATION_TABLE)} ORDER BY migration_id`;
        }),
        storeLayer(dbPath),
      ),
    );

    assert.deepEqual(
      applied.map((row) => row.migration_id),
      EXPECTED_MIGRATIONS.map((_, index) => index + 1),
    );
    assert.deepEqual(
      applied.map((row) => row.name),
      EXPECTED_MIGRATIONS,
    );
  }),
);

it.effect("re-opening preserves every durable record, including reviewed-file state", () =>
  Effect.gen(function* () {
    const dbPath = tempDbPath("product-migrate-restart-");

    yield* Effect.scoped(
      Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          yield* store.savePlan(plan("plan-migrate"));
          yield* store.putFramework(framework());
          yield* store.saveRunState({
            runId: "plan-migrate",
            planId: "plan-migrate",
            stepId: "impl-0",
            planFingerprint: "fp",
            commandId: "cmd-1",
            projectId: "project-1",
            worktreePath: "C:/repo/worktree",
            providerInstanceId: "codex",
            providerModelId: "gpt-5-codex",
            message: "implement",
            state: "completed",
            createdAt: NOW,
            updatedAt: NOW,
            terminalAt: NOW,
          });
          yield* store.saveRunEvent("plan-migrate", {
            kind: "completed",
            id: "completed:t-1",
            at: NOW,
            sessionId: "s-1",
          });
          yield* store.saveEvidence({
            evidenceId: "ev-migrate",
            runId: "plan-migrate",
            projectId: "project-1",
            worktreePath: "C:/repo/worktree",
            baseRef: "main",
            currentRef: "working-tree",
            diffFingerprint: "b".repeat(64),
            changedFiles: ["README.md"],
            conflicts: [],
            trustedCheckResults: [],
            reviewFindings: [],
            capturedAt: NOW,
          });
          yield* store.saveReviewedFile("plan-migrate", "README.md", "patch-hash-1", NOW);
          yield* store.saveAcceptance({
            runId: "plan-migrate",
            planId: "plan-migrate",
            accepted: true,
            decidedAt: NOW,
            decidedBy: "operator",
          });
          yield* store.saveArchivedWorktree("C:/repo/worktree", "project-1", NOW);
        }),
        storeLayer(dbPath),
      ),
    );

    yield* Effect.scoped(
      Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;

          const reloaded = yield* store.loadPlan("plan-migrate");
          assert.equal(Option.isSome(reloaded), true);

          const frameworks = yield* store.listFrameworks();
          assert.equal(frameworks.length, 1);
          assert.equal(frameworks[0]?.frameworkId, "framework-migrate");

          const run = yield* store.loadRunState("plan-migrate", "impl-0");
          assert.equal(Option.isSome(run), true);

          const events = yield* store.listRunEvents("plan-migrate");
          assert.equal(events.length, 1);

          const evidenceRows = yield* store.loadEvidenceByRun("plan-migrate");
          assert.equal(evidenceRows.length, 1);

          // Migration 10 state: the hash-bound reviewed marker survives intact,
          // so a restart never silently re-opens a file the operator reviewed.
          const reviewed = yield* store.loadReviewedFiles("plan-migrate");
          assert.deepEqual(
            reviewed.map((entry) => [entry.filePath, entry.patchHash]),
            [["README.md", "patch-hash-1"]],
          );

          const acceptance = yield* store.loadAcceptance("plan-migrate");
          assert.equal(Option.isSome(acceptance), true);

          const archived = yield* store.listArchivedWorktrees();
          assert.equal(archived.length, 1);
        }),
        storeLayer(dbPath),
      ),
    );
  }),
);

it.effect("refuses a database written by a newer, unknown schema", () =>
  Effect.gen(function* () {
    const dbPath = tempDbPath("product-migrate-newer-");

    // A build from the future applied a migration this build has never heard of.
    yield* Effect.scoped(
      Effect.provide(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO ${sql(REVIEW_MIGRATION_TABLE)} (migration_id, name, created_at)
                     VALUES (${EXPECTED_MIGRATIONS.length + 1}, 'FromTheFuture', ${NOW})`;
        }),
        storeLayer(dbPath),
      ),
    );

    // Opening it again with this build must fail rather than operate on a
    // schema it does not understand.
    const outcome = yield* Effect.exit(
      Effect.scoped(Effect.provide(Effect.void, storeLayer(dbPath))),
    );
    assert.equal(Exit.isFailure(outcome), true);
  }),
);

it.effect("upgrades schema 13 without assigning legacy review markers to a sibling", () =>
  Effect.gen(function* () {
    const dbPath = tempDbPath("product-migrate-legacy-");
    yield* Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DROP TABLE review_acceptances`;
        yield* sql`CREATE TABLE review_acceptances (run_id TEXT PRIMARY KEY, acceptance_json TEXT NOT NULL, decided_at TEXT NOT NULL)`;
        const decision = {
          runId: "legacy",
          stepId: "a",
          accepted: true,
          decidedBy: "operator",
          decidedAt: NOW,
        };
        const encoded = yield* encodeUnknownJson(decision);
        yield* sql`INSERT INTO review_acceptances VALUES ('legacy', ${encoded}, ${NOW})`;
        yield* sql`DROP TABLE review_reviewed_files`;
        yield* sql`CREATE TABLE review_reviewed_files (run_id TEXT NOT NULL, file_path TEXT NOT NULL, patch_hash TEXT NOT NULL, reviewed_at TEXT NOT NULL, PRIMARY KEY (run_id, file_path))`;
        yield* sql`INSERT INTO review_reviewed_files VALUES ('legacy', 'file.txt', 'hash', ${NOW})`;
        yield* sql`ALTER TABLE review_runs DROP COLUMN baseline_ref`;
        yield* sql`DROP INDEX review_one_physical_writer`;
        yield* sql`ALTER TABLE review_leases DROP COLUMN path_identity`;
        yield* sql`DROP TABLE review_affordability_records`;
        yield* sql`ALTER TABLE review_runs DROP COLUMN provider_version`;
        yield* sql`ALTER TABLE review_runs DROP COLUMN reasoning_effort`;
        yield* sql`ALTER TABLE review_runs DROP COLUMN baseline_clean`;
        yield* sql`DELETE FROM ${sql(REVIEW_MIGRATION_TABLE)} WHERE migration_id > 13`;
      }).pipe(Effect.provide(storeLayer(dbPath))),
    );
    yield* Effect.scoped(
      Effect.gen(function* () {
        const store = yield* ProductStore;
        assert.equal(
          Option.getOrUndefined(yield* store.loadAcceptance("legacy", "a"))?.accepted,
          true,
        );
        assert.equal(Option.isNone(yield* store.loadAcceptance("legacy", "b")), true);
        assert.equal((yield* store.loadReviewedFiles("legacy", "a")).length, 0);
        assert.equal((yield* store.loadReviewedFiles("legacy")).length, 1);
      }).pipe(Effect.provide(storeLayer(dbPath))),
    );
  }),
);
