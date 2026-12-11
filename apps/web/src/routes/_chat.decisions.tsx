import { createFileRoute } from "@tanstack/react-router";
import {
  CoordinationHubPage,
  validateCoordinationHubSearch,
} from "../components/coordination/CoordinationHubPage";

export const Route = createFileRoute("/_chat/decisions")({
  validateSearch: validateCoordinationHubSearch,
  component: CoordinationHubPage,
});
