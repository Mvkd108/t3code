import { createFileRoute, redirect } from "@tanstack/react-router";

import { LivingMapPage, type LivingMapView } from "../features/living-map/LivingMapPage";

function LivingMapRoute() {
  const { view } = Route.useSearch();
  return <LivingMapPage view={view} />;
}

export const Route = createFileRoute("/living-map")({
  validateSearch: (search: Record<string, unknown>): { view: LivingMapView } => ({
    view: search.view === "deck" ? "deck" : "terminal",
  }),
  beforeLoad: async ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: LivingMapRoute,
});
