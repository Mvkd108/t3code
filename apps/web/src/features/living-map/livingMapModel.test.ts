import { describe, expect, it } from "vite-plus/test";

import type { PlanWire, ProjectSessionActivityWire } from "../workspace/productApi";
import { agentKindOf, buildLivingMap } from "./livingMapModel";

const NOW = Date.parse("2026-12-06T10:00:00Z");

function plan(planId: string, objective: string, steps: Record<string, string>): PlanWire {
  return {
    planId,
    objective,
    createdAt: "2026-12-06T08:00:00Z",
    approval: { state: "approved" },
    requestedPermissions: [],
    risks: [],
    steps: Object.entries(steps).map(([id, stepObjective]) => ({
      id,
      objective: stepObjective,
      roles: [],
      dependencies: [],
      requestedPermissions: [],
      risks: [],
      target: {
        providerInstanceId: "claude",
        providerDriver: "claude",
        providerModelId: "opus",
        displayModelName: "Opus",
        agentProfile: "implementer",
        worktreePolicy: { mode: "create-isolated" },
        sessionPolicy: { mode: "new" },
      },
    })),
  };
}

function run(
  stepId: string,
  state: string,
  extra: Partial<ProjectSessionActivityWire["runs"][number]> = {},
): ProjectSessionActivityWire["runs"][number] {
  return {
    runId: `run-${stepId}`,
    stepId,
    planId: "plan-1",
    state,
    providerInstanceId: "claude",
    providerModelId: "opus",
    createdAt: "2026-12-06T09:00:00Z",
    ...extra,
  };
}

const plans = new Map([
  [
    "plan-1",
    plan("plan-1", "Keep my words intact between agents\nmore detail", {
      ask: "Lock your request so it can't drift",
      done: "Add the new logo",
      kept: "Tidy up code comments",
      old: "Old finished part",
      live: "Build the map screen",
    }),
  ],
]);

const activity: ReadonlyArray<ProjectSessionActivityWire> = [
  {
    projectId: "p1",
    workspaceRoot: "C:/work/review-workspace",
    runs: [
      run("ask", "blocked-on-question"),
      run("done", "completed", { terminalAt: "2026-12-06T09:30:00Z" }),
      run("kept", "completed", { terminalAt: "2026-12-06T09:40:00Z", accepted: true }),
      run("old", "completed", { terminalAt: "2026-12-01T09:40:00Z", accepted: true }),
      run("live", "running", { providerInstanceId: "codex-work" }),
    ],
    attention: [
      { kind: "blocked-on-question", planId: "plan-1", stepId: "ask", requestId: "r1" },
      { kind: "awaiting-approval", planId: "plan-2", planFingerprint: "f" },
    ],
  },
];

describe("buildLivingMap", () => {
  const map = buildLivingMap({ activity, projects: [], plans, now: NOW });
  const lane = (stepId: string) => map.lanes.find((candidate) => candidate.stepId === stepId);

  it("names work by chat and part, using the first line of each objective", () => {
    expect(lane("ask")?.chat).toBe("Keep my words intact between agents");
    expect(lane("ask")?.part).toBe("Lock your request so it can't drift");
    expect(map.projects[0]?.name).toBe("review-workspace");
  });

  it("takes needs-you from server attention, not from run state", () => {
    expect(map.needs.map((need) => need.kind)).toEqual(["question", "plan-approval"]);
    expect(map.needs[0]?.requestId).toBe("r1");
    expect(map.needs[1]?.agent).toBe("orchestrator");
    expect(map.needs[1]?.chat).toBe("Untitled chat");
    expect(lane("ask")?.tone).toBe("needs");
    expect(lane("ask")?.mood).toBe("ask");
  });

  it("never shows a finished but unaccepted run as done", () => {
    expect(lane("done")?.tone).toBe("unreviewed");
    expect(lane("done")?.mood).not.toBe("done");
    expect(lane("kept")?.tone).toBe("accepted");
    expect(lane("kept")?.mood).toBe("done");
    expect(map.unreviewed.map((item) => item.stepId)).toEqual(["done"]);
  });

  it("drops runs that ended more than a day ago and orders needs first", () => {
    expect(lane("old")).toBeUndefined();
    expect(map.lanes.map((item) => item.stepId)).toEqual(["ask", "live", "done", "kept"]);
    expect(map.liveCount).toBe(1);
  });
});

describe("agentKindOf", () => {
  it("recognises provider instances by name", () => {
    expect(agentKindOf("claudeAgent")).toBe("claude");
    expect(agentKindOf("codex-work")).toBe("codex");
    expect(agentKindOf("gemini")).toBe("antigravity");
    expect(agentKindOf("opencode")).toBe("other");
  });
});
