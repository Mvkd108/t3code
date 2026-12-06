/** Opt-in live Codex gates over V2. Requires an isolated authenticated T3_REAL_CODEX_HOME. */
import { CommandId, MessageId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  makeRealCodexProductHarness,
  type RealCodexProductHarness,
} from "./RealCodexProductHarness.integration.ts";

const ENABLED = process.env.T3_REAL_CODEX === "1";
const MODEL = process.env.T3_REAL_CODEX_MODEL ?? "gpt-5.5";
const INSTANCE = ProviderInstanceId.make("codex");

function seedThread(harness: RealCodexProductHarness, threadId: ThreadId, model: string) {
  const projectId = ProjectId.make(`project:${threadId}`);
  return Effect.gen(function* () {
    yield* harness.seedProject(projectId, { instanceId: INSTANCE, model });
    yield* harness.engine.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "server",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId,
      title: "Real Codex turn",
      modelSelection: { instanceId: INSTANCE, model },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: harness.workspaceDir,
    });
    yield* harness.engine.dispatch({
      type: "message.dispatch",
      createdBy: "user",
      creationSource: "server",
      commandId: CommandId.make(`send:${threadId}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}`),
      text: "Reply with exactly REAL_CODEX_OK. Use no tools.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
    });
  });
}

function run(model: string, expected: "completed" | "failed") {
  return Effect.acquireUseRelease(
    makeRealCodexProductHarness,
    (harness) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(`real:${expected}`);
        yield* seedThread(harness, threadId, model);
        // The persisted stream includes committed history and tail, closing the subscribe-after-completion race.
        yield* harness.engine.streamStoredEventsFrom({ threadId, eventType: "run.updated" }).pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "run.updated" &&
              ["completed", "failed", "interrupted", "cancelled"].includes(
                stored.event.payload.status,
              ),
          ),
          Stream.runHead,
          Effect.timeout("180 seconds"),
        );
        const projection = yield* harness.engine.getThreadProjection(threadId);
        assert.equal(projection.runs.at(-1)?.status, expected);
        if (expected === "completed") {
          assert.equal(
            projection.messages.some(
              (message) => message.role === "assistant" && message.text.includes("REAL_CODEX_OK"),
            ),
            true,
          );
          assert.equal(projection.providerTurns.at(-1)?.providerTerminalObserved, true);
        } else {
          assert.equal(
            projection.turnItems.some((item) => item.type === "error"),
            true,
          );
        }
        process.stdout.write(
          `REAL_CODEX_V2 ${JSON.stringify({ model, expected, runStatus: projection.runs.at(-1)?.status })}\n`,
        );
      }),
    (harness) => harness.dispose,
  ).pipe(Effect.provide(NodeServices.layer));
}

it.live.skipIf(!ENABLED)("a real Codex turn on an account-supported model settles", () =>
  run(MODEL, "completed"),
);
it.live.skipIf(!ENABLED)("a rejected native model is recorded as a scoped failed run", () =>
  run(process.env.T3_REAL_CODEX_REJECTED_MODEL ?? "invalid-product-gate-model", "failed"),
);
