export type WorktreePolicy =
  | { readonly mode: "existing"; readonly worktreePath: string }
  | { readonly mode: "create-isolated" }
  | { readonly mode: "project-shared" }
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
