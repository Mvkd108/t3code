/**
 * Read-only conditions for a recorded plan family.
 *
 * Copies task, Git, check, and provider identity the server already stored.
 * It does not copy token totals, cost, quota, acceptance, or operator effort.
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ProductStore, TERMINAL_RUN_STATES } from "@review-workspace-next/product-store";
import type { ProductStoreFailure } from "@review-workspace-next/product-store";
import { canonicalStringify, hashText } from "@review-workspace-next/product-domain";
import type { StructuredPlan } from "@review-workspace-next/product-domain";
import type { NormalizedEvent } from "@review-workspace-next/harness";

export interface AffordabilityPlanChoice {
  readonly planId: string;
  readonly objective: string;
  readonly workflow: "direct" | "manual-parity" | "additional-review";
  readonly startingGitRef: string | null;
  readonly unresolved: boolean;
}

export interface AffordabilityProviderIdentity {
  readonly providerInstanceId: string;
  readonly providerModelId: string;
  readonly providerVersion: string | null;
  readonly effort: string | null;
}

export interface AffordabilityConditions {
  readonly planId: string;
  readonly relatedPlanIds: ReadonlyArray<string>;
  readonly objective: string;
  readonly taskFingerprint: string;
  readonly completionChecksFingerprint: string;
  readonly startingGitRef: string | null;
  readonly workflow: AffordabilityPlanChoice["workflow"];
  readonly buckets: ReadonlyArray<AffordabilityProviderIdentity>;
  readonly notes: ReadonlyArray<string>;
}

const writer = (step: StructuredPlan["steps"][number]) =>
  step.roles.includes("implementer") || step.target.agentProfile === "implementer";

const gitHash = (value: string | undefined) =>
  value !== undefined && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);

function workflowOf(plan: StructuredPlan): AffordabilityPlanChoice["workflow"] {
  const writers = plan.steps.filter(writer);
  const others = plan.steps.filter((step) => !writer(step));
  if (writers.length === 1 && others.length === 0) return "direct";
  if (
    writers.length === 1 &&
    others.length === 1 &&
    others[0]?.target.agentProfile === "prompt-creator"
  )
    return "manual-parity";
  return "additional-review";
}

const loadPlans = Effect.fn("affordability.loadPlans")(function* () {
  const store = yield* ProductStore;
  const plans = new Map<string, StructuredPlan>();
  for (const planId of yield* store.listPlanIds()) {
    const plan = yield* store.loadPlan(planId);
    if (Option.isSome(plan)) plans.set(planId, plan.value);
  }
  return plans;
});

function family(
  plans: ReadonlyMap<string, StructuredPlan>,
  planId: string,
):
  | { readonly root: StructuredPlan; readonly included: Map<string, StructuredPlan> }
  | { readonly error: string } {
  let plan = plans.get(planId);
  if (!plan) return { error: "A selected plan is not recorded." };
  const visited = new Set<string>();
  while (plan.parentRunId !== undefined) {
    if (visited.has(plan.planId)) return { error: "Correction ancestry contains a cycle." };
    visited.add(plan.planId);
    const parent = plans.get(plan.parentRunId);
    if (!parent) return { error: "Correction ancestry is missing a recorded parent." };
    plan = parent;
  }
  const included = new Map<string, StructuredPlan>([[plan.planId, plan]]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const candidate of plans.values()) {
      if (
        !included.has(candidate.planId) &&
        candidate.parentRunId !== undefined &&
        included.has(candidate.parentRunId)
      ) {
        included.set(candidate.planId, candidate);
        expanded = true;
      }
    }
    if (included.size > 100) return { error: "A capture is limited to 100 related plans." };
  }
  return { root: plan, included };
}

export const listAffordabilityPlans = Effect.fn("product.listAffordabilityPlans")(
  function* (): Effect.fn.Return<
    ReadonlyArray<AffordabilityPlanChoice>,
    ProductStoreFailure,
    ProductStore
  > {
    const store = yield* ProductStore;
    const plans = yield* loadPlans();
    const choices: AffordabilityPlanChoice[] = [];
    for (const plan of plans.values()) {
      const runs = yield* store.listRunsByPlan(plan.planId);
      if (!runs.length) continue;
      const baselines = new Set(runs.map((run) => run.baselineRef).filter(gitHash));
      choices.push({
        planId: plan.planId,
        objective: plan.objective,
        workflow: workflowOf(plan),
        startingGitRef: baselines.size === 1 ? [...baselines][0]! : null,
        unresolved: runs.some((run) => !TERMINAL_RUN_STATES.has(run.state)),
      });
    }
    return choices
      .sort(
        (left, right) =>
          (plans.get(right.planId)?.createdAt ?? "").localeCompare(
            plans.get(left.planId)?.createdAt ?? "",
          ) || left.planId.localeCompare(right.planId),
      )
      .slice(0, 100);
  },
);

const isTerminal = (event: NormalizedEvent) =>
  event.kind === "completed" || event.kind === "failed" || event.kind === "cancelled";

export const affordabilityConditions = Effect.fn("product.affordabilityConditions")(function* (
  planId: string,
): Effect.fn.Return<
  | { readonly ok: true; readonly value: AffordabilityConditions }
  | { readonly ok: false; readonly detail: string },
  ProductStoreFailure,
  ProductStore
> {
  const store = yield* ProductStore;
  const plans = yield* loadPlans();
  const resolved = family(plans, planId);
  if ("error" in resolved) return { ok: false, detail: resolved.error };
  const { root, included } = resolved;
  const notes: string[] = [];
  const note = (reason: string) => {
    if (!notes.includes(reason)) notes.push(reason);
  };
  const checkIds = new Set<string>();
  for (const plan of included.values())
    for (const step of plan.steps)
      for (const id of [...(step.requiredChecks ?? []), ...(step.advisoryChecks ?? [])])
        checkIds.add(id);
  const definitions: Array<{ checkId: string; definitionHash: string | null }> = [];
  for (const checkId of [...checkIds].sort()) {
    const definition = yield* store.loadCheckDefinition(checkId);
    if (Option.isNone(definition))
      note("A completion check has no current server-owned definition.");
    definitions.push({
      checkId,
      definitionHash: Option.isSome(definition) ? definition.value.definitionHash : null,
    });
  }
  if (!definitions.length) note("No server-owned completion checks were configured.");
  const buckets: AffordabilityProviderIdentity[] = [];
  const seen = new Set<string>();
  const rootBaselines: Array<string | undefined> = [];
  for (const plan of included.values()) {
    if ((yield* store.listConversationsByPlan(plan.planId)).length)
      note("Coordinator planning consumed unmeasured usage outside the plan's run receipts.");
    const runs = yield* store.listRunsByPlan(plan.planId);
    if (!runs.length) note("A related plan contains a step with no recorded execution.");
    const events = yield* store.listRunEvents(plan.planId);
    if (events.some((event) => isTerminal(event) && event.usage?.hasSubagents === true))
      note("Subagent consumption is outside the reported main-agent usage.");
    for (const run of runs) {
      if (!TERMINAL_RUN_STATES.has(run.state))
        note("A related run is still unresolved; its eventual usage is unknown.");
      if (!run.reasoningEffort) note("A run did not pin and record an explicit effort setting.");
      if (!run.providerVersion) note("A provider runtime version was not captured at dispatch.");
      if (plan.planId === root.planId) rootBaselines.push(run.baselineRef);
      const identity: AffordabilityProviderIdentity = {
        providerInstanceId: run.providerInstanceId,
        providerModelId: run.providerModelId,
        providerVersion: run.providerVersion ?? null,
        effort: run.reasoningEffort ?? null,
      };
      const key = canonicalStringify([
        identity.providerInstanceId,
        identity.providerModelId,
        identity.providerVersion,
        identity.effort,
      ]);
      if (seen.has(key) || buckets.length >= 32) continue;
      seen.add(key);
      buckets.push(identity);
    }
  }
  const sameBaseline =
    rootBaselines.length > 0 &&
    rootBaselines.every((value) => gitHash(value)) &&
    new Set(rootBaselines).size === 1;
  const startingGitRef = sameBaseline ? rootBaselines[0]! : null;
  if (rootBaselines.length > 0 && !sameBaseline)
    note("A root run's recorded Git baseline differs or is unknown.");
  note("This preview copies conditions only. Token, cost, quota, and acceptance stay unfilled.");
  return {
    ok: true,
    value: {
      planId: root.planId,
      relatedPlanIds: [...included.keys()].sort(),
      objective: root.objective,
      taskFingerprint: hashText(root.objective),
      completionChecksFingerprint: hashText(canonicalStringify(definitions)),
      startingGitRef,
      workflow: workflowOf(root),
      buckets,
      notes,
    },
  };
});
