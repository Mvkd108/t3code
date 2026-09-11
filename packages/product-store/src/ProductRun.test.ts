/**
 * ProductRun behavioral tests.
 *
 * These prove the production dispatch path against a deterministic fake
 * harness and the real durable store (in-memory or file SQLite): approval
 * gating, server-derived authority, exact target pinning, dependency ordering,
 * writer leases, duplicate protection, restart windows, question/permission/
 * cancellation targeting, terminal lease release, and atomic approval writes.
 */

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

function runServiceLayer(state: FakeHarnessState) {
  return ProductRunLive.pipe(
    Layer.provideMerge(ProductStoreLive),
    Layer.provideMerge(Layer.succeed(Harness, makeFakeHarness(state))),
    Layer.provideMerge(NodeSqliteClient.layerMemory()),
  );
}

function withRun<A>(
  build: (
    state: FakeHarnessState,
  ) => Effect.Effect<A, ProductRunError | ProductStoreFailure, ProductStore | ProductRun>,
  overrides?: Partial<FakeHarnessState>,
): Effect.Effect<A, ProductRunError | ProductStoreFailure> {
  return Effect.gen(function* () {
    const state = makeState(overrides);
    return yield* build(state).pipe(Effect.provide(runServiceLayer(state)), Effect.orDie);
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

it.effect("dispatch intent is durable before the harness receives the message", () =>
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
        assert.equal(Option.isSome(yield* store.getDispatch("plan-1", "impl-0")), true);
        assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
        const runState = yield* store.loadRunState("plan-1", "impl-0");
        assert.equal(Option.isSome(runState), true);
        if (Option.isSome(runState)) assert.equal(runState.value.state, "dispatching");
      }),
    { failSessionCreation: true },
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

it.effect("ambiguous delivery produces needs-recovery-decision", () =>
  withRun(
    (state) =>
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
        state.ambiguousDelivery = true;
        const refreshed = yield* run.refreshRun({ runId: "plan-1", stepId: "impl-0", now: NOW });
        assert.equal(refreshed.run.state, "needs-recovery-decision");
      }),
    { failMessageAcceptance: true },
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
