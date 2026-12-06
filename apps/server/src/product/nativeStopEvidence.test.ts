import { describe, expect, it } from "vite-plus/test";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import { AT, projection, run } from "../../../../packages/harness-t3/src/testing.ts";
import { operationTerminalEvidence } from "./nativeStopEvidence.ts";

const nativeThread: OrchestrationV2ProviderThread = {
  id: ProviderThreadId.make("native-thread"),
  driver: ProviderDriverKind.make("codex"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerSessionId: null,
  appThreadId: null,
  ownerNodeId: null,
  nativeThreadRef: null,
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: 1,
  lastRunOrdinal: 1,
  handoffIds: [],
  forkedFrom: null,
  pendingBackgroundTasks: [],
  createdAt: AT,
  updatedAt: AT,
};

function stopped(acknowledged = true) {
  const value = projection({
    runs: [run("current", "interrupted")],
    providerThreads: [nativeThread],
  });
  return {
    ...value,
    providerTurns: value.providerTurns.map((turn) => ({
      ...turn,
      providerTerminalObserved: acknowledged,
    })),
  };
}

describe("native operation terminal evidence", () => {
  it("refuses interruption intent and accepts the provider-origin exact turn receipt", () => {
    expect(operationTerminalEvidence(stopped(false), "current-run")).toBeUndefined();
    expect(operationTerminalEvidence(stopped(), "current-run")?.failedBeforeStart).toBe(false);
  });
  it("does not borrow another operation's receipt", () => {
    const value = stopped();
    expect(
      operationTerminalEvidence({ ...value, runs: [run("other", "interrupted")] }, "other-run"),
    ).toBeUndefined();
  });
  it("keeps the writer while native background work remains", () => {
    const value = stopped();
    expect(
      operationTerminalEvidence(
        {
          ...value,
          providerThreads: [
            { ...nativeThread, pendingBackgroundTasks: [{ taskId: "shell", kind: "command" }] },
          ],
        },
        "current-run",
      ),
    ).toBeUndefined();
    expect(
      operationTerminalEvidence(
        { ...value, providerThreads: [{ ...nativeThread, status: "active" }] },
        "current-run",
      ),
    ).toBeUndefined();
  });
  it("fails closed on unavailable and deleted identities", () => {
    const value = stopped();
    expect(operationTerminalEvidence(value, "missing")).toBeUndefined();
    expect(
      operationTerminalEvidence(
        { ...value, thread: { ...value.thread, deletedAt: AT } },
        "current-run",
      ),
    ).toBeUndefined();
  });
  it("recognizes a rejected start with no provider turn, without inventing native usage", () => {
    const value = projection({
      runs: [{ ...run("current", "failed"), providerStartRejected: true }],
      attempts: [],
      providerTurns: [],
    });
    expect(operationTerminalEvidence(value, "current-run")).toEqual({ failedBeforeStart: true });
    expect(
      operationTerminalEvidence({ ...value, runs: [run("current", "running")] }, "current-run"),
    ).toBeUndefined();
    expect(
      operationTerminalEvidence({ ...value, runs: [run("current", "failed")] }, "current-run"),
    ).toBeUndefined();
  });
});
