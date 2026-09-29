/**
 * Coordinator structured output.
 *
 * The model-driven coordinator produces untrusted output. This module defines
 * the versioned structured proposal schema and a deterministic parser/validator
 * that converts that output into a validated `StructuredPlan` via the existing
 * domain resolution. Model output is never executed as code or a command; the
 * existing product-domain validation remains authoritative.
 */

// @effect-diagnostics preferSchemaOverJson:off globalDate:off
import * as Result from "effect/Result";

import type { ProviderCatalogue } from "@review-workspace-next/harness";
import type { ExecutionBudget } from "./budget.ts";
import type { StructuredPlan, PlanStep, RiskNote } from "./structuredPlan.ts";
import { resolveModelSelection, type ResolutionError } from "./resolution.ts";
import { DEFAULT_AGENT_PROFILES } from "./controller.ts";
import type { ResolvedExecutionTarget } from "./executionTarget.ts";

export const COORDINATOR_PROPOSAL_SCHEMA_VERSION = "1";

export interface CoordinatorRisk {
  readonly risk: string;
  readonly mitigation?: string | undefined;
}

export interface CoordinatorProposalQuestion {
  readonly question: string;
  readonly reason: string;
}

export interface CoordinatorProposalStep {
  readonly id: string;
  readonly objective: string;
  readonly role: string;
  /** Provider/model requested by the coordinator; alias or exact id. */
  readonly providerModel: string;
  readonly provider?: string | undefined;
  readonly dependencies: ReadonlyArray<string>;
  readonly parallelGroup?: string | undefined;
  readonly worktreeStrategy: "existing" | "isolated";
  readonly worktreePath?: string | undefined;
  readonly permissions: ReadonlyArray<string>;
  readonly checks: ReadonlyArray<string>;
  readonly reviewResponsibilities: ReadonlyArray<string>;
  readonly risks: ReadonlyArray<CoordinatorRisk>;
  readonly recoveryGuidance: ReadonlyArray<string>;
  readonly expectedEvidence: ReadonlyArray<string>;
  readonly completionConditions: ReadonlyArray<string>;
}

export interface CoordinatorProposal {
  readonly schemaVersion: "1";
  readonly objective: string;
  readonly projectId: string;
  readonly assumptions: ReadonlyArray<string>;
  readonly unresolvedQuestions: ReadonlyArray<CoordinatorProposalQuestion>;
  readonly steps: ReadonlyArray<CoordinatorProposalStep>;
  readonly risks: ReadonlyArray<CoordinatorRisk>;
  readonly reviewResponsibilities: ReadonlyArray<string>;
  readonly expectedEvidence: ReadonlyArray<string>;
  readonly completionConditions: ReadonlyArray<string>;
}

export type CoordinatorOutput =
  | { readonly type: "proposal"; readonly proposal: CoordinatorProposal }
  | { readonly type: "chat"; readonly message: string }
  | { readonly type: "question"; readonly question: string; readonly reason: string };

export type CoordinatorParseError =
  | { readonly kind: "malformed-json"; readonly detail: string }
  | { readonly kind: "schema-rejected"; readonly detail: string }
  | { readonly kind: "unknown-envelope"; readonly detail: string };

export type ProposalConversionError =
  | { readonly kind: "unsupported-version"; readonly version: string }
  | { readonly kind: "no-steps" }
  | { readonly kind: "unknown-role"; readonly role: string; readonly stepId: string }
  | { readonly kind: "existing-worktree-needs-path"; readonly stepId: string }
  | {
      readonly kind: "invalid-worktree-strategy";
      readonly strategy: string;
      readonly stepId: string;
    }
  | {
      readonly kind: "resolution-failed";
      readonly stepId: string;
      readonly error: ResolutionError;
    };

const stringArray = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

const stringOpt = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === "string";

function riskArray(value: unknown): value is ReadonlyArray<CoordinatorRisk> {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as Record<string, unknown>).risk === "string" &&
        stringOpt((entry as Record<string, unknown>).mitigation),
    )
  );
}

function questionArray(value: unknown): value is ReadonlyArray<CoordinatorProposalQuestion> {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as Record<string, unknown>).question === "string" &&
        typeof (entry as Record<string, unknown>).reason === "string",
    )
  );
}

const PROPOSAL_KEYS = new Set([
  "schemaVersion",
  "objective",
  "projectId",
  "assumptions",
  "unresolvedQuestions",
  "steps",
  "risks",
  "reviewResponsibilities",
  "expectedEvidence",
  "completionConditions",
]);

const STEP_KEYS = new Set([
  "id",
  "objective",
  "role",
  "providerModel",
  "provider",
  "dependencies",
  "parallelGroup",
  "worktreeStrategy",
  "worktreePath",
  "permissions",
  "checks",
  "reviewResponsibilities",
  "risks",
  "recoveryGuidance",
  "expectedEvidence",
  "completionConditions",
]);

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): string | null {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      return `unknown field "${key}"`;
    }
  }
  return null;
}

function parseStep(raw: unknown): CoordinatorProposalStep | string {
  if (typeof raw !== "object" || raw === null) {
    return "steps must be objects";
  }
  const value = raw as Record<string, unknown>;
  const unknown = rejectUnknownKeys(value, STEP_KEYS);
  if (unknown !== null) return unknown;
  if (typeof value.id !== "string" || value.id.length === 0)
    return "step.id must be a non-empty string";
  if (typeof value.objective !== "string" || value.objective.length === 0) {
    return "step.objective must be a non-empty string";
  }
  if (typeof value.role !== "string" || value.role.length === 0)
    return "step.role must be a non-empty string";
  if (typeof value.providerModel !== "string" || value.providerModel.length === 0) {
    return "step.providerModel must be a non-empty string";
  }
  if (!stringOpt(value.provider)) return "step.provider must be a string";
  if (!stringArray(value.dependencies)) return "step.dependencies must be an array of strings";
  if (!stringOpt(value.parallelGroup)) return "step.parallelGroup must be a string";
  if (value.worktreeStrategy !== "existing" && value.worktreeStrategy !== "isolated") {
    return `step.worktreeStrategy must be "existing" or "isolated"`;
  }
  if (!stringOpt(value.worktreePath)) return "step.worktreePath must be a string";
  if (!stringArray(value.permissions)) return "step.permissions must be an array of strings";
  if (!stringArray(value.checks)) return "step.checks must be an array of strings";
  if (!stringArray(value.reviewResponsibilities)) {
    return "step.reviewResponsibilities must be an array of strings";
  }
  if (!riskArray(value.risks)) return "step.risks must be an array of {risk, mitigation?}";
  if (!stringArray(value.recoveryGuidance))
    return "step.recoveryGuidance must be an array of strings";
  if (!stringArray(value.expectedEvidence))
    return "step.expectedEvidence must be an array of strings";
  if (!stringArray(value.completionConditions)) {
    return "step.completionConditions must be an array of strings";
  }
  return {
    id: value.id,
    objective: value.objective,
    role: value.role,
    providerModel: value.providerModel,
    ...(value.provider !== undefined ? { provider: value.provider } : {}),
    dependencies: value.dependencies,
    ...(value.parallelGroup !== undefined ? { parallelGroup: value.parallelGroup } : {}),
    worktreeStrategy: value.worktreeStrategy,
    ...(value.worktreePath !== undefined ? { worktreePath: value.worktreePath } : {}),
    permissions: value.permissions,
    checks: value.checks,
    reviewResponsibilities: value.reviewResponsibilities,
    risks: value.risks,
    recoveryGuidance: value.recoveryGuidance,
    expectedEvidence: value.expectedEvidence,
    completionConditions: value.completionConditions,
  };
}

/**
 * Extract the first complete JSON object from a raw string. Providers can emit
 * trailing text after a JSON envelope or repeat the envelope; scanning for the
 * first balanced top-level `{...}` is deterministic and the extracted text is
 * still parsed and validated strictly.
 */
function firstJsonObject(raw: string): string | undefined {
  let depth = 0;
  let inString = false;
  let escape = false;
  let start = -1;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]!;
    if (inString) {
      if (escape) {
        escape = false;
      } else if (char === "\\") {
        escape = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") {
      if (depth === 0) start = index;
      depth++;
    } else if (char === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        return raw.slice(start, index + 1);
      }
    }
  }
  return undefined;
}

/** Deterministic parse of raw model output into a structured coordinator output. */
export function parseCoordinatorOutput(
  raw: string,
): Result.Result<CoordinatorOutput, CoordinatorParseError> {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/u, "")
    .replace(/\s*```$/u, "");
  const candidates = [trimmed, firstJsonObject(trimmed)].filter(
    (candidate): candidate is string => candidate !== undefined && candidate.length > 0,
  );
  let parsed: unknown;
  let lastCause: unknown = undefined;
  let success = false;
  for (const candidate of candidates) {
    try {
      parsed = JSON.parse(candidate);
      success = true;
      break;
    } catch (cause) {
      lastCause = cause;
    }
  }
  if (!success) {
    return Result.fail({ kind: "malformed-json", detail: String(lastCause) });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return Result.fail({
      kind: "unknown-envelope",
      detail: "top-level output must be a JSON object",
    });
  }
  const envelope = parsed as Record<string, unknown>;
  for (const key of Object.keys(envelope)) {
    if (
      key !== "type" &&
      key !== "proposal" &&
      key !== "message" &&
      key !== "question" &&
      key !== "reason"
    ) {
      return Result.fail({
        kind: "unknown-envelope",
        detail: `unrecognized output field "${key}"`,
      });
    }
  }
  if (envelope.type === "proposal") {
    const proposal = parseProposal(envelope.proposal);
    if (typeof proposal === "string") {
      return Result.fail({ kind: "schema-rejected", detail: proposal });
    }
    return Result.succeed({ type: "proposal", proposal });
  }
  if (envelope.type === "chat") {
    if (typeof envelope.message !== "string") {
      return Result.fail({ kind: "schema-rejected", detail: "chat message must be a string" });
    }
    return Result.succeed({ type: "chat", message: envelope.message });
  }
  if (envelope.type === "question") {
    if (typeof envelope.question !== "string" || typeof envelope.reason !== "string") {
      return Result.fail({
        kind: "schema-rejected",
        detail: "question needs question and reason strings",
      });
    }
    return Result.succeed({
      type: "question",
      question: envelope.question,
      reason: envelope.reason,
    });
  }
  return Result.fail({
    kind: "unknown-envelope",
    detail: `unrecognized coordinator output type: ${String(envelope.type)}`,
  });
}

function parseProposal(raw: unknown): CoordinatorProposal | string {
  if (typeof raw !== "object" || raw === null) {
    return "proposal must be an object";
  }
  const value = raw as Record<string, unknown>;
  const unknown = rejectUnknownKeys(value, PROPOSAL_KEYS);
  if (unknown !== null) return `proposal: ${unknown}`;
  if (value.schemaVersion !== COORDINATOR_PROPOSAL_SCHEMA_VERSION) {
    return `unsupported schemaVersion: ${String(value.schemaVersion)}`;
  }
  if (typeof value.objective !== "string" || value.objective.length === 0) {
    return "proposal.objective must be a non-empty string";
  }
  if (typeof value.projectId !== "string" || value.projectId.length === 0) {
    return "proposal.projectId must be a non-empty string";
  }
  if (!stringArray(value.assumptions)) return "proposal.assumptions must be an array of strings";
  if (!questionArray(value.unresolvedQuestions)) {
    return "proposal.unresolvedQuestions must be an array of {question, reason}";
  }
  if (!Array.isArray(value.steps) || value.steps.length === 0) {
    return "proposal.steps must be a non-empty array";
  }
  const steps: Array<CoordinatorProposalStep> = [];
  for (const step of value.steps) {
    const parsedStep = parseStep(step);
    if (typeof parsedStep === "string") {
      return `proposal step: ${parsedStep}`;
    }
    steps.push(parsedStep);
  }
  if (!riskArray(value.risks)) return "proposal.risks must be an array of {risk, mitigation?}";
  if (!stringArray(value.reviewResponsibilities)) {
    return "proposal.reviewResponsibilities must be an array of strings";
  }
  if (!stringArray(value.expectedEvidence))
    return "proposal.expectedEvidence must be an array of strings";
  if (!stringArray(value.completionConditions)) {
    return "proposal.completionConditions must be an array of strings";
  }
  return {
    schemaVersion: value.schemaVersion,
    objective: value.objective,
    projectId: value.projectId,
    assumptions: value.assumptions,
    unresolvedQuestions: value.unresolvedQuestions,
    steps,
    risks: value.risks,
    reviewResponsibilities: value.reviewResponsibilities,
    expectedEvidence: value.expectedEvidence,
    completionConditions: value.completionConditions,
  };
}

const KNOWN_ROLES = new Set(DEFAULT_AGENT_PROFILES.map((profile) => profile.id));

/**
 * Convert a validated proposal into a `StructuredPlan`. Resolution against the
 * server-derived catalogue never silently substitutes a model; the exact
 * requested provider/model is preserved. The resulting plan is a draft that
 * requires the existing approval gate before dispatch. Every step carries the
 * conversation's projectId so dispatch can create a harness session bound to
 * the project workspace.
 */
export function proposalToStructuredPlan(
  proposal: CoordinatorProposal,
  catalogue: ProviderCatalogue,
  planId: string,
  now: string,
  projectId: string,
  /** The operator's call/spend ceiling for the plan this proposal becomes. */
  budget?: ExecutionBudget,
): Result.Result<StructuredPlan, ProposalConversionError> {
  if (proposal.steps.length === 0) {
    return Result.fail({ kind: "no-steps" });
  }
  const steps: Array<PlanStep> = [];
  const planPermissions = new Map<string, string>();
  for (const step of proposal.steps) {
    if (!KNOWN_ROLES.has(step.role)) {
      return Result.fail({ kind: "unknown-role", role: step.role, stepId: step.id });
    }
    const resolved = resolveModelSelection(
      {
        ...(step.provider !== undefined ? { provider: step.provider } : {}),
        model: step.providerModel,
      },
      catalogue,
    );
    if (Result.isFailure(resolved)) {
      return Result.fail({ kind: "resolution-failed", stepId: step.id, error: resolved.failure });
    }
    const worktreePolicy = buildWorktreePolicy(step);
    if (typeof worktreePolicy === "string") {
      if (worktreePolicy === "existing-worktree-needs-path") {
        return Result.fail({ kind: "existing-worktree-needs-path", stepId: step.id });
      }
      return Result.fail({
        kind: "invalid-worktree-strategy",
        strategy: step.worktreeStrategy,
        stepId: step.id,
      });
    }
    const target: ResolvedExecutionTarget = {
      ...resolved.success,
      agentProfile: step.role,
      projectId,
      worktreePolicy,
    };
    for (const permission of step.permissions) {
      planPermissions.set(permission, step.objective);
    }
    steps.push({
      id: step.id,
      objective: step.objective,
      roles: [step.role],
      target,
      dependencies: [...step.dependencies],
      ...(step.parallelGroup !== undefined ? { parallelGroup: step.parallelGroup } : {}),
      requestedPermissions: step.permissions.map((permission) => ({
        permission,
        justification: step.objective,
      })),
      risks: step.risks.map((risk): RiskNote => ({ ...risk })),
      ...(step.checks.length > 0 ? { requiredChecks: [...step.checks] } : {}),
    });
  }
  const plan: StructuredPlan = {
    planId,
    objective: proposal.objective,
    createdAt: now,
    steps,
    approval: { state: "draft" },
    requestedPermissions: [...planPermissions.keys()].map((permission) => ({
      permission,
      justification: planPermissions.get(permission) ?? proposal.objective,
    })),
    risks: proposal.risks.map((risk): RiskNote => ({ ...risk })),
    ...(budget !== undefined ? { budget } : {}),
  };
  return Result.succeed(plan);
}

function buildWorktreePolicy(
  step: CoordinatorProposalStep,
): ResolvedExecutionTarget["worktreePolicy"] | string {
  switch (step.worktreeStrategy) {
    case "isolated":
      return { mode: "create-isolated" };
    case "existing":
      if (!step.worktreePath || step.worktreePath.length === 0) {
        return "existing-worktree-needs-path";
      }
      return { mode: "existing", worktreePath: step.worktreePath };
    default:
      return step.worktreeStrategy;
  }
}
