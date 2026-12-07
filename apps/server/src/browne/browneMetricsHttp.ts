import { computeTrustSummary, readTelemetryEvents } from "@browne/core/telemetry";
import { AuthOrchestrationReadScope, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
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
import * as QuotaWarningService from "./QuotaWarningService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import { requestUrl } from "../requestUrl.ts";
import {
  isAutoShackleFeatureEnabled,
  resolveBrowneTelemetryPathFromEnv,
  resolveShackleWatermarkConfigFromEnv,
} from "./ShackleRolloverHook.ts";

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
const BROWNE_QUOTA_WARNINGS_PATH = "/api/browne/quota-warnings";
const LATENCY_CACHE_TTL_MS = 60_000;

interface RouterLatencyEntry {
  readonly providerInstanceId: string;
  readonly model: string;
  readonly sampleCount: number;
  readonly medianTurnSec: number;
  readonly medianSecPerItem: number | null;
}

let routerLatencyCache: {
  readonly updatedAtMs: number;
  readonly models: ReadonlyArray<RouterLatencyEntry>;
} | null = null;

function medianNumber(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

interface RouterLatencyRow {
  readonly provider_instance_id: string | null;
  readonly provider: string;
  readonly requested_at: string;
  readonly completed_at: string;
  readonly payload_json: string;
  readonly item_count: number;
}

// @effect-diagnostics-next-line globalDate:off - plain epoch-ms to ISO for the JSON response.
const isoFromMs = (ms: number): string => new Date(ms).toISOString();

function runModelFromPayload(payloadJson: string): string {
  try {
    const parsed = JSON.parse(payloadJson) as {
      model?: string;
      modelSelection?: { model?: string };
    };
    return parsed.modelSelection?.model ?? parsed.model ?? "";
  } catch {
    return "";
  }
}

/** Median turn time per provider instance and model; the last 2h wins once it has 3 samples. */
function summarizeRouterLatency(
  rows: ReadonlyArray<RouterLatencyRow>,
  since2hMs: number,
): RouterLatencyEntry[] {
  const buckets24h = new Map<string, { turnSecs: number[]; spiSecs: number[] }>();
  const buckets2h = new Map<string, { turnSecs: number[]; spiSecs: number[] }>();

  for (const row of rows) {
    const t0 = Date.parse(row.requested_at);
    const t1 = Date.parse(row.completed_at);
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) continue;
    const model = runModelFromPayload(row.payload_json);
    if (!model) continue;
    const instanceId = row.provider_instance_id ?? row.provider;
    const key = `${instanceId}::${model}`;
    const durSec = (t1 - t0) / 1000;
    const spi = row.item_count > 0 ? durSec / row.item_count : null;

    let b24 = buckets24h.get(key);
    if (!b24) {
      b24 = { turnSecs: [], spiSecs: [] };
      buckets24h.set(key, b24);
    }
    b24.turnSecs.push(durSec);
    if (spi !== null) b24.spiSecs.push(spi);

    if (t0 >= since2hMs) {
      let b2 = buckets2h.get(key);
      if (!b2) {
        b2 = { turnSecs: [], spiSecs: [] };
        buckets2h.set(key, b2);
      }
      b2.turnSecs.push(durSec);
      if (spi !== null) b2.spiSecs.push(spi);
    }
  }

  const models: RouterLatencyEntry[] = [];
  for (const [key, b24] of buckets24h.entries()) {
    const sep = key.indexOf("::");
    const providerInstanceId = key.slice(0, sep);
    const model = key.slice(sep + 2);
    const b2 = buckets2h.get(key);
    const chosen = b2 && b2.turnSecs.length >= 3 ? b2 : b24;
    models.push({
      providerInstanceId,
      model,
      sampleCount: chosen.turnSecs.length,
      medianTurnSec: Math.round(medianNumber(chosen.turnSecs) * 10) / 10,
      medianSecPerItem:
        chosen.spiSecs.length > 0 ? Math.round(medianNumber(chosen.spiSecs) * 10) / 10 : null,
    });
  }

  return models;
}

const makeRouterLatencyRoute = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return HttpRouter.add(
    "GET",
    BROWNE_ROUTER_LATENCY_PATH,
    Effect.gen(function* () {
      yield* authorizeMetricsRequest();
      const nowMs = yield* Clock.currentTimeMillis;
      if (
        routerLatencyCache !== null &&
        nowMs - routerLatencyCache.updatedAtMs < LATENCY_CACHE_TTL_MS
      ) {
        return HttpServerResponse.jsonUnsafe(
          {
            updatedAt: isoFromMs(routerLatencyCache.updatedAtMs),
            cached: true,
            models: routerLatencyCache.models,
          },
          { status: 200, headers: NO_STORE },
        );
      }

      const since24hIso = isoFromMs(nowMs - 24 * 60 * 60 * 1000);
      const since2hMs = nowMs - 2 * 60 * 60 * 1000;

      const rows = yield* sql<RouterLatencyRow>`
        SELECT
          r.provider_instance_id,
          r.provider,
          r.requested_at,
          r.completed_at,
          r.payload_json,
          (SELECT COUNT(*) FROM orchestration_v2_projection_turn_items i WHERE i.run_id = r.run_id) AS item_count
        FROM orchestration_v2_projection_runs r
        WHERE r.requested_at >= ${since24hIso}
          AND r.completed_at IS NOT NULL
          AND r.status = 'completed'
      `.pipe(Effect.orElseSucceed(() => [] as const));

      const models = summarizeRouterLatency(rows, since2hMs);

      routerLatencyCache = { updatedAtMs: nowMs, models };
      return HttpServerResponse.jsonUnsafe(
        {
          updatedAt: isoFromMs(nowMs),
          cached: false,
          models,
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

const quotaWarningsRoute = HttpRouter.add(
  "GET",
  BROWNE_QUOTA_WARNINGS_PATH,
  Effect.gen(function* () {
    yield* authorizeMetricsRequest();
    const quotaWarningsOption = yield* Effect.serviceOption(
      QuotaWarningService.QuotaWarningService,
    );
    if (Option.isNone(quotaWarningsOption)) {
      return HttpServerResponse.jsonUnsafe(
        { available: false, reason: "QuotaWarningService not active" },
        { status: 503, headers: NO_STORE },
      );
    }
    const snapshot = yield* quotaWarningsOption.value.getStatus;
    return HttpServerResponse.jsonUnsafe(
      { available: true, ...snapshot },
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

export const layer = Layer.mergeAll(
  metricsRoute,
  quotaWarningsRoute,
  Layer.unwrap(makeThreadChainRoute),
  Layer.unwrap(makeRouterLatencyRoute),
);
