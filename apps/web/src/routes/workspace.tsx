import { createFileRoute, redirect } from "@tanstack/react-router";

import { WorkspacePage } from "../features/workspace/WorkspacePage";

export const Route = createFileRoute("/workspace")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { workspaceProjectId?: string; planId?: string; stepId?: string; notification?: string } => ({
    ...(typeof search.workspaceProjectId === "string" && search.workspaceProjectId
      ? { workspaceProjectId: search.workspaceProjectId }
      : {}),
    ...(typeof search.planId === "string" && search.planId ? { planId: search.planId } : {}),
    ...(typeof search.stepId === "string" && search.stepId ? { stepId: search.stepId } : {}),
    ...(typeof search.notification === "string" ? { notification: search.notification } : {}),
  }),
  beforeLoad: async ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: WorkspacePage,
});
