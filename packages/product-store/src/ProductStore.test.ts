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

import type {
  BrowserCheckEvidence,
  BrowserCheckRecipe,
  FrameworkDefinition,
  HumanAcceptance,
  PlanApproval,
  ReviewFinding,
  StructuredPlan,
  TrustedCheckConfig,
  VerificationEvidence,
} from "@review-workspace-next/product-domain";
import { canonicalPath, browserRecipeFingerprint } from "@review-workspace-next/product-domain";

import { ProductStore } from "./ProductStore.ts";
import { ProductStoreLive } from "./ProductStoreLive.ts";

const NOW = "2026-09-08T00:00:00.000Z";

function approvedPlan(planId = "plan-1"): StructuredPlan {
  const approval: PlanApproval = { state: "approved", approvedAt: NOW, approvedBy: "operator" };
  return {
    planId,
    objective: "add a small feature",
    createdAt: NOW,
    steps: [
      {
        id: "impl-0",
        objective: "implement: add a small feature",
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
    approval,
    requestedPermissions: [{ permission: "worktree-write", justification: "implementers edit" }],
    risks: [],
  };
}

function checkDefinition(checkId = "git-status"): TrustedCheckConfig {
  return {
    checkId,
    command: ["git", "-C", "C:/repo", "status", "--porcelain"],
    directory: "C:/repo",
    timeoutMs: 30_000,
    environment: ["PATH"],
    required: true,
    definitionHash: "def-hash-1",
  };
}

function evidence(runId = "run-1"): VerificationEvidence {
  return {
    evidenceId: `ev-${runId}`,
    runId,
    providerInstanceId: "codex",
    providerModelId: "gpt-5-codex",
    projectId: "project-1",
    worktreePath: "C:/repo/worktree",
    baseRef: "main",
    currentRef: "HEAD",
    diffFingerprint: "a".repeat(64),
    changedFiles: ["README.md"],
    conflicts: [],
    trustedCheckResults: [],
    reviewFindings: [],
    capturedAt: NOW,
  };
}

function acceptance(runId = "run-1"): HumanAcceptance {
  return { runId, accepted: true, decidedAt: NOW, decidedBy: "operator", planId: runId };
}

const withFileStore = <A, E>(
  use: (dbPath: string) => Effect.Effect<A, E>,
): Effect.Effect<A, E | never> =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "product-store-"));
      const dbPath = NodePath.join(dir, "state.sqlite");
      return yield* use(dbPath);
    }),
  );

it.layer(ProductStoreLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory())))(
  "ProductStore",
  (it) => {
    it.effect("persists a plan with its approval state and reloads it", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.savePlan(approvedPlan());
        const loaded = yield* store.loadPlan("plan-1");
        assert.equal(Option.isSome(loaded), true);
        if (Option.isSome(loaded)) {
          assert.equal(loaded.value.approval.state, "approved");
          assert.equal(loaded.value.steps[0]?.target.providerModelId, "gpt-5-codex");
        }
      }),
    );

    it.effect("persists and reloads check definitions", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.saveCheckDefinition(checkDefinition(), NOW);
        const loaded = yield* store.loadCheckDefinition("git-status");
        assert.equal(Option.isSome(loaded), true);
        if (Option.isSome(loaded)) {
          assert.equal(loaded.value.command[0], "git");
          assert.equal(loaded.value.definitionHash, "def-hash-1");
        }
        const all = yield* store.listCheckDefinitions();
        assert.equal(all.length, 1);
      }),
    );

    it.effect("framework versions are immutable and the latest is listed", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const v1: FrameworkDefinition = {
          frameworkId: "framework-1",
          version: 1,
          name: "Framework 1",
          roles: {
            planner: {
              selector: { kind: "exact", providerInstanceId: "codex", providerModelId: "sol" },
            },
            prompter: {
              selector: { kind: "exact", providerInstanceId: "codex", providerModelId: "mini" },
            },
            implementers: [
              {
                selector: { kind: "exact", providerInstanceId: "codex", providerModelId: "terra" },
              },
            ],
            reviewer: {
              selector: {
                kind: "exact",
                providerInstanceId: "claudeAgent",
                providerModelId: "opus",
              },
            },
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
        yield* store.putFramework(v1);
        const loaded = yield* store.getFramework("framework-1", 1);
        assert.equal(Option.isSome(loaded), true);
        if (Option.isSome(loaded)) {
          const selector = loaded.value.roles.reviewer.selector;
          if (selector.kind === "exact") {
            assert.equal(selector.providerModelId, "opus");
          }
        }

        // Editing writes a new version; the old version stays readable.
        const v2 = { ...v1, version: 2, name: "Framework 1 v2" };
        yield* store.putFramework(v2);
        const v2Loaded = yield* store.getFramework("framework-1", 2);
        assert.equal(Option.isSome(v2Loaded), true);
        const v1Again = yield* store.getFramework("framework-1", 1);
        assert.equal(Option.isSome(v1Again), true);
        if (Option.isSome(v1Again)) assert.equal(v1Again.value.name, "Framework 1");

        // Re-writing an existing version is refused (the unique key collides).
        const outcome = yield* Effect.exit(store.putFramework(v1));
        assert.equal(Exit.isFailure(outcome), true);

        const latest = yield* store.listFrameworks();
        assert.equal(latest.length, 1);
        assert.equal(latest[0]?.version, 2);
        const versions = yield* store.listFrameworkVersions("framework-1");
        assert.equal(versions.length, 2);
      }),
    );

    it.effect("an approved plan cannot be overwritten by a different revision", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const plan = approvedPlan("plan-immutable");
        yield* store.savePlan(plan);
        const mutated = {
          ...plan,
          objective: "a different objective after approval",
        } satisfies StructuredPlan;
        const outcome = yield* Effect.exit(store.savePlan(mutated));
        assert.equal(Exit.isFailure(outcome), true);
        // The stored plan is unchanged.
        const loaded = yield* store.loadPlan("plan-immutable");
        assert.equal(Option.isSome(loaded), true);
        if (Option.isSome(loaded)) {
          assert.equal(loaded.value.objective, "add a small feature");
          assert.equal(loaded.value.approval.state, "approved");
        }
        // Re-saving the identical approved plan is idempotent.
        const replay = yield* Effect.exit(store.savePlan(plan));
        assert.equal(Exit.isSuccess(replay), true);
      }),
    );

    it.effect("plan summaries expose the objective for the coordinator context", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.savePlan(approvedPlan("plan-summary-1"));
        yield* store.savePlan(approvedPlan("plan-summary-2"));
        const summaries = yield* store.listPlanSummaries();
        const mine = summaries.filter(
          (summary) => summary.includes("plan-summary-1") || summary.includes("plan-summary-2"),
        );
        assert.equal(mine.length, 2);
        assert.equal(
          mine.every((summary) => summary.includes("add a small feature")),
          true,
        );
        assert.equal(
          mine.every((summary) => summary.includes("approved")),
          true,
        );
      }),
    );

    it.effect("linking findings to a correction run unblocks them", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.saveEvidence(evidence("run-corr"));
        const finding: ReviewFinding = {
          id: "finding-corr-1",
          severity: "blocking",
          summary: "needs rework",
          path: "README.md",
        };
        yield* store.appendReviewFinding("run-corr", finding);
        let rows = yield* store.loadEvidenceByRun("run-corr");
        assert.equal(rows.at(-1)?.reviewFindings.length, 1);
        assert.equal(rows.at(-1)?.reviewFindings[0]?.correctionRunId, undefined);

        yield* store.markFindingsCorrected("run-corr", ["finding-corr-1"], "plan-corr-1");
        rows = yield* store.loadEvidenceByRun("run-corr");
        assert.equal(rows.at(-1)?.reviewFindings[0]?.correctionRunId, "plan-corr-1");
        // Other findings are untouched.
        const advisory: ReviewFinding = {
          id: "finding-corr-2",
          severity: "note",
          summary: "style suggestion",
          path: "README.md",
        };
        yield* store.appendReviewFinding("run-corr", advisory);
        yield* store.markFindingsCorrected("run-corr", ["finding-corr-1"], "plan-corr-2");
        rows = yield* store.loadEvidenceByRun("run-corr");
        const findings = rows.at(-1)!.reviewFindings;
        assert.equal(
          findings.find((entry) => entry.id === "finding-corr-1")?.correctionRunId,
          "plan-corr-2",
        );
        assert.equal(
          findings.find((entry) => entry.id === "finding-corr-2")?.correctionRunId,
          undefined,
        );
      }),
    );

    it.effect("persists and reloads evidence and acceptances", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.saveEvidence(evidence());
        yield* store.saveAcceptance(acceptance());
        const evidenceRows = yield* store.loadEvidenceByRun("run-1");
        assert.equal(evidenceRows.length, 1);
        assert.equal(evidenceRows[0]?.diffFingerprint, "a".repeat(64));
        const acceptanceRow = yield* store.loadAcceptance("run-1");
        assert.equal(Option.isSome(acceptanceRow), true);
        if (Option.isSome(acceptanceRow)) assert.equal(acceptanceRow.value.accepted, true);
      }),
    );

    it.effect("latest evidence is the most recent capture even when captured_at ties", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        // Two captures with identical captured_at but different fingerprints. The
        // fingerprint slice is part of the evidence id, so ordering must follow
        // insertion order (rowid), never the evidence id.
        const first = {
          ...evidence("run-ev-order"),
          evidenceId: "ev-run-ev-order-z",
          diffFingerprint: "a".repeat(64),
        };
        const second = {
          ...evidence("run-ev-order"),
          evidenceId: "ev-run-ev-order-a",
          diffFingerprint: "b".repeat(64),
        };
        yield* store.saveEvidence(first);
        yield* store.saveEvidence(second);
        const rows = yield* store.loadEvidenceByRun("run-ev-order");
        assert.equal(rows.length, 2);
        assert.equal(rows[0]?.diffFingerprint, "a".repeat(64));
        assert.equal(rows[1]?.diffFingerprint, "b".repeat(64));
        assert.equal(rows.at(-1)?.diffFingerprint, "b".repeat(64));
      }),
    );

    it.effect("persists a separate approval decision distinct from the plan", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.saveApproval("plan-1", { state: "awaiting-approval" }, NOW);
        const loaded = yield* store.loadApproval("plan-1");
        assert.equal(Option.isSome(loaded), true);
        if (Option.isSome(loaded)) assert.equal(loaded.value.state, "awaiting-approval");
      }),
    );

    it.effect("holds one writer lease per canonical worktree path", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const first = yield* store.acquireWriter("C:/repo/worktree", "run-1", NOW);
        assert.equal(first.ok, true);
        if (!first.ok) throw new Error("expected writer lease");
        const second = yield* store.acquireWriter("C:\\repo\\worktree", "run-2", NOW);
        assert.equal(second.ok, false);
        if (!second.ok && second.error.kind === "writer-held") {
          assert.equal(second.error.worktreePath, "C:/repo/worktree");
        }
        const held = yield* store.isWriterHeld("C:/repo/worktree");
        assert.equal(held, true);
        const released = yield* store.release(first.lease.leaseId, first.lease.heartbeatToken, NOW);
        assert.equal(released.ok, true);
        const heldAfter = yield* store.isWriterHeld("C:/repo/worktree");
        assert.equal(heldAfter, false);
      }),
    );

    it.effect("records a dispatch and refuses a second command for the same run/step", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.recordDispatch({
          runId: "run-dispatch-1",
          stepId: "impl-0",
          planId: "plan-1",
          commandId: "cmd-1",
          threadId: "thread-1",
          worktreePath: "C:/repo/worktree",
          providerInstanceId: "codex",
          providerModelId: "gpt-5-codex",
          dispatchedAt: NOW,
          leaseId: "lease-1",
          leaseHeartbeatToken: "token-1",
          outcomeStatus: null,
        });
        const existing = yield* store.getDispatch("run-dispatch-1", "impl-0");
        assert.equal(Option.isSome(existing), true);
        if (Option.isSome(existing)) assert.equal(existing.value.commandId, "cmd-1");
        // The primary key refuses a second dispatch record for the same run/step.
        const outcome = yield* Effect.exit(
          store.recordDispatch({
            runId: "run-dispatch-1",
            stepId: "impl-0",
            planId: "plan-1",
            commandId: "cmd-2",
            threadId: "thread-1",
            worktreePath: "C:/repo/worktree",
            providerInstanceId: "codex",
            providerModelId: "gpt-5-codex",
            dispatchedAt: NOW,
            leaseId: "lease-2",
            leaseHeartbeatToken: "token-2",
            outcomeStatus: null,
          }),
        );
        assert.equal(outcome._tag, "Failure");
      }),
    );

    it.effect("marks a dispatch outcome and lists in-flight dispatches", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.recordDispatch({
          runId: "run-dispatch-2",
          stepId: "impl-0",
          planId: "plan-1",
          commandId: "cmd-1",
          threadId: "thread-1",
          worktreePath: "C:/repo/worktree",
          providerInstanceId: "codex",
          providerModelId: "gpt-5-codex",
          dispatchedAt: NOW,
          leaseId: "lease-1",
          leaseHeartbeatToken: "token-1",
          outcomeStatus: null,
        });
        const inFlight = yield* store.listInFlightDispatches();
        assert.equal(
          inFlight.some((dispatch) => dispatch.runId === "run-dispatch-2"),
          true,
        );
        yield* store.markDispatchOutcome("run-dispatch-2", "impl-0", "completed", NOW);
        const after = yield* store.listInFlightDispatches();
        assert.equal(
          after.some((dispatch) => dispatch.runId === "run-dispatch-2"),
          false,
        );
      }),
    );
  },
);

it.effect("replays stored state from a fresh store instance on the same file", () =>
  withFileStore((dbPath) =>
    Effect.gen(function* () {
      const layerA = ProductStoreLive.pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );
      const layerB = ProductStoreLive.pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );

      yield* Effect.scoped(
        Effect.provide(
          Effect.gen(function* () {
            const store = yield* ProductStore;
            yield* store.savePlan(approvedPlan());
            yield* store.saveApproval("plan-1", approvedPlan().approval, NOW);
            yield* store.saveEvidence(evidence());
            yield* store.saveAcceptance(acceptance());
            yield* store.saveCheckDefinition(checkDefinition(), NOW);
            const acquired = yield* store.acquireWriter("C:/repo/worktree", "run-1", NOW);
            assert.equal(acquired.ok, true);
            if (!acquired.ok) throw new Error("expected writer lease");
          }),
          layerA,
        ),
      );

      yield* Effect.scoped(
        Effect.provide(
          Effect.gen(function* () {
            const store = yield* ProductStore;
            // The plan survived the restart, still approved.
            const plan = yield* store.loadPlan("plan-1");
            assert.equal(Option.isSome(plan), true);
            if (Option.isSome(plan)) assert.equal(plan.value.approval.state, "approved");
            // The approval decision survived.
            const approval = yield* store.loadApproval("plan-1");
            assert.equal(Option.isSome(approval), true);
            // Evidence, acceptance, and check definitions survived.
            const evidenceRows = yield* store.loadEvidenceByRun("run-1");
            assert.equal(evidenceRows.length, 1);
            const acceptanceRow = yield* store.loadAcceptance("run-1");
            assert.equal(Option.isSome(acceptanceRow), true);
            const checks = yield* store.listCheckDefinitions();
            assert.equal(checks.length, 1);
            // The durable writer lease survived the restart.
            const held = yield* store.isWriterHeld("C:/repo/worktree");
            assert.equal(held, true);
            const active = yield* store.loadActiveLeases();
            assert.equal(active.length, 1);
          }),
          layerB,
        ),
      );
    }),
  ),
);

it.effect("two writers contending for one canonical worktree yield one typed writer-held", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "product-lease-"));
      const dbPath = NodePath.join(dir, "state.sqlite");
      const layerA = ProductStoreLive.pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );
      const layerB = ProductStoreLive.pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );

      const acquireA = Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          return yield* store.acquireWriter("C:/repo/worktree", "writer-a", NOW);
        }),
        layerA,
      );
      const acquireB = Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          return yield* store.acquireWriter("C:/repo/worktree", "writer-b", NOW);
        }),
        layerB,
      );

      const [resultA, resultB] = yield* Effect.all([acquireA, acquireB], {
        concurrency: "unbounded",
      });
      const results = [resultA, resultB];
      assert.equal(results.filter((result) => result.ok === true).length, 1);
      const writerHeld = results.filter(
        (
          result,
        ): result is {
          ok: false;
          error: { kind: "writer-held"; worktreePath: string; holderId: string };
        } => result.ok === false && result.error.kind === "writer-held",
      );
      assert.equal(writerHeld.length, 1);
      assert.equal(writerHeld[0]?.error.worktreePath, canonicalPath("C:/repo/worktree"));
    }),
  ),
);

it.layer(ProductStoreLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory())))(
  "ProductStore browser checks",
  (it) => {
    it.effect("persists a recipe and its evidence, keyed by diff fingerprint", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const recipe: BrowserCheckRecipe = {
          recipeId: "recipe-1",
          runId: "plan-1",
          stepId: "impl-0",
          name: "Save shows Saved",
          worktreePath: "C:/repo/wt",
          start: { kind: "environment-port", port: 5173 },
          viewport: { width: 1280, height: 800 },
          actions: [{ kind: "click", locator: { kind: "role", role: "button", name: "Save" } }],
          assertions: [
            { kind: "text", locator: { kind: "testId", testId: "status" }, contains: "Saved" },
          ],
          screenshotPolicy: "on-failure",
        };
        yield* store.saveBrowserRecipe({
          recipeId: recipe.recipeId,
          runId: recipe.runId,
          stepId: recipe.stepId,
          name: recipe.name,
          recipe,
          recipeFingerprint: browserRecipeFingerprint(recipe),
          createdAt: NOW,
        });
        const evidence: BrowserCheckEvidence = {
          recipeId: recipe.recipeId,
          runId: recipe.runId,
          stepId: recipe.stepId,
          result: "passed",
          diffFingerprint: "fp-1",
          browserVersion: "chromium-140",
          capturedAt: NOW,
          artifacts: ["artifacts/shot.png"],
        };
        yield* store.saveBrowserEvidence({
          evidenceId: "bce-recipe-1-fp-1",
          recipeId: recipe.recipeId,
          runId: recipe.runId,
          stepId: recipe.stepId,
          evidence,
          result: "passed",
          diffFingerprint: "fp-1",
          capturedAt: NOW,
        });

        const recipes = yield* store.listBrowserRecipes("plan-1", "impl-0");
        assert.equal(recipes.length, 1);
        assert.equal(recipes[0]?.name, "Save shows Saved");
        assert.equal(recipes[0]?.recipe.assertions.length, 1);
        const loaded = yield* store.loadBrowserRecipe("recipe-1");
        assert.equal(Option.isSome(loaded), true);
        if (Option.isSome(loaded)) assert.equal(loaded.value.recipeId, "recipe-1");

        const rows = yield* store.listBrowserEvidence("plan-1", "impl-0");
        assert.equal(rows.length, 1);
        assert.equal(rows[0]?.result, "passed");
        assert.equal(rows[0]?.diffFingerprint, "fp-1");
        assert.equal(rows[0]?.evidence.artifacts[0], "artifacts/shot.png");
      }),
    );
  },
);

it.layer(ProductStoreLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory())))(
  "ProductStore route ledger",
  (it) => {
    it.effect("records a route proposal and attaches its outcome", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.appendRouteRecord({
          recordId: "route-1",
          taskType: "quick-edit",
          decisionKind: "routed",
          frameworkId: "framework-manual",
          presetId: "manual-parity",
          reason: "deterministic route for quick-edit",
          createdAt: NOW,
        });
        yield* store.recordRouteOutcome("route-1", "accepted", {
          agentCalls: 2,
          tokens: 1234,
          latencyMs: 500,
        });
        const records = yield* store.listRouteRecords(10);
        assert.equal(records.length, 1);
        assert.equal(records[0]?.recordId, "route-1");
        assert.equal(records[0]?.decisionKind, "routed");
        assert.equal(records[0]?.frameworkId, "framework-manual");
        assert.equal(records[0]?.outcome, "accepted");
        assert.equal(records[0]?.agentCalls, 2);
        assert.equal(records[0]?.tokens, 1234);
        assert.equal(records[0]?.latencyMs, 500);
      }),
    );

    it.effect("a provisional outcome never overwrites an existing one", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        yield* store.appendRouteRecord({
          recordId: "route-2",
          taskType: "quick-edit",
          decisionKind: "routed",
          reason: "deterministic route for quick-edit",
          createdAt: NOW,
        });
        // A failed run records a provisional outcome...
        yield* store.recordRouteOutcomeIfUnset("route-2", "failed", { agentCalls: 1 });
        let records = yield* store.listRouteRecords(10);
        let record = records.find((entry) => entry.recordId === "route-2");
        assert.equal(record?.outcome, "failed");

        // ...which a later acceptance overwrites, and a second provisional
        // write cannot undo.
        yield* store.recordRouteOutcome("route-2", "accepted", { agentCalls: 2 });
        yield* store.recordRouteOutcomeIfUnset("route-2", "cancelled", { agentCalls: 9 });
        records = yield* store.listRouteRecords(10);
        record = records.find((entry) => entry.recordId === "route-2");
        assert.equal(record?.outcome, "accepted");
        assert.equal(record?.agentCalls, 2);
      }),
    );
  },
);

it.layer(ProductStoreLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory())))(
  "ProductStore execution budget",
  (it) => {
    it.effect("records an override and lifts an already-reached ceiling", () =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const plan = approvedPlan();
        // A plan with a ceiling of one call and nothing dispatched is not yet over.
        yield* store.savePlan({ ...plan, planId: "plan-budget", budget: { maxAgentCalls: 1 } });
        let status = yield* store.evaluatePlanBudget("plan-budget");
        assert.equal(status.exceeded, false);

        // A ceiling of zero is already reached; the ceiling is enforced.
        yield* store.savePlan({ ...plan, planId: "plan-zero", budget: { maxAgentCalls: 0 } });
        status = yield* store.evaluatePlanBudget("plan-zero");
        assert.equal(status.exceeded, true);
        assert.equal(status.reasons.length, 1);

        // The operator's override lifts it, and is durable.
        yield* store.saveBudgetOverride("plan-zero", NOW, "accepted the extra call", "operator");
        status = yield* store.evaluatePlanBudget("plan-zero");
        assert.equal(status.exceeded, false);
        const override = yield* store.loadBudgetOverride("plan-zero");
        assert.equal(Option.isSome(override), true);
        if (Option.isSome(override)) {
          assert.equal(override.value.reason, "accepted the extra call");
          assert.equal(override.value.grantedBy, "operator");
        }
      }),
    );
  },
);
