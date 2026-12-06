export interface HumanAcceptance {
  /** Git evidence reviewed when this decision was made. Legacy decisions cannot resolve findings. */
  readonly diffFingerprint?: string | undefined;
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
