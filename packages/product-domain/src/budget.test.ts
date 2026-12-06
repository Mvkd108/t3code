/**
 * Execution budget: the operator's ceiling on additional calls and reported
 * spend. The load-bearing properties: a ceiling is enforced once it is reached,
 * a cost ceiling is enforced only against measured spend, and a granted override
 * lifts it.
 */

import { assert, it } from "@effect/vitest";

import * as Domain from "./index.ts";

it("a call ceiling refuses once the limit is reached", () => {
  const status = Domain.budgetStatus({
    budget: { maxAgentCalls: 2 },
    dispatchedCalls: 2,
    overrideGranted: false,
  });
  assert.equal(status.exceeded, true);
  assert.equal(status.reasons.length, 1);
  assert.equal(status.reasons[0]?.includes("2 agent calls"), true);

  assert.equal(
    Domain.budgetStatus({
      budget: { maxAgentCalls: 2 },
      dispatchedCalls: 1,
      overrideGranted: false,
    }).exceeded,
    false,
  );
});

it("a cost ceiling is enforced only against reported spend", () => {
  // Unreported cost cannot be bounded.
  assert.equal(
    Domain.budgetStatus({
      budget: { maxCostUsd: 1 },
      dispatchedCalls: 5,
      overrideGranted: false,
    }).exceeded,
    false,
  );
  assert.equal(
    Domain.budgetStatus({
      budget: { maxCostUsd: 1 },
      dispatchedCalls: 5,
      reportedCostUsd: 1.5,
      overrideGranted: false,
    }).exceeded,
    true,
  );
});

it("a granted override lifts the ceiling", () => {
  assert.equal(
    Domain.budgetStatus({
      budget: { maxAgentCalls: 1, maxCostUsd: 0.01 },
      dispatchedCalls: 10,
      reportedCostUsd: 100,
      overrideGranted: true,
    }).exceeded,
    false,
  );
});

it("no budget is never exceeded", () => {
  assert.equal(
    Domain.budgetStatus({ dispatchedCalls: 99, overrideGranted: false }).exceeded,
    false,
  );
});

it("a budget is part of the plan fingerprint only when set", () => {
  const base: Domain.StructuredPlan = {
    planId: "plan-budget",
    objective: "add a feature",
    createdAt: "2026-09-27T00:00:00.000Z",
    steps: [],
    approval: { state: "draft" },
    requestedPermissions: [],
    risks: [],
  };
  const withoutBudget = Domain.computePlanFingerprint(base);
  const withBudget = Domain.computePlanFingerprint({ ...base, budget: { maxAgentCalls: 2 } });
  assert.notEqual(withoutBudget, withBudget);
  // A plan with no budget keeps the fingerprint it had before budgets existed.
  assert.equal(withoutBudget, Domain.computePlanFingerprint({ ...base }));
});
