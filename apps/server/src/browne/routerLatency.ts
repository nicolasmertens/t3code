import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

const LATENCY_CACHE_TTL_MS = 60_000;

export interface RouterLatencyEntry {
  readonly providerInstanceId: string;
  readonly model: string;
  readonly sampleCount: number;
  readonly medianTurnSec: number;
  readonly medianSecPerItem: number | null;
}

interface RouterLatencyRow {
  readonly provider_instance_id: string | null;
  readonly provider: string;
  readonly requested_at: string;
  readonly completed_at: string;
  readonly payload_json: string;
  readonly item_count: number;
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

export const getRouterLatency = Effect.fn("BrowneMetrics.getRouterLatency")(function* (
  sql: SqlClient.SqlClient,
  nowMs: number,
) {
  if (
    routerLatencyCache !== null &&
    nowMs >= routerLatencyCache.updatedAtMs &&
    nowMs - routerLatencyCache.updatedAtMs < LATENCY_CACHE_TTL_MS
  ) {
    return {
      updatedAtMs: routerLatencyCache.updatedAtMs,
      cached: true,
      models: routerLatencyCache.models,
    } as const;
  }

  const since24hIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs - 24 * 60 * 60 * 1000));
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
  return {
    updatedAtMs: nowMs,
    cached: false,
    models,
  } as const;
});
