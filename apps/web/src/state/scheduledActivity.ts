import type { ScheduledActivityQueryInput, ScheduledActivityResult } from "@t3tools/contracts";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "../connection/runtime";

const SCHEDULED_ACTIVITY_TIMEOUT_MS = 20_000;

export type ScheduledActivityQueryState = ScheduledActivityResult | null;

export const scheduledActivityEnvironment = {
  list: createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
    label: "scheduled-activity:list",
    staleTimeMs: 15_000,
    idleTtlMs: 60_000,
    execute: (input: ScheduledActivityQueryInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "scheduledActivity",
        method: "POST",
        url: (urls) => urls.list(),
        timeoutMs: SCHEDULED_ACTIVITY_TIMEOUT_MS,
        request: ({ client, headers }) => client.list({ headers, payload: input }),
      }).pipe(
        Effect.map((data): ScheduledActivityQueryState => data),
        Effect.orElseSucceed((): ScheduledActivityQueryState => null),
      ),
  }),
};
