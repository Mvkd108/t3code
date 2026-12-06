import type {
  ModelCapabilities,
  OrchestrationV2ThreadProjection,
  OrchestrationV2DomainEvent,
  ProviderOptionDescriptor,
  ServerProvider,
  ServerProviderModel,
} from "@t3tools/contracts";
import { isProviderAvailable } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type {
  NormalizedEvent,
  NormalizedUsage,
  PendingPermissionRequest,
  PendingQuestion,
  Provider,
  ProviderStatus,
  SessionActivity,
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
        readonly usageScope?: "main_agent" | undefined;
        readonly hasSubagents?: boolean | undefined;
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
    status:
      tokenUsage.usageStatus === "complete" && tokenUsage.hasSubagents === true
        ? "partial"
        : tokenUsage.usageStatus,
    ...(tokenUsage.usageScope !== undefined ? { usageScope: tokenUsage.usageScope } : {}),
    ...(tokenUsage.hasSubagents !== undefined ? { hasSubagents: tokenUsage.hasSubagents } : {}),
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
    ...(snapshot.version !== null ? { version: snapshot.version } : {}),
    enabled: snapshot.enabled,
    installed: snapshot.installed,
    status: providerStatusFromServer(snapshot),
    ...(detail !== undefined && detail !== null ? { detail } : {}),
    capabilities: providerCapabilitiesFromServer(snapshot),
    models: snapshot.models.map((model) => modelFromServer(snapshot, model)),
  };
}

export function operationRun(thread: OrchestrationV2ThreadProjection, operationId?: string) {
  if (operationId !== undefined) {
    const message = thread.messages.find(
      (candidate) => candidate.role === "user" && String(candidate.id) === `msg-${operationId}`,
    );
    return thread.runs.find((run) => run.id === message?.runId && run.userMessageId === message.id);
  }
  return thread.runs.reduce<OrchestrationV2ThreadProjection["runs"][number] | undefined>(
    (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
    undefined,
  );
}

export function snapshotFromThread(
  projection: OrchestrationV2ThreadProjection,
  operationId?: string,
  quiescent = false,
): HarnessSessionSnapshot {
  const thread = projection.thread;
  const run = operationRun(projection, operationId);
  const attempt = projection.attempts.find((candidate) => candidate.id === run?.activeAttemptId);
  const turn = projection.providerTurns
    .filter((candidate) => candidate.runAttemptId === attempt?.id)
    .sort((a, b) => b.ordinal - a.ordinal)[0];
  const scopedItems = projection.turnItems.filter(
    (item) => run !== undefined && item.runId === run.id,
  );
  const linkedRequests = new Set(
    scopedItems.flatMap((item) => ("requestId" in item ? [item.requestId] : [])),
  );
  const pending = projection.runtimeRequests.filter(
    (request) =>
      request.status === "pending" &&
      (request.providerTurnId === turn?.id || linkedRequests.has(request.id)),
  );
  let pendingQuestion: PendingQuestion | undefined;
  let pendingPermission: PendingPermissionRequest | undefined;
  for (const item of scopedItems) {
    if (!("requestId" in item) || !pending.some((request) => request.id === item.requestId))
      continue;
    if (item.type === "user_input_request") {
      const questions = item.questions.map((question) => ({
        id: question.id,
        prompt: question.question,
        options: question.options.map((option) => ({
          value: option.value ?? option.label,
          label: option.label,
        })),
      }));
      pendingQuestion = {
        requestId: String(item.requestId),
        questions,
        prompt: questions[0]?.prompt ?? "provider asked a question",
        at: DateTime.formatIso(item.updatedAt),
      };
    } else if (item.type === "approval_request") {
      pendingPermission = {
        requestId: String(item.requestId),
        permission: item.prompt ?? item.title ?? item.requestKind,
        options: (item.options ?? []).map((option) => ({
          decision: option.decision,
          label: option.label,
        })),
        at: DateTime.formatIso(item.updatedAt),
      };
    }
  }
  const failure = scopedItems.findLast((item) => item.type === "error");
  const state = run?.status;
  const terminal =
    state === "completed"
      ? "completed"
      : state === "failed"
        ? "failed"
        : state === "interrupted" || state === "cancelled"
          ? "cancelled"
          : undefined;
  const usage =
    quiescent && turn ? normalizedUsage(turn.turnTokenUsage, turn.totalCostUsd) : undefined;
  const latestTurn: TurnOutcome | undefined =
    terminal && quiescent && run && (turn || terminal === "failed")
      ? {
          state: terminal,
          turnId: String(turn?.id ?? run.id),
          at: DateTime.formatIso(turn?.completedAt ?? run.completedAt ?? projection.updatedAt),
          ...(failure?.type === "error" ? { error: failure.failure.message } : {}),
          ...(usage ? { usage } : {}),
        }
      : undefined;
  return {
    session: {
      sessionId: String(thread.id),
      providerInstanceId: String(thread.modelSelection.instanceId),
      providerModelId: thread.modelSelection.model,
      projectId: String(thread.projectId),
      worktreePath: thread.worktreePath ?? "",
      createdAt: DateTime.formatIso(thread.createdAt),
      updatedAt: DateTime.formatIso(projection.updatedAt),
      state:
        thread.deletedAt !== null || (operationId !== undefined && run === undefined)
          ? "needs-recovery-decision"
          : (latestTurn?.state ??
            (pendingPermission
              ? "blocked-on-permission"
              : pendingQuestion
                ? "blocked-on-question"
                : run
                  ? "running"
                  : "created")),
    },
    messages: projection.messages
      .filter(
        (message) => operationId === undefined || (run !== undefined && message.runId === run.id),
      )
      .filter((message) => message.role !== "system")
      .map((message) => ({
        id: String(message.id),
        role: message.role === "assistant" ? "assistant" : "user",
        text: message.text,
        at: DateTime.formatIso(message.createdAt),
      })),
    activities: scopedItems
      .filter((item) => item.type !== "user_message" && item.type !== "assistant_message")
      .map((item): SessionActivity => ({
        id: String(item.id),
        kind: item.type,
        summary: item.title ?? item.type,
        tone:
          item.type === "error" ? "error" : item.type === "approval_request" ? "approval" : "tool",
        at: DateTime.formatIso(item.updatedAt),
      })),
    pendingQuestion,
    pendingPermission,
    latestTurn,
    delivered: run !== undefined,
  };
}

export function normalizeDomainEvent(event: OrchestrationV2DomainEvent): NormalizedEvent {
  const base = {
    id: String(event.id),
    sessionId: String(event.threadId),
    at: DateTime.formatIso(event.occurredAt),
  };
  if (event.type === "message.updated" && event.payload.role === "assistant") {
    return { ...base, kind: "assistant-message", text: event.payload.text };
  }
  // These are wake-up signals. The consumer inspects the operation-linked native snapshot before accepting terminal proof.
  return { ...base, kind: "activity", tone: "info", summary: event.type };
}
