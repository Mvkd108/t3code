/**
 * Server-owned project review service.
 *
 * Gives the `/workspace` interface a project-first review surface: for a
 * registered project it lists the repository's worktrees with live Git state
 * (current branch, short HEAD, dirty count, ahead/behind), the durable runs
 * that wrote each worktree, evidence staleness versus the current Git state,
 * acceptance outcomes, and attention items that need the operator. Archive is
 * a read-and-restore flag only — the product never deletes, resets, cleans, or
 * overwrites a worktree.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeOS from "node:os";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  computeDiffFingerprint,
  computePlanFingerprint,
  canonicalPath,
} from "@review-workspace-next/product-domain";
import type { StructuredPlan } from "@review-workspace-next/product-domain";
import type { ProductRunRecord, ProductStoreFailure } from "@review-workspace-next/product-store";
import { CANCEL_REQUESTED_EVENT_ID, ProductStore } from "@review-workspace-next/product-store";
import { Harness } from "@review-workspace-next/harness";

import {
  aheadBehind,
  changedFileIdentities,
  currentBranch,
  dirtySummary,
  GitEvidenceError,
  headShort,
  trackedChangedFiles,
  untrackedFiles,
  worktreeList,
} from "./gitEvidence.ts";

export interface WorktreeState {
  readonly worktreePath: string;
  readonly head: string;
  readonly branch: string;
  readonly dirty: boolean;
  readonly dirtyCount: number;
  readonly ahead: number;
  readonly behind: number;
  readonly archived: boolean;
  readonly archivedAt?: string;
}

export interface RunReviewEntry {
  readonly runId: string;
  readonly stepId: string;
  readonly planId: string;
  readonly state: string;
  readonly providerInstanceId: string;
  readonly providerModelId: string;
  readonly createdAt: string;
  readonly terminalAt?: string;
  readonly errorDetail?: string;
  readonly evidenceStale?: boolean;
  readonly accepted?: boolean;
  readonly decidedAt?: string;
}

export interface AttentionItem {
  readonly kind:
    | "awaiting-approval"
    | "blocked-on-question"
    | "blocked-on-permission"
    | "needs-recovery-decision"
    | "stale-evidence"
    | "acceptance-blocked"
    | "stalled"
    | "failed";
  readonly planId: string;
  readonly stepId?: string;
  readonly worktreePath?: string;
  readonly detail?: string;
  /**
   * Server-computed fingerprint of the awaiting-approval plan, so the operator
   * can approve the exact plan they reviewed over the surface without the
   * client re-deriving it.
   */
  readonly planFingerprint?: string;
}

export interface ProjectOverview {
  readonly projectId: string;
  readonly workspaceRoot: string;
  readonly worktrees: ReadonlyArray<WorktreeState>;
  readonly runs: ReadonlyArray<RunReviewEntry>;
  readonly attention: ReadonlyArray<AttentionItem>;
}

export type ProjectReviewError =
  | { readonly kind: "unknown-project"; readonly projectId: string }
  | { readonly kind: "git-failed"; readonly detail: string }
  | { readonly kind: "unknown-worktree"; readonly worktreePath: string };

export interface ProjectReviewShape {
  readonly overview: (
    projectId: string,
  ) => Effect.Effect<ProjectOverview, ProjectReviewError | ProductStoreFailure>;
  readonly archiveWorktree: (
    projectId: string,
    worktreePath: string,
    now: string,
    archivedBy?: string,
  ) => Effect.Effect<void, ProjectReviewError | ProductStoreFailure>;
  readonly restoreWorktree: (
    projectId: string,
    worktreePath: string,
  ) => Effect.Effect<void, ProjectReviewError | ProductStoreFailure>;
}

export class ProjectReview extends Context.Service<ProjectReview, ProjectReviewShape>()(
  "t3/product/projectReview",
) {}

/**
 * How many worktrees are inspected at once. Each one spawns several git
 * processes, so this stays bounded: the work is process-spawn bound rather than
 * CPU bound, but letting a large project launch a hundred processes at once
 * makes the machine slower, not faster.
 */
const WORKTREE_SCAN_CONCURRENCY = Math.min(16, Math.max(4, NodeOS.cpus().length));

const gitError = (cause: GitEvidenceError): ProjectReviewError => ({
  kind: "git-failed",
  detail: cause.detail,
});

function optionFromNullable<A>(value: A | null | undefined): Option.Option<A> {
  return value === null || value === undefined ? Option.none() : Option.some(value);
}

const makeProjectReview = Effect.gen(function* () {
  const store = yield* ProductStore;
  const harness = yield* Harness;

  const requireProject = Effect.fn("projectReview.requireProject")(function* (projectId: string) {
    const project = yield* harness.getProject(projectId).pipe(
      Effect.mapError((error): ProjectReviewError => ({
        kind: "git-failed",
        detail: String(error),
      })),
    );
    if (Option.isNone(project)) {
      return yield* Effect.fail({
        kind: "unknown-project",
        projectId,
      } satisfies ProjectReviewError);
    }
    return project.value;
  });

  const worktreeFingerprint = Effect.fn("projectReview.worktreeFingerprint")(function* (
    worktreePath: string,
  ) {
    // Independent reads; running them in sequence spent three serial process
    // spawns where one round trip does.
    const [baseRef, tracked, untracked] = yield* Effect.all(
      [
        headShort(worktreePath).pipe(Effect.mapError(gitError)),
        trackedChangedFiles(worktreePath).pipe(Effect.mapError(gitError)),
        untrackedFiles(worktreePath).pipe(Effect.mapError(gitError)),
      ],
      { concurrency: "unbounded" },
    );
    const identities = yield* changedFileIdentities(worktreePath, tracked, untracked).pipe(
      Effect.mapError(gitError),
    );
    return computeDiffFingerprint({ baseRef, currentRef: "working-tree", files: identities });
  });

  /**
   * How long a non-terminal run may produce nothing before the operator is told.
   *
   * A run whose provider never reports back stays `running` forever. The state is
   * not a lie — the product cannot prove the agent stopped — but saying nothing
   * leaves the operator with no reason to look and no action to take. Surfacing it
   * as an attention item keeps the run state honest while making the silence
   * visible; the operator still decides whether to cancel.
   */
  const STALLED_AFTER_MS = 3 * 60 * 1000;

  const overview: ProjectReviewShape["overview"] = Effect.fn("projectReview.overview")(function* (
    projectId: string,
  ) {
    const project = yield* requireProject(projectId);
    const worktreeEntries = yield* worktreeList(project.workspaceRoot).pipe(
      Effect.mapError(gitError),
    );
    const archived = yield* store.listArchivedWorktrees();
    const archivedByPath = new Map(
      archived.map((entry) => [canonicalPath(entry.worktreePath), entry]),
    );

    // Four git processes per worktree, and the workspace re-polls this every few
    // seconds. Run them concurrently, bounded so a project with many worktrees
    // cannot spawn a hundred processes at once. Sequentially this took over five
    // seconds for twenty worktrees — past the warm-workspace budget, and longer
    // than the poll interval.
    const worktrees = yield* Effect.forEach(
      worktreeEntries,
      (entry) =>
        Effect.gen(function* () {
          const worktreePath = canonicalPath(entry.worktreePath);
          const [branch, short, dirty, counts] = yield* Effect.all(
            [
              currentBranch(worktreePath).pipe(Effect.mapError(gitError)),
              headShort(worktreePath).pipe(Effect.mapError(gitError)),
              dirtySummary(worktreePath).pipe(Effect.mapError(gitError)),
              aheadBehind(worktreePath).pipe(Effect.mapError(gitError)),
            ],
            { concurrency: "unbounded" },
          );
          const archiveEntry = archivedByPath.get(worktreePath);
          return {
            worktreePath,
            head: entry.head ?? short,
            branch: branch || entry.branch || "",
            dirty: dirty.dirty,
            dirtyCount: dirty.count,
            ahead: counts.ahead,
            behind: counts.behind,
            archived: archiveEntry !== undefined,
            ...(archiveEntry !== undefined ? { archivedAt: archiveEntry.archivedAt } : {}),
          } satisfies WorktreeState;
        }),
      { concurrency: WORKTREE_SCAN_CONCURRENCY },
    );

    const worktreeSet = new Set(worktrees.map((entry) => canonicalPath(entry.worktreePath)));

    // Staleness needs the worktree's current fingerprint, which is the most
    // expensive read in this service. Several runs commonly share one worktree,
    // and the fingerprint does not depend on which run is asking, so it is
    // computed once per worktree per overview and the work is done concurrently
    // rather than one run at a time.
    const staleWorktreePaths = new Set<string>();
    const planIds = yield* store.listPlanIds();
    const planEntries: Array<{
      readonly planId: string;
      readonly plan: StructuredPlan;
      readonly runs: ReadonlyArray<ProductRunRecord>;
    }> = [];
    for (const planId of planIds) {
      const plan = yield* store.loadPlan(planId);
      if (Option.isNone(plan)) continue;
      const runsByPlan = yield* store.listRunsByPlan(planId);
      planEntries.push({ planId, plan: plan.value, runs: runsByPlan });
      for (const run of runsByPlan) {
        if (!worktreeSet.has(canonicalPath(run.worktreePath))) continue;
        if (run.state !== "completed") continue;
        staleWorktreePaths.add(run.worktreePath);
      }
    }

    const fingerprintByWorktree = new Map(
      yield* Effect.forEach(
        [...staleWorktreePaths],
        (worktreePath) =>
          worktreeFingerprint(worktreePath).pipe(
            Effect.catch(() => Effect.succeed("")),
            Effect.map((fingerprint) => [worktreePath, fingerprint] as const),
          ),
        { concurrency: WORKTREE_SCAN_CONCURRENCY },
      ),
    );

    const now = yield* Clock.currentTimeMillis;
    const runs: Array<RunReviewEntry> = [];
    const attention: Array<AttentionItem> = [];
    for (const { planId, plan, runs: runsByPlan } of planEntries) {
      const planApproval = plan.approval.state;
      for (const run of runsByPlan) {
        if (!worktreeSet.has(canonicalPath(run.worktreePath))) continue;
        const evidence = yield* store.loadEvidenceByRun(run.runId);
        let evidenceStale: boolean | undefined;
        if (run.state === "completed" && evidence.length > 0) {
          const current = fingerprintByWorktree.get(run.worktreePath) ?? "";
          evidenceStale = current.length > 0 && evidence.at(-1)!.diffFingerprint !== current;
        }
        const acceptance = yield* store.loadAcceptance(run.runId);
        runs.push({
          runId: run.runId,
          stepId: run.stepId,
          planId,
          state: run.state,
          providerInstanceId: run.providerInstanceId,
          providerModelId: run.providerModelId,
          createdAt: run.createdAt,
          ...(run.terminalAt !== undefined ? { terminalAt: run.terminalAt } : {}),
          ...(run.errorDetail !== undefined ? { errorDetail: run.errorDetail } : {}),
          ...(evidenceStale !== undefined ? { evidenceStale } : {}),
          ...(Option.isSome(acceptance)
            ? { accepted: acceptance.value.accepted, decidedAt: acceptance.value.decidedAt }
            : {}),
        });
        const worktreePath = run.worktreePath;
        switch (run.state) {
          case "blocked-on-question":
          case "blocked-on-permission":
          case "needs-recovery-decision":
            attention.push({
              kind: run.state,
              planId,
              stepId: run.stepId,
              worktreePath,
              ...(run.errorDetail !== undefined ? { detail: run.errorDetail } : {}),
            });
            break;
          case "failed":
            attention.push({
              kind: "failed",
              planId,
              stepId: run.stepId,
              worktreePath,
              ...(run.errorDetail !== undefined ? { detail: run.errorDetail } : {}),
            });
            break;
          case "prepared":
          case "dispatching":
          case "accepted":
          case "running": {
            const silentForMs = now - Date.parse(run.updatedAt);
            if (Number.isFinite(silentForMs) && silentForMs >= STALLED_AFTER_MS) {
              const minutes = Math.floor(silentForMs / 60_000);
              // Only a run already judged silent pays for its event history, so
              // this stays off the hot path for a healthy workspace.
              const events = yield* store.listRunEvents(run.runId);
              const cancelRequested = events.some((event) =>
                event.id.startsWith(CANCEL_REQUESTED_EVENT_ID),
              );
              attention.push({
                kind: "stalled",
                planId,
                stepId: run.stepId,
                worktreePath,
                detail: cancelRequested
                  ? `cancellation was requested but the provider has not acknowledged it, and ` +
                    `the run has reported nothing for ${minutes} minute${minutes === 1 ? "" : "s"}. ` +
                    `It still holds the write lease on this worktree, so no other run can use ` +
                    `it until this one ends.`
                  : `the run has reported nothing for ${minutes} minute${minutes === 1 ? "" : "s"}; ` +
                    `it may be working on a long step, or the provider may have stopped without ` +
                    `saying so. Cancel it if it is not making progress.`,
              });
            }
            break;
          }
          case "completed":
            if (evidenceStale === true) {
              attention.push({
                kind: "stale-evidence",
                planId,
                stepId: run.stepId,
                worktreePath,
                detail: "verification evidence is stale relative to the current Git state",
              });
            }
            if (Option.isNone(acceptance)) {
              attention.push({
                kind: "acceptance-blocked",
                planId,
                stepId: run.stepId,
                worktreePath,
                detail: "the run is complete but has not been verified and accepted",
              });
            }
            break;
          default:
            break;
        }
      }
      if (planApproval === "awaiting-approval" || planApproval === "draft") {
        attention.push({
          kind: "awaiting-approval",
          planId,
          planFingerprint: computePlanFingerprint(plan),
        });
      }
    }

    return { projectId, workspaceRoot: project.workspaceRoot, worktrees, runs, attention };
  });

  const archiveWorktree: ProjectReviewShape["archiveWorktree"] = Effect.fn(
    "projectReview.archiveWorktree",
  )(function* (projectId, worktreePath, now, archivedBy) {
    const project = yield* requireProject(projectId);
    const worktreeEntries = yield* worktreeList(project.workspaceRoot).pipe(
      Effect.mapError(gitError),
    );
    const canonical = canonicalPath(worktreePath);
    if (!worktreeEntries.some((entry) => canonicalPath(entry.worktreePath) === canonical)) {
      return yield* Effect.fail({
        kind: "unknown-worktree",
        worktreePath,
      } satisfies ProjectReviewError);
    }
    yield* store.saveArchivedWorktree(canonical, projectId, now, archivedBy);
  });

  const restoreWorktree: ProjectReviewShape["restoreWorktree"] = Effect.fn(
    "projectReview.restoreWorktree",
  )(function* (_projectId, worktreePath) {
    yield* store.removeArchivedWorktree(canonicalPath(worktreePath));
  });

  return { overview, archiveWorktree, restoreWorktree };
});

export const ProjectReviewLive = Layer.effect(ProjectReview, makeProjectReview);
