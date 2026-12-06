// @effect-diagnostics nodeBuiltinImport:off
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
      { slug: "gpt-5.6-sol", name: "GPT-5.6 Sol", aliases: ["sol"], available: true },
      { slug: "gpt-5.4-mini", name: "GPT-5.4 Mini", available: true },
      { slug: "gpt-5.3-codex", name: "GPT-5.3 Codex", aliases: ["terra"], available: true },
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
      { slug: "claude-opus-5", name: "Claude Opus 5", aliases: ["opus"], available: true },
      { slug: "claude-sonnet-5", name: "Claude Sonnet 5", aliases: ["sonnet"], available: true },
      { slug: "claude-luna-4", name: "Claude Luna 4", aliases: ["luna"], available: true },
    ],
  },
];

const NOW = "2026-09-11T00:00:00.000Z";

function framework(
  frameworkId: string,
  version: number,
  implementerModel: string,
  reviewerModel: string,
): Domain.FrameworkDefinition {
  return {
    frameworkId,
    version,
    name: frameworkId,
    roles: {
      planner: {
        selector: { kind: "exact", providerInstanceId: "codex", providerModelId: "gpt-5.6-sol" },
        alias: "Sol",
      },
      prompter: {
        selector: { kind: "exact", providerInstanceId: "codex", providerModelId: "gpt-5.4-mini" },
      },
      implementers: [
        {
          selector: {
            kind: "exact",
            providerInstanceId: "codex",
            providerModelId: implementerModel,
          },
        },
      ],
      reviewer: {
        selector: {
          kind: "exact",
          providerInstanceId: "claudeAgent",
          providerModelId: reviewerModel,
        },
      },
    },
    stages: [
      { role: "planner" },
      { role: "prompter" },
      { role: "implementer", count: 1 },
      { role: "reviewer", dependencies: ["impl-0"] },
    ],
    worktreeStrategy: "isolated-per-writer",
    policy: {
      requiredPermissions: ["worktree-write"],
      approvalGates: ["worktree-write"],
      trustedChecks: ["git-status"],
      retryLimit: 0,
      timeoutMs: 120_000,
      questionRouting: {
        implementerToRoles: [],
        escalateToOperator: ["scope"],
      },
      correctionRouting: "same-worktree",
      fallback: { allowUnavailableFallbackToDefault: false },
    },
    createdAt: NOW,
  };
}

it("two frameworks with different implementer and reviewer selections both build plans", () => {
  const terra = Domain.buildFrameworkPlan({
    framework: framework("framework-a", 1, "gpt-5.3-codex", "claude-opus-5"),
    catalogue: CATALOGUE,
    objective: "add a feature",
    planId: "plan-a",
    projectId: "project-1",
    createdAt: NOW,
  });
  assert.equal(terra.ok, true);
  if (terra.ok) {
    assert.equal(terra.plan.steps.length, 2);
    assert.equal(terra.plan.steps[0]?.target.providerModelId, "gpt-5.3-codex");
    assert.equal(terra.plan.steps[0]?.target.worktreePolicy.mode, "create-isolated");
    assert.equal(terra.plan.steps[1]?.target.providerModelId, "claude-opus-5");
    assert.equal(terra.plan.steps[1]?.dependencies[0], "impl-0");
    assert.equal(terra.plan.approval.state, "draft");
    assert.deepEqual(terra.plan.steps[0]?.requiredChecks, ["git-status"]);
  }

  const luna = Domain.buildFrameworkPlan({
    framework: framework("framework-b", 1, "gpt-5.4-mini", "claude-luna-4"),
    catalogue: CATALOGUE,
    objective: "add another feature",
    planId: "plan-b",
    projectId: "project-2",
    createdAt: NOW,
  });
  assert.equal(luna.ok, true);
  if (luna.ok) {
    assert.equal(luna.plan.steps[0]?.target.providerModelId, "gpt-5.4-mini");
    assert.equal(luna.plan.steps[1]?.target.providerModelId, "claude-luna-4");
  }
});

it("a built plan carries its route record id without changing the fingerprint", () => {
  const withoutRoute = Domain.buildFrameworkPlan({
    framework: framework("framework-r", 1, "gpt-5.3-codex", "claude-opus-5"),
    catalogue: CATALOGUE,
    objective: "add a feature",
    planId: "plan-r",
    projectId: "project-1",
    createdAt: NOW,
  });
  const withRoute = Domain.buildFrameworkPlan({
    framework: framework("framework-r", 1, "gpt-5.3-codex", "claude-opus-5"),
    catalogue: CATALOGUE,
    objective: "add a feature",
    planId: "plan-r",
    projectId: "project-1",
    routeRecordId: "route-1",
    createdAt: NOW,
  });
  assert.equal(withRoute.ok, true);
  if (withoutRoute.ok && withRoute.ok) {
    assert.equal(withRoute.plan.routeRecordId, "route-1");
    assert.equal(withoutRoute.plan.routeRecordId, undefined);
    // Route provenance is deliberately outside the approval fingerprint.
    assert.equal(
      Domain.computePlanFingerprint(withoutRoute.plan),
      Domain.computePlanFingerprint(withRoute.plan),
    );
  }
});

it("a missing implementer model stops at plan preview with an explicit error", () => {
  const missing = Domain.buildFrameworkPlan({
    framework: framework("framework-c", 1, "gpt-5-nonexistent", "claude-opus-5"),
    catalogue: CATALOGUE,
    objective: "add a feature",
    planId: "plan-c",
    projectId: "project-1",
    createdAt: NOW,
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.equal(missing.error.kind, "model-not-found");
    if (missing.error.kind === "model-not-found") {
      assert.equal(missing.error.providerModelId, "gpt-5-nonexistent");
    }
  }
});

it("an unavailable model stops at plan preview", () => {
  const catalogue: Domain.ModelCatalogue = [
    {
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      enabled: true,
      installed: true,
      status: "ready",
      capabilities: [],
      models: [{ slug: "gpt-5.4-mini", name: "Mini", available: false }],
    },
  ];
  const unavailable = Domain.buildFrameworkPlan({
    framework: framework("framework-d", 1, "gpt-5.4-mini", "claude-opus-5"),
    catalogue,
    objective: "add a feature",
    planId: "plan-d",
    projectId: "project-1",
    createdAt: NOW,
  });
  assert.equal(unavailable.ok, false);
  if (!unavailable.ok) {
    assert.equal(unavailable.error.kind, "model-unavailable");
  }
});

it("a single-shared framework routes every writer to one shared worktree", () => {
  const shared: Domain.FrameworkDefinition = {
    ...framework("framework-e", 1, "gpt-5.3-codex", "claude-opus-5"),
    worktreeStrategy: "single-shared",
  };
  const result = Domain.buildFrameworkPlan({
    framework: shared,
    catalogue: CATALOGUE,
    objective: "add a feature",
    planId: "plan-e",
    projectId: "project-1",
    createdAt: NOW,
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    const impl = result.plan.steps[0]!.target.worktreePolicy;
    const review = result.plan.steps[1]!.target.worktreePolicy;
    assert.equal(impl.mode, "project-shared");
    assert.equal(review.mode, "project-workspace");
    if (impl.mode === "existing" && review.mode === "existing") {
      assert.equal(impl.worktreePath, review.worktreePath);
    }
  }
});

it("framework fingerprints are stable and differ across versions", () => {
  const a = framework("framework-x", 1, "gpt-5.3-codex", "claude-opus-5");
  const clone = { ...a };
  const b = { ...a, version: 2 };
  assert.equal(Domain.frameworkFingerprint(a), Domain.frameworkFingerprint(clone));
  assert.notEqual(Domain.frameworkFingerprint(a), Domain.frameworkFingerprint(b));
});

it("pins the complete framework definition and rejects unimplemented policy", () => {
  const definition = framework("policy", 3, "gpt-5.3-codex", "claude-opus-5");
  const build = (value: Domain.FrameworkDefinition) =>
    Domain.buildFrameworkPlan({
      framework: value,
      catalogue: CATALOGUE,
      objective: "feature",
      planId: "plan",
      projectId: "project-1",
      createdAt: NOW,
    });
  const built = build(definition);
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(built.plan.framework, {
    frameworkId: "policy",
    version: 3,
    fingerprint: Domain.frameworkFingerprint(definition),
  });
  assert.equal(
    built.plan.steps.every((step) => step.executionTimeoutMs === 120_000),
    true,
  );
  const changed = {
    ...definition,
    roles: { ...definition.roles, reviewer: { ...definition.roles.reviewer, effort: "high" } },
  };
  assert.notEqual(Domain.frameworkFingerprint(changed), Domain.frameworkFingerprint(definition));
  for (const policy of [
    { ...definition.policy, retryLimit: 1 },
    {
      ...definition.policy,
      questionRouting: {
        ...definition.policy.questionRouting,
        implementerToRoles: ["reviewer" as const],
      },
    },
    { ...definition.policy, fallback: { allowUnavailableFallbackToDefault: true } },
  ]) {
    const result = build({ ...definition, policy });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.kind, "unsupported-policy");
  }
});
