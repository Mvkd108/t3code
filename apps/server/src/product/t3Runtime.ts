// Existing fork code: retain new checker style advice during the upstream API migration.
// @effect-diagnostics effectFnOpportunity:warning mapSomeToAsSome:warning preferSucceedSomeOrNone:warning

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { ProjectId, ThreadId } from "@t3tools/contracts";

import {
  T3Runtime,
  type T3BackendError,
  type T3RuntimeShape,
} from "@review-workspace-next/harness-t3/backend";

import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { currentHead, dirtySummary, worktreePatch } from "./gitEvidence.ts";
import { operationTerminalEvidence } from "./nativeStopEvidence.ts";

function backendError(operation: string, cause: unknown): T3BackendError {
  const detail =
    typeof cause === "object" && cause !== null && "message" in cause
      ? String((cause as { readonly message: unknown }).message)
      : String(cause);
  return { kind: "provider-error", detail: `${operation}: ${detail}` };
}

const makeT3Runtime = Effect.gen(function* () {
  const providerRegistry = yield* ProviderRegistry;
  const projects = yield* ProjectStoreV2;
  const orchestrationEngine = yield* OrchestratorV2;
  const sessions = yield* ProviderSessionManagerV2;
  const gitWorkflow = yield* GitWorkflowService;

  const runtime: T3RuntimeShape = {
    inspectWorktree: Effect.fn("T3Runtime.inspectWorktree")(
      function* (worktreePath, baseRef) {
        const head = yield* currentHead(worktreePath);
        const { dirty } = yield* dirtySummary(worktreePath);
        const patch =
          baseRef === undefined ? undefined : yield* worktreePatch(worktreePath, baseRef);
        return { head, clean: !dirty, ...(patch !== undefined ? { patch } : {}) };
      },
      Effect.mapError((cause) => backendError("inspect-worktree", cause)),
    ),
    listProviders: providerRegistry.getProviders.pipe(
      Effect.mapError((cause) => backendError("list-providers", cause)),
    ),
    getProject: (projectId) =>
      projects
        .getShell(ProjectId.make(projectId))
        .pipe(Effect.mapError((cause) => backendError("get-project", cause))),
    listProjects: () =>
      projects.listShells().pipe(Effect.mapError((cause) => backendError("list-projects", cause))),
    getThread: (threadId) =>
      orchestrationEngine.getThreadShell(ThreadId.make(threadId)).pipe(
        Effect.flatMap((shell) =>
          shell === null
            ? Effect.succeed(Option.none())
            : orchestrationEngine
                .getThreadProjection(ThreadId.make(threadId))
                .pipe(Effect.map(Option.some)),
        ),
        Effect.mapError((cause) => backendError("get-thread", cause)),
      ),
    isOperationQuiescent: Effect.fn("T3Runtime.isOperationQuiescent")(
      function* (threadId, runId) {
        const projection = yield* orchestrationEngine.getThreadProjection(ThreadId.make(threadId));
        const evidence = operationTerminalEvidence(projection, runId);
        if (!evidence) return false;
        if (evidence.failedBeforeStart) return true;
        const { thread } = evidence;
        if (!thread.providerSessionId) return true;
        const session = yield* sessions.get(thread.providerSessionId);
        // A released runtime retains its provider-origin terminal receipt in the event log.
        if (Option.isNone(session)) return true;
        return !(session.value.hasPendingBackgroundWorkForThread
          ? yield* session.value.hasPendingBackgroundWorkForThread(thread)
          : session.value.hasPendingBackgroundWork
            ? yield* session.value.hasPendingBackgroundWork
            : false);
      },
      Effect.mapError((cause) => backendError("inspect-native-stop", cause)),
    ),
    dispatch: (command) =>
      orchestrationEngine
        .dispatch(command)
        .pipe(Effect.mapError((cause) => backendError(`dispatch:${command.type}`, cause))),
    streamDomainEvents: orchestrationEngine.streamDomainEvents.pipe(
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
