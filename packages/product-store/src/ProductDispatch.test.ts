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

import type { PlanApproval, StructuredPlan } from "@review-workspace-next/product-domain";

import { ProductStore } from "./ProductStore.ts";
import { ProductStoreLive } from "./ProductStoreLive.ts";
import { ProductDispatch } from "./ProductDispatch.ts";
import { ProductDispatchLive } from "./ProductDispatchLive.ts";

const NOW = "2026-09-08T00:00:00.000Z";
const WORKTREE = "C:/repo/worktree";

function approvedPlan(planId = "plan-1", worktree = WORKTREE): StructuredPlan {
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
          worktreePolicy: { mode: "existing", worktreePath: worktree },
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

const layer = ProductDispatchLive.pipe(
  Layer.provideMerge(ProductStoreLive),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

function dispatchInput(
  overrides: Partial<Parameters<ProductDispatch["Service"]["prepareDispatch"]>[0]> = {},
) {
  return {
    planId: "plan-1",
    stepId: "impl-0",
    threadId: "thread-1",
    commandId: "cmd-1",
    now: NOW,
    agentProfiles: new Set(["implementer"]),
    ...overrides,
  };
}

function failureOf<A, E>(exit: Exit.Exit<A, E>): { readonly kind: string } {
  assert.equal(Exit.isFailure(exit), true);
  if (!Exit.isFailure(exit)) throw new Error("expected failure");
  const value = Cause.squash(exit.cause);
  if (typeof value === "object" && value !== null && "kind" in value) {
    return value as { readonly kind: string };
  }
  throw new Error(`expected a tagged failure with a kind, got ${String(value)}`);
}

it.layer(layer)("ProductDispatch", (it) => {
  it.effect("refuses dispatch before the stored plan is approved", () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const dispatch = yield* ProductDispatch;
      const plan = approvedPlan("plan-unapproved");
      yield* store.savePlan({ ...plan, approval: { state: "draft" } });
      const outcome = yield* Effect.exit(
        dispatch.prepareDispatch(dispatchInput({ planId: "plan-unapproved" })),
      );
      assert.equal(failureOf(outcome).kind, "unapproved");
    }),
  );

  it.effect("refuses an unknown plan and an unknown step", () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const dispatch = yield* ProductDispatch;
      const missingPlan = yield* Effect.exit(
        dispatch.prepareDispatch(dispatchInput({ planId: "plan-missing" })),
      );
      assert.equal(Exit.isFailure(missingPlan), true);

      yield* store.savePlan(approvedPlan("plan-unknown-step"));
      const missingStep = yield* Effect.exit(
        dispatch.prepareDispatch(dispatchInput({ planId: "plan-unknown-step", stepId: "nope" })),
      );
      assert.equal(failureOf(missingStep).kind, "unknown-step");
    }),
  );

  it.effect("validates the stored approved plan and pins the exact provider/model", () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const dispatch = yield* ProductDispatch;
      yield* store.savePlan(approvedPlan("plan-pin", "C:/repo/worktree-pin"));
      const prepared = yield* dispatch.prepareDispatch(dispatchInput({ planId: "plan-pin" }));
      assert.equal(prepared.providerInstanceId, "codex");
      assert.equal(prepared.providerModelId, "gpt-5-codex");
      assert.deepEqual(prepared.modelSelection, { instanceId: "codex", model: "gpt-5-codex" });
      // The pinned worktree comes from the approved plan for an `existing` step.
      assert.equal(prepared.worktreePath, "C:/repo/worktree-pin");
      // A durable writer lease is held on the canonical worktree path.
      assert.equal(yield* store.isWriterHeld("C:/repo/worktree-pin"), true);
    }),
  );

  it.effect("refuses a second dispatch of the same run/step while in flight", () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const dispatch = yield* ProductDispatch;
      yield* store.savePlan(approvedPlan("plan-inflight", "C:/repo/worktree-inflight"));
      const prepared = yield* dispatch.prepareDispatch(dispatchInput({ planId: "plan-inflight" }));
      assert.equal(prepared.commandId, "cmd-1");
      const second = yield* Effect.exit(
        dispatch.prepareDispatch(dispatchInput({ planId: "plan-inflight", commandId: "cmd-2" })),
      );
      assert.equal(failureOf(second).kind, "already-dispatched");
    }),
  );

  it.effect("reconcile surfaces the in-flight dispatch after a restart", () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const dispatch = yield* ProductDispatch;
      yield* store.savePlan(approvedPlan("plan-reconcile", "C:/repo/worktree-reconcile"));
      yield* dispatch.prepareDispatch(dispatchInput({ planId: "plan-reconcile" }));
      const reconciled = yield* dispatch.reconcile();
      const own = reconciled.inFlightDispatches.filter((entry) => entry.runId === "plan-reconcile");
      assert.equal(own.length, 1);
      assert.equal(own[0]?.commandId, "cmd-1");
      assert.equal(own[0]?.providerModelId, "gpt-5-codex");
      assert.equal(
        reconciled.activeLeases.some(
          (lease) => lease.worktreePath === "C:/repo/worktree-reconcile",
        ),
        true,
      );
    }),
  );

  it.effect("completes a dispatch, records the outcome, and releases the lease", () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const dispatch = yield* ProductDispatch;
      yield* store.savePlan(approvedPlan("plan-complete", "C:/repo/worktree-complete"));
      yield* dispatch.prepareDispatch(dispatchInput({ planId: "plan-complete" }));
      yield* dispatch.completeDispatch({
        runId: "plan-complete",
        stepId: "impl-0",
        status: "completed",
        finishedAt: NOW,
      });
      const record = yield* store.getDispatch("plan-complete", "impl-0");
      assert.equal(Option.isSome(record), true);
      if (Option.isSome(record)) assert.equal(record.value.outcomeStatus, "completed");
      assert.equal(yield* store.isWriterHeld("C:/repo/worktree-complete"), false);
      assert.equal(
        (yield* dispatch.reconcile()).inFlightDispatches.some(
          (dispatch) => dispatch.runId === "plan-complete",
        ),
        false,
      );
      // After completion the same run/step is a duplicate command.
      const duplicate = yield* Effect.exit(
        dispatch.prepareDispatch(dispatchInput({ planId: "plan-complete", commandId: "cmd-3" })),
      );
      assert.equal(failureOf(duplicate).kind, "duplicate-command");
    }),
  );

  it.effect("rejects an invalid stored plan structurally", () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      const dispatch = yield* ProductDispatch;
      const plan = approvedPlan("plan-invalid", "C:/repo/worktree-invalid");
      // Two steps write the same existing worktree: structural rejection.
      const broken: StructuredPlan = {
        ...plan,
        steps: [plan.steps[0]!, { ...plan.steps[0]!, id: "impl-1" }],
      };
      yield* store.savePlan(broken);
      const outcome = yield* Effect.exit(
        dispatch.prepareDispatch(dispatchInput({ planId: "plan-invalid", stepId: "impl-0" })),
      );
      assert.equal(failureOf(outcome).kind, "invalid-plan");
    }),
  );
});

it.effect("prepared dispatch state is durable across a fresh store instance", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "product-dispatch-"));
      const dbPath = NodePath.join(dir, "state.sqlite");
      const layerA = ProductDispatchLive.pipe(
        Layer.provideMerge(ProductStoreLive),
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );
      const layerB = ProductDispatchLive.pipe(
        Layer.provideMerge(ProductStoreLive),
        Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })),
      );

      yield* Effect.provide(
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const dispatch = yield* ProductDispatch;
          yield* store.savePlan(approvedPlan("plan-1"));
          const prepared = yield* dispatch.prepareDispatch(dispatchInput());
          assert.equal(prepared.providerModelId, "gpt-5-codex");
        }),
        layerA,
      );

      yield* Effect.provide(
        Effect.gen(function* () {
          const dispatch = yield* ProductDispatch;
          const reconciled = yield* dispatch.reconcile();
          assert.equal(reconciled.inFlightDispatches.length, 1);
          assert.equal(reconciled.activeLeases.length, 1);
          // A fresh instance must not resend the already-dispatched step.
          const second = yield* Effect.exit(
            dispatch.prepareDispatch(dispatchInput({ commandId: "cmd-2" })),
          );
          assert.equal(Exit.isFailure(second), true);
        }),
        layerB,
      );
    }),
  ),
);
