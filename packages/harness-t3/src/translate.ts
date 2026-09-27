/**
 * Translation from T3 shapes to the provider-neutral harness contract.
 *
 * Provider model ids survive unchanged; aliases stay product display data; raw
 * provider payloads and secret-bearing fields never enter a normalized event.
 * Provider-specific failures are normalized into typed harness failures at the
 * harness boundary.
 */

import type {
  ModelCapabilities,
  OrchestrationThread,
  ProviderOptionDescriptor,
  ProviderRuntimeEvent,
  ServerProvider,
  ServerProviderModel,
} from "@t3tools/contracts";
import { isProviderAvailable } from "@t3tools/contracts";
import type {
  NormalizedEvent,
  NormalizedUsage,
  PendingPermissionRequest,
  PendingQuestion,
  Provider,
  ProviderStatus,
  SessionActivity,
  SessionMessage,
  TurnOutcome,
} from "@review-workspace-next/harness";
import type { HarnessSessionSnapshot } from "@review-workspace-next/harness";

/**
 * Translate provider token usage into the provider-neutral shape. A provider
 * that reports no usage yields undefined, never a fabricated zero.
 */
function normalizedUsage(
  tokenUsage:
    | {
        readonly usageStatus: "complete" | "partial" | "unavailable";
        readonly inputTokens?: number | undefined;
        readonly outputTokens?: number | undefined;
        readonly cachedInputTokens?: number | undefined;
        readonly cacheCreationTokens?: number | undefined;
        readonly reasoningTokens?: number | undefined;
      }
    | undefined,
  totalCostUsd: number | undefined,
): NormalizedUsage | undefined {
  if (tokenUsage === undefined) {
    return totalCostUsd === undefined ? undefined : { status: "partial", totalCostUsd };
  }
  return {
    status: tokenUsage.usageStatus,
    ...(tokenUsage.inputTokens !== undefined ? { inputTokens: tokenUsage.inputTokens } : {}),
    ...(tokenUsage.outputTokens !== undefined ? { outputTokens: tokenUsage.outputTokens } : {}),
    ...(tokenUsage.cachedInputTokens !== undefined
      ? { cachedInputTokens: tokenUsage.cachedInputTokens }
      : {}),
    ...(tokenUsage.cacheCreationTokens !== undefined
      ? { cacheCreationTokens: tokenUsage.cacheCreationTokens }
      : {}),
    ...(tokenUsage.reasoningTokens !== undefined
      ? { reasoningTokens: tokenUsage.reasoningTokens }
      : {}),
    ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
  };
}

const REASONING_OPTION_ID = "reasoningEffort";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function openRequests(
  thread: OrchestrationThread,
): Map<string, OrchestrationThread["activities"][number]> {
  const requests = new Map<string, OrchestrationThread["activities"][number]>();
  for (const activity of thread.activities) {
    const payload = isRecord(activity.payload) ? activity.payload : null;
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : null;
    if (requestId === null) continue;
    if (activity.kind === "approval.requested" || activity.kind === "user-input.requested") {
      requests.set(requestId, activity);
    } else if (activity.kind === "approval.resolved" || activity.kind === "user-input.resolved") {
      requests.delete(requestId);
    } else if (
      (activity.kind === "provider.approval.respond.failed" ||
        activity.kind === "provider.user-input.respond.failed") &&
      isRecord(activity.payload) &&
      typeof activity.payload.detail === "string" &&
      (activity.payload.detail.includes("stale pending") ||
        activity.payload.detail.includes("unknown pending"))
    ) {
      requests.delete(requestId);
    }
  }
  return requests;
}

function providerStatusFromServer(snapshot: ServerProvider): ProviderStatus {
  if (snapshot.availability === "unavailable") return "unknown";
  switch (snapshot.status) {
    case "ready":
    case "warning":
    case "error":
    case "disabled":
      return snapshot.status;
  }
}

export function providerCapabilitiesFromServer(snapshot: ServerProvider): ReadonlyArray<string> {
  const capabilities: Array<string> = [];
  if (snapshot.enabled && snapshot.installed && isProviderAvailable(snapshot)) {
    capabilities.push("session-resume", "cancellation", "permission-request", "question");
  }
  if (snapshot.supportsConversationRollback === true) {
    capabilities.push("conversation-rollback");
  }
  return capabilities;
}

function reasoningSettingsFromModelCapabilities(
  capabilities: ModelCapabilities | null,
): ReadonlyArray<string> | undefined {
  if (capabilities?.optionDescriptors === undefined) return undefined;
  const reasoning = capabilities.optionDescriptors.find(
    (descriptor): descriptor is Extract<ProviderOptionDescriptor, { type: "select" }> =>
      descriptor.type === "select" && descriptor.id === REASONING_OPTION_ID,
  );
  if (!reasoning) return undefined;
  return reasoning.options.map((option) => option.id);
}

function modelCapabilitiesFromModelCapabilities(
  capabilities: ModelCapabilities | null,
): ReadonlyArray<string> | undefined {
  if (capabilities?.optionDescriptors === undefined) return undefined;
  const values: Array<string> = [];
  if (
    capabilities.optionDescriptors.some(
      (descriptor) => descriptor.type === "select" && descriptor.id === REASONING_OPTION_ID,
    )
  ) {
    values.push("reasoning");
  }
  return values.length > 0 ? values : undefined;
}

export function modelFromServer(
  provider: ServerProvider,
  model: ServerProviderModel,
): Provider["models"][number] {
  return {
    slug: model.slug,
    name: model.name,
    ...(model.aliases !== undefined ? { aliases: model.aliases } : {}),
    available: provider.enabled && provider.installed && isProviderAvailable(provider),
    ...(model.isDefault !== undefined ? { isDefault: model.isDefault } : {}),
    ...(reasoningSettingsFromModelCapabilities(model.capabilities) !== undefined
      ? { supportedReasoningSettings: reasoningSettingsFromModelCapabilities(model.capabilities) }
      : {}),
    ...(modelCapabilitiesFromModelCapabilities(model.capabilities) !== undefined
      ? { capabilities: modelCapabilitiesFromModelCapabilities(model.capabilities) }
      : {}),
  };
}

export function providerFromServer(snapshot: ServerProvider): Provider {
  const detail = snapshot.message ?? snapshot.unavailableReason;
  return {
    instanceId: String(snapshot.instanceId),
    driver: String(snapshot.driver),
    displayName: snapshot.displayName ?? String(snapshot.driver),
    enabled: snapshot.enabled,
    installed: snapshot.installed,
    status: providerStatusFromServer(snapshot),
    ...(detail !== undefined && detail !== null ? { detail } : {}),
    capabilities: providerCapabilitiesFromServer(snapshot),
    models: snapshot.models.map((model) => modelFromServer(snapshot, model)),
  };
}

function messageFromThread(message: OrchestrationThread["messages"][number]): SessionMessage {
  return {
    id: String(message.id),
    role: message.role === "assistant" ? "assistant" : "user",
    text: message.text,
    at: message.createdAt,
  };
}

function activityFromThread(activity: OrchestrationThread["activities"][number]): SessionActivity {
  const tone: SessionActivity["tone"] =
    activity.tone === "tool"
      ? "tool"
      : activity.tone === "approval"
        ? "approval"
        : activity.tone === "error"
          ? "error"
          : "info";
  return {
    id: String(activity.id),
    tone,
    kind: activity.kind,
    summary: activity.summary,
    at: activity.createdAt,
  };
}

function pendingQuestionFromThread(thread: OrchestrationThread): PendingQuestion | undefined {
  for (const activity of openRequests(thread).values()) {
    if (activity.kind !== "user-input.requested") continue;
    const payload = isRecord(activity.payload) ? activity.payload : null;
    const questions = Array.isArray(payload?.questions) ? payload.questions : [];
    const items = (questions as Array<Record<string, unknown>>).map((question, index) => {
      const prompt =
        typeof question.question === "string"
          ? question.question
          : typeof question.prompt === "string"
            ? question.prompt
            : activity.summary;
      const id =
        typeof question.id === "string"
          ? question.id
          : `${String((payload?.requestId as string | undefined) ?? activity.id)}:${index}`;
      const options = Array.isArray(question.options)
        ? (question.options as Array<Record<string, unknown>>)
            .map((option) => ({
              value: typeof option.value === "string" ? option.value : "",
              ...(typeof option.label === "string" ? { label: option.label } : {}),
            }))
            .filter((option) => option.value.length > 0)
        : undefined;
      return {
        id,
        prompt,
        ...(options !== undefined ? { options } : {}),
      };
    });
    const requestId = String((payload?.requestId as string | undefined) ?? activity.id);
    return {
      requestId,
      questions: items,
      prompt: items[0]?.prompt ?? activity.summary,
      at: activity.createdAt,
    };
  }
  return undefined;
}

function pendingPermissionFromThread(
  thread: OrchestrationThread,
): PendingPermissionRequest | undefined {
  for (const activity of openRequests(thread).values()) {
    if (activity.kind !== "approval.requested") continue;
    const payload = isRecord(activity.payload) ? activity.payload : null;
    const options = Array.isArray(payload?.options)
      ? (payload.options as Array<{ readonly decision?: unknown; readonly label?: unknown }>)
          .map((option) => ({
            decision: String(option.decision ?? option.label ?? ""),
            ...(typeof option.label === "string" ? { label: option.label } : {}),
          }))
          .filter((option) => option.decision.length > 0)
      : [];
    const requestId = String((payload?.requestId as string | undefined) ?? activity.id);
    return {
      requestId,
      permission: activity.summary,
      ...(typeof payload?.detail === "string" ? { justification: payload.detail } : {}),
      options,
      at: activity.createdAt,
    };
  }
  return undefined;
}

function turnOutcomeFromThread(thread: OrchestrationThread): TurnOutcome | undefined {
  const latest = thread.latestTurn;
  if (!latest) return undefined;
  const at = latest.completedAt ?? latest.startedAt ?? latest.requestedAt ?? thread.updatedAt;
  switch (latest.state) {
    case "completed":
      return { state: "completed", turnId: String(latest.turnId), at };
    case "error":
      return {
        state: "failed",
        turnId: String(latest.turnId),
        at,
        error: thread.session?.lastError ?? undefined,
      };
    case "interrupted":
      return { state: "cancelled", turnId: String(latest.turnId), at };
    case "running":
      return undefined;
  }
}

function sessionStateFromThread(
  thread: OrchestrationThread,
): HarnessSessionSnapshot["session"]["state"] {
  const outcome = turnOutcomeFromThread(thread);
  if (outcome) return outcome.state;
  if (pendingPermissionFromThread(thread)) return "blocked-on-permission";
  if (pendingQuestionFromThread(thread)) return "blocked-on-question";
  if (thread.latestTurn?.state === "running" || thread.session?.status === "running") {
    return "running";
  }
  return "created";
}

export function snapshotFromThread(thread: OrchestrationThread): HarnessSessionSnapshot {
  return {
    session: {
      sessionId: String(thread.id),
      providerInstanceId: String(thread.modelSelection.instanceId),
      providerModelId: thread.modelSelection.model,
      ...(thread.projectId !== undefined ? { projectId: String(thread.projectId) } : {}),
      worktreePath: thread.worktreePath ?? "",
      state: sessionStateFromThread(thread),
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
    },
    messages: thread.messages.map(messageFromThread),
    activities: thread.activities.map(activityFromThread),
    pendingQuestion: pendingQuestionFromThread(thread),
    pendingPermission: pendingPermissionFromThread(thread),
    latestTurn: turnOutcomeFromThread(thread),
    delivered:
      thread.latestTurn !== null &&
      thread.latestTurn !== undefined &&
      thread.messages.some((message) => message.role === "user"),
  };
}

export function normalizeProviderRuntimeEvent(event: ProviderRuntimeEvent): NormalizedEvent | null {
  const sessionId = String(event.threadId);
  const at = event.createdAt;
  const eventId = String(event.eventId);
  switch (event.type) {
    case "turn.started":
      return {
        kind: "activity",
        id: `activity:${eventId}`,
        at,
        sessionId,
        summary: "provider turn started",
        tone: "info",
      };
    case "turn.completed": {
      const usage = normalizedUsage(event.payload.tokenUsage, event.payload.totalCostUsd);
      switch (event.payload.state) {
        case "completed":
          return {
            kind: "completed",
            id: `completed:${eventId}`,
            at,
            sessionId,
            ...(usage !== undefined ? { usage } : {}),
          };
        case "failed":
          return {
            kind: "failed",
            id: `failed:${eventId}`,
            at,
            sessionId,
            error: event.payload.errorMessage ?? "provider turn failed",
          };
        case "interrupted":
        case "cancelled":
          return {
            kind: "cancelled",
            id: `cancelled:${eventId}`,
            at,
            sessionId,
            ...(usage !== undefined ? { usage } : {}),
          };
      }
      break;
    }
    case "turn.aborted": {
      const usage = normalizedUsage(event.payload.tokenUsage, undefined);
      return {
        kind: "cancelled",
        id: `cancelled:${eventId}`,
        at,
        sessionId,
        reason: event.payload.reason,
        ...(usage !== undefined ? { usage } : {}),
      };
    }
    case "content.delta": {
      if (event.payload.streamKind !== "assistant_text") return null;
      return {
        kind: "assistant-message",
        id: `assistant:${eventId}`,
        at,
        sessionId,
        text: event.payload.delta,
      };
    }
    case "item.started": {
      if (event.payload.itemType === "assistant_message") {
        return {
          kind: "activity",
          id: `activity:${eventId}`,
          at,
          sessionId,
          summary: event.payload.title ?? "assistant message started",
          tone: "info",
        };
      }
      return {
        kind: "tool-activity",
        id: `tool:${eventId}`,
        at,
        sessionId,
        summary: event.payload.title ?? event.payload.itemType,
      };
    }
    case "item.completed": {
      if (event.payload.itemType === "assistant_message") {
        return {
          kind: "assistant-message",
          id: `assistant:${eventId}`,
          at,
          sessionId,
          text: event.payload.detail ?? event.payload.title ?? "",
        };
      }
      return {
        kind: "tool-activity",
        id: `tool:${eventId}`,
        at,
        sessionId,
        summary: event.payload.title ?? event.payload.detail ?? event.payload.itemType,
      };
    }
    case "tool.summary":
      return {
        kind: "tool-activity",
        id: `tool:${eventId}`,
        at,
        sessionId,
        summary: event.payload.summary,
      };
    case "request.opened":
      return {
        kind: "permission-request",
        id: `permission:${eventId}`,
        at,
        sessionId,
        requestId: String(event.requestId ?? eventId),
        permission: event.payload.detail ?? event.payload.requestType,
        ...(event.payload.detail !== undefined ? { justification: event.payload.detail } : {}),
        options: (event.payload.options ?? []).map((option) => ({
          decision: option.decision,
          ...(option.label !== undefined ? { label: option.label } : {}),
        })),
      };
    case "user-input.requested": {
      const questions = event.payload.questions.map((question, index) => {
        const prompt = question.question ?? "provider asked a question";
        const id = question.id ?? `${String(event.requestId ?? eventId)}:${index}`;
        return {
          id,
          prompt,
          ...(question.options !== undefined && question.options.length > 0
            ? {
                options: question.options.flatMap((option) =>
                  option.value === undefined
                    ? []
                    : [
                        {
                          value: option.value,
                          ...(option.label !== undefined ? { label: option.label } : {}),
                        },
                      ],
                ),
              }
            : {}),
        };
      });
      return {
        kind: "question",
        id: `question:${eventId}`,
        at,
        sessionId,
        requestId: String(event.requestId ?? eventId),
        questions,
        prompt: questions[0]?.prompt ?? "provider asked a question",
      };
    }
    case "runtime.error": {
      return {
        kind: "failed",
        id: `failed:${eventId}`,
        at,
        sessionId,
        error: event.payload.message,
      };
    }
    case "runtime.warning": {
      return {
        kind: "warning",
        id: `warning:${eventId}`,
        at,
        sessionId,
        message: event.payload.message,
      };
    }
    case "config.warning": {
      return {
        kind: "warning",
        id: `warning:${eventId}`,
        at,
        sessionId,
        message: event.payload.summary,
      };
    }
    case "deprecation.notice": {
      return {
        kind: "warning",
        id: `warning:${eventId}`,
        at,
        sessionId,
        message: event.payload.summary,
      };
    }
    default:
      return null;
  }
}
