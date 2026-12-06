// Existing fork code: retain new checker style advice during the upstream API migration.
// @effect-diagnostics catchToOrElseSucceed:warning
/**
 * Git evidence helper for the verification service.
 *
 * Native Git is authoritative for change/readiness claims. All commands run
 * with `shell: false` against the exact registered worktree path.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { ChangedFileIdentity } from "@review-workspace-next/product-domain";

export class GitEvidenceError extends Schema.TaggedError<GitEvidenceError>()("GitEvidenceError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

function git(cwd: string, args: ReadonlyArray<string>): Effect.Effect<string, GitEvidenceError> {
  return Effect.tryPromise({
    try: () =>
      new Promise<string>((resolve, reject) => {
        NodeChildProcess.execFile(
          "git",
          ["-C", cwd, ...args],
          { shell: false, maxBuffer: 16 * 1024 * 1024 },
          (error, stdout) => {
            if (error) {
              reject(
                new GitEvidenceError({
                  operation: `git ${args.join(" ")}`,
                  detail: String((error as Error).message ?? error),
                  cause: error,
                }),
              );
            } else {
              resolve(stdout);
            }
          },
        );
      }),
    catch: (cause) =>
      new GitEvidenceError({ operation: `git ${args.join(" ")}`, detail: String(cause), cause }),
  });
}

function lines(output: string): ReadonlyArray<string> {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** Current HEAD commit hash in the worktree. */
export const currentHead = (cwd: string): Effect.Effect<string, GitEvidenceError> =>
  git(cwd, ["rev-parse", "HEAD"]).pipe(Effect.map((value) => value.trim()));

/** Short, bounded `git status --porcelain` summary for the coordinator context. */
export const workingTreeSummary = (cwd: string): Effect.Effect<string, GitEvidenceError> =>
  git(cwd, ["status", "--short"]).pipe(
    Effect.map((output) => {
      const entries = lines(output);
      const truncated = entries.slice(0, 60);
      return truncated.length > 0 ? truncated.join("\n") : "clean";
    }),
  );

/** Tracked paths with modifications versus HEAD. */
export const trackedChangedFiles = (
  cwd: string,
  baseRef = "HEAD",
): Effect.Effect<ReadonlyArray<string>, GitEvidenceError> =>
  git(cwd, ["diff", "--name-only", "-z", baseRef, "--"]).pipe(
    Effect.map((output) => output.split("\0").filter(Boolean)),
  );

/** Untracked paths (excluding ignored files). */
export const untrackedFiles = (
  cwd: string,
): Effect.Effect<ReadonlyArray<string>, GitEvidenceError> =>
  git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]).pipe(
    Effect.map((output) => output.split("\0").filter(Boolean)),
  );

/** Unmerged (conflicted) paths. */
export const conflictedPaths = (
  cwd: string,
): Effect.Effect<ReadonlyArray<string>, GitEvidenceError> =>
  git(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"]).pipe(
    Effect.map((output) => output.split("\0").filter(Boolean)),
  );

/** Current branch name (empty string when detached). */
export const currentBranch = (cwd: string): Effect.Effect<string, GitEvidenceError> =>
  git(cwd, ["branch", "--show-current"]).pipe(
    Effect.map((value) => value.trim()),
    Effect.catch(() => Effect.succeed("")),
  );

/** Short HEAD revision (bounded to a fixed width). */
export const headShort = (cwd: string): Effect.Effect<string, GitEvidenceError> =>
  git(cwd, ["rev-parse", "--short", "HEAD"]).pipe(Effect.map((value) => value.trim().slice(0, 12)));

/** Dirty-state summary: number of changed entries and whether any exist. */
export const dirtySummary = (
  cwd: string,
): Effect.Effect<{ readonly dirty: boolean; readonly count: number }, GitEvidenceError> =>
  git(cwd, ["status", "--porcelain"]).pipe(
    Effect.map((output) => {
      const entries = lines(output);
      return { dirty: entries.length > 0, count: entries.length };
    }),
  );

/** Ahead/behind counts versus the branch upstream (0/0 when no upstream). */
export const aheadBehind = (
  cwd: string,
): Effect.Effect<{ readonly ahead: number; readonly behind: number }, GitEvidenceError> =>
  git(cwd, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]).pipe(
    Effect.map((output) => {
      const parts = output.trim().split(/\s+/u);
      return {
        ahead: Number.parseInt(parts[0] ?? "0", 10) || 0,
        behind: Number.parseInt(parts[1] ?? "0", 10) || 0,
      };
    }),
    Effect.catch(() => Effect.succeed({ ahead: 0, behind: 0 })),
  );

export interface WorktreeEntry {
  readonly worktreePath: string;
  readonly head: string;
  readonly branch?: string | undefined;
}

/** All worktrees of the repository rooted at `projectRoot` (git worktree list). */
export const worktreeList = (
  projectRoot: string,
): Effect.Effect<ReadonlyArray<WorktreeEntry>, GitEvidenceError> =>
  git(projectRoot, ["worktree", "list", "--porcelain"]).pipe(
    Effect.map((output) => {
      const entries: Array<WorktreeEntry> = [];
      let current: { readonly worktreePath: string; head?: string; branch?: string } | null = null;
      for (const line of output.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("worktree ")) {
          if (current) entries.push(current as WorktreeEntry);
          current = { worktreePath: trimmed.slice("worktree ".length) };
          continue;
        }
        const entry = current;
        if (!entry) continue;
        if (trimmed.startsWith("HEAD ")) {
          current = { ...entry, head: trimmed.slice("HEAD ".length) };
        } else if (trimmed.startsWith("branch ")) {
          const ref = trimmed.slice("branch ".length);
          current = {
            ...entry,
            branch: ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref,
          };
        }
      }
      if (current) entries.push(current as WorktreeEntry);
      return entries;
    }),
  );

function sha256Hex(value: string | Uint8Array): string {
  return NodeCrypto.createHash("sha256").update(value).digest("hex");
}

/**
 * Patch identity for one changed file: tracked paths hash their diff versus
 * HEAD; untracked paths hash their working-tree content.
 */
export function changedFileIdentity(
  cwd: string,
  path: string,
  status: string,
  untracked: boolean,
  baseRef = "HEAD",
): Effect.Effect<ChangedFileIdentity, GitEvidenceError> {
  const patch: Effect.Effect<string | Buffer, GitEvidenceError> = untracked
    ? readWorkingTreeFile(cwd, path)
    : git(cwd, ["diff", baseRef, "--", path]);
  return patch.pipe(Effect.map((content) => ({ path, status, patchHash: sha256Hex(content) })));
}

export function changedFileIdentities(
  cwd: string,
  tracked: ReadonlyArray<string>,
  untracked: ReadonlyArray<string>,
  baseRef = "HEAD",
): Effect.Effect<ReadonlyArray<ChangedFileIdentity>, GitEvidenceError> {
  const untrackedIdentities = Effect.forEach(
    untracked,
    (path) => changedFileIdentity(cwd, path, "??", true, baseRef),
    { concurrency: "unbounded" },
  );

  if (tracked.length === 0) {
    return untrackedIdentities;
  }

  return git(cwd, ["diff", baseRef, "--"]).pipe(
    Effect.flatMap((combined) => {
      const sections = splitCombinedDiff(combined);
      const resolved: Array<ChangedFileIdentity> = [];
      const unresolved: Array<string> = [];
      for (const path of tracked) {
        const section = sections.get(path);
        if (section === undefined) {
          unresolved.push(path);
          continue;
        }
        resolved.push({ path, status: "M", patchHash: sha256Hex(section) });
      }
      return Effect.forEach(
        unresolved,
        (path) => changedFileIdentity(cwd, path, "M", false, baseRef),
        {
          concurrency: "unbounded",
        },
      ).pipe(Effect.map((extra) => [...resolved, ...extra]));
    }),
    // A combined diff that cannot be produced is not a reason to lose evidence;
    // fall back to the per-file path.
    Effect.catch(() =>
      Effect.forEach(tracked, (path) => changedFileIdentity(cwd, path, "M", false, baseRef), {
        concurrency: "unbounded",
      }),
    ),
    Effect.flatMap((trackedIdentities) =>
      untrackedIdentities.pipe(
        Effect.map((rest) => [...trackedIdentities, ...rest] as ReadonlyArray<ChangedFileIdentity>),
      ),
    ),
  );
}

/**
 * Splits `git diff HEAD` output into per-file patches, keyed by path. Only
 * sections whose header names the same path on both sides are keyed; anything
 * else is left for the caller to resolve individually.
 */
function splitCombinedDiff(combined: string): ReadonlyMap<string, string> {
  const sections = new Map<string, string>();
  if (combined.length === 0) return sections;

  const parts = combined.split(/^(?=diff --git )/mu).filter((part) => part.length > 0);
  for (const part of parts) {
    // Each part starts with its own header line, so the first multiline match
    // is that header.
    const match = /^diff --git a\/(.+?) b\/(.+?)\r?$/mu.exec(part);
    if (!match) continue;
    const [, before, after] = match;
    if (before === undefined || after === undefined || before !== after) continue;
    sections.set(after, part);
  }
  return sections;
}

function readWorkingTreeFile(cwd: string, path: string): Effect.Effect<Buffer, GitEvidenceError> {
  return Effect.try({
    try: () => NodeFS.readFileSync(`${cwd}/${path}`),
    catch: (cause) =>
      new GitEvidenceError({ operation: `read ${path}`, detail: String(cause), cause }),
  });
}

/** Unified diff for one path versus HEAD (new-file diff for untracked paths). */
export const fileDiff = (
  cwd: string,
  path: string,
  baseRef = "HEAD",
): Effect.Effect<string, GitEvidenceError> =>
  untrackedFiles(cwd).pipe(
    Effect.flatMap((untracked) =>
      untracked.includes(path)
        ? readWorkingTreeFile(cwd, path).pipe(
            Effect.map((content) => content.toString("utf8")),
            Effect.map((content) =>
              content.length > 0
                ? `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n${content
                    .split("\n")
                    .map((line) => `+${line}`)
                    .join("\n")}\n`
                : "",
            ),
            Effect.mapError(
              (cause): GitEvidenceError =>
                new GitEvidenceError({ operation: `read ${path}`, detail: String(cause) }),
            ),
          )
        : git(cwd, ["diff", baseRef, "--", path]),
    ),
  );

/** Bounded reviewer input covering tracked and untracked dependency changes. */
export const worktreePatch = Effect.fn("GitEvidence.worktreePatch")(function* (
  cwd: string,
  baseRef: string,
) {
  const tracked = yield* git(cwd, ["diff", baseRef, "--"]);
  let patch = tracked.slice(0, 64_000);
  let truncated = tracked.length > patch.length;
  for (const path of yield* untrackedFiles(cwd)) {
    if (patch.length >= 64_000) {
      truncated = true;
      break;
    }
    const addition = yield* fileDiff(cwd, path, baseRef);
    if (addition.length > 64_000 - patch.length) truncated = true;
    patch += addition.slice(0, 64_000 - patch.length);
  }
  return patch + (truncated ? "\n[dependency patch truncated by host at 64,000 characters]\n" : "");
});
