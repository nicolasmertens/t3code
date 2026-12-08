import { AuthOrchestrationReadScope, EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import * as ScheduledTaskActivityService from "./ScheduledTaskActivityService.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "scheduledActivity",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* ScheduledTaskActivityService.ScheduledTaskActivityService;

    return handlers.handle(
      "list",
      Effect.fn("environment.scheduledActivity.list")(function* (args) {
        yield* annotateEnvironmentRequest(args.endpoint.name);
        yield* requireEnvironmentScope(AuthOrchestrationReadScope);
        return yield* service.list(args.payload).pipe(traceLocalHandlerWork);
      }),
    );
  }),
);
