import type {
  OrchestrationV2Command,
  OrchestrationProjectShell,
  OrchestrationV2ThreadProjection,
  OrchestrationV2DomainEvent,
  ServerProvider,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Stream from "effect/Stream";

export type T3BackendError =
  | { readonly kind: "dispatch-rejected"; readonly commandType: string; readonly detail: string }
  | { readonly kind: "provider-error"; readonly detail: string }
  | { readonly kind: "not-found"; readonly detail: string }
  | { readonly kind: "worktree-error"; readonly detail: string };

export interface T3RuntimeShape {
  readonly inspectWorktree: (
    worktreePath: string,
    baseRef?: string,
  ) => Effect.Effect<
    {
      readonly head: string;
      readonly clean?: boolean | undefined;
      readonly patch?: string | undefined;
    },
    T3BackendError
  >;
  readonly listProviders: Effect.Effect<ReadonlyArray<ServerProvider>, T3BackendError>;
  readonly getProject: (
    projectId: string,
  ) => Effect.Effect<Option.Option<OrchestrationProjectShell>, T3BackendError>;
  readonly listProjects: () => Effect.Effect<
    ReadonlyArray<OrchestrationProjectShell>,
    T3BackendError
  >;
  readonly getThread: (
    threadId: string,
  ) => Effect.Effect<Option.Option<OrchestrationV2ThreadProjection>, T3BackendError>;
  readonly isOperationQuiescent: (
    threadId: string,
    runId: string,
  ) => Effect.Effect<boolean, T3BackendError>;
  readonly dispatch: (
    command: OrchestrationV2Command,
  ) => Effect.Effect<{ readonly sequence: number }, T3BackendError>;
  readonly streamDomainEvents: Stream.Stream<OrchestrationV2DomainEvent, T3BackendError>;
  readonly createWorktree: (
    input: VcsCreateWorktreeInput,
  ) => Effect.Effect<VcsCreateWorktreeResult, T3BackendError>;
}

export class T3Runtime extends Context.Service<T3Runtime, T3RuntimeShape>()(
  "@review-workspace-next/harness-t3/backend/T3Runtime",
) {}
