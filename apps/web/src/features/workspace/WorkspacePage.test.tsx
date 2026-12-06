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
  RunPanel,
  type PlanPreviewProps,
} from "./WorkspacePage";
import { ProvidersPanel } from "./workspacePanels";
import type { ProjectOverviewWire, RunSummaryWire } from "./productApi";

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
    expect(markup).toContain("1 agent step");
  });

  it("discloses a derived implementer message when a prompt step is present", () => {
    const withPrompt = {
      ...plan,
      steps: [
        {
          id: "prompt",
          objective: "produce a prompt",
          roles: ["prompt-creator"],
          dependencies: [],
          target: plan.steps[0]!.target,
        },
        ...plan.steps,
      ],
    } as unknown as PlanPreviewProps["plan"];
    const markup = renderToStaticMarkup(
      <PlanPreview
        plan={withPrompt}
        busy={false}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
      />,
    );
    expect(markup).toContain("pinned by content hash at dispatch");
    expect(markup).toContain("2 agent steps");
  });

  it("discloses bounded review context when a reviewer step is present", () => {
    const withReview = {
      ...plan,
      steps: [
        ...plan.steps,
        {
          id: "review",
          objective: "review the implementation",
          roles: ["reviewer"],
          dependencies: ["impl-0"],
          target: {
            providerInstanceId: "fictional-orbit",
            providerModelId: "orbit-nova-9",
            agentProfile: "reviewer",
          },
        },
      ],
    } satisfies PlanPreviewProps["plan"];
    const markup = renderToStaticMarkup(
      <PlanPreview
        plan={withReview}
        busy={false}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onRevise={vi.fn()}
      />,
    );
    expect(markup).toContain("12,000 character budget");
    expect(markup).toContain("inspect that worktree");
    expect(markup).toContain("not a token saving");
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

describe("ProjectsPanel", () => {
  it("labels a stalled run and offers to open it", () => {
    const overview = {
      projectId: "project-1",
      workspaceRoot: "C:/repo",
      worktrees: [],
      runs: [],
      attention: [{ kind: "stalled", planId: "plan-1", stepId: "impl-0", detail: "silent for 4m" }],
    } as unknown as ProjectOverviewWire;
    const markup = renderToStaticMarkup(
      <ProjectsPanel
        projects={[{ projectId: "project-1", workspaceRoot: "C:/repo" }]}
        overview={overview}
        busy={false}
        onArchive={vi.fn()}
        onOpenRun={vi.fn()}
      />,
    );
    expect(markup).toContain("Run has gone silent");
    expect(markup).toContain("Open run");
    expect(markup).toContain("silent for 4m");
  });
});

describe("ProvidersPanel", () => {
  it("shows provider status, model count, and the actionable diagnostic", () => {
    const markup = renderToStaticMarkup(
      <ProvidersPanel
        providers={[
          {
            instanceId: "codex",
            displayName: "Codex",
            status: "error",
            enabled: true,
            installed: true,
            detail: "~/.codex/config.toml:8: unknown variant 'default'",
            models: [{ slug: "gpt-5.3-codex", available: true }],
          },
          {
            instanceId: "cursor",
            displayName: "Cursor",
            status: "disabled",
            enabled: false,
            installed: false,
            models: [],
          },
        ]}
      />,
    );
    expect(markup).toContain("Codex");
    expect(markup).toContain("Error");
    expect(markup).toContain("config.toml");
    expect(markup).toContain("1 model available");
    expect(markup).toContain("Off in settings: Cursor.");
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

  it("shows a handoff header and session effort without the rest of the prompt", () => {
    const reviewRun = {
      ...run,
      run: {
        ...run.run,
        reasoningEffort: "high",
        message:
          "review: verify the implementer change\nReview handoff (dependencies: 1; patch included: 80 chars; patch omitted: 50000 chars).\n\nSECRET_PATCH diff --git a/.env b/.env",
      },
    };
    const markup = renderToStaticMarkup(
      <RunPanel run={reviewRun} onAnswer={vi.fn()} onCancel={vi.fn()} onRecover={vi.fn()} />,
    );
    expect(markup).toContain("Review handoff");
    expect(markup).toContain("patch included: 80 chars");
    expect(markup).toContain("set when this session started");
    expect(markup).not.toContain("SECRET_PATCH");
    expect(markup).not.toContain(".env");
    expect(markup).not.toContain("review: verify the implementer change");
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

  it("offers a force-terminate control for a silent running run", () => {
    const runningRun = { ...run, run: { ...run.run, state: "running" } };
    const markup = renderToStaticMarkup(
      <RunPanel
        run={runningRun}
        onAnswer={vi.fn()}
        onCancel={vi.fn()}
        onRecover={vi.fn()}
        onForceTerminate={vi.fn()}
      />,
    );
    expect(markup).toContain("Force terminate a silent run");
    expect(markup).toContain("may still be running");
    expect(markup).toContain("worktree stays locked");
    expect(markup).toContain("Force terminate as cancelled");
  });

  it("does not offer force-terminate when no handler is wired", () => {
    const runningRun = { ...run, run: { ...run.run, state: "running" } };
    const markup = renderToStaticMarkup(
      <RunPanel run={runningRun} onAnswer={vi.fn()} onCancel={vi.fn()} onRecover={vi.fn()} />,
    );
    expect(markup).not.toContain("Force terminate a silent run");
  });

  it("offers a provider-stop recheck for a quarantined worktree", () => {
    const quarantinedRun = {
      ...run,
      run: {
        ...run.run,
        state: "cancelled",
        errorDetail: "provider stop unconfirmed, worktree remains locked",
      },
    };
    const markup = renderToStaticMarkup(
      <RunPanel
        run={quarantinedRun}
        onAnswer={vi.fn()}
        onCancel={vi.fn()}
        onRecover={vi.fn()}
        onConfirmProviderStop={vi.fn()}
      />,
    );
    expect(markup).toContain("Recheck provider and unlock if stopped");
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

  it("renders worktree git state, attention, and runs", () => {
    const markup = renderToStaticMarkup(
      <ProjectsPanel projects={projects} overview={overview} busy={false} onArchive={vi.fn()} />,
    );
    expect(markup).toContain("wt-impl");
    expect(markup).toContain('data-slot="tooltip-trigger">feature · abc1234');
    expect(markup).toContain("2 changed");
    expect(markup).toContain("1 ahead, 0 behind");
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
      <ProjectsPanel projects={projects} overview={overview} busy={false} onArchive={onArchive} />,
    );
    // The archive control is a plain "Archive"/"Restore" flag toggle; no delete
    // or clean wording is ever shown.
    expect(markup).not.toContain("Delete");
    expect(markup).not.toContain("Clean");
  });

  it("renders an empty state when there are no projects", () => {
    const markup = renderToStaticMarkup(
      <ProjectsPanel projects={[]} overview={null} busy={false} onArchive={vi.fn()} />,
    );
    expect(markup).toContain("No projects yet. Add a named project and link its folder in Chats.");
  });
});
