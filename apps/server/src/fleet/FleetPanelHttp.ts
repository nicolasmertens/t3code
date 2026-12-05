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
  failEnvironmentInvalidRequest,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import * as BringEmailService from "./BringEmailService.ts";
import * as BringResearchService from "./BringResearchService.ts";
import * as DiscussEmailsService from "./DiscussEmailsService.ts";
import * as FleetPanelService from "./FleetPanelService.ts";
import * as FleetProvidersService from "./FleetProvidersService.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "fleetPanel",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* FleetPanelService.FleetPanelService;
    const discussEmails = yield* DiscussEmailsService.DiscussEmailsService;
    const bringEmail = yield* BringEmailService.BringEmailService;
    const bringResearch = yield* BringResearchService.BringResearchService;
    const providers = yield* FleetProvidersService.FleetProvidersService;

    return handlers
      .handle(
        "context",
        Effect.fn("environment.fleetPanel.context")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* service.getContext(args.payload).pipe(
            traceLocalHandlerWork,
            Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)),
          );
        }),
      )
      .handle(
        "action",
        Effect.fn("environment.fleetPanel.action")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* service.runAction(args.payload).pipe(
            traceLocalHandlerWork,
            Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)),
          );
        }),
      )
      .handle(
        "prepareDiscussEmails",
        Effect.fn("environment.fleetPanel.prepareDiscussEmails")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* discussEmails
            .prepareDiscussEmails(args.payload)
            .pipe(traceLocalHandlerWork);
        }),
      )
      .handle(
        "bringEmail",
        Effect.fn("environment.fleetPanel.bringEmail")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* bringEmail.bringEmail(args.payload).pipe(
            traceLocalHandlerWork,
            Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)),
          );
        }),
      )
      .handle(
        "bringResearch",
        Effect.fn("environment.fleetPanel.bringResearch")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* bringResearch.bringResearch(args.payload).pipe(
            traceLocalHandlerWork,
            Effect.catchTags({
              BringResearchInvalidInputError: () =>
                failEnvironmentInvalidRequest("invalid_command"),
              BringResearchError: (cause) => failEnvironmentInternal("internal_error", cause),
            }),
          );
        }),
      )
      .handle(
        "emailThread",
        Effect.fn("environment.fleetPanel.emailThread")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* bringEmail.getEmailThread(args.query).pipe(
            traceLocalHandlerWork,
            Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)),
          );
        }),
      )
      .handle(
        "providers",
        Effect.fn("environment.fleetPanel.providers")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* providers.getProviders(args.payload).pipe(traceLocalHandlerWork);
        }),
      );
  }),
);
