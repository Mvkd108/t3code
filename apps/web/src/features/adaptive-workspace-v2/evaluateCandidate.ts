/**
 * Adaptive Workspace V2 — model shadow-mode boundary.
 *
 * The renderer never calls a model. This module is the only place a future
 * model proposal could enter, and it is evaluated offline: an untrusted
 * candidate recipe is checked against the same strict schema and invariants as
 * everything else, and an invalid or unsafe candidate falls back to the
 * deterministic standard recipe. The comparison record keeps the deterministic
 * recipe, the candidate, the validation outcome, and the operator override
 * side by side, so model proposals can be tested later without giving a model
 * control over facts or actions.
 */

import { factsFingerprint, requiredNextAction, type AdaptiveWorkspaceFacts } from "./facts";
import { GENERATOR_VERSION, POLICY_VERSION } from "./policies";
import { generateRecipe, type RecipeDecision } from "./generateRecipe";
import {
  standardRecipe,
  validateCandidate,
  type Recipe,
  type RecipeValidationResult,
} from "./recipeSchema";
import { applyOverrides, EMPTY_OVERRIDES, type OperatorOverrides } from "./operatorControls";

export type CandidateOutcome = "deterministic" | "adopted" | "fallback";

export interface ShadowComparison {
  readonly fingerprint: string;
  readonly policyVersion: string;
  readonly generatorVersion: string;
  /** The deterministic recipe the engine produced for the same facts. */
  readonly deterministic: Recipe;
  /** The parsed candidate recipe, when structurally valid; otherwise null. */
  readonly candidate: Recipe | null;
  readonly validation: RecipeValidationResult;
  /** The recipe that would be rendered under the given adoption choice. */
  readonly recipe: Recipe;
  readonly outcome: CandidateOutcome;
  readonly fallbackReason: string | null;
  readonly overrides: OperatorOverrides;
  readonly deterministicTrace: RecipeDecision["trace"];
}

export interface EvaluateOptions {
  /** Adopt a valid candidate as the rendered recipe (off by default). */
  readonly adopt?: boolean;
  readonly overrides?: OperatorOverrides;
}

/**
 * Evaluates an untrusted candidate recipe against facts. Without a candidate,
 * the deterministic recipe always renders and the comparison is pure shadow.
 * Without `adopt`, a valid candidate is reported but never rendered.
 */
export function evaluateCandidate(
  candidate: unknown,
  facts: AdaptiveWorkspaceFacts,
  options: EvaluateOptions = {},
): ShadowComparison {
  const overrides = options.overrides ?? EMPTY_OVERRIDES;
  const decision = generateRecipe(facts);
  const standard = standardRecipe(facts);
  const deterministic = applyOverrides(
    overrides.mode === "standard" ? standard : decision.recipe,
    facts,
    overrides,
  );

  const hasCandidate = candidate !== undefined;
  let validation: RecipeValidationResult;
  if (hasCandidate) {
    validation = validateCandidate(candidate, facts);
  } else {
    validation = { ok: false, errors: [] };
  }

  let recipe = deterministic;
  let outcome: CandidateOutcome = "deterministic";
  let fallbackReason: string | null = null;

  if (hasCandidate && validation.ok && options.adopt) {
    recipe = applyOverrides(validation.recipe, facts, overrides);
    outcome = "adopted";
  } else if (hasCandidate && !validation.ok) {
    outcome = "fallback";
    fallbackReason = validation.errors[0] ?? "candidate failed validation";
  }

  return {
    fingerprint: factsFingerprint(facts),
    policyVersion: POLICY_VERSION,
    generatorVersion: GENERATOR_VERSION,
    deterministic,
    candidate: hasCandidate && validation.ok ? validation.recipe : null,
    validation,
    recipe,
    outcome,
    fallbackReason,
    overrides,
    deterministicTrace: decision.trace,
  };
}

/** Deterministic recipe for the surface; never model-controlled. */
export function deterministicRecipe(facts: AdaptiveWorkspaceFacts): Recipe {
  return generateRecipe(facts).recipe;
}

export function decisionFor(facts: AdaptiveWorkspaceFacts): RecipeDecision {
  return generateRecipe(facts);
}

export function nextActionFor(facts: AdaptiveWorkspaceFacts) {
  return requiredNextAction(facts);
}
