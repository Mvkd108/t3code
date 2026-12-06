import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export const NOW = "2026-10-03T00:00:00.000Z";
export const AT = DateTime.makeUnsafe(NOW);
export const THREAD = ThreadId.make("session");
const INSTANCE = ProviderInstanceId.make("codex");
const PROVIDER_THREAD = ProviderThreadId.make("native-thread");
const NODE = NodeId.make("root");

export function message(operationId: string, runId: string | null, text = "same prompt") {
  return {
    id: MessageId.make(`msg-${operationId}`),
    threadId: THREAD,
    runId: runId === null ? null : RunId.make(runId),
    nodeId: null,
    createdBy: "user" as const,
    creationSource: "web" as const,
    role: "user" as const,
    text,
    attachments: [],
    streaming: false,
    createdAt: AT,
    updatedAt: AT,
  };
}

export function run(
  operationId: string,
  status: OrchestrationV2Run["status"] = "running",
  ordinal = 1,
): OrchestrationV2Run {
  return {
    id: RunId.make(`${operationId}-run`),
    threadId: THREAD,
    ordinal,
    providerInstanceId: INSTANCE,
    modelSelection: { instanceId: INSTANCE, model: "model" },
    providerThreadId: PROVIDER_THREAD,
    userMessageId: MessageId.make(`msg-${operationId}`),
    rootNodeId: NODE,
    activeAttemptId: status === "queued" ? null : RunAttemptId.make(`${operationId}-attempt`),
    status,
    requestedAt: AT,
    startedAt: status === "queued" ? null : AT,
    completedAt: ["completed", "failed", "interrupted", "cancelled"].includes(status) ? AT : null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

export function projection(
  overrides: Partial<OrchestrationV2ThreadProjection> = {},
): OrchestrationV2ThreadProjection {
  const runs = overrides.runs ?? [];
  return {
    thread: {
      id: THREAD,
      projectId: ProjectId.make("project"),
      title: "Inspection",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: INSTANCE,
      modelSelection: { instanceId: INSTANCE, model: "model" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: "C:/repo",
      activeProviderThreadId: PROVIDER_THREAD,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: THREAD },
      forkedFrom: null,
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs,
    attempts: runs.flatMap((value) =>
      value.activeAttemptId === null
        ? []
        : [
            {
              id: value.activeAttemptId,
              runId: value.id,
              attemptOrdinal: 1,
              rootNodeId: NODE,
              providerInstanceId: INSTANCE,
              providerThreadId: PROVIDER_THREAD,
              providerTurnId: ProviderTurnId.make(`${value.id}-turn`),
              reason: "initial" as const,
              status:
                value.status === "rolled_back"
                  ? ("cancelled" as const)
                  : value.status === "waiting" ||
                      value.status === "starting" ||
                      value.status === "preparing"
                    ? ("running" as const)
                    : value.status === "queued"
                      ? ("pending" as const)
                      : value.status,
              startedAt: AT,
              completedAt: value.completedAt,
            },
          ],
    ),
    providerTurns: runs.flatMap((value) =>
      value.activeAttemptId === null
        ? []
        : [
            {
              id: ProviderTurnId.make(`${value.id}-turn`),
              providerThreadId: PROVIDER_THREAD,
              nodeId: NODE,
              runAttemptId: value.activeAttemptId,
              nativeTurnRef: null,
              ordinal: value.ordinal,
              status:
                value.status === "rolled_back"
                  ? ("cancelled" as const)
                  : value.status === "waiting" ||
                      value.status === "starting" ||
                      value.status === "preparing"
                    ? ("running" as const)
                    : value.status === "queued"
                      ? ("pending" as const)
                      : value.status,
              startedAt: AT,
              completedAt: value.completedAt,
            },
          ],
    ),
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: AT,
    ...overrides,
  };
}

export function requests(operationId: string) {
  const base = {
    threadId: THREAD,
    runId: RunId.make(`${operationId}-run`),
    nodeId: NODE,
    providerThreadId: PROVIDER_THREAD,
    providerTurnId: ProviderTurnId.make(`${operationId}-run-turn`),
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "waiting" as const,
    title: null,
    startedAt: AT,
    completedAt: null,
    updatedAt: AT,
  };
  const turnItems: OrchestrationV2ThreadProjection["turnItems"] = [
    {
      ...base,
      id: TurnItemId.make(`question-${operationId}`),
      type: "user_input_request",
      requestId: RuntimeRequestId.make(`question-${operationId}`),
      questions: [{ id: "q", header: "File", question: "Which file?", options: [] }],
    },
    {
      ...base,
      id: TurnItemId.make(`permission-${operationId}`),
      type: "approval_request",
      requestId: RuntimeRequestId.make(`permission-${operationId}`),
      requestKind: "command",
      prompt: "Run check",
    },
  ];
  return {
    turnItems,
    runtimeRequests: turnItems.map((item) => ({
      id: "requestId" in item ? item.requestId : RuntimeRequestId.make("unused"),
      nodeId: NODE,
      providerTurnId: base.providerTurnId,
      nativeRequestRef: null,
      kind: item.type === "user_input_request" ? ("user_input" as const) : ("command" as const),
      status: "pending" as const,
      responseCapability: { type: "message" as const },
      createdAt: AT,
      resolvedAt: null,
    })),
  };
}

export function startFailure(
  operationId: string,
): OrchestrationV2ThreadProjection["turnItems"][number] {
  return {
    id: TurnItemId.make(`failure-${operationId}`),
    threadId: THREAD,
    runId: RunId.make(`${operationId}-run`),
    nodeId: NODE,
    providerThreadId: PROVIDER_THREAD,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "failed",
    title: "Provider start failed",
    startedAt: AT,
    completedAt: AT,
    updatedAt: AT,
    type: "error",
    failure: {
      class: "provider_error",
      code: null,
      retryable: false,
      message: "The 'gpt-6-sol' model is not supported when using Codex with a ChatGPT account.",
    },
  };
}
