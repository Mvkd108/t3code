import type { AgentKind, AgentMood } from "./livingMapModel";

const EYE: Record<AgentKind, string> = {
  claude: "#3a2414",
  codex: "#9fe3ff",
  antigravity: "#2c1748",
  orchestrator: "#0b3a26",
  other: "#0b151c",
};

const FEELING: Record<AgentMood, string> = {
  calm: "ready",
  work: "working",
  ask: "has a question",
  done: "finished",
  idle: "waiting",
};

const NAME: Record<AgentKind, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  orchestrator: "Orchestrator",
  other: "Agent",
};

const SMILE = "M27.5 41.5Q32 46 36.5 41.5";
const SMALL_MOUTH = "M29.5 42.5Q32 44.5 34.5 42.5";
const FLAT_MOUTH = "M29 43H35";

function Body({ kind }: { readonly kind: AgentKind }) {
  if (kind === "claude") {
    return (
      <g>
        <path d="M32 1L34 6.4L39.5 8L34 9.6L32 15L30 9.6L24.5 8L30 6.4Z" fill="var(--lm-claude)" />
        <circle cx="32" cy="35" r="24" fill="var(--lm-claude)" />
        <circle cx="18.5" cy="41" r="3.6" fill="var(--lm-claude-cheek)" opacity=".5" />
        <circle cx="45.5" cy="41" r="3.6" fill="var(--lm-claude-cheek)" opacity=".5" />
      </g>
    );
  }
  if (kind === "codex") {
    return (
      <g>
        <path d="M32 14V6.5" stroke="var(--lm-codex)" strokeWidth="3" strokeLinecap="round" />
        <circle cx="32" cy="5" r="3.6" fill="var(--lm-codex)" />
        <rect x="9" y="13" width="46" height="43" rx="13" fill="var(--lm-codex)" />
        <rect x="14.5" y="20" width="35" height="28" rx="9" fill="var(--lm-codex-screen)" />
      </g>
    );
  }
  if (kind === "antigravity") {
    return (
      <g>
        <path
          d="M11 34C11 20 20.5 10 32 10S53 20 53 34V51C53 54.5 49.5 55.5 47.5 53L44 49.5L40 54L36 49.5L32 54L28 49.5L24 54L20 49.5L16.5 53C14.5 55.5 11 54.5 11 51Z"
          fill="var(--lm-antigravity)"
        />
        <circle cx="18.5" cy="41" r="3.4" fill="var(--lm-antigravity-cheek)" opacity=".45" />
        <circle cx="45.5" cy="41" r="3.4" fill="var(--lm-antigravity-cheek)" opacity=".45" />
      </g>
    );
  }
  if (kind === "orchestrator") {
    return (
      <g>
        <circle cx="32" cy="35" r="23" fill="var(--lm-mint)" />
        <path
          d="M8 34A24 24 0 0 1 56 34"
          stroke="var(--lm-orch-ink)"
          strokeWidth="3"
          fill="none"
          strokeLinecap="round"
        />
        <rect x="4" y="29" width="7" height="13" rx="3.5" fill="var(--lm-orch-ink)" />
        <rect x="53" y="29" width="7" height="13" rx="3.5" fill="var(--lm-orch-ink)" />
        <path
          d="M56.5 41C56 49 51 52 45 52"
          stroke="var(--lm-orch-ink)"
          strokeWidth="2.5"
          fill="none"
          strokeLinecap="round"
        />
        <circle cx="44" cy="52" r="2.8" fill="var(--lm-orch-ink)" />
      </g>
    );
  }
  return (
    <g>
      <circle cx="32" cy="35" r="24" fill="var(--lm-other)" />
      <circle cx="18.5" cy="41" r="3.4" fill="var(--lm-other-cheek)" opacity=".5" />
      <circle cx="45.5" cy="41" r="3.4" fill="var(--lm-other-cheek)" opacity=".5" />
    </g>
  );
}

function Eyes({ mood, eye }: { readonly mood: AgentMood; readonly eye: string }) {
  if (mood === "done") {
    return (
      <g stroke={eye} strokeWidth="2.8" fill="none" strokeLinecap="round">
        <path d="M21 34.5Q25 29 29 34.5" />
        <path d="M35 34.5Q39 29 43 34.5" />
      </g>
    );
  }
  if (mood === "idle") {
    return (
      <g stroke={eye} strokeWidth="2.6" fill="none" strokeLinecap="round">
        <path d="M21 34Q25 36.5 29 34" />
        <path d="M35 34Q39 36.5 43 34" />
      </g>
    );
  }
  return (
    <g data-lm={mood === "work" ? "blink" : undefined}>
      <ellipse cx="25" cy="33" rx="3" ry="3.7" fill={eye} />
      <ellipse cx="39" cy="33" rx="3" ry="3.7" fill={eye} />
      <circle cx="26" cy="31.6" r="1" fill="var(--lm-white)" opacity=".85" />
      <circle cx="40" cy="31.6" r="1" fill="var(--lm-white)" opacity=".85" />
    </g>
  );
}

function Badge({ mood }: { readonly mood: AgentMood }) {
  if (mood === "ask") {
    return (
      <g>
        <circle
          cx="53"
          cy="11"
          r="9"
          fill="var(--lm-coral)"
          stroke="var(--lm-bg)"
          strokeWidth="2.5"
        />
        <path d="M53 6.5V12" stroke="var(--lm-white)" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="53" cy="15.2" r="1.5" fill="var(--lm-white)" />
      </g>
    );
  }
  if (mood === "done") {
    return (
      <g>
        <circle
          cx="53"
          cy="11"
          r="9"
          fill="var(--lm-mint)"
          stroke="var(--lm-bg)"
          strokeWidth="2.5"
        />
        <path
          d="M49 11.2L52 14L57.2 8.4"
          stroke="var(--lm-on-mint)"
          strokeWidth="2.4"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    );
  }
  if (mood === "idle") {
    return (
      <g fill="var(--lm-dim)" fontFamily="system-ui, sans-serif" fontWeight="700">
        <text x="50" y="13" fontSize="11">
          z
        </text>
        <text x="57" y="6" fontSize="8">
          z
        </text>
      </g>
    );
  }
  return null;
}

export function AgentAvatar({
  kind,
  mood,
  size,
  decorative = false,
}: {
  readonly kind: AgentKind;
  readonly mood: AgentMood;
  readonly size: number;
  readonly decorative?: boolean;
}) {
  const eye = EYE[kind];
  const mouth = mood === "ask" ? SMALL_MOUTH : mood === "idle" ? FLAT_MOUTH : SMILE;
  return (
    <svg
      data-lm="avatar"
      data-kind={kind}
      viewBox="0 0 64 64"
      width={size}
      height={size}
      overflow="visible"
      {...(decorative
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": `${NAME[kind]}, ${FEELING[mood]}` })}
    >
      <g data-lm={kind === "antigravity" ? "float" : undefined}>
        <Body kind={kind} />
        <Eyes mood={mood} eye={eye} />
        <path d={mouth} stroke={eye} strokeWidth="2.4" fill="none" strokeLinecap="round" />
      </g>
      <Badge mood={mood} />
    </svg>
  );
}
