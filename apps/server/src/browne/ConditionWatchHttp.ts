import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import * as ConditionWatchService from "./ConditionWatchService.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "conditionWatch",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* ConditionWatchService.ConditionWatchService;

    return handlers
      .handle(
        "create",
        Effect.fn("environment.conditionWatch.create")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* service.create(args.payload).pipe(
            traceLocalHandlerWork,
            Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)),
          );
        }),
      )
      .handle(
        "cancel",
        Effect.fn("environment.conditionWatch.cancel")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* service.cancel(args.payload).pipe(traceLocalHandlerWork);
        }),
      )
      .handle(
        "get",
        Effect.fn("environment.conditionWatch.get")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* service.get(args.payload).pipe(traceLocalHandlerWork);
        }),
      )
      .handle(
        "list",
        Effect.fn("environment.conditionWatch.list")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* service.list.pipe(traceLocalHandlerWork);
        }),
      );
  }),
);
