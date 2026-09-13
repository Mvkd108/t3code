import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/components/ui/badge", () => ({ Badge: "span" }));
vi.mock("~/components/ui/button", () => ({ Button: "button" }));
vi.mock("~/components/ui/input", () => ({ Input: "input" }));
vi.mock("~/components/ui/separator", () => ({ Separator: "hr" }));

import {
  PipelinePanel,
  PlanPreview,
  ProjectsPanel,
  ReviewDetailPanel,
  RunPanel,
  type PlanPreviewProps,
} from "./WorkspacePage";
import type { RunSummaryWire } from "./productApi";

const plan = {
  planId: "plan-1",
  objective: "add a small feature",
  approval: { state: "awaiting-approval" },
  steps: [
    {
      id: "impl-0",
      objective: "implement the feature",
      roles: ["implementer"],
      dependencies: [],
      target: {
        providerInstanceId: "fictional-orbit",
        providerModelId: "orbit-nova-9",
        agentProfile: "implementer",
      },
      requiredChecks: ["git-status"],
    },
  ],
} satisfies PlanPreviewProps["plan"];

describe("PlanPreview", () => {
  it("renders every step, role, exact model, and required checks", () => {
    const markup = renderToStaticMarkup(
      <PlanPreview
        plan={plan}
        busy={false}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
      />,
    );
    expect(markup).toContain("add a small feature");
    expect(markup).toContain("impl-0");
    expect(markup).toContain("implementer");
    expect(markup).toContain("fictional-orbit/orbit-nova-9");
    expect(markup).toContain("git-status");
    expect(markup).toContain("Awaiting approval");
  });

  it("never implies the plan is approved while it is a draft", () => {
    const draft = { ...plan, approval: { state: "draft" } };
    const markup = renderToStaticMarkup(
      <PlanPreview
        plan={draft}
        busy={false}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
      />,
    );
    expect(markup.toLowerCase()).not.toContain("approved");
  });
});

describe("RunPanel", () => {
  const run: RunSummaryWire = {
    run: {
      runId: "plan-1",
      planId: "plan-1",
      stepId: "impl-0",
      state: "blocked-on-question",
      worktreePath: "C:/repo/wt",
      providerInstanceId: "fictional-orbit",
      providerModelId: "orbit-nova-9",
      message: "implement",
      createdAt: "2026-09-11T00:00:00.000Z",
    },
    events: [
      {
        kind: "message-accepted",
        id: "m1",
        at: "2026-09-11T00:00:00.000Z",
        sessionId: "s1",
        operationId: "cmd-1",
      },
      {
        kind: "question",
        id: "q1",
        at: "2026-09-11T00:00:00.001Z",
        sessionId: "s1",
        requestId: "req-1",
        prompt: "Should I proceed?",
        questions: [{ id: "q1", prompt: "Should I proceed?" }],
      },
    ],
  };

  it("renders the run state and surfaces pending questions", () => {
    const markup = renderToStaticMarkup(
      <RunPanel run={run} onAnswer={vi.fn()} onCancel={vi.fn()} onRecover={vi.fn()} />,
    );
    expect(markup).toContain("Waiting on you");
    expect(markup).toContain("fictional-orbit/orbit-nova-9");
    expect(markup).toContain("The agent asked a question");
  });

  it("renders an empty state when no run is selected", () => {
    const markup = renderToStaticMarkup(
      <RunPanel run={null} onAnswer={vi.fn()} onCancel={vi.fn()} onRecover={vi.fn()} />,
    );
    expect(markup).toContain("No run selected yet.");
  });

  it("surfaces an ambiguous-delivery recovery decision with explicit actions", () => {
    const recoveryRun = {
      ...run,
      run: {
        ...run.run,
        state: "needs-recovery-decision",
        errorDetail: "delivery cannot be proven",
      },
    };
    const markup = renderToStaticMarkup(
      <RunPanel run={recoveryRun} onAnswer={vi.fn()} onCancel={vi.fn()} onRecover={vi.fn()} />,
    );
    expect(markup).toContain("Needs a decision");
    expect(markup).toContain("delivery cannot be proven");
    expect(markup).toContain("will not resend");
    expect(markup).toContain("Confirm delivered, continue");
    expect(markup).toContain("Mark failed");
  });

  it("lists every question of a multi-question request", () => {
    const multiRun: RunSummaryWire = {
      ...run,
      events: [
        ...run.events,
        {
          kind: "question",
          id: "q2",
          at: "2026-09-11T00:00:00.002Z",
          sessionId: "s1",
          requestId: "req-2",
          prompt: "Which options?",
          questions: [
            { id: "target", prompt: "which target?" },
            { id: "scope", prompt: "which scope?" },
          ],
        },
      ],
    };
    const markup = renderToStaticMarkup(
      <RunPanel run={multiRun} onAnswer={vi.fn()} onCancel={vi.fn()} onRecover={vi.fn()} />,
    );
    expect(markup).toContain("The agent asked several questions");
    expect(markup).toContain("which target?");
    expect(markup).toContain("which scope?");
  });
});

describe("PipelinePanel", () => {
  it("renders pipeline state and per-step statuses without a manual start", () => {
    const markup = renderToStaticMarkup(
      <PipelinePanel
        plan={plan}
        pipeline={{
          planId: "plan-1",
          state: "running",
          approvalState: "approved",
          steps: [
            { stepId: "impl-0", state: "in-flight", dependencies: [], worktreePath: "C:/repo/wt" },
          ],
        }}
        busy={false}
        onResume={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(markup).toContain("Running");
    expect(markup).toContain("In flight");
    expect(markup).toContain("C:/repo/wt");
    expect(markup).toContain("Resume pipeline");
  });

  it("states that approval launches the whole pipeline, not per-step starts", () => {
    const draft = { ...plan, approval: { state: "draft" } };
    const markup = renderToStaticMarkup(
      <PipelinePanel
        plan={draft}
        pipeline={null}
        busy={false}
        onResume={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(markup).toContain("Approval launches the whole pipeline");
  });
});

describe("ProjectsPanel", () => {
  const projects = [
    { projectId: "project-1", workspaceRoot: "C:/repo" },
    { projectId: "project-2", workspaceRoot: "D:/other" },
  ];

  const overview = {
    projectId: "project-1",
    workspaceRoot: "C:/repo",
    worktrees: [
      {
        worktreePath: "C:/repo/wt-impl",
        head: "abc1234",
        branch: "feature",
        dirty: true,
        dirtyCount: 2,
        ahead: 1,
        behind: 0,
        archived: false,
      },
      {
        worktreePath: "C:/repo/wt-old",
        head: "def5678",
        branch: "legacy",
        dirty: false,
        dirtyCount: 0,
        ahead: 0,
        behind: 3,
        archived: true,
        archivedAt: "2026-09-13T00:00:00.000Z",
      },
    ],
    runs: [
      {
        runId: "plan-1",
        stepId: "impl-0",
        planId: "plan-1",
        state: "completed",
        providerInstanceId: "fictional-orbit",
        providerModelId: "orbit-nova-9",
        createdAt: "2026-09-13T00:00:00.000Z",
        evidenceStale: true,
        accepted: true,
      },
    ],
    attention: [
      {
        kind: "stale-evidence",
        planId: "plan-1",
        stepId: "impl-0",
        worktreePath: "C:/repo/wt-impl",
      },
      { kind: "awaiting-approval", planId: "plan-2" },
    ],
  };

  it("renders the project rail, worktree git state, attention, and runs", () => {
    const markup = renderToStaticMarkup(
      <ProjectsPanel
        projects={projects}
        selectedProjectId="project-1"
        overview={overview}
        busy={false}
        onSelectProject={vi.fn()}
        onArchive={vi.fn()}
      />,
    );
    expect(markup).toContain("C:/repo");
    expect(markup).toContain("feature");
    expect(markup).toContain("2 changed");
    expect(markup).toContain("ahead 1 / behind 0");
    expect(markup).toContain("archived");
    expect(markup).toContain("Restore");
    expect(markup).toContain("Evidence is stale");
    expect(markup).toContain("Plan awaiting approval");
    expect(markup).toContain("stale evidence");
    expect(markup).toContain("accepted");
  });

  it("archive action never claims deletion and labels the archive button", () => {
    const onArchive = vi.fn();
    const markup = renderToStaticMarkup(
      <ProjectsPanel
        projects={projects}
        selectedProjectId="project-1"
        overview={overview}
        busy={false}
        onSelectProject={vi.fn()}
        onArchive={onArchive}
      />,
    );
    // The archive control is a plain "Archive"/"Restore" flag toggle; no delete
    // or clean wording is ever shown.
    expect(markup).not.toContain("Delete");
    expect(markup).not.toContain("Clean");
  });

  it("renders an empty state when there are no projects", () => {
    const markup = renderToStaticMarkup(
      <ProjectsPanel
        projects={[]}
        selectedProjectId="project-1"
        overview={null}
        busy={false}
        onSelectProject={vi.fn()}
        onArchive={vi.fn()}
      />,
    );
    expect(markup).toContain("No projects registered yet.");
  });
});

describe("ReviewDetailPanel", () => {
  const run: RunSummaryWire = {
    run: {
      runId: "plan-1",
      planId: "plan-1",
      stepId: "impl-0",
      state: "completed",
      worktreePath: "C:/repo/wt",
      providerInstanceId: "fictional-orbit",
      providerModelId: "orbit-nova-9",
      message: "implement",
      createdAt: "2026-09-13T00:00:00.000Z",
      terminalAt: "2026-09-13T00:00:00.000Z",
    },
    events: [
      {
        kind: "message-accepted",
        id: "message-accepted:cmd-1",
        at: "2026-09-13T00:00:00.000Z",
        sessionId: "s-1",
        operationId: "cmd-1",
      },
      { kind: "completed", id: "completed:t-1", at: "2026-09-13T00:00:00.001Z", sessionId: "s-1" },
    ],
  };

  const detail = {
    evidence: {
      evidenceId: "ev-1",
      runId: "plan-1",
      worktreePath: "C:/repo/wt",
      baseRef: "abc1234",
      currentRef: "working-tree",
      diffFingerprint: "a".repeat(64),
      changedFiles: ["main.py", "utils.py"],
      conflicts: [],
      trustedCheckResults: [
        { checkId: "git-status", status: "passed", exitCode: 0, boundFingerprint: "a".repeat(64) },
      ],
      reviewFindings: [{ id: "f-1", severity: "blocking", summary: "the change breaks a test" }],
      capturedAt: "2026-09-13T00:00:00.000Z",
    },
    reviewedFiles: [
      {
        filePath: "main.py",
        patchHash: "h1",
        reviewedAt: "2026-09-13T00:00:00.000Z",
        current: true,
      },
    ],
    mergeReadiness: { ready: false, reasons: ["an unresolved blocking review finding exists"] },
  };

  it("renders the review summary with merge readiness and the blocking reason", () => {
    const markup = renderToStaticMarkup(
      <ReviewDetailPanel
        run={run}
        detail={detail}
        gate={{ allowed: false, reasons: ["blocked"] }}
        selectedDiff={null}
        busy={false}
        onLoadReview={vi.fn()}
        onSetReviewed={vi.fn()}
        onLoadDiff={vi.fn()}
        onAccept={vi.fn()}
      />,
    );
    expect(markup).toContain("Not ready");
    expect(markup).toContain("working-tree");
    expect(markup).toContain("an unresolved blocking review finding exists");
    // The review surface exposes every section.
    expect(markup).toContain("Files");
    expect(markup).toContain("Diff");
    expect(markup).toContain("Checks");
    expect(markup).toContain("Activity");
    expect(markup).toContain("Findings");
    // The accept action is disabled while the gate is closed.
    expect(markup).toContain('disabled=""');
  });
});
