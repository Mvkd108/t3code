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
  computeDiffFingerprint,
  type VerificationEvidence,
  type ConflictRecord,
  type TrustedCheckResult,
} from "@review-workspace-next/product-domain";
import { runTrustedCheck } from "@review-workspace-next/product-domain";
import type { ProductStoreFailure } from "@review-workspace-next/product-store";
import { ProductStore } from "@review-workspace-next/product-store";

import {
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
  readonly mergeReadiness: MergeReadiness;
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
    const identities = yield* Effect.forEach(
      [
        ...tracked.map((path) => ({ path, status: "M", untracked: false })),
        ...untracked.map((path) => ({ path, status: "??", untracked: true })),
      ],
      (entry) =>
        changedFileIdentity(worktreePath, entry.path, entry.status, entry.untracked).pipe(
          Effect.mapError(gitError),
        ),
      { concurrency: "unbounded" },
    );
    const fingerprint = computeDiffFingerprint({
      baseRef,
      currentRef: "working-tree",
      files: identities,
    });
    return {
      baseRef,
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
      const requiredChecks = step?.requiredChecks ?? [];

      const checkResults: Array<TrustedCheckResult> = [];
      for (const checkId of requiredChecks) {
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
      const reasons: Array<string> = [];
      if (evidence.conflicts.length > 0) {
        reasons.push(`unresolved conflicts in ${evidence.conflicts.map((c) => c.path).join(", ")}`);
      }
      if (evidence.trustedCheckResults.some((result) => result.status === "failed")) {
        reasons.push("a required trusted check failed");
      }
      if (
        evidence.reviewFindings.some(
          (f) => f.severity === "blocking" && f.correctionRunId === undefined,
        )
      ) {
        reasons.push("an unresolved blocking review finding exists");
      }
      return {
        evidence,
        reviewedFiles,
        mergeReadiness: { ready: reasons.length === 0, reasons },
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
      const reasons: Array<string> = [];
      if (run.state !== "completed") {
        reasons.push("the run is not terminal and technically complete");
      }
      const evidence = yield* latestEvidence(input.runId, input.stepId);
      if (Option.isNone(evidence)) {
        reasons.push("no verification evidence has been captured");
      } else {
        // Evidence must still match the current Git state.
        const gitState = yield* currentGitFingerprint(run.worktreePath);
        if (evidence.value.diffFingerprint !== gitState.fingerprint) {
          reasons.push("verification evidence is stale relative to the current Git state");
        }
        if (evidence.value.conflicts.length > 0) {
          reasons.push("the worktree has unresolved conflicts");
        }
        if (
          evidence.value.reviewFindings.some(
            (finding) => finding.severity === "blocking" && finding.correctionRunId === undefined,
          )
        ) {
          reasons.push("an unresolved blocking review finding exists");
        }
        // Required trusted checks must have passed for the current fingerprint.
        const plan = yield* store.loadPlan(run.planId);
        const step = Option.isSome(plan)
          ? plan.value.steps.find((candidate) => candidate.id === input.stepId)
          : undefined;
        for (const checkId of step?.requiredChecks ?? []) {
          const result = evidence.value.trustedCheckResults.find(
            (entry) => entry.checkId === checkId,
          );
          if (
            !result ||
            result.status !== "passed" ||
            result.exitCode !== 0 ||
            result.boundFingerprint !== evidence.value.diffFingerprint
          ) {
            reasons.push(`required trusted check ${checkId} did not pass for the current evidence`);
          }
        }
      }
      return { allowed: reasons.length === 0, reasons };
    });

  return { verifyRun, latestEvidence, canAccept, reviewDetail, perFileDiff, setFileReviewed };
});

export const VerificationLive = Layer.effect(Verification, makeVerification);
