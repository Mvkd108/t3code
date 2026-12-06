/** Deterministic native V2/Codex protocol replay, never a live-provider claim. */
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as DateTime from "effect/DateTime";
import { CommandId, EventId, type ProjectId, type ModelSelection } from "@t3tools/contracts";
import { EventSinkV2 } from "../src/orchestration-v2/EventSink.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import {
  materializeReplayTranscriptWorkspace,
  readProviderReplayTranscript,
} from "@t3tools/provider-testing/replayTranscript";
import { CodexOrchestratorReplayHarness } from "../src/orchestration-v2/Adapters/CodexAdapterV2.testkit.ts";
import { layerWithRegistry } from "../src/orchestration-v2/testkit/ProviderReplayHarness.ts";
import { SIMPLE_PROMPT } from "../src/orchestration-v2/testkit/fixtures/shared.ts";
import { layerFromPath } from "../src/persistence/Sqlite.ts";

export const FIXTURE_MODEL = "gpt-6-luna";

export const seedProductProject = Effect.fn("seedProductProject")(function* (
  projectId: ProjectId,
  workspaceRoot: string,
  modelSelection: ModelSelection,
  at: string,
) {
  const sink = yield* EventSinkV2;
  const commandId = CommandId.make(`project-create:${projectId}`);
  return yield* sink.commitProjectCommand({
    commandId,
    projectId,
    commandType: "project.create",
    acceptedAt: DateTime.makeUnsafe(at),
    event: {
      eventId: EventId.make(`project-created:${projectId}`),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: at,
      commandId,
      causationEventId: null,
      correlationId: commandId,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: "Product integration project",
        workspaceRoot,
        defaultModelSelection: modelSelection,
        scripts: [],
        createdAt: at,
        updatedAt: at,
      },
    },
  });
});

export const makeProductOrchestrationHarness = Effect.fn("makeProductOrchestrationHarness")(
  function* (name: string, prompt: string) {
    const workspaceDir = yield* checkpointWorkspace(name);
    const dbPath = `${workspaceDir}/.git/product.sqlite`;
    const recorded = yield* readProviderReplayTranscript(
      new URL(
        "../src/orchestration-v2/testkit/fixtures/simple/codex_transcript.ndjson",
        import.meta.url,
      ),
    );
    const transcript = yield* CodexOrchestratorReplayHarness.decodeTranscript(
      materializeReplayTranscriptWorkspace(
        {
          ...recorded,
          entries: recorded.entries.map((entry) => {
            if (entry.type !== "expect_outbound" || entry.label !== "turn/start") return entry;
            // Only the requested text and approved sandbox change; native protocol frames remain recorded.
            const frame: unknown = JSON.parse(
              JSON.stringify(entry.frame, (key, value: unknown) => {
                if (key === "text" && value === SIMPLE_PROMPT) return prompt;
                if (key === "approvalPolicy") return "untrusted";
                if (key === "sandboxPolicy") return { type: "readOnly" };
                return value;
              }),
            );
            return { ...entry, frame };
          }),
        },
        workspaceDir,
      ),
    );
    const databaseLayer = layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer));
    const runtime = layerWithRegistry(
      { name, runtimePolicyOverride: { cwd: workspaceDir } },
      CodexOrchestratorReplayHarness.makeProviderAdapterRegistryLayer(transcript),
      { databaseLayer },
    );
    const layer = Layer.merge(runtime, ProjectStore.layer.pipe(Layer.provide(databaseLayer)));
    return { workspaceDir, dbPath, layer };
  },
  Effect.provide(NodeServices.layer),
);
