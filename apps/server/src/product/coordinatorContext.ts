// Existing fork code: retain new checker style advice during the upstream API migration.
// @effect-diagnostics effectFnOpportunity:warning

// @effect-diagnostics nodeBuiltinImport:off
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  CoordinatorContextSupplier,
  type CoordinatorContext,
  type CoordinatorError,
} from "@review-workspace-next/product-store";
import { ProductStore } from "@review-workspace-next/product-store";
import { Harness } from "@review-workspace-next/harness";

import { currentHead, GitEvidenceError, workingTreeSummary } from "./gitEvidence.ts";

const contextError = (detail: string): CoordinatorError => ({ kind: "context-failed", detail });

const makeCoordinatorContextSupplier = Effect.gen(function* () {
  const store = yield* ProductStore;
  const harness = yield* Harness;

  return CoordinatorContextSupplier.of({
    supply: Effect.fn("CoordinatorContextSupplier.supply")(function* (input) {
      const project = yield* harness.getProject(input.projectId).pipe(
        Effect.mapError((cause): CoordinatorError => ({
          kind: "context-failed",
          detail: cause.kind,
        })),
      );
      if (Option.isNone(project)) {
        return yield* Effect.fail(contextError(`unknown project ${input.projectId}`));
      }
      const workspaceRoot = project.value.workspaceRoot;
      const head = yield* currentHead(workspaceRoot).pipe(
        Effect.catch((cause: GitEvidenceError) => Effect.succeed(cause.detail)),
      );
      const gitStatus = yield* workingTreeSummary(workspaceRoot).pipe(
        Effect.catch((cause: GitEvidenceError) =>
          Effect.succeed(`git unavailable: ${cause.detail}`),
        ),
      );
      const checks = yield* store.listCheckDefinitions().pipe(
        Effect.mapError((cause): CoordinatorError => ({
          kind: "context-failed",
          detail: cause.message,
        })),
      );
      const checkLines = checks.map((check) => ({
        checkId: check.checkId,
        required: check.required,
      }));
      const plans = yield* store.listPlanSummaries(input.projectId).pipe(
        Effect.mapError((cause): CoordinatorError => ({
          kind: "context-failed",
          detail: cause.message,
        })),
      );
      const runs = yield* store.listRunSummaries(input.projectId).pipe(
        Effect.mapError((cause): CoordinatorError => ({
          kind: "context-failed",
          detail: cause.message,
        })),
      );
      const feedbackSummaries = yield* store.listProjectFeedbackSummaries(input.projectId).pipe(
        Effect.mapError((cause): CoordinatorError => ({
          kind: "context-failed",
          detail: cause.message,
        })),
      );
      const brief = yield* store.loadProjectBrief(input.projectId).pipe(
        Effect.mapError((cause): CoordinatorError => ({
          kind: "context-failed",
          detail: cause.message,
        })),
      );
      const catalogue = yield* harness.discoverProviders.pipe(
        Effect.mapError((cause): CoordinatorError => ({
          kind: "context-failed",
          detail: cause.kind,
        })),
      );
      const catalogueSummary = catalogue
        .map((provider) => {
          const models = provider.models
            .filter((model) => model.available)
            .map(
              (model) =>
                `${model.slug}${model.aliases?.length ? ` (${model.aliases.join(", ")})` : ""}`,
            )
            .join(", ");
          return `${provider.instanceId} (${provider.driver}, ${provider.status}): ${models || "no available models"}`;
        })
        .join("\n");

      const now = yield* Effect.map(DateTime.now, DateTime.formatIso);
      const context: CoordinatorContext = {
        project: { id: project.value.projectId, workspaceRoot },
        gitStatus: `HEAD: ${head}\n${gitStatus}`,
        checkDefinitions: checkLines,
        planSummaries: plans,
        runSummaries: runs,
        feedbackSummaries,
        ...(Option.isSome(brief) ? { projectBrief: brief.value.content } : {}),
        catalogueSummary,
        now,
      };
      return context;
    }),
  });
});

export const CoordinatorContextSupplierLive = Layer.effect(
  CoordinatorContextSupplier,
  makeCoordinatorContextSupplier,
);
