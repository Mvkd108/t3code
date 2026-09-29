/**
 * The T3 implementation of the provider-neutral harness contract.
 *
 * Every operation is translated here onto the T3-typed seam (`T3Runtime`); the
 * seam's live implementation lives in the host where the real orchestration
 * services are in scope. T3 types never leak upward: callers see only the
 * harness contract.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import {
  ApprovalRequestId,
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ProviderApprovalDecision,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  type CreateSessionInput,
  type CreateWorktreeResult,
  type DeliveryStatus,
  type HarnessCapabilities,
  type HarnessError,
  type HarnessShape,
  type InspectDeliveryInput,
  type Model,
  type NormalizedEvent,
  type ProviderCatalogue,
  type SendMessageInput,
} from "@review-workspace-next/harness";
import { Harness } from "@review-workspace-next/harness";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import { T3Runtime, type T3BackendError } from "./backend.ts";
import {
  modelFromServer,
  normalizeProviderRuntimeEvent,
  providerFromServer,
  snapshotFromThread,
} from "./translate.ts";

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

function optionFromNullable<A>(value: A | null | undefined): Option.Option<A> {
  return value === null || value === undefined ? Option.none() : Option.some(value);
}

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

  const createSession: HarnessShape["createSession"] = (input: CreateSessionInput) =>
    Effect.gen(function* () {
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
          createdAt: now,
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
    });

  const inspectSession: HarnessShape["inspectSession"] = (sessionId) =>
    backend
      .getThread(sessionId)
      .pipe(Effect.map(Option.map(snapshotFromThread)), Effect.mapError(toDeliveryError));

  const getProject: HarnessShape["getProject"] = (projectId) =>
    backend.getProject(projectId).pipe(
      Effect.map((project) =>
        Option.map(project, (value) => ({
          projectId: String(value.id),
          workspaceRoot: value.workspaceRoot,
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
        })),
      ),
      Effect.mapError(toProviderError("list-projects")),
    );

  const sendMessage: HarnessShape["sendMessage"] = (input: SendMessageInput) =>
    Effect.gen(function* () {
      const now = yield* nowIso;
      yield* backend
        .dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make(input.operationId),
          threadId: ThreadId.make(input.sessionId),
          message: {
            messageId: MessageId.make(`msg-${input.operationId}`),
            role: "user",
            text: input.message,
            attachments: [],
          },
          runtimeMode: "approval-required",
          interactionMode: "default",
          createdAt: now,
        })
        .pipe(Effect.mapError(toMessageError));
      return { accepted: true };
    });

  const streamEvents: HarnessShape["streamEvents"] = (sessionId) =>
    Stream.merge(
      backend.streamProviderRuntimeEvents.pipe(
        Stream.filter((event) => sessionId === undefined || String(event.threadId) === sessionId),
        Stream.filterMap((event) =>
          Option.match(optionFromNullable(normalizeProviderRuntimeEvent(event)), {
            onNone: () => Result.failVoid,
            onSome: (value) => Result.succeed(value),
          }),
        ),
      ),
      // A failed `turn/start` is recorded by orchestration but never emitted as
      // a provider event; without this, the run would stay silent after
      // `message-accepted`. Surface it as a normalized `failed` event.
      backend.streamTurnStartFailures.pipe(
        Stream.filter((failure) => sessionId === undefined || failure.threadId === sessionId),
        Stream.map((failure): NormalizedEvent => ({
          kind: "failed",
          id: failure.eventId,
          at: failure.at,
          sessionId: failure.threadId,
          error: failure.detail,
        })),
      ),
    ).pipe(Stream.mapError(toProviderError("event-stream")));

  const answerQuestion: HarnessShape["answerQuestion"] = (input) =>
    Effect.gen(function* () {
      const now = yield* nowIso;
      yield* backend
        .dispatch({
          type: "thread.user-input.respond",
          commandId: CommandId.make(`answer-question:${input.requestId}:${input.sessionId}`),
          threadId: ThreadId.make(input.sessionId),
          requestId: ApprovalRequestId.make(input.requestId),
          answers: Object.fromEntries(
            input.answers.map(({ questionId, answer }) => [questionId, answer]),
          ),
          createdAt: now,
        })
        .pipe(Effect.mapError(toInputError("answer-question")));
    });

  const answerPermissionRequest: HarnessShape["answerPermissionRequest"] = (input) =>
    Effect.gen(function* () {
      const now = yield* nowIso;
      yield* backend
        .dispatch({
          type: "thread.approval.respond",
          commandId: CommandId.make(`answer-permission:${input.requestId}:${input.sessionId}`),
          threadId: ThreadId.make(input.sessionId),
          requestId: ApprovalRequestId.make(input.requestId),
          decision: input.decision as ProviderApprovalDecision,
          createdAt: now,
        })
        .pipe(Effect.mapError(toInputError("answer-permission")));
    });

  const cancelOperation: HarnessShape["cancelOperation"] = (input) =>
    Effect.gen(function* () {
      const now = yield* nowIso;
      const command = {
        type: "thread.turn.interrupt" as const,
        commandId: CommandId.make(`cancel:${input.operationId}`),
        threadId: ThreadId.make(input.sessionId),
        createdAt: now,
      };
      yield* backend.dispatch(command).pipe(Effect.mapError(toInputError("cancel")));
    });

  const inspectDelivery: HarnessShape["inspectDelivery"] = (input: InspectDeliveryInput) =>
    backend.getThread(input.sessionId).pipe(
      Effect.map((thread): DeliveryStatus => {
        if (Option.isNone(thread)) return "not-delivered";
        const current = thread.value;
        if (input.message !== undefined && input.message.length > 0) {
          return current.messages.some(
            (message) => message.role === "user" && message.text === input.message,
          )
            ? "delivered"
            : "not-delivered";
        }
        return current.latestTurn !== null ||
          current.latestTurn !== undefined ||
          current.messages.some((message) => message.role === "user")
          ? "delivered"
          : "not-delivered";
      }),
      Effect.mapError(toDeliveryError),
    );

  const inspectTerminalOutcome: HarnessShape["inspectTerminalOutcome"] = (input) =>
    backend.getThread(input.sessionId).pipe(
      Effect.map((thread) => {
        if (Option.isNone(thread)) return Option.none();
        const latest = thread.value.latestTurn;
        if (!latest) return Option.none();
        switch (latest.state) {
          case "completed":
            return Option.some("completed" as const);
          case "error":
            return Option.some("failed" as const);
          case "interrupted":
            return Option.some("cancelled" as const);
          case "running":
            return Option.none();
        }
      }),
      Effect.mapError(toDeliveryError),
    );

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
  };
  return harness;
});

export const T3HarnessLive = Layer.effect(Harness, makeT3Harness);
