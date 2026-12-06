import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { EMPTY_OVERRIDES } from "../adaptive-workspace-v2/operatorControls";
import { loadOverrides, readLayoutLog, recordLayoutEvent, saveOverrides } from "./layoutLog";

describe("layout log", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });
  });

  it("keeps overrides per project and ignores corrupt entries", () => {
    const pinned = {
      ...EMPTY_OVERRIDES,
      mode: "standard" as const,
      pinnedBlocks: [{ blockId: "agent-activity" as const, region: "primary" as const }],
    };
    saveOverrides("a", pinned);
    expect(loadOverrides("a")).toEqual(pinned);
    expect(loadOverrides("b")).toEqual(EMPTY_OVERRIDES);
    localStorage.setItem("rw.adaptive.overrides.v1.c", "{not json");
    expect(loadOverrides("c")).toEqual(EMPTY_OVERRIDES);
  });

  it("appends timestamped events and caps the log", () => {
    for (let i = 0; i < 2005; i++)
      recordLayoutEvent("a", { type: "mode-changed", mode: "adaptive" });
    const log = readLayoutLog();
    expect(log).toHaveLength(2000);
    expect(log[0]).toMatchObject({ projectId: "a", event: { type: "mode-changed" } });
    expect(Number.isNaN(Date.parse(log[0]!.at))).toBe(false);
  });
});
