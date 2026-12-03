import * as Schema from "effect/Schema";

/** Sections of the Fleet providers page. */
export const FleetProviderGroup = Schema.Literals([
  "models",
  "voice",
  "gpu",
  "servers",
  "services",
]);
export type FleetProviderGroup = typeof FleetProviderGroup.Type;

/**
 * How an entry is measured. `subscription` entries are never probed with model calls (that would
 * spend quota); their speed comes from real Browne turns.
 */
export const FleetProviderKind = Schema.Literals(["subscription", "api", "host", "endpoint"]);
export type FleetProviderKind = typeof FleetProviderKind.Type;

export const FleetProviderStatus = Schema.Literals(["up", "degraded", "down", "no_key", "unknown"]);
export type FleetProviderStatus = typeof FleetProviderStatus.Type;

/** One hour of health checks. `okRatio` is null when nothing ran in that hour. */
export const FleetProviderHourBucket = Schema.Struct({
  hourStart: Schema.String,
  okRatio: Schema.NullOr(Schema.Number),
  latencyMs: Schema.NullOr(Schema.Number),
});
export type FleetProviderHourBucket = typeof FleetProviderHourBucket.Type;

/** Metrics from real Browne turns on this provider in the last 24 hours. */
export const FleetProviderPassive = Schema.Struct({
  turns24h: Schema.Number,
  failed24h: Schema.Number,
  medianTurnSeconds: Schema.NullOr(Schema.Number),
  /** Output tokens over the whole turn's wall time, tools included. Not raw model speed. */
  effectiveTokensPerSecond: Schema.NullOr(Schema.Number),
  lastTurnAt: Schema.NullOr(Schema.String),
});
export type FleetProviderPassive = typeof FleetProviderPassive.Type;

export const FleetProviderEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  group: FleetProviderGroup,
  kind: FleetProviderKind,
  /** What the fleet uses it for. */
  role: Schema.String,
  /** Model or target the test call uses, when there is one. */
  target: Schema.NullOr(Schema.String),
  status: FleetProviderStatus,
  detail: Schema.NullOr(Schema.String),
  lastCheckedAt: Schema.NullOr(Schema.String),
  uptime24h: Schema.NullOr(Schema.Number),
  uptime7d: Schema.NullOr(Schema.Number),
  /** Median health-check round trip in the last 24 hours. */
  latencyP50Ms: Schema.NullOr(Schema.Number),
  /** Median time to first token of the hourly test call in the last 24 hours. */
  ttftP50Ms: Schema.NullOr(Schema.Number),
  /** Median output tokens per second of the hourly test call in the last 24 hours. */
  tokensPerSecondP50: Schema.NullOr(Schema.Number),
  lastProbeAt: Schema.NullOr(Schema.String),
  hourly: Schema.Array(FleetProviderHourBucket),
  passive: Schema.NullOr(FleetProviderPassive),
});
export type FleetProviderEntry = typeof FleetProviderEntry.Type;

export const FleetProvidersInput = Schema.Struct({
  /** Run a health round now instead of returning the cached view. Rate-limited on the server. */
  refresh: Schema.optional(Schema.Boolean),
});
export type FleetProvidersInput = typeof FleetProvidersInput.Type;

export const FleetProvidersResult = Schema.Struct({
  generatedAt: Schema.String,
  healthIntervalSeconds: Schema.Number,
  probeIntervalSeconds: Schema.Number,
  entries: Schema.Array(FleetProviderEntry),
});
export type FleetProvidersResult = typeof FleetProvidersResult.Type;
