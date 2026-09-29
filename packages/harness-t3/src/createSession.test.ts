/**
 * createSession translation: the reasoning effort the plan pinned must reach the
 * provider as a model-selection option, or the role would silently run at the
 * provider default.
 */

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { Harness } from "@review-workspace-next/harness";
import { T3Runtime, type T3RuntimeShape } from "./backend.ts";
import { T3HarnessLive } from "./T3Harness.ts";

function captureDispatch(dispatched: Array<Record<string, unknown>>): T3RuntimeShape {
  return {
    listProviders: Effect.succeed([]),
    getProject: () => Effect.succeed(Option.some({ id: "project-1", workspaceRoot: "C:/repo" })),
    listProjects: () => Effect.succeed([]),
    getThread: () => Effect.succeed(Option.none()),
    dispatch: (command: unknown) => {
      dispatched.push(command as unknown as Record<string, unknown>);
      return Effect.succeed({ sequence: 1 });
    },
    streamProviderRuntimeEvents: Stream.empty,
    streamTurnStartFailures: Stream.empty,
    createWorktree: () => Effect.die("createWorktree is not used by this test"),
  } as unknown as T3RuntimeShape;
}

it.effect("createSession forwards the pinned reasoning effort as a provider option", () => {
  const dispatched: Array<Record<string, unknown>> = [];
  return Effect.gen(function* () {
    const harness = yield* Harness;
    yield* harness.createSession({
      model: {
        providerInstanceId: "codex",
        providerModelId: "gpt-5-codex",
        reasoning: "high",
      },
      projectId: "project-1",
      worktreePath: "C:/repo/worktree",
    });

    const command = dispatched[0]!;
    const modelSelection = command.modelSelection as {
      readonly options?: ReadonlyArray<{ readonly id: string; readonly value: unknown }>;
    };
    assert.deepEqual(modelSelection.options, [{ id: "reasoningEffort", value: "high" }]);
  }).pipe(
    Effect.provide(
      T3HarnessLive.pipe(Layer.provide(Layer.succeed(T3Runtime, captureDispatch(dispatched)))),
    ),
  );
});

it.effect("createSession omits the option when no effort is pinned", () => {
  const dispatched: Array<Record<string, unknown>> = [];
  return Effect.gen(function* () {
    const harness = yield* Harness;
    yield* harness.createSession({
      model: { providerInstanceId: "codex", providerModelId: "gpt-5-codex" },
      projectId: "project-1",
      worktreePath: "C:/repo/worktree",
    });
    const modelSelection = dispatched[0]!.modelSelection as { readonly options?: unknown };
    assert.equal(modelSelection.options, undefined);
  }).pipe(
    Effect.provide(
      T3HarnessLive.pipe(Layer.provide(Layer.succeed(T3Runtime, captureDispatch(dispatched)))),
    ),
  );
});
