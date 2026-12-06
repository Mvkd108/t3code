export type AgentProfileKind =
  | "planner"
  | "prompt-creator"
  | "implementer"
  | "reviewer"
  | "researcher"
  | "custom";

export interface AgentProfile {
  readonly id: string;
  readonly kind: AgentProfileKind;
  readonly label: string;
  readonly description?: string;
}

export const AGENT_PROFILE_KINDS: ReadonlySet<AgentProfileKind> = new Set<AgentProfileKind>([
  "planner",
  "prompt-creator",
  "implementer",
  "reviewer",
  "researcher",
  "custom",
]);

export function isAgentProfileKind(value: string): value is AgentProfileKind {
  return AGENT_PROFILE_KINDS.has(value as AgentProfileKind);
}
