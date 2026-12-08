import { createFileRoute } from "@tanstack/react-router";

import {
  ScheduledAutomationsPage,
  validateScheduledAutomationsSearch,
} from "../components/scheduled/ScheduledAutomationsPage";

export const Route = createFileRoute("/_chat/scheduled")({
  validateSearch: validateScheduledAutomationsSearch,
  component: ScheduledAutomationsPage,
});
