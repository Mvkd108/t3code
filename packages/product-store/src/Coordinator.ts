/**
 * Model-driven coordinator service.
 *
 * The coordinator runs through the provider-neutral harness: the user picks any
 * discovered compatible provider/model, and the coordinator turns are executed
 * as harness sessions. Model output is untrusted; it is parsed deterministically
 * into a versioned structured proposal and converted into a validated draft
 * `StructuredPlan` by the existing product-domain validation. The coordinator
 * never modifies project files, starts implementation agents, runs commands,
 * approves its own plan, or accepts work for the user.
 */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type {
  CoordinatorConversation,
  CoordinatorMessage,
  CoordinatorProposal,
  CoordinatorProposalQuestion,
  ExecutionBudget,
  StructuredPlan,
} from "@review-workspace-next/product-domain";
import type { ModelSelection } from "@review-workspace-next/harness";

import type { ProductStoreFailure } from "./errors.ts";

export interface CoordinatorContextInput {
  readonly conversationId: string;
  readonly projectId: string;
  readonly objective: string;
}

export interface CoordinatorContext {
  readonly project: { readonly id: string; readonly workspaceRoot: string };
  /** Current Git status in the project workspace (server-derived, data). */
  readonly gitStatus: string;
  readonly checkDefinitions: ReadonlyArray<{
    readonly checkId: string;
    readonly required: boolean;
  }>;
  readonly planSummaries: ReadonlyArray<string>;
  readonly runSummaries: ReadonlyArray<string>;
  readonly catalogueSummary: string;
  readonly now: string;
}

/** Supplies the server-derived context the coordinator may read before approval. */
export interface CoordinatorContextSupplierShape {
  readonly supply: (
    input: CoordinatorContextInput,
  ) => Effect.Effect<CoordinatorContext, CoordinatorError>;
}

export class CoordinatorContextSupplier extends Context.Service<
  CoordinatorContextSupplier,
  CoordinatorContextSupplierShape
>()("@review-workspace-next/product-store/Coordinator/CoordinatorContextSupplier") {}

export interface StartConversationInput {
  readonly conversationId: string;
  readonly projectId: string;
  readonly objective: string;
  readonly coordinatorModel: ModelSelection;
  readonly now: string;
  /** The operator's call/spend ceiling for any plan this command proposes. */
  readonly budget?: ExecutionBudget | undefined;
}

export interface SendMessageInput {
  readonly conversationId: string;
  readonly content: string;
  readonly now: string;
  /** Applied to a plan this turn proposes; omitted keeps the plan unbudgeted. */
  readonly budget?: ExecutionBudget | undefined;
}

export interface AnswerConversationQuestionInput {
  readonly conversationId: string;
  readonly requestId: string;
  readonly answers: ReadonlyArray<{ readonly questionId: string; readonly answer: unknown }>;
  readonly now: string;
}

export interface AnswerConversationPermissionInput {
  readonly conversationId: string;
  readonly requestId: string;
  readonly decision: string;
  readonly now: string;
}

export interface CoordinatorTurnResult {
  readonly messageId: string;
  readonly reply: string;
  readonly output: CoordinatorOutputKind;
  readonly conversation: CoordinatorConversation;
  readonly draftPlan: StructuredPlan | undefined;
  readonly unresolvedQuestions: ReadonlyArray<CoordinatorProposalQuestion>;
  /** Why an invalid proposal was not turned into a plan, when applicable. */
  readonly rejection?: string | undefined;
}

export type CoordinatorOutputKind =
  | { readonly type: "proposal"; readonly proposal: CoordinatorProposal }
  | { readonly type: "chat"; readonly message: string }
  | { readonly type: "question"; readonly question: string; readonly reason: string };

export interface ConversationView {
  readonly conversation: CoordinatorConversation;
  readonly messages: ReadonlyArray<CoordinatorMessage>;
}

export type CoordinatorError =
  | { readonly kind: "unknown-conversation"; readonly conversationId: string }
  | { readonly kind: "conversation-exists"; readonly conversationId: string }
  | { readonly kind: "provider-not-found"; readonly providerInstanceId: string }
  | {
      readonly kind: "model-not-found";
      readonly providerModelId: string;
      readonly providerInstanceId: string;
    }
  | {
      readonly kind: "coordinator-model-unavailable";
      readonly providerModelId: string;
      readonly providerInstanceId: string;
      readonly detail: string;
    }
  | { readonly kind: "proposal-rejected"; readonly detail: string }
  | { readonly kind: "provider-failed"; readonly detail: string }
  | { readonly kind: "harness-failed"; readonly operation: string; readonly detail: string }
  | { readonly kind: "context-failed"; readonly detail: string };

export interface CoordinatorShape {
  readonly startConversation: (
    input: StartConversationInput,
  ) => Effect.Effect<CoordinatorTurnResult, CoordinatorError | ProductStoreFailure>;
  readonly sendMessage: (
    input: SendMessageInput,
  ) => Effect.Effect<CoordinatorTurnResult, CoordinatorError | ProductStoreFailure>;
  /** Answer a native question the coordinator's session asked, keeping the session. */
  readonly answerQuestion: (
    input: AnswerConversationQuestionInput,
  ) => Effect.Effect<CoordinatorTurnResult, CoordinatorError | ProductStoreFailure>;
  /** Answer a native permission the coordinator's session requested, keeping the session. */
  readonly answerPermission: (
    input: AnswerConversationPermissionInput,
  ) => Effect.Effect<CoordinatorTurnResult, CoordinatorError | ProductStoreFailure>;
  readonly getConversation: (
    conversationId: string,
  ) => Effect.Effect<Option.Option<ConversationView>, ProductStoreFailure>;
}

export class Coordinator extends Context.Service<Coordinator, CoordinatorShape>()(
  "@review-workspace-next/product-store/Coordinator",
) {}
