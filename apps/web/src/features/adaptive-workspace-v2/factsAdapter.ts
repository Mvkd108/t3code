/**
 * Adaptive Workspace V2 — explicit adapter boundary.
 *
 * The facts contract is provider-neutral on purpose: it does not import the
 * mutable wire types from `apps/web/src/features/workspace/productApi.ts`
 * (which the integration agent owns and is actively editing). This module is
 * the single place where the final product HTTP wire types are mapped into
 * `AdaptiveWorkspaceFacts`.
 *
 * It ships as an explicit boundary with a loud, not-yet-integrated stub: the
 * surface must never receive fabricated facts, so until the integration agent
 * wires the real mapper this boundary fails closed.
 *
 * Integration step (documented for the integration agent):
 *   - Map `ProjectInfoWire` -> `facts.identity` (projectLabel from workspace
 *     root basename, projectId kept for callbacks).
 *   - Map `PipelineStatusWire` -> `facts.pipeline` and `facts.plan.approvalState`.
 *   - Map `RunSummaryWire` -> `facts.run` + `facts.delivery` (derive certainty
 *     from run state / dispatch outcome, recoveryState from
 *     `needs-recovery-decision`).
 *   - Map `VerificationEvidenceWire` -> `facts.change`, `facts.evidence`
 *     (current = evidence fingerprint matches the current Git fingerprint),
 *     `facts.conflicts`, `facts.checks`, `facts.findings`.
 *   - Map pending `question`/`permission-request` events -> `facts.questions`
 *     and `facts.permissions`.
 *   - Derive `facts.actions` from what the endpoint layer can actually call
 *     (approvePlan from plan state, cancel from run state, requestRecovery from
 *     recoveryState, accept from `AcceptanceGateWire.allowed`).
 *   - All labels are the product's own human labels; never use internal ids as
 *     the primary label.
 */

import type { AdaptiveWorkspaceFacts } from "./facts";

export const FACTS_ADAPTER_NOT_INTEGRATED =
  "adaptive-workspace-v2: the facts adapter boundary is not integrated yet; " +
  "the integration agent must map the final product wire types into AdaptiveWorkspaceFacts.";

export interface FactsAdapter {
  /** Maps the product wire picture into normalized facts. Input is unknown by design. */
  readonly toFacts: (wire: unknown) => AdaptiveWorkspaceFacts;
  /** Human label for the wire shape this adapter understands. */
  readonly wireLabel: string;
}

/**
 * Fails closed until the integration agent maps the final API types. A real
 * adapter must validate the wire input and produce only normalized facts.
 */
export const notIntegratedAdapter: FactsAdapter = {
  wireLabel: "product-api (unmapped)",
  toFacts: () => {
    throw new Error(FACTS_ADAPTER_NOT_INTEGRATED);
  },
};
