import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  DEFAULT_AGENT_PROFILES,
  canonicalPath,
  validatePlan,
} from "@review-workspace-next/product-domain";

import { ProductStore } from "./ProductStore.ts";
import {
  ProductDispatch,
  type PreparedDispatch,
  type ProductDispatchShape,
} from "./ProductDispatch.ts";

const makeProductDispatch = Effect.gen(function* () {
  const store = yield* ProductStore;

  const prepareDispatch: ProductDispatchShape["prepareDispatch"] = (input) =>
    store.withDispatchLock(
      Effect.gen(function* () {
        const stored = yield* store.loadPlan(input.planId);
        if (Option.isNone(stored)) {
          return yield* Effect.fail({ kind: "unknown-plan", planId: input.planId } as const);
        }
        const plan = stored.value;
        if (plan.approval.state !== "approved") {
          return yield* Effect.fail({ kind: "unapproved", planId: plan.planId } as const);
        }
        const structural = validatePlan(plan, {
          agentProfiles:
            input.agentProfiles.size > 0
              ? input.agentProfiles
              : new Set(DEFAULT_AGENT_PROFILES.map((profile) => profile.id)),
          ...(input.capabilities ? { capabilities: input.capabilities } : {}),
        }).filter((error) => error.kind !== "unapproved");
        if (structural.length > 0) {
          return yield* Effect.fail({
            kind: "invalid-plan",
            planId: plan.planId,
            errors: structural,
          } as const);
        }

        const step = plan.steps.find((candidate) => candidate.id === input.stepId);
        if (!step) {
          return yield* Effect.fail({ kind: "unknown-step", stepId: input.stepId } as const);
        }
        const pipeline = yield* store.loadPipelineState(plan.planId);
        if (Option.isSome(pipeline) && pipeline.value.state === "cancelled") {
          return yield* Effect.fail({ kind: "pipeline-cancelled", planId: plan.planId } as const);
        }
        const incomplete: string[] = [];
        for (const dependency of step.dependencies) {
          const run = yield* store.loadRunState(plan.planId, dependency);
          const dispatch = yield* store.getDispatch(plan.planId, dependency);
          if (
            !(Option.isSome(run)
              ? run.value.state === "completed"
              : Option.isSome(dispatch) && dispatch.value.outcomeStatus === "completed")
          )
            incomplete.push(dependency);
        }
        if (incomplete.length > 0)
          return yield* Effect.fail({
            kind: "dependency-incomplete",
            stepId: step.id,
            dependencies: incomplete,
          } as const);

        const worktreePath =
          step.target.worktreePolicy.mode === "existing"
            ? canonicalPath(step.target.worktreePolicy.worktreePath)
            : canonicalPath(input.worktreePath ?? "");
        if (!worktreePath) {
          return yield* Effect.fail({ kind: "worktree-required", stepId: input.stepId } as const);
        }

        const existing = yield* store.getDispatch(plan.planId, step.id);
        if (Option.isSome(existing)) {
          if (existing.value.outcomeStatus === null) {
            return yield* Effect.fail({
              kind: "already-dispatched",
              runId: plan.planId,
              stepId: step.id,
              commandId: existing.value.commandId,
            } as const);
          }
          return yield* Effect.fail({
            kind: "duplicate-command",
            runId: plan.planId,
            stepId: step.id,
            commandId: existing.value.commandId,
          } as const);
        }

        // The operator's call/spend ceiling is enforced before any lease is held.
        const budget = yield* store.evaluatePlanBudget(plan.planId);
        if (budget.exceeded) {
          return yield* Effect.fail({
            kind: "budget-exceeded",
            planId: plan.planId,
            reasons: budget.reasons,
          } as const);
        }

        const acquired = yield* store.acquireWriter(worktreePath, plan.planId, input.now);
        if (!acquired.ok) {
          const holderId =
            acquired.error.kind === "writer-held" ? acquired.error.holderId : plan.planId;
          return yield* Effect.fail({
            kind: "lease-held",
            worktreePath,
            holderId,
          } as const);
        }

        const providerInstanceId = step.target.providerInstanceId;
        const providerModelId = step.target.providerModelId;
        yield* store.recordDispatch({
          runId: plan.planId,
          stepId: step.id,
          planId: plan.planId,
          commandId: input.commandId,
          threadId: input.threadId,
          worktreePath: acquired.lease.worktreePath,
          providerInstanceId,
          providerModelId,
          dispatchedAt: input.now,
          leaseId: acquired.lease.leaseId,
          leaseHeartbeatToken: acquired.lease.heartbeatToken,
          outcomeStatus: null,
        });

        const prepared: PreparedDispatch = {
          runId: plan.planId,
          stepId: step.id,
          planId: plan.planId,
          commandId: input.commandId,
          threadId: input.threadId,
          worktreePath: acquired.lease.worktreePath,
          providerInstanceId,
          providerModelId,
          modelSelection: { instanceId: providerInstanceId, model: providerModelId },
        };
        return prepared;
      }),
    );

  const completeDispatch: ProductDispatchShape["completeDispatch"] = Effect.fn(
    "ProductDispatch.completeDispatch",
  )(function* (input) {
    const existing = yield* store.getDispatch(input.runId, input.stepId);
    if (Option.isNone(existing)) {
      return yield* Effect.fail({ kind: "unknown-step", stepId: input.stepId } as const);
    }
    const record = existing.value;
    if (record.outcomeStatus !== null) {
      return yield* Effect.fail({
        kind: "duplicate-command",
        runId: input.runId,
        stepId: input.stepId,
        commandId: record.commandId,
      } as const);
    }
    yield* store.markDispatchOutcome(
      input.runId,
      input.stepId,
      input.status,
      input.finishedAt,
      input.detail,
    );
    yield* store.release(record.leaseId, record.leaseHeartbeatToken, input.finishedAt);
  });

  const reconcile: ProductDispatchShape["reconcile"] = Effect.fn("ProductDispatch.reconcile")(
    function* () {
      const inFlight = yield* store.listInFlightDispatches();
      const activeLeases = yield* store.loadActiveLeases();
      return {
        inFlightDispatches: inFlight.map((dispatch) => ({
          runId: dispatch.runId,
          stepId: dispatch.stepId,
          commandId: dispatch.commandId,
          worktreePath: dispatch.worktreePath,
          providerInstanceId: dispatch.providerInstanceId,
          providerModelId: dispatch.providerModelId,
          dispatchedAt: dispatch.dispatchedAt,
        })),
        activeLeases: activeLeases.map((lease) => ({
          leaseId: lease.leaseId,
          worktreePath: lease.worktreePath,
          kind: lease.kind,
          holderId: lease.holderId,
          acquiredAt: lease.acquiredAt,
          heartbeatAt: lease.heartbeatAt,
        })),
      };
    },
  );

  return { prepareDispatch, completeDispatch, reconcile };
});

export const ProductDispatchLive = Layer.effect(ProductDispatch, makeProductDispatch);
