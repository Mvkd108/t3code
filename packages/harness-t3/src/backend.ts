/**
 * The T3 runtime seam.
 *
 * `@review-workspace-next/harness-t3` translates between the provider-neutral
 * harness contract and T3's services. This seam is the minimal T3-typed surface
 * the translation needs; the live implementation lives in the host
 * (`apps/server`) where the real `ProviderRegistry`, `OrchestrationEngine`,
 * `ProjectionSnapshotQuery`, and `GitWorkflowService` are in scope. Contract
 * tests prove the seam against T3's existing orchestration test harness.
 */

import type {
  OrchestrationCommand,
  OrchestrationProject,
  OrchestrationThread,
  ProviderRuntimeEvent,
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
  readonly listProviders: Effect.Effect<ReadonlyArray<ServerProvider>, T3BackendError>;
  readonly getProject: (
    projectId: string,
  ) => Effect.Effect<Option.Option<OrchestrationProject>, T3BackendError>;
  readonly listProjects: () => Effect.Effect<ReadonlyArray<OrchestrationProject>, T3BackendError>;
  readonly getThread: (
    threadId: string,
  ) => Effect.Effect<Option.Option<OrchestrationThread>, T3BackendError>;
  readonly dispatch: (
    command: OrchestrationCommand,
  ) => Effect.Effect<{ readonly sequence: number }, T3BackendError>;
  readonly streamProviderRuntimeEvents: Stream.Stream<ProviderRuntimeEvent, T3BackendError>;
  /**
   * Turn-start failures the orchestration layer records as activity/session
   * state but never emits as a `ProviderRuntimeEvent` — a `turn/start` RPC
   * error, e.g. a model the account rejects. The harness turns each into a
   * normalized `failed` event so a dispatched run cannot go silent.
   */
  readonly streamTurnStartFailures: Stream.Stream<
    {
      readonly eventId: string;
      readonly threadId: string;
      readonly detail: string;
      readonly at: string;
    },
    T3BackendError
  >;
  readonly createWorktree: (
    input: VcsCreateWorktreeInput,
  ) => Effect.Effect<VcsCreateWorktreeResult, T3BackendError>;
}

export class T3Runtime extends Context.Service<T3Runtime, T3RuntimeShape>()(
  "@review-workspace-next/harness-t3/backend/T3Runtime",
) {}
