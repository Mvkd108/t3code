/**
 * Normalized provider events.
 *
 * The product persists and displays only these events. Raw provider payloads,
 * secret values, and tool output never enter a normalized event; the T3
 * translation layer keeps them in provider-owned stores.
 */

export interface NormalizedUsage {
  readonly status: "complete" | "partial" | "unavailable";
  /** Reported accounting scope; absence does not establish child-agent coverage. */
  readonly usageScope?: "main_agent" | undefined;
  readonly hasSubagents?: boolean | undefined;
  /** Total input including reported cache reads/writes; breakdowns are subsets. */
  readonly inputTokens?: number | undefined;
  /** Total output including reported reasoning; reasoningTokens is a subset. */
  readonly outputTokens?: number | undefined;
  readonly cachedInputTokens?: number | undefined;
  readonly cacheCreationTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
  readonly totalCostUsd?: number | undefined;
}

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
      readonly usage?: NormalizedUsage | undefined;
    }
  | {
      readonly kind: "cancelled";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly reason?: string | undefined;
      readonly usage?: NormalizedUsage | undefined;
    }
  | {
      readonly kind: "completed";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly usage?: NormalizedUsage | undefined;
    }
  | {
      readonly kind: "recovery-decision";
      readonly id: string;
      readonly at: string;
      readonly sessionId: string;
      readonly decision: "resume" | "fail" | "complete" | "cancel";
      readonly reason: string;
    };

/** Summed usage across a run's terminal events. */
export interface RunUsageTotals {
  readonly status: "complete" | "partial" | "unavailable";
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly reasoningTokens: number;
  readonly totalCostUsd?: number | undefined;
}

/**
 * Sum the provider-reported usage over a run's events, or undefined when no
 * terminal event carried any. A provider that reported only partial usage makes
 * the whole total `partial`, so a UI can never present a partial sum as exact.
 */
export function summarizeRunUsage(
  events: ReadonlyArray<NormalizedEvent>,
): RunUsageTotals | undefined {
  const entries = events.flatMap((event) =>
    (event.kind === "completed" || event.kind === "cancelled" || event.kind === "failed") &&
    event.usage !== undefined
      ? [event.usage]
      : [],
  );
  if (entries.length === 0) return undefined;
  let status: RunUsageTotals["status"] =
    entries.length ===
    events.filter(
      (event) =>
        event.kind === "completed" || event.kind === "cancelled" || event.kind === "failed",
    ).length
      ? "complete"
      : "partial";
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let cacheCreationTokens = 0;
  let reasoningTokens = 0;
  let totalCostUsd: number | undefined;
  for (const usage of entries) {
    if (
      usage.status !== "complete" ||
      usage.hasSubagents === true ||
      usage.inputTokens === undefined ||
      usage.outputTokens === undefined
    )
      status = "partial";
    inputTokens += usage.inputTokens ?? 0;
    outputTokens += usage.outputTokens ?? 0;
    cachedInputTokens += usage.cachedInputTokens ?? 0;
    cacheCreationTokens += usage.cacheCreationTokens ?? 0;
    reasoningTokens += usage.reasoningTokens ?? 0;
    if (usage.totalCostUsd !== undefined) {
      totalCostUsd = (totalCostUsd ?? 0) + usage.totalCostUsd;
    }
  }
  return {
    status,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    reasoningTokens,
    ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
  };
}
