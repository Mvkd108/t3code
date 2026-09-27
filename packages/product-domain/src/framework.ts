/**
 * Framework definitions: named, versioned workflow templates.
 *
 * A framework pins the exact provider/model selectors (or explicit capability
 * selectors) for the planner, prompter, implementers, and reviewer roles, plus
 * dependencies, concurrency, worktree strategy, tool permissions, approval
 * gates, trusted checks, question-routing rules, retry/timeout policy,
 * correction routing, and fallback policy. Every run pins the framework
 * version it started with; editing a framework creates a new version and old
 * runs stay reproducible. A missing or ambiguous model stops at plan preview —
 * never silently substituted.
 */

import * as NodeCrypto from "node:crypto";

export type FrameworkModelSelector =
  | {
      readonly kind: "exact";
      readonly providerInstanceId: string;
      readonly providerModelId: string;
    }
  | { readonly kind: "capability"; readonly capability: string };

export interface FrameworkRole {
  readonly selector: FrameworkModelSelector;
  /** Friendly alias used in operator instructions (e.g. "Sol", "Opus"). */
  readonly alias?: string | undefined;
  /**
   * Reasoning/effort option id for this role, when the resolved model supports
   * it. Pinned into the plan's execution target and passed to the provider.
   */
  readonly effort?: string | undefined;
}

export interface FrameworkQuestionRouting {
  /** Implementer questions route to these roles first, in order. */
  readonly implementerToRoles: ReadonlyArray<"planner" | "reviewer">;
  /** Scope decisions and unresolved ambiguity escalate to the operator. */
  readonly escalateToOperator: ReadonlyArray<string>;
}

export interface FrameworkPolicy {
  readonly requiredPermissions: ReadonlyArray<string>;
  readonly approvalGates: ReadonlyArray<string>;
  readonly trustedChecks: ReadonlyArray<string>;
  readonly retryLimit: number;
  readonly timeoutMs: number;
  readonly questionRouting: FrameworkQuestionRouting;
  readonly correctionRouting: "same-worktree" | "fresh-worktree";
  readonly fallback: { readonly allowUnavailableFallbackToDefault: boolean };
  /**
   * When "explicit", `buildFrameworkPlan` runs the prompter role as a real
   * `prompt` step whose bounded, durable output is composed into the
   * implementer's message. "none" (or absent) keeps the prompter as saved
   * configuration with no model call.
   */
  readonly promptHandoff?: "explicit" | "none" | undefined;
}

export interface FrameworkDefinition {
  readonly frameworkId: string;
  readonly version: number;
  readonly name: string;
  /** Preset tier this framework was created from, when it came from a preset. */
  readonly presetId?: string | undefined;
  readonly description?: string | undefined;
  readonly roles: {
    readonly planner: FrameworkRole;
    readonly prompter: FrameworkRole;
    readonly implementers: ReadonlyArray<FrameworkRole>;
    readonly reviewer: FrameworkRole;
  };
  /** Step dependencies and concurrency groups (step id → deps). */
  readonly stages: ReadonlyArray<{
    readonly role: "planner" | "prompter" | "implementer" | "reviewer";
    readonly count?: number | undefined;
    readonly dependencies?: ReadonlyArray<string> | undefined;
    readonly parallelGroup?: string | undefined;
  }>;
  readonly worktreeStrategy: "isolated-per-writer" | "single-shared";
  readonly policy: FrameworkPolicy;
  readonly createdAt: string;
}

/** Deterministic canonical fingerprint of a framework definition. */
export function frameworkFingerprint(framework: FrameworkDefinition): string {
  const canonical = JSON.stringify(framework, Object.keys(framework).sort());
  return NodeCrypto.createHash("sha256").update(canonical).digest("hex");
}
