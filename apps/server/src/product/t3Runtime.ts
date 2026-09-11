/**
 * T3Runtime live implementation over the host's orchestration services.
 *
 * This is the host-side wiring of the T3-typed seam that
 * `@review-workspace-next/harness-t3` translates onto the provider-neutral
 * harness contract. All T3 specifics stop here; the product sees only the
 * harness contract.
 */

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  T3Runtime,
  type T3BackendError,
  type T3RuntimeShape,
} from "@review-workspace-next/harness-t3/backend";

import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProviderService } from "../provider/Services/ProviderService.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";

function backendError(operation: string, cause: unknown): T3BackendError {
  const detail =
    typeof cause === "object" && cause !== null && "message" in cause
      ? String((cause as { readonly message: unknown }).message)
      : String(cause);
  return { kind: "provider-error", detail: `${operation}: ${detail}` };
}

function optionFromNullable<A>(value: A | null | undefined): Option.Option<A> {
  return value === null || value === undefined ? Option.none() : Option.some(value);
}

const makeT3Runtime = Effect.gen(function* () {
  const providerRegistry = yield* ProviderRegistry;
  const snapshotQuery = yield* ProjectionSnapshotQuery;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const providerService = yield* ProviderService;
  const gitWorkflow = yield* GitWorkflowService;

  const runtime: T3RuntimeShape = {
    listProviders: providerRegistry.getProviders.pipe(
      Effect.mapError((cause) => backendError("list-providers", cause)),
    ),
    getProject: (projectId) =>
      snapshotQuery.getSnapshot().pipe(
        Effect.map((snapshot) =>
          optionFromNullable(snapshot.projects.find((project) => String(project.id) === projectId)),
        ),
        Effect.mapError((cause) => backendError("get-project", cause)),
      ),
    listProjects: () =>
      snapshotQuery.getSnapshot().pipe(
        Effect.map((snapshot) => snapshot.projects.filter((project) => project.deletedAt === null)),
        Effect.mapError((cause) => backendError("list-projects", cause)),
      ),
    getThread: (threadId) =>
      snapshotQuery.getSnapshot().pipe(
        Effect.map((snapshot) =>
          optionFromNullable(snapshot.threads.find((thread) => String(thread.id) === threadId)),
        ),
        Effect.mapError((cause) => backendError("get-thread", cause)),
      ),
    dispatch: (command) =>
      orchestrationEngine
        .dispatch(command)
        .pipe(Effect.mapError((cause) => backendError(`dispatch:${command.type}`, cause))),
    streamProviderRuntimeEvents: providerService.streamEvents.pipe(
      Stream.mapError((cause) => backendError("stream-events", cause)),
    ),
    createWorktree: (input) =>
      gitWorkflow
        .createWorktree(input)
        .pipe(Effect.mapError((cause) => backendError("create-worktree", cause))),
  };
  return runtime;
});

export const T3RuntimeLive = Layer.effect(T3Runtime, makeT3Runtime);
