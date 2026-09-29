/**
 * Real Codex provider turn — gated, opt-in.
 *
 * Unlike the scripted vertical slice, this drives the real `codex app-server`
 * through the orchestration engine, so it only runs on a machine with Codex
 * installed and authenticated. It is skipped unless `T3_REAL_CODEX=1`.
 *
 * It proves the two Task 1 requirements with the real provider:
 *   1. a real turn on an account-supported model reaches a terminal outcome;
 *   2. a real turn on a model the account rejects is recorded as a terminal
 *      error instead of leaving the run silently running.
 *
 * The harness bridge that turns that recorded error into a normalized `failed`
 * event (and the run terminalization it drives) is unit-tested separately in
 * `packages/harness-t3/src/streamEvents.test.ts`.
 *
 * Run Codex with `T3CODE_CODEX_LAUNCH_ARGS="--config service_tier=fast
 * --config model=gpt-5.5"` so the operator's invalid `service_tier` and the
 * unentitled configured model do not mask the turn.
 */

// @effect-diagnostics preferSchemaOverJson:off
import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
  defaultInstanceIdForDriver,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";

import {
  makeOrchestrationIntegrationHarness,
  type OrchestrationIntegrationHarness,
} from "./OrchestrationEngineHarness.integration.ts";

const ENABLED = process.env.T3_REAL_CODEX === "1";
const MODEL = process.env.T3_REAL_CODEX_MODEL ?? "gpt-5.5";
const CODEX = ProviderDriverKind.make("codex");
const NOW = "2026-09-27T00:00:00.000Z";

const withRealCodex = <A, E>(
  use: (harness: OrchestrationIntegrationHarness) => Effect.Effect<A, E>,
) =>
  Effect.acquireUseRelease(
    makeOrchestrationIntegrationHarness({ provider: CODEX, realCodex: true }),
    use,
    (harness) => harness.dispose,
  ).pipe(Effect.provide(NodeServices.layer));

function seedThread(
  harness: OrchestrationIntegrationHarness,
  ids: { readonly projectId: ProjectId; readonly threadId: ThreadId; readonly model: string },
) {
  const instanceId = defaultInstanceIdForDriver(CODEX);
  return Effect.gen(function* () {
    yield* harness.engine.dispatch({
      type: "project.create",
      commandId: CommandId.make(`cmd-project-${ids.threadId}`),
      projectId: ids.projectId,
      title: "Real Codex",
      workspaceRoot: harness.workspaceDir,
      defaultModelSelection: { instanceId, model: ids.model },
      createdAt: NOW,
    });
    yield* harness.engine.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`cmd-thread-${ids.threadId}`),
      threadId: ids.threadId,
      projectId: ids.projectId,
      title: "Real Codex turn",
      modelSelection: { instanceId, model: ids.model },
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "approval-required",
      branch: null,
      worktreePath: harness.workspaceDir,
      createdAt: NOW,
    });
    yield* harness.engine.dispatch({
      type: "thread.turn.start",
      commandId: CommandId.make(`cmd-turn-${ids.threadId}`),
      threadId: ids.threadId,
      message: {
        messageId: MessageId.make(`msg-${ids.threadId}`),
        role: "user",
        text: "Reply with exactly the single word PONG. Use no tools and change no files.",
        attachments: [],
      },
      modelSelection: { instanceId, model: ids.model },
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "approval-required",
      createdAt: NOW,
    });
  });
}

const successTest = () =>
  withRealCodex((harness) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-real-codex");
      yield* seedThread(harness, {
        projectId: ProjectId.make("project-real-codex"),
        threadId,
        model: MODEL,
      });
      const thread = yield* harness.waitForThread(
        threadId,
        (entry) =>
          entry.session?.status === "error" ||
          (entry.latestTurn !== null &&
            entry.latestTurn !== undefined &&
            entry.latestTurn.state !== "running"),
        180_000,
      );
      process.stdout.write(
        `REAL_CODEX_SUCCESS ${JSON.stringify({
          model: MODEL,
          sessionStatus: thread.session?.status ?? null,
          turnState: thread.latestTurn?.state ?? null,
          assistantMessages: thread.messages.filter((message) => message.role === "assistant")
            .length,
          lastError: thread.session?.lastError ?? null,
        })}\n`,
      );
      assert.equal(thread.session?.status, "ready");
      assert.equal(
        thread.messages.some((message) => message.role === "assistant"),
        true,
      );
    }),
  );

const rejectedTest = () =>
  withRealCodex((harness) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-real-codex-rejected");
      yield* seedThread(harness, {
        projectId: ProjectId.make("project-real-codex-rejected"),
        threadId,
        model: "gpt-6-sol",
      });
      const thread = yield* harness.waitForThread(
        threadId,
        (entry) => entry.session?.status === "error",
        120_000,
      );
      process.stdout.write(
        `REAL_CODEX_REJECTED ${JSON.stringify({
          model: "gpt-6-sol",
          sessionStatus: thread.session?.status ?? null,
          lastError: thread.session?.lastError ?? null,
        })}\n`,
      );
      assert.equal(thread.session?.status, "error");
    }),
  );

if (ENABLED) {
  it.live("a real Codex turn on an account-supported model settles", successTest);
  it.live("a real Codex turn on an unentitled model is recorded as an error", rejectedTest);
} else {
  it.skip("real Codex turns (set T3_REAL_CODEX=1)");
}
