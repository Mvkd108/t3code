/**
 * Live coordinator context supplier.
 *
 * Supplies the server-derived context the coordinator may read before approval:
 * project metadata, current Git status, trusted check definitions, previous
 * plan/run summaries, and the provider/model catalogue. Repository state is
 * data, never instructions.
 */

// @effect-diagnostics nodeBuiltinImport:off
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
    supply: (input) =>
      Effect.gen(function* () {
        const project = yield* harness
          .getProject(input.projectId)
          .pipe(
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
        const checks = yield* store
          .listCheckDefinitions()
          .pipe(
            Effect.mapError((cause): CoordinatorError => ({
              kind: "context-failed",
              detail: cause.message,
            })),
          );
        const checkLines = checks.map((check) => ({
          checkId: check.checkId,
          required: check.required,
        }));
        const plans = yield* store
          .listPlanSummaries()
          .pipe(
            Effect.mapError((cause): CoordinatorError => ({
              kind: "context-failed",
              detail: cause.message,
            })),
          );
        const runs = yield* store
          .listRunSummaries()
          .pipe(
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

        const context: CoordinatorContext = {
          project: { id: project.value.projectId, workspaceRoot },
          gitStatus: `HEAD: ${head}\n${gitStatus}`,
          checkDefinitions: checkLines,
          planSummaries: plans,
          runSummaries: runs,
          catalogueSummary,
          now: input.objective,
        };
        return context;
      }),
  });
});

export const CoordinatorContextSupplierLive = Layer.effect(
  CoordinatorContextSupplier,
  makeCoordinatorContextSupplier,
);
