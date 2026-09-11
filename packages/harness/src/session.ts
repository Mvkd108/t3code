/**
 * Harness session identity and inspection snapshots.
 *
 * The product stores a harness session identity so a restart can resume or
 * inspect the exact provider session that produced an approved step's turn.
 * The harness session id is the provider/harness session identity; the product
 * never fabricates a replacement session for an unknown identity.
 */

export type SessionState =
  | "created"
  | "running"
  | "blocked-on-question"
  | "blocked-on-permission"
  | "needs-recovery-decision"
  | "completed"
  | "failed"
  | "cancelled"
  | "unknown";

export interface HarnessSession {
  /** Provider/harness session id. Unknown identities must fail, never recreate. */
  readonly sessionId: string;
  readonly providerInstanceId: string;
  readonly providerModelId: string;
  readonly projectId?: string | undefined;
  /** Exact worktree path; must survive a round-trip unchanged. */
  readonly worktreePath: string;
  readonly state: SessionState;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SessionMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly at: string;
}

export interface SessionActivity {
  readonly id: string;
  readonly tone: "info" | "tool" | "approval" | "error";
  readonly kind: string;
  readonly summary: string;
  readonly at: string;
}

export interface PendingQuestionItem {
  /** Native per-question identifier inside the request. */
  readonly id: string;
  readonly prompt: string;
  readonly options?:
    | ReadonlyArray<{
        readonly value: string;
        readonly label?: string | undefined;
      }>
    | undefined;
}

export interface PendingQuestion {
  /** Native request identifier; the callback the provider expects. */
  readonly requestId: string;
  /** The full question list of this request (multi-question requests preserve every question). */
  readonly questions: ReadonlyArray<PendingQuestionItem>;
  /** Single-question convenience label (first question), for legacy renderers. */
  readonly prompt: string;
  readonly at: string;
}

export interface PermissionOption {
  readonly decision: string;
  readonly label?: string | undefined;
}

export interface PendingPermissionRequest {
  readonly requestId: string;
  readonly permission: string;
  readonly justification?: string | undefined;
  readonly options: ReadonlyArray<PermissionOption>;
  readonly at: string;
}

export interface TurnOutcome {
  readonly state: "completed" | "failed" | "cancelled";
  readonly turnId: string;
  readonly at: string;
  readonly error?: string | undefined;
}

/**
 * A pull-based view of a session's current state. The product run service
 * derives normalized events from it, so restart reconciliation never depends
 * on a live event stream.
 */
export interface HarnessSessionSnapshot {
  readonly session: HarnessSession;
  readonly messages: ReadonlyArray<SessionMessage>;
  readonly activities: ReadonlyArray<SessionActivity>;
  readonly pendingQuestion: PendingQuestion | undefined;
  readonly pendingPermission: PendingPermissionRequest | undefined;
  readonly latestTurn: TurnOutcome | undefined;
  /** True when the operation was delivered to the provider session. */
  readonly delivered: boolean;
}
