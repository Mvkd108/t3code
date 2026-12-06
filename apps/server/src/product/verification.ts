// Existing fork code: retain new checker style advice during the upstream API migration.
// @effect-diagnostics effectFnOpportunity:warning redundantMapError:warning

// @effect-diagnostics nodeBuiltinImport:off
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  browserCheckSummaries,
  computeDiffFingerprint,
  type BrowserCheckSummary,
  type VerificationEvidence,
  type ConflictRecord,
  type TrustedCheckResult,
} from "@review-workspace-next/product-domain";
import {
  canonicalPath,
  isCurrentResult,
  runTrustedCheck,
} from "@review-workspace-next/product-domain";
import type { ProductRunRecord, ProductStoreFailure } from "@review-workspace-next/product-store";
import { ProductStore } from "@review-workspace-next/product-store";

import {
  changedFileIdentities,
  changedFileIdentity,
  conflictedPaths,
  currentHead,
  fileDiff,
  GitEvidenceError,
  trackedChangedFiles,
  untrackedFiles,
} from "./gitEvidence.ts";

export interface VerifyRunInput {
  readonly runId: string;
  readonly stepId: string;
  readonly now: string;
}

export interface MergeReadiness {
  readonly ready: boolean;
  readonly reasons: ReadonlyArray<string>;
}

export interface ReviewDetail {
  readonly evidence: VerificationEvidence;
  readonly evidenceCurrent: boolean;
  readonly reviewedFiles: ReadonlyArray<{
    readonly filePath: string;
    readonly patchHash: string;
    readonly reviewedAt: string;
    readonly current: boolean;
  }>;
  /**
   * The step's required trusted-check contract. Required and advisory results
   * are distinguished by this list, not by a global check definition flag: a
   * check that is required for one step may be advisory for another.
   */
  readonly requiredCheckIds: ReadonlyArray<string>;
  /**
   * Current working-tree status per recorded changed file. `gone` means the
   * file is no longer part of the change set Git reports now.
   */
  readonly fileStatuses: ReadonlyArray<{
    readonly filePath: string;
    readonly status: string;
  }>;
  readonly mergeReadiness: MergeReadiness;
  /** Host-owned browser checks and their latest result against this evidence. */
  readonly browserChecks: ReadonlyArray<BrowserCheckSummary>;
}

export interface AcceptanceGate {
  readonly allowed: boolean;
  readonly reasons: ReadonlyArray<string>;
}

export type VerificationError =
  | { readonly kind: "unknown-run"; readonly runId: string; readonly stepId: string }
  | { readonly kind: "git-failed"; readonly detail: string }
  | { readonly kind: "check-failed"; readonly detail: string };

export interface VerificationShape {
  readonly currentFingerprint: (
    runId: string,
    stepId: string,
  ) => Effect.Effect<string, VerificationError | ProductStoreFailure>;
  readonly verifyRun: (
    input: VerifyRunInput,
  ) => Effect.Effect<VerificationEvidence, VerificationError | ProductStoreFailure>;
  readonly latestEvidence: (
    runId: string,
    stepId: string,
  ) => Effect.Effect<Option.Option<VerificationEvidence>, VerificationError | ProductStoreFailure>;
  readonly canAccept: (
    input: VerifyRunInput,
  ) => Effect.Effect<AcceptanceGate, VerificationError | ProductStoreFailure>;
  readonly reviewDetail: (
    runId: string,
    stepId: string,
  ) => Effect.Effect<ReviewDetail, VerificationError | ProductStoreFailure>;
  readonly perFileDiff: (
    runId: string,
    stepId: string,
    path: string,
  ) => Effect.Effect<
    { readonly path: string; readonly diff: string },
    VerificationError | ProductStoreFailure
  >;
  readonly setFileReviewed: (
    runId: string,
    stepId: string,
    path: string,
    reviewed: boolean,
    now: string,
  ) => Effect.Effect<void, VerificationError | ProductStoreFailure>;
}

export class Verification extends Context.Service<Verification, VerificationShape>()(
  "t3/product/verification",
) {}

const gitError = (cause: GitEvidenceError): VerificationError => ({
  kind: "git-failed",
  detail: cause.detail,
});

function optionFromNullable<A>(value: A | null | undefined): Option.Option<A> {
  return value === null || value === undefined ? Option.none() : Option.some(value);
}

const makeVerification = Effect.gen(function* () {
  const store = yield* ProductStore;

  const currentGitFingerprint = Effect.fn("verification.currentGitFingerprint")(function* (
    worktreePath: string,
    baselineRef?: string,
  ) {
    const baseRef =
      baselineRef ?? (yield* currentHead(worktreePath).pipe(Effect.mapError(gitError)));
    const tracked = yield* trackedChangedFiles(worktreePath, baseRef).pipe(
      Effect.mapError(gitError),
    );
    const untracked = yield* untrackedFiles(worktreePath).pipe(Effect.mapError(gitError));
    const conflicts = yield* conflictedPaths(worktreePath).pipe(Effect.mapError(gitError));
    // One `git diff HEAD` for the whole change set instead of a process per
    // file; a five-hundred-file change used to mean five hundred spawns.
    const identities = yield* changedFileIdentities(worktreePath, tracked, untracked, baseRef).pipe(
      Effect.mapError(gitError),
    );
    const fingerprint = computeDiffFingerprint({
      baseRef,
      currentRef: "working-tree",
      files: identities,
    });
    return {
      baseRef,
      identities,
      changedFiles: identities.map((file) => file.path),
      conflicts: conflicts.map((path): ConflictRecord => ({ path, message: "unmerged" })),
      fingerprint,
    };
  });

  const verifyRun: VerificationShape["verifyRun"] = Effect.fn("Verification.verifyRun")(
    function* (input) {
      const stored = yield* store.loadRunState(input.runId, input.stepId);
      if (Option.isNone(stored)) {
        return yield* Effect.fail({
          kind: "unknown-run",
          runId: input.runId,
          stepId: input.stepId,
        } satisfies VerificationError);
      }
      const run = stored.value;
      const gitState = yield* currentGitFingerprint(run.worktreePath, run.baselineRef);

      const plan = yield* store.loadPlan(run.planId);
      const step = Option.isSome(plan)
        ? plan.value.steps.find((candidate) => candidate.id === input.stepId)
        : undefined;
      // Advisory checks run and are recorded exactly like required ones; only
      // the required contract gates acceptance. Running only required checks
      // meant the advisory distinction could never appear in the evidence.
      const requiredChecks = step?.requiredChecks ?? [];
      const advisoryChecks = (step?.advisoryChecks ?? []).filter(
        (checkId) => !requiredChecks.includes(checkId),
      );

      const checkResults: Array<TrustedCheckResult> = [];
      for (const checkId of [...requiredChecks, ...advisoryChecks]) {
        const definition = yield* store.loadCheckDefinition(checkId);
        if (Option.isNone(definition)) continue;
        const result = yield* Effect.tryPromise({
          try: () =>
            runTrustedCheck(definition.value, gitState.fingerprint, { rootDir: run.worktreePath }),
          catch: (cause) =>
            ({ kind: "check-failed", detail: String(cause) }) satisfies VerificationError,
        });
        checkResults.push(result);
      }

      const evidenceId = `ev-${input.runId}-${input.stepId}-${gitState.fingerprint.slice(0, 12)}`;
      const previous = yield* latestEvidence(input.runId, input.stepId);
      const evidence: VerificationEvidence = {
        evidenceId,
        runId: input.runId,
        stepId: input.stepId,
        ...(run.harnessSessionId !== undefined ? { sessionId: run.harnessSessionId } : {}),
        ...(run.providerInstanceId !== undefined
          ? { providerInstanceId: run.providerInstanceId }
          : {}),
        ...(run.providerModelId !== undefined ? { providerModelId: run.providerModelId } : {}),
        projectId: run.projectId ?? run.planId,
        worktreePath: run.worktreePath,
        baseRef: gitState.baseRef,
        currentRef: "working-tree",
        diffFingerprint: gitState.fingerprint,
        changedFiles: gitState.changedFiles,
        conflicts: gitState.conflicts,
        trustedCheckResults: checkResults,
        reviewFindings: Option.isSome(previous) ? previous.value.reviewFindings : [],
        capturedAt: input.now,
      };
      yield* store.saveEvidence(evidence);
      yield* reconcileReviewedState(
        run.worktreePath,
        input.runId,
        input.stepId,
        gitState.changedFiles,
        input.now,
        run.baselineRef,
      );
      return evidence;
    },
  );

  const latestEvidence: VerificationShape["latestEvidence"] = Effect.fn(
    "Verification.latestEvidence",
  )(function* (runId, stepId) {
    const all = yield* store.loadEvidenceByRun(runId, stepId);
    return optionFromNullable(all.at(-1));
  });

  // A reviewed marker is valid only while the reviewed patch is unchanged: the
  // host hashes each changed file and resets markers whose patch changed or
  // that left the change set.
  const currentPatchHash = Effect.fn("verification.currentPatchHash")(function* (
    worktreePath: string,
    path: string,
    baseRef?: string,
  ) {
    const untracked = yield* untrackedFiles(worktreePath).pipe(Effect.mapError(gitError));
    return yield* changedFileIdentity(
      worktreePath,
      path,
      untracked.includes(path) ? "??" : "M",
      untracked.includes(path),
      baseRef,
    ).pipe(
      Effect.map((identity) => identity.patchHash),
      Effect.mapError(gitError),
    );
  });

  const reconcileReviewedState = Effect.fn("verification.reconcileReviewedState")(function* (
    worktreePath: string,
    runId: string,
    stepId: string,
    changedFiles: ReadonlyArray<string>,
    now: string,
    baseRef?: string,
  ) {
    const reviewed = yield* store.loadReviewedFiles(runId, stepId);
    if (reviewed.length === 0) return;
    const currentHashes = new Map<string, string>();
    for (const file of changedFiles) {
      currentHashes.set(file, yield* currentPatchHash(worktreePath, file, baseRef));
    }
    for (const entry of reviewed) {
      const current = currentHashes.get(entry.filePath);
      if (current === undefined || current !== entry.patchHash) {
        yield* store.removeReviewedFile(runId, entry.filePath, stepId);
      }
    }
    void now;
  });

  const requireRunWithEvidence = Effect.fn("verification.requireRunWithEvidence")(function* (
    runId: string,
    stepId: string,
  ) {
    const stored = yield* store.loadRunState(runId, stepId);
    if (Option.isNone(stored)) {
      return yield* Effect.fail({
        kind: "unknown-run",
        runId,
        stepId,
      } satisfies VerificationError);
    }
    const evidence = yield* latestEvidence(runId, stepId);
    if (Option.isNone(evidence)) {
      return yield* Effect.fail({
        kind: "check-failed",
        detail: "no verification evidence has been captured",
      } satisfies VerificationError);
    }
    return { run: stored.value, evidence: evidence.value };
  });

  const requiredCheckIdsFor = Effect.fn("verification.requiredCheckIdsFor")(function* (
    planId: string,
    stepId: string,
  ) {
    const plan = yield* store.loadPlan(planId);
    const step = Option.isSome(plan)
      ? plan.value.steps.find((candidate) => candidate.id === stepId)
      : undefined;
    return step?.requiredChecks ?? [];
  });

  const readinessReasons = Effect.fn("verification.readinessReasons")(function* (
    run: ProductRunRecord,
    stepId: string,
    evidence: VerificationEvidence,
  ) {
    const reasons: Array<string> = [];
    if (run.state !== "completed") {
      reasons.push("the run is not terminal and technically complete");
    }
    const gitState = yield* currentGitFingerprint(run.worktreePath, run.baselineRef);
    if (evidence.diffFingerprint !== gitState.fingerprint) {
      reasons.push("verification evidence is stale relative to the current Git state");
    }
    if (evidence.conflicts.length > 0) {
      reasons.push(
        `unresolved conflicts in ${evidence.conflicts.map((conflict) => conflict.path).join(", ")}`,
      );
    }
    for (const finding of evidence.reviewFindings.filter(
      (entry) => entry.severity === "blocking",
    )) {
      let resolved = false;
      if (finding.correctionRunId !== undefined) {
        const correctionPlan = yield* store.loadPlan(finding.correctionRunId);
        if (
          Option.isSome(correctionPlan) &&
          correctionPlan.value.parentRunId === run.planId &&
          correctionPlan.value.parentStepId === stepId
        ) {
          const corrections = yield* store.listRunsByPlan(finding.correctionRunId);
          for (const correction of corrections) {
            if (
              correction.state !== "completed" ||
              canonicalPath(correction.worktreePath) !== canonicalPath(run.worktreePath)
            )
              continue;
            const acceptance = yield* store.loadAcceptance(correction.runId, correction.stepId);
            const correctionEvidence = yield* latestEvidence(correction.runId, correction.stepId);
            const correctionGit = yield* currentGitFingerprint(
              correction.worktreePath,
              correction.baselineRef,
            );
            resolved =
              Option.isSome(acceptance) &&
              acceptance.value.accepted &&
              acceptance.value.diffFingerprint === correctionGit.fingerprint &&
              Option.isSome(correctionEvidence) &&
              correctionEvidence.value.diffFingerprint === correctionGit.fingerprint;
            if (resolved) break;
          }
        }
      }
      if (!resolved) {
        reasons.push("an unresolved blocking review finding exists");
        break;
      }
    }
    const requiredCheckIds = yield* requiredCheckIdsFor(run.planId, stepId);
    for (const checkId of requiredCheckIds) {
      const result = evidence.trustedCheckResults.find((entry) => entry.checkId === checkId);
      const definition = yield* store.loadCheckDefinition(checkId);
      if (!result) {
        reasons.push(`required trusted check ${checkId} has not run for the current evidence`);
      } else if (result.status !== "passed" || result.exitCode !== 0) {
        reasons.push(`required trusted check ${checkId} did not pass for the current evidence`);
      } else if (
        Option.isNone(definition) ||
        !isCurrentResult(definition.value, result, gitState.fingerprint)
      ) {
        reasons.push(
          `required trusted check ${checkId} is bound to older evidence or a changed definition`,
        );
      }
    }
    return { reasons, requiredCheckIds, gitState };
  });

  const reviewDetail: VerificationShape["reviewDetail"] = Effect.fn("verification.reviewDetail")(
    function* (runId, stepId) {
      const { run, evidence } = yield* requireRunWithEvidence(runId, stepId);
      yield* reconcileReviewedState(
        run.worktreePath,
        runId,
        stepId,
        evidence.changedFiles,
        evidence.capturedAt,
        run.baselineRef,
      );
      const reviewed = yield* store.loadReviewedFiles(runId, stepId);
      const reviewedSet = new Set(reviewed.map((entry) => entry.filePath));
      const reviewedFiles = reviewed.map((entry) => ({
        ...entry,
        current: evidence.changedFiles.includes(entry.filePath) && reviewedSet.has(entry.filePath),
      }));
      const { reasons, requiredCheckIds, gitState } = yield* readinessReasons(
        run,
        stepId,
        evidence,
      );
      // Per-file status is read from the working tree that Git reports now, not
      // from the recorded evidence, so the operator filtering by status is
      // filtering on current facts. A file the evidence recorded that has since
      // left the change set is reported as `gone`.
      const statusByPath = new Map(
        gitState.identities.map((identity) => [identity.path, identity.status]),
      );
      const fileStatuses = evidence.changedFiles.map((filePath) => ({
        filePath,
        status: statusByPath.get(filePath) ?? "gone",
      }));
      // Browser checks are host-owned recipes bound to this run/step. Their
      // evidence is compared against the same diff fingerprint, so a changed
      // code revision surfaces as stale rather than as a stale pass.
      const recipes = yield* store.listBrowserRecipes(runId, stepId);
      const browserEvidence = yield* store.listBrowserEvidence(runId, stepId);
      const browserChecks = browserCheckSummaries(
        recipes.map((row) => ({
          recipe: row.recipe,
          recipeFingerprint: row.recipeFingerprint,
        })),
        browserEvidence.map((row) => row.evidence),
        gitState.fingerprint,
      );
      return {
        evidence,
        evidenceCurrent: evidence.diffFingerprint === gitState.fingerprint,
        reviewedFiles,
        fileStatuses,
        requiredCheckIds,
        mergeReadiness: { ready: reasons.length === 0, reasons },
        browserChecks,
      };
    },
  );

  const perFileDiff: VerificationShape["perFileDiff"] = Effect.fn("verification.perFileDiff")(
    function* (runId, stepId, path) {
      const { run, evidence } = yield* requireRunWithEvidence(runId, stepId);
      // Client-supplied paths cannot escape the verified change set.
      if (!evidence.changedFiles.includes(path)) {
        return yield* Effect.fail({
          kind: "check-failed",
          detail: `path is not part of the verified change set: ${path}`,
        } satisfies VerificationError);
      }
      const diff = yield* fileDiff(run.worktreePath, path, run.baselineRef).pipe(
        Effect.mapError(gitError),
      );
      return { path, diff };
    },
  );

  const setFileReviewed: VerificationShape["setFileReviewed"] = Effect.fn(
    "verification.setFileReviewed",
  )(function* (runId, stepId, path, reviewed, now) {
    const { run, evidence } = yield* requireRunWithEvidence(runId, stepId);
    if (!evidence.changedFiles.includes(path)) {
      return yield* Effect.fail({
        kind: "check-failed",
        detail: `path is not part of the verified change set: ${path}`,
      } satisfies VerificationError);
    }
    if (!reviewed) {
      yield* store.removeReviewedFile(runId, path, stepId);
      return;
    }
    const patchHash = yield* currentPatchHash(run.worktreePath, path, run.baselineRef);
    yield* store.saveReviewedFile(runId, path, patchHash, now, stepId);
  });

  const canAccept: VerificationShape["canAccept"] = Effect.fn("Verification.canAccept")(
    function* (input) {
      const stored = yield* store.loadRunState(input.runId, input.stepId);
      if (Option.isNone(stored)) {
        return yield* Effect.fail({
          kind: "unknown-run",
          runId: input.runId,
          stepId: input.stepId,
        } satisfies VerificationError);
      }
      const run = stored.value;
      const evidence = yield* latestEvidence(input.runId, input.stepId);
      if (Option.isNone(evidence)) {
        const reasons: Array<string> = [];
        if (run.state !== "completed") {
          reasons.push("the run is not terminal and technically complete");
        }
        reasons.push("no verification evidence has been captured");
        return { allowed: false, reasons };
      }
      // The gate and the review surface share one reason computation, so a
      // surface that says "merge ready" can never disagree with the gate.
      const { reasons } = yield* readinessReasons(run, input.stepId, evidence.value);
      return { allowed: reasons.length === 0, reasons };
    },
  );

  const currentFingerprint: VerificationShape["currentFingerprint"] = Effect.fn(
    "Verification.currentFingerprint",
  )(function* (runId, stepId) {
    const run = yield* store.loadRunState(runId, stepId);
    if (Option.isNone(run))
      return yield* Effect.fail({ kind: "unknown-run", runId, stepId } as const);
    return (yield* currentGitFingerprint(run.value.worktreePath, run.value.baselineRef))
      .fingerprint;
  });
  return {
    verifyRun,
    latestEvidence,
    canAccept,
    reviewDetail,
    perFileDiff,
    setFileReviewed,
    currentFingerprint,
  };
});

export const VerificationLive = Layer.effect(Verification, makeVerification);
