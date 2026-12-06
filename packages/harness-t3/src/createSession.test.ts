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

import { OrchestrationProjectShell } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Harness } from "@review-workspace-next/harness";
import { T3Runtime, type T3RuntimeShape } from "./backend.ts";
import { T3HarnessLive } from "./T3Harness.ts";

const decodeProject = Schema.decodeSync(OrchestrationProjectShell);

function captureDispatch(dispatched: Array<Record<string, unknown>>): T3RuntimeShape {
  return {
    listProviders: Effect.succeed([]),
    getProject: () =>
      Effect.succeed(
        Option.some(
          decodeProject({
            id: "project-1",
            title: "Project",
            workspaceRoot: "C:/repo",
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-10-03T00:00:00.000Z",
            updatedAt: "2026-10-03T00:00:00.000Z",
          }),
        ),
      ),
    listProjects: () => Effect.succeed([]),
    getThread: () => Effect.succeed(Option.none()),
    dispatch: (command: unknown) => {
      dispatched.push(command as unknown as Record<string, unknown>);
      return Effect.succeed({ sequence: 1 });
    },
    streamDomainEvents: Stream.empty,
    isOperationQuiescent: () => Effect.succeed(false),
    inspectWorktree: () => Effect.succeed({ head: "fixture-baseline" }),
    createWorktree: () => Effect.die("createWorktree is not used by this test"),
  } satisfies T3RuntimeShape;
}

it.effect("project reads preserve the named project alongside its folder", () => {
  const base = captureDispatch([]);
  const backend = {
    ...base,
    listProjects: () =>
      base
        .getProject("project-1")
        .pipe(Effect.map((project) => (Option.isSome(project) ? [project.value] : []))),
  };
  return Effect.gen(function* () {
    const harness = yield* Harness;
    const project = yield* harness.getProject("project-1");
    assert.isTrue(Option.isSome(project));
    if (Option.isSome(project)) assert.equal(project.value.title, "Project");
    const projects = yield* harness.listProjects();
    assert.deepEqual(projects, [
      { projectId: "project-1", workspaceRoot: "C:/repo", title: "Project" },
    ]);
  }).pipe(Effect.provide(T3HarnessLive.pipe(Layer.provide(Layer.succeed(T3Runtime, backend)))));
});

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
