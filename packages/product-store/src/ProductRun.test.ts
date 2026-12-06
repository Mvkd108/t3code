// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Domain from "@review-workspace-next/product-domain";
import {
  Harness,
  makeFakeHarness,
  makeFakeHarnessState,
  type FakeHarnessState,
  type HarnessSessionSnapshot,
} from "@review-workspace-next/harness";
import {
  ProductRun,
  ProductRunLive,
  ProductStore,
  ProductStoreLive,
  type ProductRunError,
} from "./index.ts";
import type { ProductStoreFailure } from "./errors.ts";

const NOW = "2026-09-11T00:00:00.000Z";
const PINNED_WORKTREE = "C:/repo/pinned-worktree";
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
    capabilities: ["reasoning", "session-resume"],
    models: [
      {
        slug: "orbit-nova-9",
        name: "Nova 9",
        aliases: ["astra"],
        available: true,
        supportedReasoningSettings: ["minimal", "high"],
        capabilities: ["reasoning"],
      },
    ],
  },
];

function makeState(overrides?: Partial<FakeHarnessState>): FakeHarnessState {
  return makeFakeHarnessState({
    catalogue: CATALOGUE,
    projects: new Map([[PROJECT_ID, { projectId: PROJECT_ID, workspaceRoot: PROJECT_ROOT }]]),
    ...overrides,
  });
}

function approvedPlan(opts?: {
  readonly planId?: string;
  readonly stepId?: string;
  readonly worktree?: string;
  readonly providerModelId?: string;
  readonly providerInstanceId?: string;
  readonly createIsolated?: boolean;
  readonly extraSteps?: ReadonlyArray<{
    readonly id: string;
    readonly objective: string;
    readonly dependencies: ReadonlyArray<string>;
    readonly worktree?: string;
  }>;
}): { readonly plan: Domain.StructuredPlan; readonly approvalRecord: Domain.PlanApproval } {
  const target: Domain.ResolvedExecutionTarget = {
    providerInstanceId: opts?.providerInstanceId ?? "fictional-orbit",
    providerDriver: "orbit",
    providerModelId: opts?.providerModelId ?? "orbit-nova-9",
    displayModelName: "Nova 9",
    agentProfile: "implementer",
    projectId: PROJECT_ID,
    worktreePolicy: opts?.createIsolated
      ? { mode: "create-isolated" }
      : { mode: "existing", worktreePath: opts?.worktree ?? PINNED_WORKTREE },
    sessionPolicy: { mode: "fresh", restartSafe: false },
  };
  const steps: Domain.PlanStep[] = [
    {
      id: opts?.stepId ?? "impl-0",
      objective: "implement: add a small feature",
      roles: ["implementer"],
      target,
      dependencies: [],
      requestedPermissions: [],
      risks: [],
    },
  ];
  for (const extra of opts?.extraSteps ?? []) {
    steps.push({
      id: extra.id,
      objective: extra.objective,
      roles: ["implementer"],
      target: {
        ...target,
        worktreePolicy: extra.worktree
          ? { mode: "existing", worktreePath: extra.worktree }
          : { mode: "create-isolated" },
      },
      dependencies: [...extra.dependencies],
      requestedPermissions: [],
      risks: [],
    });
  }
  const draft: Domain.StructuredPlan = {
    planId: opts?.planId ?? "plan-1",
    objective: "add a small feature",
    createdAt: NOW,
    steps,
    approval: { state: "draft" },
    requestedPermissions: [],
    risks: [],
  };
  const awaiting = Domain.requestApproval(draft);
  if (!awaiting.ok) throw new Error("expected approval request");
  const approved = Domain.approve(awaiting.plan, "operator", NOW);
  if (!approved.ok) throw new Error("expected approval");
  const fingerprint = Domain.computePlanFingerprint(approved.plan);
  const approvalRecord: Domain.PlanApproval = {
    ...approved.plan.approval,
    planFingerprint: fingerprint,
  };
  return { plan: approved.plan, approvalRecord };
}

function runServiceLayer(
  state: FakeHarnessState,
  harnessOverrides: Partial<Harness["Service"]> = {},
) {
  return ProductRunLive.pipe(
    Layer.provideMerge(ProductStoreLive),
    Layer.provideMerge(Layer.succeed(Harness, { ...makeFakeHarness(state), ...harnessOverrides })),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  );
}

function withRun<A>(
  build: (
    state: FakeHarnessState,
  ) => Effect.Effect<A, ProductRunError | ProductStoreFailure, ProductStore | ProductRun>,
  overrides?: Partial<FakeHarnessState>,
  harnessOverrides?: Partial<Harness["Service"]>,
): Effect.Effect<A, ProductRunError | ProductStoreFailure> {
  return Effect.gen(function* () {
    const state = makeState(overrides);
    return yield* build(state).pipe(
      Effect.provide(runServiceLayer(state, harnessOverrides)),
      Effect.orDie,
    );
  });
}

function failureKind<A>(exit: Exit.Exit<A, unknown>): string {
  const cause = Exit.getCause(exit);
  if (Option.isSome(cause)) {
    const value = Cause.squash(cause.value);
    if (typeof value === "object" && value !== null && "kind" in value) {
      return (value as { readonly kind: string }).kind;
    }
  }
  throw new Error(`expected a tagged failure with a kind, got ${String(exit)}`);
}

function seed(
  store: ProductStore["Service"],
  plan: Domain.StructuredPlan,
  approvalRecord?: Domain.PlanApproval,
): Effect.Effect<void, ProductStoreFailure> {
  return Effect.gen(function* () {
    yield* store.savePlan(plan);
    if (approvalRecord !== undefined) {
      yield* store.saveApproval(plan.planId, approvalRecord, NOW);
    }
  });
}

function collectStrings(value: unknown, out: Array<string>): void {
  if (value === null || value === undefined) return;
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStrings(entry, out);
    }
  }
}

it.effect("an unapproved plan causes zero harness calls", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      yield* store.savePlan({ ...approvedPlan().plan, approval: { state: "draft" } });
      const outcome = yield* Effect.exit(
        run.startRun({ planId: "plan-1", stepId: "impl-0", commandId: "cmd-1", now: NOW }),
      );
      assert.equal(failureKind(outcome), "unapproved");
      assert.equal(state.calls.createSession.length, 0);
      assert.equal(state.calls.sendMessage.length, 0);
    }),
  ),
);

it.effect("an invalid plan causes zero harness calls", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan } = approvedPlan();
      const broken: Domain.StructuredPlan = {
        ...plan,
        steps: [plan.steps[0]!, { ...plan.steps[0]!, id: "impl-1" }],
      };
      yield* store.savePlan(broken);
      yield* store.saveApproval(
        broken.planId,
        { ...plan.approval, planFingerprint: Domain.computePlanFingerprint(broken) },
        NOW,
      );
      const outcome = yield* Effect.exit(
        run.startRun({ planId: "plan-1", stepId: "impl-0", commandId: "cmd-1", now: NOW }),
      );
      assert.equal(failureKind(outcome), "invalid-plan");
      assert.equal(state.calls.createSession.length, 0);
      assert.equal(state.calls.sendMessage.length, 0);
    }),
  ),
);

it.effect("a forged client capability claim cannot authorize dispatch", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan } = approvedPlan();
      const requiring: Domain.StructuredPlan = {
        ...plan,
        steps: [
          {
            ...plan.steps[0]!,
            target: {
              ...plan.steps[0]!.target,
              sessionPolicy: { mode: "fresh", restartSafe: true },
            },
          },
        ],
      };
      yield* store.savePlan(requiring);
      yield* store.saveApproval(
        requiring.planId,
        { ...requiring.approval, planFingerprint: Domain.computePlanFingerprint(requiring) },
        NOW,
      );
      const outcome = yield* Effect.exit(
        run.startRun({ planId: "plan-1", stepId: "impl-0", commandId: "cmd-1", now: NOW }),
      );
      assert.equal(failureKind(outcome), "invalid-plan");
      assert.equal(state.calls.createSession.length, 0);
    }),
  ),
);

it.effect("a forged client worktree path cannot redirect execution", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      assert.equal(summary.run.worktreePath, PINNED_WORKTREE);
      assert.equal(state.calls.createSession[0]!.worktreePath, PINNED_WORKTREE);
    }),
  ),
);

it.effect("a missing provider or model blocks before dispatch", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan({ providerModelId: "orbit-removed-1" });
      yield* seed(store, plan, approvalRecord);
      const outcome = yield* Effect.exit(
        run.startRun({
          planId: "plan-1",
          stepId: "impl-0",
          commandId: "cmd-1",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      );
      assert.equal(failureKind(outcome), "target-invalid");
      assert.equal(state.calls.createSession.length, 0);
      assert.equal(state.calls.sendMessage.length, 0);
    }),
  ),
);

it.effect("the exact approved provider and model reach the harness", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      assert.equal(state.calls.createSession[0]!.model.providerInstanceId, "fictional-orbit");
      assert.equal(state.calls.createSession[0]!.model.providerModelId, "orbit-nova-9");
      assert.equal(state.calls.sendMessage[0]!.message, "implement: add a small feature");
      assert.equal(state.calls.sendMessage[0]!.operationId, "cmd-1");
      assert.equal(summary.run.harnessSessionId, state.calls.sendMessage[0]!.sessionId);
    }),
  ),
);

it.effect("catalogue changes cannot silently change an approved target", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      state.catalogue = [
        {
          ...CATALOGUE[0]!,
          models: [{ slug: "orbit-nova-10", name: "Nova 10", available: true }],
        },
      ];
      const outcome = yield* Effect.exit(
        run.startRun({
          planId: "plan-1",
          stepId: "impl-0",
          commandId: "cmd-1",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      );
      assert.equal(failureKind(outcome), "target-invalid");
      assert.equal(state.calls.createSession.length, 0);
    }),
  ),
);

it.effect("an unavailable approved model creates an explicit error", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      state.catalogue = [
        {
          ...CATALOGUE[0]!,
          models: [{ slug: "orbit-nova-9", name: "Nova 9", aliases: ["astra"], available: false }],
        },
      ];
      const outcome = yield* Effect.exit(
        run.startRun({
          planId: "plan-1",
          stepId: "impl-0",
          commandId: "cmd-1",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      );
      assert.equal(failureKind(outcome), "target-invalid");
    }),
  ),
);

it.effect("dependencies prevent early execution", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan({
        extraSteps: [{ id: "impl-1", objective: "implement: part two", dependencies: ["impl-0"] }],
      });
      yield* seed(store, plan, approvalRecord);
      const outcome = yield* Effect.exit(
        run.startRun({
          planId: "plan-1",
          stepId: "impl-1",
          commandId: "cmd-1",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      );
      assert.equal(failureKind(outcome), "dependency-incomplete");
      assert.equal(state.calls.sendMessage.length, 0);
    }),
  ),
);

it.effect("two writers cannot acquire the same worktree", () =>
  withRun((_state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const first = approvedPlan({ planId: "plan-a", worktree: PINNED_WORKTREE });
      yield* seed(store, first.plan, first.approvalRecord);
      const second = approvedPlan({ planId: "plan-b", worktree: PINNED_WORKTREE });
      yield* seed(store, second.plan, second.approvalRecord);
      yield* run.startRun({
        planId: "plan-a",
        stepId: "impl-0",
        commandId: "cmd-a",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const outcome = yield* Effect.exit(
        run.startRun({
          planId: "plan-b",
          stepId: "impl-0",
          commandId: "cmd-b",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      );
      assert.equal(failureKind(outcome), "lease-held");
    }),
  ),
);

it.effect("parallel writers use separate worktrees", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const first = approvedPlan({ planId: "plan-a", createIsolated: true });
      yield* seed(store, first.plan, first.approvalRecord);
      const second = approvedPlan({ planId: "plan-b", createIsolated: true });
      yield* seed(store, second.plan, second.approvalRecord);
      const a = yield* run.startRun({
        planId: "plan-a",
        stepId: "impl-0",
        commandId: "cmd-a",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const b = yield* run.startRun({
        planId: "plan-b",
        stepId: "impl-0",
        commandId: "cmd-b",
        projectId: PROJECT_ID,
        now: NOW,
      });
      assert.equal(a.run.worktreePath !== b.run.worktreePath, true);
      assert.equal(yield* store.isWriterHeld(a.run.worktreePath), true);
      assert.equal(yield* store.isWriterHeld(b.run.worktreePath), true);
    }),
  ),
);

it.effect("isolated-worktree steps get deterministic, distinct, ref-safe branches", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const first = approvedPlan({ planId: "plan-a", createIsolated: true });
      yield* seed(store, first.plan, first.approvalRecord);
      const second = approvedPlan({ planId: "plan-b", createIsolated: true });
      yield* seed(store, second.plan, second.approvalRecord);
      yield* run.startRun({
        planId: "plan-a",
        stepId: "impl-0",
        commandId: "cmd-a",
        projectId: PROJECT_ID,
        now: NOW,
      });
      yield* run.startRun({
        planId: "plan-b",
        stepId: "impl-0",
        commandId: "cmd-b",
        projectId: PROJECT_ID,
        now: NOW,
      });
      assert.equal(state.calls.createWorktree.length, 2);
      const branchA = state.calls.createWorktree[0]!.branch;
      const branchB = state.calls.createWorktree[1]!.branch;
      assert.equal(branchA, "plan-a-impl-0");
      assert.equal(branchB, "plan-b-impl-0");
      // Distinct per step and safe as a git ref (no spaces, no ~^:?*[\\).
      assert.equal(branchA !== branchB, true);
      assert.equal(/[~^:?*[\\ ]/.test(`${branchA}${branchB}`), false);
    }),
  ),
);

it.effect("a worktree-creation failure holds no writer lease and never contacts the provider", () =>
  withRun(
    (state) =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const run = yield* ProductRun;
        const { plan, approvalRecord } = approvedPlan({ createIsolated: true });
        yield* seed(store, plan, approvalRecord);
        const outcome = yield* Effect.exit(
          run.startRun({
            planId: plan.planId,
            stepId: "impl-0",
            commandId: "cmd-1",
            projectId: PROJECT_ID,
            now: NOW,
          }),
        );
        assert.equal(failureKind(outcome), "harness-failed");
        assert.equal(state.calls.createSession.length, 0);
        assert.equal(state.calls.sendMessage.length, 0);
        // No writer lease is ever held: worktree creation precedes lease
        // acquisition, so a failure there cannot strand a lease.
        const activeLeases = yield* store.loadActiveLeases();
        assert.equal(activeLeases.length, 0);
        // The dispatch intent was never recorded either.
        assert.equal(Option.isNone(yield* store.getDispatch(plan.planId, "impl-0")), true);
      }),
    { failCreateWorktree: true },
  ),
);

it.effect("a pre-delivery session failure is durable and releases the lease", () =>
  withRun(
    (_state) =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const run = yield* ProductRun;
        const { plan, approvalRecord } = approvedPlan();
        yield* seed(store, plan, approvalRecord);
        const outcome = yield* Effect.exit(
          run.startRun({
            planId: "plan-1",
            stepId: "impl-0",
            commandId: "cmd-1",
            projectId: PROJECT_ID,
            now: NOW,
          }),
        );
        // The dispatch intent is durable even though delivery failed...
        assert.equal(failureKind(outcome), "harness-failed");
        assert.equal(Option.isSome(yield* store.getDispatch("plan-1", "impl-0")), true);
        // ...but the run is honestly terminal and the writer lease is released:
        // it never lingers in dispatching and never needs manual database edits.
        const runState = yield* store.loadRunState("plan-1", "impl-0");
        assert.equal(Option.isSome(runState), true);
        if (Option.isSome(runState)) {
          assert.equal(runState.value.state, "failed");
          assert.equal(runState.value.terminalAt, NOW);
          assert.equal(runState.value.errorDetail, "pre-delivery failure: session-creation-failed");
        }
        assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), false);
        const dispatch = yield* store.getDispatch("plan-1", "impl-0");
        if (Option.isSome(dispatch)) assert.equal(dispatch.value.outcomeStatus, "failed");
      }),
    { failSessionCreation: true },
  ),
);

it.effect("a failed linked run records the route outcome in the ledger", () =>
  withRun(
    (_state) =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const run = yield* ProductRun;
        const base = approvedPlan();
        // The route id is provenance only; the approval fingerprint is unchanged.
        const plan = { ...base.plan, routeRecordId: "route-fail-1" };
        yield* seed(store, plan, base.approvalRecord);
        yield* store.appendRouteRecord({
          recordId: "route-fail-1",
          taskType: "quick-edit",
          decisionKind: "routed",
          frameworkId: "framework-x",
          reason: "deterministic route for quick-edit",
          createdAt: NOW,
        });
        const outcome = yield* Effect.exit(
          run.startRun({
            planId: "plan-1",
            stepId: "impl-0",
            commandId: "cmd-1",
            projectId: PROJECT_ID,
            now: NOW,
          }),
        );
        assert.equal(failureKind(outcome), "harness-failed");
        const records = yield* store.listRouteRecords(10);
        const linked = records.find((record) => record.recordId === "route-fail-1");
        assert.equal(linked?.outcome, "failed");
        assert.equal(linked?.agentCalls, 1);
      }),
    { failSessionCreation: true },
  ),
);

it.effect("a plan's call ceiling refuses an extra dispatch until an override is granted", () =>
  withRun((_state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const base = approvedPlan({
        extraSteps: [{ id: "impl-1", objective: "second independent change", dependencies: [] }],
      });
      const plan = { ...base.plan, budget: { maxAgentCalls: 1 } };
      // The budget is part of what was approved, so the fingerprint pins it.
      const approvalRecord = {
        ...base.approvalRecord,
        planFingerprint: Domain.computePlanFingerprint(plan),
      };
      yield* seed(store, plan, approvalRecord);

      yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });

      // The second call exceeds the ceiling and is refused before any lease.
      const blocked = yield* Effect.exit(
        run.startRun({
          planId: "plan-1",
          stepId: "impl-1",
          commandId: "cmd-2",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      );
      assert.equal(failureKind(blocked), "budget-exceeded");
      assert.equal(Option.isNone(yield* store.getDispatch("plan-1", "impl-1")), true);

      // The operator approves exceeding the ceiling; the call is then allowed.
      yield* store.saveBudgetOverride("plan-1", NOW, "accepted the extra call", "operator");
      yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-1",
        commandId: "cmd-3",
        projectId: PROJECT_ID,
        now: NOW,
      });
      assert.equal(Option.isSome(yield* store.loadRunState("plan-1", "impl-1")), true);
    }),
  ),
);

it.effect("duplicate HTTP requests produce one T3 turn", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const duplicate = yield* Effect.exit(
        run.startRun({
          planId: "plan-1",
          stepId: "impl-0",
          commandId: "cmd-1",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      );
      assert.equal(failureKind(duplicate), "already-dispatched");
      assert.equal(state.calls.sendMessage.length, 1);
    }),
  ),
);

it.effect("concurrent duplicate requests produce one T3 turn", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const results = yield* Effect.all(
        [
          Effect.exit(
            run.startRun({
              planId: "plan-1",
              stepId: "impl-0",
              commandId: "cmd-1",
              projectId: PROJECT_ID,
              now: NOW,
            }),
          ),
          Effect.exit(
            run.startRun({
              planId: "plan-1",
              stepId: "impl-0",
              commandId: "cmd-1",
              projectId: PROJECT_ID,
              now: NOW,
            }),
          ),
        ],
        { concurrency: "unbounded" },
      );
      const successes = results.filter((result) => Exit.isSuccess(result)).length;
      assert.equal(successes, 1);
      assert.equal(state.calls.sendMessage.length, 1);
    }),
  ),
);

it.effect("restart after message acceptance does not resend", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "product-run-"));
      const dbPath = NodePath.join(dir, "state.sqlite");
      const state = makeState();
      const layerA = ProductRunLive.pipe(
        Layer.provideMerge(ProductStoreLive),
        Layer.provideMerge(Layer.succeed(Harness, makeFakeHarness(state))),
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const run = yield* ProductRun;
          const { plan, approvalRecord } = approvedPlan();
          yield* seed(store, plan, approvalRecord);
          yield* run.startRun({
            planId: "plan-1",
            stepId: "impl-0",
            commandId: "cmd-1",
            projectId: PROJECT_ID,
            now: NOW,
          });
          assert.equal(state.calls.sendMessage.length, 1);
        }),
        layerA,
      );
      const layerB = ProductRunLive.pipe(
        Layer.provideMerge(ProductStoreLive),
        Layer.provideMerge(Layer.succeed(Harness, makeFakeHarness(state))),
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );
      yield* Effect.provide(
        Effect.gen(function* () {
          const run = yield* ProductRun;
          const reconciled = yield* run.reconcile(NOW);
          assert.equal(reconciled.length, 1);
          assert.equal(reconciled[0]!.state, "running");
          assert.equal(state.calls.sendMessage.length, 1);
        }),
        layerB,
      );
    }).pipe(Effect.orDie),
  ),
);

it.effect("a confirmed message rejection becomes a terminal failed run", () =>
  withRun(
    (_state) =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const run = yield* ProductRun;
        const { plan, approvalRecord } = approvedPlan();
        yield* seed(store, plan, approvalRecord);
        const outcome = yield* Effect.exit(
          run.startRun({
            planId: "plan-1",
            stepId: "impl-0",
            commandId: "cmd-1",
            projectId: PROJECT_ID,
            now: NOW,
          }),
        );
        assert.equal(failureKind(outcome), "harness-failed");
        const runState = yield* store.loadRunState("plan-1", "impl-0");
        if (Option.isSome(runState)) {
          // The session was created before the harness rejected the message;
          // the confirmed rejection is terminal, never a stuck dispatching run.
          assert.equal(runState.value.state, "failed");
          assert.equal(runState.value.harnessSessionId, "fake-session-1");
        }
        assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), false);
        const events = yield* store.listRunEvents("plan-1");
        assert.equal(
          events.some((event) => event.kind === "failed"),
          true,
        );
      }),
    { failMessageAcceptance: true },
  ),
);

it.effect("ambiguous delivery produces needs-recovery-decision and keeps the lease", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      // Simulate a crash after the session was created but before the product
      // recorded message acceptance: a durable dispatch, a held writer lease,
      // and a run that has a harness session id and no accepted event.
      const acquired = yield* store.acquireWriter(PINNED_WORKTREE, "plan-1", NOW);
      if (!acquired.ok) throw new Error("expected lease");
      yield* store.recordDispatch({
        runId: "plan-1",
        stepId: "impl-0",
        planId: "plan-1",
        commandId: "cmd-1",
        threadId: "",
        worktreePath: PINNED_WORKTREE,
        providerInstanceId: "fictional-orbit",
        providerModelId: "orbit-nova-9",
        dispatchedAt: NOW,
        leaseId: acquired.lease.leaseId,
        leaseHeartbeatToken: acquired.lease.heartbeatToken,
        outcomeStatus: null,
      });
      yield* store.saveRunState({
        runId: "plan-1",
        planId: "plan-1",
        stepId: "impl-0",
        planFingerprint: Domain.computePlanFingerprint(plan),
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        harnessSessionId: "fake-session-1",
        worktreePath: PINNED_WORKTREE,
        providerInstanceId: "fictional-orbit",
        providerModelId: "orbit-nova-9",
        message: "implement: add a small feature",
        state: "accepted",
        createdAt: NOW,
        updatedAt: NOW,
      });
      state.ambiguousDelivery = true;
      const refreshed = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      assert.equal(refreshed.run.state, "needs-recovery-decision");
      assert.equal(refreshed.run.errorDetail, "delivery cannot be proven");
      // The provider may still be working: the lease stays held, never resent.
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
      assert.equal(state.calls.sendMessage.length, 0);
    }),
  ),
);

it.effect("recovery decision resume confirms delivery and continues the session", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const acquired = yield* store.acquireWriter(PINNED_WORKTREE, "plan-1", NOW);
      if (!acquired.ok) throw new Error("expected lease");
      yield* store.recordDispatch({
        runId: "plan-1",
        stepId: "impl-0",
        planId: "plan-1",
        commandId: "cmd-1",
        threadId: "",
        worktreePath: PINNED_WORKTREE,
        providerInstanceId: "fictional-orbit",
        providerModelId: "orbit-nova-9",
        dispatchedAt: NOW,
        leaseId: acquired.lease.leaseId,
        leaseHeartbeatToken: acquired.lease.heartbeatToken,
        outcomeStatus: null,
      });
      yield* store.saveRunState({
        runId: "plan-1",
        planId: "plan-1",
        stepId: "impl-0",
        planFingerprint: Domain.computePlanFingerprint(plan),
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        harnessSessionId: "fake-session-1",
        worktreePath: PINNED_WORKTREE,
        providerInstanceId: "fictional-orbit",
        providerModelId: "orbit-nova-9",
        message: "implement: add a small feature",
        state: "needs-recovery-decision",
        createdAt: NOW,
        updatedAt: NOW,
      });
      yield* run.decideRecovery({
        runId: "plan-1",
        stepId: "impl-0",
        decision: "resume",
        reason: "the operator saw the provider working on it",
        now: NOW,
      });
      const after = yield* store.loadRunState("plan-1", "impl-0");
      if (Option.isSome(after)) assert.equal(after.value.state, "running");
      // The lease stays held because the provider operation is live.
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
      const events = yield* store.listRunEvents("plan-1");
      assert.equal(
        events.some((event) => event.kind === "recovery-decision"),
        true,
      );
      assert.equal(
        events.some((event) => event.kind === "message-accepted"),
        true,
      );
    }),
  ),
);

it.effect("recovery decision fail retains the lease without provider stop proof", () =>
  withRun((_state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const acquired = yield* store.acquireWriter(PINNED_WORKTREE, "plan-1", NOW);
      if (!acquired.ok) throw new Error("expected lease");
      yield* store.recordDispatch({
        runId: "plan-1",
        stepId: "impl-0",
        planId: "plan-1",
        commandId: "cmd-1",
        threadId: "",
        worktreePath: PINNED_WORKTREE,
        providerInstanceId: "fictional-orbit",
        providerModelId: "orbit-nova-9",
        dispatchedAt: NOW,
        leaseId: acquired.lease.leaseId,
        leaseHeartbeatToken: acquired.lease.heartbeatToken,
        outcomeStatus: null,
      });
      yield* store.saveRunState({
        runId: "plan-1",
        planId: "plan-1",
        stepId: "impl-0",
        planFingerprint: Domain.computePlanFingerprint(plan),
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        harnessSessionId: "fake-session-1",
        worktreePath: PINNED_WORKTREE,
        providerInstanceId: "fictional-orbit",
        providerModelId: "orbit-nova-9",
        message: "implement: add a small feature",
        state: "needs-recovery-decision",
        createdAt: NOW,
        updatedAt: NOW,
      });
      yield* run.decideRecovery({
        runId: "plan-1",
        stepId: "impl-0",
        decision: "fail",
        reason: "the work never landed",
        now: NOW,
      });
      const after = yield* store.loadRunState("plan-1", "impl-0");
      if (Option.isSome(after)) {
        assert.equal(after.value.state, "failed");
        assert.equal(after.value.terminalAt, NOW);
        assert.ok(after.value.errorDetail?.includes("worktree remains locked"));
      }
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
    }),
  ),
);

it.effect("recovery decision is refused when the run is not awaiting one", () =>
  withRun((_state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      assert.equal(summary.run.state, "running");
      const outcome = yield* Effect.exit(
        run.decideRecovery({
          runId: "plan-1",
          stepId: "impl-0",
          decision: "fail",
          reason: "not needed",
          now: NOW,
        }),
      );
      assert.equal(failureKind(outcome), "recovery-not-pending");
    }),
  ),
);

it.effect("a disappeared provider session enters needs-recovery-decision", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      assert.equal(summary.run.state, "running");
      // The provider session disappears (server restart lost it); the product
      // recorded acceptance, so restart reconciliation inspects the session,
      // finds it gone, and surfaces an explicit recovery decision.
      state.sessions.delete(summary.run.harnessSessionId!);
      const refreshed = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      assert.equal(refreshed.run.state, "needs-recovery-decision");
      assert.equal(refreshed.run.errorDetail, "the harness session disappeared");
    }),
  ),
);

it.effect("a fresh-store restart resolves a stuck dispatch to the same terminal failure", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "product-run-recover-"));
      const dbPath = NodePath.join(dir, "state.sqlite");
      // A previous instance committed the dispatch intent and the writer lease
      // but crashed before the provider was contacted — the run is stranded in
      // dispatching with no harness session.
      const state = makeState();
      const layerSetup = ProductStoreLive.pipe(
        Layer.provideMerge(Layer.succeed(Harness, makeFakeHarness(state))),
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const { plan, approvalRecord } = approvedPlan();
          yield* seed(store, plan, approvalRecord);
          const acquired = yield* store.acquireWriter(PINNED_WORKTREE, "plan-1", NOW);
          if (!acquired.ok) throw new Error("expected lease");
          yield* store.recordDispatch({
            runId: "plan-1",
            stepId: "impl-0",
            planId: "plan-1",
            commandId: "cmd-1",
            threadId: "",
            worktreePath: PINNED_WORKTREE,
            providerInstanceId: "fictional-orbit",
            providerModelId: "orbit-nova-9",
            dispatchedAt: NOW,
            leaseId: acquired.lease.leaseId,
            leaseHeartbeatToken: acquired.lease.heartbeatToken,
            outcomeStatus: null,
          });
          yield* store.saveRunState({
            runId: "plan-1",
            planId: "plan-1",
            stepId: "impl-0",
            planFingerprint: Domain.computePlanFingerprint(plan),
            commandId: "cmd-1",
            projectId: PROJECT_ID,
            worktreePath: PINNED_WORKTREE,
            providerInstanceId: "fictional-orbit",
            providerModelId: "orbit-nova-9",
            message: "implement: add a small feature",
            state: "dispatching",
            createdAt: NOW,
            updatedAt: NOW,
          });
        }),
        layerSetup,
      );
      const stateB = makeState({ failSessionCreation: true });
      const layerB = ProductRunLive.pipe(
        Layer.provideMerge(ProductStoreLive),
        Layer.provideMerge(Layer.succeed(Harness, makeFakeHarness(stateB))),
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );
      yield* Effect.provide(
        Effect.gen(function* () {
          const run = yield* ProductRun;
          const store = yield* ProductStore;
          const reconciled = yield* run.reconcile(NOW);
          assert.equal(reconciled.length, 1);
          assert.equal(reconciled[0]!.state, "failed");
          assert.equal(stateB.calls.sendMessage.length, 0);
          assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), false);
        }),
        layerB,
      );
    }).pipe(Effect.orDie),
  ),
);

it.effect("a question resumes the same provider session after its answer", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const session = state.sessions.get(summary.run.harnessSessionId!);
      if (!session) throw new Error("expected a session");
      session.pendingQuestion = {
        requestId: "q-1",
        questions: [{ id: "q-1", prompt: "continue?" }],
        prompt: "continue?",
        at: NOW,
      };
      const blocked = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      assert.equal(blocked.run.state, "blocked-on-question");
      yield* run.answerQuestion({
        runId: "plan-1",
        stepId: "impl-0",
        requestId: "q-1",
        answers: [{ questionId: "q-1", answer: "yes" }],
      });
      assert.equal(state.calls.answerQuestion[0]!.sessionId, summary.run.harnessSessionId);
      assert.equal(state.calls.answerQuestion[0]!.requestId, "q-1");
      const after = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      assert.equal(after.run.state, "running");
    }),
  ),
);

it.effect("a permission answer resumes the same provider session", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const session = state.sessions.get(summary.run.harnessSessionId!);
      if (!session) throw new Error("expected a session");
      session.pendingPermission = {
        requestId: "perm-1",
        permission: "run tests",
        options: [{ decision: "accept" }],
        at: NOW,
      };
      const blocked = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      assert.equal(blocked.run.state, "blocked-on-permission");
      yield* run.answerPermission({
        runId: "plan-1",
        stepId: "impl-0",
        requestId: "perm-1",
        decision: "accept",
      });
      assert.equal(state.calls.answerPermission[0]!.sessionId, summary.run.harnessSessionId);
      assert.equal(state.calls.answerPermission[0]!.requestId, "perm-1");
    }),
  ),
);

it.effect("cancellation targets the original session", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      yield* run.cancelRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      assert.equal(state.calls.cancelOperation.length, 1);
      assert.equal(state.calls.cancelOperation[0]!.sessionId, summary.run.harnessSessionId);
      assert.equal(state.calls.cancelOperation[0]!.operationId, "cmd-1");
    }),
  ),
);

it.effect("force terminate retains a silent run's lease without contacting the provider", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      assert.equal(summary.run.state, "running");
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
      const sendsBefore = state.calls.sendMessage.length;
      const cancelsBefore = state.calls.cancelOperation.length;

      yield* run.forceTerminateRun({
        runId: "plan-1",
        stepId: "impl-0",
        decision: "cancelled",
        reason: "provider silent for twenty minutes",
        acknowledgeProviderMayBeLive: true,
        now: NOW,
      });

      const after = yield* run.getRun({ runId: "plan-1", stepId: "impl-0" });
      assert.equal(Option.isSome(after) ? after.value.run.state : "", "cancelled");
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
      const secondWriter = yield* store.acquireWriter(PINNED_WORKTREE, "plan-2", NOW);
      assert.equal(secondWriter.ok, false);
      // Nothing is sent to the provider: a force-terminate must not resend a step.
      assert.equal(state.calls.sendMessage.length, sendsBefore);
      assert.equal(state.calls.cancelOperation.length, cancelsBefore);
      const events = yield* store.listRunEvents("plan-1");
      assert.equal(
        events.some((event) => event.kind === "recovery-decision"),
        true,
      );
      assert.equal(
        events.some((event) => event.kind === "warning"),
        true,
      );
      const dispatch = yield* store.getDispatch("plan-1", "impl-0");
      if (Option.isSome(dispatch)) assert.equal(dispatch.value.outcomeStatus, "cancelled");
      assert.equal(
        yield* run.confirmProviderStop({ runId: "plan-1", stepId: "impl-0", now: NOW }),
        false,
      );
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
      const session = state.sessions.get(summary.run.harnessSessionId!);
      if (!session) throw new Error("expected the original session");
      session.latestTurn = { state: "cancelled", turnId: "turn-1", at: NOW };
      assert.equal(
        yield* run.confirmProviderStop({ runId: "plan-1", stepId: "impl-0", now: NOW }),
        true,
      );
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), false);
      const confirmed = yield* run.getRun({ runId: "plan-1", stepId: "impl-0" });
      assert.ok(
        Option.isSome(confirmed) && confirmed.value.run.errorDetail?.includes("worktree unlocked"),
      );
    }),
  ),
);

it.effect(
  "an unrelated terminal snapshot cannot complete a run, add usage or unlock its writer",
  () =>
    withRun(
      (state) =>
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const run = yield* ProductRun;
          const { plan, approvalRecord } = approvedPlan();
          yield* seed(store, plan, approvalRecord);
          const started = yield* run.startRun({
            planId: "plan-1",
            stepId: "impl-0",
            commandId: "cmd-1",
            projectId: PROJECT_ID,
            now: NOW,
          });
          const session = state.sessions.get(started.run.harnessSessionId!);
          if (!session) throw new Error("expected session");
          session.latestTurn = {
            state: "completed",
            turnId: "unrelated-turn",
            at: NOW,
            usage: { status: "complete", inputTokens: 900, outputTokens: 100 },
          };
          const refreshed = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
          assert.equal(refreshed.run.state, "needs-recovery-decision");
          assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
          assert.equal(
            refreshed.events.some((event) => event.kind === "completed"),
            false,
          );

          yield* run.forceTerminateRun({
            runId: "plan-1",
            stepId: "impl-0",
            decision: "cancelled",
            reason: "operation stop cannot be proven",
            acknowledgeProviderMayBeLive: true,
            now: NOW,
          });
          assert.equal(
            yield* run.confirmProviderStop({ runId: "plan-1", stepId: "impl-0", now: NOW }),
            false,
          );
          const terminal = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
          assert.equal(terminal.run.state, "cancelled");
          assert.equal(
            terminal.events.some((event) => event.kind === "completed"),
            false,
          );
          assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
        }),
      undefined,
      {
        inspectTerminalOutcome: (input) => {
          assert.equal(input.operationId, "cmd-1");
          return Effect.succeed(Option.none());
        },
      },
    ),
);

it.effect("a scoped terminal snapshot without this operation's receipt requires recovery", () => {
  let snapshot: HarnessSessionSnapshot | undefined;
  return withRun(
    (state) =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const run = yield* ProductRun;
        const { plan, approvalRecord } = approvedPlan();
        yield* seed(store, plan, approvalRecord);
        const started = yield* run.startRun({
          planId: "plan-1",
          stepId: "impl-0",
          commandId: "cmd-1",
          projectId: PROJECT_ID,
          now: NOW,
        });
        const raw = yield* makeFakeHarness(state)
          .inspectSession(started.run.harnessSessionId!)
          .pipe(Effect.orDie);
        assert.equal(Option.isSome(raw), true);
        if (Option.isNone(raw)) throw new Error("expected session");
        snapshot = {
          ...raw.value,
          latestTurn: undefined,
          session: { ...raw.value.session, state: "completed" },
        };
        const refreshed = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
        assert.equal(refreshed.run.state, "needs-recovery-decision");
        assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
        assert.equal(
          refreshed.events.some((event) => event.kind === "completed"),
          false,
        );
      }),
    undefined,
    {
      inspectSession: (_sessionId, operationId) => {
        assert.equal(operationId, "cmd-1");
        return Effect.succeed(snapshot ? Option.some(snapshot) : Option.none());
      },
    },
  );
});

it.effect("force terminate records `failed` when the operator chooses it", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      yield* run.forceTerminateRun({
        runId: "plan-1",
        stepId: "impl-0",
        decision: "failed",
        reason: "operator abandoned a wedged provider session",
        acknowledgeProviderMayBeLive: true,
        now: NOW,
      });
      const after = yield* run.getRun({ runId: "plan-1", stepId: "impl-0" });
      assert.equal(Option.isSome(after) ? after.value.run.state : "", "failed");
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
    }),
  ),
);

it.effect("force terminate requires explicit acknowledgement that the provider may be live", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const outcome = yield* Effect.exit(
        run.forceTerminateRun({
          runId: "plan-1",
          stepId: "impl-0",
          decision: "cancelled",
          reason: "provider silent",
          acknowledgeProviderMayBeLive: false,
          now: NOW,
        }),
      );
      assert.equal(failureKind(outcome), "operator-acknowledgement-required");
      // The live writer is never released silently.
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
    }),
  ),
);

it.effect("force terminate requires a reason", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const outcome = yield* Effect.exit(
        run.forceTerminateRun({
          runId: "plan-1",
          stepId: "impl-0",
          decision: "cancelled",
          reason: "   ",
          acknowledgeProviderMayBeLive: true,
          now: NOW,
        }),
      );
      assert.equal(failureKind(outcome), "reason-required");
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
    }),
  ),
);

it.effect("force terminate is refused once the run is already terminal", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const session = state.sessions.get(summary.run.harnessSessionId!);
      if (!session) throw new Error("expected a session");
      session.latestTurn = { state: "completed", turnId: "turn-1", at: NOW };
      yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      const outcome = yield* Effect.exit(
        run.forceTerminateRun({
          runId: "plan-1",
          stepId: "impl-0",
          decision: "cancelled",
          reason: "late",
          acknowledgeProviderMayBeLive: true,
          now: NOW,
        }),
      );
      assert.equal(failureKind(outcome), "run-already-terminal");
    }),
  ),
);

it.effect("the approved reasoning effort reaches the provider session", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const base = approvedPlan();
      const withEffort: Domain.StructuredPlan = {
        ...base.plan,
        steps: [
          {
            ...base.plan.steps[0]!,
            target: { ...base.plan.steps[0]!.target, reasoning: "high" },
          },
        ],
      };
      const fingerprint = Domain.computePlanFingerprint(withEffort);
      yield* store.savePlan(withEffort);
      yield* store.saveApproval(
        withEffort.planId,
        { ...base.approvalRecord, planFingerprint: fingerprint },
        NOW,
      );
      yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      assert.equal(state.calls.createSession[0]!.model.reasoning, "high");
    }),
  ),
);

it.effect("a prompter runs in the project root under a reader lease, not a worktree", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const base = approvedPlan();
      const promptStep: Domain.StructuredPlan["steps"][number] = {
        id: "prompt",
        objective: "produce an implementation prompt",
        roles: ["prompt-creator"],
        target: {
          ...base.plan.steps[0]!.target,
          agentProfile: "prompt-creator",
          worktreePolicy: { mode: "project-workspace" },
        },
        dependencies: [],
        requestedPermissions: [],
        risks: [],
      };
      const plan: Domain.StructuredPlan = { ...base.plan, steps: [promptStep] };
      yield* store.savePlan(plan);
      yield* store.saveApproval(
        plan.planId,
        { ...base.approvalRecord, planFingerprint: Domain.computePlanFingerprint(plan) },
        NOW,
      );
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "prompt",
        commandId: "cmd-prompt",
        projectId: PROJECT_ID,
        now: NOW,
      });
      // The project root, no worktree created, and no writer lease claimed.
      assert.equal(summary.run.worktreePath, "C:/repo");
      assert.equal(state.calls.createWorktree.length, 0);
      assert.equal(yield* store.isWriterHeld(PROJECT_ROOT), false);
      // A writer on its own worktree is unaffected by the reader session.
      const writer = yield* store.acquireWriter("C:/repo/other-wt", "plan-other", NOW);
      assert.equal(writer.ok, true);
    }),
  ),
);

it.effect("an implementer message is composed from a completed prompter handoff", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const base = approvedPlan();
      const promptStep: Domain.StructuredPlan["steps"][number] = {
        id: "prompt",
        objective: "produce an implementation prompt",
        roles: ["prompt-creator"],
        target: {
          ...base.plan.steps[0]!.target,
          agentProfile: "prompt-creator",
          worktreePolicy: { mode: "existing", worktreePath: "C:/repo/prompt-wt" },
        },
        dependencies: [],
        requestedPermissions: [],
        risks: [],
      };
      const implStep: Domain.StructuredPlan["steps"][number] = {
        ...base.plan.steps[0]!,
        dependencies: ["prompt"],
      };
      const plan: Domain.StructuredPlan = { ...base.plan, steps: [promptStep, implStep] };
      const fingerprint = Domain.computePlanFingerprint(plan);
      yield* store.savePlan(plan);
      yield* store.saveApproval(
        plan.planId,
        { ...base.approvalRecord, planFingerprint: fingerprint },
        NOW,
      );

      const promptSummary = yield* run.startRun({
        planId: "plan-1",
        stepId: "prompt",
        commandId: "cmd-prompt",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const promptSession = state.sessions.get(promptSummary.run.harnessSessionId!);
      if (!promptSession) throw new Error("expected a prompt session");
      promptSession.latestTurn = { state: "completed", turnId: "turn-prompt", at: NOW };
      yield* run.refreshRun({ runId: "plan-1", stepId: "prompt", now: NOW });
      yield* store.saveRunEvent("plan-1", {
        kind: "assistant-message",
        id: "assistant:prompt-1",
        at: NOW,
        sessionId: promptSummary.run.harnessSessionId!,
        text: "PROMPT OUTPUT: implement multiply(a,b) in calc.py",
      });

      yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-impl",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const implSend = state.calls.sendMessage.find((call) => call.operationId === "cmd-impl");
      assert.ok(implSend);
      assert.match(implSend.message, /Prompt handoff \(sha256:/);
      assert.match(implSend.message, /PROMPT OUTPUT: implement multiply/);
      assert.match(implSend.message, /Task objective: implement: add a small feature/);
    }),
  ),
);

it.effect("a reviewer message includes dependency identity and a bounded patch", () =>
  withRun(
    (state) =>
      Effect.gen(function* () {
        const store = yield* ProductStore;
        const run = yield* ProductRun;
        const base = approvedPlan();
        const implStep = base.plan.steps[0]!;
        const reviewerStep: Domain.StructuredPlan["steps"][number] = {
          id: "review",
          objective: "review: verify the implementer change",
          roles: ["reviewer"],
          target: {
            ...implStep.target,
            agentProfile: "reviewer",
            worktreePolicy: { mode: "project-workspace" },
          },
          dependencies: ["impl-0"],
          requestedPermissions: [],
          risks: [],
        };
        const plan: Domain.StructuredPlan = { ...base.plan, steps: [implStep, reviewerStep] };
        const fingerprint = Domain.computePlanFingerprint(plan);
        yield* store.savePlan(plan);
        yield* store.saveApproval(
          plan.planId,
          { ...base.approvalRecord, planFingerprint: fingerprint },
          NOW,
        );

        const implSummary = yield* run.startRun({
          planId: "plan-1",
          stepId: "impl-0",
          commandId: "cmd-impl",
          projectId: PROJECT_ID,
          now: NOW,
        });
        const implSession = state.sessions.get(implSummary.run.harnessSessionId!);
        if (!implSession) throw new Error("expected an implementer session");
        implSession.latestTurn = { state: "completed", turnId: "turn-impl", at: NOW };
        yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });

        yield* run.startRun({
          planId: "plan-1",
          stepId: "review",
          commandId: "cmd-review",
          projectId: PROJECT_ID,
          now: NOW,
        });
        const reviewSend = state.calls.sendMessage.find(
          (call) => call.operationId === "cmd-review",
        );
        assert.ok(reviewSend);
        const patch =
          "diff --git a/calc.py b/calc.py\n--- a/calc.py\n+++ b/calc.py\n@@ -1 +1 @@\n+multiply";
        assert.match(reviewSend.message, /Review handoff \(dependencies: 1/);
        assert.match(
          reviewSend.message,
          new RegExp(`worktree ${PINNED_WORKTREE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
        );
        assert.match(reviewSend.message, /baseline fake-baseline/);
        assert.match(reviewSend.message, /HEAD dep-head-abc/);
        assert.match(reviewSend.message, new RegExp(`patch sha256:${Domain.hashText(patch)}`));
        assert.match(reviewSend.message, /\+multiply/);
      }),
    undefined,
    {
      inspectWorktree: (_path, baseRef) =>
        Effect.succeed({
          head: baseRef !== undefined ? "dep-head-abc" : "fake-baseline",
          clean: true,
          ...(baseRef !== undefined
            ? {
                patch:
                  "diff --git a/calc.py b/calc.py\n--- a/calc.py\n+++ b/calc.py\n@@ -1 +1 @@\n+multiply",
              }
            : {}),
        }),
    },
  ),
);

it.effect("an implementer handoff does not repeat an objective the prompt already contains", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const base = approvedPlan();
      const objective = base.plan.steps[0]!.objective;
      const promptStep: Domain.StructuredPlan["steps"][number] = {
        id: "prompt",
        objective: "produce an implementation prompt",
        roles: ["prompt-creator"],
        target: {
          ...base.plan.steps[0]!.target,
          agentProfile: "prompt-creator",
          worktreePolicy: { mode: "existing", worktreePath: "C:/repo/prompt-wt" },
        },
        dependencies: [],
        requestedPermissions: [],
        risks: [],
      };
      const implStep: Domain.StructuredPlan["steps"][number] = {
        ...base.plan.steps[0]!,
        dependencies: ["prompt"],
      };
      const plan: Domain.StructuredPlan = { ...base.plan, steps: [promptStep, implStep] };
      const fingerprint = Domain.computePlanFingerprint(plan);
      yield* store.savePlan(plan);
      yield* store.saveApproval(
        plan.planId,
        { ...base.approvalRecord, planFingerprint: fingerprint },
        NOW,
      );
      const promptSummary = yield* run.startRun({
        planId: "plan-1",
        stepId: "prompt",
        commandId: "cmd-prompt",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const promptSession = state.sessions.get(promptSummary.run.harnessSessionId!);
      if (!promptSession) throw new Error("expected a prompt session");
      promptSession.latestTurn = { state: "completed", turnId: "turn-prompt", at: NOW };
      yield* run.refreshRun({ runId: "plan-1", stepId: "prompt", now: NOW });
      yield* store.saveRunEvent("plan-1", {
        kind: "assistant-message",
        id: "assistant:prompt-1",
        at: NOW,
        sessionId: promptSummary.run.harnessSessionId!,
        text: `Do this: ${objective}`,
      });
      yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-impl",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const implSend = state.calls.sendMessage.find((call) => call.operationId === "cmd-impl");
      assert.ok(implSend);
      assert.match(implSend.message, new RegExp(`${objective.length} duplicate chars omitted`));
      assert.equal(implSend.message.includes("Task objective:"), false);
      assert.equal(implSend.message.split(objective).length - 1, 1);
    }),
  ),
);

it.effect("provider failure is persisted and releases the lease only after terminal proof", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const session = state.sessions.get(summary.run.harnessSessionId!);
      if (!session) throw new Error("expected a session");
      session.latestTurn = { state: "failed", turnId: "turn-1", at: NOW, error: "boom" };
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
      const refreshed = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      assert.equal(refreshed.run.state, "failed");
      const dispatch = yield* store.getDispatch("plan-1", "impl-0");
      if (Option.isSome(dispatch)) assert.equal(dispatch.value.outcomeStatus, "failed");
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), false);
      const events = yield* store.listRunEvents("plan-1");
      assert.equal(
        events.some((event) => event.kind === "failed"),
        true,
      );
    }),
  ),
);

it.effect("completion persists the outcome and releases the lease", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const session = state.sessions.get(summary.run.harnessSessionId!);
      if (!session) throw new Error("expected a session");
      session.latestTurn = { state: "completed", turnId: "turn-1", at: NOW };
      const refreshed = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      assert.equal(refreshed.run.state, "completed");
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), false);
      const events = yield* store.listRunEvents("plan-1");
      assert.equal(
        events.some((event) => event.kind === "completed"),
        true,
      );
    }),
  ),
);

it.effect("provider completion does not create human acceptance", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const session = state.sessions.get(summary.run.harnessSessionId!);
      if (!session) throw new Error("expected a session");
      session.latestTurn = { state: "completed", turnId: "turn-1", at: NOW };
      const refreshed = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      assert.equal(refreshed.run.state, "completed");
      const acceptance = yield* store.loadAcceptance("plan-1");
      assert.equal(Option.isNone(acceptance), true);
    }),
  ),
);

it.effect("rejected and stale plans cannot dispatch", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan } = approvedPlan({ planId: "plan-rejected" });
      yield* store.savePlan({ ...plan, approval: { state: "rejected" } });
      const rejected = yield* Effect.exit(
        run.startRun({
          planId: "plan-rejected",
          stepId: "impl-0",
          commandId: "cmd-1",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      );
      assert.equal(failureKind(rejected), "unapproved");
      // Stale approval: the stored plan is immutable, so a mismatched
      // fingerprint can only arrive through an approval that was captured
      // against a different revision. Simulate that by saving an approved
      // plan with an approval record bound to a different fingerprint.
      const { plan: stale, approvalRecord } = approvedPlan({ planId: "plan-stale" });
      yield* store.savePlan(stale);
      yield* store.saveApproval(stale.planId, approvalRecord, NOW);
      const staleApproval: Domain.PlanApproval = {
        ...approvalRecord,
        planFingerprint: "a".repeat(64),
      };
      yield* store.saveApproval(stale.planId, staleApproval, NOW);
      const staleOutcome = yield* Effect.exit(
        run.startRun({
          planId: "plan-stale",
          stepId: "impl-0",
          commandId: "cmd-1",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      );
      assert.equal(failureKind(staleOutcome), "stale-approval");
      assert.equal(state.calls.sendMessage.length, 0);
    }),
  ),
);

it.effect("normalized event output contains no credential or raw secret fields", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const summary = yield* run.startRun({
        planId: "plan-1",
        stepId: "impl-0",
        commandId: "cmd-1",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const session = state.sessions.get(summary.run.harnessSessionId!);
      if (!session) throw new Error("expected a session");
      session.pendingPermission = {
        requestId: "perm-1",
        permission: "run tests",
        justification: "run the suite",
        options: [{ decision: "accept" }],
        at: NOW,
      };
      session.messages = [
        ...session.messages,
        { id: "m-1", role: "assistant", text: "done", at: NOW },
      ];
      yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
      const events = yield* store.listRunEvents("plan-1");
      const strings: Array<string> = [];
      for (const event of events) collectStrings(event, strings);
      const serialized = strings.join(" ").toLowerCase();
      for (const secret of [
        "credential",
        "apikey",
        "token",
        "password",
        "secret",
        "authorization",
      ]) {
        assert.equal(serialized.includes(secret), false, `secret ${secret}`);
      }
    }),
  ),
);

it.effect("approval and plan transition are atomic", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "product-approval-"));
      const dbPath = NodePath.join(dir, "state.sqlite");
      const layer = ProductStoreLive.pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );
      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;

          const unknown = yield* Effect.exit(
            store.saveApprovalAtomic(
              "plan-missing",
              { state: "approved", planFingerprint: "x" },
              NOW,
            ),
          );
          assert.equal(Exit.isFailure(unknown), true);
          assert.equal(Option.isNone(yield* store.loadPlan("plan-missing")), true);
          assert.equal(Option.isNone(yield* store.loadApproval("plan-missing")), true);

          const { plan } = approvedPlan({ planId: "plan-atomic" });
          yield* store.savePlan({ ...plan, approval: { state: "rejected" } });
          const invalid = yield* Effect.exit(
            store.saveApprovalAtomic(
              "plan-atomic",
              { state: "approved", approvedBy: "operator", planFingerprint: "x" },
              NOW,
            ),
          );
          assert.equal(Exit.isFailure(invalid), true);
          const planAfter = yield* store.loadPlan("plan-atomic");
          if (Option.isSome(planAfter)) assert.equal(planAfter.value.approval.state, "rejected");
          assert.equal(Option.isNone(yield* store.loadApproval("plan-atomic")), true);

          const fresh = approvedPlan({ planId: "plan-ok" });
          yield* store.savePlan(fresh.plan);
          yield* store.saveApprovalAtomic(fresh.plan.planId, fresh.approvalRecord, NOW);
          const stored = yield* store.loadPlan("plan-ok");
          if (Option.isSome(stored)) assert.equal(stored.value.approval.state, "approved");
          const storedApproval = yield* store.loadApproval("plan-ok");
          assert.equal(Option.isSome(storedApproval), true);
          if (Option.isSome(storedApproval)) {
            assert.equal(storedApproval.value.state, "approved");
            assert.equal(
              storedApproval.value.planFingerprint,
              Domain.computePlanFingerprint(fresh.plan),
            );
          }
        }),
        layer,
      );
    }).pipe(Effect.orDie),
  ),
);

it.effect("unknown resume identity fails rather than creating a session", () =>
  Effect.gen(function* () {
    const state = makeState();
    const harness = makeFakeHarness(state);
    const unknown = yield* harness.inspectSession("fake-session-does-not-exist");
    assert.equal(Option.isNone(unknown), true);
    assert.equal(state.sessions.size, 0);
  }),
);
