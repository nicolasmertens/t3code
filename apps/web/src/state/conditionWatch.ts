import type {
  ConditionWatchCreateInput,
  ConditionWatchListResult,
  ConditionWatchResult,
  ConditionWatchThreadInput,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { connectionAtomRuntime } from "../connection/runtime";

const CONDITION_WATCH_TIMEOUT_MS = 20_000;

/**
 * null when the server has no condition watches (upstream T3 Code, or an older Browne).
 * Returns `{ watch: null, error }` when a connected server fails to answer.
 */
export type ConditionWatchQueryState =
  | (ConditionWatchResult & { readonly error?: string | null })
  | null;

function isUnsupportedConditionWatchError(cause: unknown): boolean {
  if (!cause || typeof cause !== "object") return false;
  const candidate = cause as {
    readonly _tag?: unknown;
    readonly status?: unknown;
    readonly response?: { readonly status?: unknown };
  };
  if (candidate._tag === "EnvironmentResourceNotFoundError") return true;
  if (candidate._tag === "RemoteEnvironmentAuthUndeclaredStatusError") {
    return candidate.status === 404 || candidate.status === 501;
  }
  const status =
    typeof candidate.status === "number"
      ? candidate.status
      : typeof candidate.response?.status === "number"
        ? candidate.response.status
        : null;
  return status === 404 || status === 501;
}

export const conditionWatchEnvironment = {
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
        Effect.catch((cause): Effect.Effect<ConditionWatchQueryState> => {
          if (isUnsupportedConditionWatchError(cause)) {
            return Effect.succeed<ConditionWatchQueryState>(null);
          }
          return Effect.succeed<ConditionWatchQueryState>({
            watch: null,
            error: cause instanceof Error ? cause.message : String(cause),
          });
        }),
      ),
  }),
  list: createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
    label: "condition-watch:list",
    staleTimeMs: 30_000,
    idleTtlMs: 60_000,
    execute: (_input: Record<string, never>) =>
      executeConnectedEnvironmentHttpRequest({
        group: "conditionWatch",
        method: "GET",
        url: (urls) => urls.list(),
        timeoutMs: CONDITION_WATCH_TIMEOUT_MS,
        request: ({ client, headers }) => client.list({ headers }),
      }).pipe(Effect.orElseSucceed((): ConditionWatchListResult => ({ watches: [] }))),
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

export function refreshConditionWatchQueries(
  environmentId: EnvironmentId,
  threadId?: ThreadId,
): void {
  appAtomRegistry.refresh(conditionWatchEnvironment.list({ environmentId, input: {} }));
  if (threadId !== undefined) {
    appAtomRegistry.refresh(conditionWatchEnvironment.get({ environmentId, input: { threadId } }));
  }
}
