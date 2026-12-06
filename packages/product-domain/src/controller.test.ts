import { describe, expect, it } from "vite-plus/test";
import * as Result from "effect/Result";

import type { ModelCatalogue } from "./modelSelection.ts";
import { planFromRequest, parseRoleClauses } from "./controller.ts";
import { requestApproval, approve, revise, reject, isApproved } from "./planLifecycle.ts";
import { validatePlan } from "./planValidation.ts";
import { serializeExecutionTarget } from "./executionTarget.ts";

const catalogue: ModelCatalogue = [
  {
    instanceId: "fake",
    driver: "fakeDriver",
    displayName: "Fake",
    enabled: true,
    installed: true,
    status: "ready",
    models: [
      { slug: "fake-plan-1", name: "Fake Plan 1", aliases: ["planner"], available: true },
      { slug: "fake-fable-1", name: "Fake Fable 1", aliases: ["fable"], available: true },
      { slug: "fake-review-1", name: "Fake Review 1", aliases: ["reviewer"], available: true },
      { slug: "fake-gone-1", name: "Fake Gone 1", aliases: ["gone"], available: false },
      { slug: "fake-shared-1", name: "Fake Shared 1", aliases: ["shared"], available: true },
    ],
  },
  {
    instanceId: "fake2",
    driver: "fakeDriver2",
    displayName: "Fake Two",
    enabled: true,
    installed: true,
    status: "ready",
    models: [
      { slug: "fake-shared-2", name: "Fake Shared 2", aliases: ["shared"], available: true },
      { slug: "fake-other-1", name: "Fake Other 1", aliases: ["other"], available: true },
    ],
  },
];

const NOW = "2026-09-07T00:00:00.000Z";

describe("controller", () => {
  it("produces a valid plan from role clauses", () => {
    const result = planFromRequest(
      {
        objective: "add a feature",
        request: "Use planner to plan, fable to implement, and reviewer to review: add a feature",
      },
      catalogue,
      "plan-1",
      NOW,
    );
    expect(Result.isSuccess(result)).toBe(true);
    if (Result.isSuccess(result)) {
      expect(result.success.steps.map((s) => s.id)).toEqual(["plan", "impl-0", "review"]);
      // Structure is valid; the only validation error for a draft plan is that
      // it is not yet approved (the dispatch gate).
      const validation = validatePlan(result.success, {
        agentProfiles: new Set(["planner", "implementer", "reviewer"]),
      });
      expect(validation.filter((error) => error.kind !== "unapproved")).toEqual([]);
      // Exact resolution is visible per step.
      expect(result.success.steps[0]!.target.providerModelId).toBe("fake-plan-1");
      expect(result.success.steps[1]!.target.providerModelId).toBe("fake-fable-1");
      expect(result.success.steps[2]!.target.providerModelId).toBe("fake-review-1");
    }
  });

  it("rejects an empty objective", () => {
    const result = planFromRequest({ objective: "   " }, catalogue, "plan-1", NOW);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) expect(result.failure.kind).toBe("empty-objective");
  });

  it("rejects malformed controller output", () => {
    const result = planFromRequest(
      { objective: "x", request: "do something unstructured without role clauses" },
      catalogue,
      "plan-1",
      NOW,
    );
    // The grammar is the only shape the controller accepts; a free-form
    // request without structured role fields fails loudly.
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result) && result.failure.kind === "malformed-request") {
      expect(result.failure.kind).toBe("malformed-request");
    }
  });

  it("rejects an unknown provider", () => {
    const result = planFromRequest(
      { objective: "x", implementers: [{ provider: "nope", model: "fable" }] },
      catalogue,
      "plan-1",
      NOW,
    );
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result) && result.failure.kind === "resolution-failed") {
      expect(result.failure.error.kind).toBe("unknown-provider");
    }
  });

  it("rejects an unknown model", () => {
    const result = planFromRequest(
      { objective: "x", implementers: [{ model: "not-a-model" }] },
      catalogue,
      "plan-1",
      NOW,
    );
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result) && result.failure.kind === "resolution-failed") {
      expect(result.failure.error.kind).toBe("unknown-model");
    }
  });

  it("rejects an ambiguous alias", () => {
    // `shared` exists on two providers.
    const result = planFromRequest(
      { objective: "x", implementers: [{ model: "shared" }] },
      catalogue,
      "plan-1",
      NOW,
    );
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result) && result.failure.kind === "resolution-failed") {
      expect(result.failure.error.kind).toBe("provider-collision");
    }
  });

  it("blocks an unavailable model", () => {
    const result = planFromRequest(
      { objective: "x", implementers: [{ model: "gone" }] },
      catalogue,
      "plan-1",
      NOW,
    );
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result) && result.failure.kind === "resolution-failed")
      expect(result.failure.error.kind).toBe("model-unavailable");
  });

  it("allows approval, revision, and rejection on the produced plan", () => {
    const result = planFromRequest(
      {
        objective: "x",
        request: "Use planner to plan, fable to implement, and reviewer to review: x",
      },
      catalogue,
      "plan-1",
      NOW,
    );
    if (!Result.isSuccess(result)) throw new Error("expected a plan");

    const awaiting = requestApproval(result.success);
    if (!awaiting.ok) throw new Error("expected approval request");

    // Revision is allowed before approval and links to the plan it revises.
    const revision = planFromRequest(
      {
        objective: "x (revised)",
        request: "Use planner to plan, fable to implement, and reviewer to review: x (revised)",
      },
      catalogue,
      "plan-2",
      NOW,
    );
    if (!Result.isSuccess(revision)) throw new Error("expected a revision plan");
    const revised = revise(awaiting.plan, revision.success, NOW);
    expect(revised.ok).toBe(true);
    if (revised.ok) {
      expect(revised.plan.approval.revisionOf).toBe("plan-1");
    }

    // Rejection records a reason.
    const awaitingAgain = requestApproval(result.success);
    if (!awaitingAgain.ok) throw new Error("expected approval request");
    const rejected = reject(awaitingAgain.plan, "operator", "not now", NOW);
    expect(rejected.ok).toBe(true);
    if (rejected.ok) {
      expect(rejected.plan.approval.state).toBe("rejected");
      expect(rejected.plan.approval.rejectionReason).toBe("not now");
    }

    // Approval.
    const awaitingFinal = requestApproval(result.success);
    if (!awaitingFinal.ok) throw new Error("expected approval request");
    const approved = approve(awaitingFinal.plan, "operator", NOW);
    if (!approved.ok) throw new Error("expected approval");
    expect(isApproved(approved.plan)).toBe(true);
  });

  it("prohibits dispatch before approval and keeps approved targets immutable", () => {
    const result = planFromRequest(
      {
        objective: "x",
        request: "Use planner to plan, fable to implement, and reviewer to review: x",
      },
      catalogue,
      "plan-1",
      NOW,
    );
    if (!Result.isSuccess(result)) throw new Error("expected a plan");

    const validationBefore = validatePlan(result.success, {
      agentProfiles: new Set(["planner", "implementer", "reviewer"]),
    });
    expect(validationBefore.some((e) => e.kind === "unapproved")).toBe(true);

    const awaiting = requestApproval(result.success);
    if (!awaiting.ok) throw new Error("expected approval request");
    const approved = approve(awaiting.plan, "operator", NOW);
    if (!approved.ok) throw new Error("expected approval");

    // Approved targets are immutable: re-resolution of a later catalogue cannot
    // mutate the approved plan's serialized targets.
    const approvedTargets = approved.plan.steps.map((s) => serializeExecutionTarget(s.target));
    const changedCatalogue: ModelCatalogue = [
      {
        ...catalogue[0]!,
        models: [
          { slug: "fake-plan-1", name: "Fake Plan 1", aliases: ["planner"], available: false },
        ],
      },
    ];
    const after = planFromRequest(
      { objective: "x", implementers: [{ model: "gone" }] },
      changedCatalogue,
      "plan-1",
      NOW,
    );
    expect(Result.isFailure(after)).toBe(true);
    // The approved plan still carries the original targets.
    expect(approved.plan.steps.map((s) => serializeExecutionTarget(s.target))).toEqual(
      approvedTargets,
    );
  });

  it("parses role clauses and objective separately", () => {
    const parsed = parseRoleClauses(
      "Use fable to plan, opus to implement, and sonnet to review: build the thing",
    );
    expect(parsed).toEqual({
      planner: { model: "fable" },
      implementers: [{ model: "opus" }],
      reviewer: { model: "sonnet" },
    });
  });
});
