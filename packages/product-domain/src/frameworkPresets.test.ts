/**
 * Framework presets: the affordability tiers.
 *
 * The load-bearing check is that the manual-parity preset does not add a model
 * call the operator did not choose — no reviewer stage, no retries — while the
 * richer presets declare their reviewer and writers explicitly.
 */

import { assert, it } from "@effect/vitest";

import * as Domain from "./index.ts";

const CATALOGUE: Domain.ModelCatalogue = [
  {
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    installed: true,
    status: "ready",
    capabilities: ["reasoning", "session-resume"],
    models: [
      { slug: "gpt-5.6-sol", name: "GPT-5.6 Sol", available: true },
      { slug: "gpt-5.4-mini", name: "GPT-5.4 Mini", available: true },
      { slug: "gpt-5.3-codex", name: "GPT-5.3 Codex", available: true },
    ],
  },
  {
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    installed: true,
    status: "ready",
    capabilities: ["reasoning", "session-resume"],
    models: [
      { slug: "claude-opus-5", name: "Claude Opus 5", available: true },
      { slug: "claude-sonnet-5", name: "Claude Sonnet 5", available: true },
    ],
  },
];

const NOW = "2026-09-25T00:00:00.000Z";

const exact = (providerInstanceId: string, providerModelId: string) =>
  ({ kind: "exact", providerInstanceId, providerModelId }) as const;

function build(framework: Domain.FrameworkDefinition) {
  const result = Domain.buildFrameworkPlan({
    framework,
    catalogue: CATALOGUE,
    objective: "add a small feature",
    planId: "plan-preset",
    projectId: "project-1",
    createdAt: NOW,
  });
  if (!result.ok) throw new Error(`expected a plan, got ${result.error.kind}`);
  return result.plan;
}

it("manual parity dispatches one implementer and no reviewer step", () => {
  const preset = Domain.manualParityPreset({
    frameworkId: "manual-parity",
    version: 1,
    createdAt: NOW,
    selectors: {
      prompter: exact("codex", "gpt-5.6-sol"),
      implementer: exact("codex", "gpt-5.3-codex"),
    },
  });
  assert.equal(preset.expectedModelCalls, 1);
  assert.equal(preset.definition.policy.retryLimit, 0);

  const plan = build(preset.definition);
  assert.equal(plan.steps.length, 1);
  assert.equal(preset.expectedModelCalls, plan.steps.length);
  assert.equal(plan.steps[0]?.id, "impl-0");
  assert.equal(
    plan.steps.some((step) => step.roles.includes("reviewer")),
    false,
  );
  // The implementer is the exact chosen model — never substituted.
  assert.equal(plan.steps[0]?.target.providerInstanceId, "codex");
  assert.equal(plan.steps[0]?.target.providerModelId, "gpt-5.3-codex");
});

it("manual parity two-call builds a prompt step the implementer depends on", () => {
  const preset = Domain.manualParityTwoCallPreset({
    frameworkId: "framework-parity",
    version: 1,
    createdAt: NOW,
    selectors: {
      prompter: exact("codex", "gpt-5.6-sol"),
      implementer: exact("codex", "gpt-5.3-codex"),
      efforts: { prompter: "high" },
    },
  });
  assert.equal(preset.expectedModelCalls, 2);
  // Manual parity is exactly one prompter call and one implementer call: no
  // reviewer stage and no retries.
  assert.equal(preset.definition.policy.retryLimit, 0);
  assert.equal(
    preset.definition.stages.some((stage) => stage.role === "reviewer"),
    false,
  );
  const plan = build(preset.definition);
  assert.equal(plan.steps.length, 2);
  assert.equal(
    plan.steps.some((step) => step.roles.includes("reviewer")),
    false,
  );
  const prompt = plan.steps.find((step) => step.id === "prompt");
  assert.ok(prompt);
  assert.deepEqual(prompt.roles, ["prompt-creator"]);
  assert.equal(prompt.target.reasoning, "high");
  assert.equal(prompt.target.worktreePolicy.mode, "project-workspace");
  const impl = plan.steps.find((step) => step.id === "impl-0");
  assert.deepEqual(impl?.dependencies, ["prompt"]);
  // Direct implementation stays one dispatched call with no prompt step.
  const direct = Domain.manualParityPreset({
    frameworkId: "framework-direct",
    version: 1,
    createdAt: NOW,
    selectors: {
      prompter: exact("codex", "gpt-5.6-sol"),
      implementer: exact("codex", "gpt-5.3-codex"),
    },
  });
  assert.equal(direct.expectedModelCalls, 1);
  assert.equal(
    build(direct.definition).steps.some((step) => step.id === "prompt"),
    false,
  );
});

it("balanced adds a dependent reviewer for two dispatched calls", () => {
  const preset = Domain.balancedPreset({
    frameworkId: "balanced",
    version: 1,
    createdAt: NOW,
    selectors: {
      prompter: exact("codex", "gpt-5.6-sol"),
      implementer: exact("codex", "gpt-5.3-codex"),
      reviewer: exact("claudeAgent", "claude-opus-5"),
    },
  });
  assert.equal(preset.expectedModelCalls, 2);
  const plan = build(preset.definition);
  assert.equal(plan.steps.length, 2);
  assert.equal(preset.expectedModelCalls, plan.steps.length);
  const review = plan.steps.find((step) => step.id === "review");
  assert.ok(review);
  assert.deepEqual(review.dependencies, ["impl-0"]);
  assert.equal(review.target.providerInstanceId, "claudeAgent");
});

it("full review runs two isolated writers plus a dependent reviewer", () => {
  const preset = Domain.fullReviewPreset({
    frameworkId: "full-review",
    version: 1,
    createdAt: NOW,
    selectors: {
      prompter: exact("codex", "gpt-5.6-sol"),
      implementer: exact("codex", "gpt-5.3-codex"),
      secondaryImplementer: exact("claudeAgent", "claude-sonnet-5"),
      reviewer: exact("claudeAgent", "claude-opus-5"),
    },
  });
  assert.equal(preset.expectedModelCalls, 3);
  const plan = build(preset.definition);
  assert.equal(plan.steps.length, 3);
  assert.equal(preset.expectedModelCalls, plan.steps.length);
  assert.equal(
    plan.steps
      .filter((step) => step.roles.includes("implementer"))
      .every((step) => step.target.worktreePolicy.mode === "create-isolated"),
    true,
  );
  const review = plan.steps.find((step) => step.id === "review");
  assert.ok(review);
  assert.deepEqual(review.dependencies, ["impl-0", "impl-1"]);
});

it("preset efforts are pinned into the plan's execution target", () => {
  const preset = Domain.manualParityPreset({
    frameworkId: "framework-effort",
    version: 1,
    createdAt: NOW,
    selectors: {
      prompter: exact("codex", "gpt-5.6-sol"),
      implementer: exact("codex", "gpt-5.3-codex"),
      efforts: { prompter: "high", implementer: "low" },
    },
  });
  assert.equal(preset.definition.roles.prompter.effort, "high");
  assert.equal(preset.definition.roles.implementers[0]?.effort, "low");
  const plan = build(preset.definition);
  assert.equal(plan.steps[0]?.target.reasoning, "low");
  assert.equal(preset.expectedModelCalls, 1);
});

it("instantiateFrameworkPreset dispatches on the preset id", () => {
  const manual = Domain.instantiateFrameworkPreset({
    presetId: "manual-parity",
    frameworkId: "framework-m",
    version: 3,
    createdAt: NOW,
    selectors: {
      prompter: exact("codex", "gpt-5.6-sol"),
      implementer: exact("codex", "gpt-5.3-codex"),
    },
  });
  assert.equal(manual.presetId, "manual-parity");
  assert.equal(manual.definition.version, 3);
  assert.equal(manual.expectedModelCalls, 1);
});

it("preset definitions are stable and distinct", () => {
  const selectors = {
    prompter: exact("codex", "gpt-5.6-sol"),
    implementer: exact("codex", "gpt-5.3-codex"),
    reviewer: exact("claudeAgent", "claude-opus-5"),
  };
  const manual = Domain.manualParityPreset({
    frameworkId: "manual-parity",
    version: 1,
    createdAt: NOW,
    selectors,
  });
  const balanced = Domain.balancedPreset({
    frameworkId: "balanced",
    version: 1,
    createdAt: NOW,
    selectors,
  });
  assert.equal(
    Domain.frameworkFingerprint(manual.definition),
    Domain.frameworkFingerprint(manual.definition),
  );
  assert.notEqual(
    Domain.frameworkFingerprint(manual.definition),
    Domain.frameworkFingerprint(balanced.definition),
  );
});
