// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type {
  HumanAcceptance,
  PlanApproval,
  StructuredPlan,
  TrustedCheckConfig,
  VerificationEvidence,
} from "@review-workspace-next/product-domain";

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
