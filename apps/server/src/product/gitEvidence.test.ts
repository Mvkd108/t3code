/**
 * Git evidence helpers over a real temporary repository.
 *
 * Locks the reconciliation properties of the isolated-worktree path: branch
 * creation never overwrites an existing branch, worktree discovery parses the
 * porcelain output, and live git state (branch, short HEAD, dirty count,
 * ahead/behind) is reported by native git with `shell: false`.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  aheadBehind,
  currentBranch,
  dirtySummary,
  headShort,
  worktreeList,
} from "./gitEvidence.ts";

function runGit(cwd: string, args: ReadonlyArray<string>): string {
  const result = NodeChildProcess.spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

function makeTempRepo(): string {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "git-evidence-"));
  const ident = ["-c", "user.email=test@example.com", "-c", "user.name=test"];
  runGit(root, ["init", "-q", "-b", "main"]);
  NodeFS.writeFileSync(NodePath.join(root, "README.md"), "# repo\n", "utf8");
  runGit(root, ["add", "README.md"]);
  runGit(root, [...ident, "commit", "-q", "-m", "initial"]);
  return root;
}

it.live("worktreeList discovers every worktree with branch and HEAD", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = makeTempRepo();
      const wt = NodePath.join(root, "wt-feature");
      runGit(root, ["worktree", "add", "-q", "-b", "feature", wt]);
      const entries = yield* worktreeList(root);
      assert.equal(entries.length, 2);
      const feature = entries.find((entry) =>
        entry.worktreePath.replace(/\\/g, "/").endsWith("wt-feature"),
      );
      assert.ok(feature);
      assert.equal(feature.branch, "feature");
      assert.equal(feature.head.length, 40);
    }),
  ),
);

it.live("git worktree add refuses to overwrite an existing branch", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = makeTempRepo();
      // Create a branch once.
      runGit(root, ["branch", "existing-branch"]);
      // Attempting to create a worktree on the same branch fails — git refuses
      // instead of overwriting.
      const result = NodeChildProcess.spawnSync(
        "git",
        [
          "-C",
          root,
          "worktree",
          "add",
          "-b",
          "existing-branch",
          NodePath.join(root, "wt-x"),
          "HEAD",
        ],
        { encoding: "utf8", shell: false },
      );
      assert.notEqual(result.status, 0, `expected refusal, got ${result.status}`);
      assert.ok(result.stderr.toLowerCase().includes("already exists"));
    }),
  ),
);

it.live("currentBranch, headShort, dirtySummary, and aheadBehind report live git state", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = makeTempRepo();
      assert.equal(yield* currentBranch(root), "main");
      const short = yield* headShort(root);
      assert.equal(short.length > 0 && short.length <= 12, true);
      let dirty = yield* dirtySummary(root);
      assert.equal(dirty.dirty, false);
      NodeFS.writeFileSync(NodePath.join(root, "new.txt"), "x\n", "utf8");
      dirty = yield* dirtySummary(root);
      assert.equal(dirty.dirty, true);
      assert.equal(dirty.count, 1);
      const counts = yield* aheadBehind(root);
      assert.equal(counts.ahead, 0);
      assert.equal(counts.behind, 0);
    }),
  ),
);
