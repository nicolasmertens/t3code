import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { DomainClass, EffortLevel, ModelFamily } from "./policy.ts";

export const RoutingDecisionEvent = Schema.Struct({
  kind: Schema.Literal("routing_decision"),
  timestamp: Schema.String,
  threadId: Schema.String,
  domain: DomainClass,
  providerInstanceId: Schema.String,
  model: Schema.String,
  family: ModelFamily,
  effort: EffortLevel,
  confidence: Schema.Number,
  isProbe: Schema.Boolean,
});
export type RoutingDecisionEvent = typeof RoutingDecisionEvent.Type;

export const ShackleRolloverEvent = Schema.Struct({
  kind: Schema.Literal("shackle_rollover"),
  timestamp: Schema.String,
  threadId: Schema.String,
  shackleIndex: Schema.Number,
  reason: Schema.Literals(["soft_watermark_boundary", "hard_watermark"]),
  previousUsedTokens: Schema.Number,
  conclusionTokens: Schema.Number,
  estimatedTokensSavedNextTurn: Schema.Number,
});
export type ShackleRolloverEvent = typeof ShackleRolloverEvent.Type;

export const CrossCheckOutcomeEvent = Schema.Struct({
  kind: Schema.Literal("crosscheck_outcome"),
  timestamp: Schema.String,
  threadId: Schema.String,
  domain: DomainClass,
  authorLane: Schema.String,
  reviewerLane: Schema.String,
  verdict: Schema.Literals(["sound", "caveats", "flawed"]),
  uncitedClaimCount: Schema.Number,
});
export type CrossCheckOutcomeEvent = typeof CrossCheckOutcomeEvent.Type;

export const UnderThinkingSignalEvent = Schema.Struct({
  kind: Schema.Literal("under_thinking_signal"),
  timestamp: Schema.String,
  threadId: Schema.String,
  domain: DomainClass,
  lane: Schema.String,
  effort: EffortLevel,
  signal: Schema.Literals([
    "test_failed",
    "edit_reverted",
    "executor_remand",
    "user_correction",
    "crosscheck_flawed",
  ]),
});
export type UnderThinkingSignalEvent = typeof UnderThinkingSignalEvent.Type;

export const BrowneTelemetryEvent = Schema.Union([
  RoutingDecisionEvent,
  ShackleRolloverEvent,
  CrossCheckOutcomeEvent,
  UnderThinkingSignalEvent,
]);
export type BrowneTelemetryEvent = typeof BrowneTelemetryEvent.Type;

const BrowneTelemetryEventJson = Schema.fromJsonString(BrowneTelemetryEvent);
const encodeTelemetryEventJson = Schema.encodeEffect(BrowneTelemetryEventJson);
const decodeTelemetryEventJson = Schema.decodeUnknownEffect(BrowneTelemetryEventJson);

export interface DomainLaneTrustSummary {
  readonly domain: DomainClass;
  readonly lane: string;
  readonly auditedRuns: number;
  readonly soundRuns: number;
  readonly flawedRuns: number;
  readonly underThinkingSignals: number;
  readonly verifiedPassRate: number;
  readonly regretRate: number;
  readonly consecutiveSpotlessRuns: number;
  readonly eligibleForDownwardProbe: boolean;
}

export interface BrowneTrustReport {
  readonly windowDays: number;
  readonly totalRollovers: number;
  readonly estimatedTokensSavedByShackles: number;
  readonly buckets: ReadonlyArray<DomainLaneTrustSummary>;
}

export const appendTelemetryEvent = Effect.fn("browneCore.appendTelemetryEvent")(function* (
  filePath: string,
  event: BrowneTelemetryEvent,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
  const serialized = yield* encodeTelemetryEventJson(event);
  yield* fs.writeFileString(filePath, `${serialized}\n`, { flag: "a" });
});

export const readTelemetryEvents = Effect.fn("browneCore.readTelemetryEvents")(function* (
  filePath: string,
): Effect.fn.Return<ReadonlyArray<BrowneTelemetryEvent>, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
  if (!exists) return [];

  const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  const events: Array<BrowneTelemetryEvent> = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const decoded = yield* decodeTelemetryEventJson(trimmed).pipe(Effect.option);
    if (decoded._tag === "Some") {
      events.push(decoded.value);
    }
  }
  return events;
});

export function computeTrustSummary(
  events: ReadonlyArray<BrowneTelemetryEvent>,
  options?: {
    readonly windowDays?: number;
    readonly nowMs?: number;
    readonly probeStreakThreshold?: number;
    readonly protectedDomains?: ReadonlySet<DomainClass>;
  },
): BrowneTrustReport {
  const windowDays = options?.windowDays ?? 30;
  const cutoffMs = options?.nowMs === undefined ? null : options.nowMs - windowDays * 86_400_000;
  const probeThreshold = options?.probeStreakThreshold ?? 10;
  const protectedDomains =
    options?.protectedDomains ??
    new Set<DomainClass>(["finance", "tax", "legal", "sealed", "persona"]);

  const inWindow =
    cutoffMs === null
      ? events
      : events.filter((event) => {
          const ts = Date.parse(event.timestamp);
          return Number.isNaN(ts) || ts >= cutoffMs;
        });

  let totalRollovers = 0;
  let estimatedTokensSavedByShackles = 0;

  interface BucketMutable {
    domain: DomainClass;
    lane: string;
    auditedRuns: number;
    soundRuns: number;
    flawedRuns: number;
    underThinkingSignals: number;
    consecutiveSpotlessRuns: number;
  }

  const buckets = new Map<string, BucketMutable>();
  const getBucket = (domain: DomainClass, lane: string): BucketMutable => {
    const key = `${domain}::${lane}`;
    let existing = buckets.get(key);
    if (existing === undefined) {
      existing = {
        domain,
        lane,
        auditedRuns: 0,
        soundRuns: 0,
        flawedRuns: 0,
        underThinkingSignals: 0,
        consecutiveSpotlessRuns: 0,
      };
      buckets.set(key, existing);
    }
    return existing;
  };

  for (const event of inWindow) {
    if (event.kind === "shackle_rollover") {
      totalRollovers += 1;
      estimatedTokensSavedByShackles += event.estimatedTokensSavedNextTurn;
      continue;
    }
    if (event.kind === "crosscheck_outcome") {
      const bucket = getBucket(event.domain, event.authorLane);
      bucket.auditedRuns += 1;
      if (event.verdict === "sound") {
        bucket.soundRuns += 1;
        bucket.consecutiveSpotlessRuns += 1;
      } else if (event.verdict === "flawed") {
        bucket.flawedRuns += 1;
        bucket.consecutiveSpotlessRuns = 0;
      } else {
        bucket.consecutiveSpotlessRuns = 0;
      }
      continue;
    }
    if (event.kind === "under_thinking_signal") {
      const bucket = getBucket(event.domain, event.lane);
      bucket.underThinkingSignals += 1;
      bucket.consecutiveSpotlessRuns = 0;
    }
  }

  const summarized = Array.from(buckets.values()).map((bucket): DomainLaneTrustSummary => {
    const verifiedPassRate = bucket.auditedRuns === 0 ? 1 : bucket.soundRuns / bucket.auditedRuns;
    const denominator = Math.max(1, bucket.auditedRuns + bucket.underThinkingSignals);
    const regretRate = (bucket.flawedRuns + bucket.underThinkingSignals) / denominator;
    return {
      domain: bucket.domain,
      lane: bucket.lane,
      auditedRuns: bucket.auditedRuns,
      soundRuns: bucket.soundRuns,
      flawedRuns: bucket.flawedRuns,
      underThinkingSignals: bucket.underThinkingSignals,
      verifiedPassRate,
      regretRate,
      consecutiveSpotlessRuns: bucket.consecutiveSpotlessRuns,
      eligibleForDownwardProbe:
        !protectedDomains.has(bucket.domain) && bucket.consecutiveSpotlessRuns >= probeThreshold,
    };
  });

  return {
    windowDays,
    totalRollovers,
    estimatedTokensSavedByShackles,
    buckets: summarized,
  };
}

export const computeTrustSummaryNow = Effect.fn("browneCore.computeTrustSummaryNow")(function* (
  events: ReadonlyArray<BrowneTelemetryEvent>,
  options?: {
    readonly windowDays?: number;
    readonly probeStreakThreshold?: number;
    readonly protectedDomains?: ReadonlySet<DomainClass>;
  },
) {
  const now = yield* DateTime.now;
  return computeTrustSummary(events, {
    ...options,
    nowMs: DateTime.toEpochMillis(now),
  });
});
