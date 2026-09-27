/**
 * ResolvedExecutionTarget pins the exact execution intent for one step.
 *
 * Everything here is resolved, never guessed:
 * - exact provider instance id and driver kind,
 * - exact provider model identifier (slug),
 * - reasoning option id where the provider supports it,
 * - the agent profile being executed,
 * - the project, worktree policy, and session policy.
 *
 * An approved plan serializes these targets; a catalogue change after
 * approval must never mutate them.
 */

export type WorktreePolicy =
  | { readonly mode: "existing"; readonly worktreePath: string }
  | { readonly mode: "create-isolated" }
  /**
   * Run in the project's workspace root without creating a worktree and without
   * claiming the writer lease. Used by non-writer roles (the prompt handoff),
   * which need a directory to run in but never write.
   */
  | { readonly mode: "project-workspace" };

export type SessionPolicy = {
  readonly mode: "resume" | "fresh";
  readonly restartSafe: boolean;
};

export interface ResolvedExecutionTarget {
  readonly providerInstanceId: string;
  readonly providerDriver: string;
  readonly providerModelId: string;
  readonly displayModelName?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly agentProfile: string;
  readonly projectId?: string | undefined;
  readonly worktreePolicy: WorktreePolicy;
  readonly sessionPolicy: SessionPolicy;
}

/** Stable canonical serialization for plan pinning and evidence linkage. */
export function serializeExecutionTarget(target: ResolvedExecutionTarget): string {
  return JSON.stringify(target, Object.keys(target).sort());
}

export function executionTargetsEqual(
  a: ResolvedExecutionTarget,
  b: ResolvedExecutionTarget,
): boolean {
  return serializeExecutionTarget(a) === serializeExecutionTarget(b);
}
