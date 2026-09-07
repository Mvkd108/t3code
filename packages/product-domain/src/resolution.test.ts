import { describe, expect, it } from "vite-plus/test";
import * as Result from "effect/Result";

import type { ModelCatalogue } from "./modelSelection.ts";
import { resolveModelSelection } from "./resolution.ts";
import { serializeExecutionTarget, executionTargetsEqual } from "./executionTarget.ts";

const claude: ModelCatalogue[number] = {
  instanceId: "claudeAgent",
  driver: "claudeAgent",
  displayName: "Claude",
  enabled: true,
  installed: true,
  status: "ready",
  models: [
    {
      slug: "claude-fable-5-1",
      name: "Claude Fable 5.1",
      aliases: ["fable", "fable-5.1"],
      available: true,
    },
    { slug: "claude-opus-5", name: "Claude Opus 5", aliases: ["opus", "opus-5"], available: true },
    { slug: "claude-opus-4-5", name: "Claude Opus 4.5", available: false },
    {
      slug: "claude-sonnet-5",
      name: "Claude Sonnet 5",
      aliases: ["sonnet"],
      available: true,
      isDefault: true,
    },
  ],
};

const codex: ModelCatalogue[number] = {
  instanceId: "codex",
  driver: "codex",
  displayName: "Codex",
  enabled: true,
  installed: true,
  status: "ready",
  models: [
    { slug: "gpt-5.5", name: "GPT-5.5", aliases: ["astra"], available: true },
    { slug: "gpt-5.4-mini", name: "GPT-5.4 mini", aliases: ["terra"], available: true },
    { slug: "gpt-5.2", name: "GPT-5.2", available: false },
  ],
};

const codexWork: ModelCatalogue[number] = {
  instanceId: "codex_work",
  driver: "codex",
  displayName: "Codex Work",
  enabled: true,
  installed: true,
  status: "ready",
  models: [
    { slug: "gpt-5.4-mini", name: "GPT-5.4 mini", aliases: ["terra"], available: true },
    { slug: "gpt-5.3-codex", name: "GPT-5.3 Codex", aliases: ["luna"], available: true },
  ],
};

const catalogue: ModelCatalogue = [claude, codex, codexWork];

describe("model resolution", () => {
  it("resolves a current alias to the exact provider model", () => {
    const result = resolveModelSelection({ model: "fable" }, catalogue);
    expect(Result.isSuccess(result)).toBe(true);
    if (Result.isSuccess(result)) {
      expect(result.success.providerInstanceId).toBe("claudeAgent");
      expect(result.success.providerModelId).toBe("claude-fable-5-1");
      expect(result.success.displayModelName).toBe("Claude Fable 5.1");
    }
  });

  it("resolves a named provider plus alias", () => {
    const result = resolveModelSelection({ provider: "Codex", model: "astra" }, catalogue);
    expect(Result.isSuccess(result)).toBe(true);
    if (Result.isSuccess(result)) {
      expect(result.success.providerInstanceId).toBe("codex");
      expect(result.success.providerModelId).toBe("gpt-5.5");
    }
  });

  it("preserves the exact provider model identifier when the model is given exactly", () => {
    const result = resolveModelSelection(
      { provider: "claudeAgent", model: "claude-fable-5-1" },
      catalogue,
    );
    expect(Result.isSuccess(result)).toBe(true);
    if (Result.isSuccess(result)) {
      expect(result.success.providerModelId).toBe("claude-fable-5-1");
    }
  });

  it("treats a future model name as ordinary catalogue data and reports it unknown", () => {
    const result = resolveModelSelection({ model: "astra-9-super" }, catalogue);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result) && result.failure.kind === "unknown-model") {
      expect(result.failure.known).toContain("gpt-5.5");
      expect(result.failure.known).toContain("claude-fable-5-1");
    }
  });

  it("rejects an ambiguous alias across models", () => {
    const ambiguous = [...catalogue];
    const claudeWithLuna = {
      ...claude,
      models: [
        ...claude.models,
        { slug: "claude-luna-x", name: "Claude Luna X", aliases: ["luna"], available: true },
      ],
    };
    const result = resolveModelSelection({ model: "luna" }, [claudeWithLuna, codex, codexWork]);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result) && result.failure.kind === "ambiguous-alias") {
      expect(result.failure.candidates.length).toBeGreaterThan(1);
    }
  });

  it("blocks an unavailable model instead of substituting", () => {
    const result = resolveModelSelection({ model: "claude-opus-4-5" }, catalogue);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.kind).toBe("model-unavailable");
    }
  });

  it("never silently substitutes without an explicit fallback policy", () => {
    const result = resolveModelSelection({ model: "gpt-5.2" }, catalogue);
    expect(Result.isFailure(result)).toBe(true);
  });

  it("makes an approved fallback substitution visible", () => {
    const result = resolveModelSelection(
      { provider: "claudeAgent", model: "claude-opus-4-5" },
      catalogue,
      { allowUnavailableFallbackToDefault: true },
    );
    expect(Result.isSuccess(result)).toBe(true);
    if (Result.isSuccess(result)) {
      // The requested model was unavailable; the default (sonnet-5) is returned
      // and the caller is expected to display requested vs resolved.
      expect(result.success.providerModelId).toBe("claude-sonnet-5");
    }
  });

  it("reports a provider collision when an alias exists on multiple instances", () => {
    // `terra` exists on both codex and codex_work.
    const result = resolveModelSelection({ model: "terra" }, catalogue);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result) && result.failure.kind === "provider-collision") {
      expect(result.failure.candidates).toContain("codex");
      expect(result.failure.candidates).toContain("codex_work");
    }
  });

  it("reports an unknown provider", () => {
    const result = resolveModelSelection({ provider: "not-a-provider", model: "fable" }, catalogue);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.kind).toBe("unknown-provider");
    }
  });

  it("exact target serialization is stable and replays to an equal target", () => {
    const result = resolveModelSelection({ model: "opus" }, catalogue);
    expect(Result.isSuccess(result)).toBe(true);
    if (!Result.isSuccess(result)) throw new Error("expected resolution");
    const serialized = serializeExecutionTarget(result.success);
    const replayed = JSON.parse(serialized) as typeof result.success;
    expect(serializeExecutionTarget(replayed)).toBe(serialized);
    expect(executionTargetsEqual(result.success, replayed)).toBe(true);
  });

  it("a catalogue change after approval does not mutate the approved target", () => {
    const result = resolveModelSelection({ model: "fable" }, catalogue);
    expect(Result.isSuccess(result)).toBe(true);
    if (!Result.isSuccess(result)) throw new Error("expected resolution");
    const approved = serializeExecutionTarget(result.success);

    // The catalogue changes after approval: alias renamed, model marked
    // unavailable, new future models added.
    const changed: ModelCatalogue = [
      {
        ...claude,
        models: [
          { slug: "claude-fable-5-1", name: "Claude Fable 5.1", available: false },
          { slug: "claude-opus-5", name: "Claude Opus 5", aliases: ["opus"], available: true },
        ],
      },
      {
        ...codex,
        models: [
          ...codex.models,
          { slug: "gpt-6", name: "GPT-6", aliases: ["nova"], available: true },
        ],
      },
    ];
    const reResolved = resolveModelSelection({ model: "nova" }, changed);
    expect(Result.isSuccess(reResolved)).toBe(true);
    if (Result.isSuccess(reResolved)) {
      expect(serializeExecutionTarget(reResolved.success)).not.toBe(approved);
    }
    // The approved target still serializes to exactly what was approved.
    expect(serializeExecutionTarget(result.success)).toBe(approved);
  });
});
