import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";

/** A projected Stop command alone cannot release a product writer. */
export function operationTerminalEvidence(
  projection: OrchestrationV2ThreadProjection,
  runId: string,
) {
  const run = projection.runs.find((candidate) => String(candidate.id) === runId);
  if (!run || projection.thread.deletedAt !== null) return undefined;
  if (
    projection.nodes.some(
      (node) => node.runId === run.id && ["pending", "running", "waiting"].includes(node.status),
    )
  )
    return undefined;
  const attempts = projection.attempts.filter((candidate) => candidate.runId === run.id);
  const turns = projection.providerTurns.filter((candidate) =>
    attempts.some((attempt) => candidate.runAttemptId === attempt.id),
  );
  if (run.status === "failed" && run.providerStartRejected === true && turns.length === 0)
    return { failedBeforeStart: true as const };
  const turn = turns
    .filter((candidate) => candidate.runAttemptId === run.activeAttemptId)
    .sort((a, b) => b.ordinal - a.ordinal)[0];
  const thread = projection.providerThreads.find(
    (candidate) => candidate.id === turn?.providerThreadId,
  );
  if (
    !turn ||
    !thread ||
    turn.providerTerminalObserved !== true ||
    !["completed", "failed", "interrupted", "cancelled"].includes(turn.status) ||
    thread.status === "active" ||
    (thread.pendingBackgroundTasks?.length ?? 0) > 0
  )
    return undefined;
  return { failedBeforeStart: false as const, thread };
}
