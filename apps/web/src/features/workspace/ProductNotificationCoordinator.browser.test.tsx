import { describe, expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";
import type { ProjectOverviewWire } from "./productApi";

const state = vi.hoisted(() => ({
  enabled: true,
  focused: true,
  visible: "visible",
  activity: vi.fn(),
  add: vi.fn(),
  close: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("./productApi", () => ({
  productApi: { sessionActivity: state.activity },
}));
vi.mock("~/components/ui/toast", () => ({
  sessionToastManager: { add: state.add, close: state.close },
}));
vi.mock("~/hooks/useSettings", () => ({
  useClientSettings: (select: (settings: { inAppNotificationsEnabled: boolean }) => unknown) =>
    select({ inAppNotificationsEnabled: state.enabled }),
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
}));
import {
  ProductNotificationCoordinator,
  projectSessionAlerts,
} from "./ProductNotificationCoordinator";

const overview = (projectId = "a", status = "running"): ProjectOverviewWire => ({
  projectId,
  workspaceRoot: `C:/projects/${projectId}`,
  worktrees: [],
  attention: [],
  runs: [
    {
      runId: `run-${projectId}`,
      planId: `plan-${projectId}`,
      stepId: "implementation",
      state: status,
      providerInstanceId: "codex-personal",
      providerModelId: "model",
      createdAt: "2026-10-11T00:00:00Z",
    },
  ],
});
function setup(): Disposable {
  vi.resetAllMocks();
  Object.assign(state, { enabled: true, focused: true, visible: "visible" });
  state.activity.mockResolvedValue([overview("a"), overview("b")]);
  let id = 0;
  state.add.mockImplementation(() => `pill-${++id}`);
  const stack = new DisposableStack();
  stack.use(fakeTimers());
  stack.use(
    vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => state.visible as DocumentVisibilityState),
  );
  stack.use(vi.spyOn(document, "hasFocus").mockImplementation(() => state.focused));
  return stack;
}
const coordinator = () => render(<ProductNotificationCoordinator />, { router: false });
async function poll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
}

describe("project session alerts", () => {
  it("does not replay existing attention or completions on initial load", () => {
    expect(
      projectSessionAlerts(undefined, {
        ...overview("a", "completed"),
        attention: [{ kind: "blocked-on-permission", planId: "plan-a", stepId: "implementation" }],
      }),
    ).toEqual([]);
  });
  it("reports changed questions and completions once, without treating review readiness as approval", () => {
    const previous = {
      ...overview(),
      attention: [
        {
          kind: "blocked-on-question",
          planId: "plan-a",
          stepId: "implementation",
          detail: "First question",
        },
      ],
    };
    const current = {
      ...overview("a", "completed"),
      attention: [
        { ...previous.attention[0]!, detail: "Second question" },
        { kind: "ready-for-review", planId: "plan-a" },
      ],
    };
    expect(projectSessionAlerts(previous, current).map((alert) => alert.title)).toEqual([
      "Question for you",
      "Agent finished",
    ]);
    expect(projectSessionAlerts(current, current)).toEqual([]);
  });
  it("ignores running, cancellation and unchanged requests", () => {
    const previous = {
      ...overview(),
      attention: [{ kind: "blocked-on-permission", planId: "plan-a" }],
    };
    expect(
      projectSessionAlerts(previous, { ...previous, runs: overview("a", "cancelled").runs }),
    ).toEqual([]);
  });
  it("notifies a different request ID even when the state and detail stay the same", () => {
    const previous = {
      ...overview(),
      attention: [{ kind: "blocked-on-question", planId: "plan-a", requestId: "q-1" }],
    };
    const current = { ...previous, attention: [{ ...previous.attention[0]!, requestId: "q-2" }] };
    expect(projectSessionAlerts(previous, current)).toHaveLength(1);
  });
});

describe("global workspace notification monitoring", () => {
  it("shows concurrent projects once and opens the exact project and session using read-only APIs", async () => {
    using _env = setup();
    await using _screen = await coordinator();
    state.activity.mockResolvedValue([
      {
        ...overview("a"),
        attention: [{ kind: "blocked-on-permission", planId: "plan-a", stepId: "implementation" }],
      },
      overview("b", "completed"),
    ]);
    await poll();
    await poll();
    expect(state.add).toHaveBeenCalledTimes(2);
    expect(state.add.mock.calls[0]![0]).toMatchObject({
      title: "Permission needed",
      description: "a · codex-personal · implementation",
    });
    state.add.mock.calls[0]![0].actionProps.onClick();
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/workspace",
      search: {
        workspaceProjectId: "a",
        planId: "plan-a",
        stepId: "implementation",
        notification: "pill-1",
      },
    });
    expect(state.close).toHaveBeenCalledWith("pill-1");
  });
  it("establishes a fresh baseline after a disconnected activity feed", async () => {
    using _env = setup();
    await using _screen = await coordinator();
    state.activity.mockRejectedValueOnce(new Error("offline"));
    await poll();
    state.activity.mockResolvedValue([overview("a", "completed"), overview("b", "completed")]);
    await poll();
    expect(state.add).not.toHaveBeenCalled();
  });
  it.each(["hidden", "blurred", "disabled"])(
    "respects %s without replaying old events",
    async (condition) => {
      using _env = setup();
      await using screen = await coordinator();
      if (condition === "hidden") state.visible = "hidden";
      if (condition === "blurred") state.focused = false;
      if (condition === "disabled") {
        state.enabled = false;
        await screen.rerender(<ProductNotificationCoordinator />);
      }
      state.activity.mockResolvedValue([overview("a", "completed"), overview("b", "completed")]);
      await poll();
      Object.assign(state, { enabled: true, focused: true, visible: "visible" });
      await screen.rerender(<ProductNotificationCoordinator />);
      await poll();
      expect(state.add).not.toHaveBeenCalled();
    },
  );
  it("never overlaps polls and ignores a response after unmount", async () => {
    using _env = setup();
    let resolve!: (value: ProjectOverviewWire[]) => void;
    state.activity.mockImplementation(
      () =>
        new Promise<ProjectOverviewWire[]>((done) => {
          resolve = done;
        }),
    );
    await using screen = await coordinator();
    await poll();
    await poll();
    expect(state.activity).toHaveBeenCalledTimes(1);
    await screen.unmount();
    resolve([overview("a", "completed")]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(state.add).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
