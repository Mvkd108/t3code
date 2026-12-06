import { describe, expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render, type Screen } from "../../../test/render";
import type { AdaptiveWorkspaceState } from "./adaptiveWorkspaceState";

const state = vi.hoisted(() => ({
  projectId: "a",
  facts: null as AdaptiveWorkspaceState["facts"],
  overview: null as AdaptiveWorkspaceState["overview"],
  search: {} as Record<string, string>,
  providers: vi.fn(),
  history: vi.fn(),
  loadPlan: vi.fn(),
  start: vi.fn(),
  message: vi.fn(),
  reconcile: vi.fn(),
  getRun: vi.fn(),
  error: vi.fn(),
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useSearch: (() => state.search) as never,
  Link: "a" as never,
}));
vi.mock("./WorkspaceShell", () => ({
  WorkspaceShell: ({
    children,
    modelPicker,
    onSelectTab,
    onOpenPlan,
  }: {
    children: React.ReactNode;
    modelPicker: React.ReactNode;
    onSelectTab: (tab: string) => void;
    onOpenPlan: (id: string) => void;
  }) => (
    <div>
      {modelPicker}
      {["command", "plan", "run", "frameworks"].map((tab) => (
        <button key={tab} onClick={() => onSelectTab(tab)}>
          {tab}
        </button>
      ))}
      <button onClick={() => onOpenPlan("one")}>Open first plan</button>
      <button onClick={() => onOpenPlan("two")}>Open second plan</button>
      {children}
    </div>
  ),
}));
vi.mock("./adaptiveWorkspaceState", () => ({
  useAdaptiveWorkspace: () =>
    ({
      selectedProjectId: state.projectId,
      projects: [
        { projectId: "a", workspaceRoot: "C:/a" },
        { projectId: "b", workspaceRoot: "C:/b" },
      ],
      overview: state.overview,
      runs: [],
      runDetail: null,
      selectedRunKey: null,
      selectedRun: null,
      facts: state.facts,
      overrides: { mode: "standard" },
      providers: [],
      aiLayout: { mode: "off", instanceId: "", model: "" },
      setAiLayout: vi.fn(),
      aiCandidate: undefined,
      aiStatus: null,
      busyActions: new Set(),
      error: null,
      notice: null,
      announce: { error: state.error },
      selectProject: vi.fn(),
      selectRun: vi.fn(),
    }) as unknown as AdaptiveWorkspaceState,
}));
vi.mock("./productApi", () => ({
  productApi: {
    providers: state.providers,
    listPlanRuns: state.history,
    loadPlan: state.loadPlan,
    startConversation: state.start,
    sendMessage: state.message,
    reconcileRuns: state.reconcile,
    getRun: state.getRun,
    getPipeline: vi.fn().mockResolvedValue(null),
    getConversation: vi.fn().mockResolvedValue({ messages: [] }),
  },
}));
vi.mock("./frameworkBuilder", () => ({ FrameworkBuilderPanel: () => <p>Template builder</p> }));
vi.mock("./affordabilityPanel", () => ({ AffordabilityPanel: () => null }));
vi.mock("./reviewDetailPanel", () => ({ ReviewDetailPanel: () => null }));
vi.mock("../adaptive-workspace-v2/AdaptiveWorkspaceSurface", () => ({
  AdaptiveWorkspaceSurface: () => <p>Review safety controls</p>,
}));
import { fixtureFacts } from "../adaptive-workspace-v2/fixtures";
vi.mock("./workspacePanels", () => ({
  PlanPreview: ({ plan }: { plan: { objective: string } }) => <p>{plan.objective}</p>,
  PipelinePanel: () => null,
  ProjectsPanel: () => null,
  ProvidersPanel: () => null,
  BudgetPanel: () => null,
  RunPanel: () => null,
}));
import { WorkspacePage } from "./WorkspacePage";

function setup(): Disposable {
  vi.resetAllMocks();
  state.projectId = "a";
  state.facts = null;
  state.overview = null;
  state.search = {};
  state.providers.mockResolvedValue([
    {
      instanceId: "codex",
      displayName: "Personal",
      enabled: true,
      status: "ready",
      models: [{ slug: "model", name: "Model", available: true }],
    },
  ]);
  state.history.mockResolvedValue([]);
  state.loadPlan.mockImplementation(async (id) => ({ planId: id, objective: `Plan ${id}` }));
  state.reconcile.mockResolvedValue([]);
  state.start.mockResolvedValue({});
  state.message.mockResolvedValue({});
  return fakeTimers();
}
const workspace = () => render(<WorkspacePage />, { router: false });
function contents(screen: Screen) {
  return screen.container.textContent ?? "";
}
async function click(screen: Screen, label: string) {
  const button = [...screen.container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === label,
  );
  expect(button, label).toBeDefined();
  await act(() => button!.click());
}
async function pressSend(screen: Screen, times = 1) {
  const textarea = screen.container.querySelector("textarea");
  expect(textarea).not.toBeNull();
  await act(() => {
    for (let press = 0; press < times; press++) {
      textarea!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      );
    }
  });
}
async function enterObjective(screen: Screen) {
  await click(screen, "command");
  await screen.getByRole("textbox").fill("Fix a bug");
}

describe("daily-use workspace failures and project changes", () => {
  it("opens templates from the idle project without sending a model request", async () => {
    using _env = setup();
    state.facts = fixtureFacts("empty-workspace");
    state.overview = {
      projectId: "a",
      workspaceRoot: "C:/a",
      worktrees: [],
      runs: [],
      attention: [],
    };
    await using screen = await workspace();
    expect(contents(screen)).toContain("Ready for your first task");
    await click(screen, "Choose a template");
    expect(contents(screen)).toContain("Template builder");
    expect(state.start).not.toHaveBeenCalled();
    expect(state.message).not.toHaveBeenCalled();
  });
  it("keeps approval controls instead of the idle card when a plan awaits approval", async () => {
    using _env = setup();
    state.facts = fixtureFacts("awaiting-approval");
    state.overview = {
      projectId: "a",
      workspaceRoot: "C:/a",
      worktrees: [],
      runs: [],
      attention: [],
    };
    await using screen = await workspace();
    expect(contents(screen)).toContain("Review safety controls");
    expect(contents(screen)).not.toContain("Ready for your first task");
  });
  it("keeps a plan visible when history fails and recovers on retry", async () => {
    using _env = setup();
    state.history.mockRejectedValueOnce(new Error("offline"));
    await using screen = await workspace();
    await click(screen, "Open first plan");
    expect(contents(screen)).toContain("Plan one");
    expect(contents(screen)).toContain("Run history is unavailable: offline");
    await click(screen, "Retry run history");
    expect(contents(screen)).not.toContain("Run history is unavailable");
    expect(state.history).toHaveBeenCalledTimes(2);
  });
  it("ignores a late history failure from a previously viewed plan", async () => {
    using _env = setup();
    let reject!: (error: Error) => void;
    state.history.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    await using screen = await workspace();
    await click(screen, "Open first plan");
    await click(screen, "Open second plan");
    await act(() => reject(new Error("old plan offline")));
    expect(contents(screen)).toContain("Plan two");
    expect(contents(screen)).not.toContain("old plan offline");
  });
  it("keeps the latest selected plan when an older plan lookup completes late", async () => {
    using _env = setup();
    let resolve!: (plan: unknown) => void;
    state.loadPlan.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await using screen = await workspace();
    await click(screen, "Open first plan");
    await click(screen, "Open second plan");
    await act(() => resolve({ planId: "one", objective: "Plan one" }));
    expect(contents(screen)).toContain("Plan two");
    expect(contents(screen)).not.toContain("Plan one");
  });
  it("handles account-catalogue failure, blocks sending and offers retry", async () => {
    using _env = setup();
    state.providers.mockRejectedValueOnce(new Error("offline"));
    await using screen = await workspace();
    await enterObjective(screen);
    expect(contents(screen)).toContain("Could not load accounts and models: offline");
    await pressSend(screen);
    expect(state.start).not.toHaveBeenCalled();
    await click(screen, "Retry accounts");
    await click(screen, "Ask the coordinator");
    expect(state.start).toHaveBeenCalledTimes(1);
  });
  it("never follows another project's run from the global reconciliation feed", async () => {
    using _env = setup();
    state.reconcile.mockResolvedValue([
      { runId: "foreign-plan", stepId: "impl", state: "running" },
    ]);
    await using screen = await workspace();
    await click(screen, "run");
    expect(state.getRun).not.toHaveBeenCalled();
    expect(contents(screen)).not.toContain("foreign-plan");
  });
  it("preserves the full model ID when a provider uses namespaced model slugs", async () => {
    using _env = setup();
    state.providers.mockResolvedValue([
      {
        instanceId: "open-models",
        enabled: true,
        status: "ready",
        models: [{ slug: "vendor/model", name: "Model", available: true }],
      },
    ]);
    await using screen = await workspace();
    await enterObjective(screen);
    await click(screen, "Ask the coordinator");
    expect(state.start).toHaveBeenCalledWith(
      expect.objectContaining({
        coordinatorModel: { providerInstanceId: "open-models", providerModelId: "vendor/model" },
      }),
    );
  });
  it("clears project-specific plans and starts a new conversation after a project switch", async () => {
    using _env = setup();
    await using screen = await workspace();
    await enterObjective(screen);
    await click(screen, "Ask the coordinator");
    await click(screen, "Open first plan");
    state.projectId = "b";
    await screen.rerender(<WorkspacePage />);
    expect(contents(screen)).not.toContain("Plan one");
    await enterObjective(screen);
    await click(screen, "Ask the coordinator");
    expect(state.message).not.toHaveBeenCalled();
    expect(state.start).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: "b" }));
  });
  it("does not paint a late coordinator reply in the newly selected project or send twice", async () => {
    using _env = setup();
    let resolve!: (reply: unknown) => void;
    state.start.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await using screen = await workspace();
    await enterObjective(screen);
    await pressSend(screen, 2);
    expect(state.start).toHaveBeenCalledTimes(1);
    state.projectId = "b";
    await screen.rerender(<WorkspacePage />);
    await act(() => resolve({ draftPlan: { planId: "old", objective: "Old project plan" } }));
    expect(contents(screen)).not.toContain("Old project plan");
    expect(state.history).not.toHaveBeenCalledWith("old");
  });
});
