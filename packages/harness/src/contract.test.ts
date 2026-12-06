import { assert, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";

import {
  type NormalizedEvent,
  makeFakeHarness,
  makeFakeHarnessState,
  modelExistsInCatalogue,
  summarizeRunUsage,
} from "./index.ts";

const catalogue = [
  {
    instanceId: "fictional-orbit",
    driver: "orbit",
    displayName: "Orbit",
    enabled: true,
    installed: true,
    status: "ready" as const,
    capabilities: ["reasoning", "session-resume"],
    models: [
      {
        slug: "orbit-nova-9",
        name: "Nova 9",
        aliases: ["astra"],
        available: true,
        supportedReasoningSettings: ["minimal", "high"],
        capabilities: ["reasoning"],
      },
    ],
  },
];

it("exposes distinct event kinds for question, permission, completion, failure, cancellation", () => {
  const kinds = new Set<NormalizedEvent["kind"]>([
    "session-created",
    "message-accepted",
    "activity",
    "assistant-message",
    "tool-activity",
    "question",
    "permission-request",
    "warning",
    "failed",
    "cancelled",
    "completed",
  ]);
  for (const kind of kinds) {
    assert.equal(kinds.has(kind), true);
  }
  assert.equal(kinds.size, 11);
});

it("an arbitrary fictional provider and future model resolve without core changes", () => {
  const found = modelExistsInCatalogue(catalogue, {
    providerInstanceId: "fictional-orbit",
    providerModelId: "orbit-nova-9",
  });
  assert.equal(Option.isSome(found), true);
  assert.equal(Option.getOrThrow(found).slug, "orbit-nova-9");
});

it("exact provider model ids are distinct from display aliases", () => {
  const model = modelExistsInCatalogue(catalogue, {
    providerInstanceId: "fictional-orbit",
    providerModelId: "astra",
  });
  assert.equal(Option.isNone(model), true);
});

it.effect("the fake harness streams the scripted normalized events and records calls", () =>
  Effect.gen(function* () {
    const state = makeFakeHarnessState({
      catalogue,
      projects: new Map([["p1", { projectId: "p1", workspaceRoot: "C:/repo" }]]),
      queuedEvents: [
        {
          kind: "assistant-message",
          id: "ev-1",
          at: "2026-09-11T00:00:00.000Z",
          sessionId: "fake-session-1",
          text: "done",
        },
      ],
    });
    const harness = makeFakeHarness(state);
    const session = yield* harness.createSession({
      model: { providerInstanceId: "fictional-orbit", providerModelId: "orbit-nova-9" },
      projectId: "p1",
      worktreePath: "C:/repo/wt",
    });
    yield* harness.sendMessage({
      sessionId: session.sessionId,
      message: "implement",
      operationId: "op-1",
    });
    const events = yield* harness.streamEvents(session.sessionId).pipe(Stream.runCollect);
    assert.equal(Array.from(events).length, 1);
    assert.equal(Array.from(events)[0]!.kind, "assistant-message");
    assert.equal(state.calls.sendMessage.length, 1);
    assert.equal(state.calls.sendMessage[0]!.message, "implement");
  }),
);

it("summarizeRunUsage sums terminal-event usage and is honest about partial data", () => {
  const events: ReadonlyArray<NormalizedEvent> = [
    {
      kind: "completed",
      id: "ev-1",
      at: "2026-09-27T00:00:00.000Z",
      sessionId: "s1",
      usage: {
        status: "complete",
        inputTokens: 100,
        outputTokens: 20,
        cachedInputTokens: 40,
        totalCostUsd: 0.01,
      },
    },
    {
      kind: "cancelled",
      id: "ev-2",
      at: "2026-09-27T00:00:01.000Z",
      sessionId: "s1",
      usage: { status: "partial", inputTokens: 50, outputTokens: 5 },
    },
  ];
  const totals = summarizeRunUsage(events);
  assert.equal(totals?.inputTokens, 150);
  assert.equal(totals?.outputTokens, 25);
  assert.equal(totals?.cachedInputTokens, 40);
  assert.equal(totals?.totalCostUsd, 0.01);
  // An explicitly partial receipt makes the whole total partial, never exact.
  assert.equal(totals?.status, "partial");

  // No usage anywhere yields undefined, not a zeroed total.
  assert.equal(
    summarizeRunUsage([
      { kind: "completed", id: "ev-3", at: "2026-09-27T00:00:02.000Z", sessionId: "s1" },
    ]),
    undefined,
  );
});

it("complete subscription token usage does not require a dollar estimate", () => {
  const event: NormalizedEvent = {
    kind: "completed",
    id: "subscription",
    at: "2026-10-03T00:00:00.000Z",
    sessionId: "s1",
    usage: { status: "complete", inputTokens: 100, outputTokens: 20 },
  };
  assert.equal(summarizeRunUsage([event])?.status, "complete");
  assert.equal(summarizeRunUsage([event])?.totalCostUsd, undefined);
  assert.equal(
    summarizeRunUsage([{ ...event, usage: { ...event.usage!, hasSubagents: true } }])?.status,
    "partial",
  );
  assert.equal(
    summarizeRunUsage([{ ...event, usage: { status: "complete", inputTokens: 100 } }])?.status,
    "partial",
  );
});

it("counts failed-turn usage and marks mixed known and unknown totals partial", () => {
  const failed: NormalizedEvent = {
    kind: "failed",
    id: "failed-spend",
    at: "2026-10-01T00:00:00.000Z",
    sessionId: "session",
    error: "provider failed after doing work",
    usage: { status: "complete", inputTokens: 10, outputTokens: 2, totalCostUsd: 0.5 },
  };
  const totals = summarizeRunUsage([
    failed,
    { kind: "completed", id: "unknown", at: failed.at, sessionId: "other" },
  ]);
  assert.equal(totals?.inputTokens, 10);
  assert.equal(totals?.totalCostUsd, 0.5);
  assert.equal(totals?.status, "partial");
});
