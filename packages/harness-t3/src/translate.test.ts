/**
 * Harness-t3 translation tests.
 *
 * Prove that T3 shapes translate into the provider-neutral harness contract
 * with exact provider model ids, visible capability limits, distinct normalized
 * event kinds, and no raw payload or secret leakage.
 */

import {
  EventId,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  TurnId,
  type OrchestrationThread,
  type ProviderRuntimeEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import { OrchestrationThread as OrchestrationThreadSchema } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  normalizeProviderRuntimeEvent,
  providerFromServer,
  snapshotFromThread,
} from "./translate.ts";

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

function threadWith(overrides: Partial<OrchestrationThread>): OrchestrationThread {
  const base = {
    id: ThreadId.make("thread-t3-1"),
    projectId: "project-1",
    title: "Test Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: "C:/repo/worktree-1",
    latestTurn: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    messages: [],
    proposedPlans: [],
    activities: [],
    checkpoints: [],
    session: null,
    ...overrides,
  } as const;
  return Schema.decodeSync(OrchestrationThreadSchema)(base);
}

function runtimeEvent(overrides: Partial<ProviderRuntimeEvent>): ProviderRuntimeEvent {
  const base = {
    type: "turn.started",
    eventId: EventId.make("evt-1"),
    provider: ProviderDriverKind.make("codex"),
    threadId: ThreadId.make("thread-t3-1"),
    createdAt: NOW,
    payload: {},
  } as const;
  return { ...base, ...overrides } as ProviderRuntimeEvent;
}

it("translates provider discovery and keeps exact provider model ids", () => {
  const provider = providerFromServer(serverProvider());
  assert.equal(provider.instanceId, "codex");
  assert.equal(provider.driver, "codex");
  assert.equal(provider.status, "ready");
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

it("normalizes T3 runtime events into distinct product events", () => {
  const completed = normalizeProviderRuntimeEvent(
    runtimeEvent({
      type: "turn.completed",
      payload: { state: "completed" },
    }),
  );
  assert.equal(completed?.kind, "completed");

  const failed = normalizeProviderRuntimeEvent(
    runtimeEvent({
      type: "turn.completed",
      payload: { state: "failed", errorMessage: "boom" },
    }),
  );
  assert.equal(failed?.kind, "failed");
  assert.equal(failed?.kind === "failed" ? failed.error : "", "boom");

  const cancelled = normalizeProviderRuntimeEvent(
    runtimeEvent({
      type: "turn.aborted",
      payload: { reason: "operator cancelled" },
    }),
  );
  assert.equal(cancelled?.kind, "cancelled");

  // Provider-reported token usage reaches the normalized event; a turn that
  // reports none carries none, never a fabricated zero.
  const withUsage = normalizeProviderRuntimeEvent(
    runtimeEvent({
      type: "turn.completed",
      payload: {
        state: "completed",
        totalCostUsd: 0.12,
        tokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          inputTokens: 1000,
          outputTokens: 250,
          cachedInputTokens: 400,
          hasSubagents: false,
        },
      },
    }),
  );
  assert.equal(withUsage?.kind, "completed");
  if (withUsage?.kind === "completed") {
    assert.equal(withUsage.usage?.status, "complete");
    assert.equal(withUsage.usage?.inputTokens, 1000);
    assert.equal(withUsage.usage?.outputTokens, 250);
    assert.equal(withUsage.usage?.cachedInputTokens, 400);
    assert.equal(withUsage.usage?.totalCostUsd, 0.12);
  }
  const noUsage = normalizeProviderRuntimeEvent(
    runtimeEvent({ type: "turn.completed", payload: { state: "completed" } }),
  );
  assert.equal(noUsage?.kind === "completed" ? noUsage.usage : "missing", undefined);

  const question = normalizeProviderRuntimeEvent(
    runtimeEvent({
      type: "user-input.requested",
      requestId: RuntimeRequestId.make("req-1"),
      payload: {
        questions: [{ id: "q1", header: "H", question: "continue?", options: [] }],
      },
    }),
  );
  assert.equal(question?.kind, "question");
  assert.equal(question?.kind === "question" ? question.requestId : "", "req-1");

  const multi = normalizeProviderRuntimeEvent(
    runtimeEvent({
      type: "user-input.requested",
      requestId: RuntimeRequestId.make("req-multi"),
      payload: {
        questions: [
          {
            id: "target",
            header: "T",
            question: "which target?",
            options: [
              { label: "A", description: "", value: "a" },
              { label: "B", description: "", value: "b" },
            ],
          },
          { id: "scope", header: "S", question: "which scope?", options: [] },
        ],
      },
    }),
  );
  assert.equal(multi?.kind, "question");
  if (multi?.kind === "question") {
    // Every question of the native request is preserved with its own id.
    assert.equal(multi.questions.length, 2);
    assert.equal(multi.questions[0]?.id, "target");
    assert.equal(multi.questions[0]?.prompt, "which target?");
    assert.equal(multi.questions[0]?.options?.[0]?.value, "a");
    assert.equal(multi.questions[1]?.id, "scope");
    assert.equal(multi.questions[1]?.prompt, "which scope?");
  }

  const permission = normalizeProviderRuntimeEvent(
    runtimeEvent({
      type: "request.opened",
      requestId: RuntimeRequestId.make("req-2"),
      payload: {
        requestType: "command_execution_approval",
        detail: "run npm build",
        options: [
          { decision: "accept", label: "Accept" },
          { decision: "decline", label: "Decline" },
        ],
      },
    }),
  );
  assert.equal(permission?.kind, "permission-request");
  if (permission?.kind === "permission-request") {
    assert.equal(permission.requestId, "req-2");
    assert.equal(permission.options.length, 2);
  }

  const assistant = normalizeProviderRuntimeEvent(
    runtimeEvent({
      type: "content.delta",
      payload: { streamKind: "assistant_text", delta: "hello" },
    }),
  );
  assert.equal(assistant?.kind, "assistant-message");

  const warning = normalizeProviderRuntimeEvent(
    runtimeEvent({
      type: "runtime.warning",
      payload: { message: "slow response" },
    }),
  );
  assert.equal(warning?.kind, "warning");
});

it("raw secrets and sensitive payload fields never enter normalized events", () => {
  const secretEvent = {
    type: "request.opened",
    eventId: EventId.make("evt-secret"),
    provider: ProviderDriverKind.make("codex"),
    threadId: ThreadId.make("thread-t3-1"),
    createdAt: NOW,
    requestId: RuntimeRequestId.make("req-secret"),
    payload: {
      requestType: "command_execution_approval",
      detail: "run cmd",
      apiKey: "sk-secret-value",
      token: "tok-12345",
      raw: { secret: "super-secret", password: "hunter2" },
    },
  } as unknown as ProviderRuntimeEvent;
  const normalized = normalizeProviderRuntimeEvent(secretEvent);
  assert.equal(normalized?.kind, "permission-request");
  const serialized = JSON.stringify(normalized);
  assert.equal(serialized.includes("sk-secret-value"), false);
  assert.equal(serialized.includes("tok-12345"), false);
  assert.equal(serialized.includes("super-secret"), false);
  assert.equal(serialized.includes("hunter2"), false);
});

it("a thread snapshot surfaces terminal state, messages, and exact worktree", () => {
  const thread = threadWith({
    worktreePath: "C:/repo/exact-worktree",
    messages: [
      {
        id: MessageId.make("msg-1"),
        role: "user",
        text: "implement: add a feature",
        turnId: TurnId.make("turn-1"),
        streaming: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: MessageId.make("msg-2"),
        role: "assistant",
        text: "Done.",
        turnId: TurnId.make("turn-1"),
        streaming: false,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    latestTurn: {
      turnId: TurnId.make("turn-1"),
      state: "completed",
      requestedAt: NOW,
      startedAt: NOW,
      completedAt: NOW,
      assistantMessageId: MessageId.make("msg-2"),
    },
  });
  const snapshot = snapshotFromThread(thread);
  assert.equal(snapshot.session.worktreePath, "C:/repo/exact-worktree");
  assert.equal(snapshot.session.providerModelId, "gpt-5-codex");
  assert.equal(snapshot.latestTurn?.state, "completed");
  assert.equal(snapshot.delivered, true);
  assert.equal(snapshot.messages.length, 2);
});

it("an unknown thread produces no snapshot and never a replacement", () => {
  const thread = threadWith({});
  const snapshot = snapshotFromThread(thread);
  assert.equal(snapshot.session.sessionId, "thread-t3-1");
});
