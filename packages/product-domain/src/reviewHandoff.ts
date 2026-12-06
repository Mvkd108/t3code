/**
 * Bounded reviewer handoff: dependency identity is always retained; patches are
 * included only when the full diff fits the durable message budget.
 */

import { hashText } from "./fingerprint.ts";

export const REVIEW_HANDOFF_MAX_CHARS = 12_000;

const DEFAULT_MAX_CHANGED_PATHS = 24;

export interface ReviewDependencyHandoff {
  readonly dependencyId: string;
  readonly worktreePath: string;
  readonly baselineRef: string;
  readonly head: string;
  readonly patch: string;
}

export function extractChangedPathsFromPatch(
  patch: string,
  maxPaths = DEFAULT_MAX_CHANGED_PATHS,
): ReadonlyArray<string> {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const line of patch.split("\n")) {
    const match = /^diff --git a\/(.+?) b\/(.+)$/u.exec(line);
    if (!match) continue;
    const path = match[2] ?? match[1];
    if (!path || seen.has(path)) continue;
    seen.add(path);
    paths.push(path);
    if (paths.length >= maxPaths) break;
  }
  return paths;
}

export function formatReviewDependencyIdentity(
  input: ReviewDependencyHandoff,
  maxPaths = DEFAULT_MAX_CHANGED_PATHS,
): string {
  const paths = extractChangedPathsFromPatch(input.patch, maxPaths);
  const truncated = paths.length >= maxPaths;
  const filesPart = paths.length > 0 ? `; files: ${paths.join(", ")}${truncated ? ", …" : ""}` : "";
  return `Dependency ${input.dependencyId}; worktree ${input.worktreePath}; baseline ${input.baselineRef}; HEAD ${input.head}; patch sha256:${hashText(input.patch)}${filesPart}.`;
}

export function reviewHandoffHeaderSummary(message: string): string | undefined {
  for (const line of message.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("Review handoff (")) return trimmed;
  }
  return undefined;
}

function reviewHandoffHeader(
  dependencyCount: number,
  includedPatchChars: number,
  omittedPatchChars: number,
): string {
  return `Review handoff (dependencies: ${dependencyCount}; patch included: ${includedPatchChars} chars; patch omitted: ${omittedPatchChars} chars).`;
}

function dependencyPatchSection(input: ReviewDependencyHandoff, includePatch: boolean): string {
  if (input.patch.length === 0) return "Patch empty.";
  if (includePatch) return input.patch;
  return `Patch omitted; inspect worktree ${input.worktreePath} to finish the review.`;
}

function assembleReviewHandoffMessage(
  objective: string,
  dependencies: ReadonlyArray<ReviewDependencyHandoff>,
  identities: ReadonlyArray<string>,
  includePatches: ReadonlyArray<boolean>,
): string {
  const includedPatchChars = dependencies.reduce(
    (sum, dep, index) => sum + (includePatches[index] ? dep.patch.length : 0),
    0,
  );
  const omittedPatchChars = dependencies.reduce(
    (sum, dep, index) =>
      sum + (!includePatches[index]! && dep.patch.length > 0 ? dep.patch.length : 0),
    0,
  );
  const sections: string[] = [];
  if (objective.length > 0) sections.push(objective);
  sections.push(
    reviewHandoffHeader(dependencies.length, includedPatchChars, omittedPatchChars),
    "",
    "Read-only review of dependency changes:",
  );
  for (let index = 0; index < dependencies.length; index += 1) {
    sections.push("");
    sections.push(identities[index]!);
    sections.push(dependencyPatchSection(dependencies[index]!, includePatches[index]!));
  }
  let message = sections.join("\n");
  const objectiveAlreadyIncluded = objective.length > 0 && message.includes(objective);
  if (!objectiveAlreadyIncluded && objective.length > 0) {
    message = `${message}\n\n---\nTask objective: ${objective}`;
  }
  return message;
}

function chooseIncludedPatches(
  objective: string,
  dependencies: ReadonlyArray<ReviewDependencyHandoff>,
  identities: ReadonlyArray<string>,
  maxChars: number,
): ReadonlyArray<boolean> {
  const includePatches = dependencies.map(() => false);
  for (let index = 0; index < dependencies.length; index += 1) {
    const patch = dependencies[index]!.patch;
    if (patch.length === 0) continue;
    const trial = includePatches.map((included, i) => (i === index ? true : included));
    const message = assembleReviewHandoffMessage(objective, dependencies, identities, trial);
    if (message.length <= maxChars) includePatches[index] = true;
  }
  return includePatches;
}

export function composeReviewHandoffMessage(
  objective: string,
  dependencies: ReadonlyArray<ReviewDependencyHandoff>,
  maxChars = REVIEW_HANDOFF_MAX_CHARS,
): string {
  let maxPaths = DEFAULT_MAX_CHANGED_PATHS;
  let identities = dependencies.map((dep) => formatReviewDependencyIdentity(dep, maxPaths));
  let includePatches = chooseIncludedPatches(objective, dependencies, identities, maxChars);
  let message = assembleReviewHandoffMessage(objective, dependencies, identities, includePatches);
  while (message.length > maxChars && maxPaths > 0) {
    maxPaths -= 1;
    identities = dependencies.map((dep) => formatReviewDependencyIdentity(dep, maxPaths));
    includePatches = chooseIncludedPatches(objective, dependencies, identities, maxChars);
    message = assembleReviewHandoffMessage(objective, dependencies, identities, includePatches);
  }
  if (message.length > maxChars) {
    throw new Error(
      `review handoff is ${message.length} characters after omitting patches; the budget is ${maxChars} characters`,
    );
  }
  return message;
}
