import { describe, expect, it } from "vite-plus/test";

import type { StructuredPlan, PlanStep } from "./structuredPlan.ts";
import type { ResolvedExecutionTarget } from "./executionTarget.ts";
import {
  approve,
  requestApproval,
  reject,
  revise,
  isApproved,
  applyApproval,
} from "./planLifecycle.ts";
import { validatePlan } from "./planValidation.ts";

const target: ResolvedExecutionTarget = {
  providerInstanceId: "claudeAgent",
  providerDriver: "claudeAgent",
  providerModelId: "claude-sonnet-5",
  agentProfile: "implementer",
  worktreePolicy: { mode: "create-isolated" },
  sessionPolicy: { mode: "fresh", restartSafe: false },
};

function step(id: string, overrides: Partial<PlanStep> = {}): PlanStep {
  return {
    id,
    objective: `step ${id}`,
    roles: ["implementer"],
    target,
    dependencies: [],
    requestedPermissions: [],
    risks: [],
    ...overrides,
  };
}

function plan(overrides: Partial<StructuredPlan> = {}): StructuredPlan {
  return {
    planId: "plan-1",
    objective: "objective",
    createdAt: "2026-09-07T00:00:00.000Z",
    steps: [step("a"), step("b")],
    approval: { state: "draft" },
    requestedPermissions: [],
    risks: [],
    ...overrides,
  };
}

describe("plan lifecycle", () => {
  it("requires approval before dispatch", () => {
    const p = plan();
    expect(isApproved(p)).toBe(false);
    const validation = validatePlan(p, { agentProfiles: new Set(["implementer"]) });
    expect(validation.some((error) => error.kind === "unapproved")).toBe(true);
  });

  it("approval is only possible from awaiting-approval", () => {
    const draft = plan();
    const rejected = approve(draft, "operator", "2026-09-07T00:00:01.000Z");
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error.kind).toBe("not-awaiting-approval");

    const requested = requestApproval(draft);
    expect(requested.ok).toBe(true);
    if (requested.ok) {
      const approved = approve(requested.plan, "operator", "2026-09-07T00:00:01.000Z");
      expect(approved.ok).toBe(true);
      if (approved.ok) {
        expect(approved.plan.approval.state).toBe("approved");
        expect(approved.plan.approval.approvedBy).toBe("operator");
      }
    }
  });

  it("applyApproval drives a draft plan to approved through the state machine", () => {
    const draft = plan();
    const applied = applyApproval(
      draft,
      { state: "approved", approvedBy: "operator" },
      "2026-09-07T00:00:01.000Z",
    );
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.plan.approval.state).toBe("approved");
      expect(applied.plan.approval.approvedBy).toBe("operator");
    }
  });

  it("applyApproval rejects approving an already-approved plan", () => {
    const requested = requestApproval(plan());
    if (!requested.ok) throw new Error("expected approval request");
    const approved = applyApproval(
      requested.plan,
      { state: "approved", approvedBy: "operator" },
      "2026-09-07T00:00:01.000Z",
    );
    if (!approved.ok) throw new Error("expected approval");
    const second = applyApproval(
      approved.plan,
      { state: "approved", approvedBy: "operator" },
      "2026-09-07T00:00:02.000Z",
    );
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.kind).toBe("already-approved");
  });

  it("approved plans are immutable", () => {
    const requested = requestApproval(plan());
    if (!requested.ok) throw new Error("expected approval request");
    const approved = approve(requested.plan, "operator", "2026-09-07T00:00:01.000Z");
    if (!approved.ok) throw new Error("expected approval");
    const second = approve(approved.plan, "operator", "2026-09-07T00:00:02.000Z");
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.kind).toBe("already-approved");
    const revised = revise(approved.plan, plan({ planId: "plan-2" }), "2026-09-07T00:00:02.000Z");
    expect(revised.ok).toBe(false);
    if (!revised.ok) expect(revised.error.kind).toBe("immutable");
  });

  it("rejection records a reason and is not pre-approvable", () => {
    const requested = requestApproval(plan());
    if (!requested.ok) throw new Error("expected approval request");
    const rejected = reject(
      requested.plan,
      "operator",
      "scope is too broad",
      "2026-09-07T00:00:01.000Z",
    );
    expect(rejected.ok).toBe(true);
    if (rejected.ok) {
      expect(rejected.plan.approval.state).toBe("rejected");
      expect(rejected.plan.approval.rejectionReason).toBe("scope is too broad");
    }
  });

  it("revision links to the plan it revises and goes back to awaiting-approval", () => {
    const requested = requestApproval(plan());
    if (!requested.ok) throw new Error("expected approval request");
    const revised = revise(requested.plan, plan({ planId: "plan-2" }), "2026-09-07T00:00:01.000Z");
    expect(revised.ok).toBe(true);
    if (revised.ok) {
      expect(revised.plan.approval.state).toBe("awaiting-approval");
      expect(revised.plan.approval.revisionOf).toBe("plan-1");
    }
  });

  it("rejection without a reason is refused", () => {
    const requested = requestApproval(plan());
    if (!requested.ok) throw new Error("expected approval request");
    const rejected = reject(requested.plan, "operator", "   ", "2026-09-07T00:00:01.000Z");
    expect(rejected.ok).toBe(false);
  });
});

describe("plan validation", () => {
  const profiles = new Set(["planner", "implementer", "reviewer"]);

  it("accepts a valid plan", () => {
    const p = plan({ approval: { state: "approved", approvedAt: "2026-09-07T00:00:01.000Z" } });
    expect(validatePlan(p, { agentProfiles: profiles })).toEqual([]);
  });

  it("rejects an unknown agent profile", () => {
    const p = plan({ steps: [step("a", { roles: ["oracle"] })] });
    const errors = validatePlan(p, { agentProfiles: profiles });
    expect(errors.some((error) => error.kind === "unknown-agent-profile")).toBe(true);
  });

  it("rejects a dependency cycle and unknown dependencies", () => {
    const p = plan({
      steps: [step("a", { dependencies: ["b"] }), step("b", { dependencies: ["a"] })],
    });
    const errors = validatePlan(p, { agentProfiles: profiles });
    expect(errors.some((error) => error.kind === "dependency-cycle")).toBe(true);
    const unknown = plan({ steps: [step("a", { dependencies: ["ghost"] })] });
    expect(
      validatePlan(unknown, { agentProfiles: profiles }).some(
        (e) => e.kind === "unknown-step-dependency",
      ),
    ).toBe(true);
  });

  it("rejects two writers on one worktree", () => {
    const shared: ResolvedExecutionTarget = {
      ...target,
      worktreePolicy: { mode: "existing", worktreePath: "C:/repo/worktree" },
    };
    const p = plan({
      steps: [step("a", { target: shared }), step("b", { target: shared })],
    });
    const errors = validatePlan(p, { agentProfiles: profiles });
    expect(errors.some((error) => error.kind === "two-writers-one-worktree")).toBe(true);
  });

  it("rejects a missing required capability", () => {
    const capabilities = new Map([["claudeAgent", new Set(["session-resume"])]]);
    const p = plan({
      steps: [
        step("a", { target: { ...target, sessionPolicy: { mode: "resume", restartSafe: true } } }),
      ],
    });
    const errors = validatePlan(p, { agentProfiles: profiles, capabilities });
    expect(errors.some((error) => error.kind === "missing-capability")).toBe(true);
  });

  it("rejects a plan with no steps", () => {
    const errors = validatePlan(plan({ steps: [] }), { agentProfiles: profiles });
    expect(errors.some((error) => error.kind === "no-steps")).toBe(true);
  });
});
