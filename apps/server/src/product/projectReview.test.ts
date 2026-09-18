/**
 * Project review service tests.
 *
 * Uses a real temporary Git repository with a real worktree, the durable
 * in-memory store, and the fake harness. Proves the project-first surface:
 * worktree discovery with live Git state, run/evidence/acceptance linkage,
 * attention items, and archive/restore (archive never deletes anything).
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Domain from "@review-workspace-next/product-domain";
import { Harness, makeFakeHarness, makeFakeHarnessState } from "@review-workspace-next/harness";
import {
  CANCEL_REQUESTED_EVENT_ID,
  CANCEL_REQUESTED_MESSAGE,
  ProductStore,
  ProductStoreLive,
} from "@review-workspace-next/product-store";

import { ProjectReview, ProjectReviewLive } from "./projectReview.ts";

const NOW = "2026-09-13T00:00:00.000Z";
const PROJECT_ID = "project-1";

function canonical(path: string): string {
  return path.replace(/[\\/]+/g, "/").replace(/\/+$/u, "");
}

function runGit(cwd: string, args: ReadonlyArray<string>): void {
  const result = NodeChildProcess.spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
}

function makeTempRepo(): { readonly root: string; readonly worktree: string } {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "prj-review-"));
  const ident = ["-c", "user.email=test@example.com", "-c", "user.name=test"];
  runGit(root, ["init", "-q", "-b", "main"]);
  NodeFS.writeFileSync(NodePath.join(root, "README.md"), "# repo\n", "utf8");
  runGit(root, ["add", "README.md"]);
  runGit(root, [...ident, "commit", "-q", "-m", "initial"]);
  const worktree = NodePath.join(root, "wt-impl");
  runGit(root, ["worktree", "add", "-q", "-b", "feature", worktree]);
  NodeFS.writeFileSync(NodePath.join(worktree, "main.py"), "def add(a, b): return a + b\n", "utf8");
  return { root, worktree };
}

const layer = (root: string) =>
  ProjectReviewLive.pipe(
    Layer.provideMerge(ProductStoreLive),
    Layer.provideMerge(
      Layer.succeed(
        Harness,
        makeFakeHarness(
          makeFakeHarnessState({
            catalogue: [
              {
                instanceId: "opencode",
                driver: "opencode",
                displayName: "OpenCode",
                enabled: true,
                installed: true,
                status: "ready",
                models: [{ slug: "m1", name: "M1", available: true }],
              },
            ],
            projects: new Map([[PROJECT_ID, { projectId: PROJECT_ID, workspaceRoot: root }]]),
          }),
        ),
      ),
    ),
    Layer.provideMerge(NodeSqliteClient.layerMemory()),
  );

function approvedPlan(
  root: string,
  worktree: string,
  opts?: { readonly planId?: string; readonly stepId?: string },
): { readonly plan: Domain.StructuredPlan; readonly approvalRecord: Domain.PlanApproval } {
  const target: Domain.ResolvedExecutionTarget = {
    providerInstanceId: "opencode",
    providerDriver: "opencode",
    providerModelId: "m1",
    displayModelName: "M1",
    agentProfile: "implementer",
    projectId: PROJECT_ID,
    worktreePolicy: { mode: "existing", worktreePath: worktree },
    sessionPolicy: { mode: "fresh", restartSafe: false },
  };
  const draft: Domain.StructuredPlan = {
    planId: opts?.planId ?? "plan-1",
    objective: "add a feature",
    createdAt: NOW,
    steps: [
      {
        id: opts?.stepId ?? "impl-0",
        objective: "implement the feature",
        roles: ["implementer"],
        target,
        dependencies: [],
        requestedPermissions: [],
        risks: [],
      },
    ],
    approval: { state: "draft" },
    requestedPermissions: [],
    risks: [],
  };
  const awaiting = Domain.requestApproval(draft);
  if (!awaiting.ok) throw new Error("expected approval request");
  const approved = Domain.approve(awaiting.plan, "operator", NOW);
  if (!approved.ok) throw new Error("expected approval");
  const fingerprint = Domain.computePlanFingerprint(approved.plan);
  return {
    plan: approved.plan,
    approvalRecord: { ...approved.plan.approval, planFingerprint: fingerprint },
  };
}

it.live("lists worktrees with live git state and links runs, evidence, and attention", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { root, worktree } = makeTempRepo();
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const review = yield* ProjectReview;
          const { plan, approvalRecord } = approvedPlan(root, worktree);
          yield* store.savePlan(plan);
          yield* store.saveApproval(plan.planId, approvalRecord, NOW);
          yield* store.saveRunState({
            runId: plan.planId,
            planId: plan.planId,
            stepId: "impl-0",
            planFingerprint: approvalRecord.planFingerprint!,
            commandId: "cmd-1",
            projectId: PROJECT_ID,
            harnessSessionId: "session-1",
            worktreePath: worktree,
            providerInstanceId: "opencode",
            providerModelId: "m1",
            message: "implement the feature",
            state: "completed",
            createdAt: NOW,
            updatedAt: NOW,
            terminalAt: NOW,
          });
          yield* store.recordDispatch({
            runId: plan.planId,
            stepId: "impl-0",
            planId: plan.planId,
            commandId: "cmd-1",
            threadId: "",
            worktreePath: worktree,
            providerInstanceId: "opencode",
            providerModelId: "m1",
            dispatchedAt: NOW,
            leaseId: "lease-1",
            leaseHeartbeatToken: "token-1",
            outcomeStatus: "completed",
          });
          yield* store.saveEvidence({
            evidenceId: "ev-1",
            runId: plan.planId,
            worktreePath: worktree,
            projectId: PROJECT_ID,
            baseRef: "main",
            currentRef: "working-tree",
            diffFingerprint: "0000000000000000000000000000000000000000000000000000000000000000",
            changedFiles: ["main.py"],
            conflicts: [],
            trustedCheckResults: [],
            reviewFindings: [],
            capturedAt: NOW,
          });

          const overview = yield* review.overview(PROJECT_ID);
          assert.equal(overview.worktrees.length, 2);
          const impl = overview.worktrees.find(
            (entry) => entry.worktreePath === canonical(worktree),
          );
          assert.ok(impl);
          assert.equal(impl.branch, "feature");
          assert.equal(impl.dirty, true);
          assert.equal(impl.dirtyCount >= 1, true);
          assert.equal(impl.archived, false);

          const runEntry = overview.runs.find((entry) => entry.runId === plan.planId);
          assert.ok(runEntry);
          assert.equal(runEntry.state, "completed");
          assert.equal(runEntry.evidenceStale, true);

          // The completed-but-unaccepted run is an attention item.
          assert.equal(
            overview.attention.some((entry) => entry.kind === "acceptance-blocked"),
            true,
          );
        }),
        layer(root),
      );
    }).pipe(Effect.orDie),
  ),
);

it.live("archive and restore are flags that never touch the worktree", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { root, worktree } = makeTempRepo();
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const review = yield* ProjectReview;
          const archived = yield* store.listArchivedWorktrees();
          assert.equal(archived.length, 0);

          yield* review.archiveWorktree(PROJECT_ID, worktree, NOW, "operator");
          const after = yield* review.overview(PROJECT_ID);
          const impl = after.worktrees.find((entry) => entry.worktreePath === canonical(worktree));
          assert.equal(impl?.archived, true);
          // The worktree still exists on disk and in git (archive never deletes).
          assert.equal(NodeFS.existsSync(NodePath.join(worktree, "main.py")), true);
          const list = yield* store.listArchivedWorktrees();
          assert.equal(list.length, 1);
          assert.equal(list[0]!.worktreePath, canonical(worktree));

          yield* review.restoreWorktree(PROJECT_ID, worktree);
          const restored = yield* review.overview(PROJECT_ID);
          const restoredEntry = restored.worktrees.find(
            (entry) => entry.worktreePath === canonical(worktree),
          );
          assert.equal(restoredEntry?.archived, false);
        }),
        layer(root),
      );
    }).pipe(Effect.orDie),
  ),
);

it.live("reports attention items for blocked and awaiting-approval runs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { root, worktree } = makeTempRepo();
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const review = yield* ProjectReview;
          const { plan, approvalRecord } = approvedPlan(root, worktree, {
            planId: "plan-blocked",
            stepId: "impl-0",
          });
          yield* store.savePlan(plan);
          yield* store.saveApproval(plan.planId, approvalRecord, NOW);
          yield* store.saveRunState({
            runId: plan.planId,
            planId: plan.planId,
            stepId: "impl-0",
            planFingerprint: approvalRecord.planFingerprint!,
            commandId: "cmd-1",
            projectId: PROJECT_ID,
            harnessSessionId: "session-1",
            worktreePath: worktree,
            providerInstanceId: "opencode",
            providerModelId: "m1",
            message: "implement the feature",
            state: "needs-recovery-decision",
            createdAt: NOW,
            updatedAt: NOW,
            errorDetail: "delivery cannot be proven",
          });

          const { plan: pendingPlan, approvalRecord: pendingApproval } = approvedPlan(
            root,
            worktree,
            {
              planId: "plan-pending",
              stepId: "impl-0",
            },
          );
          const draft = { ...pendingPlan, approval: { state: "awaiting-approval" } as const };
          yield* store.savePlan(draft);
          yield* store.saveApproval(pendingPlan.planId, pendingApproval, NOW);

          const overview = yield* review.overview(PROJECT_ID);
          assert.equal(
            overview.attention.some((entry) => entry.kind === "needs-recovery-decision"),
            true,
          );
          assert.equal(
            overview.attention.some((entry) => entry.kind === "awaiting-approval"),
            true,
          );
        }),
        layer(root),
      );
    }).pipe(Effect.orDie),
  ),
);

/**
 * A run whose provider stops reporting stays `running` — the product cannot
 * prove the agent stopped, so it must not claim otherwise. But silence with no
 * attention item leaves the operator no reason to look and no action to take,
 * which is how a stuck run becomes invisible.
 */
it.live("a run that has reported nothing for a long time is surfaced as stalled", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { root, worktree } = makeTempRepo();
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const review = yield* ProjectReview;

          const silent = DateTime.formatIso(
            DateTime.subtract(yield* DateTime.now, { minutes: 12 }),
          );
          const { plan, approvalRecord } = approvedPlan(root, worktree, {
            planId: "plan-stalled",
            stepId: "impl-0",
          });
          yield* store.savePlan(plan);
          yield* store.saveApproval(plan.planId, approvalRecord, NOW);
          yield* store.saveRunState({
            runId: plan.planId,
            planId: plan.planId,
            stepId: "impl-0",
            planFingerprint: approvalRecord.planFingerprint!,
            commandId: "cmd-stalled",
            projectId: PROJECT_ID,
            harnessSessionId: "session-stalled",
            worktreePath: worktree,
            providerInstanceId: "opencode",
            providerModelId: "m1",
            message: "implement the feature",
            state: "running",
            createdAt: silent,
            updatedAt: silent,
          });

          const overview = yield* review.overview(PROJECT_ID);
          const stalled = overview.attention.find((entry) => entry.kind === "stalled");

          assert.equal(stalled !== undefined, true, "a silent run must reach the operator");
          assert.equal(stalled?.planId, "plan-stalled");
          assert.equal(stalled?.stepId, "impl-0");
          assert.equal(stalled?.detail?.includes("12 minutes"), true);
          assert.equal(
            stalled?.detail?.includes("Cancel it"),
            true,
            "the operator needs an action, not just a notice",
          );

          // The run state itself stays honest: the product has not proven the
          // agent stopped, so it is still running.
          assert.equal(
            overview.runs.find((entry) => entry.planId === "plan-stalled")?.state,
            "running",
          );
        }),
        layer(root),
      );
    }),
  ),
);

it.live("a run that reported recently is not called stalled", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { root, worktree } = makeTempRepo();
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const review = yield* ProjectReview;

          const justNow = DateTime.formatIso(yield* DateTime.now);
          const { plan, approvalRecord } = approvedPlan(root, worktree, {
            planId: "plan-busy",
            stepId: "impl-0",
          });
          yield* store.savePlan(plan);
          yield* store.saveApproval(plan.planId, approvalRecord, NOW);
          yield* store.saveRunState({
            runId: plan.planId,
            planId: plan.planId,
            stepId: "impl-0",
            planFingerprint: approvalRecord.planFingerprint!,
            commandId: "cmd-busy",
            projectId: PROJECT_ID,
            harnessSessionId: "session-busy",
            worktreePath: worktree,
            providerInstanceId: "opencode",
            providerModelId: "m1",
            message: "implement the feature",
            state: "running",
            createdAt: justNow,
            updatedAt: justNow,
          });

          const overview = yield* review.overview(PROJECT_ID);
          assert.equal(
            overview.attention.some((entry) => entry.kind === "stalled"),
            false,
            "an active run must not be reported as stalled",
          );
        }),
        layer(root),
      );
    }),
  ),
);

/**
 * Cancelling asks the provider to interrupt and waits for it to say so. A
 * provider that never answers leaves the run non-terminal on purpose — the
 * product cannot prove the agent stopped — but the operator must not be left
 * thinking their cancel worked, because the run still holds the worktree's
 * write lease and blocks every later run on it.
 */
it.live("an unacknowledged cancellation is reported differently from plain silence", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { root, worktree } = makeTempRepo();
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const review = yield* ProjectReview;

          const silent = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { minutes: 9 }));
          const { plan, approvalRecord } = approvedPlan(root, worktree, {
            planId: "plan-cancel-ignored",
            stepId: "impl-0",
          });
          yield* store.savePlan(plan);
          yield* store.saveApproval(plan.planId, approvalRecord, NOW);
          yield* store.saveRunState({
            runId: plan.planId,
            planId: plan.planId,
            stepId: "impl-0",
            planFingerprint: approvalRecord.planFingerprint!,
            commandId: "cmd-cancel",
            projectId: PROJECT_ID,
            harnessSessionId: "session-cancel",
            worktreePath: worktree,
            providerInstanceId: "opencode",
            providerModelId: "m1",
            message: "implement the feature",
            state: "running",
            createdAt: silent,
            updatedAt: silent,
          });

          // Before the operator cancels: plain silence.
          const before = yield* review.overview(PROJECT_ID);
          const beforeItem = before.attention.find((entry) => entry.kind === "stalled");
          assert.equal(beforeItem?.detail?.includes("Cancel it"), true);
          assert.equal(beforeItem?.detail?.includes("write lease"), false);

          // The operator's cancellation request, recorded durably.
          yield* store.saveRunEvent(plan.planId, {
            kind: "warning",
            id: `${CANCEL_REQUESTED_EVENT_ID}:${plan.planId}:impl-0`,
            at: silent,
            sessionId: "session-cancel",
            message: CANCEL_REQUESTED_MESSAGE,
          });

          const after = yield* review.overview(PROJECT_ID);
          const afterItem = after.attention.find((entry) => entry.kind === "stalled");
          assert.equal(afterItem?.detail?.includes("not acknowledged"), true);
          assert.equal(
            afterItem?.detail?.includes("write lease"),
            true,
            "the operator needs to know the worktree stays blocked",
          );
        }),
        layer(root),
      );
    }),
  ),
);
