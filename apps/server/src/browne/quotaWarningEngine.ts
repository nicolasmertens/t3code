// @effect-diagnostics globalDate:off - pure quota evaluation engine uses explicit epoch-ms clock and Intl ET formatting.
import type {
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import { forecastUsageWindow, type LimitWindowForecast } from "@t3tools/shared/usageLimits";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const CYCLE_BUCKET_MS = 10 * MINUTE_MS;
const RETENTION_MS = 30 * DAY_MS;
const MAX_RECENT_ALERTS = 50;
const COOLDOWN_JITTER_SECONDS = 600;

const TRACKED_DRIVERS = new Set<string>(["antigravity", "claudeAgent", "codex", "grok"]);

export type QuotaAlertStage = "burn_short" | "low_25" | "low_10" | "depleted";
export type CooldownAlertKind = "cooldown_entered" | "cooldown_exited";
export type QuotaWarningKind = QuotaAlertStage | CooldownAlertKind;

export interface ExternalRouterHealthRecord {
  readonly provider: string;
  readonly state: string;
  readonly until: number;
  readonly reason?: string | undefined;
  readonly fix_hint?: string | undefined;
  readonly updated_at?: number | undefined;
  readonly consecutive_failures?: number | undefined;
  readonly cooldown_alerted_until?: number | null | undefined;
  readonly cooldown_active_alerted?: boolean | undefined;
}

export interface StoredWindowWarningState {
  readonly cycleId: string;
  readonly firedStages: ReadonlyArray<QuotaAlertStage>;
  readonly lastSeenAt: number;
}

export interface StoredCooldownWarningState {
  readonly state: string;
  readonly enteredAlertedUntil: number | null;
  readonly lastSeenAt: number;
}

export interface RecordedQuotaAlert {
  readonly at: number;
  readonly kind: QuotaWarningKind;
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly channels: {
    readonly apns: boolean;
    readonly charlie: boolean;
  };
}

export interface QuotaWarningStoreFile {
  readonly version: 1;
  readonly bootstrapped: boolean;
  readonly windows: Record<string, StoredWindowWarningState>;
  readonly routerCooldowns: Record<string, StoredCooldownWarningState>;
  readonly recentAlerts: ReadonlyArray<RecordedQuotaAlert>;
}

export interface QuotaWarningEvent {
  readonly kind: QuotaWarningKind;
  readonly key: string;
  readonly collapseKey: string;
  readonly title: string;
  readonly body: string;
  readonly charlieBody: string;
  readonly channels: {
    readonly apns: boolean;
    readonly charlie: boolean;
  };
}

export interface QuotaEvaluationInput {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly sources: ReadonlyArray<UsageLimitSourceSnapshot>;
  readonly routerHealth: Readonly<Record<string, ExternalRouterHealthRecord>> | null;
  readonly nowMs: number;
}

export interface QuotaEvaluationOptions {
  readonly seedOnFirstRun?: boolean;
}

export interface QuotaEvaluationResult {
  readonly nextState: QuotaWarningStoreFile;
  readonly alerts: ReadonlyArray<QuotaWarningEvent>;
  readonly trackedAccounts: number;
  readonly trackedWindows: number;
}

export function createEmptyQuotaWarningStore(): QuotaWarningStoreFile {
  return {
    version: 1,
    bootstrapped: false,
    windows: {},
    routerCooldowns: {},
    recentAlerts: [],
  };
}

const ET_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

function formatEtDateTime(epochMs: number): string {
  const parts = ET_FORMATTER.formatToParts(new Date(epochMs));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const weekday = get("weekday");
  const month = get("month");
  const day = get("day");
  const hour = get("hour");
  const minute = get("minute");
  const dayPeriod = get("dayPeriod").toUpperCase();
  return `${weekday} ${month} ${day}, ${hour}:${minute} ${dayPeriod} ET`;
}

function formatDurationShort(ms: number): string {
  const clamped = Math.max(0, ms);
  const days = Math.floor(clamped / DAY_MS);
  const hours = Math.floor((clamped % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((clamped % HOUR_MS) / MINUTE_MS);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function formatPaceMultiplier(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0.00x";
  if (ratio >= 10) return "10x+";
  if (ratio >= 2) return `${ratio.toFixed(1)}x`;
  return `${ratio.toFixed(2)}x`;
}

function defaultDriverLabel(driver: string): string {
  switch (driver) {
    case "claudeAgent":
      return "Claude";
    case "codex":
      return "Codex";
    case "grok":
      return "Grok";
    case "antigravity":
      return "Antigravity";
    default:
      return driver;
  }
}

interface TrackedAccount {
  readonly key: string;
  readonly driver: string;
  readonly label: string;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
}

function collectTrackedAccounts(
  providers: ReadonlyArray<ServerProvider>,
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
): ReadonlyArray<TrackedAccount> {
  const raw: Array<{
    readonly key: string;
    readonly driver: string;
    readonly baseLabel: string;
    readonly disambiguator: string;
    readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  }> = [];

  for (const provider of providers) {
    if (
      !provider.enabled ||
      !provider.installed ||
      !TRACKED_DRIVERS.has(provider.driver) ||
      !provider.usageLimits ||
      provider.usageLimits.unavailable
    ) {
      continue;
    }
    const baseLabel = provider.displayName?.trim() || defaultDriverLabel(provider.driver);
    raw.push({
      key: `native:${provider.instanceId}`,
      driver: provider.driver,
      baseLabel,
      disambiguator: provider.auth.email?.trim() || provider.instanceId,
      windows: provider.usageLimits.windows,
    });
  }

  for (const source of sources) {
    for (const account of source.accounts) {
      if (
        !TRACKED_DRIVERS.has(account.driver) ||
        account.usageLimits.unavailable ||
        account.usageLimits.windows.length === 0
      ) {
        continue;
      }
      const baseLabel =
        account.email?.trim() || `${defaultDriverLabel(account.driver)} (${account.id})`;
      raw.push({
        key: `hub:${source.id}:${account.id}`,
        driver: account.driver,
        baseLabel,
        disambiguator: `${source.label}:${account.id}`,
        windows: account.usageLimits.windows,
      });
    }
  }

  const labelCounts = new Map<string, number>();
  for (const entry of raw) {
    const k = `${entry.driver}\0${entry.baseLabel.toLowerCase()}`;
    labelCounts.set(k, (labelCounts.get(k) ?? 0) + 1);
  }

  return raw.map((entry) => {
    const count = labelCounts.get(`${entry.driver}\0${entry.baseLabel.toLowerCase()}`) ?? 1;
    const label =
      count > 1 && !entry.baseLabel.includes(entry.disambiguator)
        ? `${entry.baseLabel} (${entry.disambiguator})`
        : entry.baseLabel;
    return {
      key: entry.key,
      driver: entry.driver,
      label,
      windows: entry.windows,
    };
  });
}

function resolveCycleId(resetsAt: string | undefined): string {
  if (!resetsAt) return "no_clock";
  const parsed = Date.parse(resetsAt);
  if (!Number.isFinite(parsed)) return "no_clock";
  return String(Math.round(parsed / CYCLE_BUCKET_MS) * CYCLE_BUCKET_MS);
}

function evaluateWindowStage(
  forecast: LimitWindowForecast,
): { readonly stage: QuotaAlertStage; readonly marks: ReadonlyArray<QuotaAlertStage> } | null {
  if (forecast.category === "idle" || forecast.category === "resetting") {
    return null;
  }
  if (
    forecast.leftPct <= 0 &&
    (forecast.timeLeftMs === null || forecast.timeLeftMs > 10 * MINUTE_MS)
  ) {
    return {
      stage: "depleted",
      marks: ["burn_short", "low_25", "low_10", "depleted"],
    };
  }
  if (
    forecast.leftPct <= 10 &&
    (forecast.timeLeftMs === null || forecast.timeLeftMs > 15 * MINUTE_MS)
  ) {
    return {
      stage: "low_10",
      marks: ["burn_short", "low_25", "low_10"],
    };
  }
  if (
    forecast.leftPct <= 25 &&
    (forecast.timeLeftMs === null || forecast.timeLeftMs > 30 * MINUTE_MS)
  ) {
    return {
      stage: "low_25",
      marks: ["burn_short", "low_25"],
    };
  }
  if (
    forecast.category === "short" &&
    forecast.confidence !== "early" &&
    forecast.elapsedPct !== null &&
    forecast.elapsedPct >= 10 &&
    forecast.usedPct >= 20 &&
    forecast.timeLeftMs !== null &&
    forecast.timeLeftMs > 2 * HOUR_MS &&
    forecast.dryMs !== null &&
    forecast.dryMs >= 30 * MINUTE_MS
  ) {
    return {
      stage: "burn_short",
      marks: ["burn_short"],
    };
  }
  return null;
}

function findAntigravitySiblingHint(
  accounts: ReadonlyArray<TrackedAccount>,
  current: TrackedAccount,
  window: ServerProviderUsageWindow,
): string {
  if (current.driver !== "antigravity") return "";
  let best: { readonly label: string; readonly leftPct: number } | null = null;
  for (const candidate of accounts) {
    if (candidate.driver !== "antigravity" || candidate.key === current.key) continue;
    const match =
      candidate.windows.find((w) => w.id === window.id) ??
      candidate.windows.find((w) => w.kind === window.kind);
    if (!match) continue;
    const leftPct = Math.max(0, Math.min(100, 100 - match.usedPercent));
    if (leftPct < 40) continue;
    if (!best || leftPct > best.leftPct) {
      best = { label: candidate.label, leftPct };
    }
  }
  if (!best) return "";
  return ` ${best.label} has ${Math.round(best.leftPct)}% left.`;
}

function formatResetPhrase(resetsAt: string | undefined, nowMs: number): string {
  if (!resetsAt) return "no reset clock";
  const parsed = Date.parse(resetsAt);
  if (!Number.isFinite(parsed)) return "no reset clock";
  if (parsed <= nowMs) return "resets now";
  return `resets ${formatEtDateTime(parsed)}`;
}

function buildWindowAlert(input: {
  readonly account: TrackedAccount;
  readonly window: ServerProviderUsageWindow;
  readonly windowKey: string;
  readonly cycleId: string;
  readonly stage: QuotaAlertStage;
  readonly forecast: LimitWindowForecast;
  readonly siblingHint: string;
  readonly nowMs: number;
}): QuotaWarningEvent {
  const { account, window, windowKey, cycleId, stage, forecast, siblingHint, nowMs } = input;
  const resetPhrase = formatResetPhrase(window.resetsAt, nowMs);
  const usedRounded = Math.round(forecast.usedPct);
  const leftRounded = Math.round(forecast.leftPct);
  const paceClause =
    forecast.paceRatio !== null && forecast.paceRatio > 0
      ? ` (${formatPaceMultiplier(forecast.paceRatio)} pace)`
      : "";

  let title: string;
  let body: string;

  switch (stage) {
    case "burn_short": {
      const paceText =
        forecast.paceRatio !== null ? formatPaceMultiplier(forecast.paceRatio) : "fast";
      const dryIn =
        forecast.timeToEmptyMs !== null ? formatDurationShort(forecast.timeToEmptyMs) : "soon";
      title = `Quota burn: ${account.label} (${window.label})`;
      body = `${account.label} (${window.label}): ${usedRounded}% used (${paceText} pace), projected dry in ${dryIn}, ${resetPhrase}.${siblingHint}`;
      break;
    }
    case "low_25":
    case "low_10": {
      title = `Quota ${leftRounded}% left: ${account.label} (${window.label})`;
      body = `${account.label} (${window.label}): ${leftRounded}% left${paceClause}, ${resetPhrase}.${siblingHint}`;
      break;
    }
    case "depleted": {
      title = `Quota depleted: ${account.label} (${window.label})`;
      body = `${account.label} (${window.label}): 0% left, ${resetPhrase}.${siblingHint}`;
      break;
    }
  }

  return {
    kind: stage,
    key: windowKey,
    collapseKey: `quota:${windowKey}:${cycleId}`,
    title,
    body,
    charlieBody: `[Quota] ${body}`,
    channels: { apns: true, charlie: true },
  };
}

export function evaluateQuotaWarnings(
  state: QuotaWarningStoreFile,
  input: QuotaEvaluationInput,
  options: QuotaEvaluationOptions = {},
): QuotaEvaluationResult {
  const { nowMs } = input;
  const seedOnFirstRun = options.seedOnFirstRun ?? true;
  const emitAlerts = state.bootstrapped || !seedOnFirstRun;

  const accounts = collectTrackedAccounts(input.providers, input.sources);
  const nextWindows: Record<string, StoredWindowWarningState> = {};
  for (const [key, prev] of Object.entries(state.windows)) {
    if (nowMs - prev.lastSeenAt <= RETENTION_MS) {
      nextWindows[key] = prev;
    }
  }

  const nextCooldowns: Record<string, StoredCooldownWarningState> = {};
  for (const [key, prev] of Object.entries(state.routerCooldowns)) {
    if (nowMs - prev.lastSeenAt <= RETENTION_MS) {
      nextCooldowns[key] = prev;
    }
  }

  const alerts: Array<QuotaWarningEvent> = [];
  let trackedWindows = 0;

  for (const account of accounts) {
    for (const window of account.windows) {
      trackedWindows += 1;
      const windowKey = `${account.key}:${window.id}`;
      const cycleId = resolveCycleId(window.resetsAt);
      const forecast = forecastUsageWindow(window, nowMs);

      const prev = nextWindows[windowKey];
      const fired = new Set<QuotaAlertStage>(
        prev && prev.cycleId === cycleId ? prev.firedStages : [],
      );
      if (cycleId === "no_clock" && forecast.leftPct >= 50) {
        fired.clear();
      }

      const evaluation = evaluateWindowStage(forecast);
      if (evaluation !== null && !fired.has(evaluation.stage)) {
        for (const mark of evaluation.marks) {
          fired.add(mark);
        }
        if (emitAlerts) {
          const siblingHint = findAntigravitySiblingHint(accounts, account, window);
          alerts.push(
            buildWindowAlert({
              account,
              window,
              windowKey,
              cycleId,
              stage: evaluation.stage,
              forecast,
              siblingHint,
              nowMs,
            }),
          );
        }
      }

      nextWindows[windowKey] = {
        cycleId,
        firedStages: [...fired],
        lastSeenAt: nowMs,
      };
    }
  }

  if (input.routerHealth !== null) {
    const nowSec = nowMs / 1_000;
    for (const [provider, rec] of Object.entries(input.routerHealth)) {
      const key = `macmini:${provider}`;
      const prev = nextCooldowns[key];
      const isActiveCooldown =
        rec.state === "cooldown" && Number.isFinite(rec.until) && rec.until > nowSec;

      if (isActiveCooldown) {
        const alreadyTracked =
          prev?.enteredAlertedUntil !== null &&
          prev?.enteredAlertedUntil !== undefined &&
          rec.until <= prev.enteredAlertedUntil + COOLDOWN_JITTER_SECONDS;
        if (!alreadyTracked) {
          if (emitAlerts) {
            const macminiAlreadyAlertedCharlie =
              typeof rec.cooldown_alerted_until === "number" &&
              Number.isFinite(rec.cooldown_alerted_until) &&
              Math.abs(rec.cooldown_alerted_until - rec.until) <= COOLDOWN_JITTER_SECONDS;
            const untilMs = Math.round(rec.until * 1_000);
            const reasonClean = (rec.reason ?? "").replace(/\s+/gu, " ").trim().slice(0, 100);
            const reasonClause = reasonClean ? ` (${reasonClean})` : "";
            const body = `macmini router: ${provider} in cooldown until ${formatEtDateTime(untilMs)}${reasonClause}`;
            alerts.push({
              kind: "cooldown_entered",
              key,
              collapseKey: `cooldown:${key}`,
              title: `Router cooldown: ${provider} (macmini)`,
              body,
              charlieBody: `[Quota] ${body}`,
              channels: {
                apns: true,
                charlie: !macminiAlreadyAlertedCharlie,
              },
            });
          }
          nextCooldowns[key] = {
            state: "cooldown",
            enteredAlertedUntil: rec.until,
            lastSeenAt: nowMs,
          };
        } else {
          nextCooldowns[key] = {
            state: "cooldown",
            enteredAlertedUntil: prev?.enteredAlertedUntil ?? rec.until,
            lastSeenAt: nowMs,
          };
        }
      } else if (prev?.state === "cooldown" && rec.state === "healthy") {
        if (emitAlerts) {
          const body = `macmini router: ${provider} cooldown cleared, back to healthy (${formatEtDateTime(nowMs)})`;
          alerts.push({
            kind: "cooldown_exited",
            key,
            collapseKey: `cooldown:${key}`,
            title: `Router recovered: ${provider} (macmini)`,
            body,
            charlieBody: `[Quota] ${body}`,
            channels: { apns: true, charlie: false },
          });
        }
        nextCooldowns[key] = {
          state: "healthy",
          enteredAlertedUntil: null,
          lastSeenAt: nowMs,
        };
      } else if (rec.state === "cooldown") {
        // Keep cooldown state sticky until a real probe/turn transitions the router to healthy.
        nextCooldowns[key] = {
          state: prev?.state ?? "cooldown",
          enteredAlertedUntil: prev?.enteredAlertedUntil ?? rec.until,
          lastSeenAt: nowMs,
        };
      } else {
        nextCooldowns[key] = {
          state: rec.state,
          enteredAlertedUntil: rec.state === "healthy" ? null : (prev?.enteredAlertedUntil ?? null),
          lastSeenAt: nowMs,
        };
      }
    }
  }

  const nextRecentAlerts = [
    ...state.recentAlerts,
    ...alerts.map((alert): RecordedQuotaAlert => ({
      at: nowMs,
      kind: alert.kind,
      key: alert.key,
      title: alert.title,
      body: alert.body,
      channels: alert.channels,
    })),
  ].slice(-MAX_RECENT_ALERTS);

  return {
    nextState: {
      version: 1,
      bootstrapped: true,
      windows: nextWindows,
      routerCooldowns: nextCooldowns,
      recentAlerts: nextRecentAlerts,
    },
    alerts,
    trackedAccounts: accounts.length,
    trackedWindows,
  };
}
