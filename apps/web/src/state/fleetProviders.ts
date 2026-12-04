import type { FleetProvidersInput, FleetProvidersResult } from "@t3tools/contracts";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

const FLEET_PROVIDERS_TIMEOUT_MS = 20_000;

/** Uptime, response time and speed for every fleet provider, server and service. */
export const fleetProvidersQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "fleet-providers",
  staleTimeMs: 30_000,
  idleTtlMs: 120_000,
  execute: (input: FleetProvidersInput) =>
    executeConnectedEnvironmentHttpRequest({
      group: "fleetPanel",
      method: "POST",
      url: (urls) => urls.providers(),
      timeoutMs: FLEET_PROVIDERS_TIMEOUT_MS,
      request: ({ client, headers }) => client.providers({ headers, payload: input }),
    }),
});

export type { FleetProvidersResult };
