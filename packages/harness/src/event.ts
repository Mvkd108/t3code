/**
 * Normalized provider events.
 *
 * The product persists and displays only these events. Raw provider payloads,
 * secret values, and tool output never enter a normalized event; the T3
 * translation layer keeps them in provider-owned stores.
 */

export type NormalizedEvent =
  | {
      readonly kind: "session-created";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly providerInstanceId: string;
      readonly providerModelId: string;
      readonly worktreePath: string;
    }
  | {
      readonly kind: "message-accepted";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly operationId: string;
    }
  | {
      readonly kind: "activity";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly summary: string;
      readonly tone: "info" | "tool" | "approval" | "error";
    }
  | {
      readonly kind: "assistant-message";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly text: string;
    }
  | {
      readonly kind: "tool-activity";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly summary: string;
    }
  | {
      readonly kind: "question";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      /** Native request identifier; the callback the provider expects. */
      readonly requestId: string;
      /** Every question of this request, each with its native id. */
      readonly questions: ReadonlyArray<{
        readonly id: string;
        readonly prompt: string;
        readonly options?:
          | ReadonlyArray<{
              readonly value: string;
              readonly label?: string | undefined;
            }>
          | undefined;
      }>;
      /** Single-question convenience label (first question), for legacy renderers. */
      readonly prompt: string;
    }
  | {
      readonly kind: "permission-request";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly requestId: string;
      readonly permission: string;
      readonly justification?: string | undefined;
      readonly options: ReadonlyArray<{
        readonly decision: string;
        readonly label?: string | undefined;
      }>;
    }
  | {
      readonly kind: "warning";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly message: string;
    }
  | {
      readonly kind: "failed";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly error: string;
    }
  | {
      readonly kind: "cancelled";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly reason?: string | undefined;
    }
  | {
      readonly kind: "completed";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
    }
  | {
      readonly kind: "recovery-decision";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly decision: "resume" | "fail" | "complete" | "cancel";
      readonly reason: string;
    };
