/**
 * Verification and review over a large change set.
 *
 * The launch contract requires a five-hundred-file change to stay bounded.
 * Capturing evidence used to spawn one git process per changed file, so this
 * measures the real cost of verifying, re-reading the review surface, and
 * fetching a single file's diff at that size — and asserts the review payload
 * stays proportionate rather than carrying every file's content.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { ProductStore, ProductStoreLive } from "@review-workspace-next/product-store";

import { Verification, VerificationLive } from "./verification.ts";
import { makeSqlitePersistenceLive } from "../persistence/Layers/Sqlite.ts";

const NOW = "2026-09-18T00:00:00.000Z";
const FILE_COUNT = 500;
/** Generous, but it must not be minutes: this is one operator action. */
const VERIFY_BUDGET_MS = 20_000;

function runGit(cwd: string, args: ReadonlyArray<string>): void {
  const result = NodeChildProcess.spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
}

/** A repository whose working tree has `FILE_COUNT` modified tracked files. */
function makeLargeChangeRepo(): { readonly worktree: string; readonly dbPath: string } {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-scale-"));
  const worktree = NodePath.join(root, "repo");
  NodeFS.mkdirSync(worktree, { recursive: true });
  const ident = ["-c", "user.email=test@example.com", "-c", "user.name=test"];
  runGit(worktree, ["init", "-q", "-b", "main"]);
  for (let index = 0; index < FILE_COUNT; index += 1) {
    NodeFS.writeFileSync(
      NodePath.join(worktree, `file-${index}.py`),
      `value = ${index}\nother = 0\n`,
      "utf8",
    );
  }
  runGit(worktree, ["add", "."]);
  runGit(worktree, [...ident, "commit", "-q", "-m", "seed"]);
  for (let index = 0; index < FILE_COUNT; index += 1) {
    NodeFS.writeFileSync(
      NodePath.join(worktree, `file-${index}.py`),
      `value = ${index}\nother = 1\nadded = true\n`,
      "utf8",
    );
  }
  return { worktree, dbPath: NodePath.join(root, "state.sqlite") };
}

/** Every string anywhere in a value, so a payload can be checked for leaked content. */
function collectStrings(value: unknown, out: Array<string> = []): Array<string> {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) collectStrings(entry, out);
  } else if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) collectStrings(entry, out);
  }
  return out;
}

function layer(dbPath: string) {
  return VerificationLive.pipe(
    Layer.provideMerge(ProductStoreLive),
    Layer.provideMerge(makeSqlitePersistenceLive(dbPath)),
    Layer.provideMerge(NodeServices.layer),
  );
}

it.live(
  "verifies a five-hundred-file change set and keeps the review payload bounded",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { worktree, dbPath } = yield* Effect.sync(makeLargeChangeRepo);

        yield* Effect.provide(
          Effect.gen(function* () {
            const store = yield* ProductStore;
            const verification = yield* Verification;

            yield* store.savePlan({
              planId: "plan-scale",
              objective: "a very large change",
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
                    worktreePolicy: { mode: "existing", worktreePath: worktree },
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
              runId: "plan-scale",
              planId: "plan-scale",
              stepId: "impl-0",
              planFingerprint: "fp",
              commandId: "cmd-scale",
              projectId: "project-scale",
              worktreePath: worktree,
              providerInstanceId: "codex",
              providerModelId: "gpt-5-codex",
              message: "implement",
              state: "completed",
              createdAt: NOW,
              updatedAt: NOW,
              terminalAt: NOW,
            });

            const verifyStart = yield* Clock.currentTimeMillis;
            const evidence = yield* verification.verifyRun({
              runId: "plan-scale",
              stepId: "impl-0",
              now: NOW,
            });
            const verifyMs = (yield* Clock.currentTimeMillis) - verifyStart;

            assert.equal(evidence.changedFiles.length, FILE_COUNT);

            const reviewStart = yield* Clock.currentTimeMillis;
            const review = yield* verification.reviewDetail("plan-scale", "impl-0");
            const reviewMs = (yield* Clock.currentTimeMillis) - reviewStart;

            const diffStart = yield* Clock.currentTimeMillis;
            const single = yield* verification.perFileDiff("plan-scale", "impl-0", "file-7.py");
            const diffMs = (yield* Clock.currentTimeMillis) - diffStart;

            yield* Effect.logInfo(
              `[perf] ${FILE_COUNT} files — verifyRun ${verifyMs} ms, ` +
                `reviewDetail ${reviewMs} ms, one perFileDiff ${diffMs} ms`,
            );

            // The review payload carries the change set and per-file status,
            // never the content of every file: only the file the operator
            // selected is ever fetched.
            assert.equal(review.fileStatuses.length, FILE_COUNT);
            assert.equal(review.evidence.changedFiles.length, FILE_COUNT);
            assert.equal(
              collectStrings(review).some((text) => text.includes("added = true")),
              false,
              "the review payload must not carry any file's contents",
            );
            assert.ok(single.diff.includes("added = true"));
            assert.ok(
              single.diff.length < 2_000,
              "a single file's diff should be a single file's diff",
            );

            assert.ok(
              verifyMs < VERIFY_BUDGET_MS,
              `verifyRun took ${verifyMs} ms for ${FILE_COUNT} files, over the ${VERIFY_BUDGET_MS} ms budget`,
            );
          }),
          layer(dbPath),
        );
      }),
    ),
  { timeout: 240_000 },
);
