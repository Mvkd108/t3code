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

export class GitEvidenceError extends Schema.TaggedErrorClass<GitEvidenceError>()(
  "GitEvidenceError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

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
): Effect.Effect<ReadonlyArray<string>, GitEvidenceError> =>
  git(cwd, ["diff", "--name-only", "HEAD"]).pipe(Effect.map(lines));

/** Untracked paths (excluding ignored files). */
export const untrackedFiles = (
  cwd: string,
): Effect.Effect<ReadonlyArray<string>, GitEvidenceError> =>
  git(cwd, ["ls-files", "--others", "--exclude-standard"]).pipe(Effect.map(lines));

/** Unmerged (conflicted) paths. */
export const conflictedPaths = (
  cwd: string,
): Effect.Effect<ReadonlyArray<string>, GitEvidenceError> =>
  git(cwd, ["diff", "--name-only", "--diff-filter=U"]).pipe(Effect.map(lines));

function sha256Hex(value: string): string {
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
): Effect.Effect<ChangedFileIdentity, GitEvidenceError> {
  const patch = untracked
    ? git(cwd, ["show", `HEAD:${path}`]).pipe(Effect.catch(() => readWorkingTreeFile(cwd, path)))
    : git(cwd, ["diff", "HEAD", "--", path]);
  return patch.pipe(Effect.map((content) => ({ path, status, patchHash: sha256Hex(content) })));
}

function readWorkingTreeFile(cwd: string, path: string): Effect.Effect<string, never> {
  return Effect.try(() => NodeFS.readFileSync(`${cwd}/${path}`, "utf8")).pipe(
    Effect.catch(() => Effect.succeed("")),
  );
}
