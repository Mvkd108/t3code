/**
 * Adaptive Workspace V2 — deterministic recipe generator.
 *
 * A pure function from facts to a recipe plus an explainable decision trace.
 * The same facts and policy version always produce the same recipe, so the
 * operator can audit why a panel moved. Rules are ordered by priority and
 * every applied rule records a human label and a templated reason code — never
 * model chain-of-thought.
 *
 * File quantity alone never decides the layout: risk, findings, evidence
 * freshness, conflicts, pending operator input, and the required next action
 * all outrank change size.
 */

import {
  acceptanceAllowed,
  changedFileCount,
  evidenceIsCurrent,
  hasBlockingFindings,
  hasFailedAdvisoryChecks,
  hasFailedRequiredChecks,
  hasProductActivity,
  needsRecovery,
  requiredNextAction,
  type AdaptiveWorkspaceFacts,
} from "./facts";
import { ADAPTIVE_POLICY, GENERATOR_VERSION, POLICY_VERSION } from "./policies";
import {
  blockMeta,
  BLOCK_REGISTRY,
  mustPlaceInCriticalRegion,
  requiredBlocksFor,
  standardRecipe,
  validateRecipeForFacts,
  type BlockId,
  type ReasonCode,
  type Recipe,
  type RecipeProminence,
  type RecipeRegion,
} from "./recipeSchema";
import { factsFingerprint } from "./facts";

export interface DecisionEntry {
  readonly rule: string;
  readonly code: ReasonCode;
  readonly priority: number;
}

export interface RecipeDecision {
  readonly recipe: Recipe;
  readonly trace: readonly DecisionEntry[];
  readonly nextAction: ReturnType<typeof requiredNextAction>;
}

interface Placement {
  readonly blockId: BlockId;
  readonly region: RecipeRegion;
  readonly prominence: RecipeProminence;
}

const REGION_ORDER: readonly RecipeRegion[] = ["critical", "primary", "secondary", "context"];

const REGION_RANK: Record<RecipeRegion, number> = {
  critical: 0,
  primary: 1,
  secondary: 2,
  context: 3,
};

export function generateRecipe(facts: AdaptiveWorkspaceFacts): RecipeDecision {
  const placements: Placement[] = [];
  const trace: DecisionEntry[] = [];
  const codes: ReasonCode[] = [];
  const nextAction = requiredNextAction(facts);

  const add = (
    blockId: BlockId,
    region: RecipeRegion,
    prominence: RecipeProminence,
    code: ReasonCode,
    rule: string,
    priority: number,
  ) => {
    if (placements.some((placement) => placement.blockId === blockId)) return;
    placements.push({ blockId, region, prominence });
    trace.push({ rule, code, priority });
    if (!codes.includes(code)) codes.push(code);
  };

  const fileCount = changedFileCount(facts);
  const empty = !hasProductActivity(facts);

  // P10 — Empty workspace: the only thing to show is the invitation to start.
  if (empty) {
    add("next-action", "critical", "featured", "empty-workspace", "empty workspace", 10);
    add("plan-routing", "context", "compact", "empty-workspace", "empty workspace", 10);
  }

  // P20 — Ambiguous delivery / recovery decision is the top operator demand.
  if (needsRecovery(facts)) {
    const code: ReasonCode =
      facts.delivery.certainty === "ambiguous"
        ? "ambiguous-delivery"
        : "recovery-decision-required";
    add("recovery-decision", "critical", "featured", code, "recovery decision pending", 20);
  }

  // P30 — Known pre-delivery failure and confirmed rejection are terminal but
  // concrete: the operator must decide next steps.
  if (facts.delivery.certainty === "known-failed") {
    add(
      "next-action",
      "critical",
      "featured",
      "pre-delivery-failure",
      "known pre-delivery failure",
      30,
    );
    add(
      "pipeline-status",
      "primary",
      "normal",
      "pre-delivery-failure",
      "known pre-delivery failure",
      30,
    );
  }
  if (facts.delivery.certainty === "confirmed-rejected") {
    add("next-action", "critical", "featured", "confirmed-rejection", "confirmed rejection", 31);
    add("pipeline-status", "primary", "normal", "confirmed-rejection", "confirmed rejection", 31);
  }

  // P40 — Awaiting approval: the plan is the object of the operator's decision.
  if (facts.plan.approvalState === "awaiting-approval") {
    add("next-action", "critical", "featured", "awaiting-approval", "plan awaiting approval", 40);
    add("plan-routing", "primary", "featured", "awaiting-approval", "plan awaiting approval", 40);
  }

  // P50/P60 — Pending operator input can never be hidden.
  if (facts.run.state === "blocked-on-question" || facts.questions.length > 0) {
    add(
      "pending-questions",
      "critical",
      "featured",
      "operator-question-pending",
      "pending question",
      50,
    );
  }
  if (facts.run.state === "blocked-on-permission" || facts.permissions.length > 0) {
    add(
      "pending-permissions",
      "critical",
      "featured",
      "operator-permission-pending",
      "pending permission",
      60,
    );
  }

  // P70 — Running: keep the operator on the moving evidence.
  if (facts.run.state === "running" || facts.pipeline.state === "running") {
    add("next-action", "primary", "normal", "run-running", "run in flight", 70);
    add("pipeline-status", "primary", "normal", "run-running", "run in flight", 70);
  }
  if (facts.run.state === "planned" || facts.run.state === "dispatching") {
    add("pipeline-status", "primary", "normal", "run-running", "run dispatching", 75);
  }

  // P80 — Cancelled: show the terminal pipeline state.
  if (facts.run.state === "cancelled" || facts.pipeline.state === "cancelled") {
    add("pipeline-status", "primary", "normal", "run-cancelled", "run cancelled", 80);
    add("next-action", "primary", "normal", "run-cancelled", "run cancelled", 80);
  }

  // P90/P100 — Checks: a failed required check is the concrete fixable blocker.
  if (hasFailedRequiredChecks(facts)) {
    add(
      "required-checks",
      "critical",
      "featured",
      "required-check-failed",
      "failed required check",
      90,
    );
    add("next-action", "critical", "normal", "required-check-failed", "failed required check", 90);
  }
  if (hasFailedAdvisoryChecks(facts)) {
    add(
      "advisory-checks",
      "primary",
      "normal",
      "advisory-check-failed",
      "failed advisory check",
      100,
    );
  }

  // P110 — Stale evidence: nothing below proves anything about the current tree.
  if (facts.evidence.captured && (facts.evidence.stale || !facts.evidence.current)) {
    add("verification-freshness", "critical", "featured", "stale-evidence", "stale evidence", 110);
  }

  // P120 — Conflicts demand resolution before any acceptance-ready reading.
  if (facts.conflicts.length > 0) {
    add("conflicts", "critical", "featured", "conflict-present", "merge conflicts", 120);
  }

  // P130 — Blocking findings prevent an acceptance-ready presentation.
  if (hasBlockingFindings(facts)) {
    add("review-findings", "critical", "featured", "blocking-finding", "blocking finding", 130);
  }

  // P140 — A correction run is in flight or awaiting review.
  if (facts.corrections.length > 0) {
    add("correction-status", "primary", "normal", "correction-pending", "correction pending", 140);
  }

  // P150 — Completed but unverified: verification is the next operator action.
  if (facts.run.state === "complete" && facts.evidence.captured && !facts.evidence.current) {
    add(
      "next-action",
      "primary",
      "featured",
      "completed-unverified",
      "completed but unverified",
      150,
    );
    add(
      "pipeline-status",
      "secondary",
      "normal",
      "completed-unverified",
      "completed but unverified",
      150,
    );
  }

  // P160 — Verified, current, and unblocked: the change is ready for the
  // operator's final acceptance.
  if (
    facts.run.state === "complete" &&
    evidenceIsCurrent(facts) &&
    !hasBlockingFindings(facts) &&
    !hasFailedRequiredChecks(facts) &&
    facts.conflicts.length === 0
  ) {
    add(
      "verification-freshness",
      "primary",
      "normal",
      "evidence-current",
      "current verified evidence",
      160,
    );
    if (facts.acceptance.state === "accepted") {
      add("next-action", "primary", "normal", "change-accepted", "change accepted", 160);
    } else if (facts.acceptance.state === "rejected") {
      add("next-action", "primary", "normal", "change-rejected", "change rejected", 160);
    } else {
      add(
        "next-action",
        "critical",
        "featured",
        "verified-evidence",
        "verified and ready for acceptance",
        160,
      );
    }
    if (facts.acceptance.history.length > 0 || facts.acceptance.state !== "none") {
      add(
        "acceptance-history",
        "secondary",
        "normal",
        "verified-evidence",
        "acceptance history",
        160,
      );
    }
  }

  // P190/P200/P210 — Change size decides between per-file reading and the map,
  // but only after the safety states above have taken their seats.
  if (fileCount > 0 && fileCount <= ADAPTIVE_POLICY.change.smallFileCount) {
    add("focused-diff", "primary", "featured", "small-change-set", "small change set", 190);
  } else if (fileCount >= ADAPTIVE_POLICY.change.largeFileCount) {
    add("large-change-map", "primary", "featured", "large-change-set", "large change set", 200);
  } else if (fileCount > ADAPTIVE_POLICY.change.smallFileCount) {
    add("focused-diff", "secondary", "normal", "medium-change-set", "medium change set", 210);
  }

  // P220/P230 — Agent activity is advisory, but a stalled agent usually needs a look.
  if (facts.agentActivity.state === "working") {
    add("agent-activity", "secondary", "compact", "agent-working", "agent working", 220);
  } else if (facts.agentActivity.state === "stalled") {
    add("agent-activity", "primary", "normal", "agent-stalled", "agent stalled", 230);
  }

  // P240 — Guaranteed complement: what has not already led still has to appear.
  if (facts.plan.approvalState !== "none" || facts.plan.materialRisks.length > 0) {
    add("plan-routing", "secondary", "normal", "no-action-needed", "plan complement", 240);
  }
  if (facts.pipeline.state !== "none" && !facts.run.state.startsWith("running")) {
    add("pipeline-status", "secondary", "normal", "no-action-needed", "pipeline complement", 240);
  }
  if (facts.findings.length > 0) {
    add("review-findings", "secondary", "normal", "no-action-needed", "findings complement", 240);
  }
  if (facts.checks.advisory.length > 0) {
    add(
      "advisory-checks",
      "secondary",
      "normal",
      "no-action-needed",
      "advisory checks complement",
      240,
    );
  }
  if (facts.checks.required.length > 0 && !hasFailedRequiredChecks(facts)) {
    add(
      "required-checks",
      "secondary",
      "normal",
      "no-action-needed",
      "required checks complement",
      240,
    );
  }
  if (
    facts.agentActivity.state !== "none" &&
    facts.agentActivity.state !== "working" &&
    facts.agentActivity.state !== "stalled"
  ) {
    add(
      "agent-activity",
      "context",
      "compact",
      "no-action-needed",
      "agent activity complement",
      240,
    );
  }
  if (facts.evidence.captured && evidenceIsCurrent(facts)) {
    add(
      "verification-freshness",
      "secondary",
      "normal",
      "evidence-current",
      "evidence freshness complement",
      240,
    );
  }
  if (facts.acceptance.history.length > 0 && facts.acceptance.state === "none") {
    add(
      "acceptance-history",
      "context",
      "compact",
      "no-action-needed",
      "acceptance history complement",
      240,
    );
  }
  if (facts.corrections.length > 0 && facts.run.state === "complete") {
    add(
      "correction-status",
      "secondary",
      "normal",
      "correction-pending",
      "correction complement",
      240,
    );
  }

  const recipe = finalize(facts, placements, trace, codes);

  // Self-check: the generator must never emit a recipe its own validator
  // rejects. If it ever does, fall back to the deterministic standard recipe
  // so an operator never sees an invalid arrangement.
  const check = validateRecipeForFacts(recipe, facts);
  if (!check.ok) {
    const standard = standardRecipe(facts);
    trace.push({
      rule: "generator self-check failed; standard recipe used",
      code: "standard-fallback",
      priority: 1000,
    });
    return { recipe: standard, trace, nextAction };
  }

  return { recipe, trace, nextAction };
}

function finalize(
  facts: AdaptiveWorkspaceFacts,
  placements: Placement[],
  trace: DecisionEntry[],
  codes: ReasonCode[],
): Recipe {
  const byId = new Map(placements.map((placement) => [placement.blockId, placement]));

  // Force required blocks that no rule placed (defense in depth against a
  // generator bug; the validator enforces the same invariant).
  for (const blockId of requiredBlocksFor(facts)) {
    if (!byId.has(blockId)) {
      const meta = blockMeta(blockId);
      const region = mustPlaceInCriticalRegion(facts, blockId) ? "critical" : meta.defaultRegion;
      byId.set(blockId, { blockId, region, prominence: "normal" });
      trace.push({
        rule: "required block forced into the recipe",
        code: "critical-block-forced",
        priority: 900,
      });
      if (!codes.includes("critical-block-forced")) codes.push("critical-block-forced");
    }
  }

  // Critical states cannot be demoted; raise any that ended up below primary.
  for (const blockId of BLOCK_REGISTRY.map((meta) => meta.id)) {
    const placement = byId.get(blockId);
    if (placement && mustPlaceInCriticalRegion(facts, blockId) && !isPrimary(placement.region)) {
      byId.set(blockId, { ...placement, region: "critical" });
      trace.push({
        rule: "critical block raised to the critical region",
        code: "critical-block-forced",
        priority: 910,
      });
      if (!codes.includes("critical-block-forced")) codes.push("critical-block-forced");
    }
  }

  // Bound featured prominence so the top region cannot over-shout.
  let featuredRemaining = ADAPTIVE_POLICY.layout.featuredBlockLimit;
  const ordered = [...byId.values()].sort((a, b) => {
    const rank = REGION_RANK[a.region] - REGION_RANK[b.region];
    return rank !== 0 ? rank : 0;
  });
  const blocks = ordered.map((placement) => {
    let prominence = placement.prominence;
    if (prominence === "featured" && featuredRemaining > 0) featuredRemaining -= 1;
    else if (prominence === "featured") prominence = "normal";
    return { blockId: placement.blockId, region: placement.region, prominence };
  });

  return {
    recipeVersion: 1,
    policyVersion: POLICY_VERSION,
    generatorVersion: GENERATOR_VERSION,
    fingerprint: factsFingerprint(facts),
    blocks,
    reasonCodes: codes,
  };
}

function isPrimary(region: RecipeRegion): boolean {
  return region === "critical" || region === "primary";
}

/** Convenience for callers that only need the recipe. */
export function generateAdaptiveRecipe(facts: AdaptiveWorkspaceFacts): Recipe {
  return generateRecipe(facts).recipe;
}

/** Expose acceptance readiness for the surface without importing facts helpers twice. */
export function canAccept(facts: AdaptiveWorkspaceFacts): boolean {
  return acceptanceAllowed(facts);
}
