/**
 * Durable coordinator conversation.
 *
 * The coordinator conversation is product-owned and durable: messages and the
 * structured planning state persist separately from the approved immutable
 * plan snapshot. A later message revises the active draft without forgetting
 * the project, objective, accepted constraints, or earlier answers.
 */

import type { CoordinatorProposal } from "./coordinatorProposal.ts";

export type CoordinatorConversationState =
  | "drafting"
  | "needs-input"
  | "awaiting-approval"
  | "approved"
  | "revised";

export interface CoordinatorMessage {
  readonly messageId: string;
  readonly conversationId: string;
  readonly role: "user" | "assistant" | "system";
  readonly content: string;
  readonly createdAt: string;
}

export interface CoordinatorModelSelection {
  readonly providerInstanceId: string;
  readonly providerModelId: string;
}

export interface CoordinatorConversation {
  readonly conversationId: string;
  readonly projectId: string;
  readonly objective: string;
  readonly coordinatorModel: CoordinatorModelSelection;
  readonly state: CoordinatorConversationState;
  /** The active draft plan id, if the coordinator produced one. */
  readonly activePlanId?: string | undefined;
  /** The structured proposal behind the active draft plan. */
  readonly activeProposal?: CoordinatorProposal | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}
