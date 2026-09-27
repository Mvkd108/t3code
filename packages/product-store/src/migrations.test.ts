/**
 * Product-store schema gate.
 *
 * The product owns its own migration table inside the host database. A beta
 * upgrade must apply every migration in order on a fresh file, must be
 * idempotent across restarts without losing any durable record, and must refuse
 * a database written by a newer build rather than operating on a schema it does
 * not understand.
 */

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
import * as SqlClient from "effect/unstable/sql/SqlClient";

import type { FrameworkDefinition, StructuredPlan } from "@review-workspace-next/product-domain";

import { REVIEW_MIGRATION_TABLE } from "./migrations.ts";
import { ProductStore } from "./ProductStore.ts";
import { ProductStoreLive } from "./ProductStoreLive.ts";

const NOW = "2026-09-17T00:00:00.000Z";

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
                     VALUES (14, 'FromTheFuture', ${NOW})`;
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
