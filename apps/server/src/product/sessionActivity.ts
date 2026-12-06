import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Harness } from "@review-workspace-next/harness";
import { ProductStore } from "@review-workspace-next/product-store";
import { computePlanFingerprint } from "@review-workspace-next/product-domain";
import type { AttentionItem, RunReviewEntry } from "./projectReview.ts";

export interface ProjectSessionActivity {
  readonly projectId: string;
  readonly workspaceRoot: string;
  readonly runs: RunReviewEntry[];
  readonly attention: Array<AttentionItem & { readonly requestId?: string }>;
}

/** Notifications need durable session state, never Git scans or provider calls. */
export const sessionActivity = Effect.gen(function* () {
  const store = yield* ProductStore;
  const harness = yield* Harness;
  const projects = yield* harness.listProjects();
  const activity = new Map<string, ProjectSessionActivity>(
    projects.map((project) => [project.projectId, { ...project, runs: [], attention: [] }]),
  );
  const planIds = yield* store.listPlanIds();
  for (const planId of planIds) {
    const plan = yield* store.loadPlan(planId);
    if (Option.isNone(plan)) continue;
    const runs = yield* store.listRunsByPlan(planId);
    for (const run of runs) {
      const projectId =
        run.projectId ?? plan.value.steps.find((step) => step.id === run.stepId)?.target.projectId;
      const project = projectId ? activity.get(projectId) : undefined;
      if (!project) continue;
      project.runs.push({
        runId: run.runId,
        planId: run.planId,
        stepId: run.stepId,
        state: run.state,
        providerInstanceId: run.providerInstanceId,
        providerModelId: run.providerModelId,
        createdAt: run.createdAt,
        ...(run.terminalAt ? { terminalAt: run.terminalAt } : {}),
      });
      if (
        run.state === "blocked-on-question" ||
        run.state === "blocked-on-permission" ||
        run.state === "needs-recovery-decision" ||
        run.state === "failed"
      ) {
        const events = run.state.startsWith("blocked") ? yield* store.listRunEvents(run.runId) : [];
        const request = events.findLast(
          (event) =>
            event.sessionId === run.harnessSessionId &&
            event.kind ===
              (run.state === "blocked-on-question" ? "question" : "permission-request"),
        );
        project.attention.push({
          kind: run.state,
          planId,
          stepId: run.stepId,
          ...(run.errorDetail ? { detail: run.errorDetail } : {}),
          ...(request && "requestId" in request ? { requestId: request.requestId } : {}),
        });
      }
    }
    if (
      plan.value.approval.state === "draft" ||
      plan.value.approval.state === "awaiting-approval"
    ) {
      const projectIds = new Set(plan.value.steps.map((step) => step.target.projectId));
      for (const projectId of projectIds) {
        if (!projectId) continue;
        activity.get(projectId)?.attention.push({
          kind: "awaiting-approval",
          planId,
          planFingerprint: computePlanFingerprint(plan.value),
        });
      }
    }
  }
  return [...activity.values()];
});
