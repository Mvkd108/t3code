/**
 * Product HTTP handlers: the durable plan/approval/dispatch flow over real
 * HTTP, backed by `ProductStore` + `ProductDispatch`.
 *
 * Handlers require the `AuthOrchestrationReadScope` / `AuthOrchestrationOperateScope`
 * scopes, reusing the host's authenticated-request helpers, so the product
 * surface is reachable only by an authenticated operator.
 */

import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import { ProductDispatch, ProductStore } from "@review-workspace-next/product-store";
import {
  ProductHttpApi,
  ProductHttpConflictError,
  ProductHttpInternalError,
  ProductHttpNotFoundError,
  ProductHttpValidationError,
} from "@review-workspace-next/product-store/http";
import type {
  HumanAcceptance,
  PlanApproval,
  StructuredPlan,
  TrustedCheckConfig,
  VerificationEvidence,
} from "@review-workspace-next/product-domain";
import * as Domain from "@review-workspace-next/product-domain";

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

type ProductDispatchHttpFailure =
  | ProductHttpValidationError
  | ProductHttpConflictError
  | ProductHttpInternalError;

const validation = (message: string): ProductHttpValidationError =>
  new ProductHttpValidationError({ code: "product_invalid_request", message });

const conflict = (reason: string): ProductHttpConflictError =>
  new ProductHttpConflictError({ code: "product_conflict", reason });

const notFound = (resource: string): ProductHttpNotFoundError =>
  new ProductHttpNotFoundError({ code: "product_not_found", resource });

const internal = (message: string): ProductHttpInternalError =>
  new ProductHttpInternalError({ code: "product_internal_error", message });

const failInternal = (operation: string, cause: unknown) =>
  Effect.logError("product http operation failed", { operation, cause }).pipe(
    Effect.andThen(() => Effect.fail(internal(operation))),
  );

const failDispatch = (error: unknown): Effect.Effect<never, ProductDispatchHttpFailure> => {
  if (typeof error === "object" && error !== null && "kind" in error) {
    const kind = (error as { kind: unknown }).kind;
    if (typeof kind === "string") {
      switch (kind) {
        case "unknown-plan":
        case "unknown-step":
        case "unapproved":
        case "invalid-plan":
        case "worktree-required":
          return Effect.fail(validation(`dispatch refused: ${kind}`));
        case "lease-held":
          return Effect.fail(conflict("lease-held"));
        case "already-dispatched":
          return Effect.fail(conflict("already-dispatched"));
        case "duplicate-command":
          return Effect.fail(conflict("duplicate-command"));
      }
    }
  }
  return Effect.logError("product dispatch operation failed", { error }).pipe(
    Effect.andThen(() => Effect.fail(internal("product.dispatch"))),
  );
};

export const productHttpApiLayer = HttpApiBuilder.group(
  ProductHttpApi,
  "product",
  Effect.fnUntraced(function* (handlers) {
    const store = yield* ProductStore;
    const dispatch = yield* ProductDispatch;

    return handlers
      .handle(
        "savePlan",
        Effect.fn("product.savePlan")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* store
            .savePlan(args.payload as StructuredPlan)
            .pipe(Effect.catch((cause) => failInternal("product.savePlan", cause)));
        }),
      )
      .handle(
        "loadPlan",
        Effect.fn("product.loadPlan")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const plan = yield* store
            .loadPlan(args.params.planId)
            .pipe(Effect.catch((cause) => failInternal("product.loadPlan", cause)));
          if (plan._tag === "None") {
            return yield* notFound("plan");
          }
          return plan.value;
        }),
      )
      .handle(
        "saveApproval",
        Effect.fn("product.saveApproval")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          const approval = args.payload as PlanApproval;
          // Persist the approval record, then apply the decision to the stored
          // plan so dispatch validates against the embedded approval state.
          yield* store
            .saveApproval(args.params.planId, approval, now)
            .pipe(Effect.catch((cause) => failInternal("product.saveApproval", cause)));
          const stored = yield* store
            .loadPlan(args.params.planId)
            .pipe(Effect.catch((cause) => failInternal("product.saveApproval", cause)));
          if (stored._tag === "None") {
            return yield* notFound("plan");
          }
          if (approval.state !== stored.value.approval.state) {
            const transition = Domain.applyApproval(stored.value, approval, now);
            if (!transition.ok) {
              return yield* validation(`approval transition refused: ${transition.error.kind}`);
            }
            yield* store
              .savePlan(transition.plan)
              .pipe(Effect.catch((cause) => failInternal("product.saveApproval", cause)));
          }
        }),
      )
      .handle(
        "loadApproval",
        Effect.fn("product.loadApproval")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const approval = yield* store
            .loadApproval(args.params.planId)
            .pipe(Effect.catch((cause) => failInternal("product.loadApproval", cause)));
          if (approval._tag === "None") {
            return yield* notFound("approval");
          }
          return approval.value;
        }),
      )
      .handle(
        "saveCheckDefinition",
        Effect.fn("product.saveCheckDefinition")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          yield* store
            .saveCheckDefinition(args.payload as TrustedCheckConfig, now)
            .pipe(Effect.catch((cause) => failInternal("product.saveCheckDefinition", cause)));
        }),
      )
      .handle(
        "listCheckDefinitions",
        Effect.fn("product.listCheckDefinitions")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* store
            .listCheckDefinitions()
            .pipe(Effect.catch((cause) => failInternal("product.listCheckDefinitions", cause)));
        }),
      )
      .handle(
        "saveEvidence",
        Effect.fn("product.saveEvidence")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* store
            .saveEvidence(args.payload as VerificationEvidence)
            .pipe(Effect.catch((cause) => failInternal("product.saveEvidence", cause)));
        }),
      )
      .handle(
        "loadEvidenceByRun",
        Effect.fn("product.loadEvidenceByRun")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* store
            .loadEvidenceByRun(args.params.runId)
            .pipe(Effect.catch((cause) => failInternal("product.loadEvidenceByRun", cause)));
        }),
      )
      .handle(
        "saveAcceptance",
        Effect.fn("product.saveAcceptance")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* store
            .saveAcceptance(args.payload as HumanAcceptance)
            .pipe(Effect.catch((cause) => failInternal("product.saveAcceptance", cause)));
        }),
      )
      .handle(
        "loadAcceptance",
        Effect.fn("product.loadAcceptance")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const acceptance = yield* store
            .loadAcceptance(args.params.runId)
            .pipe(Effect.catch((cause) => failInternal("product.loadAcceptance", cause)));
          return acceptance._tag === "Some" ? acceptance.value : null;
        }),
      )
      .handle(
        "prepareDispatch",
        Effect.fn("product.prepareDispatch")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const agentProfiles = new Set(args.payload.agentProfiles);
          const capabilities = args.payload.capabilities
            ? new Map(
                Object.entries(args.payload.capabilities).map(([key, values]) => [
                  key,
                  new Set(values),
                ]),
              )
            : undefined;
          return yield* dispatch
            .prepareDispatch({
              planId: args.payload.planId,
              stepId: args.payload.stepId,
              threadId: args.payload.threadId,
              commandId: args.payload.commandId,
              now: args.payload.now,
              ...(args.payload.worktreePath !== undefined
                ? { worktreePath: args.payload.worktreePath }
                : {}),
              agentProfiles,
              ...(capabilities ? { capabilities } : {}),
            })
            .pipe(Effect.catch((error) => failDispatch(error)));
        }),
      )
      .handle(
        "completeDispatch",
        Effect.fn("product.completeDispatch")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* dispatch
            .completeDispatch({
              runId: args.payload.runId,
              stepId: args.payload.stepId,
              status: args.payload.status,
              finishedAt: args.payload.finishedAt,
              ...(args.payload.detail !== undefined ? { detail: args.payload.detail } : {}),
            })
            .pipe(Effect.catch((error) => failDispatch(error)));
        }),
      )
      .handle(
        "reconcile",
        Effect.fn("product.reconcile")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* dispatch
            .reconcile()
            .pipe(Effect.catch((cause) => failInternal("product.reconcile", cause)));
        }),
      );
  }),
);
