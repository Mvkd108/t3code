/**
 * Deterministic in-memory harness for product tests.
 *
 * The product's unit tests run against this fake; the T3 adapter is proven by
 * the harness-t3 contract tests against T3's real orchestration harness. A
 * fake provider never counts as a real provider.
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { HarnessError } from "./errors.ts";
import type { NormalizedEvent } from "./event.ts";
import type { Model, ProviderCatalogue } from "./provider.ts";
import type {
  HarnessSession,
  HarnessSessionSnapshot,
  PendingPermissionRequest,
  PendingQuestion,
  TurnOutcome,
} from "./session.ts";
import {
  type AnswerPermissionInput,
  type AnswerQuestionInput,
  type CancelOperationInput,
  type CreateSessionInput,
  type CreateWorktreeInput,
  type DeliveryStatus,
  type HarnessShape,
  type InspectDeliveryInput,
  type ModelSelection,
  type ProjectInfo,
  type SendMessageInput,
} from "./service.ts";

export interface FakeSessionState {
  readonly sessionId: string;
  readonly providerInstanceId: string;
  readonly providerModelId: string;
  readonly worktreePath: string;
  readonly createdAt: string;
  updatedAt: string;
  messages: ReadonlyArray<{
    readonly id: string;
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly at: string;
  }>;
  activities: ReadonlyArray<{
    readonly id: string;
    readonly tone: "info" | "tool" | "approval" | "error";
    readonly kind: string;
    readonly summary: string;
    readonly at: string;
  }>;
  pendingQuestion: PendingQuestion | undefined;
  pendingPermission: PendingPermissionRequest | undefined;
  latestTurn: TurnOutcome | undefined;
  delivered: boolean;
  events: ReadonlyArray<NormalizedEvent>;
}

export interface FakeHarnessState {
  catalogue: ProviderCatalogue;
  readonly projects: ReadonlyMap<string, ProjectInfo>;
  /** Existing sessions by session id; unknown identities fail. */
  readonly sessions: Map<string, FakeSessionState>;
  /** Scripted events emitted on the next stream subscription. */
  queuedEvents: Array<NormalizedEvent>;
  readonly worktrees: Array<{ readonly worktreePath: string; readonly branch: string }>;
  /** Injection: reject session creation. */
  failSessionCreation: boolean;
  /** Injection: reject message acceptance. */
  failMessageAcceptance: boolean;
  /** Injection: ambiguous delivery. */
  ambiguousDelivery: boolean;
  /** Injection: reject isolated-worktree creation. */
  failCreateWorktree: boolean;
  readonly calls: {
    createSession: Array<CreateSessionInput>;
    sendMessage: Array<SendMessageInput>;
    answerQuestion: Array<AnswerQuestionInput>;
    answerPermission: Array<AnswerPermissionInput>;
    cancelOperation: Array<CancelOperationInput>;
    inspectDelivery: Array<InspectDeliveryInput>;
    createWorktree: Array<CreateWorktreeInput>;
  };
}

export function makeFakeHarnessState(initial?: Partial<FakeHarnessState>): FakeHarnessState {
  const state: FakeHarnessState = {
    catalogue: initial?.catalogue ?? [],
    projects: initial?.projects ?? new Map<string, ProjectInfo>(),
    sessions: initial?.sessions ?? new Map<string, FakeSessionState>(),
    queuedEvents: initial?.queuedEvents ?? [],
    worktrees: initial?.worktrees ?? [],
    failSessionCreation: initial?.failSessionCreation ?? false,
    failMessageAcceptance: initial?.failMessageAcceptance ?? false,
    ambiguousDelivery: initial?.ambiguousDelivery ?? false,
    failCreateWorktree: initial?.failCreateWorktree ?? false,
    calls: {
      createSession: [],
      sendMessage: [],
      answerQuestion: [],
      answerPermission: [],
      cancelOperation: [],
      inspectDelivery: [],
      createWorktree: [],
    },
  };
  return state;
}

function optionFromNullable<A>(value: A | null | undefined): Option.Option<A> {
  return value === null || value === undefined ? Option.none() : Option.some(value);
}

/** Deterministic clock for the fake harness. */
const FIXED_NOW = "2026-09-11T00:00:00.000Z";

function snapshotOf(state: FakeSessionState): HarnessSessionSnapshot {
  const session: HarnessSession = {
    sessionId: state.sessionId,
    providerInstanceId: state.providerInstanceId,
    providerModelId: state.providerModelId,
    worktreePath: state.worktreePath,
    state: state.latestTurn
      ? state.latestTurn.state
      : state.pendingQuestion
        ? "blocked-on-question"
        : state.pendingPermission
          ? "blocked-on-permission"
          : "running",
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
  };
  return {
    session,
    messages: state.messages,
    activities: state.activities,
    pendingQuestion: state.pendingQuestion,
    pendingPermission: state.pendingPermission,
    latestTurn: state.latestTurn,
    delivered: state.delivered,
  };
}

export function makeFakeHarness(state: FakeHarnessState): HarnessShape {
  const fail = (error: HarnessError): Effect.Effect<never, HarnessError> => Effect.fail(error);

  return {
    inspectWorktree: (_path, baseRef) =>
      Effect.succeed({
        head: "fake-baseline",
        clean: true,
        ...(baseRef !== undefined ? { patch: "fake dependency changes" } : {}),
      }),
    capabilities: {
      sessionResume: true,
      sessionInspection: true,
      worktreeCreation: true,
      questionAnswering: true,
      permissionAnswering: true,
      cancellation: true,
      deliveryInspection: true,
      terminalInspection: true,
    },
    discoverProviders: Effect.sync(() => state.catalogue),
    discoverModels: (providerInstanceId) => {
      const provider = state.catalogue.find((entry) => entry.instanceId === providerInstanceId);
      if (!provider) {
        return fail({ kind: "provider-not-found", providerInstanceId });
      }
      return Effect.succeed(provider.models);
    },
    getProject: (projectId) => Effect.succeed(optionFromNullable(state.projects.get(projectId))),
    listProjects: (): Effect.Effect<ReadonlyArray<ProjectInfo>, HarnessError> =>
      Effect.succeed([...state.projects.values()]),
    createSession: (input) => {
      if (state.failSessionCreation) {
        return fail({ kind: "session-creation-failed" });
      }
      state.calls.createSession.push(input);
      const provider = state.catalogue.find(
        (entry) => entry.instanceId === input.model.providerInstanceId,
      );
      if (!provider) {
        return fail({
          kind: "provider-not-found",
          providerInstanceId: input.model.providerInstanceId,
        });
      }
      const model = provider.models.find((entry) => entry.slug === input.model.providerModelId);
      if (!model) {
        return fail({ kind: "model-not-found", providerModelId: input.model.providerModelId });
      }
      if (!model.available) {
        return fail({ kind: "model-unavailable", providerModelId: input.model.providerModelId });
      }
      const sessionId = `fake-session-${state.sessions.size + 1}`;
      const now = FIXED_NOW;
      const session: FakeSessionState = {
        sessionId,
        providerInstanceId: input.model.providerInstanceId,
        providerModelId: input.model.providerModelId,
        worktreePath: input.worktreePath,
        createdAt: now,
        updatedAt: now,
        messages: [],
        activities: [],
        pendingQuestion: undefined,
        pendingPermission: undefined,
        latestTurn: undefined,
        delivered: false,
        events: [],
      };
      state.sessions.set(sessionId, session);
      return Effect.succeed({
        sessionId,
        providerInstanceId: session.providerInstanceId,
        providerModelId: session.providerModelId,
        worktreePath: session.worktreePath,
        state: "created",
        createdAt: now,
        updatedAt: now,
      });
    },
    inspectSession: (sessionId) => {
      const session = state.sessions.get(sessionId);
      if (!session) {
        return Effect.succeed(Option.none());
      }
      return Effect.succeed(Option.some(snapshotOf(session)));
    },
    sendMessage: (input) => {
      if (state.failMessageAcceptance) {
        return fail({ kind: "message-not-accepted" });
      }
      state.calls.sendMessage.push(input);
      const session = state.sessions.get(input.sessionId);
      if (!session) {
        return fail({ kind: "session-not-found", sessionId: input.sessionId });
      }
      session.messages = [
        ...session.messages,
        {
          id: `msg-${session.messages.length + 1}`,
          role: "user",
          text: input.message,
          at: input.operationId,
        },
      ];
      session.delivered = true;
      session.updatedAt = input.operationId;
      return Effect.succeed({ accepted: true });
    },
    streamEvents: (sessionId) => {
      const events =
        sessionId === undefined
          ? state.queuedEvents
          : state.queuedEvents.filter((event) => event.sessionId === sessionId);
      return Stream.fromIterable(events);
    },
    answerQuestion: (input) => {
      state.calls.answerQuestion.push(input);
      const session = state.sessions.get(input.sessionId);
      if (!session) {
        return fail({ kind: "session-not-found", sessionId: input.sessionId });
      }
      if (session.pendingQuestion && session.pendingQuestion.requestId === input.requestId) {
        session.pendingQuestion = undefined;
      }
      session.updatedAt = FIXED_NOW;
      return Effect.void;
    },
    answerPermissionRequest: (input) => {
      state.calls.answerPermission.push(input);
      const session = state.sessions.get(input.sessionId);
      if (!session) {
        return fail({ kind: "session-not-found", sessionId: input.sessionId });
      }
      if (session.pendingPermission && session.pendingPermission.requestId === input.requestId) {
        session.pendingPermission = undefined;
      }
      session.updatedAt = FIXED_NOW;
      return Effect.void;
    },
    cancelOperation: (input) => {
      state.calls.cancelOperation.push(input);
      const session = state.sessions.get(input.sessionId);
      if (!session) {
        return fail({ kind: "session-not-found", sessionId: input.sessionId });
      }
      session.latestTurn = {
        state: "cancelled",
        turnId: input.operationId,
        at: FIXED_NOW,
      };
      session.updatedAt = FIXED_NOW;
      return Effect.void;
    },
    inspectDelivery: (input) => {
      state.calls.inspectDelivery.push(input);
      if (state.ambiguousDelivery) {
        return Effect.succeed("unknown" as DeliveryStatus);
      }
      const session = state.sessions.get(input.sessionId);
      if (!session) {
        return Effect.succeed("not-delivered" as DeliveryStatus);
      }
      return Effect.succeed(
        session.delivered ? ("delivered" as DeliveryStatus) : ("not-delivered" as DeliveryStatus),
      );
    },
    inspectTerminalOutcome: (input) => {
      const session = state.sessions.get(input.sessionId);
      if (!session || !session.latestTurn) {
        return Effect.succeed(Option.none());
      }
      return Effect.succeed(Option.some(session.latestTurn.state));
    },
    createWorktree: (input) => {
      state.calls.createWorktree.push(input);
      if (state.failCreateWorktree) {
        return fail({ kind: "worktree-creation-failed" });
      }
      const branch = input.branch ?? `wt-${state.worktrees.length + 1}`;
      const worktreePath =
        input.path ?? `${input.projectPath}-worktree-${state.worktrees.length + 1}`;
      state.worktrees.push({ worktreePath, branch });
      return Effect.succeed({ worktreePath, branch });
    },
  };
}

/** Convenience: validate a model selection against a catalogue (shared helper). */
export function modelExistsInCatalogue(
  catalogue: ProviderCatalogue,
  selection: ModelSelection,
): Option.Option<Model> {
  const provider = catalogue.find((entry) => entry.instanceId === selection.providerInstanceId);
  if (!provider) return Option.none();
  const model = provider.models.find((entry) => entry.slug === selection.providerModelId);
  return optionFromNullable(model);
}
