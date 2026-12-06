/**
 * Harness-t3 translation tests.
 *
 * Prove that T3 shapes translate into the provider-neutral harness contract
 * with exact provider model ids, visible capability limits, distinct normalized
 * event kinds, and no raw payload or secret leakage.
 */

import {
  EventId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { AT, message, projection, run } from "./testing.ts";
import { assert, it } from "@effect/vitest";

import { normalizeDomainEvent, providerFromServer, snapshotFromThread } from "./translate.ts";

it("V2 provider terminal updates are wakeups, never trusted terminal or usage receipts", () => {
  const turn = projection({ runs: [run("current", "completed")] }).providerTurns[0]!;
  const event = normalizeDomainEvent({
    type: "provider-turn.updated",
    id: EventId.make("provider-completed"),
    threadId: ThreadId.make("session"),
    occurredAt: AT,
    payload: {
      ...turn,
      totalCostUsd: 0.12,
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 10,
        outputTokens: 2,
        hasSubagents: false,
      },
    },
  });
  assert.deepEqual(event, {
    kind: "activity",
    id: "provider-completed",
    sessionId: "session",
    at: "2026-10-03T00:00:00.000Z",
    tone: "info",
    summary: "provider-turn.updated",
  });
});

it("V2 assistant updates preserve their visible text and thread identity", () => {
  const event = normalizeDomainEvent({
    type: "message.updated",
    id: EventId.make("assistant-updated"),
    threadId: ThreadId.make("session"),
    occurredAt: AT,
    payload: { ...message("assistant", "current-run", "Done."), role: "assistant" },
  });
  assert.deepEqual(event, {
    kind: "assistant-message",
    id: "assistant-updated",
    sessionId: "session",
    at: "2026-10-03T00:00:00.000Z",
    text: "Done.",
  });
});

const NOW = "2026-09-11T00:00:00.000Z";

function serverProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    status: "ready",
    version: null,
    auth: { status: "authenticated" },
    checkedAt: NOW,
    models: [
      {
        slug: "gpt-5-codex",
        name: "GPT-5 Codex",
        aliases: ["terra"],
        isCustom: false,
        isDefault: true,
        capabilities: {
          optionDescriptors: [
            {
              type: "select",
              id: "reasoningEffort",
              label: "Reasoning",
              options: [
                { id: "minimal", label: "Minimal" },
                { id: "high", label: "High", isDefault: true },
              ],
            },
          ],
        },
      },
      {
        slug: "gpt-5.4-mini",
        name: "GPT-5.4 Mini",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

it("translates provider discovery and keeps exact provider model ids", () => {
  const provider = providerFromServer(serverProvider({ version: "0.153.4" }));
  assert.equal(provider.instanceId, "codex");
  assert.equal(provider.driver, "codex");
  assert.equal(provider.status, "ready");
  assert.equal(provider.version, "0.153.4");
  assert.equal(providerFromServer(serverProvider()).version, undefined);
  assert.equal(provider.models[0]!.slug, "gpt-5-codex");
  // Aliases are product data; the exact id is provider truth.
  assert.deepEqual(provider.models[0]!.aliases, ["terra"]);
  assert.deepEqual(provider.models[0]!.supportedReasoningSettings, ["minimal", "high"]);
  assert.deepEqual(provider.models[0]!.capabilities, ["reasoning"]);

  // The model without reasoning options has no reasoning capability.
  assert.equal(provider.models[1]!.capabilities, undefined);
});

it("an unavailable provider remains visibly unavailable and unsupported", () => {
  const provider = providerFromServer(
    serverProvider({
      availability: "unavailable",
      unavailableReason: "missing driver",
      installed: false,
      enabled: false,
      status: "error",
    }),
  );
  assert.equal(provider.status, "unknown");
  assert.equal(provider.detail, "missing driver");
  assert.equal(provider.enabled, false);
  assert.deepEqual(provider.capabilities, []);
  assert.equal(provider.models[0]!.available, false);
});

it("a thread snapshot surfaces terminal state, messages, and exact worktree", () => {
  const base = projection({
    runs: [run("current", "completed")],
    messages: [
      message("current", "current-run"),
      { ...message("assistant", "current-run", "Done."), role: "assistant" },
    ],
  });
  const thread = {
    ...base,
    thread: {
      ...base.thread,
      worktreePath: "C:/repo/exact-worktree",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
    },
  };
  const snapshot = snapshotFromThread(thread, "current", true);
  assert.equal(snapshot.session.worktreePath, "C:/repo/exact-worktree");
  assert.equal(snapshot.session.providerModelId, "gpt-5-codex");
  assert.equal(snapshot.latestTurn?.state, "completed");
  assert.equal(snapshot.delivered, true);
  assert.equal(snapshot.messages.length, 2);
});
it("an inspected thread keeps its own identity and never becomes a replacement", () => {
  const snapshot = snapshotFromThread(projection());
  assert.equal(snapshot.session.sessionId, "session");
  assert.equal(snapshot.session.state, "created");
});
it("recovers only the exact operation's persisted provider usage and cost after stop proof", () => {
  const base = projection({
    runs: [run("old", "completed"), run("current", "completed", 2)],
    messages: [message("old", "old-run"), message("current", "current-run")],
  });
  const thread = {
    ...base,
    providerTurns: base.providerTurns.map((turn) => ({
      ...turn,
      totalCostUsd: 0.1,
      turnTokenUsage: {
        usageScope: "main_agent" as const,
        usageStatus: "complete" as const,
        inputTokens: turn.runAttemptId === "current-attempt" ? 10 : 999,
        outputTokens: 2,
        hasSubagents: false,
      },
    })),
  };
  assert.equal(snapshotFromThread(thread, "current", true).latestTurn?.usage?.inputTokens, 10);
  assert.equal(snapshotFromThread(thread, "current", true).latestTurn?.usage?.totalCostUsd, 0.1);
  assert.equal(snapshotFromThread(thread, "current", false).latestTurn, undefined);
  assert.equal(
    snapshotFromThread(
      {
        ...thread,
        providerTurns: thread.providerTurns.map((turn) =>
          turn.runAttemptId === "current-attempt"
            ? { ...turn, turnTokenUsage: undefined, totalCostUsd: undefined }
            : turn,
        ),
      },
      "current",
      true,
    ).latestTurn?.usage,
    undefined,
  );
});
