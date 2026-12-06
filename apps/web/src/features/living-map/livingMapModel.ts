import type {
  PlanWire,
  ProjectInfoWire,
  ProjectSessionActivityWire,
} from "../workspace/productApi";
import { projectName } from "../workspace/workspacePresentation";

export type AgentKind = "claude" | "codex" | "antigravity" | "orchestrator" | "other";
export type AgentMood = "work" | "ask" | "done" | "idle" | "calm";
export type LaneTone = "needs" | "live" | "unreviewed" | "accepted" | "stopped";

export interface LivingLane {
  readonly key: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly planId: string;
  readonly stepId: string;
  readonly runId: string;
  readonly chat: string;
  readonly part: string;
  readonly agent: AgentKind;
  readonly agentName: string;
  readonly model: string;
  readonly tone: LaneTone;
  readonly mood: AgentMood;
  readonly status: string;
  readonly startedAt: number;
  readonly endedAt: number | null;
}

export interface LivingProject {
  readonly projectId: string;
  readonly name: string;
  readonly lanes: ReadonlyArray<LivingLane>;
  readonly liveCount: number;
  readonly needsCount: number;
}

export type NeedKind =
  | "question"
  | "permission"
  | "plan-approval"
  | "recovery"
  | "review"
  | "failed"
  | "other";

export interface NeedItem {
  readonly key: string;
  readonly kind: NeedKind;
  readonly projectId: string;
  readonly projectName: string;
  readonly planId: string;
  readonly stepId: string | null;
  readonly requestId: string | null;
  readonly chat: string;
  readonly part: string;
  readonly agent: AgentKind;
  readonly agentName: string;
  readonly model: string;
  readonly headline: string;
  readonly detail: string | null;
}

export interface LivingEvent {
  readonly key: string;
  readonly at: number;
  readonly agent: AgentKind;
  readonly part: string;
  readonly what: string;
  readonly tone: "plain" | "needs" | "good";
}

export interface LivingMap {
  readonly projects: ReadonlyArray<LivingProject>;
  readonly needs: ReadonlyArray<NeedItem>;
  readonly unreviewed: ReadonlyArray<LivingLane>;
  readonly lanes: ReadonlyArray<LivingLane>;
  readonly events: ReadonlyArray<LivingEvent>;
  readonly liveCount: number;
  readonly now: number;
}

const RECENT_MS = 24 * 60 * 60 * 1000;

const AGENT_NAMES: Record<AgentKind, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  orchestrator: "Orchestrator",
  other: "Agent",
};

const LIVE_STATES = new Set(["prepared", "dispatching", "accepted", "running"]);
const STARTING_STATES = new Set(["prepared", "dispatching", "accepted"]);

const NEED_KINDS: Record<string, NeedKind> = {
  "blocked-on-question": "question",
  "blocked-on-permission": "permission",
  "awaiting-approval": "plan-approval",
  "needs-recovery-decision": "recovery",
  "stale-evidence": "review",
  "acceptance-blocked": "review",
  stalled: "recovery",
  failed: "failed",
};

const NEED_STATUS: Record<string, string> = {
  "blocked-on-question": "Has a question for you",
  "blocked-on-permission": "Needs your permission",
  "awaiting-approval": "Plan waiting for your OK",
  "needs-recovery-decision": "Stopped unexpectedly",
  "stale-evidence": "Changed since it was checked",
  "acceptance-blocked": "Can’t be accepted yet",
  stalled: "Has gone quiet",
  failed: "Failed",
};

export function agentKindOf(providerInstanceId: string): AgentKind {
  const id = providerInstanceId.toLowerCase();
  if (id.includes("claude")) return "claude";
  if (id.includes("codex")) return "codex";
  if (id.includes("antigravity") || id.includes("gemini")) return "antigravity";
  return "other";
}

export function agentDisplayName(kind: AgentKind): string {
  return AGENT_NAMES[kind];
}

function sentence(text: string | undefined, fallback: string): string {
  const firstLine = (text ?? "").trim().split(/\r?\n/)[0]?.trim() ?? "";
  return firstLine.length > 0 ? firstLine : fallback;
}

function partOf(plan: PlanWire | undefined, stepId: string): string {
  const step = plan?.steps.find((candidate) => candidate.id === stepId);
  if (step) return sentence(step.objective, "One part of the plan");
  return "One part of the plan";
}

function chatOf(plan: PlanWire | undefined): string {
  return plan ? sentence(plan.objective, "Untitled chat") : "Untitled chat";
}

function attentionKey(planId: string, stepId: string | undefined): string {
  return `${planId}::${stepId ?? ""}`;
}

function laneTone(state: string, accepted: boolean, needsAttention: boolean): LaneTone {
  if (needsAttention) return "needs";
  if (LIVE_STATES.has(state)) return "live";
  if (state === "completed") return accepted ? "accepted" : "unreviewed";
  if (state.startsWith("blocked") || state === "needs-recovery-decision") return "needs";
  return "stopped";
}

function laneStatus(state: string, tone: LaneTone, attentionKind: string | undefined): string {
  if (attentionKind) return NEED_STATUS[attentionKind] ?? "Needs you";
  if (tone === "live") return STARTING_STATES.has(state) ? "Starting" : "Working";
  if (tone === "unreviewed") return "Finished · waiting for your review";
  if (tone === "accepted") return "Accepted";
  if (tone === "needs") return "Needs you";
  if (state === "cancelled") return "Stopped by you";
  if (state === "failed") return "Failed";
  return "Stopped";
}

const MOODS: Record<LaneTone, AgentMood> = {
  needs: "ask",
  live: "work",
  unreviewed: "calm",
  accepted: "done",
  stopped: "idle",
};

const TONE_ORDER: Record<LaneTone, number> = {
  needs: 0,
  live: 1,
  unreviewed: 2,
  accepted: 3,
  stopped: 4,
};

export function buildLivingMap(input: {
  readonly activity: ReadonlyArray<ProjectSessionActivityWire>;
  readonly projects: ReadonlyArray<ProjectInfoWire>;
  readonly plans: ReadonlyMap<string, PlanWire>;
  readonly now: number;
}): LivingMap {
  const titles = new Map(input.projects.map((project) => [project.projectId, project.title]));
  const projects: LivingProject[] = [];
  const needs: NeedItem[] = [];
  const events: LivingEvent[] = [];

  for (const snapshot of input.activity) {
    const name = projectName(snapshot.workspaceRoot, titles.get(snapshot.projectId));
    const attentionByStep = new Map<string, string>();
    for (const item of snapshot.attention) {
      if (item.stepId) attentionByStep.set(attentionKey(item.planId, item.stepId), item.kind);
    }

    const lanes: LivingLane[] = [];
    for (const run of snapshot.runs) {
      const startedAt = Date.parse(run.createdAt);
      const endedAt = run.terminalAt ? Date.parse(run.terminalAt) : null;
      const attentionKind = attentionByStep.get(attentionKey(run.planId, run.stepId));
      const tone = laneTone(run.state, run.accepted === true, attentionKind !== undefined);
      const recent = endedAt === null || input.now - endedAt < RECENT_MS;
      if (!recent && tone !== "needs") continue;
      const plan = input.plans.get(run.planId);
      const agent = agentKindOf(run.providerInstanceId);
      const lane: LivingLane = {
        key: `${snapshot.projectId}:${run.runId}`,
        projectId: snapshot.projectId,
        projectName: name,
        planId: run.planId,
        stepId: run.stepId,
        runId: run.runId,
        chat: chatOf(plan),
        part: partOf(plan, run.stepId),
        agent,
        agentName: AGENT_NAMES[agent],
        model: run.providerModelId,
        tone,
        mood: MOODS[tone],
        status: laneStatus(run.state, tone, attentionKind),
        startedAt,
        endedAt,
      };
      lanes.push(lane);
      events.push({
        key: `${lane.key}:start`,
        at: startedAt,
        agent,
        part: lane.part,
        what: `${lane.agentName} started`,
        tone: "plain",
      });
      if (endedAt !== null) {
        events.push({
          key: `${lane.key}:end`,
          at: endedAt,
          agent,
          part: lane.part,
          what:
            run.state === "completed"
              ? run.accepted === true
                ? `${lane.agentName}'s work was accepted`
                : `${lane.agentName} says it finished`
              : run.state === "cancelled"
                ? "Stopped"
                : `${lane.agentName} failed`,
          tone:
            run.state === "completed"
              ? run.accepted === true
                ? "good"
                : "plain"
              : run.state === "cancelled"
                ? "plain"
                : "needs",
        });
      }
    }
    lanes.sort(
      (left, right) =>
        TONE_ORDER[left.tone] - TONE_ORDER[right.tone] || right.startedAt - left.startedAt,
    );

    for (const item of snapshot.attention) {
      const run = item.stepId
        ? snapshot.runs.find(
            (candidate) => candidate.planId === item.planId && candidate.stepId === item.stepId,
          )
        : undefined;
      const plan = input.plans.get(item.planId);
      const agent = run ? agentKindOf(run.providerInstanceId) : "orchestrator";
      const kind = NEED_KINDS[item.kind] ?? "other";
      needs.push({
        key: `${snapshot.projectId}:${item.kind}:${item.planId}:${item.stepId ?? ""}:${item.requestId ?? ""}`,
        kind,
        projectId: snapshot.projectId,
        projectName: name,
        planId: item.planId,
        stepId: item.stepId ?? null,
        requestId: item.requestId ?? null,
        chat: chatOf(plan),
        part: item.stepId ? partOf(plan, item.stepId) : "The whole plan",
        agent,
        agentName: AGENT_NAMES[agent],
        model: run?.providerModelId ?? "",
        headline: NEED_STATUS[item.kind] ?? "Needs you",
        detail: item.detail ?? null,
      });
    }

    projects.push({
      projectId: snapshot.projectId,
      name,
      lanes,
      liveCount: lanes.filter((lane) => lane.tone === "live").length,
      needsCount: snapshot.attention.length,
    });
  }

  projects.sort(
    (left, right) =>
      right.needsCount - left.needsCount ||
      right.liveCount - left.liveCount ||
      left.name.localeCompare(right.name),
  );
  const lanes = projects.flatMap((project) => project.lanes);
  events.sort((left, right) => right.at - left.at);

  return {
    projects,
    needs,
    unreviewed: lanes.filter((lane) => lane.tone === "unreviewed"),
    lanes,
    events: events.slice(0, 40),
    liveCount: lanes.filter((lane) => lane.tone === "live").length,
    now: input.now,
  };
}
