import { createFileRoute, redirect } from "@tanstack/react-router";

import { WorkspacePage } from "../features/workspace/WorkspacePage";

export const Route = createFileRoute("/workspace")({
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
