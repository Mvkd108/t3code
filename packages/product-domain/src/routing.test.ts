/**
 * Deterministic routing baseline.
 *
 * The load-bearing properties: an explicit operator choice always wins, a
 * missing named framework stops the route instead of substituting another, and
 * the same inputs always produce the same route.
 */

import { assert, it } from "@effect/vitest";

import * as Domain from "./index.ts";

const FRAMEWORKS: ReadonlyArray<Domain.RoutingFramework> = [
  { frameworkId: "framework-manual", presetId: "manual-parity", expectedAgentCalls: 2 },
  { frameworkId: "framework-balanced", presetId: "balanced", expectedAgentCalls: 3 },
  { frameworkId: "framework-full", presetId: "full-review", expectedAgentCalls: 4 },
];

const NOW = "2026-09-25T00:00:00.000Z";

it("an explicit named framework always wins, even over budget", () => {
  const decision = Domain.routeTask({
    taskType: "quick-edit",
    preference: { frameworkId: "framework-full", effort: "high" },
    frameworks: FRAMEWORKS,
    policy: { ...Domain.DEFAULT_ROUTING_POLICY, budget: { maxAgentCalls: 2 } },
  });
  assert.equal(decision.kind, "explicit");
  if (decision.kind === "explicit") {
    assert.equal(decision.frameworkId, "framework-full");
    assert.equal(decision.preference.effort, "high");
    assert.match(decision.reason, /explicit choice always wins/);
  }
});

it("a named but unregistered framework stops the route", () => {
  const decision = Domain.routeTask({
    taskType: "quick-edit",
    preference: { frameworkId: "framework-missing" },
    frameworks: FRAMEWORKS,
    policy: Domain.DEFAULT_ROUTING_POLICY,
  });
  assert.equal(decision.kind, "no-route");
  if (decision.kind === "no-route") assert.match(decision.reason, /not registered/);
});

it("a quick edit routes to the cheapest preferred tier", () => {
  const decision = Domain.routeTask({
    taskType: "quick-edit",
    frameworks: FRAMEWORKS,
    policy: Domain.DEFAULT_ROUTING_POLICY,
  });
  assert.equal(decision.kind, "routed");
  if (decision.kind === "routed") {
    assert.equal(decision.frameworkId, "framework-manual");
    assert.equal(decision.expectedAgentCalls, 2);
  }
});

it("a multi-file change prefers the balanced tier", () => {
  const decision = Domain.routeTask({
    taskType: "multi-file-change",
    frameworks: FRAMEWORKS,
    policy: Domain.DEFAULT_ROUTING_POLICY,
  });
  assert.equal(decision.kind, "routed");
  if (decision.kind === "routed") assert.equal(decision.frameworkId, "framework-balanced");
});

it("a budget filters out tiers that would exceed it", () => {
  const decision = Domain.routeTask({
    taskType: "multi-file-change",
    frameworks: FRAMEWORKS,
    policy: { ...Domain.DEFAULT_ROUTING_POLICY, budget: { maxAgentCalls: 2 } },
  });
  assert.equal(decision.kind, "routed");
  if (decision.kind === "routed") assert.equal(decision.frameworkId, "framework-manual");
});

it("no framework in budget is a refusal, never a substitution", () => {
  const decision = Domain.routeTask({
    taskType: "quick-edit",
    frameworks: FRAMEWORKS,
    policy: { ...Domain.DEFAULT_ROUTING_POLICY, budget: { maxAgentCalls: 1 } },
  });
  assert.equal(decision.kind, "no-route");
  if (decision.kind === "no-route") assert.match(decision.reason, /budget/);
});

it("the route is deterministic across calls", () => {
  const input = {
    taskType: "unknown" as const,
    frameworks: FRAMEWORKS,
    policy: Domain.DEFAULT_ROUTING_POLICY,
  };
  assert.deepEqual(Domain.routeTask(input), Domain.routeTask(input));
});

it("explainRoute returns the decision with ranked candidates", () => {
  const result = Domain.explainRoute({
    taskType: "multi-file-change",
    frameworks: FRAMEWORKS,
    policy: Domain.DEFAULT_ROUTING_POLICY,
  });
  assert.equal(result.decision.kind, "routed");
  assert.equal(result.candidates[0]?.frameworkId, "framework-balanced");
  assert.equal(result.candidates.length, 3);
});

it("candidates over budget rank after those within it", () => {
  const ranked = Domain.rankFrameworkCandidates({
    taskType: "quick-edit",
    frameworks: FRAMEWORKS,
    policy: { ...Domain.DEFAULT_ROUTING_POLICY, budget: { maxAgentCalls: 2 } },
  });
  assert.equal(ranked[0]?.withinBudget, true);
  assert.equal(ranked[ranked.length - 1]?.withinBudget, false);
});

it("a route record carries the decision without any secrets", () => {
  const decision = Domain.routeTask({
    taskType: "quick-edit",
    frameworks: FRAMEWORKS,
    policy: Domain.DEFAULT_ROUTING_POLICY,
  });
  const record = Domain.routeRecord("quick-edit", decision, NOW);
  assert.equal(record.at, NOW);
  assert.equal(record.taskType, "quick-edit");
  assert.equal(JSON.stringify(record).includes("token"), false);
});
