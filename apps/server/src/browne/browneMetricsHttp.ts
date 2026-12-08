import { computeTrustSummary, readTelemetryEvents } from "@browne/core/telemetry";
import { AuthOrchestrationReadScope, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import { requestUrl } from "../requestUrl.ts";
import {
  isAutoShackleFeatureEnabled,
  resolveBrowneTelemetryPathFromEnv,
  resolveShackleWatermarkConfigFromEnv,
} from "./ShackleRolloverHook.ts";
import { getRouterLatency } from "./routerLatency.ts";

const BROWNE_METRICS_PATH = "/api/browne/metrics";
const BROWNE_THREADS_PREFIX = "/api/browne/threads/";
const NO_STORE = { "cache-control": "no-store" } as const;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

function isLoopbackRequest(request: HttpServerRequest.HttpServerRequest): boolean {
  const remote = Option.getOrUndefined(request.remoteAddress);
  if (remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1") {
    return true;
  }
  const url = requestUrl(request);
  return Option.isSome(url) && LOOPBACK_HOSTS.has(url.value.hostname);
}

const authorizeMetricsRequest = Effect.fnUntraced(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (isLoopbackRequest(request)) {
    return;
  }
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
  if (!session.scopes.includes(AuthOrchestrationReadScope)) {
    return yield* failEnvironmentScopeRequired(AuthOrchestrationReadScope);
  }
});

const metricsRoute = HttpRouter.add(
  "GET",
  BROWNE_METRICS_PATH,
  Effect.gen(function* () {
    yield* authorizeMetricsRequest();
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const telemetryPath =
      resolveBrowneTelemetryPathFromEnv() ?? path.join(config.stateDir, "browne-telemetry.jsonl");
    const events = yield* readTelemetryEvents(telemetryPath);
    const summary = computeTrustSummary(events, { windowDays: 30 });
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const settingOn = yield* serverSettings.getSettings.pipe(
      Effect.map((current) => current.browneAutoShacklesEnabled),
      Effect.orElseSucceed(() => false),
    );
    return HttpServerResponse.jsonUnsafe(
      {
        autoShacklesEnabled: isAutoShackleFeatureEnabled() || settingOn,
        watermarks: resolveShackleWatermarkConfigFromEnv(),
        telemetryPath,
        eventCount: events.length,
        summary,
        recentEvents: events.slice(-25),
      },
      { status: 200, headers: NO_STORE },
    );
  }).pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
    }),
  ),
);

const makeThreadChainRoute = Effect.gen(function* () {
  const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
  return HttpRouter.add(
    "GET",
    `${BROWNE_THREADS_PREFIX}*`,
    Effect.gen(function* () {
      yield* authorizeMetricsRequest();
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = requestUrl(request);
      if (Option.isNone(url)) {
        return HttpServerResponse.jsonUnsafe(
          { error: "Invalid URL" },
          { status: 400, headers: NO_STORE },
        );
      }
      const suffix = url.value.pathname.slice(BROWNE_THREADS_PREFIX.length);
      const match = /^([^/]+)\/chain\/?$/.exec(suffix);
      if (!match?.[1]) {
        return HttpServerResponse.jsonUnsafe(
          { error: "Not Found" },
          { status: 404, headers: NO_STORE },
        );
      }
      const rawThreadId = decodeURIComponent(match[1]);
      const projection = yield* projections
        .getThreadProjection(ThreadId.make(rawThreadId))
        .pipe(Effect.orElseSucceed(() => null));
      if (projection === null) {
        return HttpServerResponse.jsonUnsafe(
          { error: "Thread not found" },
          { status: 404, headers: NO_STORE },
        );
      }

      const shackleHandoffs = projection.contextHandoffs
        .filter((handoff) => handoff.strategy === "shackle_conclusion")
        .map((handoff, index) => ({
          index: index + 1,
          id: handoff.id,
          status: handoff.status,
          fromProviderThreadIds: handoff.fromProviderThreadIds,
          toProviderThreadId: handoff.toProviderThreadId,
          targetRunId: handoff.targetRunId,
          summaryChars: handoff.summaryText?.length ?? 0,
          estimatedSummaryTokens: Math.ceil((handoff.summaryText?.length ?? 0) / 4),
          summaryText: handoff.summaryText,
          createdAt: handoff.createdAt,
        }));

      const allProviderThreads = projection.providerThreads.map((pt) => ({
        id: pt.id,
        driver: pt.driver,
        providerInstanceId: pt.providerInstanceId,
        contextUsage: pt.contextUsage,
        runCount: projection.runs.filter((run) => run.providerThreadId === pt.id).length,
        createdAt: pt.createdAt,
      }));
      const activeShackles = allProviderThreads
        .filter((pt) => pt.runCount > 0)
        .map((pt, index) => ({
          shackleNumber: index + 1,
          ...pt,
        }));

      const baseline = resolveShackleWatermarkConfigFromEnv().baselinePrefixPlusConclusionTokens;
      const estimatedTokensSavedTotal = activeShackles
        .slice(0, Math.max(0, activeShackles.length - 1))
        .reduce((acc, pt) => acc + Math.max(0, (pt.contextUsage?.usedTokens ?? 0) - baseline), 0);

      return HttpServerResponse.jsonUnsafe(
        {
          threadId: projection.thread.id,
          title: projection.thread.title,
          autoShackleDisabled: projection.thread.autoShackleDisabled ?? false,
          activeProviderThreadId: projection.thread.activeProviderThreadId,
          shackleCount: activeShackles.length,
          allProviderThreadsCount: allProviderThreads.length,
          rolloverCount: shackleHandoffs.length,
          estimatedTokensSavedTotal,
          totalRuns: projection.runs.length,
          totalItems: projection.turnItems.length,
          providerThreads: activeShackles,
          shackleHandoffs,
          runs: projection.runs.map((run) => ({
            ordinal: run.ordinal,
            id: run.id,
            providerThreadId: run.providerThreadId,
            providerInstanceId: run.providerInstanceId,
            status: run.status,
            startedAt: run.startedAt,
            completedAt: run.completedAt,
          })),
        },
        { status: 200, headers: NO_STORE },
      );
    }).pipe(
      Effect.catchTags({
        EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
        EnvironmentInternalError: HttpServerRespondable.toResponse,
        EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
      }),
    ),
  );
});

const BROWNE_ROUTER_LATENCY_PATH = "/api/browne/router/latency";

const makeRouterLatencyRoute = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return HttpRouter.add(
    "GET",
    BROWNE_ROUTER_LATENCY_PATH,
    Effect.gen(function* () {
      yield* authorizeMetricsRequest();
      const nowMs = yield* Clock.currentTimeMillis;
      const result = yield* getRouterLatency(sql, nowMs);
      return HttpServerResponse.jsonUnsafe(
        {
          updatedAt: DateTime.formatIso(DateTime.makeUnsafe(result.updatedAtMs)),
          cached: result.cached,
          models: result.models,
        },
        { status: 200, headers: NO_STORE },
      );
    }).pipe(
      Effect.catchTags({
        EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
        EnvironmentInternalError: HttpServerRespondable.toResponse,
        EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
      }),
    ),
  );
});

export const layer = Layer.mergeAll(
  metricsRoute,
  Layer.unwrap(makeThreadChainRoute),
  Layer.unwrap(makeRouterLatencyRoute),
);
