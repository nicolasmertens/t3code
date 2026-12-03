import { createFileRoute } from "@tanstack/react-router";

import { FleetProvidersPage } from "../components/fleet-providers/FleetProvidersPage";

export const Route = createFileRoute("/_chat/fleet")({
  component: FleetProvidersPage,
});
