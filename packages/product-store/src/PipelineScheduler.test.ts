/**
 * PipelineScheduler behavioral tests.
 *
 * An approved multi-step plan runs as one pipeline: dependency-free steps are
 * dispatched together, dependents wait for their prerequisites, independent
 * steps run concurrently in separate worktrees, a failed dependency blocks
 * downstream dispatch, and a restart neither loses nor repeats a step. The
 * scheduler never creates human acceptance, and cancellation stops the
 * pipeline without claiming rollback.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Domain from "@review-workspace-next/product-domain";
import {
  Harness,
  makeFakeHarness,
  makeFakeHarnessState,
  type FakeHarnessState,
} from "@review-workspace-next/harness";
import {
  PipelineScheduler,
  PipelineSchedulerLive,
  ProductRun,
  ProductRunLive,
  ProductStore,
  ProductStoreLive,
  stepCommandId,
  type PipelineStatus,
} from "./index.ts";

const NOW = "2026-09-11T00:00:00.000Z";
const PROJECT_ID = "project-1";
const PROJECT_ROOT = "C:/repo";

const CATALOGUE: Domain.ModelCatalogue = [
  {
    instanceId: "fictional-orbit",
    driver: "orbit",
    displayName: "Orbit",
    enabled: true,
    installed: true,
    status: "ready",
    capabilities: ["reasoning", "session-resume", "question", "permission-request"],
    models: [
      {
        slug: "orbit-nova-9",
        name: "Nova 9",
        aliases: ["astra"],
        available: true,
        supportedReasoningSettings: ["minimal", "high"],
      },
    ],
  },
];

interface StepSpec {
  readonly id: string;
  readonly dependencies?: ReadonlyArray<string>;
  readonly worktree?: string;
  readonly isolated?: boolean;
}

function makeState(): FakeHarnessState {
  return makeFakeHarnessState({
    catalogue: CATALOGUE,
    projects: new Map([[PROJECT_ID, { projectId: PROJECT_ID, workspaceRoot: PROJECT_ROOT }]]),
  });
}

function approvedPlan(
  planId: string,
  steps: ReadonlyArray<StepSpec>,
): { readonly plan: Domain.StructuredPlan; readonly approvalRecord: Domain.PlanApproval } {
  const draft: Domain.StructuredPlan = {
    planId,
    objective: "run a multi-step pipeline",
    createdAt: NOW,
    steps: steps.map((spec) => ({
      id: spec.id,
      objective: `step ${spec.id}`,
      roles: ["implementer"],
      target: {
        providerInstanceId: "fictional-orbit",
        providerDriver: "orbit",
        providerModelId: "orbit-nova-9",
        displayModelName: "Nova 9",
        agentProfile: "implementer",
        projectId: PROJECT_ID,
        worktreePolicy: spec.isolated
          ? { mode: "create-isolated" }
          : { mode: "existing", worktreePath: spec.worktree ?? `C:/repo/wt-${spec.id}` },
        sessionPolicy: { mode: "fresh", restartSafe: false },
      },
      dependencies: spec.dependencies ?? [],
      requestedPermissions: [],
      risks: [],
    })),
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

function seedApproved(
  store: ProductStore["Service"],
  planId: string,
  steps: ReadonlyArray<StepSpec>,
): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const { plan, approvalRecord } = approvedPlan(planId, steps);
    yield* store.savePlan(plan).pipe(Effect.orDie);
    yield* store.saveApproval(plan.planId, approvalRecord, NOW).pipe(Effect.orDie);
  });
}

function schedulerLayer(state: FakeHarnessState) {
  return PipelineSchedulerLive.pipe(
    Layer.provideMerge(ProductRunLive),
    Layer.provideMerge(ProductStoreLive),
    Layer.provideMerge(Layer.succeed(Harness, makeFakeHarness(state))),
    Layer.provideMerge(NodeSqliteClient.layerMemory()),
  );
}

function withScheduler<A, E>(
  build: (
    state: FakeHarnessState,
  ) => Effect.Effect<A, E, PipelineScheduler | ProductStore | ProductRun>,
): Effect.Effect<A, never> {
  return Effect.gen(function* () {
    const state = makeState();
    return yield* build(state).pipe(Effect.provide(schedulerLayer(state)), Effect.orDie);
  });
}

function stepStatus(status: PipelineStatus, stepId: string) {
  const step = status.steps.find((candidate) => candidate.stepId === stepId);
  if (!step) throw new Error(`missing step ${stepId}`);
  return step;
}

function completeStep(
  store: ProductStore["Service"],
  run: ProductRun["Service"],
  state: FakeHarnessState,
  planId: string,
  stepId: string,
): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const loaded = yield* store.loadRunState(planId, stepId).pipe(Effect.orDie);
    if (Option.isSome(loaded) && loaded.value.harnessSessionId) {
      const session = state.sessions.get(loaded.value.harnessSessionId);
      if (session) {
        session.latestTurn = { state: "completed", turnId: `turn-${stepId}`, at: NOW };
      }
    }
    yield* run
      .refreshRun({ runId: planId, stepId, now: NOW })
      .pipe(Effect.catch(() => Effect.void));
  });
}

function failStep(
  store: ProductStore["Service"],
  run: ProductRun["Service"],
  state: FakeHarnessState,
  planId: string,
  stepId: string,
): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const loaded = yield* store.loadRunState(planId, stepId).pipe(Effect.orDie);
    if (Option.isSome(loaded) && loaded.value.harnessSessionId) {
      const session = state.sessions.get(loaded.value.harnessSessionId);
      if (session) {
        session.latestTurn = { state: "failed", turnId: `turn-${stepId}`, at: NOW, error: "boom" };
      }
    }
    yield* run
      .refreshRun({ runId: planId, stepId, now: NOW })
      .pipe(Effect.catch(() => Effect.void));
  });
}

it.effect(
  "one approval dispatches two independent implementers concurrently into separate worktrees",
  () =>
    withScheduler((state) =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const scheduler = yield* PipelineScheduler;
        yield* seedApproved(store, "plan-fanout", [
          { id: "impl-a", isolated: true },
          { id: "impl-b", isolated: true },
        ]);

        const status = yield* scheduler.startPipeline("plan-fanout", NOW);
        assert.equal(status.state, "running");
        assert.equal(stepStatus(status, "impl-a").state, "in-flight");
        assert.equal(stepStatus(status, "impl-b").state, "in-flight");
        assert.equal(state.calls.createSession.length, 2);
        assert.equal(state.calls.createWorktree.length, 2);
        const paths = new Set(state.calls.createWorktree.map((call) => call.path));
        assert.equal(paths.size, 2);
        assert.equal(state.calls.sendMessage.length, 2);
      }),
    ),
);

it.effect("two writers targeting one canonical worktree are rejected before dispatch", () =>
  withScheduler((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const scheduler = yield* PipelineScheduler;
      yield* seedApproved(store, "plan-writers", [
        { id: "impl-a", worktree: "C:/repo/wt-shared" },
        { id: "impl-b", worktree: "C:/repo/wt-shared" },
      ]);

      const status = yield* scheduler.startPipeline("plan-writers", NOW);
      assert.equal(status.state, "failed");
      assert.equal(stepStatus(status, "impl-a").state, "failed");
      assert.equal(stepStatus(status, "impl-b").state, "failed");
      assert.equal(state.calls.createSession.length, 0);
      assert.equal(state.calls.sendMessage.length, 0);
    }),
  ),
);

it.effect("a dependent reviewer waits for both implementers", () =>
  withScheduler((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const scheduler = yield* PipelineScheduler;
      yield* seedApproved(store, "plan-dep", [
        { id: "impl-a", isolated: true },
        { id: "impl-b", isolated: true },
        { id: "reviewer", dependencies: ["impl-a", "impl-b"], isolated: true },
      ]);

      let status = yield* scheduler.startPipeline("plan-dep", NOW);
      assert.equal(stepStatus(status, "impl-a").state, "in-flight");
      assert.equal(stepStatus(status, "impl-b").state, "in-flight");
      assert.equal(stepStatus(status, "reviewer").state, "pending");
      assert.equal(state.calls.createSession.length, 2);

      yield* completeStep(store, run, state, "plan-dep", "impl-a");
      yield* completeStep(store, run, state, "plan-dep", "impl-b");
      status = yield* scheduler.startPipeline("plan-dep", NOW);
      assert.equal(stepStatus(status, "reviewer").state, "in-flight");
      assert.equal(state.calls.createSession.length, 3);
    }),
  ),
);

it.effect("a failed dependency prevents downstream dispatch", () =>
  withScheduler((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const scheduler = yield* PipelineScheduler;
      yield* seedApproved(store, "plan-faildep", [
        { id: "impl-a", isolated: true },
        { id: "reviewer", dependencies: ["impl-a"], isolated: true },
      ]);

      yield* scheduler.startPipeline("plan-faildep", NOW);
      yield* failStep(store, run, state, "plan-faildep", "impl-a");
      const status = yield* scheduler.startPipeline("plan-faildep", NOW);
      assert.equal(status.state, "failed");
      assert.equal(stepStatus(status, "impl-a").state, "failed");
      assert.equal(stepStatus(status, "reviewer").state, "pending");
      assert.equal(state.calls.createSession.length, 1);
    }),
  ),
);

it.effect("restart with a fresh scheduler neither loses nor repeats an in-flight step", () =>
  Effect.gen(function* () {
    const state = makeState();
    const dbPath = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sched-")),
      "s.sqlite",
    );
    const makeLayer = () =>
      PipelineSchedulerLive.pipe(
        Layer.provideMerge(ProductRunLive),
        Layer.provideMerge(ProductStoreLive),
        Layer.provideMerge(Layer.succeed(Harness, makeFakeHarness(state))),
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );

    yield* Effect.provide(
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const scheduler = yield* PipelineScheduler;
        yield* seedApproved(store, "plan-restart", [
          { id: "impl-a", isolated: true },
          { id: "reviewer", dependencies: ["impl-a"], isolated: true },
        ]);
        const status = yield* scheduler.startPipeline("plan-restart", NOW);
        assert.equal(stepStatus(status, "impl-a").state, "in-flight");
        assert.equal(state.calls.sendMessage.length, 1);
      }),
      makeLayer(),
    );

    // Fresh process: a new scheduler instance over the same database.
    yield* Effect.provide(
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const run = yield* ProductRun;
        const scheduler = yield* PipelineScheduler;
        // The in-flight step is neither re-dispatched nor lost.
        yield* scheduler.reconcileAll(NOW);
        assert.equal(state.calls.sendMessage.length, 1);
        const pending = yield* store.listRunsByPlan("plan-restart");
        assert.equal(pending.length, 1);
        // Complete it, then the dependent is dispatched exactly once.
        yield* completeStep(store, run, state, "plan-restart", "impl-a");
        const status = yield* scheduler.startPipeline("plan-restart", NOW);
        assert.equal(stepStatus(status, "reviewer").state, "in-flight");
        assert.equal(state.calls.sendMessage.length, 2);
        const reviewerCommandIds = state.calls.sendMessage
          .map((call) => call.operationId)
          .filter((id) => id === stepCommandId("plan-restart", "reviewer"));
        assert.equal(reviewerCommandIds.length, 1);
      }),
      makeLayer(),
    );
  }),
);

it.effect("cancellation stops the pipeline and never dispatches downstream", () =>
  withScheduler((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const scheduler = yield* PipelineScheduler;
      yield* seedApproved(store, "plan-cancel", [
        { id: "impl-a", isolated: true },
        { id: "reviewer", dependencies: ["impl-a"], isolated: true },
      ]);

      yield* scheduler.startPipeline("plan-cancel", NOW);
      assert.equal(state.calls.createSession.length, 1);

      const status = yield* scheduler.cancelPipeline("plan-cancel", NOW);
      assert.equal(status.state, "cancelled");
      assert.equal(stepStatus(status, "impl-a").state, "cancelled");
      assert.equal(stepStatus(status, "reviewer").state, "pending");
      // Further ticks never dispatch the cancelled pipeline.
      yield* scheduler.startPipeline("plan-cancel", NOW);
      assert.equal(state.calls.createSession.length, 1);
      // No acceptance is ever created by the pipeline.
      const acceptance = yield* store.loadAcceptance("plan-cancel");
      assert.equal(Option.isNone(acceptance), true);
    }),
  ),
);
