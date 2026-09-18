/**
 * Project overview at the scale the launch contract targets.
 *
 * The contract asks for a warm, useful workspace with about twenty work units
 * within five seconds, and the workspace re-polls this endpoint every few
 * seconds. Overview cost is dominated by spawning git per worktree, which is
 * expensive on Windows, so this measures the real thing against real worktrees
 * rather than inferring from a single-worktree reading.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Harness, makeFakeHarness, makeFakeHarnessState } from "@review-workspace-next/harness";
import { ProductStore, ProductStoreLive } from "@review-workspace-next/product-store";

import { ProjectReview, ProjectReviewLive } from "./projectReview.ts";

const PROJECT_ID = "project-scale";
const NOW = "2026-09-18T00:00:00.000Z";

/** The contract's warm-workspace budget. */
const BUDGET_MS = 5_000;
const WORKTREE_COUNT = 20;

function runGit(cwd: string, args: ReadonlyArray<string>): void {
  const result = NodeChildProcess.spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
}

/** A repository with `WORKTREE_COUNT` real worktrees, each with local edits. */
function makeRepoWithWorktrees(): string {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "prj-scale-"));
  const ident = ["-c", "user.email=test@example.com", "-c", "user.name=test"];
  runGit(root, ["init", "-q", "-b", "main"]);
  NodeFS.writeFileSync(NodePath.join(root, "README.md"), "# repo\n", "utf8");
  runGit(root, ["add", "README.md"]);
  runGit(root, [...ident, "commit", "-q", "-m", "initial"]);

  for (let index = 0; index < WORKTREE_COUNT; index += 1) {
    const worktree = NodePath.join(root, `wt-${index}`);
    runGit(root, ["worktree", "add", "-q", "-b", `feature-${index}`, worktree]);
    // Dirty each worktree so `dirtySummary` has real work to report.
    NodeFS.writeFileSync(NodePath.join(worktree, "edit.py"), `value = ${index}\n`, "utf8");
    NodeFS.writeFileSync(NodePath.join(worktree, "README.md"), `# repo ${index}\n`, "utf8");
  }
  return root;
}

const layer = (root: string) =>
  ProjectReviewLive.pipe(
    Layer.provideMerge(ProductStoreLive),
    Layer.provideMerge(
      Layer.succeed(
        Harness,
        makeFakeHarness(
          makeFakeHarnessState({
            catalogue: [],
            projects: new Map([[PROJECT_ID, { projectId: PROJECT_ID, workspaceRoot: root }]]),
          }),
        ),
      ),
    ),
    Layer.provideMerge(NodeSqliteClient.layerMemory()),
  );

it.live(
  "builds the overview for about twenty worktrees inside the warm-workspace budget",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.sync(makeRepoWithWorktrees);

      yield* Effect.provide(
        Effect.gen(function* () {
          const review = yield* ProjectReview;
          const store = yield* ProductStore;

          // A realistic twenty work units: each worktree carries a completed run
          // with captured evidence, so the overview also walks plans, runs,
          // evidence, acceptance, and the per-run staleness re-inspection.
          for (let index = 0; index < WORKTREE_COUNT; index += 1) {
            const worktreePath = `${root.replaceAll("\\", "/")}/wt-${index}`;
            const planId = `plan-scale-${index}`;
            yield* store.savePlan({
              planId,
              objective: `work unit ${index}`,
              createdAt: NOW,
              steps: [
                {
                  id: "impl-0",
                  objective: "implement",
                  roles: ["implementer"],
                  target: {
                    providerInstanceId: "opencode",
                    providerDriver: "opencode",
                    providerModelId: "m1",
                    agentProfile: "implementer",
                    worktreePolicy: { mode: "existing", worktreePath },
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
            });
            yield* store.saveRunState({
              runId: planId,
              planId,
              stepId: "impl-0",
              planFingerprint: "fp",
              commandId: `cmd-${index}`,
              projectId: PROJECT_ID,
              worktreePath,
              providerInstanceId: "opencode",
              providerModelId: "m1",
              message: "implement",
              state: "completed",
              createdAt: NOW,
              updatedAt: NOW,
              terminalAt: NOW,
            });
            yield* store.saveEvidence({
              evidenceId: `ev-${index}`,
              runId: planId,
              projectId: PROJECT_ID,
              worktreePath,
              baseRef: "main",
              currentRef: "working-tree",
              diffFingerprint: "c".repeat(64),
              changedFiles: ["edit.py", "README.md"],
              conflicts: [],
              trustedCheckResults: [],
              reviewFindings: [],
              capturedAt: NOW,
            });
          }

          // Warm the git object cache so the measurement reflects a workspace
          // in use rather than a first-ever read.
          yield* review.overview(PROJECT_ID);

          const started = yield* Clock.currentTimeMillis;
          const overview = yield* review.overview(PROJECT_ID);
          const elapsed = (yield* Clock.currentTimeMillis) - started;

          // The primary worktree plus the ones created above.
          assert.equal(overview.worktrees.length, WORKTREE_COUNT + 1);
          assert.ok(
            overview.worktrees.filter((worktree) => worktree.dirtyCount > 0).length >=
              WORKTREE_COUNT,
            "each created worktree should report real dirty state",
          );

          assert.equal(overview.runs.length, WORKTREE_COUNT, "every work unit should be listed");
          yield* Effect.logInfo(
            `[perf] projectOverview over ${overview.worktrees.length} worktrees and ` +
              `${overview.runs.length} work units: ${elapsed} ms`,
          );
          assert.ok(
            elapsed < BUDGET_MS,
            `projectOverview took ${elapsed} ms for ${overview.worktrees.length} worktrees, over the ${BUDGET_MS} ms warm-workspace budget`,
          );
        }),
        layer(root),
      );
    }),
  { timeout: 180_000 },
);
