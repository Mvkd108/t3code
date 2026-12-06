import type { AiLayoutMode } from "../adaptive-workspace-v2/aiLayout";
import {
  EMPTY_OVERRIDES,
  type AdaptiveWorkspaceEvent,
  type OperatorOverrides,
} from "../adaptive-workspace-v2/operatorControls";

const LOG_KEY = "rw.layout-log.v1";
const LOG_CAP = 2000;
const overridesKey = (projectId: string) => `rw.adaptive.overrides.v1.${projectId}`;

export interface LayoutLogEntry {
  readonly at: string;
  readonly projectId: string;
  readonly event: AdaptiveWorkspaceEvent;
}

export function readLayoutLog(): LayoutLogEntry[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as LayoutLogEntry[]) : [];
  } catch {
    return [];
  }
}

export function recordLayoutEvent(projectId: string, event: AdaptiveWorkspaceEvent): void {
  try {
    const log = readLayoutLog();
    log.push({ at: new Date().toISOString(), projectId, event });
    localStorage.setItem(LOG_KEY, JSON.stringify(log.slice(-LOG_CAP)));
  } catch {
    // Storage blocked or full: measurement is best-effort.
  }
}

export function loadOverrides(projectId: string): OperatorOverrides {
  if (!projectId) return EMPTY_OVERRIDES;
  try {
    const parsed = JSON.parse(
      localStorage.getItem(overridesKey(projectId)) ?? "null",
    ) as Partial<OperatorOverrides> | null;
    if (!parsed || (parsed.mode !== "adaptive" && parsed.mode !== "standard")) {
      return EMPTY_OVERRIDES;
    }
    return {
      mode: parsed.mode,
      pinnedBlocks: Array.isArray(parsed.pinnedBlocks) ? parsed.pinnedBlocks : [],
      pinnedView: typeof parsed.pinnedView === "string" ? parsed.pinnedView : null,
    };
  } catch {
    return EMPTY_OVERRIDES;
  }
}

export function saveOverrides(projectId: string, overrides: OperatorOverrides): void {
  if (!projectId) return;
  try {
    localStorage.setItem(overridesKey(projectId), JSON.stringify(overrides));
  } catch {
    // Storage blocked: the layout simply resets next time.
  }
}

export interface AiLayoutSettings {
  readonly mode: AiLayoutMode;
  readonly instanceId: string;
  readonly model: string;
}

const AI_KEY = "rw.ai-layout.v1";
const AI_OFF: AiLayoutSettings = { mode: "off", instanceId: "", model: "" };

/** AI layouts are off unless the operator turned them on on this machine. */
export function loadAiLayoutSettings(): AiLayoutSettings {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(AI_KEY) ?? "null",
    ) as Partial<AiLayoutSettings> | null;
    if (!parsed || !["off", "shadow", "suggest"].includes(parsed.mode ?? "")) return AI_OFF;
    return {
      mode: parsed.mode as AiLayoutMode,
      instanceId: typeof parsed.instanceId === "string" ? parsed.instanceId : "",
      model: typeof parsed.model === "string" ? parsed.model : "",
    };
  } catch {
    return AI_OFF;
  }
}

export function saveAiLayoutSettings(settings: AiLayoutSettings): void {
  try {
    localStorage.setItem(AI_KEY, JSON.stringify(settings));
  } catch {
    // Storage blocked: the setting lasts for this window only.
  }
}

/** Hands the operator the log as a JSON file. */
export function exportLayoutLog(): void {
  const blob = new Blob([JSON.stringify(readLayoutLog(), null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `layout-log-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}
