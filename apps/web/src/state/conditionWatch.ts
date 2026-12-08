import type {
  ConditionWatchCreateInput,
  ConditionWatchListResult,
  ConditionWatchResult,
  ConditionWatchThreadInput,
} from "@t3tools/contracts";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "../connection/runtime";

const CONDITION_WATCH_TIMEOUT_MS = 20_000;

/** null when the server has no condition watches (upstream T3 Code, or an older Browne). */
export type ConditionWatchQueryState = ConditionWatchResult | null;
export type ConditionWatchListQueryState = ConditionWatchListResult | null;

export const conditionWatchEnvironment = {
  list: createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
    label: "condition-watch:list",
    staleTimeMs: 15_000,
    idleTtlMs: 60_000,
    execute: (_input: Record<string, never>) =>
      executeConnectedEnvironmentHttpRequest({
        group: "conditionWatch",
        method: "GET",
        url: (urls) => urls.list(),
        timeoutMs: CONDITION_WATCH_TIMEOUT_MS,
        request: ({ client, headers }) => client.list({ headers }),
      }).pipe(
        Effect.map((data): ConditionWatchListQueryState => data),
        Effect.orElseSucceed((): ConditionWatchListQueryState => null),
      ),
  }),
  get: createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
    label: "condition-watch:get",
    staleTimeMs: 15_000,
    idleTtlMs: 60_000,
    execute: (input: ConditionWatchThreadInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "conditionWatch",
        method: "POST",
        url: (urls) => urls.get(),
        timeoutMs: CONDITION_WATCH_TIMEOUT_MS,
        request: ({ client, headers }) => client.get({ headers, payload: input }),
      }).pipe(
        Effect.map((data): ConditionWatchQueryState => data),
        Effect.orElseSucceed((): ConditionWatchQueryState => null),
      ),
  }),
  create: createEnvironmentCommand(connectionAtomRuntime, {
    label: "condition-watch:create",
    execute: (input: ConditionWatchCreateInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "conditionWatch",
        method: "POST",
        url: (urls) => urls.create(),
        timeoutMs: CONDITION_WATCH_TIMEOUT_MS,
        request: ({ client, headers }) => client.create({ headers, payload: input }),
      }),
  }),
  cancel: createEnvironmentCommand(connectionAtomRuntime, {
    label: "condition-watch:cancel",
    execute: (input: ConditionWatchThreadInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "conditionWatch",
        method: "POST",
        url: (urls) => urls.cancel(),
        timeoutMs: CONDITION_WATCH_TIMEOUT_MS,
        request: ({ client, headers }) => client.cancel({ headers, payload: input }),
      }),
  }),
};
