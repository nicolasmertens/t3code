import { OrchestratorMcpFailure, type ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ConditionWatchService from "../../../browne/ConditionWatchService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readThread } from "../../threadAccess.ts";
import { ConditionWatchToolkit } from "./tools.ts";

const DEFAULT_WATCH_DURATION_MS = 7 * 24 * 60 * 60 * 1_000;

const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle);

const mapConditionWatchError = (cause: ConditionWatchService.ConditionWatchError) =>
  new OrchestratorMcpFailure({
    code: cause.detail === "Thread not found." ? "invalid_request" : "orchestration_error",
    message: cause.detail,
  });

const resolveMaxWaitUntil = Effect.fn("mcp.conditionWatch.resolveMaxWaitUntil")(function* (
  requested: string | undefined,
  nowMs: number,
) {
  if (requested === undefined) {
    return DateTime.formatIso(DateTime.makeUnsafe(nowMs + DEFAULT_WATCH_DURATION_MS));
  }
  const parsed = DateTime.make(requested);
  if (Option.isNone(parsed) || DateTime.toEpochMillis(parsed.value) <= nowMs) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "`maxWaitUntil` must be a future ISO 8601 timestamp.",
    });
  }
  return requested;
});

export const layer = McpToolAccess.toLayer(ConditionWatchToolkit, {
  watch_condition: writesThread((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId);
      const watches = yield* ConditionWatchService.ConditionWatchService;
      const nowMs = yield* Clock.currentTimeMillis;
      const maxWaitUntil = yield* resolveMaxWaitUntil(input.maxWaitUntil, nowMs);
      return yield* watches
        .create({
          threadId: projection.thread.id,
          condition: input.condition,
          maxWaitUntil,
          ...(input.sources === undefined ? {} : { sources: input.sources }),
          ...(input.action === undefined ? {} : { action: input.action }),
          ...(input.onMatchPrompt === undefined ? {} : { onMatchPrompt: input.onMatchPrompt }),
          ...(input.onTimeoutPrompt === undefined
            ? {}
            : { onTimeoutPrompt: input.onTimeoutPrompt }),
          ...(input.wakeOnCompletion === undefined
            ? {}
            : { wakeOnCompletion: input.wakeOnCompletion }),
        })
        .pipe(Effect.mapError(mapConditionWatchError));
    }),
  ),
  cancel_condition_watch: writesThread((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId);
      const watches = yield* ConditionWatchService.ConditionWatchService;
      return yield* watches
        .cancel({ threadId: projection.thread.id })
        .pipe(Effect.mapError(mapConditionWatchError));
    }),
  ),
});
