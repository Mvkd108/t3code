import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { reactHookHarness } from "~/test/reactHookHarness";

const testState = vi.hoisted(() => ({
  effects: [] as Array<() => unknown>,
  projects: vi.fn(),
  providers: vi.fn(),
  overview: vi.fn(),
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const { reactHookHarness: hooks } = await import("~/test/reactHookHarness");
  return {
    ...actual,
    useCallback: hooks.useCallback,
    useMemo: hooks.useMemo,
    useRef: hooks.useRef,
    useState: hooks.useState,
    useEffect: (effect: () => unknown) => {
      testState.effects.push(effect);
    },
  };
});
vi.mock("react/compiler-runtime", async () => ({
  c: (await import("~/test/reactHookHarness")).reactHookHarness.useMemoCache,
}));
vi.mock("./productApi", () => ({
  productApi: {
    projects: testState.projects,
    providers: testState.providers,
    projectOverview: testState.overview,
  },
}));
import { useAdaptiveWorkspace } from "./adaptiveWorkspaceState";
import type { ProjectOverviewWire } from "./productApi";

function renderState() {
  reactHookHarness.beginRender();
  return useAdaptiveWorkspace();
}

beforeEach(() => {
  reactHookHarness.reset();
  testState.effects.length = 0;
  vi.resetAllMocks();
  testState.providers.mockResolvedValue([]);
});

describe("review workspace data boundaries", () => {
  it("shows a catalogue failure instead of an empty project/inbox success", async () => {
    testState.projects.mockRejectedValue(new Error("connection unavailable"));
    renderState();
    testState.effects[0]!();
    await Promise.resolve();
    await Promise.resolve();
    expect(renderState().error).toBe("Could not load projects: connection unavailable");
    testState.projects.mockResolvedValue([{ projectId: "a", workspaceRoot: "C:/a" }]);
    await renderState().refreshProjectOverview();
    expect(renderState().error).toBeNull();
    expect(renderState().selectedProjectId).toBe("a");
  });
  it("ignores an old project's response after the operator switches projects", async () => {
    let resolveOverview!: (overview: ProjectOverviewWire) => void;
    testState.overview.mockImplementation(
      () =>
        new Promise<ProjectOverviewWire>((resolve) => {
          resolveOverview = resolve;
        }),
    );
    let state = renderState();
    state.selectProject("a");
    state = renderState();
    const refresh = state.refreshProjectOverview();
    state.selectProject("b");
    resolveOverview({
      projectId: "a",
      workspaceRoot: "C:/a",
      worktrees: [],
      runs: [],
      attention: [],
    });
    await refresh;
    state = renderState();
    expect(state.selectedProjectId).toBe("b");
    expect(state.overview).toBeNull();
    expect(state.facts).toBeNull();
  });
  it("marks a failed overview unavailable and recovers on a successful refresh", async () => {
    let state = renderState();
    state.selectProject("a");
    state = renderState();
    testState.overview.mockRejectedValueOnce(new Error("offline"));
    await state.refreshProjectOverview();
    state = renderState();
    expect(state.overview).toBeNull();
    expect(state.error).toContain("offline");
    testState.overview.mockResolvedValue({
      projectId: "a",
      workspaceRoot: "C:/a",
      worktrees: [],
      runs: [],
      attention: [],
    });
    await state.refreshProjectOverview();
    state = renderState();
    expect(state.error).toBeNull();
    expect(state.overview?.projectId).toBe("a");
  });
});
