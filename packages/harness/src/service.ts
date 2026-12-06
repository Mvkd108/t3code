import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Stream from "effect/Stream";

import type { HarnessError } from "./errors.ts";
import type { NormalizedEvent } from "./event.ts";
import type { Model, ProviderCatalogue } from "./provider.ts";
import type { HarnessSession, HarnessSessionSnapshot } from "./session.ts";

export interface HarnessCapabilities {
  readonly sessionResume: boolean;
  readonly sessionInspection: boolean;
  readonly worktreeCreation: boolean;
  readonly questionAnswering: boolean;
  readonly permissionAnswering: boolean;
  readonly cancellation: boolean;
  readonly deliveryInspection: boolean;
  readonly terminalInspection: boolean;
}

export interface ModelSelection {
  readonly providerInstanceId: string;
  readonly providerModelId: string;
  /**
   * Provider reasoning/effort option id, when the model supports it. Providers
   * expose their accepted settings through `supportedReasoningSettings`; an
   * unsupported value is the provider's error to report, never silently
   * dropped.
   */
  readonly reasoning?: string | undefined;
}

export interface CreateSessionInput {
  readonly model: ModelSelection;
  readonly projectId?: string | undefined;
  /** Exact worktree path; must survive a round-trip unchanged. */
  readonly worktreePath: string;
}

export interface SendMessageInput {
  readonly sessionId: string;
  readonly message: string;
  /** Durable product operation identity. */
  readonly operationId: string;
}

export interface SendMessageResult {
  readonly accepted: boolean;
}

export type DeliveryStatus = "delivered" | "not-delivered" | "unknown";

export interface CreateWorktreeInput {
  readonly projectPath: string;
  readonly baseBranch?: string | undefined;
  readonly branch?: string | undefined;
  /** Host-allocated path; when omitted the harness allocates one. */
  readonly path?: string | undefined;
}

export interface CreateWorktreeResult {
  readonly worktreePath: string;
  readonly branch: string;
}

export interface AnswerQuestionInput {
  readonly sessionId: string;
  readonly requestId: string;
  /** One answer per native question id; empty answers are omitted by the provider mapping. */
  readonly answers: ReadonlyArray<{ readonly questionId: string; readonly answer: unknown }>;
}

export interface AnswerPermissionInput {
  readonly sessionId: string;
  readonly requestId: string;
  readonly decision: string;
}

export interface CancelOperationInput {
  readonly sessionId: string;
  readonly operationId: string;
}

export interface InspectDeliveryInput {
  readonly sessionId: string;
  readonly operationId: string;
  /** The exact approved message text; matched against the session when known. */
  readonly message?: string | undefined;
}

export interface ProjectInfo {
  readonly projectId: string;
  readonly workspaceRoot: string;
  readonly title?: string | undefined;
}

export interface HarnessShape {
  /** Native Git snapshot; baseRef requests a bounded patch including committed changes. */
  readonly inspectWorktree: (
    worktreePath: string,
    baseRef?: string,
  ) => Effect.Effect<
    {
      readonly head: string;
      /** Native Git clean-state observation, absent when not inspected. */
      readonly clean?: boolean | undefined;
      readonly patch?: string | undefined;
    },
    HarnessError
  >;
  /** Which operations this harness genuinely supports. */
  readonly capabilities: HarnessCapabilities;
  readonly discoverProviders: Effect.Effect<ProviderCatalogue, HarnessError>;
  readonly discoverModels: (
    providerInstanceId: string,
  ) => Effect.Effect<ReadonlyArray<Model>, HarnessError>;
  readonly getProject: (
    projectId: string,
  ) => Effect.Effect<Option.Option<ProjectInfo>, HarnessError>;
  readonly listProjects: () => Effect.Effect<ReadonlyArray<ProjectInfo>, HarnessError>;
  /** Create a provider session bound to an exact model and worktree. */
  readonly createSession: (
    input: CreateSessionInput,
  ) => Effect.Effect<HarnessSession, HarnessError>;
  /**
   * Inspect an existing session. An unknown identity must fail or be absent —
   * never create a replacement session.
   */
  readonly inspectSession: (
    sessionId: string,
    /** Scope recovered receipts and requests to this durable operation when supplied. */
    operationId?: string,
  ) => Effect.Effect<Option.Option<HarnessSessionSnapshot>, HarnessError>;
  readonly sendMessage: (input: SendMessageInput) => Effect.Effect<SendMessageResult, HarnessError>;
  /** Live normalized event stream for a session. */
  readonly streamEvents: (sessionId?: string) => Stream.Stream<NormalizedEvent, HarnessError>;
  readonly answerQuestion: (input: AnswerQuestionInput) => Effect.Effect<void, HarnessError>;
  readonly answerPermissionRequest: (
    input: AnswerPermissionInput,
  ) => Effect.Effect<void, HarnessError>;
  readonly cancelOperation: (input: CancelOperationInput) => Effect.Effect<void, HarnessError>;
  readonly inspectDelivery: (
    input: InspectDeliveryInput,
  ) => Effect.Effect<DeliveryStatus, HarnessError>;
  /** Terminal outcome of the operation, or None while it is not terminal. */
  readonly inspectTerminalOutcome: (
    input: InspectDeliveryInput,
  ) => Effect.Effect<Option.Option<"completed" | "failed" | "cancelled">, HarnessError>;
  readonly createWorktree: (
    input: CreateWorktreeInput,
  ) => Effect.Effect<CreateWorktreeResult, HarnessError>;
}

export class Harness extends Context.Service<Harness, HarnessShape>()(
  "@review-workspace-next/harness/service/Harness",
) {}
