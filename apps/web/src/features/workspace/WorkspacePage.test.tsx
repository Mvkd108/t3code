import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/components/ui/badge", () => ({ Badge: "span" }));
vi.mock("~/components/ui/button", () => ({ Button: "button" }));
vi.mock("~/components/ui/input", () => ({ Input: "input" }));
vi.mock("~/components/ui/separator", () => ({ Separator: "hr" }));

import { PlanPreview, RunPanel, type PlanPreviewProps } from "./WorkspacePage";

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
  const run = {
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
      { kind: "message-accepted", at: "2026-09-11T00:00:00.000Z" },
      { kind: "question", at: "2026-09-11T00:00:00.001Z" },
    ],
  };

  it("renders the run state and surfaces pending questions", () => {
    const markup = renderToStaticMarkup(
      <RunPanel run={run} onAnswer={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(markup).toContain("Waiting on you");
    expect(markup).toContain("fictional-orbit/orbit-nova-9");
    expect(markup).toContain("The agent asked a question");
  });

  it("renders an empty state when no run is selected", () => {
    const markup = renderToStaticMarkup(
      <RunPanel run={null} onAnswer={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(markup).toContain("No run selected yet.");
  });
});
