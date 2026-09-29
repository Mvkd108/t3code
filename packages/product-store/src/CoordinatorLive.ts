/**
 * CoordinatorLive: the model-driven coordinator over the provider-neutral
 * harness.
 *
 * Each turn runs as a harness session with the user-selected coordinator
 * provider/model (validated against the server catalogue; never silently
 * substituted). The assistant reply is parsed deterministically into a
 * structured proposal; a valid proposal is converted into a draft plan that
 * requires the existing approval gate. Repository context is untrusted data.
 */

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import {
  parseCoordinatorOutput,
  proposalToStructuredPlan,
  type CoordinatorProposal,
} from "@review-workspace-next/product-domain";
import type {
  CoordinatorConversation,
  CoordinatorMessage,
  ExecutionBudget,
  StructuredPlan,
} from "@review-workspace-next/product-domain";
import { Harness } from "@review-workspace-next/harness";
import type { HarnessError, NormalizedEvent } from "@review-workspace-next/harness";

import {
  Coordinator,
  CoordinatorContextSupplier,
  type CoordinatorError,
  type CoordinatorOutputKind,
  type CoordinatorShape,
  type CoordinatorTurnResult,
  type ConversationView,
  type SendMessageInput,
  type StartConversationInput,
} from "./Coordinator.ts";
import { buildCoordinatorTurnPrompt } from "./coordinatorPrompt.ts";
import { ProductStore } from "./ProductStore.ts";

const COORDINATOR_TURN_TIMEOUT = Duration.seconds(120);

function harnessError(operation: string, error: HarnessError): CoordinatorError {
  return {
    kind: "harness-failed",
    operation,
    detail: `${error.kind}${"detail" in error && error.detail !== undefined ? `: ${error.detail}` : ""}`,
  };
}

function outputKindFromRaw(raw: string): CoordinatorOutputKind {
  const parsed = parseCoordinatorOutput(raw);
  if (Result.isFailure(parsed)) {
    return { type: "chat", message: raw.trim() };
  }
  switch (parsed.success.type) {
    case "proposal":
      return { type: "proposal", proposal: parsed.success.proposal };
    case "question":
      return {
        type: "question",
        question: parsed.success.question,
        reason: parsed.success.reason,
      };
    case "chat":
      return { type: "chat", message: parsed.success.message };
  }
}

const makeCoordinator = Effect.gen(function* () {
  const store = yield* ProductStore;
  const harness = yield* Harness;
  const contextSupplier = yield* CoordinatorContextSupplier;

  const validateCoordinatorModel = Effect.fn("coordinator.validateModel")(function* (model: {
    readonly providerInstanceId: string;
    readonly providerModelId: string;
  }) {
    const catalogue = yield* harness.discoverProviders.pipe(
      Effect.mapError((error) => harnessError("discover-providers", error)),
    );
    const provider = catalogue.find((entry) => entry.instanceId === model.providerInstanceId);
    if (!provider) {
      return yield* Effect.fail({
        kind: "provider-not-found",
        providerInstanceId: model.providerInstanceId,
      } satisfies CoordinatorError);
    }
    const discovered = provider.models.find((entry) => entry.slug === model.providerModelId);
    if (!discovered) {
      return yield* Effect.fail({
        kind: "model-not-found",
        providerModelId: model.providerModelId,
        providerInstanceId: model.providerInstanceId,
      } satisfies CoordinatorError);
    }
    if (!discovered.available) {
      return yield* Effect.fail({
        kind: "coordinator-model-unavailable",
        providerModelId: model.providerModelId,
        providerInstanceId: model.providerInstanceId,
        detail:
          "the selected coordinator model is not available; authenticate the provider through its normal harness integration or choose another model",
      } satisfies CoordinatorError);
    }
    return provider;
  });

  /** Subscribe to a session's events, run a delivery action, and wait for a
   *  terminal / question / permission boundary. */
  const runSessionTurn = Effect.fn("coordinator.runSessionTurn")(function* (
    sessionId: string,
    input: {
      readonly operationId: string;
      readonly deliver: Effect.Effect<unknown, CoordinatorError>;
    },
  ) {
    const collected = yield* Effect.scoped(
      Effect.gen(function* () {
        const fiber = yield* harness.streamEvents(sessionId).pipe(
          Stream.takeUntil(
            (event) =>
              event.kind === "completed" ||
              event.kind === "failed" ||
              event.kind === "cancelled" ||
              event.kind === "question" ||
              event.kind === "permission-request",
          ),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* input.deliver;
        return yield* Fiber.join(fiber).pipe(
          Effect.timeout(COORDINATOR_TURN_TIMEOUT),
          Effect.mapError(
            () =>
              ({
                kind: "harness-failed",
                operation: "coordinator-turn",
                detail: "coordinator turn timed out waiting for a reply",
              }) satisfies CoordinatorError,
          ),
        );
      }),
    );
    return collected;
  });

  const collectTurnEvents = Effect.fn("coordinator.collectTurnEvents")(function* (
    sessionId: string,
    operationId: string,
    prompt: string,
  ) {
    const events = yield* runSessionTurn(sessionId, {
      operationId,
      deliver: harness
        .sendMessage({ sessionId, message: prompt, operationId })
        .pipe(Effect.mapError((error) => harnessError("send-message", error))),
    });
    return Array.from(events) as ReadonlyArray<NormalizedEvent>;
  });

  /** Process collected turn events into a durable coordinator turn result. */
  const processEvents = Effect.fn("coordinator.processEvents")(function* (
    conversation: CoordinatorConversation,
    sessionId: string,
    events: ReadonlyArray<NormalizedEvent>,
    userContent: string,
    now: string,
    budget?: ExecutionBudget,
  ) {
    const history = yield* store.listCoordinatorMessages(conversation.conversationId);
    const assistantText = events
      .filter((event) => event.kind === "assistant-message")
      .map((event) => (event.kind === "assistant-message" ? event.text : ""))
      .join("");
    const nativeQuestion = events.find(
      (event) => event.kind === "question" || event.kind === "permission-request",
    );

    const userMessage: CoordinatorMessage = {
      messageId: `msg-${conversation.conversationId}-${history.length + 1}`,
      conversationId: conversation.conversationId,
      role: "user",
      content: userContent,
      createdAt: now,
    };
    const assistantMessage: CoordinatorMessage = {
      messageId: `msg-${conversation.conversationId}-${history.length + 2}`,
      conversationId: conversation.conversationId,
      role: "assistant",
      content:
        assistantText ||
        (nativeQuestion
          ? nativeQuestion.kind === "question"
            ? nativeQuestion.prompt
            : nativeQuestion.permission
          : ""),
      createdAt: now,
    };
    yield* store.appendCoordinatorMessage(userMessage);
    yield* store.appendCoordinatorMessage(assistantMessage);

    // A native provider question/permission during the coordinator turn is
    // surfaced as a planning question the operator must answer.
    if (nativeQuestion) {
      const question =
        nativeQuestion.kind === "question"
          ? nativeQuestion.prompt
          : `permission required: ${nativeQuestion.permission}`;
      const updated: CoordinatorConversation = {
        ...conversation,
        state: "needs-input",
        coordinatorSessionId: sessionId,
        ...(nativeQuestion.kind === "question"
          ? { pendingQuestionRequestId: nativeQuestion.requestId }
          : { pendingPermissionRequestId: nativeQuestion.requestId }),
        updatedAt: now,
      };
      yield* store.saveConversation(updated);
      return yield* Effect.succeed({
        messageId: assistantMessage.messageId,
        reply: assistantText,
        output: { type: "question", question, reason: "the coordinator provider asked" },
        conversation: updated,
        draftPlan: undefined,
        unresolvedQuestions: [],
      } satisfies CoordinatorTurnResult);
    }

    const output = outputKindFromRaw(assistantText);
    let draftPlan: StructuredPlan | undefined;
    let state: CoordinatorConversation["state"] =
      conversation.state === "approved" ? "revised" : "drafting";
    let activePlanId = conversation.activePlanId;
    let activeProposal: CoordinatorProposal | undefined = conversation.activeProposal;
    let rejection: string | undefined;

    if (output.type === "proposal") {
      const catalogue = yield* harness.discoverProviders.pipe(
        Effect.mapError((error) => harnessError("discover-providers", error)),
      );
      const planId = `plan-${conversation.conversationId}-${history.length + 1}`;
      const converted = proposalToStructuredPlan(
        output.proposal,
        catalogue,
        planId,
        now,
        conversation.projectId,
        budget,
      );
      if (Result.isFailure(converted)) {
        state = "needs-input";
        rejection = `the coordinator proposed an unsupported plan (${converted.failure.kind})`;
      } else {
        draftPlan = converted.success;
        yield* store.savePlan(draftPlan);
        activePlanId = planId;
        activeProposal = output.proposal;
        state =
          output.proposal.unresolvedQuestions.length > 0 ? "needs-input" : "awaiting-approval";
      }
    } else if (output.type === "question") {
      state = "needs-input";
    }

    const updated: CoordinatorConversation = {
      ...conversation,
      state,
      coordinatorSessionId: sessionId,
      ...(activePlanId !== undefined ? { activePlanId } : {}),
      ...(activeProposal !== undefined ? { activeProposal } : {}),
      updatedAt: now,
    };
    yield* store.saveConversation(updated);

    return {
      messageId: assistantMessage.messageId,
      reply: assistantText,
      output,
      conversation: updated,
      draftPlan,
      unresolvedQuestions: output.type === "proposal" ? output.proposal.unresolvedQuestions : [],
      ...(rejection !== undefined ? { rejection } : {}),
    } satisfies CoordinatorTurnResult;
  });

  const turn = Effect.fn("coordinator.turn")(function* (
    conversation: CoordinatorConversation,
    userContent: string,
    now: string,
    budget?: ExecutionBudget,
  ) {
    const context = yield* contextSupplier
      .supply({
        conversationId: conversation.conversationId,
        projectId: conversation.projectId,
        objective: conversation.objective,
      })
      .pipe(Effect.mapError((error): CoordinatorError => error));

    const history = yield* store.listCoordinatorMessages(conversation.conversationId);
    const prompt = buildCoordinatorTurnPrompt({
      context,
      contextInput: {
        conversationId: conversation.conversationId,
        projectId: conversation.projectId,
        objective: conversation.objective,
      },
      history,
      userContent,
    });

    const session = yield* harness
      .createSession({
        model: {
          providerInstanceId: conversation.coordinatorModel.providerInstanceId,
          providerModelId: conversation.coordinatorModel.providerModelId,
        },
        projectId: conversation.projectId,
        worktreePath: context.project.workspaceRoot,
      })
      .pipe(Effect.mapError((error) => harnessError("create-session", error)));

    const operationId = `coord-${conversation.conversationId}-turn-${history.length + 1}`;
    const events = yield* collectTurnEvents(session.sessionId, operationId, prompt);
    return yield* processEvents(conversation, session.sessionId, events, userContent, now, budget);
  });

  const startConversation: CoordinatorShape["startConversation"] = (
    input: StartConversationInput,
  ) =>
    Effect.gen(function* () {
      yield* validateCoordinatorModel(input.coordinatorModel);
      const existing = yield* store.loadConversation(input.conversationId);
      if (Option.isSome(existing)) {
        return yield* Effect.fail({
          kind: "conversation-exists",
          conversationId: input.conversationId,
        } satisfies CoordinatorError);
      }
      const conversation: CoordinatorConversation = {
        conversationId: input.conversationId,
        projectId: input.projectId,
        objective: input.objective,
        coordinatorModel: {
          providerInstanceId: input.coordinatorModel.providerInstanceId,
          providerModelId: input.coordinatorModel.providerModelId,
        },
        state: "drafting",
        createdAt: input.now,
        updatedAt: input.now,
      };
      yield* store.saveConversation(conversation);
      return yield* turn(conversation, input.objective, input.now, input.budget);
    });

  const sendMessage: CoordinatorShape["sendMessage"] = (input: SendMessageInput) =>
    Effect.gen(function* () {
      const existing = yield* store.loadConversation(input.conversationId);
      if (Option.isNone(existing)) {
        return yield* Effect.fail({
          kind: "unknown-conversation",
          conversationId: input.conversationId,
        } satisfies CoordinatorError);
      }
      return yield* turn(existing.value, input.content, input.now, input.budget);
    });

  const answerQuestion: CoordinatorShape["answerQuestion"] = (input) =>
    Effect.gen(function* () {
      const existing = yield* store.loadConversation(input.conversationId);
      if (Option.isNone(existing)) {
        return yield* Effect.fail({
          kind: "unknown-conversation",
          conversationId: input.conversationId,
        } satisfies CoordinatorError);
      }
      const conversation = existing.value;
      if (!conversation.coordinatorSessionId) {
        return yield* Effect.fail({
          kind: "coordinator-model-unavailable",
          providerModelId: conversation.coordinatorModel.providerModelId,
          providerInstanceId: conversation.coordinatorModel.providerInstanceId,
          detail: "the coordinator session is no longer available",
        } satisfies CoordinatorError);
      }
      const sessionId = conversation.coordinatorSessionId;
      const history = yield* store.listCoordinatorMessages(conversation.conversationId);
      const events = yield* runSessionTurn(sessionId, {
        operationId: `coord-${conversation.conversationId}-turn-${history.length + 1}`,
        deliver: harness
          .answerQuestion({
            sessionId,
            requestId: input.requestId,
            answers: input.answers,
          })
          .pipe(Effect.mapError((error) => harnessError("answer-question", error))),
      });
      return yield* processEvents(
        conversation,
        sessionId,
        Array.from(events) as ReadonlyArray<NormalizedEvent>,
        `(answer to the coordinator question: ${input.answers
          .map((entry) => entry.answer)
          .join(", ")})`,
        input.now,
      );
    });

  const answerPermission: CoordinatorShape["answerPermission"] = (input) =>
    Effect.gen(function* () {
      const existing = yield* store.loadConversation(input.conversationId);
      if (Option.isNone(existing)) {
        return yield* Effect.fail({
          kind: "unknown-conversation",
          conversationId: input.conversationId,
        } satisfies CoordinatorError);
      }
      const conversation = existing.value;
      if (!conversation.coordinatorSessionId) {
        return yield* Effect.fail({
          kind: "coordinator-model-unavailable",
          providerModelId: conversation.coordinatorModel.providerModelId,
          providerInstanceId: conversation.coordinatorModel.providerInstanceId,
          detail: "the coordinator session is no longer available",
        } satisfies CoordinatorError);
      }
      const sessionId = conversation.coordinatorSessionId;
      const history = yield* store.listCoordinatorMessages(conversation.conversationId);
      const events = yield* runSessionTurn(sessionId, {
        operationId: `coord-${conversation.conversationId}-turn-${history.length + 1}`,
        deliver: harness
          .answerPermissionRequest({
            sessionId,
            requestId: input.requestId,
            decision: input.decision,
          })
          .pipe(Effect.mapError((error) => harnessError("answer-permission", error))),
      });
      return yield* processEvents(
        conversation,
        sessionId,
        Array.from(events) as ReadonlyArray<NormalizedEvent>,
        `(permission ${input.requestId}: ${input.decision})`,
        input.now,
      );
    });

  const getConversation: CoordinatorShape["getConversation"] = (conversationId) =>
    Effect.gen(function* () {
      const conversation = yield* store.loadConversation(conversationId);
      if (Option.isNone(conversation)) return Option.none();
      const messages = yield* store.listCoordinatorMessages(conversationId);
      return Option.some({
        conversation: conversation.value,
        messages,
      } satisfies ConversationView);
    });

  return { startConversation, sendMessage, answerQuestion, answerPermission, getConversation };
});

export const CoordinatorLive = Layer.effect(Coordinator, makeCoordinator);
