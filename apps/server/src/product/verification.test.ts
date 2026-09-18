/**
 * Verification service tests.
 *
 * The verification service connects a completed run to its exact registered
 * worktree, records a deterministic diff fingerprint, changed files, conflicts,
 * and trusted-check results by server-owned definition id, and gates human
 * acceptance on terminal state, current evidence, passed required checks, and
 * the absence of unresolved conflicts or blocking findings.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";

import type { ReviewFinding } from "@review-workspace-next/product-domain";
import { computeDefinitionHash } from "@review-workspace-next/product-domain";
import { ProductStore, ProductStoreLive } from "@review-workspace-next/product-store";
import type { ProductStoreFailure } from "@review-workspace-next/product-store";
import { Verification, VerificationLive } from "./verification.ts";
import { makeSqlitePersistenceLive } from "../persistence/Layers/Sqlite.ts";

const NOW = "2026-09-11T00:00:00.000Z";

function runGit(cwd: string, args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function initRepo(dir: string): void {
  runGit(dir, ["init", "--initial-branch=main"]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  runGit(dir, ["config", "user.name", "Test User"]);
  NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "v1\n", "utf8");
  runGit(dir, ["add", "."]);
  runGit(dir, ["commit", "-m", "Initial"]);
}

function layer(dbPath: string) {
  return VerificationLive.pipe(
    Layer.provideMerge(ProductStoreLive),
    Layer.provideMerge(makeSqlitePersistenceLive(dbPath)),
    Layer.provideMerge(NodeServices.layer),
  );
}

function seedRun(
  store: ProductStore["Service"],
  worktree: string,
  requiredChecks: ReadonlyArray<string> = ["git-status"],
  advisoryChecks: ReadonlyArray<string> = [],
): Effect.Effect<void, ProductStoreFailure> {
  return Effect.gen(function* () {
    yield* store.savePlan({
      planId: "plan-verify-1",
      objective: "add a feature",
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
          ...(requiredChecks.length > 0 ? { requiredChecks } : {}),
          ...(advisoryChecks.length > 0 ? { advisoryChecks } : {}),
        },
      ],
      approval: { state: "approved", approvedAt: NOW, approvedBy: "operator" },
      requestedPermissions: [],
      risks: [],
    });
    yield* store.saveRunState({
      runId: "plan-verify-1",
      planId: "plan-verify-1",
      stepId: "impl-0",
      planFingerprint: "fp",
      commandId: "cmd-verify-1",
      harnessSessionId: "thread-verify-1",
      projectId: "project-verify-1",
      worktreePath: worktree,
      providerInstanceId: "codex",
      providerModelId: "gpt-5-codex",
      message: "implement",
      state: "completed",
      createdAt: NOW,
      updatedAt: NOW,
      terminalAt: NOW,
    });
  });
}

/** A real check that exits nonzero: git refuses to resolve a ref that is absent. */
function failingCheck(worktree: string, checkId = "failing-check", required = true) {
  const definition = {
    checkId,
    command: ["git", "-C", worktree, "rev-parse", "--verify", "refs/heads/definitely-absent"],
    directory: worktree,
    timeoutMs: 30_000,
    environment: [],
    required,
  };
  return { ...definition, definitionHash: computeDefinitionHash(definition) };
}

function gitStatusCheck(worktree: string) {
  const definition = {
    checkId: "git-status",
    command: ["git", "-C", worktree, "status", "--porcelain"],
    directory: worktree,
    timeoutMs: 30_000,
    environment: [],
    required: true,
  };
  return { ...definition, definitionHash: computeDefinitionHash(definition) };
}

it.live("records evidence with a diff fingerprint and trusted-check results", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* Effect.promise(async () => {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-"));
        return dir;
      });
      const worktree = NodePath.join(root, "repo");
      NodeFS.mkdirSync(worktree, { recursive: true });
      initRepo(worktree);
      NodeFS.writeFileSync(NodePath.join(worktree, "README.md"), "v1\nchange\n", "utf8");

      const dbPath = NodePath.join(root, "state.sqlite");
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const verification = yield* Verification;
          yield* store.saveCheckDefinition(gitStatusCheck(worktree), NOW);
          yield* seedRun(store, worktree);

          const evidence = yield* verification.verifyRun({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(evidence.changedFiles.includes("README.md"), true);
          assert.match(evidence.diffFingerprint, /^[0-9a-f]{64}$/u);
          assert.equal(evidence.conflicts.length, 0);
          assert.equal(evidence.trustedCheckResults.length, 1);
          assert.equal(evidence.trustedCheckResults[0]!.checkId, "git-status");
          assert.equal(evidence.trustedCheckResults[0]!.status, "passed");
          assert.equal(evidence.trustedCheckResults[0]!.boundFingerprint, evidence.diffFingerprint);
          assert.equal(evidence.baseRef.length > 0, true);
        }),
        layer(dbPath),
      );
    }),
  ),
);

it.live("acceptance is blocked until evidence is current and required checks pass", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* Effect.promise(async () => {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-"));
        return dir;
      });
      const worktree = NodePath.join(root, "repo");
      NodeFS.mkdirSync(worktree, { recursive: true });
      initRepo(worktree);
      NodeFS.writeFileSync(NodePath.join(worktree, "README.md"), "v1\nchange\n", "utf8");
      const dbPath = NodePath.join(root, "state.sqlite");

      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const verification = yield* Verification;
          yield* store.saveCheckDefinition(gitStatusCheck(worktree), NOW);
          yield* seedRun(store, worktree);

          // No evidence yet → blocked.
          let gate = yield* verification.canAccept({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(gate.allowed, false);

          yield* verification.verifyRun({ runId: "plan-verify-1", stepId: "impl-0", now: NOW });
          gate = yield* verification.canAccept({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(gate.allowed, true);

          // A subsequent edit makes the evidence stale → blocked again.
          NodeFS.writeFileSync(NodePath.join(worktree, "README.md"), "v1\nchange\nmore\n", "utf8");
          gate = yield* verification.canAccept({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(gate.allowed, false);
          assert.equal(
            gate.reasons.some((reason) => reason.includes("stale")),
            true,
          );

          // Re-verify → current again.
          yield* verification.verifyRun({ runId: "plan-verify-1", stepId: "impl-0", now: NOW });
          gate = yield* verification.canAccept({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(gate.allowed, true);

          // An unresolved blocking review finding blocks acceptance.
          const finding: ReviewFinding = {
            id: "finding-1",
            severity: "blocking",
            summary: "needs rework",
            path: "README.md",
          };
          yield* store.appendReviewFinding("plan-verify-1", finding);
          gate = yield* verification.canAccept({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(gate.allowed, false);
          assert.equal(
            gate.reasons.some((reason) => reason.includes("blocking")),
            true,
          );

          // Linking the finding to a correction run unblocks acceptance again.
          yield* store.markFindingsCorrected("plan-verify-1", ["finding-1"], "plan-corr-1");
          gate = yield* verification.canAccept({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(gate.allowed, true);
        }),
        layer(dbPath),
      );
    }),
  ),
);

it.live("an unregistered required check id is never executed and blocks acceptance", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* Effect.promise(async () => {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-"));
        return dir;
      });
      const worktree = NodePath.join(root, "repo");
      NodeFS.mkdirSync(worktree, { recursive: true });
      initRepo(worktree);
      NodeFS.writeFileSync(NodePath.join(worktree, "README.md"), "v1\nchange\n", "utf8");
      const dbPath = NodePath.join(root, "state.sqlite");

      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const verification = yield* Verification;
          // The plan requires "unregistered-check", which has no stored definition.
          yield* seedRun(store, worktree, ["unregistered-check"]);
          const evidence = yield* verification.verifyRun({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(evidence.trustedCheckResults.length, 0);
          const gate = yield* verification.canAccept({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(gate.allowed, false);
          assert.equal(
            gate.reasons.some((reason) => reason.includes("unregistered-check")),
            true,
          );
        }),
        layer(dbPath),
      );
    }),
  ),
);

it.live("detects unresolved conflicts", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { worktree, dbPath } = yield* Effect.promise(async () => {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-"));
        const dir = NodePath.join(root, "repo");
        NodeFS.mkdirSync(dir, { recursive: true });
        initRepo(dir);
        // Create a merge conflict on the same file.
        runGit(dir, ["checkout", "-b", "other"]);
        NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "other\n", "utf8");
        runGit(dir, ["add", "."]);
        runGit(dir, ["commit", "-m", "other"]);
        runGit(dir, ["checkout", "main"]);
        NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "main\n", "utf8");
        runGit(dir, ["add", "."]);
        runGit(dir, ["commit", "-m", "main"]);
        const mergeConflict = (() => {
          try {
            runGit(dir, ["merge", "other"]);
            return false;
          } catch {
            return true;
          }
        })();
        if (!mergeConflict) {
          throw new Error("expected the merge to conflict");
        }
        return { worktree: dir, dbPath: NodePath.join(root, "state.sqlite") };
      });

      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const verification = yield* Verification;
          yield* store.saveCheckDefinition(gitStatusCheck(worktree), NOW);
          yield* seedRun(store, worktree);
          const evidence = yield* verification.verifyRun({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(evidence.conflicts.length > 0, true);
          const gate = yield* verification.canAccept({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(gate.allowed, false);
        }),
        layer(dbPath),
      );
    }),
  ),
);

it.live("per-file diff serves only files in the verified change set", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { worktree, dbPath } = yield* Effect.promise(async () => {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-diff-"));
        const dir = NodePath.join(root, "repo");
        NodeFS.mkdirSync(dir, { recursive: true });
        initRepo(dir);
        NodeFS.writeFileSync(
          NodePath.join(dir, "main.py"),
          "def add(a, b):\n    return a + b\n",
          "utf8",
        );
        return { worktree: dir, dbPath: NodePath.join(root, "state.sqlite") };
      });

      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const verification = yield* Verification;
          yield* store.saveCheckDefinition(gitStatusCheck(worktree), NOW);
          yield* seedRun(store, worktree);
          yield* verification.verifyRun({ runId: "plan-verify-1", stepId: "impl-0", now: NOW });
          const diff = yield* verification.perFileDiff("plan-verify-1", "impl-0", "main.py");
          assert.equal(diff.diff.includes("+def add"), true);
          // A client-supplied path outside the change set is refused.
          const escape = yield* Effect.exit(
            verification.perFileDiff("plan-verify-1", "impl-0", "../secrets.env"),
          );
          assert.equal(Exit.isFailure(escape), true);
        }),
        layer(dbPath),
      );
    }),
  ),
);

it.live("a reviewed marker resets when the patch changes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { worktree, dbPath } = yield* Effect.promise(async () => {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-review-"));
        const dir = NodePath.join(root, "repo");
        NodeFS.mkdirSync(dir, { recursive: true });
        initRepo(dir);
        NodeFS.writeFileSync(
          NodePath.join(dir, "main.py"),
          "def add(a, b):\n    return a + b\n",
          "utf8",
        );
        return { worktree: dir, dbPath: NodePath.join(root, "state.sqlite") };
      });

      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const verification = yield* Verification;
          yield* store.saveCheckDefinition(gitStatusCheck(worktree), NOW);
          yield* seedRun(store, worktree);
          yield* verification.verifyRun({ runId: "plan-verify-1", stepId: "impl-0", now: NOW });
          yield* verification.setFileReviewed("plan-verify-1", "impl-0", "main.py", true, NOW);
          let reviewed = yield* store.loadReviewedFiles("plan-verify-1");
          assert.equal(reviewed.length, 1);
          assert.equal(reviewed[0]!.filePath, "main.py");

          // Change the patch: the reviewed marker must reset on re-verification.
          NodeFS.writeFileSync(
            NodePath.join(worktree, "main.py"),
            "def add(a, b):\n    return a + b\n\ndef multiply(a, b):\n    return a * b\n",
            "utf8",
          );
          yield* verification.verifyRun({ runId: "plan-verify-1", stepId: "impl-0", now: NOW });
          reviewed = yield* store.loadReviewedFiles("plan-verify-1");
          assert.equal(reviewed.length, 0);

          // Mark reviewed again on the new patch; the marker now sticks.
          yield* verification.setFileReviewed("plan-verify-1", "impl-0", "main.py", true, NOW);
          reviewed = yield* store.loadReviewedFiles("plan-verify-1");
          assert.equal(reviewed.length, 1);

          // Unmarking removes it.
          yield* verification.setFileReviewed("plan-verify-1", "impl-0", "main.py", false, NOW);
          reviewed = yield* store.loadReviewedFiles("plan-verify-1");
          assert.equal(reviewed.length, 0);
        }),
        layer(dbPath),
      );
    }),
  ),
);

/**
 * The review surface and the acceptance gate must never disagree. A surface
 * that offers acceptance the gate would refuse is the product lying about
 * verified state, so both are computed from one reason set.
 */
const assertSurfaceAgreesWithGate = (verification: Verification["Service"]) =>
  Effect.gen(function* () {
    const detail = yield* verification.reviewDetail("plan-verify-1", "impl-0");
    const gate = yield* verification.canAccept({
      runId: "plan-verify-1",
      stepId: "impl-0",
      now: NOW,
    });
    assert.deepEqual(
      [...detail.mergeReadiness.reasons],
      [...gate.reasons],
      "the review surface and the acceptance gate must give the same reasons",
    );
    assert.equal(detail.mergeReadiness.ready, gate.allowed);
    return detail;
  });

it.live("the review surface never reports merge-ready while the gate would refuse", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { worktree, dbPath } = yield* Effect.promise(async () => {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-agree-"));
        const dir = NodePath.join(root, "repo");
        NodeFS.mkdirSync(dir, { recursive: true });
        initRepo(dir);
        NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "v1\nchange\n", "utf8");
        return { worktree: dir, dbPath: NodePath.join(root, "state.sqlite") };
      });

      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const verification = yield* Verification;
          yield* store.saveCheckDefinition(gitStatusCheck(worktree), NOW);
          yield* seedRun(store, worktree);
          yield* verification.verifyRun({ runId: "plan-verify-1", stepId: "impl-0", now: NOW });

          // Current evidence, required check passed → ready on both surfaces.
          let detail = yield* assertSurfaceAgreesWithGate(verification);
          assert.equal(detail.mergeReadiness.ready, true);
          assert.deepEqual([...detail.requiredCheckIds], ["git-status"]);

          // A later edit makes the evidence stale. The review surface must say
          // so rather than offering an acceptance the gate would refuse.
          NodeFS.writeFileSync(NodePath.join(worktree, "README.md"), "v1\nchange\nmore\n", "utf8");
          detail = yield* assertSurfaceAgreesWithGate(verification);
          assert.equal(detail.mergeReadiness.ready, false);
          assert.equal(
            detail.mergeReadiness.reasons.some((reason) => reason.includes("stale")),
            true,
          );
        }),
        layer(dbPath),
      );
    }),
  ),
);

it.live("a required check that never ran blocks the review surface, not just a failed one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { worktree, dbPath } = yield* Effect.promise(async () => {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-missing-"));
        const dir = NodePath.join(root, "repo");
        NodeFS.mkdirSync(dir, { recursive: true });
        initRepo(dir);
        NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "v1\nchange\n", "utf8");
        return { worktree: dir, dbPath: NodePath.join(root, "state.sqlite") };
      });

      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const verification = yield* Verification;
          // `never-ran` is required by the step but has no host-owned
          // definition, so verification produces no result for it.
          yield* store.saveCheckDefinition(gitStatusCheck(worktree), NOW);
          yield* seedRun(store, worktree, ["git-status", "never-ran"]);
          const evidence = yield* verification.verifyRun({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(
            evidence.trustedCheckResults.some((result) => result.status === "failed"),
            false,
            "no check result is marked failed; the requirement is simply unmet",
          );

          const detail = yield* assertSurfaceAgreesWithGate(verification);
          assert.equal(detail.mergeReadiness.ready, false);
          assert.equal(
            detail.mergeReadiness.reasons.some((reason) => reason.includes("never-ran")),
            true,
          );
          assert.deepEqual([...detail.requiredCheckIds], ["git-status", "never-ran"]);
        }),
        layer(dbPath),
      );
    }),
  ),
);

it.live("a required check that runs and fails blocks acceptance and names itself", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { worktree, dbPath } = yield* Effect.promise(async () => {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-failcheck-"));
        const dir = NodePath.join(root, "repo");
        NodeFS.mkdirSync(dir, { recursive: true });
        initRepo(dir);
        NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "v1\nchange\n", "utf8");
        return { worktree: dir, dbPath: NodePath.join(root, "state.sqlite") };
      });

      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const verification = yield* Verification;
          yield* store.saveCheckDefinition(gitStatusCheck(worktree), NOW);
          yield* store.saveCheckDefinition(failingCheck(worktree), NOW);
          yield* seedRun(store, worktree, ["git-status", "failing-check"]);

          const evidence = yield* verification.verifyRun({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });

          // The check really executed: a recorded nonzero exit, bound to this
          // evidence, not a synthesized failure.
          const failed = evidence.trustedCheckResults.find(
            (result) => result.checkId === "failing-check",
          );
          assert.equal(failed?.status, "failed");
          assert.equal(failed?.exitCode !== 0, true);
          assert.equal(failed?.boundFingerprint, evidence.diffFingerprint);
          assert.equal(
            evidence.trustedCheckResults.find((result) => result.checkId === "git-status")?.status,
            "passed",
          );

          const detail = yield* verification.reviewDetail("plan-verify-1", "impl-0");
          const gate = yield* verification.canAccept({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });
          assert.equal(detail.mergeReadiness.ready, false);
          assert.equal(gate.allowed, false);
          assert.deepEqual([...detail.mergeReadiness.reasons], [...gate.reasons]);
          assert.equal(
            detail.mergeReadiness.reasons.some((reason) => reason.includes("failing-check")),
            true,
            "the operator must be told which check failed",
          );
        }),
        layer(dbPath),
      );
    }),
  ),
);

it.live("an advisory check runs, is recorded as failed, and never blocks acceptance", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { worktree, dbPath } = yield* Effect.promise(async () => {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "verify-advisory-"));
        const dir = NodePath.join(root, "repo");
        NodeFS.mkdirSync(dir, { recursive: true });
        initRepo(dir);
        NodeFS.writeFileSync(NodePath.join(dir, "README.md"), ["v1", "change", ""].join("\n"));
        return { worktree: dir, dbPath: NodePath.join(root, "state.sqlite") };
      });

      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const verification = yield* Verification;
          yield* store.saveCheckDefinition(gitStatusCheck(worktree), NOW);
          yield* store.saveCheckDefinition(failingCheck(worktree, "advisory-check", false), NOW);
          yield* seedRun(store, worktree, ["git-status"], ["advisory-check"]);

          const evidence = yield* verification.verifyRun({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });

          // The advisory check really ran and really failed.
          const advisory = evidence.trustedCheckResults.find(
            (result) => result.checkId === "advisory-check",
          );
          assert.equal(advisory?.status, "failed");
          assert.equal(advisory?.boundFingerprint, evidence.diffFingerprint);

          const detail = yield* verification.reviewDetail("plan-verify-1", "impl-0");
          const gate = yield* verification.canAccept({
            runId: "plan-verify-1",
            stepId: "impl-0",
            now: NOW,
          });

          // Only the step's required contract gates acceptance, so a failing
          // advisory check is visible without blocking the operator.
          assert.deepEqual([...detail.requiredCheckIds], ["git-status"]);
          assert.equal(detail.mergeReadiness.ready, true);
          assert.equal(gate.allowed, true);
          assert.equal(
            detail.mergeReadiness.reasons.some((reason) => reason.includes("advisory-check")),
            false,
            "an advisory failure must not appear as a blocking reason",
          );
        }),
        layer(dbPath),
      );
    }),
  ),
);
