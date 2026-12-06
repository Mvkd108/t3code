import type { DecisionEntry } from "./generateRecipe";
import type { OperatorOverrides } from "./operatorControls";
import type { BlockId, ReasonCode, Recipe, RecipeBlock } from "./recipeSchema";

export type CustodyFocus = "plan" | "run" | "changes" | "checks" | "acceptance";

const STORY: Record<
  ReasonCode,
  { readonly sentence: string; readonly focus: CustodyFocus | null }
> = {
  "empty-workspace": { sentence: "Nothing has started, so only the way in is shown.", focus: null },
  "awaiting-approval": { sentence: "Plan first: it is waiting for your approval.", focus: "plan" },
  "plan-approved": { sentence: "Plan first: you approved it.", focus: "plan" },
  "plan-rejected": { sentence: "Plan first: you rejected it.", focus: "plan" },
  "run-running": { sentence: "Run first: a step is working.", focus: "run" },
  "operator-question-pending": {
    sentence: "Questions first: the agent is waiting on your answer.",
    focus: "run",
  },
  "operator-permission-pending": {
    sentence: "Permissions first: the agent is waiting on your decision.",
    focus: "run",
  },
  "pre-delivery-failure": {
    sentence: "Next steps first: the dispatch failed before delivery.",
    focus: "run",
  },
  "confirmed-rejection": {
    sentence: "Next steps first: the provider rejected the request.",
    focus: "run",
  },
  "ambiguous-delivery": {
    sentence: "Recovery first: it is unclear whether the request was delivered.",
    focus: "run",
  },
  "recovery-decision-required": {
    sentence: "Recovery first: the run needs your decision.",
    focus: "run",
  },
  "run-cancelled": { sentence: "Pipeline first: the run was cancelled.", focus: "run" },
  "completed-unverified": {
    sentence: "Verification first: the agent says it finished, and Git has not confirmed it.",
    focus: "changes",
  },
  "small-change-set": {
    sentence: "One file at a time: the change is small enough to read closely.",
    focus: "changes",
  },
  "medium-change-set": {
    sentence: "The diff sits below the essentials: the change is medium-sized.",
    focus: "changes",
  },
  "large-change-set": {
    sentence: "Change map first: the change is too large to read file by file.",
    focus: "changes",
  },
  "required-check-failed": { sentence: "Checks first: a required check failed.", focus: "checks" },
  "advisory-check-failed": {
    sentence: "Advisory checks raised: one of them failed.",
    focus: "checks",
  },
  "stale-evidence": {
    sentence: "Freshness first: the worktree changed after the evidence was captured.",
    focus: "changes",
  },
  "conflict-present": {
    sentence: "Conflicts first: they must be resolved before acceptance.",
    focus: "changes",
  },
  "blocking-finding": {
    sentence: "Findings first: a blocking review finding is open.",
    focus: "changes",
  },
  "correction-pending": {
    sentence: "Corrections first: a correction run is pending.",
    focus: "changes",
  },
  "verified-evidence": {
    sentence: "Acceptance first: the change is verified and waiting for you.",
    focus: "acceptance",
  },
  "evidence-current": { sentence: "The evidence is current.", focus: "acceptance" },
  "change-accepted": { sentence: "You accepted this change.", focus: "acceptance" },
  "change-rejected": { sentence: "You asked for corrections.", focus: "acceptance" },
  "agent-working": { sentence: "The agent is working.", focus: "run" },
  "agent-stalled": {
    sentence: "Agent activity first: it may have gone silent.",
    focus: "run",
  },
  "no-action-needed": { sentence: "Nothing needs a decision right now.", focus: null },
  "critical-block-forced": {
    sentence: "A safety block was raised to the top.",
    focus: null,
  },
  "standard-fallback": {
    sentence: "The standard layout is shown because the adaptive one failed its own check.",
    focus: null,
  },
};

/** Supporting codes never lead the story while a more specific rule fired. */
const SUPPORTING: ReadonlySet<ReasonCode> = new Set([
  "no-action-needed",
  "critical-block-forced",
  "evidence-current",
  "agent-working",
]);

export interface LayoutStory {
  readonly sentence: string;
  readonly focus: CustodyFocus | null;
  readonly code: ReasonCode | null;
}

/** The rule that shaped the layout, told in one sentence. */
export function layoutStory(
  trace: readonly DecisionEntry[],
  overrides: Pick<OperatorOverrides, "mode" | "pinnedBlocks" | "pinnedView">,
): LayoutStory {
  const pinned = overrides.pinnedBlocks.length > 0 || overrides.pinnedView !== null;
  const suffix = pinned ? " Your pins are applied." : "";
  if (overrides.mode === "standard") {
    return {
      sentence: `Standard layout: every block in its usual place.${suffix}`,
      focus: null,
      code: null,
    };
  }
  const fallback = trace.find((entry) => entry.code === "standard-fallback");
  const lead =
    fallback ??
    [...trace]
      .filter((entry) => !SUPPORTING.has(entry.code))
      .sort((a, b) => a.priority - b.priority)[0] ??
    [...trace].sort((a, b) => a.priority - b.priority)[0];
  if (!lead)
    return { sentence: `Nothing needs a decision right now.${suffix}`, focus: null, code: null };
  const story = STORY[lead.code];
  return { sentence: `${story.sentence}${suffix}`, focus: story.focus, code: lead.code };
}

/**
 * The block that earns the lead slot: the first featured block in reading
 * order, skipping the next-action block because the fixed frame already says it.
 */
export function leadBlockId(recipe: Recipe): BlockId | null {
  const order = ["critical", "primary"] as const;
  for (const region of order) {
    const lead = recipe.blocks.find(
      (block: RecipeBlock) =>
        block.region === region &&
        block.prominence === "featured" &&
        block.blockId !== "next-action",
    );
    if (lead) return lead.blockId;
  }
  return null;
}
