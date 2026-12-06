import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";

import { observeResize } from "~/lib/observeResize";
import { productApi, type RunSummaryWire } from "../workspace/productApi";
import { AgentAvatar } from "./AgentAvatar";
import type { LivingLane, LivingMap } from "./livingMapModel";

const X0 = 60;
const NOW_INSET = 64;
const MIN_WIDTH = 440;
const WINDOW_MS = 6 * 60 * 60 * 1000;
const TOP = 36;
const LANE_GAP = 46;
const BAND_GAP = 60;
const LABEL_MAX_RATIO = 0.56;

const AGENT_COLOR: Record<LivingLane["agent"], string> = {
  claude: "#f5c38e",
  codex: "#6fc6ff",
  antigravity: "#c3a5ff",
  orchestrator: "#3ef0a4",
  other: "#9fb1ba",
};

function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

function reviewSearch(lane: { projectId: string; planId: string; stepId: string | null }) {
  return {
    workspaceProjectId: lane.projectId,
    planId: lane.planId,
    ...(lane.stepId ? { stepId: lane.stepId } : {}),
  };
}

interface LaneShape {
  readonly lane: LivingLane;
  readonly y: number;
  readonly mainY: number;
  readonly startX: number;
  readonly headX: number;
  readonly forked: boolean;
}

interface BandShape {
  readonly projectId: string;
  readonly name: string;
  readonly sub: string;
  readonly mainY: number;
}

function layout(map: LivingMap, now: number, width: number) {
  const nowX = width - NOW_INSET;
  const windowStart = now - WINDOW_MS;
  const xAt = (at: number) =>
    X0 + (Math.max(0, Math.min(WINDOW_MS, at - windowStart)) / WINDOW_MS) * (nowX - X0);
  const bands: BandShape[] = [];
  const lanes: LaneShape[] = [];
  let y = TOP;
  for (const project of map.projects) {
    const count = project.lanes.length;
    const mainY = y + Math.max(1, count) * LANE_GAP + 8;
    project.lanes.forEach((lane, index) => {
      const laneY = y + index * LANE_GAP + 26;
      const forked = lane.startedAt > windowStart;
      lanes.push({
        lane,
        y: laneY,
        mainY,
        startX: forked ? xAt(lane.startedAt) : X0,
        headX: Math.max(xAt(lane.endedAt ?? now), (forked ? xAt(lane.startedAt) : X0) + 46),
        forked,
      });
    });
    bands.push({
      projectId: project.projectId,
      name: project.name,
      sub:
        `${count} ${count === 1 ? "PART" : "PARTS"}` +
        (project.liveCount ? ` · ${project.liveCount} WORKING` : " · QUIET") +
        (project.needsCount ? ` · ${project.needsCount} NEEDS YOU` : ""),
      mainY,
    });
    y = mainY + BAND_GAP;
  }
  const height = Math.max(260, y - BAND_GAP + 40);
  const ticks: Array<{ x: number; label: string }> = [];
  const firstHour = new Date(windowStart);
  firstHour.setMinutes(0, 0, 0);
  for (let at = firstHour.getTime() + 3600000; at < now; at += 3600000) {
    ticks.push({ x: xAt(at), label: clockTime(at) });
  }
  return { bands, lanes, height, ticks, nowX };
}

function lanePath(shape: LaneShape): string {
  if (!shape.forked) return `M${X0 - 20} ${shape.y}H${shape.headX}`;
  const { startX, mainY, y, headX } = shape;
  return `M${startX} ${mainY}C${startX + 26} ${mainY} ${startX + 12} ${y} ${startX + 40} ${y}H${headX}`;
}

function mergePath(shape: LaneShape): string {
  const { headX, y, mainY } = shape;
  return `M${headX} ${y}C${headX + 34} ${y} ${headX + 24} ${mainY} ${headX + 64} ${mainY}`;
}

function MapCanvas({
  map,
  selectedKey,
  onSelect,
}: {
  readonly map: LivingMap;
  readonly selectedKey: string | null;
  readonly onSelect: (key: string) => void;
}) {
  const [measured, setMeasured] = useState(0);
  const empty = map.projects.length === 0;
  const measure = (element: HTMLDivElement | null) => {
    if (!element) return;
    return observeResize(element, (entries) => {
      setMeasured(Math.round(entries.at(-1)?.contentRect.width ?? 0));
    });
  };
  const width = Math.max(MIN_WIDTH, measured);
  const { bands, lanes, height, ticks, nowX } = layout(map, map.now, width);

  if (empty) {
    return (
      <div data-lm="empty">
        <p>No work yet.</p>
        <p data-lm="dim">Start a task in Classic review and it will show up here as a lane.</p>
        <Link to="/workspace" data-lm="btn">
          Open Classic review
        </Link>
      </div>
    );
  }

  return (
    <div data-lm="map-scroll" ref={measure}>
      <div data-lm="map" style={{ width, height }}>
        <svg
          data-lm="map-svg"
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          aria-hidden="true"
        >
          <defs>
            <pattern id="lm-grid" width="20" height="20" patternUnits="userSpaceOnUse">
              <path d="M20 0H0V20" fill="none" stroke="var(--lm-grid)" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width={width} height={height} fill="url(#lm-grid)" />
          {ticks.map((tick) => (
            <g key={tick.label}>
              <path d={`M${tick.x} 22V${height}`} stroke="var(--lm-tick)" strokeWidth="1" />
              <text x={tick.x + 4} y="15" data-lm="svg-tick">
                {tick.label}
              </text>
            </g>
          ))}
          <path d={`M${nowX} 22V${height}`} stroke="var(--lm-mint)" strokeOpacity=".55" />
          <rect x={nowX - 24} y="4" width="48" height="15" rx="2" fill="var(--lm-mint)" />
          <text x={nowX} y="15" textAnchor="middle" data-lm="svg-now">
            NOW
          </text>
          {bands.map((band) => (
            <g key={band.projectId}>
              <path d={`M40 ${band.mainY}H${width}`} stroke="var(--lm-main)" strokeWidth="2.2" />
              <text x="44" y={band.mainY + 16} data-lm="svg-band">
                {band.name.toUpperCase()}
              </text>
              <text x="44" y={band.mainY + 28} data-lm="svg-sub">
                {band.sub}
              </text>
            </g>
          ))}
          {lanes.map((shape) => {
            const { lane } = shape;
            const color = AGENT_COLOR[lane.agent];
            const dim = selectedKey !== null && selectedKey !== lane.key;
            const d = lanePath(shape);
            return (
              <g key={lane.key} data-lm={dim ? "lane lane-dim" : "lane"}>
                <path d={d} fill="none" stroke={color} strokeWidth="9" strokeOpacity=".08" />
                <path
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeWidth="2"
                  strokeDasharray={lane.tone === "stopped" ? "2 6" : undefined}
                  strokeLinecap="round"
                />
                {lane.tone === "needs" ? (
                  <path
                    d={`M${shape.headX} ${shape.y}H${nowX}`}
                    stroke="var(--lm-coral)"
                    strokeWidth="2"
                    strokeDasharray="2 5"
                  />
                ) : null}
                {lane.tone === "accepted" ? (
                  <path
                    d={mergePath(shape)}
                    fill="none"
                    stroke="var(--lm-mint)"
                    strokeWidth="1.5"
                    strokeDasharray="5 4"
                  />
                ) : null}
                {lane.tone === "needs" ? (
                  <circle
                    data-lm="pulse"
                    cx={shape.headX}
                    cy={shape.y}
                    r="6"
                    fill="none"
                    stroke="var(--lm-coral)"
                    strokeWidth="2"
                  />
                ) : null}
                <circle
                  cx={shape.headX}
                  cy={shape.y}
                  r={lane.tone === "stopped" ? 3 : 5}
                  fill={
                    lane.tone === "needs" ? "#ff5a43" : lane.tone === "accepted" ? "#3ef0a4" : color
                  }
                />
                {lane.tone === "live" ? (
                  <circle data-lm="flow" r="2.2" fill={color}>
                    <animateMotion dur="2.8s" repeatCount="indefinite" path={d} />
                  </circle>
                ) : null}
              </g>
            );
          })}
        </svg>
        {lanes.map((shape) => {
          const { lane } = shape;
          const left = Math.min(shape.forked ? shape.startX + 46 : X0 + 6, width * LABEL_MAX_RATIO);
          const dim = selectedKey !== null && selectedKey !== lane.key;
          return (
            <button
              key={lane.key}
              type="button"
              data-lm={[
                "label",
                lane.tone === "needs" ? "label-needs" : "",
                dim ? "label-dim" : "",
                selectedKey === lane.key ? "label-on" : "",
              ].join(" ")}
              style={{ left, top: shape.y - 30, maxWidth: width - left - 16 }}
              onClick={() => onSelect(lane.key)}
              aria-pressed={selectedKey === lane.key}
              aria-label={`${lane.part}, ${lane.agentName}, ${lane.status}`}
            >
              <AgentAvatar kind={lane.agent} mood={lane.mood} size={18} decorative />
              <span data-lm="label-text">{lane.part}</span>
              {lane.tone === "needs" ? <span data-lm="key coral">NEEDS YOU</span> : null}
              {lane.tone === "unreviewed" ? <span data-lm="key">TO REVIEW</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function runNotes(
  summary: RunSummaryWire,
): ReadonlyArray<{ id: string; at: string; text: string }> {
  const notes: Array<{ id: string; at: string; text: string }> = [];
  for (const event of summary.events) {
    if (event.kind === "activity" || event.kind === "tool-activity") {
      notes.push({ id: event.id, at: event.at, text: event.summary });
    } else if (event.kind === "question") {
      notes.push({ id: event.id, at: event.at, text: `Asked: ${event.prompt}` });
    } else if (event.kind === "failed") {
      notes.push({ id: event.id, at: event.at, text: `Failed: ${event.error}` });
    } else if (event.kind === "completed") {
      notes.push({ id: event.id, at: event.at, text: "Said it finished" });
    }
  }
  return notes.slice(-8).reverse();
}

function LaneDetail({
  lane,
  onClose,
}: {
  readonly lane: LivingLane;
  readonly onClose: () => void;
}) {
  const [summary, setSummary] = useState<RunSummaryWire | null>(null);
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected run's event history from the product server when the selection changes
  useEffect(() => {
    let cancelled = false;
    productApi.getRun(lane.planId, lane.stepId).then(
      (result) => {
        if (!cancelled) setSummary(result);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [lane.planId, lane.stepId]);

  const folder = summary?.run.worktreePath.replaceAll("\\", "/").split("/").at(-1);
  return (
    <section data-lm="pane">
      <div data-lm="ph">
        <span>This part</span>
        <button type="button" data-lm="link" onClick={onClose}>
          Close
        </button>
      </div>
      <div data-lm="pb detail">
        <div data-lm="detail-head">
          <AgentAvatar kind={lane.agent} mood={lane.mood} size={48} />
          <div data-lm="stack">
            <span data-lm="dim small">Part of “{lane.chat}”</span>
            <span data-lm="detail-title">{lane.part}</span>
            <span data-lm="dim small">
              {lane.agentName} · {lane.model} · {lane.projectName}
            </span>
          </div>
        </div>
        <div data-lm={`status tone-${lane.tone}`}>{lane.status}</div>
        <div data-lm="kv">
          <span data-lm="dim">Started</span>
          <span data-lm="mono">{clockTime(lane.startedAt)}</span>
          {lane.endedAt !== null ? (
            <>
              <span data-lm="dim">Ended</span>
              <span data-lm="mono">{clockTime(lane.endedAt)}</span>
            </>
          ) : null}
          {folder ? (
            <>
              <span data-lm="dim">Working copy</span>
              <span data-lm="mono ell">{folder}</span>
            </>
          ) : null}
        </div>
        <div data-lm="sub-h">What it has been doing</div>
        {failed ? <p data-lm="dim small">Couldn’t load its history.</p> : null}
        {summary === null && !failed ? <p data-lm="dim small">Loading…</p> : null}
        {summary !== null && runNotes(summary).length === 0 ? (
          <p data-lm="dim small">Nothing reported yet.</p>
        ) : null}
        {summary !== null ? (
          <ol data-lm="notes">
            {runNotes(summary).map((note) => (
              <li key={note.id}>
                <span data-lm="mono dim">{clockTime(Date.parse(note.at))}</span>
                <span>{note.text}</span>
              </li>
            ))}
          </ol>
        ) : null}
        <Link to="/workspace" search={reviewSearch(lane)} data-lm="btn">
          Open in Classic review
        </Link>
      </div>
    </section>
  );
}

export function TerminalView({ map }: { readonly map: LivingMap }) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected = map.lanes.find((lane) => lane.key === selectedKey) ?? null;
  const agents = map.lanes.filter((lane) => lane.tone === "live" || lane.tone === "needs");
  const firstNeed = map.needs[0] ?? null;

  return (
    <div data-lm="cols">
      <aside data-lm="col" aria-label="Projects and agents">
        <section data-lm="pane">
          <div data-lm="ph">
            <span>Projects</span>
            <span>{map.projects.length}</span>
          </div>
          <div data-lm="pb">
            {map.projects.map((project) => (
              <div data-lm="proj" key={project.projectId}>
                <span
                  data-lm={
                    project.needsCount ? "led led-needs" : project.liveCount ? "led" : "led led-off"
                  }
                  aria-hidden="true"
                />
                <span data-lm="ell strong">{project.name}</span>
                <span data-lm="mono dim">{project.lanes.length}</span>
                <span data-lm={project.liveCount ? "mono mint" : "mono dim"}>
                  {project.liveCount} live
                </span>
              </div>
            ))}
          </div>
        </section>
        <section data-lm="pane grow">
          <div data-lm="ph">
            <span>Agents</span>
            <span>{map.liveCount} working</span>
          </div>
          <div data-lm="pb scroll">
            {agents.length === 0 ? <p data-lm="dim small">No agent is working.</p> : null}
            {agents.map((lane) => (
              <button
                type="button"
                data-lm="agent"
                key={lane.key}
                onClick={() => setSelectedKey(lane.key)}
              >
                <AgentAvatar kind={lane.agent} mood={lane.mood} size={28} />
                <span data-lm="stack min0">
                  <span data-lm="ell strong">{lane.part}</span>
                  <span data-lm="ell dim small">
                    {lane.agentName} · {lane.model}
                  </span>
                </span>
                <span data-lm={lane.tone === "needs" ? "tag tag-needs" : "tag"}>
                  {lane.tone === "needs" ? "NEEDS YOU" : "LIVE"}
                </span>
              </button>
            ))}
          </div>
        </section>
      </aside>

      <main data-lm="center">
        <div data-lm="mapbar">
          <span data-lm="mono dim">ALL PROJECTS · LAST 6 HOURS</span>
          <span data-lm="legend">
            <span>
              <i style={{ background: AGENT_COLOR.claude }} />
              Claude
            </span>
            <span>
              <i style={{ background: AGENT_COLOR.codex }} />
              Codex
            </span>
            <span>
              <i style={{ background: AGENT_COLOR.antigravity }} />
              Antigravity
            </span>
            <span>
              <i style={{ background: "#ff5a43" }} />
              Needs you
            </span>
          </span>
        </div>
        <MapCanvas
          map={map}
          selectedKey={selectedKey}
          onSelect={(key) => setSelectedKey((current) => (current === key ? null : key))}
        />
      </main>

      <aside data-lm="col" aria-label="Needs you, waiting for review and activity">
        {selected ? (
          <LaneDetail key={selected.key} lane={selected} onClose={() => setSelectedKey(null)} />
        ) : null}
        {firstNeed ? (
          <section data-lm="pane alarm">
            <div data-lm="ph">
              <span data-lm="row">
                <span data-lm="led led-needs" aria-hidden="true" />
                Needs you
              </span>
              <span>{map.needs.length}</span>
            </div>
            <div data-lm="pb need">
              <div data-lm="row top-align">
                <AgentAvatar kind={firstNeed.agent} mood="ask" size={36} />
                <span data-lm="stack min0">
                  <span data-lm="strong">{firstNeed.headline}</span>
                  <span data-lm="ell small">{firstNeed.part}</span>
                  <span data-lm="ell dim small">
                    in “{firstNeed.chat}” · {firstNeed.projectName}
                  </span>
                </span>
              </div>
              {firstNeed.detail ? <p data-lm="q">{firstNeed.detail}</p> : null}
              <Link to="/living-map" search={{ view: "deck" }} data-lm="go">
                GO THROUGH WHAT NEEDS ME
              </Link>
            </div>
          </section>
        ) : (
          <section data-lm="pane">
            <div data-lm="ph">
              <span>Needs you</span>
              <span>0</span>
            </div>
            <div data-lm="pb">
              <p data-lm="dim small">Nothing is waiting on you.</p>
            </div>
          </section>
        )}
        <section data-lm="pane">
          <div data-lm="ph">
            <span>Waiting for your review</span>
            <span>{map.unreviewed.length}</span>
          </div>
          <div data-lm="pb">
            {map.unreviewed.length === 0 ? (
              <p data-lm="dim small">Nothing finished is waiting.</p>
            ) : null}
            {map.unreviewed.map((lane) => (
              <div data-lm="ready" key={lane.key}>
                <AgentAvatar kind={lane.agent} mood="calm" size={26} decorative />
                <span data-lm="stack min0 flex1">
                  <span data-lm="ell strong">{lane.part}</span>
                  <span data-lm="ell dim small">
                    {lane.agentName} says it’s finished · not accepted yet
                  </span>
                </span>
                <Link to="/workspace" search={reviewSearch(lane)} data-lm="btn btn-sm">
                  Review
                </Link>
              </div>
            ))}
          </div>
        </section>
        <section data-lm="pane grow">
          <div data-lm="ph">
            <span>Activity</span>
            <span>newest first</span>
          </div>
          <div data-lm="pb scroll">
            {map.events.map((event) => (
              <div data-lm="ev" key={event.key}>
                <span data-lm="mono dim">{clockTime(event.at)}</span>
                <i style={{ background: AGENT_COLOR[event.agent] }} aria-hidden="true" />
                <span data-lm="ell">
                  <span
                    data-lm={
                      event.tone === "needs" ? "coral" : event.tone === "good" ? "mint" : undefined
                    }
                  >
                    {event.what}
                  </span>{" "}
                  <span data-lm="dim">{event.part}</span>
                </span>
              </div>
            ))}
          </div>
        </section>
      </aside>
    </div>
  );
}
