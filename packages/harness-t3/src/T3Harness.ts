// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import {
  RuntimeRequestId,
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ProviderApprovalDecision,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  type AnswerPermissionInput,
  type AnswerQuestionInput,
  type CancelOperationInput,
  type CreateSessionInput,
  type CreateWorktreeResult,
  type DeliveryStatus,
  type HarnessCapabilities,
  type HarnessError,
  type HarnessShape,
  type InspectDeliveryInput,
  type Model,
  type ProviderCatalogue,
  type SendMessageInput,
} from "@review-workspace-next/harness";
import { Harness } from "@review-workspace-next/harness";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Stream from "effect/Stream";

import { T3Runtime, type T3BackendError } from "./backend.ts";
import {
  operationRun,
  modelFromServer,
  normalizeDomainEvent,
  providerFromServer,
  snapshotFromThread,
} from "./translate.ts";

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

function nextThreadId(): string {
  return `product-${NodeCrypto.randomBytes(12).toString("hex")}`;
}

const toSessionCreationError = (cause: T3BackendError): HarnessError => ({
  kind: "session-creation-failed",
  ...(cause.detail.length > 0 ? { detail: cause.detail } : {}),
});

const toMessageError = (cause: T3BackendError): HarnessError => ({
  kind: "message-not-accepted",
  ...(cause.detail.length > 0 ? { detail: cause.detail } : {}),
});

const toInputError =
  (operation: string) =>
  (cause: T3BackendError): HarnessError => ({
    kind: "invalid-input",
    detail: `${operation}: ${cause.detail}`,
  });

const toProviderError =
  (operation: string) =>
  (cause: T3BackendError): HarnessError => ({
    kind: "provider-failed",
    detail: `${operation}: ${cause.detail}`,
  });

const toDeliveryError = (cause: T3BackendError): HarnessError => ({
  kind: "delivery-ambiguous",
  sessionId: "",
  ...(cause.detail.length > 0 ? { detail: cause.detail } : {}),
});

const CAPABILITIES: HarnessCapabilities = {
  sessionResume: true,
  sessionInspection: true,
  worktreeCreation: true,
  questionAnswering: true,
  permissionAnswering: true,
  cancellation: true,
  deliveryInspection: true,
  terminalInspection: true,
};

const makeT3Harness = Effect.gen(function* () {
  const backend = yield* T3Runtime;
  const inspectWorktree: HarnessShape["inspectWorktree"] = (path, baseRef) =>
    backend
      .inspectWorktree(path, baseRef)
      .pipe(Effect.mapError(toProviderError("inspect-worktree")));

  const discoverProviders: HarnessShape["discoverProviders"] = backend.listProviders.pipe(
    Effect.map((providers: ReadonlyArray<ServerProvider>): ProviderCatalogue =>
      providers.map(providerFromServer),
    ),
    Effect.mapError(toProviderError("provider-discovery")),
  );

  const discoverModels: HarnessShape["discoverModels"] = (providerInstanceId) =>
    backend.listProviders.pipe(
      Effect.mapError(toProviderError("model-discovery")),
      Effect.map((providers) => {
        const provider = providers.find(
          (candidate) => String(candidate.instanceId) === providerInstanceId,
        );
        if (!provider) {
          return null;
        }
        return provider.models.map((model): Model => modelFromServer(provider, model));
      }),
      Effect.flatMap((models) => {
        if (models === null) {
          return Effect.fail({
            kind: "provider-not-found",
            providerInstanceId,
          } satisfies HarnessError);
        }
        return Effect.succeed(models);
      }),
    );

  const createSession: HarnessShape["createSession"] = Effect.fn("T3Harness.createSession")(
    function* (input: CreateSessionInput) {
      if (!input.projectId) {
        return yield* Effect.fail({
          kind: "invalid-input",
          detail: "projectId is required",
        } satisfies HarnessError);
      }
      const project = yield* backend
        .getProject(input.projectId)
        .pipe(Effect.mapError(toSessionCreationError));
      if (Option.isNone(project)) {
        return yield* Effect.fail({
          kind: "invalid-input",
          detail: `unknown project ${input.projectId}`,
        } satisfies HarnessError);
      }
      const threadId = nextThreadId();
      const now = yield* nowIso;
      yield* backend
        .dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "server",
          commandId: CommandId.make(`product-session-create:${threadId}`),
          threadId: ThreadId.make(threadId),
          projectId: ProjectId.make(input.projectId),
          title: `product run ${threadId}`,
          modelSelection: {
            instanceId: ProviderInstanceId.make(input.model.providerInstanceId),
            model: input.model.providerModelId,
            ...(input.model.reasoning !== undefined
              ? { options: [{ id: "reasoningEffort", value: input.model.reasoning }] }
              : {}),
          },
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: input.worktreePath,
        })
        .pipe(Effect.mapError(toSessionCreationError));
      return {
        sessionId: threadId,
        providerInstanceId: input.model.providerInstanceId,
        providerModelId: input.model.providerModelId,
        projectId: input.projectId,
        worktreePath: input.worktreePath,
        state: "created",
        createdAt: now,
        updatedAt: now,
      };
    },
  );

  const inspectSession: HarnessShape["inspectSession"] = Effect.fn("T3Harness.inspectSession")(
    function* (sessionId: string, operationId?: string) {
      const found = yield* backend.getThread(sessionId).pipe(Effect.mapError(toDeliveryError));
      if (Option.isNone(found)) return Option.none();
      const run = operationRun(found.value, operationId);
      const quiescent =
        run === undefined
          ? false
          : yield* backend
              .isOperationQuiescent(sessionId, String(run.id))
              .pipe(Effect.mapError(toDeliveryError));
      return Option.some(snapshotFromThread(found.value, operationId, quiescent));
    },
  );

  const getProject: HarnessShape["getProject"] = (projectId) =>
    backend.getProject(projectId).pipe(
      Effect.map((project) =>
        Option.map(project, (value) => ({
          projectId: String(value.id),
          workspaceRoot: value.workspaceRoot,
          title: value.title,
        })),
      ),
      Effect.mapError(toProviderError("get-project")),
    );

  const listProjects: HarnessShape["listProjects"] = () =>
    backend.listProjects().pipe(
      Effect.map((projects) =>
        projects.map((project) => ({
          projectId: String(project.id),
          workspaceRoot: project.workspaceRoot,
          title: project.title,
        })),
      ),
      Effect.mapError(toProviderError("list-projects")),
    );

  const sendMessage: HarnessShape["sendMessage"] = (input: SendMessageInput) =>
    backend
      .dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "server",
        commandId: CommandId.make(input.operationId),
        threadId: ThreadId.make(input.sessionId),
        messageId: MessageId.make(`msg-${input.operationId}`),
        text: input.message,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      })
      .pipe(Effect.mapError(toMessageError), Effect.as({ accepted: true as const }));

  const streamEvents: HarnessShape["streamEvents"] = (sessionId) =>
    backend.streamDomainEvents.pipe(
      Stream.filter((event) => sessionId === undefined || String(event.threadId) === sessionId),
      Stream.map(normalizeDomainEvent),
      Stream.mapError(toProviderError("event-stream")),
    );

  const answerQuestion: HarnessShape["answerQuestion"] = Effect.fn("T3Harness.answerQuestion")(
    function* (input: AnswerQuestionInput) {
      yield* backend
        .dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`answer-question:${input.requestId}:${input.sessionId}`),
          threadId: ThreadId.make(input.sessionId),
          requestId: RuntimeRequestId.make(input.requestId),
          answers: Object.fromEntries(
            input.answers.map(({ questionId, answer }) => [questionId, answer]),
          ),
        })
        .pipe(Effect.mapError(toInputError("answer-question")));
    },
  );

  const answerPermissionRequest: HarnessShape["answerPermissionRequest"] = Effect.fn(
    "T3Harness.answerPermissionRequest",
  )(function* (input: AnswerPermissionInput) {
    yield* backend
      .dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make(`answer-permission:${input.requestId}:${input.sessionId}`),
        threadId: ThreadId.make(input.sessionId),
        requestId: RuntimeRequestId.make(input.requestId),
        decision: input.decision as ProviderApprovalDecision,
      })
      .pipe(Effect.mapError(toInputError("answer-permission")));
  });

  const cancelOperation: HarnessShape["cancelOperation"] = Effect.fn("T3Harness.cancelOperation")(
    function* (input: CancelOperationInput) {
      const found = yield* backend
        .getThread(input.sessionId)
        .pipe(Effect.mapError(toInputError("cancel")));
      const run =
        Option.isSome(found) && found.value.thread.deletedAt === null
          ? operationRun(found.value, input.operationId)
          : undefined;
      if (!run)
        return yield* Effect.fail({
          kind: "invalid-input",
          detail: "cannot cancel: the original operation is unavailable",
        } satisfies HarnessError);
      if (
        run.status === "completed" ||
        run.status === "failed" ||
        run.status === "cancelled" ||
        run.status === "interrupted"
      )
        return;
      yield* backend
        .dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(`cancel:${input.operationId}`),
          threadId: ThreadId.make(input.sessionId),
          runId: run.id,
        })
        .pipe(Effect.mapError(toInputError("cancel")));
    },
  );

  const inspectDelivery: HarnessShape["inspectDelivery"] = (input: InspectDeliveryInput) =>
    backend.getThread(input.sessionId).pipe(
      Effect.map((thread): DeliveryStatus => {
        if (Option.isNone(thread) || thread.value.thread.deletedAt !== null) return "unknown";
        const message = thread.value.messages.find(
          (candidate) =>
            candidate.role === "user" && String(candidate.id) === `msg-${input.operationId}`,
        );
        if (message)
          return input.message === undefined || message.text === input.message
            ? "delivered"
            : "unknown";
        return thread.value.runs.length > 0 ||
          thread.value.messages.some((message) => message.role === "user")
          ? "unknown"
          : "not-delivered";
      }),
      Effect.mapError(toDeliveryError),
    );

  const inspectTerminalOutcome: HarnessShape["inspectTerminalOutcome"] = Effect.fn(
    "T3Harness.inspectTerminalOutcome",
  )(function* (input: InspectDeliveryInput) {
    const found = yield* backend.getThread(input.sessionId).pipe(Effect.mapError(toDeliveryError));
    if (Option.isNone(found) || found.value.thread.deletedAt !== null) return Option.none();
    const message = found.value.messages.find(
      (candidate) =>
        candidate.role === "user" && String(candidate.id) === `msg-${input.operationId}`,
    );
    if (!message || (input.message !== undefined && message.text !== input.message))
      return Option.none();
    const run = operationRun(found.value, input.operationId);
    if (!run) return Option.none();
    const quiescent = yield* backend
      .isOperationQuiescent(input.sessionId, String(run.id))
      .pipe(Effect.mapError(toDeliveryError));
    const snapshot = snapshotFromThread(found.value, input.operationId, quiescent);
    return snapshot.latestTurn ? Option.some(snapshot.latestTurn.state) : Option.none();
  });

  const createWorktree: HarnessShape["createWorktree"] = (input) =>
    backend
      .createWorktree({
        cwd: input.projectPath,
        // Create a new branch for the worktree (the git core refuses to check
        // out a ref that does not exist yet, so the branch must be created).
        newRefName: input.branch ?? "t3code/product",
        refName: input.baseBranch ?? "HEAD",
        path: input.path ?? null,
        ...(input.baseBranch !== undefined ? { baseRefName: input.baseBranch } : {}),
      })
      .pipe(
        Effect.map((result): CreateWorktreeResult => ({
          worktreePath: result.worktree.path,
          branch: result.worktree.refName,
        })),
        Effect.mapError(toInputError("create-worktree")),
      );

  const harness: HarnessShape = {
    capabilities: CAPABILITIES,
    discoverProviders,
    discoverModels,
    getProject,
    listProjects,
    createSession,
    inspectSession,
    sendMessage,
    streamEvents,
    answerQuestion,
    answerPermissionRequest,
    cancelOperation,
    inspectDelivery,
    inspectTerminalOutcome,
    createWorktree,
    inspectWorktree,
  };
  return harness;
});

export const T3HarnessLive = Layer.effect(Harness, makeT3Harness);
