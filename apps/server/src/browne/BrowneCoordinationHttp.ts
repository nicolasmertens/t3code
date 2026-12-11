import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentHttpApi,
  type EnvironmentInternalError,
  type EnvironmentRequestInvalidError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import * as DecisionAuditService from "./DecisionAuditService.ts";
import * as HumanTasksService from "./HumanTasksService.ts";
import * as ThreadTouchesService from "./ThreadTouchesService.ts";

function mapCoordinationError(
  error: HumanTasksService.HumanTasksError | DecisionAuditService.DecisionAuditError,
): Effect.Effect<never, EnvironmentInternalError | EnvironmentRequestInvalidError> {
  return error.kind === "internal"
    ? failEnvironmentInternal("internal_error", error)
    : failEnvironmentInvalidRequest("invalid_command");
}

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "browneCoordination",
  Effect.fnUntraced(function* (handlers) {
    const touches = yield* ThreadTouchesService.ThreadTouchesService;
    const tasks = yield* HumanTasksService.HumanTasksService;
    const decisions = yield* DecisionAuditService.DecisionAuditService;

    return handlers
      .handle(
        "listTouches",
        Effect.fn("environment.browneCoordination.listTouches")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* touches.snapshot(args.query).pipe(
            traceLocalHandlerWork,
            Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)),
          );
        }),
      )
      .handle(
        "releaseTouches",
        Effect.fn("environment.browneCoordination.releaseTouches")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* touches.release(args.payload).pipe(
            traceLocalHandlerWork,
            Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)),
          );
        }),
      )
      .handle(
        "listTasks",
        Effect.fn("environment.browneCoordination.listTasks")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* tasks.list(args.query).pipe(traceLocalHandlerWork);
        }),
      )
      .handle(
        "createTask",
        Effect.fn("environment.browneCoordination.createTask")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* tasks
            .create(args.payload, { createdBy: "user" })
            .pipe(
              traceLocalHandlerWork,
              Effect.catchTags({ HumanTasksError: mapCoordinationError }),
            );
        }),
      )
      .handle(
        "completeTask",
        Effect.fn("environment.browneCoordination.completeTask")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* tasks
            .complete(args.payload)
            .pipe(
              traceLocalHandlerWork,
              Effect.catchTags({ HumanTasksError: mapCoordinationError }),
            );
        }),
      )
      .handle(
        "reopenTask",
        Effect.fn("environment.browneCoordination.reopenTask")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* tasks
            .reopen(args.payload)
            .pipe(
              traceLocalHandlerWork,
              Effect.catchTags({ HumanTasksError: mapCoordinationError }),
            );
        }),
      )
      .handle(
        "dismissTask",
        Effect.fn("environment.browneCoordination.dismissTask")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* tasks
            .dismiss(args.payload)
            .pipe(
              traceLocalHandlerWork,
              Effect.catchTags({ HumanTasksError: mapCoordinationError }),
            );
        }),
      )
      .handle(
        "listDecisions",
        Effect.fn("environment.browneCoordination.listDecisions")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* decisions.list(args.query).pipe(traceLocalHandlerWork);
        }),
      )
      .handle(
        "recordDecision",
        Effect.fn("environment.browneCoordination.recordDecision")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* decisions
            .record(args.payload)
            .pipe(
              traceLocalHandlerWork,
              Effect.catchTags({ DecisionAuditError: mapCoordinationError }),
            );
        }),
      );
  }),
);
