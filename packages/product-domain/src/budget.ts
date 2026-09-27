/**
 * Execution budget: the operator's per-plan ceiling on additional agent calls
 * and provider-reported spend, with an explicit approval to exceed.
 *
 * The budget is a safety bound, not a promise: it is checked immediately before
 * a call is dispatched, using what is already known — how many calls the plan
 * has dispatched and the cost the provider has reported so far. Cost can only be
 * bounded when a provider reports it; an unreported cost is never guessed, so a
 * cost ceiling is enforced only against measured spend.
 *
 * A granted override lifts the ceiling for the plan because the operator has
 * explicitly accepted the extra spend. It is a durable, auditable decision, not
 * a silent bypass.
 */

export interface ExecutionBudget {
  readonly maxAgentCalls?: number | undefined;
  readonly maxCostUsd?: number | undefined;
}

export interface BudgetStatus {
  readonly exceeded: boolean;
  readonly reasons: ReadonlyArray<string>;
}

export interface BudgetEvaluation {
  readonly budget?: ExecutionBudget | undefined;
  /** Agent calls already dispatched for the plan. */
  readonly dispatchedCalls: number;
  /** Provider-reported cost so far, or undefined when nothing was reported. */
  readonly reportedCostUsd?: number | undefined;
  readonly overrideGranted: boolean;
}

export function budgetStatus(evaluation: BudgetEvaluation): BudgetStatus {
  const { budget } = evaluation;
  if (budget === undefined || evaluation.overrideGranted) {
    return { exceeded: false, reasons: [] };
  }
  const reasons: Array<string> = [];
  if (budget.maxAgentCalls !== undefined && evaluation.dispatchedCalls >= budget.maxAgentCalls) {
    reasons.push(
      `the plan allows ${budget.maxAgentCalls} agent call${budget.maxAgentCalls === 1 ? "" : "s"} and ${evaluation.dispatchedCalls} have already dispatched`,
    );
  }
  if (
    budget.maxCostUsd !== undefined &&
    evaluation.reportedCostUsd !== undefined &&
    evaluation.reportedCostUsd >= budget.maxCostUsd
  ) {
    reasons.push(
      `reported cost $${evaluation.reportedCostUsd.toFixed(4)} has reached the $${budget.maxCostUsd} ceiling`,
    );
  }
  return { exceeded: reasons.length > 0, reasons };
}
