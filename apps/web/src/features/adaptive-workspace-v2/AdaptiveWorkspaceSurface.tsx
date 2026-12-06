import { useEffect, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import {
  acceptanceAllowed,
  evidenceIsCurrent,
  factsFingerprint,
  needsRecovery,
  requiredNextAction,
  type AdaptiveWorkspaceFacts,
  type NextActionKind,
} from "./facts";
import { ADAPTIVE_BLOCK_COMPONENTS, type AdaptiveCallbacks } from "./components";
import { evaluateCandidate } from "./evaluateCandidate";
import {
  ACTION_KEYS,
  createSubmissionGuard,
  EMPTY_OVERRIDES,
  noopEventSink,
  reduceOverrides,
  type AdaptiveWorkspaceEventSink,
  type OperatorOverrides,
  type OverrideAction,
  type WorkspaceMode,
} from "./operatorControls";
import { layoutStory, leadBlockId } from "./layoutStory";
import {
  blockMeta,
  mustPlaceInCriticalRegion,
  type BlockId,
  type Recipe,
  type RecipeBlock,
  type RecipeRegion,
} from "./recipeSchema";
import { FIXTURE_NAMES, fixtureFacts } from "./fixtures";

export interface AdaptiveWorkspaceSurfaceProps {
  readonly facts: AdaptiveWorkspaceFacts;
  readonly callbacks: AdaptiveCallbacks;
  readonly overrides?: OperatorOverrides;
  readonly onEvent?: AdaptiveWorkspaceEventSink;
  /** Externally-supplied in-flight action keys (e.g. from the router layer). */
  readonly busyActions?: ReadonlySet<string>;
  /** Operator arrangement changes (pins). Without it, blocks show no pin controls. */
  readonly onOverride?: (action: OverrideAction) => void;
  /** An untrusted model proposal; validated here before it can render. */
  readonly candidate?: unknown;
  /** Render a valid proposal instead of the rule layout (adaptive mode only). */
  readonly adoptCandidate?: boolean;
}

const runStateLabel: Record<string, string> = {
  none: "No run",
  planned: "Planned",
  dispatching: "Dispatching",
  running: "Running",
  "blocked-on-question": "Waiting on you",
  "blocked-on-permission": "Waiting on permission",
  "needs-recovery-decision": "Needs a decision",
  failed: "Failed",
  cancelled: "Cancelled",
  complete: "Complete",
};

function runTone(
  state: string,
): "default" | "success" | "warning" | "destructive" | "info" | "outline" {
  if (state === "complete") return "success";
  if (state === "failed" || state === "cancelled") return "destructive";
  if (state === "running" || state === "dispatching" || state === "planned") return "info";
  if (
    state === "blocked-on-question" ||
    state === "blocked-on-permission" ||
    state === "needs-recovery-decision"
  )
    return "warning";
  return "outline";
}

function pipelineTone(
  state: string,
): "default" | "success" | "warning" | "destructive" | "info" | "outline" {
  if (state === "complete") return "success";
  if (state === "failed" || state === "cancelled") return "destructive";
  if (state === "running") return "info";
  if (state === "blocked") return "warning";
  return "outline";
}

export function AdaptiveWorkspaceSurface({
  facts,
  callbacks,
  overrides = EMPTY_OVERRIDES,
  onEvent = noopEventSink,
  busyActions,
  onOverride,
  candidate,
  adoptCandidate = false,
}: AdaptiveWorkspaceSurfaceProps) {
  const [guard] = useState(() => createSubmissionGuard());
  const [, setTick] = useState(0);

  const comparison = evaluateCandidate(candidate, facts, {
    overrides,
    adopt: adoptCandidate && overrides.mode === "adaptive",
  });
  const recipe = comparison.recipe;

  const nextAction = requiredNextAction(facts);
  const canAccept = acceptanceAllowed(facts);
  const fingerprint = factsFingerprint(facts);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports a surface-shown impression to the external measurement sink whenever a new facts fingerprint or mode is on screen
  useEffect(() => {
    onEvent({ type: "surface-shown", fingerprint, mode: overrides.mode });
  }, [onEvent, fingerprint, overrides.mode]);

  const runAction = (key: string, action: () => void | Promise<void>) => {
    if (!guard.acquire(key)) return;
    setTick((value) => value + 1);
    void Promise.resolve()
      .then(action)
      .finally(() => {
        guard.release(key);
        setTick((value) => value + 1);
      });
  };

  const isHeld = (key: string) => guard.isHeld(key) || (busyActions?.has(key) ?? false);

  const selectAction = (kind: NextActionKind) => {
    onEvent({ type: "required-action-selected", action: kind, fingerprint });
    switch (kind) {
      case "approve-plan":
        return () =>
          runAction(ACTION_KEYS.approvePlan, () => callbacks.approvePlan(facts.identity.projectId));
      case "re-verify":
        return () => runAction(ACTION_KEYS.verify, callbacks.verify);
      case "accept-change":
        return () => runAction(ACTION_KEYS.accept, callbacks.accept);
      case "address-blocking-finding":
        return () => runAction(ACTION_KEYS.requestCorrection, callbacks.requestCorrection);
      default:
        return null;
    }
  };
  const nextActionButton = selectAction(nextAction.kind);
  const nextActionKey = NEXT_ACTION_KEY[nextAction.kind];

  const grouped = groupByRegion(recipe.blocks);
  const ruleStory = layoutStory(comparison.deterministicTrace, overrides);
  // The sentence stays templated: an adopted proposal says so, never why.
  const story =
    comparison.outcome === "adopted"
      ? {
          ...ruleStory,
          sentence: `AI-suggested layout, checked against the safety rules. ${ruleStory.sentence}`,
        }
      : ruleStory;
  const lead = overrides.mode === "adaptive" ? leadBlockId(recipe) : null;

  return (
    <div className="min-h-screen bg-background text-foreground" data-adaptive-surface="v2">
      <IdentityHeader facts={facts} />
      <StatusFrame
        facts={facts}
        nextLabel={nextAction.label}
        nextActionButton={nextActionButton}
        nextActionKey={nextActionKey}
        isHeld={isHeld}
        canAccept={canAccept}
        callbacks={callbacks}
        runAction={runAction}
      />
      <LiveStatusRegion facts={facts} nextLabel={nextAction.label} />
      <main aria-label="Adaptive workspace regions" className="mx-auto max-w-[1200px] px-5 py-4">
        <p data-aw="why" aria-label="Why this layout">
          {story.sentence}
        </p>
        <AdaptiveRegions
          facts={facts}
          recipe={recipe}
          callbacks={callbacks}
          isHeld={isHeld}
          grouped={grouped}
          lead={lead}
          overrides={overrides}
          onOverride={onOverride}
        />
      </main>
    </div>
  );
}

function IdentityHeader({ facts }: { facts: AdaptiveWorkspaceFacts }) {
  return (
    <header data-aw="identity" className="border-b border-border bg-card px-5 py-3">
      <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <h1 className="truncate text-base font-semibold tracking-tight">
            {facts.identity.projectLabel}
          </h1>
          <p className="truncate text-xs text-muted-foreground">
            <span className="font-mono">{facts.identity.worktreeLabel}</span>
            <span className="mx-1.5 text-border">·</span>
            <span className="font-mono">{facts.identity.branch}</span>
            {facts.identity.baseRef ? (
              <>
                <span className="mx-1.5 text-border">←</span>
                <span className="font-mono">{facts.identity.baseRef}</span>
              </>
            ) : null}
          </p>
        </div>
        <p data-aw="identity-meta" className="ml-auto truncate text-xs text-muted-foreground">
          {[
            facts.identity.providerLabel,
            facts.identity.modelLabel,
            facts.identity.frameworkLabel,
            facts.identity.taskLabel,
          ]
            .filter(Boolean)
            .join(" · ")}
          {facts.identity.runLabel ? (
            <span className="ml-2 font-mono">{facts.identity.runLabel}</span>
          ) : null}
        </p>
      </div>
    </header>
  );
}

interface StatusFrameProps {
  readonly facts: AdaptiveWorkspaceFacts;
  readonly nextLabel: string;
  readonly nextActionButton: (() => void) | null;
  readonly nextActionKey: string | undefined;
  readonly isHeld: (key: string) => boolean;
  readonly canAccept: boolean;
  readonly callbacks: AdaptiveCallbacks;
  readonly runAction: (key: string, action: () => void | Promise<void>) => void;
}

/** The guard key the fixed-frame next-action button submits under, if any. */
const NEXT_ACTION_KEY: Partial<Record<NextActionKind, string>> = {
  "approve-plan": ACTION_KEYS.approvePlan,
  "re-verify": ACTION_KEYS.verify,
  "accept-change": ACTION_KEYS.accept,
  "address-blocking-finding": ACTION_KEYS.requestCorrection,
};

function StatusFrame({
  facts,
  nextLabel,
  nextActionButton,
  nextActionKey,
  isHeld,
  canAccept,
  callbacks,
  runAction,
}: StatusFrameProps) {
  const silent = facts.agentActivity.state === "stalled";
  const awaitingApproval =
    facts.plan.approvalState === "awaiting-approval" && facts.actions.approvePlan;
  const recoveryPending = needsRecovery(facts) && facts.actions.requestRecovery;
  return (
    <section
      aria-label="Authoritative status"
      data-aw="status"
      className="border-b border-border bg-muted/40"
    >
      <div className="mx-auto max-w-[1200px] px-5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
            Status
          </span>
          <Badge variant={runTone(facts.run.state)}>
            {runStateLabel[facts.run.state] ?? facts.run.state}
          </Badge>
          <Badge variant={pipelineTone(facts.pipeline.state)}>
            Pipeline {facts.pipeline.state.replaceAll("-", " ")}
          </Badge>
          {silent ? <Badge variant="warning">No output, may be silent</Badge> : null}
        </div>

        <div
          className={`mt-2 grid gap-2 ${facts.agentActivity.claims.length > 0 ? "md:grid-cols-2" : ""}`}
        >
          <div data-aw="evidence" className="rounded border border-success/20 bg-success/5 p-2">
            <div className="text-3xs font-semibold uppercase tracking-wider text-success">
              Verified evidence
            </div>
            {facts.evidence.captured ? (
              <p className="mt-1 font-mono text-2xs">
                {evidenceIsCurrent(facts)
                  ? "Current"
                  : facts.evidence.stale
                    ? "Stale"
                    : "Not current"}{" "}
                · {facts.evidence.fingerprint.slice(0, 10)}… · {facts.evidence.capturedAt}
              </p>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">
                No verification evidence captured yet.
              </p>
            )}
            <p className="mt-1 text-3xs text-muted-foreground/80">
              {facts.checks.required.length} required · {facts.checks.advisory.length} advisory ·{" "}
              {facts.conflicts.length} conflicts · {facts.findings.length} findings
            </p>
          </div>
          {facts.agentActivity.claims.length > 0 ? (
            <div data-aw="claims" className="rounded border border-border bg-card p-2">
              <div className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
                Agent claims
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Advisory only. {facts.agentActivity.claims.length} claim
                {facts.agentActivity.claims.length === 1 ? "" : "s"} recorded; a claim never marks
                work verified or accepted.
              </p>
            </div>
          ) : (
            <p data-aw="claims-none" className="text-xs text-muted-foreground">
              No agent claims recorded. A claim never marks work verified or accepted.
            </p>
          )}
        </div>

        {facts.run.errorDetail ? (
          <p className="mt-2 rounded border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">
            {facts.run.errorDetail}
          </p>
        ) : null}

        {silent ? (
          <p className="mt-2 text-xs text-muted-foreground">
            No output has been received recently, so the run may be silent. Inspect it from the Run
            tab; cancel or force-terminate is available. Nothing is resent automatically, and the
            worktree writer lease may still be held.
          </p>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {/* Approval and acceptance have their own buttons below; repeating the
              next action as a third button beside them read as two choices. */}
          {(nextActionKey === ACTION_KEYS.approvePlan && awaitingApproval) ||
          (nextActionKey === ACTION_KEYS.accept && canAccept) ? null : nextActionButton ? (
            <Button
              size="sm"
              variant="default"
              disabled={nextActionKey !== undefined && isHeld(nextActionKey)}
              onClick={nextActionButton}
            >
              {nextLabel}
            </Button>
          ) : (
            <Badge variant="outline">{nextLabel}</Badge>
          )}
          {awaitingApproval ? (
            <>
              <Button
                size="sm"
                disabled={isHeld(ACTION_KEYS.approvePlan)}
                onClick={() =>
                  runAction(ACTION_KEYS.approvePlan, () =>
                    callbacks.approvePlan(facts.identity.projectId),
                  )
                }
              >
                Approve plan
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={isHeld(ACTION_KEYS.rejectPlan)}
                onClick={() =>
                  runAction(ACTION_KEYS.rejectPlan, () =>
                    callbacks.rejectPlan(facts.identity.projectId),
                  )
                }
              >
                Reject plan
              </Button>
            </>
          ) : null}
          {recoveryPending ? (
            <Button
              size="sm"
              variant="warning-outline"
              disabled={isHeld(ACTION_KEYS.recoveryResume)}
              onClick={() =>
                runAction(ACTION_KEYS.recoveryResume, () => callbacks.decideRecovery("resume"))
              }
            >
              Confirm delivery
            </Button>
          ) : null}
          {facts.actions.cancel && facts.run.state !== "none" && facts.run.state !== "complete" ? (
            <Button
              size="sm"
              variant="destructive"
              disabled={isHeld(ACTION_KEYS.cancel)}
              onClick={() => runAction(ACTION_KEYS.cancel, callbacks.cancel)}
            >
              Cancel run
            </Button>
          ) : null}
          {canAccept ? (
            <>
              <Button
                size="sm"
                disabled={isHeld(ACTION_KEYS.accept)}
                onClick={() => runAction(ACTION_KEYS.accept, callbacks.accept)}
              >
                Accept the result
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={isHeld(ACTION_KEYS.reject)}
                onClick={() => runAction(ACTION_KEYS.reject, callbacks.reject)}
              >
                Reject with a note
              </Button>
            </>
          ) : null}
          {facts.run.state === "complete" &&
          !facts.evidence.captured &&
          nextActionKey !== ACTION_KEYS.verify ? (
            <Button
              size="sm"
              variant="outline"
              disabled={isHeld(ACTION_KEYS.verify)}
              onClick={() => runAction(ACTION_KEYS.verify, callbacks.verify)}
            >
              Verify
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function LiveStatusRegion({
  facts,
  nextLabel,
}: {
  facts: AdaptiveWorkspaceFacts;
  nextLabel: string;
}) {
  const statusSentence =
    `${facts.identity.projectLabel} on ${facts.identity.branch}. ` +
    `Run state ${facts.run.state}. ` +
    `Agent activity ${facts.agentActivity.state}. ` +
    `Evidence ${facts.evidence.captured ? (evidenceIsCurrent(facts) ? "current" : "stale") : "missing"}. ` +
    (facts.run.errorDetail ? `Error: ${facts.run.errorDetail}. ` : "") +
    `Required next action: ${nextLabel}.`;
  return (
    <div role="status" aria-live="polite" className="sr-only">
      {statusSentence}
    </div>
  );
}

function groupByRegion(
  blocks: readonly RecipeBlock[],
): Readonly<Record<RecipeRegion, readonly RecipeBlock[]>> {
  const groups: Record<RecipeRegion, RecipeBlock[]> = {
    critical: [],
    primary: [],
    secondary: [],
    context: [],
  };
  for (const block of blocks) groups[block.region]?.push(block);
  return groups;
}

interface AdaptiveRegionsProps {
  readonly facts: AdaptiveWorkspaceFacts;
  readonly recipe: Recipe;
  readonly callbacks: AdaptiveCallbacks;
  readonly isHeld: (key: string) => boolean;
  readonly grouped: Readonly<Record<RecipeRegion, readonly RecipeBlock[]>>;
  readonly lead: BlockId | null;
  readonly overrides: OperatorOverrides;
  readonly onOverride: ((action: OverrideAction) => void) | undefined;
}

function AdaptiveRegions({
  facts,
  recipe,
  callbacks,
  isHeld,
  grouped,
  lead,
  overrides,
  onOverride,
}: AdaptiveRegionsProps) {
  const renderBlocks = (blocks: readonly RecipeBlock[]) =>
    blocks.map((block) => {
      // The fixed status frame always states the next action and carries its
      // button; repeating it as a block only pushes the evidence down.
      if (block.blockId === "next-action") return null;
      const Component = ADAPTIVE_BLOCK_COMPONENTS[block.blockId];
      if (!Component) return null;
      const meta = blockMeta(block.blockId);
      const pinned = overrides.pinnedBlocks.some((pin) => pin.blockId === block.blockId);
      const locked = mustPlaceInCriticalRegion(facts, block.blockId);
      const body = <Component facts={facts} block={block} callbacks={callbacks} isHeld={isHeld} />;
      return (
        <div
          key={block.blockId}
          data-aw-block={block.blockId}
          data-prominence={block.blockId === lead ? "lead" : block.prominence}
          data-pinned={pinned || undefined}
        >
          {block.prominence === "compact" && !pinned ? (
            <details data-aw="compact">
              <summary>{meta.label}</summary>
              {body}
            </details>
          ) : (
            body
          )}
          {onOverride && !locked && block.region !== "critical" ? (
            <div data-aw="pin-controls">
              {pinned ? (
                <>
                  <span>Pinned by you</span>
                  <button
                    type="button"
                    onClick={() => onOverride({ type: "unpin-block", blockId: block.blockId })}
                  >
                    Unpin {meta.label.toLowerCase()}
                  </button>
                </>
              ) : (
                <>
                  {block.region !== "primary" && meta.allowedRegions.includes("primary") ? (
                    <button
                      type="button"
                      onClick={() =>
                        onOverride({ type: "pin-block", blockId: block.blockId, region: "primary" })
                      }
                    >
                      Keep {meta.label.toLowerCase()} near the top
                    </button>
                  ) : null}
                  {block.region !== "context" && meta.allowedRegions.includes("context") ? (
                    <button
                      type="button"
                      onClick={() =>
                        onOverride({ type: "pin-block", blockId: block.blockId, region: "context" })
                      }
                    >
                      Move to reference
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </div>
      );
    });

  const critical = grouped.critical;
  const primary = grouped.primary;
  const secondary = grouped.secondary;
  const context = grouped.context;

  return (
    <div className="grid gap-3" aria-label={`Arranged from ${recipe.reasonCodes.join(", ")}`}>
      {critical.length > 0 ? (
        <div className="grid gap-3" aria-label="Critical region">
          {renderBlocks(critical)}
        </div>
      ) : null}
      {primary.length > 0 ? (
        <div className="grid gap-3" aria-label="Primary region">
          {renderBlocks(primary)}
        </div>
      ) : null}
      {secondary.length > 0 ? (
        <div className="grid gap-3 md:grid-cols-2" aria-label="Secondary region">
          {renderBlocks(secondary)}
        </div>
      ) : null}
      {context.length > 0 ? (
        <details
          data-aw="context"
          className="rounded-lg border border-border bg-card"
          aria-label="Context region"
        >
          <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground">
            Reference and context
          </summary>
          <div className="grid gap-3 p-3 md:grid-cols-2">{renderBlocks(context)}</div>
        </details>
      ) : null}
    </div>
  );
}

const NOOP_CALLBACKS: AdaptiveCallbacks = {
  approvePlan: () => {},
  rejectPlan: () => {},
  cancel: () => {},
  answerQuestion: () => {},
  grantPermission: () => {},
  decideRecovery: () => {},
  accept: () => {},
  reject: () => {},
  verify: () => {},
  requestCorrection: () => {},
};

export function AdaptiveWorkspaceGallery() {
  const [factsName, setFactsName] = useState(FIXTURE_NAMES[0] ?? "empty-workspace");
  const [mode, setMode] = useState<WorkspaceMode>("adaptive");
  const [overrides, setOverrides] = useState<OperatorOverrides>(EMPTY_OVERRIDES);
  const facts = fixtureFacts(factsName);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="border-b border-border bg-card px-5 py-3">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-2">
          <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
            Fixture
          </span>
          <select
            aria-label="Facts fixture"
            value={factsName}
            onChange={(event) => setFactsName(event.target.value)}
            className="h-7 rounded border border-border bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {FIXTURE_NAMES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
            Mode
          </span>
          <div role="group" aria-label="Workspace mode" className="flex gap-1">
            {(["adaptive", "standard"] as const).map((candidate) => (
              <button
                key={candidate}
                type="button"
                aria-pressed={mode === candidate}
                onClick={() => {
                  setMode(candidate);
                  setOverrides((current) =>
                    reduceOverrides(current, { type: "set-mode", mode: candidate }, facts),
                  );
                }}
                className={`rounded border px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                  mode === candidate ? "border-primary bg-primary/10 font-medium" : "border-border"
                }`}
              >
                {candidate}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() =>
              setOverrides((current) =>
                reduceOverrides(current, { type: "pin-view", view: "focused-diff" }, facts),
              )
            }
            className="rounded border border-border px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            Pin focused diff
          </button>
          <button
            type="button"
            onClick={() =>
              setOverrides((current) => reduceOverrides(current, { type: "reset" }, facts))
            }
            className="rounded border border-border px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            Reset overrides
          </button>
        </div>
      </div>
      <AdaptiveWorkspaceSurface facts={facts} overrides={overrides} callbacks={NOOP_CALLBACKS} />
    </div>
  );
}
