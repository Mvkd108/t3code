import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  browserCheckSummary,
  browserEvidenceRecord,
  browserRecipeFingerprint,
  browserRecipeIssues,
  runBrowserCheck,
  type BrowserCheckRecipe,
  type BrowserCheckSession,
  type BrowserCheckSummary,
} from "@review-workspace-next/product-domain";
import type { ProductStoreFailure } from "@review-workspace-next/product-store";
import { ProductStore } from "@review-workspace-next/product-store";

import { Verification, type VerificationError } from "./verification.ts";

export type BrowserCheckError =
  | { readonly kind: "unknown-recipe"; readonly recipeId: string }
  | { readonly kind: "invalid-recipe"; readonly detail: string }
  | { readonly kind: "no-evidence"; readonly detail: string }
  | { readonly kind: "no-host"; readonly detail: string }
  | { readonly kind: "execution-failed"; readonly detail: string };

/** A failure to obtain a browser session for a recipe. */
export interface BrowserCheckExecutorError {
  readonly kind: "no-host" | "execution-failed";
  readonly detail: string;
}

export interface BrowserCheckExecutorShape {
  /** Open a host-owned session; the port never calls a model. */
  readonly open: (
    recipe: BrowserCheckRecipe,
  ) => Effect.Effect<BrowserCheckSession, BrowserCheckExecutorError>;
}

export class BrowserCheckExecutor extends Context.Service<
  BrowserCheckExecutor,
  BrowserCheckExecutorShape
>()("t3/product/browserChecks/BrowserCheckExecutor") {}

export interface BrowserChecksShape {
  readonly saveRecipe: (
    recipe: BrowserCheckRecipe,
    now: string,
  ) => Effect.Effect<
    BrowserCheckSummary,
    BrowserCheckError | VerificationError | ProductStoreFailure
  >;
  readonly run: (
    planId: string,
    stepId: string,
    recipeId: string,
    now: string,
  ) => Effect.Effect<
    BrowserCheckSummary,
    BrowserCheckError | VerificationError | ProductStoreFailure
  >;
}

export class BrowserChecks extends Context.Service<BrowserChecks, BrowserChecksShape>()(
  "t3/product/browserChecks",
) {}

const invalid = (detail: string): BrowserCheckError => ({ kind: "invalid-recipe", detail });

const makeBrowserChecks = Effect.gen(function* () {
  const store = yield* ProductStore;
  const verification = yield* Verification;
  const executor = yield* BrowserCheckExecutor;

  const summarize = Effect.fn("browserChecks.summarize")(function* (
    recipeId: string,
    runId: string,
    stepId: string,
  ) {
    const recipes = yield* store.listBrowserRecipes(runId, stepId);
    const entry = recipes.find((row) => row.recipeId === recipeId);
    if (!entry) {
      return yield* Effect.fail({ kind: "unknown-recipe", recipeId } satisfies BrowserCheckError);
    }
    const current = yield* verification.currentFingerprint(runId, stepId);
    const evidence = yield* store.listBrowserEvidence(runId, stepId);
    return browserCheckSummary(
      { recipe: entry.recipe, recipeFingerprint: entry.recipeFingerprint },
      evidence.map((row) => row.evidence),
      current,
    );
  });

  const saveRecipe: BrowserChecksShape["saveRecipe"] = Effect.fn("browserChecks.saveRecipe")(
    function* (recipe, now) {
      const run = yield* store.loadRunState(recipe.runId, recipe.stepId);
      if (Option.isNone(run) || run.value.worktreePath !== recipe.worktreePath)
        return yield* Effect.fail(invalid("browser check must use the selected run's worktree"));
      const issues = browserRecipeIssues(recipe);
      if (issues.length > 0) {
        return yield* Effect.fail(invalid(issues.join("; ")));
      }
      yield* store.saveBrowserRecipe({
        recipeId: recipe.recipeId,
        runId: recipe.runId,
        stepId: recipe.stepId,
        ...(recipe.name !== undefined ? { name: recipe.name } : {}),
        recipe,
        recipeFingerprint: browserRecipeFingerprint(recipe),
        createdAt: now,
      });
      return yield* summarize(recipe.recipeId, recipe.runId, recipe.stepId);
    },
  );

  const run: BrowserChecksShape["run"] = Effect.fn("browserChecks.run")(
    function* (planId, stepId, recipeId, now) {
      const loaded = yield* store.loadBrowserRecipe(recipeId);
      if (Option.isNone(loaded)) {
        return yield* Effect.fail({ kind: "unknown-recipe", recipeId } satisfies BrowserCheckError);
      }
      const entry = loaded.value;
      const recipes = yield* store.listBrowserRecipes(planId, stepId);
      const inScope = recipes.some((row) => row.recipeId === recipeId);
      if (!inScope) {
        return yield* Effect.fail({ kind: "unknown-recipe", recipeId } satisfies BrowserCheckError);
      }
      const evidenceOption = yield* verification.latestEvidence(planId, stepId);
      if (Option.isNone(evidenceOption)) {
        return yield* Effect.fail({
          kind: "no-evidence",
          detail: "verify the run before running a browser check",
        } satisfies BrowserCheckError);
      }
      const diffFingerprint = evidenceOption.value.diffFingerprint;
      const currentFingerprint = yield* verification.currentFingerprint(planId, stepId);
      if (currentFingerprint !== diffFingerprint)
        return yield* Effect.fail({
          kind: "no-evidence",
          detail:
            "Git changed since verification; verify the run again before running this browser check",
        } satisfies BrowserCheckError);

      // Replay: the same recipe on the same code costs no browser interaction.
      const prior = (yield* store.listBrowserEvidence(planId, stepId))
        .map((row) => row.evidence)
        .filter(
          (candidate) =>
            candidate.recipeId === recipeId &&
            candidate.diffFingerprint === diffFingerprint &&
            candidate.recipeFingerprint === entry.recipeFingerprint,
        )
        .at(-1);
      if (prior !== undefined) {
        const replayed = browserEvidenceRecord({
          recipe: entry.recipe,
          result: prior.result,
          diffFingerprint,
          browserVersion: prior.browserVersion,
          capturedAt: prior.capturedAt,
          ...(prior.failureReason !== undefined ? { failureReason: prior.failureReason } : {}),
          artifacts: prior.artifacts,
          replayed: true,
        });
        return browserCheckSummary(
          { recipe: entry.recipe, recipeFingerprint: entry.recipeFingerprint },
          [replayed],
          diffFingerprint,
        );
      }

      const session = yield* executor
        .open(entry.recipe)
        .pipe(
          Effect.mapError((error): BrowserCheckError =>
            error.kind === "no-host"
              ? { kind: "no-host", detail: error.detail }
              : { kind: "execution-failed", detail: error.detail },
          ),
        );
      const evidence = yield* Effect.tryPromise({
        try: () =>
          runBrowserCheck(entry.recipe, session, {
            diffFingerprint,
            capturedAt: now,
          }),
        catch: (cause): BrowserCheckError => ({
          kind: "execution-failed",
          detail: cause instanceof Error ? cause.message : String(cause),
        }),
      });
      yield* store.saveBrowserEvidence({
        evidenceId: `bce-${recipeId}-${diffFingerprint.slice(0, 12)}-${entry.recipeFingerprint.slice(0, 12)}`,
        recipeId,
        runId: planId,
        stepId,
        evidence,
        result: evidence.result,
        diffFingerprint,
        capturedAt: now,
      });
      return browserCheckSummary(
        { recipe: entry.recipe, recipeFingerprint: entry.recipeFingerprint },
        [evidence],
        diffFingerprint,
      );
    },
  );

  return { saveRecipe, run };
});

export const BrowserChecksLive = Layer.effect(BrowserChecks, makeBrowserChecks);
