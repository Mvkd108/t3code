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
  changedFileIdentities,
  changedFileIdentity,
  currentBranch,
  dirtySummary,
  headShort,
  trackedChangedFiles,
  untrackedFiles,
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

/**
 * Evidence capture batches the whole change set into one `git diff HEAD`, while
 * a single reviewed marker is still hashed on its own. Those two paths must
 * agree exactly: if they drifted, every reviewed marker would be reset the
 * moment the run was re-verified, and the operator would re-review work they
 * had already accepted.
 */
it.live("batched and per-file patch hashes agree for the same change set", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* Effect.sync(() => {
        const dir = makeTempRepo();
        const ident = ["-c", "user.email=test@example.com", "-c", "user.name=test"];
        // A mix of shapes: plain edit, nested path, a file with spaces, and an
        // untracked addition.
        NodeFS.mkdirSync(NodePath.join(dir, "pkg", "deep"), { recursive: true });
        for (const name of ["calc.py", "pkg/deep/util.py", "spaced name.txt"]) {
          NodeFS.writeFileSync(NodePath.join(dir, name), "original\n", "utf8");
        }
        runGit(dir, ["add", "."]);
        runGit(dir, [...ident, "commit", "-q", "-m", "seed"]);
        for (const name of ["calc.py", "pkg/deep/util.py", "spaced name.txt"]) {
          NodeFS.writeFileSync(NodePath.join(dir, name), "original\nchanged\n", "utf8");
        }
        NodeFS.writeFileSync(NodePath.join(dir, "fresh.py"), "print('new')\n", "utf8");
        return dir;
      });

      const tracked = yield* trackedChangedFiles(root);
      const untracked = yield* untrackedFiles(root);
      assert.equal(tracked.length, 3, "three tracked edits");
      assert.equal(untracked.length, 1, "one untracked addition");

      const batched = yield* changedFileIdentities(root, tracked, untracked);
      const individually = yield* Effect.forEach(
        [
          ...tracked.map((path) => ({ path, status: "M", untracked: false })),
          ...untracked.map((path) => ({ path, status: "??", untracked: true })),
        ],
        (entry) => changedFileIdentity(root, entry.path, entry.status, entry.untracked),
      );

      const sortByPath = <A extends { readonly path: string }>(entries: ReadonlyArray<A>) =>
        [...entries].sort((left, right) => left.path.localeCompare(right.path));

      assert.deepEqual(sortByPath(batched), sortByPath(individually));
      assert.equal(batched.length, 4);
      assert.equal(
        batched.every((entry) => entry.patchHash.length === 64),
        true,
      );
    }),
  ),
);
