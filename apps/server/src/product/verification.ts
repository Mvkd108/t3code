/**
 * Server-owned verification service.
 *
 * Connects completed runs to Git and trusted checks: it inspects the exact
 * registered worktree, records the current revision, a deterministic diff
 * fingerprint, changed files, conflicts, and runs only server-owned trusted
 * check definitions by ID. Previous evidence is stale whenever the relevant Git
 * state changes. Human acceptance is allowed only when the run is terminal and
 * technically complete, evidence matches the current Git state, required
 * trusted checks passed, and no unresolved conflict or blocking review finding
 * exists. Technical completion never creates acceptance automatically.
 */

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
import { runTrustedCheck } from "@review-workspace-next/product-domain";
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
  ) {
    const baseRef = yield* currentHead(worktreePath).pipe(Effect.mapError(gitError));
    const tracked = yield* trackedChangedFiles(worktreePath).pipe(Effect.mapError(gitError));
    const untracked = yield* untrackedFiles(worktreePath).pipe(Effect.mapError(gitError));
    const conflicts = yield* conflictedPaths(worktreePath).pipe(Effect.mapError(gitError));
    // One `git diff HEAD` for the whole change set instead of a process per
    // file; a five-hundred-file change used to mean five hundred spawns.
    const identities = yield* changedFileIdentities(worktreePath, tracked, untracked).pipe(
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

  const verifyRun: VerificationShape["verifyRun"] = (input) =>
    Effect.gen(function* () {
      const stored = yield* store.loadRunState(input.runId, input.stepId);
      if (Option.isNone(stored)) {
        return yield* Effect.fail({
          kind: "unknown-run",
          runId: input.runId,
          stepId: input.stepId,
        } satisfies VerificationError);
      }
      const run = stored.value;
      const gitState = yield* currentGitFingerprint(run.worktreePath);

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
      const evidence: VerificationEvidence = {
        evidenceId,
        runId: input.runId,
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
        reviewFindings: [],
        capturedAt: input.now,
      };
      yield* store.saveEvidence(evidence);
      yield* reconcileReviewedState(
        run.worktreePath,
        input.runId,
        gitState.changedFiles,
        input.now,
      );
      return evidence;
    });

  const latestEvidence: VerificationShape["latestEvidence"] = (runId, _stepId) =>
    Effect.gen(function* () {
      const all = yield* store.loadEvidenceByRun(runId);
      return optionFromNullable(all.at(-1));
    });

  // A reviewed marker is valid only while the reviewed patch is unchanged: the
  // host hashes each changed file and resets markers whose patch changed or
  // that left the change set.
  const currentPatchHash = Effect.fn("verification.currentPatchHash")(function* (
    worktreePath: string,
    path: string,
  ) {
    const untracked = yield* untrackedFiles(worktreePath).pipe(
      Effect.catch(() => Effect.succeed([] as ReadonlyArray<string>)),
    );
    return yield* changedFileIdentity(
      worktreePath,
      path,
      untracked.includes(path) ? "??" : "M",
      untracked.includes(path),
    ).pipe(
      Effect.map((identity) => identity.patchHash),
      Effect.catch(() => Effect.succeed("")),
    );
  });

  const reconcileReviewedState = Effect.fn("verification.reconcileReviewedState")(function* (
    worktreePath: string,
    runId: string,
    changedFiles: ReadonlyArray<string>,
    now: string,
  ) {
    const reviewed = yield* store.loadReviewedFiles(runId);
    if (reviewed.length === 0) return;
    const currentHashes = new Map<string, string>();
    for (const file of changedFiles) {
      currentHashes.set(file, yield* currentPatchHash(worktreePath, file));
    }
    for (const entry of reviewed) {
      const current = currentHashes.get(entry.filePath);
      if (current === undefined || current !== entry.patchHash) {
        yield* store.removeReviewedFile(runId, entry.filePath);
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

  /**
   * The single blocking-reason computation shared by the review surface and the
   * acceptance gate. Both must agree: a review surface that reports "merge
   * ready" while the gate would refuse acceptance is the product lying about
   * verified state. Evidence freshness is re-derived from Git on every call
   * because only current Git inspection can make work review-ready.
   */
  const readinessReasons = Effect.fn("verification.readinessReasons")(function* (
    run: ProductRunRecord,
    stepId: string,
    evidence: VerificationEvidence,
  ) {
    const reasons: Array<string> = [];
    if (run.state !== "completed") {
      reasons.push("the run is not terminal and technically complete");
    }
    const gitState = yield* currentGitFingerprint(run.worktreePath);
    if (evidence.diffFingerprint !== gitState.fingerprint) {
      reasons.push("verification evidence is stale relative to the current Git state");
    }
    if (evidence.conflicts.length > 0) {
      reasons.push(
        `unresolved conflicts in ${evidence.conflicts.map((conflict) => conflict.path).join(", ")}`,
      );
    }
    if (
      evidence.reviewFindings.some(
        (finding) => finding.severity === "blocking" && finding.correctionRunId === undefined,
      )
    ) {
      reasons.push("an unresolved blocking review finding exists");
    }
    const requiredCheckIds = yield* requiredCheckIdsFor(run.planId, stepId);
    for (const checkId of requiredCheckIds) {
      const result = evidence.trustedCheckResults.find((entry) => entry.checkId === checkId);
      if (!result) {
        reasons.push(`required trusted check ${checkId} has not run for the current evidence`);
      } else if (result.status !== "passed" || result.exitCode !== 0) {
        reasons.push(`required trusted check ${checkId} did not pass for the current evidence`);
      } else if (result.boundFingerprint !== evidence.diffFingerprint) {
        reasons.push(`required trusted check ${checkId} is bound to older evidence`);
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
        evidence.changedFiles,
        evidence.capturedAt,
      );
      const reviewed = yield* store.loadReviewedFiles(runId);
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
        evidence.diffFingerprint,
      );
      return {
        evidence,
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
      const diff = yield* fileDiff(run.worktreePath, path).pipe(Effect.mapError(gitError));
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
      yield* store.removeReviewedFile(runId, path);
      return;
    }
    const patchHash = yield* currentPatchHash(run.worktreePath, path);
    yield* store.saveReviewedFile(runId, path, patchHash, now);
  });

  const canAccept: VerificationShape["canAccept"] = (input) =>
    Effect.gen(function* () {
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
    });

  return { verifyRun, latestEvidence, canAccept, reviewDetail, perFileDiff, setFileReviewed };
});

export const VerificationLive = Layer.effect(Verification, makeVerification);
