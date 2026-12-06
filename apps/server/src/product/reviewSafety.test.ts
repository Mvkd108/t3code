// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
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
} from "@review-workspace-next/product-store";
import type { ProductStoreFailure } from "@review-workspace-next/product-store";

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
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  );
}

function withRun<A, E>(
  build: (state: FakeHarnessState) => Effect.Effect<A, E, ProductStore | ProductRun>,
  overrides?: Partial<FakeHarnessState>,
): Effect.Effect<A> {
  return Effect.gen(function* () {
    const state = makeState(overrides);
    return yield* build(state).pipe(Effect.provide(runServiceLayer(state)), Effect.orDie);
  });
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

import { Verification, VerificationLive } from "./verification.ts";

function auditRun(plan: Domain.StructuredPlan, stepId: string) {
  const step = plan.steps.find((s) => s.id === stepId)!;
  return {
    runId: plan.planId,
    planId: plan.planId,
    stepId,
    planFingerprint: Domain.computePlanFingerprint(plan),
    commandId: `${plan.planId}::${stepId}`,
    projectId: PROJECT_ID,
    worktreePath:
      step.target.worktreePolicy.mode === "existing"
        ? step.target.worktreePolicy.worktreePath
        : PINNED_WORKTREE,
    providerInstanceId: "fictional-orbit",
    providerModelId: "orbit-nova-9",
    message: step.objective,
    state: "completed" as const,
    createdAt: NOW,
    updatedAt: NOW,
    terminalAt: NOW,
  };
}

it.effect("failed dependency must block direct start", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan({
        extraSteps: [
          {
            id: "impl-1",
            objective: "dependent",
            dependencies: ["impl-0"],
            worktree: "C:/repo/second",
          },
        ],
      });
      yield* seed(store, plan, approvalRecord);
      yield* store.saveRunState({ ...auditRun(plan, "impl-0"), state: "failed" });
      yield* Effect.exit(
        run.startRun({
          planId: plan.planId,
          stepId: "impl-1",
          commandId: "cmd-next",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      );
      assert.equal(state.calls.sendMessage.length, 0);
    }),
  ),
);

it.effect("concurrent steps must obey one-call budget", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const original = approvedPlan({
        extraSteps: [
          { id: "impl-1", objective: "parallel", dependencies: [], worktree: "C:/repo/second" },
        ],
      });
      const plan = { ...original.plan, budget: { maxAgentCalls: 1 } };
      yield* seed(store, plan, {
        ...original.approvalRecord,
        planFingerprint: Domain.computePlanFingerprint(plan),
      });
      yield* Effect.forEach(
        plan.steps,
        (step) =>
          Effect.exit(
            run.startRun({
              planId: plan.planId,
              stepId: step.id,
              commandId: `cmd-${step.id}`,
              projectId: PROJECT_ID,
              now: NOW,
            }),
          ),
        { concurrency: "unbounded" },
      );
      assert.equal(state.calls.sendMessage.length, 1);
    }),
  ),
);

it.effect("plan spend must count each session once", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const original = approvedPlan({
        extraSteps: [
          { id: "impl-1", objective: "second", dependencies: [], worktree: "C:/repo/second" },
        ],
      });
      const plan = { ...original.plan, budget: { maxCostUsd: 5 } };
      yield* seed(store, plan, {
        ...original.approvalRecord,
        planFingerprint: Domain.computePlanFingerprint(plan),
      });
      for (const [index, step] of plan.steps.entries()) {
        yield* store.saveRunState({
          ...auditRun(plan, step.id),
          harnessSessionId: `session-${index}`,
        });
        yield* store.saveRunEvent(plan.planId, {
          kind: "completed",
          id: `audit-complete-${index}`,
          sessionId: `session-${index}`,
          at: NOW,
          usage: { status: "complete", inputTokens: 1, outputTokens: 1, totalCostUsd: index + 1 },
        });
      }
      const budget = yield* store.evaluatePlanBudget(plan.planId);
      assert.equal(budget.exceeded, false);
    }),
  ),
);

it.effect("latest evidence must belong to the selected step", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const verification = yield* Verification;
      const { plan, approvalRecord } = approvedPlan({
        extraSteps: [
          { id: "impl-1", objective: "second", dependencies: [], worktree: "C:/repo/second" },
        ],
      });
      yield* seed(store, plan, approvalRecord);
      for (const [index, step] of plan.steps.entries()) {
        yield* store.saveRunState(auditRun(plan, step.id));
        yield* store.saveEvidence({
          stepId: step.id,
          evidenceId: `audit-${step.id}`,
          runId: plan.planId,
          sessionId: `session-${index}`,
          projectId: PROJECT_ID,
          worktreePath: index === 0 ? PINNED_WORKTREE : "C:/repo/second",
          baseRef: "base",
          currentRef: "working-tree",
          diffFingerprint: `fp-${index}`,
          changedFiles: [],
          conflicts: [],
          trustedCheckResults: [],
          reviewFindings: [],
          capturedAt: `2026-09-30T00:00:0${index}.000Z`,
        });
      }
      const evidence = yield* verification.latestEvidence(plan.planId, "impl-0");
      assert.equal(Option.getOrUndefined(evidence)?.evidenceId, "audit-impl-0");
    }).pipe(Effect.provide(VerificationLive)),
  ),
);
import * as NodeChildProcess from "node:child_process";
import { Platform as HostProcessPlatform } from "@t3tools/shared/HostProcess";
import * as GitEvidence from "./gitEvidence.ts";
function gitFixture() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-audit-"));
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: "pipe",
    });
  git("init");
  NodeFS.writeFileSync(NodePath.join(root, "blob.bin"), Buffer.from([0, 1, 2]));
  git("add", ".");
  git(
    "-c",
    "user.name=Audit",
    "-c",
    "user.email=audit@local",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "baseline",
  );
  return { root, git };
}

it.effect("binary content edits must change evidence identity", () =>
  Effect.gen(function* () {
    const { root } = gitFixture();
    try {
      NodeFS.writeFileSync(NodePath.join(root, "blob.bin"), Buffer.from([0, 3, 4]));
      const before = yield* GitEvidence.changedFileIdentities(root, ["blob.bin"], []);
      NodeFS.writeFileSync(NodePath.join(root, "blob.bin"), Buffer.from([0, 5, 6]));
      const after = yield* GitEvidence.changedFileIdentities(root, ["blob.bin"], []);
      assert.notEqual(before[0]!.patchHash, after[0]!.patchHash);
    } finally {
      if (
        NodePath.dirname(root) !== NodeOS.tmpdir() ||
        !NodePath.basename(root).startsWith("review-audit-")
      )
        throw new Error("unsafe cleanup");
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("reverification must retain blocking findings", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const verification = yield* Verification;
      const { root } = gitFixture();
      try {
        const { plan, approvalRecord } = approvedPlan({ worktree: root });
        yield* seed(store, plan, approvalRecord);
        yield* store.saveRunState(auditRun(plan, "impl-0"));
        yield* verification.verifyRun({ runId: plan.planId, stepId: "impl-0", now: NOW });
        yield* store.appendReviewFinding(plan.planId, {
          id: "blocking",
          severity: "blocking",
          summary: "Unfixed defect",
        });
        assert.equal(
          (yield* verification.canAccept({ runId: plan.planId, stepId: "impl-0", now: NOW }))
            .allowed,
          false,
        );
        yield* verification.verifyRun({ runId: plan.planId, stepId: "impl-0", now: NOW });
        assert.equal(
          (yield* verification.canAccept({ runId: plan.planId, stepId: "impl-0", now: NOW }))
            .allowed,
          false,
        );
      } finally {
        if (
          NodePath.dirname(root) !== NodeOS.tmpdir() ||
          !NodePath.basename(root).startsWith("review-audit-")
        )
          throw new Error("unsafe cleanup");
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(VerificationLive)),
  ),
);

it.effect("linked unexecuted correction must still block acceptance", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const verification = yield* Verification;
      const { root } = gitFixture();
      try {
        const { plan, approvalRecord } = approvedPlan({ worktree: root });
        yield* seed(store, plan, approvalRecord);
        yield* store.saveRunState(auditRun(plan, "impl-0"));
        yield* verification.verifyRun({ runId: plan.planId, stepId: "impl-0", now: NOW });
        yield* store.appendReviewFinding(plan.planId, {
          id: "blocking",
          severity: "blocking",
          summary: "Unfixed defect",
        });
        yield* store.markFindingsCorrected(plan.planId, ["blocking"], "unexecuted-correction");
        assert.equal(
          (yield* verification.canAccept({ runId: plan.planId, stepId: "impl-0", now: NOW }))
            .allowed,
          false,
        );
      } finally {
        if (
          NodePath.dirname(root) !== NodeOS.tmpdir() ||
          !NodePath.basename(root).startsWith("review-audit-")
        )
          throw new Error("unsafe cleanup");
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(VerificationLive)),
  ),
);
it.effect("recovery waits for an active session creation without sending twice", () =>
  Effect.gen(function* () {
    const state = makeState();
    const fake = makeFakeHarness(state);
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const custom = {
      ...fake,
      createSession: (input: Parameters<typeof fake.createSession>[0]) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(release);
          return yield* fake.createSession(input);
        }),
    };
    const layer = ProductRunLive.pipe(
      Layer.provideMerge(ProductStoreLive),
      Layer.provideMerge(Layer.succeed(Harness, custom)),
      Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    );
    yield* Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const starting = yield* run
        .startRun({
          planId: plan.planId,
          stepId: "impl-0",
          commandId: "audit-race",
          projectId: PROJECT_ID,
          now: NOW,
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      const refreshEntered = yield* Deferred.make<void>();
      const refreshing = yield* Deferred.succeed(refreshEntered, undefined).pipe(
        Effect.andThen(run.refreshRun({ runId: plan.planId, stepId: "impl-0", now: NOW })),
        Effect.forkChild,
      );
      yield* Deferred.await(refreshEntered);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(starting);
      yield* Fiber.join(refreshing);
      assert.equal(state.calls.sendMessage.length, 1);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("parallel async worktree allocation must obey budget", () =>
  Effect.gen(function* () {
    const state = makeState();
    const fake = makeFakeHarness(state);
    const custom = {
      ...fake,
      createWorktree: (input: Parameters<typeof fake.createWorktree>[0]) =>
        Effect.yieldNow.pipe(Effect.andThen(fake.createWorktree(input))),
    };
    const layer = ProductRunLive.pipe(
      Layer.provideMerge(ProductStoreLive),
      Layer.provideMerge(Layer.succeed(Harness, custom)),
      Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    );
    yield* Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const original = approvedPlan({
        createIsolated: true,
        extraSteps: [{ id: "impl-1", objective: "parallel", dependencies: [] }],
      });
      const plan = { ...original.plan, budget: { maxAgentCalls: 1 } };
      yield* seed(store, plan, {
        ...original.approvalRecord,
        planFingerprint: Domain.computePlanFingerprint(plan),
      });
      yield* Effect.forEach(
        plan.steps,
        (step) =>
          Effect.exit(
            run.startRun({
              planId: plan.planId,
              stepId: step.id,
              commandId: `cmd-${step.id}`,
              projectId: PROJECT_ID,
              now: NOW,
            }),
          ),
        { concurrency: "unbounded" },
      );
      assert.equal(state.calls.sendMessage.length, 1);
    }).pipe(Effect.provide(layer));
  }),
);
it.effect("changed required check definition must invalidate pass", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const verification = yield* Verification;
      const { root } = gitFixture();
      try {
        const original = approvedPlan({ worktree: root });
        const plan = {
          ...original.plan,
          steps: original.plan.steps.map((step) => ({ ...step, requiredChecks: ["check-1"] })),
        };
        yield* seed(store, plan, {
          ...original.approvalRecord,
          planFingerprint: Domain.computePlanFingerprint(plan),
        });
        yield* store.saveRunState(auditRun(plan, "impl-0"));
        const config = {
          checkId: "check-1",
          command: [process.execPath, "-e", "process.exit(0)"],
          directory: root,
          timeoutMs: 1000,
          environment: [],
          required: true,
        };
        yield* store.saveCheckDefinition(
          { ...config, definitionHash: Domain.computeDefinitionHash(config) },
          NOW,
        );
        yield* verification.verifyRun({ runId: plan.planId, stepId: "impl-0", now: NOW });
        const changed = { ...config, command: [process.execPath, "-e", "process.exit(1)"] };
        yield* store.saveCheckDefinition(
          { ...changed, definitionHash: Domain.computeDefinitionHash(changed) },
          NOW,
        );
        assert.equal(
          (yield* verification.canAccept({ runId: plan.planId, stepId: "impl-0", now: NOW }))
            .allowed,
          false,
        );
      } finally {
        if (
          NodePath.dirname(root) !== NodeOS.tmpdir() ||
          !NodePath.basename(root).startsWith("review-audit-")
        )
          throw new Error("unsafe cleanup");
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(VerificationLive)),
  ),
);

import { BrowserChecks, BrowserChecksLive, BrowserCheckExecutor } from "./browserChecks.ts";
it.effect("editing browser assertions must invalidate replay", () =>
  withRun(() => {
    let opens = 0;
    const { root } = gitFixture();
    const layer = BrowserChecksLive.pipe(
      Layer.provideMerge(VerificationLive),
      Layer.provideMerge(
        Layer.succeed(BrowserCheckExecutor, {
          open: () =>
            Effect.sync(() => {
              opens++;
              return {
                browserVersion: "audit",
                navigate: async () => {},
                click: async () => {},
                fill: async () => {},
                press: async () => {},
                pageUrl: async () => "http://127.0.0.1:3000/",
                assertVisible: async (locator) =>
                  locator.kind === "testId" && locator.testId === "present",
                assertText: async () => true,
                captureScreenshot: async () => null,
              };
            }),
        }),
      ),
    );
    return Effect.gen(function* () {
      const store = yield* ProductStore;
      const browser = yield* BrowserChecks;
      const { plan, approvalRecord } = approvedPlan({ worktree: root });
      yield* seed(store, plan, approvalRecord);
      yield* store.saveRunState(auditRun(plan, "impl-0"));
      const verification = yield* Verification;
      yield* verification.verifyRun({ runId: plan.planId, stepId: "impl-0", now: NOW });
      const recipe: Domain.BrowserCheckRecipe = {
        recipeId: "audit-recipe",
        runId: plan.planId,
        stepId: "impl-0",
        worktreePath: root,
        start: { kind: "url", url: "http://127.0.0.1:3000" },
        viewport: { width: 900, height: 800 },
        actions: [],
        assertions: [{ kind: "visible", locator: { kind: "testId", testId: "present" } }],
        screenshotPolicy: "never",
      };
      yield* browser.saveRecipe(recipe, NOW);
      yield* browser.run(plan.planId, "impl-0", recipe.recipeId, NOW);
      yield* browser.saveRecipe(
        {
          ...recipe,
          assertions: [{ kind: "visible", locator: { kind: "testId", testId: "missing" } }],
        },
        NOW,
      );
      const result = yield* browser.run(plan.planId, "impl-0", recipe.recipeId, NOW);
      assert.equal(opens, 2);
      assert.equal(result.result, "failed");
    }).pipe(
      Effect.provide(layer),
      Effect.ensuring(
        Effect.sync(() => {
          if (NodePath.dirname(root) !== NodeOS.tmpdir()) throw new Error("unsafe cleanup");
          NodeFS.rmSync(root, { recursive: true, force: true });
        }),
      ),
    );
  }),
);

it.effect("cancellation during session creation fences delivery and cannot be overwritten", () =>
  Effect.gen(function* () {
    const state = makeState();
    const fake = makeFakeHarness(state);
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const custom = {
      ...fake,
      createSession: (input: Parameters<typeof fake.createSession>[0]) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(release);
          return yield* fake.createSession(input);
        }),
    };
    const layer = ProductRunLive.pipe(
      Layer.provideMerge(ProductStoreLive),
      Layer.provideMerge(Layer.succeed(Harness, custom)),
      Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    );
    yield* Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const start = yield* Effect.exit(
        run.startRun({
          planId: plan.planId,
          stepId: "impl-0",
          commandId: "cancel-race",
          projectId: PROJECT_ID,
          now: NOW,
        }),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      yield* store.setPipelineState(plan.planId, "cancelled", NOW);
      yield* store.setPipelineState(plan.planId, "running", NOW);
      assert.equal(
        Option.getOrUndefined(yield* store.loadPipelineState(plan.planId))?.state,
        "cancelled",
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(start);
      assert.equal(state.calls.sendMessage.length, 0);
      assert.equal(
        Option.getOrUndefined(yield* store.loadRunState(plan.planId, "impl-0"))?.state,
        "cancelled",
      );
      assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), false);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "an uncertain send error retains the writer lease and is recovered without another send",
  () =>
    Effect.gen(function* () {
      const state = makeState();
      const fake = makeFakeHarness(state);
      const custom = {
        ...fake,
        sendMessage: (input: Parameters<typeof fake.sendMessage>[0]) =>
          fake.sendMessage(input).pipe(
            Effect.andThen(
              Effect.fail({
                kind: "provider-failed" as const,
                detail: "connection lost after acceptance",
              }),
            ),
          ),
      };
      const layer = ProductRunLive.pipe(
        Layer.provideMerge(ProductStoreLive),
        Layer.provideMerge(Layer.succeed(Harness, custom)),
        Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
      );
      yield* Effect.gen(function* () {
        const store = yield* ProductStore;
        const run = yield* ProductRun;
        const { plan, approvalRecord } = approvedPlan();
        yield* seed(store, plan, approvalRecord);
        yield* Effect.exit(
          run.startRun({
            planId: plan.planId,
            stepId: "impl-0",
            commandId: "uncertain",
            projectId: PROJECT_ID,
            now: NOW,
          }),
        );
        assert.equal(yield* store.isWriterHeld(PINNED_WORKTREE), true);
        assert.equal(
          Option.getOrUndefined(yield* store.loadRunState(plan.planId, "impl-0"))?.state,
          "needs-recovery-decision",
        );
        yield* run.refreshRun({ runId: plan.planId, stepId: "impl-0", now: NOW });
        assert.equal(state.calls.sendMessage.length, 1);
      }).pipe(Effect.provide(layer));
    }),
);

import { PipelineScheduler, PipelineSchedulerLive } from "@review-workspace-next/product-store";
it.effect("a call-budget pause resumes after an operator override", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const scheduler = yield* PipelineScheduler;
      const original = approvedPlan({
        extraSteps: [
          { id: "impl-1", objective: "parallel", dependencies: [], worktree: "C:/repo/second" },
        ],
      });
      const plan = { ...original.plan, budget: { maxAgentCalls: 1 } };
      yield* seed(store, plan, {
        ...original.approvalRecord,
        planFingerprint: Domain.computePlanFingerprint(plan),
      });
      yield* scheduler.startPipeline(plan.planId, NOW);
      assert.equal((yield* store.listRunsByPlan(plan.planId)).length, 1);
      assert.equal(state.calls.sendMessage.length, 1);
      yield* store.saveBudgetOverride(plan.planId, NOW, "operator approved the extra call");
      yield* scheduler.startPipeline(plan.planId, NOW);
      assert.equal(state.calls.sendMessage.length, 2);
    }).pipe(Effect.provide(PipelineSchedulerLive)),
  ),
);

it.effect("Git evidence includes committed changes and preserves unusual paths", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const verification = yield* Verification;
      const { root, git } = gitFixture();
      try {
        const baselineRef = git("rev-parse", "HEAD").trim();
        const unusualPath = " spaced-λ.txt";
        NodeFS.writeFileSync(NodePath.join(root, unusualPath), "committed implementation");
        git("add", ".");
        git(
          "-c",
          "user.name=Audit",
          "-c",
          "user.email=audit@local",
          "-c",
          "commit.gpgsign=false",
          "commit",
          "-m",
          "agent change",
        );
        const { plan, approvalRecord } = approvedPlan({ worktree: root });
        yield* seed(store, plan, approvalRecord);
        yield* store.saveRunState({ ...auditRun(plan, "impl-0"), baselineRef });
        const evidence = yield* verification.verifyRun({
          runId: plan.planId,
          stepId: "impl-0",
          now: NOW,
        });
        assert.deepEqual(evidence.changedFiles, [unusualPath]);
        assert.equal(
          (yield* verification.perFileDiff(plan.planId, "impl-0", unusualPath)).diff.includes(
            "committed implementation",
          ),
          true,
        );
        yield* verification.setFileReviewed(plan.planId, "impl-0", unusualPath, true, NOW);
        assert.equal(
          (yield* verification.reviewDetail(plan.planId, "impl-0")).reviewedFiles.length,
          1,
        );
      } finally {
        if (NodePath.dirname(root) !== NodeOS.tmpdir()) throw new Error("unsafe cleanup");
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(VerificationLive)),
  ),
);

it.effect("step review decisions and markers remain independent", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      yield* store.saveAcceptance({
        runId: "siblings",
        stepId: "a",
        accepted: true,
        decidedAt: NOW,
        decidedBy: "operator",
      });
      yield* store.saveAcceptance({
        runId: "siblings",
        stepId: "b",
        accepted: false,
        decidedAt: NOW,
        decidedBy: "operator",
      });
      assert.equal(
        Option.getOrUndefined(yield* store.loadAcceptance("siblings", "a"))?.accepted,
        true,
      );
      assert.equal(
        Option.getOrUndefined(yield* store.loadAcceptance("siblings", "b"))?.accepted,
        false,
      );
      assert.equal(Option.isNone(yield* store.loadAcceptance("siblings")), true);
      yield* store.saveReviewedFile("siblings", "same.txt", "patch-a", NOW, "a");
      assert.equal((yield* store.loadReviewedFiles("siblings", "b")).length, 0);
    }),
  ),
);

it.effect("reviewer receives the actual dependency patch and baseline", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const original = approvedPlan({
        extraSteps: [
          {
            id: "review",
            objective: "review",
            dependencies: ["impl-0"],
            worktree: "C:/repo/reader",
          },
        ],
      });
      const plan = {
        ...original.plan,
        steps: original.plan.steps.map((step) =>
          step.id === "review"
            ? {
                ...step,
                roles: ["reviewer"],
                target: {
                  ...step.target,
                  agentProfile: "reviewer",
                  worktreePolicy: { mode: "project-workspace" as const },
                },
              }
            : step,
        ),
      };
      yield* seed(store, plan, {
        ...original.approvalRecord,
        planFingerprint: Domain.computePlanFingerprint(plan),
      });
      yield* store.saveRunState({ ...auditRun(plan, "impl-0"), baselineRef: "writer-baseline" });
      yield* run.startRun({
        planId: plan.planId,
        stepId: "review",
        commandId: "review-patch",
        projectId: PROJECT_ID,
        now: NOW,
      });
      assert.equal(state.calls.sendMessage[0]?.message.includes("writer-baseline"), true);
      assert.equal(state.calls.sendMessage[0]?.message.includes("fake dependency changes"), true);
    }),
  ),
);

it.effect("a physical worktree alias cannot acquire a second writer", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-audit-"));
      try {
        const actual = NodePath.join(root, "actual");
        const alias = NodePath.join(root, "alias");
        NodeFS.mkdirSync(actual);
        NodeFS.symlinkSync(
          actual,
          alias,
          HostProcessPlatform.defaultValue() === "win32" ? "junction" : "dir",
        );
        assert.equal((yield* store.acquireWriter(actual, "first", NOW)).ok, true);
        assert.equal((yield* store.acquireWriter(alias, "second", NOW)).ok, false);
      } finally {
        if (NodePath.dirname(root) !== NodeOS.tmpdir()) throw new Error("unsafe cleanup");
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }),
  ),
);

it.effect("a correction resolves a finding only while its human-accepted evidence is current", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const verification = yield* Verification;
      const { root, git } = gitFixture();
      try {
        const original = approvedPlan({ worktree: root });
        const baselineRef = git("rev-parse", "HEAD").trim();
        yield* seed(store, original.plan, original.approvalRecord);
        yield* store.saveRunState({ ...auditRun(original.plan, "impl-0"), baselineRef });
        yield* verification.verifyRun({ runId: original.plan.planId, stepId: "impl-0", now: NOW });
        yield* store.appendReviewFinding(
          original.plan.planId,
          { id: "fix", severity: "blocking", summary: "fix it", correctionRunId: "correction" },
          "impl-0",
        );
        const correction = {
          ...approvedPlan({ planId: "correction", worktree: root }).plan,
          parentRunId: original.plan.planId,
          parentStepId: "impl-0",
        };
        yield* store.savePlan(correction);
        yield* store.saveRunState({ ...auditRun(correction, "impl-0"), baselineRef });
        const evidence = yield* verification.verifyRun({
          runId: correction.planId,
          stepId: "impl-0",
          now: NOW,
        });
        assert.equal(
          (yield* verification.canAccept({
            runId: original.plan.planId,
            stepId: "impl-0",
            now: NOW,
          })).allowed,
          false,
        );
        yield* store.saveAcceptance({
          runId: correction.planId,
          stepId: "impl-0",
          accepted: true,
          diffFingerprint: evidence.diffFingerprint,
          decidedBy: "operator",
          decidedAt: NOW,
        });
        assert.equal(
          (yield* verification.canAccept({
            runId: original.plan.planId,
            stepId: "impl-0",
            now: NOW,
          })).allowed,
          true,
        );
        NodeFS.writeFileSync(NodePath.join(root, "after.txt"), "changed after acceptance");
        yield* verification.verifyRun({ runId: original.plan.planId, stepId: "impl-0", now: NOW });
        assert.equal(
          (yield* verification.canAccept({
            runId: original.plan.planId,
            stepId: "impl-0",
            now: NOW,
          })).allowed,
          false,
        );
      } finally {
        if (NodePath.dirname(root) !== NodeOS.tmpdir()) throw new Error("unsafe cleanup");
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(VerificationLive)),
  ),
);

it.effect("late terminal usage enriches one receipt instead of being lost or doubled", () =>
  withRun((state) =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const run = yield* ProductRun;
      const { plan, approvalRecord } = approvedPlan();
      yield* seed(store, plan, approvalRecord);
      const started = yield* run.startRun({
        planId: plan.planId,
        stepId: "impl-0",
        commandId: "late-usage",
        projectId: PROJECT_ID,
        now: NOW,
      });
      const sessionId = started.run.harnessSessionId!;
      const session = state.sessions.get(sessionId)!;
      session.latestTurn = { state: "completed", turnId: "terminal-usage", at: NOW };
      yield* run.refreshRun({ runId: plan.planId, stepId: "impl-0", now: NOW });
      session.latestTurn = {
        ...session.latestTurn,
        usage: { status: "complete", inputTokens: 10, outputTokens: 2, totalCostUsd: 0.1 },
      };
      yield* run.getRun({ runId: plan.planId, stepId: "impl-0" });
      yield* run.getRun({ runId: plan.planId, stepId: "impl-0" });
      const events = yield* store.listRunEvents(plan.planId);
      const completed = events.filter((event) => event.kind === "completed");
      assert.equal(completed.length, 1);
      assert.equal(completed[0]?.usage?.inputTokens, 10);
    }),
  ),
);

it.effect("failed-turn reported spend still consumes the plan budget", () =>
  withRun(() =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const original = approvedPlan();
      const plan = { ...original.plan, budget: { maxCostUsd: 1 } };
      yield* seed(store, plan);
      yield* store.saveRunState({
        ...auditRun(plan, "impl-0"),
        state: "failed",
        harnessSessionId: "failed-spend",
      });
      yield* store.saveRunEvent(plan.planId, {
        kind: "failed",
        id: "failed-spend",
        sessionId: "failed-spend",
        at: NOW,
        error: "failed after work",
        usage: { status: "complete", inputTokens: 10, outputTokens: 2, totalCostUsd: 2 },
      });
      assert.equal((yield* store.evaluatePlanBudget(plan.planId)).exceeded, true);
    }),
  ),
);

it.effect(
  "execution timeout requests cancellation once and keeps the lease until stop is proven",
  () =>
    Effect.gen(function* () {
      const state = makeState();
      const fake = makeFakeHarness(state);
      const custom = {
        ...fake,
        cancelOperation: (input: Parameters<typeof fake.cancelOperation>[0]) => {
          state.calls.cancelOperation.push(input);
          return Effect.void;
        },
      };
      const layer = ProductRunLive.pipe(
        Layer.provideMerge(ProductStoreLive),
        Layer.provideMerge(Layer.succeed(Harness, custom)),
        Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
      );
      yield* Effect.gen(function* () {
        const store = yield* ProductStore;
        const run = yield* ProductRun;
        const original = approvedPlan();
        const plan = {
          ...original.plan,
          steps: original.plan.steps.map((step) => ({ ...step, executionTimeoutMs: 1000 })),
        };
        yield* seed(store, plan, {
          ...original.approvalRecord,
          planFingerprint: Domain.computePlanFingerprint(plan),
        });
        const started = yield* run.startRun({
          planId: plan.planId,
          stepId: "impl-0",
          commandId: "timeout-proof",
          projectId: PROJECT_ID,
          now: NOW,
        });
        const now = "2026-09-11T00:00:02.000Z";
        yield* run.refreshRun({ runId: plan.planId, stepId: "impl-0", now });
        yield* run.refreshRun({ runId: plan.planId, stepId: "impl-0", now });
        assert.equal(state.calls.cancelOperation.length, 1);
        assert.equal((yield* store.loadActiveLeases()).length, 1);
        const session = state.sessions.get(started.run.harnessSessionId!)!;
        session.latestTurn = { state: "cancelled", turnId: "timeout-proof", at: now };
        const stopped = yield* run.refreshRun({ runId: plan.planId, stepId: "impl-0", now });
        assert.equal(stopped.run.state, "cancelled");
        assert.equal((yield* store.loadActiveLeases()).length, 0);
      }).pipe(Effect.provide(layer));
    }),
);
