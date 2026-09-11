/**
 * HumanAcceptance is the operator's final decision about completed work.
 *
 * It must remain distinct from:
 * - the provider having finished a session,
 * - an agent claiming success,
 * - trusted checks passing,
 * - review passing,
 * - the work being merge-ready.
 *
 * Nothing may pre-approve it. A policy that grants approval categories may
 * never grant final acceptance.
 */

export interface HumanAcceptance {
  readonly runId: string;
  /** The step whose run this acceptance refers to. */
  readonly stepId?: string | undefined;
  readonly accepted: boolean;
  readonly decidedAt: string;
  readonly decidedBy: string;
  readonly note?: string | undefined;
  /** The plan/target identity this acceptance refers to. */
  readonly planId?: string | undefined;
}

export function isAccepted(acceptance: HumanAcceptance | undefined): boolean {
  return acceptance?.accepted === true;
}

export function isRejected(acceptance: HumanAcceptance | undefined): boolean {
  return acceptance?.accepted === false;
}
