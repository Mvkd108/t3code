// Existing fork code: retain new checker style advice during the upstream API migration.
// @effect-diagnostics catchToOrElseSucceed:warning preferSucceedSomeOrNone:warning unnecessaryFailYieldableError:warning

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import { ServerConfig } from "../config.ts";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ModelSelection,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import {
  Coordinator,
  PipelineScheduler,
  ProductDispatch,
  ProductRun,
  ProductStore,
} from "@review-workspace-next/product-store";
import { Harness, summarizeRunUsage } from "@review-workspace-next/harness";
import { Verification } from "./verification.ts";
import { ProjectReview } from "./projectReview.ts";
import { sessionActivity } from "./sessionActivity.ts";
import { BrowserChecks } from "./browserChecks.ts";
import { captureAppAffordabilityMeasurement } from "./affordability.ts";
import { affordabilityConditions, listAffordabilityPlans } from "./affordabilityConditions.ts";

/** Monotonic suffix so two route records in one process never collide. */
let routeRecordSeq = 0;
import {
  ProductHttpApi,
  ProductHttpConflictError,
  ProductHttpInternalError,
  ProductHttpNotFoundError,
  ProductHttpValidationError,
} from "@review-workspace-next/product-store/http";
import type {
  FrameworkDefinition,
  HumanAcceptance,
  PlanApproval,
  ReviewFinding,
  StructuredPlan,
  TrustedCheckConfig,
  VerificationEvidence,
} from "@review-workspace-next/product-domain";
import * as Domain from "@review-workspace-next/product-domain";

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

type ProductHttpFailure =
  | ProductHttpValidationError
  | ProductHttpConflictError
  | ProductHttpInternalError
  | ProductHttpNotFoundError;

const validation = (message: string): ProductHttpValidationError =>
  new ProductHttpValidationError({ code: "product_invalid_request", message });

const conflict = (reason: string): ProductHttpConflictError =>
  new ProductHttpConflictError({ code: "product_conflict", reason });

const notFound = (resource: string): ProductHttpNotFoundError =>
  new ProductHttpNotFoundError({ code: "product_not_found", resource });

const internal = (message: string): ProductHttpInternalError =>
  new ProductHttpInternalError({ code: "product_internal_error", message });

const encodeLayoutFacts = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeLayoutModel = Schema.decodeUnknownEffect(ModelSelection);

const failInternal = (operation: string, cause: unknown) =>
  Effect.logError("product http operation failed", { operation, cause }).pipe(
    Effect.andThen(() => Effect.fail(internal(operation))),
  );

const failVerification = (
  operation: string,
  cause: unknown,
): Effect.Effect<never, ProductHttpFailure> => {
  if (typeof cause === "object" && cause !== null && "kind" in cause) {
    const failure = cause as { readonly kind: unknown; readonly detail?: unknown };
    if (failure.kind === "unknown-run") {
      return Effect.fail(notFound("run"));
    }
    if (failure.kind === "check-failed" && typeof failure.detail === "string") {
      return Effect.fail(validation(failure.detail));
    }
  }
  return failInternal(operation, cause);
};

/**
 * Browser-check failures are operator-visible: an unknown recipe is a 404, a
 * recipe the host refuses or a missing premise (no verification evidence) is a
 * refused request, and a missing preview runtime is a conflict rather than a
 * server fault.
 */
const failBrowserCheck = (
  operation: string,
  error: unknown,
): Effect.Effect<never, ProductHttpFailure> => {
  const kind =
    typeof error === "object" && error !== null && "kind" in error
      ? (error as { kind: unknown }).kind
      : undefined;
  switch (kind) {
    case "unknown-recipe":
      return Effect.fail(notFound("browser-check"));
    case "invalid-recipe": {
      const detail = (error as { detail?: unknown }).detail;
      return Effect.fail(validation(typeof detail === "string" ? detail : "invalid browser check"));
    }
    case "no-evidence": {
      const detail = (error as { detail?: unknown }).detail;
      return Effect.fail(
        validation(typeof detail === "string" ? detail : "no verification evidence"),
      );
    }
    case "no-host": {
      const detail = (error as { detail?: unknown }).detail;
      return Effect.fail(
        conflict(typeof detail === "string" ? detail : "no preview runtime is connected"),
      );
    }
    default:
      return failInternal(operation, error);
  }
};

const failDispatch = (error: unknown): Effect.Effect<never, ProductHttpFailure> => {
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
        case "budget-exceeded":
          return Effect.fail(conflict("budget-exceeded"));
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

const failRun = (error: unknown): Effect.Effect<never, ProductHttpFailure> => {
  if (typeof error === "object" && error !== null && "kind" in error) {
    const kind = (error as { kind: unknown }).kind;
    if (typeof kind === "string") {
      switch (kind) {
        case "unknown-plan":
        case "unknown-step":
        case "unapproved":
        case "stale-approval":
        case "invalid-plan":
        case "target-invalid":
        case "dependency-incomplete":
        case "worktree-required":
        case "project-required":
          return Effect.fail(validation(`run refused: ${kind}`));
        case "run-not-found":
          return Effect.fail(notFound("run"));
        case "recovery-not-pending":
          return Effect.fail(conflict("recovery-not-pending"));
        case "run-already-terminal":
          return Effect.fail(conflict("run-already-terminal"));
        case "operator-acknowledgement-required":
        case "reason-required":
          return Effect.fail(validation(`run refused: ${kind}`));
        case "lease-held":
          return Effect.fail(conflict("lease-held"));
        case "budget-exceeded":
          return Effect.fail(conflict("budget-exceeded"));
        case "already-dispatched":
          return Effect.fail(conflict("already-dispatched"));
        case "duplicate-command":
          return Effect.fail(conflict("duplicate-command"));
        case "harness-failed":
          return Effect.logError("product run harness operation failed", { error }).pipe(
            Effect.andThen(() => Effect.fail(internal("product.run.harness"))),
          );
      }
    }
  }
  return Effect.logError("product run operation failed", { error }).pipe(
    Effect.andThen(() => Effect.fail(internal("product.run"))),
  );
};

const failCoordinator = (error: unknown): Effect.Effect<never, ProductHttpFailure> => {
  if (typeof error === "object" && error !== null && "kind" in error) {
    const kind = (error as { kind: unknown }).kind;
    if (typeof kind === "string") {
      switch (kind) {
        case "unknown-conversation":
          return Effect.fail(notFound("conversation"));
        case "conversation-exists":
          return Effect.fail(conflict("conversation-exists"));
        case "provider-not-found":
        case "model-not-found":
        case "coordinator-model-unavailable":
          return Effect.fail(validation(`coordinator refused: ${kind}`));
        case "proposal-rejected":
        case "harness-failed":
        case "provider-failed":
        case "context-failed":
          return Effect.logError("coordinator operation failed", { error }).pipe(
            Effect.andThen(() => Effect.fail(internal("product.coordinator"))),
          );
      }
    }
  }
  return Effect.logError("coordinator operation failed", { error }).pipe(
    Effect.andThen(() => Effect.fail(internal("product.coordinator"))),
  );
};

const failProjectReview = (error: unknown): Effect.Effect<never, ProductHttpFailure> => {
  if (typeof error === "object" && error !== null && "kind" in error) {
    const kind = (error as { kind: unknown }).kind;
    if (typeof kind === "string") {
      switch (kind) {
        case "unknown-project":
          return Effect.fail(notFound("project"));
        case "unknown-worktree":
          return Effect.fail(validation("the worktree is not part of this project"));
        case "git-failed":
          return Effect.logError("project review git operation failed", { error }).pipe(
            Effect.andThen(() => Effect.fail(internal("product.projectReview.git"))),
          );
      }
    }
  }
  return Effect.logError("project review operation failed", { error }).pipe(
    Effect.andThen(() => Effect.fail(internal("product.projectReview"))),
  );
};

const failApproval = (error: unknown): Effect.Effect<never, ProductHttpFailure> => {
  if (typeof error === "object" && error !== null && "kind" in error) {
    const kind = (error as { kind: unknown }).kind;
    if (kind === "unknown-plan") {
      return Effect.fail(notFound("plan"));
    }
    if (kind === "invalid-transition") {
      const reason = "reason" in error ? String((error as { reason: unknown }).reason) : "invalid";
      return Effect.fail(validation(`approval transition refused: ${reason}`));
    }
  }
  return failInternal("product.saveApproval", error);
};

const failScheduler = (error: unknown): Effect.Effect<never, ProductHttpFailure> => {
  if (typeof error === "object" && error !== null && "kind" in error) {
    const kind = (error as { kind: unknown }).kind;
    if (kind === "unknown-plan") {
      return Effect.fail(notFound("plan"));
    }
    if (kind === "unapproved") {
      return Effect.fail(validation("the plan is not approved"));
    }
  }
  return failInternal("product.scheduler", error);
};

export const productHttpApiLayer = HttpApiBuilder.group(
  ProductHttpApi,
  "product",
  Effect.fnUntraced(function* (handlers) {
    const store = yield* ProductStore;
    const dispatch = yield* ProductDispatch;
    const productRun = yield* ProductRun;
    const harness = yield* Harness;
    const verification = yield* Verification;
    const coordinator = yield* Coordinator;
    const scheduler = yield* PipelineScheduler;
    const projectReview = yield* ProjectReview;
    const browserChecks = yield* Effect.serviceOption(BrowserChecks);
    const textGeneration = yield* Effect.serviceOption(TextGeneration);

    return handlers
      .handle(
        "providers",
        Effect.fn("product.providers")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* harness.discoverProviders.pipe(
            Effect.catch((cause) => failInternal("product.providers", cause)),
          );
        }),
      )
      .handle(
        "projects",
        Effect.fn("product.projects")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* harness
            .listProjects()
            .pipe(Effect.catch((cause) => failInternal("product.projects", cause)));
        }),
      )
      .handle(
        "sessionActivity",
        Effect.fn("product.sessionActivity")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* sessionActivity.pipe(
            Effect.provideService(ProductStore, store),
            Effect.provideService(Harness, harness),
            Effect.catch((cause) => failInternal("product.sessionActivity", cause)),
          );
        }),
      )
      .handle(
        "projectOverview",
        Effect.fn("product.projectOverview")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* projectReview
            .overview(args.params.projectId)
            .pipe(Effect.catch((error) => failProjectReview(error)));
        }),
      )
      .handle(
        "archiveWorktree",
        Effect.fn("product.archiveWorktree")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          yield* projectReview
            .archiveWorktree(args.params.projectId, args.payload.worktreePath, now, "operator")
            .pipe(Effect.catch((error) => failProjectReview(error)));
        }),
      )
      .handle(
        "restoreWorktree",
        Effect.fn("product.restoreWorktree")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* projectReview
            .restoreWorktree(args.params.projectId, args.payload.worktreePath)
            .pipe(Effect.catch((error) => failProjectReview(error)));
        }),
      )
      .handle(
        "startConversation",
        Effect.fn("product.startConversation")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          const result = yield* coordinator
            .startConversation({
              conversationId: args.payload.conversationId,
              projectId: args.payload.projectId,
              objective: args.payload.objective,
              coordinatorModel: args.payload.coordinatorModel,
              now,
              ...(args.payload.budget !== undefined
                ? { budget: args.payload.budget as Domain.ExecutionBudget }
                : {}),
            })
            .pipe(Effect.catch((error) => failCoordinator(error)));
          return {
            ...result,
            ...(result.draftPlan
              ? { draftPlanFingerprint: Domain.computePlanFingerprint(result.draftPlan) }
              : {}),
          };
        }),
      )
      .handle(
        "sendConversationMessage",
        Effect.fn("product.sendConversationMessage")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          const result = yield* coordinator
            .sendMessage({
              conversationId: args.payload.conversationId,
              content: args.payload.content,
              now,
              ...(args.payload.budget !== undefined
                ? { budget: args.payload.budget as Domain.ExecutionBudget }
                : {}),
            })
            .pipe(Effect.catch((error) => failCoordinator(error)));
          return {
            ...result,
            ...(result.draftPlan
              ? { draftPlanFingerprint: Domain.computePlanFingerprint(result.draftPlan) }
              : {}),
          };
        }),
      )
      .handle(
        "answerConversationQuestion",
        Effect.fn("product.answerConversationQuestion")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          const result = yield* coordinator
            .answerQuestion({
              conversationId: args.params.conversationId,
              requestId: args.payload.requestId,
              answers: args.payload.answers,
              now,
            })
            .pipe(Effect.catch((error) => failCoordinator(error)));
          return {
            ...result,
            ...(result.draftPlan
              ? { draftPlanFingerprint: Domain.computePlanFingerprint(result.draftPlan) }
              : {}),
          };
        }),
      )
      .handle(
        "answerConversationPermission",
        Effect.fn("product.answerConversationPermission")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          const result = yield* coordinator
            .answerPermission({
              conversationId: args.params.conversationId,
              requestId: args.payload.requestId,
              decision: args.payload.decision,
              now,
            })
            .pipe(Effect.catch((error) => failCoordinator(error)));
          return {
            ...result,
            ...(result.draftPlan
              ? { draftPlanFingerprint: Domain.computePlanFingerprint(result.draftPlan) }
              : {}),
          };
        }),
      )
      .handle(
        "getConversation",
        Effect.fn("product.getConversation")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const view = yield* coordinator
            .getConversation(args.params.conversationId)
            .pipe(Effect.catch((cause) => failInternal("product.getConversation", cause)));
          if (view._tag === "None") {
            return yield* notFound("conversation");
          }
          return view.value;
        }),
      )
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
          const stored = yield* store
            .loadPlan(args.params.planId)
            .pipe(Effect.catch((cause) => failInternal("product.saveApproval", cause)));
          if (stored._tag === "None") {
            return yield* notFound("plan");
          }
          if (approval.state === "approved") {
            // The operator must approve the exact plan they reviewed.
            const fingerprint = Domain.computePlanFingerprint(stored.value);
            if (
              approval.planFingerprint !== undefined &&
              approval.planFingerprint !== fingerprint
            ) {
              return yield* validation("approval fingerprint does not match the stored plan");
            }
            // Resolved targets must still be valid in the server catalogue.
            const catalogue = yield* harness.discoverProviders.pipe(
              Effect.catch((cause) => failInternal("product.saveApproval.catalogue", cause)),
            );
            const targetErrors = Domain.validatePlanTargetsAgainstCatalogue(
              stored.value,
              catalogue,
            );
            if (targetErrors.length > 0) {
              return yield* validation(
                `approval refused: targets are no longer valid (${targetErrors[0]!.kind})`,
              );
            }
          }
          yield* store
            .saveApprovalAtomic(args.params.planId, approval, now)
            .pipe(Effect.catch((error) => failApproval(error)));
          // One approval launches the complete approved pipeline: dependency-free
          // steps are dispatched immediately; the scheduler daemon advances the
          // rest. This is fire-and-forget per step but never duplicates a step,
          // because dispatch intent is durable and a run record blocks re-dispatch.
          if (approval.state === "approved") {
            yield* scheduler
              .startPipeline(args.params.planId, now)
              .pipe(Effect.catch(() => Effect.void));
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
          let acceptance = { ...args.payload, diffFingerprint: undefined } as HumanAcceptance;
          if (!acceptance.stepId)
            return yield* validation("a review decision needs the stepId of the run");
          // Acceptance is allowed only when the run is terminal, evidence is
          // current, required checks passed, and nothing is unresolved. A
          // rejection with a note is always an operator statement.
          if (acceptance.accepted) {
            if (!acceptance.stepId) {
              return yield* validation("acceptance needs the stepId of the run");
            }
            const gate = yield* verification
              .canAccept({
                runId: acceptance.runId,
                stepId: acceptance.stepId,
                now: acceptance.decidedAt,
              })
              .pipe(Effect.catch((cause) => failInternal("product.saveAcceptance.gate", cause)));
            if (!gate.allowed) {
              return yield* conflict(`acceptance blocked: ${gate.reasons.join("; ")}`);
            }
            const evidence = yield* verification
              .latestEvidence(acceptance.runId, acceptance.stepId)
              .pipe(
                Effect.catch((cause) => failInternal("product.saveAcceptance.evidence", cause)),
              );
            if (Option.isSome(evidence))
              acceptance = { ...acceptance, diffFingerprint: evidence.value.diffFingerprint };
          }
          yield* store
            .saveAcceptance(acceptance)
            .pipe(Effect.catch((cause) => failInternal("product.saveAcceptance", cause)));
          const acceptedPlan = yield* store
            .loadPlan(acceptance.runId)
            .pipe(Effect.catch(() => Effect.succeed(Option.none())));
          if (Option.isSome(acceptedPlan) && acceptedPlan.value.routeRecordId !== undefined) {
            const routeRecordId = acceptedPlan.value.routeRecordId;
            const planRuns = yield* store
              .listRunsByPlan(acceptance.runId)
              .pipe(Effect.catch(() => Effect.succeed([])));
            const planDispatches = yield* store
              .listDispatches(acceptance.runId)
              .pipe(Effect.catch(() => Effect.succeed([])));
            const agentCalls = new Set([
              ...planDispatches.map((dispatch) => dispatch.stepId),
              ...planRuns
                .filter((run) => run.harnessSessionId !== undefined)
                .map((run) => run.stepId),
            ]).size;
            let latencyMs: number | undefined;
            if (acceptance.stepId) {
              const run = yield* store
                .loadRunState(acceptance.runId, acceptance.stepId)
                .pipe(Effect.catch(() => Effect.succeed(Option.none())));
              if (Option.isSome(run)) {
                const elapsed = Date.parse(acceptance.decidedAt) - Date.parse(run.value.createdAt);
                if (Number.isFinite(elapsed) && elapsed >= 0) latencyMs = elapsed;
              }
            }
            let tokens = 0;
            for (const runId of new Set(planRuns.map((run) => run.runId))) {
              const events = yield* store
                .listRunEvents(runId)
                .pipe(Effect.catch(() => Effect.succeed([])));
              const totals = summarizeRunUsage(events);
              if (totals !== undefined) tokens += totals.inputTokens + totals.outputTokens;
            }
            yield* store
              .recordRouteOutcome(routeRecordId, acceptance.accepted ? "accepted" : "rejected", {
                agentCalls,
                ...(tokens > 0 ? { tokens } : {}),
                ...(latencyMs !== undefined ? { latencyMs } : {}),
              })
              .pipe(
                Effect.catch((cause) => Effect.logWarning("route outcome link failed", { cause })),
              );
          }
        }),
      )
      .handle(
        "loadAcceptance",
        Effect.fn("product.loadAcceptance")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const acceptance = yield* store
            .loadAcceptance(args.params.runId, args.query.stepId)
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
      )
      .handle(
        "startRun",
        Effect.fn("product.startRun")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          return yield* productRun
            .startRun({
              planId: args.payload.planId,
              stepId: args.payload.stepId,
              commandId: args.payload.commandId,
              ...(args.payload.projectId !== undefined
                ? { projectId: args.payload.projectId }
                : {}),
              now,
            })
            .pipe(Effect.catch((error) => failRun(error)));
        }),
      )
      .handle(
        "getRun",
        Effect.fn("product.getRun")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const summary = yield* productRun
            .getRun({ runId: args.params.planId, stepId: args.params.stepId })
            .pipe(Effect.catch((cause) => failInternal("product.getRun", cause)));
          if (summary._tag === "None") {
            return yield* notFound("run");
          }
          return summary.value;
        }),
      )
      .handle(
        "answerQuestion",
        Effect.fn("product.answerQuestion")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* productRun
            .answerQuestion({
              runId: args.params.planId,
              stepId: args.params.stepId,
              requestId: args.payload.requestId,
              answers: args.payload.answers,
            })
            .pipe(Effect.catch((error) => failRun(error)));
        }),
      )
      .handle(
        "answerPermission",
        Effect.fn("product.answerPermission")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* productRun
            .answerPermission({
              runId: args.params.planId,
              stepId: args.params.stepId,
              requestId: args.payload.requestId,
              decision: args.payload.decision,
            })
            .pipe(Effect.catch((error) => failRun(error)));
        }),
      )
      .handle(
        "reviewDetail",
        Effect.fn("product.reviewDetail")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* verification
            .reviewDetail(args.params.planId, args.params.stepId)
            .pipe(Effect.catch((cause) => failVerification("product.reviewDetail", cause)));
        }),
      )
      .handle(
        "saveBrowserCheck",
        Effect.fn("product.saveBrowserCheck")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          if (Option.isNone(browserChecks)) {
            return yield* Effect.fail(validation("browser checks are not available"));
          }
          return yield* browserChecks.value
            .saveRecipe(
              {
                ...args.payload,
                runId: args.params.planId,
                stepId: args.params.stepId,
              } as Domain.BrowserCheckRecipe,
              now,
            )
            .pipe(Effect.catch((error) => failBrowserCheck("product.saveBrowserCheck", error)));
        }),
      )
      .handle(
        "browserScreenshot",
        Effect.fn("product.browserScreenshot")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const config = yield* Effect.serviceOption(ServerConfig);
          if (Option.isNone(config)) return yield* notFound("browser screenshot");
          const rows = yield* store
            .listBrowserEvidence(args.params.planId, args.params.stepId)
            .pipe(Effect.catch((cause) => failInternal("product.browserScreenshot", cause)));
          const artifact = rows.filter((row) => row.recipeId === args.params.recipeId).at(-1)
            ?.evidence.artifacts[args.params.index];
          if (!artifact) return yield* notFound("browser screenshot");
          const image = yield* Effect.tryPromise({
            try: async () => {
              const [root, file] = await Promise.all([
                NodeFS.promises.realpath(NodePath.join(config.value.stateDir, "browser-artifacts")),
                NodeFS.promises.realpath(artifact),
              ]);
              if (NodePath.dirname(file) !== root)
                throw new Error("screenshot is outside its artifact directory");
              const stat = await NodeFS.promises.stat(file);
              if (!stat.isFile() || stat.size > 2 * 1024 * 1024)
                throw new Error("screenshot exceeds the size limit");
              const bytes = await NodeFS.promises.readFile(file);
              if (bytes.length > 2 * 1024 * 1024)
                throw new Error("screenshot exceeds the size limit");
              return bytes;
            },
            catch: () =>
              new ProductHttpNotFoundError({
                code: "product_not_found",
                resource: "browser screenshot",
              }),
          });
          return `data:image/png;base64,${image.toString("base64")}`;
        }),
      )
      .handle(
        "runBrowserCheck",
        Effect.fn("product.runBrowserCheck")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          if (Option.isNone(browserChecks)) {
            return yield* Effect.fail(validation("browser checks are not available"));
          }
          return yield* browserChecks.value
            .run(args.params.planId, args.params.stepId, args.params.recipeId, now)
            .pipe(Effect.catch((error) => failBrowserCheck("product.runBrowserCheck", error)));
        }),
      )
      .handle(
        "planBudget",
        Effect.fn("product.planBudget")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const planOption = yield* store
            .loadPlan(args.params.planId)
            .pipe(Effect.catch((cause) => failInternal("product.planBudget.plan", cause)));
          if (Option.isNone(planOption)) {
            return yield* notFound("plan");
          }
          const plan = planOption.value;
          const runs = yield* store
            .listRunsByPlan(args.params.planId)
            .pipe(Effect.catch((cause) => failInternal("product.planBudget.runs", cause)));
          const dispatches = yield* store
            .listDispatches(args.params.planId)
            .pipe(Effect.catch((cause) => failInternal("product.planBudget.dispatches", cause)));
          let reportedCostUsd: number | undefined;
          for (const runId of new Set(runs.map((run) => run.runId))) {
            const events = yield* store
              .listRunEvents(runId)
              .pipe(Effect.catch(() => Effect.succeed([])));
            const totals = summarizeRunUsage(events);
            if (totals?.totalCostUsd !== undefined) {
              reportedCostUsd = (reportedCostUsd ?? 0) + totals.totalCostUsd;
            }
          }
          const override = yield* store
            .loadBudgetOverride(args.params.planId)
            .pipe(Effect.catch((cause) => failInternal("product.planBudget.override", cause)));
          return {
            ...(plan.budget !== undefined ? { budget: plan.budget } : {}),
            dispatchedCalls: new Set([
              ...dispatches.map((dispatch) => dispatch.stepId),
              ...runs.filter((run) => run.harnessSessionId !== undefined).map((run) => run.stepId),
            ]).size,
            ...(reportedCostUsd !== undefined ? { reportedCostUsd } : {}),
            ...(Option.isSome(override) ? { override: override.value } : {}),
          };
        }),
      )
      .handle(
        "grantBudgetOverride",
        Effect.fn("product.grantBudgetOverride")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          yield* store
            .saveBudgetOverride(
              args.params.planId,
              now,
              args.payload.reason,
              args.payload.grantedBy,
            )
            .pipe(Effect.catch((cause) => failInternal("product.grantBudgetOverride", cause)));
        }),
      )
      .handle(
        "perFileDiff",
        Effect.fn("product.perFileDiff")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* verification
            .perFileDiff(args.params.planId, args.params.stepId, args.payload.path)
            .pipe(Effect.catch((cause) => failVerification("product.perFileDiff", cause)));
        }),
      )
      .handle(
        "setFileReviewed",
        Effect.fn("product.setFileReviewed")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          yield* verification
            .setFileReviewed(
              args.params.planId,
              args.params.stepId,
              args.payload.path,
              args.payload.reviewed,
              now,
            )
            .pipe(Effect.catch((cause) => failVerification("product.setFileReviewed", cause)));
        }),
      )
      .handle(
        "cancelRun",
        Effect.fn("product.cancelRun")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          yield* productRun
            .cancelRun({ runId: args.params.planId, stepId: args.params.stepId, now })
            .pipe(Effect.catch((error) => failRun(error)));
        }),
      )
      .handle(
        "decideRecovery",
        Effect.fn("product.decideRecovery")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          yield* productRun
            .decideRecovery({
              runId: args.params.planId,
              stepId: args.params.stepId,
              decision: args.payload.decision,
              reason: args.payload.reason,
              now,
            })
            .pipe(Effect.catch((error) => failRun(error)));
        }),
      )
      .handle(
        "forceTerminateRun",
        Effect.fn("product.forceTerminateRun")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          yield* productRun
            .forceTerminateRun({
              runId: args.params.planId,
              stepId: args.params.stepId,
              decision: args.payload.decision,
              reason: args.payload.reason,
              acknowledgeProviderMayBeLive: args.payload.acknowledgeProviderMayBeLive,
              now,
            })
            .pipe(Effect.catch((error) => failRun(error)));
        }),
      )
      .handle(
        "confirmProviderStop",
        Effect.fn("product.confirmProviderStop")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          return yield* productRun
            .confirmProviderStop({ runId: args.params.planId, stepId: args.params.stepId, now })
            .pipe(Effect.catch((error) => failRun(error)));
        }),
      )
      .handle(
        "reconcileRuns",
        Effect.fn("product.reconcileRuns")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const now = yield* nowIso;
          return yield* productRun
            .reconcile(now)
            .pipe(Effect.catch((cause) => failInternal("product.reconcileRuns", cause)));
        }),
      )
      .handle(
        "listPlanRuns",
        Effect.fn("product.listPlanRuns")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const runs = yield* store
            .listRunsByPlan(args.params.planId)
            .pipe(Effect.catch((cause) => failInternal("product.listPlanRuns", cause)));
          return runs.map((run) => ({
            runId: run.runId,
            stepId: run.stepId,
            state: run.state,
            providerInstanceId: run.providerInstanceId,
            providerModelId: run.providerModelId,
            worktreePath: run.worktreePath,
            createdAt: run.createdAt,
            ...(run.terminalAt !== undefined ? { terminalAt: run.terminalAt } : {}),
            ...(run.errorDetail !== undefined ? { errorDetail: run.errorDetail } : {}),
          }));
        }),
      )
      .handle(
        "verifyRun",
        Effect.fn("product.verifyRun")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          return yield* verification
            .verifyRun({ runId: args.params.planId, stepId: args.params.stepId, now })
            .pipe(Effect.catch((cause) => failInternal("product.verifyRun", cause)));
        }),
      )
      .handle(
        "latestEvidence",
        Effect.fn("product.latestEvidence")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const evidence = yield* verification
            .latestEvidence(args.params.planId, args.params.stepId)
            .pipe(Effect.catch((cause) => failInternal("product.latestEvidence", cause)));
          if (evidence._tag === "None") {
            return yield* notFound("evidence");
          }
          return evidence.value;
        }),
      )
      .handle(
        "acceptanceGate",
        Effect.fn("product.acceptanceGate")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const now = yield* nowIso;
          return yield* verification
            .canAccept({ runId: args.params.planId, stepId: args.params.stepId, now })
            .pipe(Effect.catch((cause) => failInternal("product.acceptanceGate", cause)));
        }),
      )
      .handle(
        "addReviewFinding",
        Effect.fn("product.addReviewFinding")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* store
            .appendReviewFinding(
              args.params.planId,
              args.payload as ReviewFinding,
              args.params.stepId,
            )
            .pipe(Effect.catch((cause) => failInternal("product.addReviewFinding", cause)));
        }),
      )
      .handle(
        "createCorrection",
        Effect.fn("product.createCorrection")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          const run = yield* store
            .loadRunState(args.params.planId, args.params.stepId)
            .pipe(Effect.catch((cause) => failInternal("product.createCorrection", cause)));
          if (run._tag === "None") {
            return yield* notFound("run");
          }
          const source = run.value;
          const originalPlan = yield* store
            .loadPlan(source.planId)
            .pipe(Effect.catch((cause) => failInternal("product.createCorrection.source", cause)));
          const originalStep = Option.isSome(originalPlan)
            ? originalPlan.value.steps.find((step) => step.id === source.stepId)
            : undefined;
          // A correction run reuses the exact registered worktree the original
          // run wrote, unless the operator later revises the plan.
          const correctionPlan: StructuredPlan = {
            planId: args.payload.planId,
            objective: args.payload.objective,
            createdAt: now,
            parentRunId: source.planId,
            parentStepId: source.stepId,
            steps: [
              {
                id: "correct",
                objective: args.payload.objective,
                roles: ["implementer"],
                target: {
                  providerInstanceId: source.providerInstanceId,
                  providerDriver: originalStep?.target.providerDriver ?? source.providerInstanceId,
                  providerModelId: source.providerModelId,
                  agentProfile: "implementer",
                  ...(source.projectId !== undefined ? { projectId: source.projectId } : {}),
                  worktreePolicy: { mode: "existing", worktreePath: source.worktreePath },
                  sessionPolicy: { mode: "fresh", restartSafe: false },
                },
                dependencies: [],
                ...(originalStep?.requiredChecks !== undefined
                  ? { requiredChecks: originalStep.requiredChecks }
                  : {}),
                ...(originalStep?.advisoryChecks !== undefined
                  ? { advisoryChecks: originalStep.advisoryChecks }
                  : {}),
                requestedPermissions: [],
                risks: [],
              },
            ],
            approval: { state: "draft" },
            requestedPermissions: [],
            risks: [],
          };
          yield* store
            .savePlan(correctionPlan)
            .pipe(Effect.catch((cause) => failInternal("product.createCorrection.save", cause)));
          // Link intent; the original finding remains blocking until verified human acceptance.
          yield* store
            .markFindingsCorrected(
              args.params.planId,
              args.payload.findingIds,
              correctionPlan.planId,
              args.params.stepId,
            )
            .pipe(Effect.catch((cause) => failInternal("product.createCorrection.link", cause)));
          return { planId: correctionPlan.planId };
        }),
      )
      .handle(
        "saveFramework",
        Effect.fn("product.saveFramework")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* store
            .putFramework(args.payload as FrameworkDefinition)
            .pipe(Effect.catch((cause) => failInternal("product.saveFramework", cause)));
        }),
      )
      .handle(
        "listFrameworks",
        Effect.fn("product.listFrameworks")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* store
            .listFrameworks()
            .pipe(Effect.catch((cause) => failInternal("product.listFrameworks", cause)));
        }),
      )
      .handle(
        "getFramework",
        Effect.fn("product.getFramework")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* store
            .listFrameworkVersions(args.params.frameworkId)
            .pipe(Effect.catch((cause) => failInternal("product.getFramework", cause)));
        }),
      )
      .handle(
        "buildFrameworkPlan",
        Effect.fn("product.buildFrameworkPlan")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          const frameworks = yield* store
            .listFrameworks()
            .pipe(Effect.catch((cause) => failInternal("product.buildFrameworkPlan.load", cause)));
          const framework = frameworks.find(
            (entry) => entry.frameworkId === args.params.frameworkId,
          );
          if (!framework) {
            return yield* notFound("framework");
          }
          const catalogue = yield* harness.discoverProviders.pipe(
            Effect.catch((cause) => failInternal("product.buildFrameworkPlan.catalogue", cause)),
          );
          const built = Domain.buildFrameworkPlan({
            framework,
            catalogue,
            objective: args.payload.objective,
            planId: args.payload.planId,
            ...(args.payload.projectId !== undefined ? { projectId: args.payload.projectId } : {}),
            ...(args.payload.routeRecordId !== undefined
              ? { routeRecordId: args.payload.routeRecordId }
              : {}),
            ...(args.payload.budget !== undefined
              ? { budget: args.payload.budget as Domain.ExecutionBudget }
              : {}),
            createdAt: now,
          });
          if (!built.ok) {
            return yield* validation(
              `framework plan build refused: ${built.error.kind}${"detail" in built.error ? `: ${built.error.detail}` : ""}`,
            );
          }
          yield* store
            .savePlan(built.plan)
            .pipe(Effect.catch((cause) => failInternal("product.buildFrameworkPlan.save", cause)));
          return {
            plan: built.plan,
            planFingerprint: Domain.computePlanFingerprint(built.plan),
          };
        }),
      )
      .handle(
        "instantiateFrameworkPreset",
        Effect.fn("product.instantiateFrameworkPreset")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          const selector = args.payload.selectors;
          const outcome = (() => {
            try {
              return {
                ok: true as const,
                value: Domain.instantiateFrameworkPreset({
                  presetId: args.payload.presetId,
                  frameworkId: args.payload.frameworkId,
                  version: args.payload.version,
                  createdAt: now,
                  ...(args.payload.alias !== undefined ? { alias: args.payload.alias } : {}),
                  selectors: {
                    prompter: selector.prompter,
                    implementer: selector.implementer,
                    ...(selector.reviewer !== undefined ? { reviewer: selector.reviewer } : {}),
                    ...(selector.secondaryImplementer !== undefined
                      ? { secondaryImplementer: selector.secondaryImplementer }
                      : {}),
                    ...(selector.efforts !== undefined ? { efforts: selector.efforts } : {}),
                  },
                }),
              };
            } catch (cause) {
              return { ok: false as const, detail: String(cause) };
            }
          })();
          if (!outcome.ok) {
            return yield* Effect.fail(validation(`preset refused: ${outcome.detail}`));
          }
          const preset = outcome.value;
          return {
            presetId: preset.presetId,
            name: preset.name,
            description: preset.description,
            expectedModelCalls: preset.expectedModelCalls,
            definition: preset.definition,
          };
        }),
      )
      .handle(
        "suggestRoute",
        Effect.fn("product.suggestRoute")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const frameworks = yield* store
            .listFrameworks()
            .pipe(Effect.catch((cause) => failInternal("product.suggestRoute.load", cause)));
          const routingFrameworks = frameworks.map((framework) => ({
            frameworkId: framework.frameworkId,
            ...(framework.presetId !== undefined ? { presetId: framework.presetId } : {}),
            expectedAgentCalls: Domain.expectedFrameworkCalls(framework),
          }));
          const policy = {
            ...Domain.DEFAULT_ROUTING_POLICY,
            ...(args.payload.maxAgentCalls !== undefined
              ? { budget: { maxAgentCalls: args.payload.maxAgentCalls } }
              : {}),
          };
          const explanation = Domain.explainRoute({
            taskType: args.payload.taskType,
            ...(args.payload.frameworkId !== undefined
              ? { preference: { frameworkId: args.payload.frameworkId } }
              : {}),
            frameworks: routingFrameworks,
            policy,
          });
          const now = yield* nowIso;
          routeRecordSeq += 1;
          const recordId = `route-${now}-${routeRecordSeq}`;
          yield* store
            .appendRouteRecord({
              recordId,
              taskType: args.payload.taskType,
              decisionKind: explanation.decision.kind,
              ...(explanation.decision.kind !== "no-route"
                ? { frameworkId: explanation.decision.frameworkId }
                : {}),
              ...(explanation.decision.kind === "routed"
                ? { presetId: explanation.decision.presetId }
                : {}),
              reason: explanation.decision.reason,
              createdAt: now,
            })
            .pipe(Effect.catch((cause) => failInternal("product.suggestRoute.record", cause)));
          return { ...explanation, recordId };
        }),
      )
      .handle(
        "suggestLayout",
        Effect.fn("product.suggestLayout")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const suggest = Option.isSome(textGeneration)
            ? textGeneration.value.generateLayoutSuggestion
            : undefined;
          if (!suggest) {
            return yield* Effect.fail(validation("AI layout suggestions are unavailable."));
          }
          const factsJson = yield* encodeLayoutFacts(args.payload.facts).pipe(
            Effect.mapError(() => validation("Layout facts are not JSON.")),
          );
          if (factsJson.length > 200_000 || args.payload.blocks.length > 64) {
            return yield* Effect.fail(validation("Layout request is too large."));
          }
          const modelSelection = yield* decodeLayoutModel({
            instanceId: args.payload.instanceId,
            model: args.payload.model,
          }).pipe(Effect.mapError(() => validation("Unknown model selection.")));
          // A neutral directory: the model must not pick up a project's own
          // agent instructions while arranging panels.
          return yield* suggest({
            cwd: NodeOS.tmpdir(),
            factsJson,
            blocks: args.payload.blocks,
            modelSelection,
          }).pipe(
            Effect.catchTags({
              TextGenerationError: (error) =>
                Effect.fail(validation(`Layout suggestion failed: ${error.detail}`)),
            }),
          );
        }),
      )
      .handle(
        "listRouteRecords",
        Effect.fn("product.listRouteRecords")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* store
            .listRouteRecords(50)
            .pipe(Effect.catch((cause) => failInternal("product.listRouteRecords", cause)));
        }),
      )
      .handle(
        "saveManualAffordabilityMeasurement",
        Effect.fn("product.saveManualAffordabilityMeasurement")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          if (
            args.payload.buckets.some(
              (bucket) => bucket.paymentMode === "subscription" && bucket.usage.costUsd !== null,
            )
          ) {
            return yield* Effect.fail(
              validation(
                "Subscription measurements must leave API cost unknown; record reported quota separately.",
              ),
            );
          }
          const record: Domain.AffordabilityMeasurement = {
            ...args.payload,
            recordId: NodeCrypto.randomUUID(),
            mode: "manual",
            source: "manual-attested",
            planIds: [],
            recordedAt: yield* nowIso,
          };
          yield* store
            .appendAffordabilityRecord(record)
            .pipe(
              Effect.catch((cause) =>
                failInternal("product.saveManualAffordabilityMeasurement", cause),
              ),
            );
          return record;
        }),
      )
      .handle(
        "listAffordabilityMeasurements",
        Effect.fn("product.listAffordabilityMeasurements")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* store
            .listAffordabilityRecords(500)
            .pipe(
              Effect.catch((cause) => failInternal("product.listAffordabilityMeasurements", cause)),
            );
        }),
      )
      .handle(
        "captureAppAffordabilityMeasurement",
        Effect.fn("product.captureAppAffordabilityMeasurement")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const record = yield* captureAppAffordabilityMeasurement(
            args.payload,
            NodeCrypto.randomUUID(),
            yield* nowIso,
          ).pipe(
            Effect.provideService(ProductStore, store),
            Effect.provideService(Verification, verification),
            Effect.catch((cause): Effect.Effect<never, ProductHttpFailure> =>
              cause._tag === "CaptureError"
                ? Effect.fail(validation(cause.detail))
                : failInternal("product.captureAppAffordabilityMeasurement", cause),
            ),
          );
          yield* store
            .appendAffordabilityRecord(record)
            .pipe(
              Effect.catch((cause) =>
                failInternal("product.captureAppAffordabilityMeasurement.save", cause),
              ),
            );
          return record;
        }),
      )
      .handle(
        "affordabilityReport",
        Effect.fn("product.affordabilityReport")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const records = yield* store
            .listAffordabilityRecords(500)
            .pipe(Effect.catch((cause) => failInternal("product.affordabilityReport", cause)));
          const truncated = records.length >= 500;
          const selected =
            args.query.comparisonId === undefined
              ? records
              : records.filter((record) => record.comparisonId === args.query.comparisonId);
          const report = Domain.affordabilityPilotReport(selected);
          return {
            ...report,
            comparisons: truncated
              ? report.comparisons.map((comparison) => ({
                  ...comparison,
                  verdict: "inconclusive" as const,
                  reasons: [
                    ...comparison.reasons,
                    "The bounded ledger may omit earlier attempts; a complete comparison cannot be established.",
                  ],
                }))
              : report.comparisons,
            categories: truncated
              ? report.categories.map((category) => ({ ...category, passes: 0 }))
              : report.categories,
            pilotPass: !truncated && report.pilotPass,
            truncated,
            scope: truncated
              ? `${report.scope} The latest 500 records are shown; a full pilot verdict is unavailable.`
              : report.scope,
          };
        }),
      )
      .handle(
        "listAffordabilityPlans",
        Effect.fn("product.listAffordabilityPlans")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* listAffordabilityPlans().pipe(
            Effect.provideService(ProductStore, store),
            Effect.catch((cause) => failInternal("product.listAffordabilityPlans", cause)),
          );
        }),
      )
      .handle(
        "affordabilityConditions",
        Effect.fn("product.affordabilityConditions")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const found = yield* affordabilityConditions(args.query.planId).pipe(
            Effect.provideService(ProductStore, store),
            Effect.catch((cause) => failInternal("product.affordabilityConditions", cause)),
          );
          if (!found.ok) {
            return yield* found.detail === "A selected plan is not recorded."
              ? notFound(args.query.planId)
              : validation(found.detail);
          }
          return found.value;
        }),
      )
      .handle(
        "startPipeline",
        Effect.fn("product.startPipeline")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          return yield* scheduler
            .startPipeline(args.params.planId, now)
            .pipe(Effect.catch((error) => failScheduler(error)));
        }),
      )
      .handle(
        "getPipeline",
        Effect.fn("product.getPipeline")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* scheduler
            .getPipeline(args.params.planId)
            .pipe(Effect.catch((cause) => failInternal("product.getPipeline", cause)));
        }),
      )
      .handle(
        "cancelPipeline",
        Effect.fn("product.cancelPipeline")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          return yield* scheduler
            .cancelPipeline(args.params.planId, now)
            .pipe(Effect.catch((error) => failScheduler(error)));
        }),
      )
      .handle(
        "getProjectBrief",
        Effect.fn("product.getProjectBrief")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* store
            .loadProjectBrief(args.params.projectId)
            .pipe(Effect.catch((cause) => failInternal("product.getProjectBrief", cause)));
        }),
      )
      .handle(
        "saveProjectBrief",
        Effect.fn("product.saveProjectBrief")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const now = yield* nowIso;
          const trimmed = args.payload.content.trim();
          yield* store
            .saveProjectBrief({
              projectId: args.params.projectId,
              content: trimmed,
              updatedAt: now,
            })
            .pipe(Effect.catch((cause) => failInternal("product.saveProjectBrief", cause)));
          return yield* store
            .loadProjectBrief(args.params.projectId)
            .pipe(Effect.catch((cause) => failInternal("product.saveProjectBrief", cause)));
        }),
      );
  }),
);
