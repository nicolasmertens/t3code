import type {
  ProviderConsumeResetCreditInput,
  ServerProviderResetCredits,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import {
  collectExternalUsageLinks as collectExternalUsageLinksWith,
  cursorUsageWindowDetails as cursorUsageWindowDetailsBase,
  type LimitPool,
  type LimitPresentations,
  type LimitWindowForecast,
  providersWithLimits,
  type ResetCreditChoice,
  resetCountdown,
  unshownFailedHubAccounts,
} from "./usageLimits.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const CURSOR_USAGE_WINDOW_COPY: Readonly<
  Record<string, { readonly label: string; readonly description: string }>
> = {
  totalPercentUsed: {
    label: msg("Overall", { $context: "usage limit covering the whole plan" }),
    description: msg("All usage on your plan this billing cycle."),
  },
  autoPercentUsed: {
    label: msg("Cursor Models"),
    description: msg("Grok, Composer, and Auto use this allowance."),
  },
  apiPercentUsed: {
    label: msg("Other Models"),
    description: msg("Usage allowance for third-party models such as Claude, GPT, and Gemini."),
  },
};

/** @public */
export function cursorUsageWindowDetails(
  id: string,
  pool: LimitPool,
  resolve: MFunctionType = mFallback,
) {
  const details = cursorUsageWindowDetailsBase(id, pool);
  const copy = CURSOR_USAGE_WINDOW_COPY[id];
  if (!details || !copy) return details;
  return {
    ...details,
    label: details.label === null ? null : resolve(copy.label),
    description: details.description === undefined ? undefined : resolve(copy.description),
  };
}

/** @public */
export function collectExternalUsageLinks(
  presentations: LimitPresentations,
  resolve: MFunctionType = mFallback,
) {
  return collectExternalUsageLinksWith(presentations, (provider, environment) =>
    resolve(msg("{provider} on {environment}", { provider, environment })),
  );
}

/** @public */
export function limitsNotice(
  limits: ServerProviderUsageLimits,
  resolve: MFunctionType = mFallback,
): string | null {
  if (limits.unavailable?.reason === "unsupported") {
    return limits.unavailable.message ?? resolve(msg("This account has no subscription limits."));
  }
  if (limits.unavailable?.reason === "probeFailed") {
    return limits.unavailable.message ?? resolve(msg("Could not read limits."));
  }
  return limits.windows.length === 0 ? resolve(msg("No limits reported.")) : null;
}

/** @public */
export function collectLimitNotices(
  presentations: LimitPresentations,
  resolve: MFunctionType = mFallback,
): readonly string[] {
  const label = (environmentLabel: string, subject: string) =>
    presentations.size > 1 ? `${environmentLabel} · ${subject}` : subject;
  const notices = new Set<string>();
  // A failed hub read needs no notice when another report already shows the account's row.
  const failedAccounts = unshownFailedHubAccounts(presentations);
  for (const presentation of presentations.values()) {
    const environmentLabel = presentation.entry.target.label;
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const limits = provider.usageLimits;
      // A bare unsupported means the account has no limits; an external usage link shows its message.
      if (
        limits?.unavailable?.reason === "unsupported" &&
        (!limits.unavailable.message || limits.externalUsage)
      ) {
        continue;
      }
      const notice = limits ? limitsNotice(limits, resolve) : null;
      const name = provider.displayName?.trim() || String(provider.driver);
      if (notice) notices.add(`${label(environmentLabel, name)}: ${notice}`);
    }
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (source.error) {
        notices.add(`${label(environmentLabel, source.label)}: ${source.error}`);
      } else if (source.accounts.length === 0) {
        notices.add(
          resolve(
            msg("{source}: No accounts reported.", {
              source: label(environmentLabel, source.label),
            }),
          ),
        );
      }
      for (const account of source.accounts) {
        const name = failedAccounts.get(account);
        if (name === undefined) continue;
        const notice = limitsNotice(account.usageLimits, resolve);
        notices.add(`${label(environmentLabel, source.label)} · ${name}: ${notice}`);
      }
    }
  }
  return [...notices];
}

/** @public */
export function formatDuration(ms: number, resolve: MFunctionType = mFallback): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY);
  const hours = Math.floor((remaining % DAY) / HOUR);
  const minutes = Math.floor((remaining % HOUR) / MINUTE);
  if (days > 0) return resolve(msg("{days}d {hours}h", { days, hours }));
  if (hours > 0) return resolve(msg("{hours}h {minutes}m", { hours, minutes }));
  return resolve(msg("{minutes}m", { minutes }));
}

/** @public */
export function resetCreditChoices(
  credits: ServerProviderResetCredits,
  input: ProviderConsumeResetCreditInput,
  now: number,
  compact = false,
  resolve: MFunctionType = mFallback,
): ReadonlyArray<ResetCreditChoice> {
  const expiresIn = (at: string | undefined) =>
    at ? formatDuration(Date.parse(at) - now, resolve) : null;
  if (credits.options && "instanceId" in input) {
    return credits.options.map((option) => {
      const expires = expiresIn(option.expiresAt);
      const values = { label: option.label, count: option.availableCount };
      return {
        key: option.creditId,
        summary: expires
          ? resolve(msg("{label} · {count} left · expires in {expires}", { ...values, expires }))
          : resolve(msg("{label} · {count} left", values)),
        actionLabel: resolve(msg("Use", { $context: "button that redeems a reset credit" })),
        confirmDescription: resolve(
          msg("{label}: {description} This cannot be undone.", {
            label: option.label,
            description: option.description,
          }),
        ),
        availableCount: option.availableCount,
        input: { ...input, creditId: option.creditId },
      };
    });
  }
  const count = credits.availableCount;
  const expires = expiresIn(credits.nextExpiresAt);
  return [
    {
      key: "next",
      summary:
        count === 0
          ? resolve(msg("No reset credits banked"))
          : compact
            ? expires
              ? resolve(msg("{count} banked · expires in {expires}", { count, expires }))
              : resolve(msg("{count} banked", { count }))
            : expires
              ? resolve(
                  msg(
                    "{count, plural, one {{count} reset credit banked · next expires in {expires}} other {{count} reset credits banked · next expires in {expires}}}",
                    { count, expires },
                  ),
                )
              : resolve(
                  msg(
                    "{count, plural, one {{count} reset credit banked} other {{count} reset credits banked}}",
                    { count },
                  ),
                ),
      actionLabel: resolve(msg("Use reset")),
      confirmDescription: resolve(
        msg(
          "This redeems one credit on your account and clears the current rate-limit windows. It cannot be undone.",
        ),
      ),
      availableCount: count,
      input,
    },
  ];
}

/**
 * `full` reads "resets in 2h 5m", `in` reads "in 2h 5m", `refill` reads "↻ 2h 5m".
 * @public
 */
export function formatResetsIn(
  window: ServerProviderUsageWindow,
  now: number,
  resolve: MFunctionType = mFallback,
  style: "full" | "in" | "refill" = "full",
): string | null {
  const countdown = resetCountdown(window, now);
  if (countdown === null) return null;
  if (countdown.kind === "now") return resolve(msg("resets now"));
  if (countdown.kind === "momentarily") return resolve(msg("Resets momentarily"));
  const duration = formatDuration(countdown.ms, resolve);
  if (style === "in") {
    return resolve(
      msg("in {duration}", { duration, $context: "time until a usage window resets" }),
    );
  }
  if (style === "refill") return resolve(msg("↻ {duration}", { duration }));
  return resolve(msg("resets in {duration}", { duration }));
}

function formatRatePercent(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0";
  if (rate >= 10) return String(Math.round(rate));
  if (rate >= 1) return rate.toFixed(1);
  return rate.toFixed(2);
}

function formatWindowSpan(windowDurationMs: number | null, resolve: MFunctionType): string {
  if (windowDurationMs === null || windowDurationMs <= 0) return "";
  if (windowDurationMs >= DAY) {
    return resolve(msg("{days}d", { days: Math.round(windowDurationMs / DAY) }));
  }
  if (windowDurationMs >= HOUR) {
    return resolve(msg("{hours}h", { hours: Math.round(windowDurationMs / HOUR) }));
  }
  return resolve(
    msg("{minutes}m", { minutes: Math.max(1, Math.round(windowDurationMs / MINUTE)) }),
  );
}

/** @public */
export function formatPaceMultiplier(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0.00x";
  if (ratio >= 10) return "10x+";
  if (ratio >= 2) return `${ratio.toFixed(1)}x`;
  return `${ratio.toFixed(2)}x`;
}

/** @public */
export interface LimitForecastCopy {
  readonly verdict: string;
  readonly chartAnnotation: string | null;
  readonly paceText: string;
  readonly safeChip: string;
  readonly safeDetail: string;
  readonly burnSummary: string;
  readonly outcomeSummary: string;
}

/** @public */
export function formatLimitForecastCopy(
  forecast: LimitWindowForecast,
  resolve: MFunctionType = mFallback,
): LimitForecastCopy {
  const usedRounded = Math.round(forecast.usedPct);
  const leftRounded = Math.round(forecast.leftPct);

  if (forecast.category === "idle") {
    const ready = resolve(msg("Ready", { $context: "quota window is untouched and ready" }));
    return {
      verdict: ready,
      chartAnnotation: resolve(msg("Timer not started")),
      paceText: resolve(msg("0.00x (idle)")),
      safeChip: ready,
      safeDetail: resolve(msg("Full budget")),
      burnSummary: resolve(msg("Untouched (timer starts on first call)")),
      outcomeSummary: resolve(msg("Full budget ready")),
    };
  }

  if (forecast.category === "no_clock") {
    return {
      verdict:
        leftRounded <= 0
          ? resolve(msg("Depleted", { $context: "quota has 0% left" }))
          : resolve(msg("No clock")),
      chartAnnotation: resolve(msg("No reset clock")),
      paceText: resolve(msg("No clock")),
      safeChip: "",
      safeDetail: resolve(msg("Unavailable")),
      burnSummary: resolve(msg("{used}% used · no reset clock", { used: usedRounded })),
      outcomeSummary:
        leftRounded <= 0
          ? resolve(msg("Quota depleted · reset time unknown"))
          : resolve(msg("{left}% left · reset time unknown", { left: leftRounded })),
    };
  }

  const elapsedFormatted = (forecast.elapsedPct ?? 0).toFixed(1);
  const windowSpan = formatWindowSpan(forecast.windowDurationMs, resolve);
  const burnSummary = windowSpan
    ? resolve(
        msg("Burned {used}% in {elapsed}% of {window} window", {
          used: usedRounded,
          elapsed: elapsedFormatted,
          window: windowSpan,
        }),
      )
    : resolve(
        msg("Burned {used}% in {elapsed}% of window", {
          used: usedRounded,
          elapsed: elapsedFormatted,
        }),
      );

  if (forecast.category === "resetting") {
    const ms = forecast.timeLeftMs ?? 0;
    const duration = ms >= MINUTE ? formatDuration(ms, resolve) : null;
    const verdict =
      ms <= 0
        ? resolve(msg("Resets now"))
        : duration
          ? resolve(msg("Back in {duration}", { duration }))
          : resolve(msg("Back in <1m"));
    const safeWait =
      ms <= 0
        ? resolve(msg("Resetting"))
        : duration
          ? resolve(msg("Wait {duration}", { duration }))
          : resolve(msg("Wait <1m"));
    const outcomeSummary =
      ms <= 0
        ? resolve(msg("Resets now (cycles clean)"))
        : duration
          ? resolve(msg("Resets in {duration} (cycles clean)", { duration }))
          : resolve(msg("Resets in <1m (cycles clean)"));
    return {
      verdict,
      chartAnnotation: verdict,
      paceText: resolve(
        msg("{pace} (depleted)", { pace: formatPaceMultiplier(forecast.paceRatio ?? 1) }),
      ),
      safeChip: safeWait,
      safeDetail: safeWait,
      burnSummary,
      outcomeSummary,
    };
  }

  if (forecast.category === "short") {
    const dryMs = forecast.dryMs ?? forecast.timeLeftMs ?? 0;
    const dryLabel = dryMs >= MINUTE ? formatDuration(dryMs, resolve) : resolve(msg("<1m"));
    const verdict =
      leftRounded <= 0
        ? resolve(msg("Out · {duration}", { duration: dryLabel }))
        : resolve(msg("Short ~{duration}", { duration: dryLabel }));
    const paceText =
      forecast.paceRatio !== null
        ? formatPaceMultiplier(forecast.paceRatio)
        : resolve(msg("Depleted", { $context: "quota has 0% left" }));
    const safeChip =
      forecast.safeMultiplier !== null && forecast.safeMultiplier > 0 && leftRounded > 0
        ? resolve(msg("{rate} safe", { rate: formatPaceMultiplier(forecast.safeMultiplier) }))
        : resolve(msg("Out", { $context: "quota exhausted before reset" }));
    const safeDetail =
      forecast.safeMultiplier !== null &&
      forecast.safeMultiplier > 0 &&
      leftRounded > 0 &&
      forecast.safeRatePerDayPct !== null
        ? resolve(
            msg("{rate} ({perDay}%/day)", {
              rate: formatPaceMultiplier(forecast.safeMultiplier),
              perDay: formatRatePercent(forecast.safeRatePerDayPct),
            }),
          )
        : resolve(msg("0% left until reset"));
    const emptyMs = forecast.timeToEmptyMs;
    const outcomeSummary =
      leftRounded <= 0
        ? resolve(msg("Empty now, short {duration} until reset", { duration: dryLabel }))
        : emptyMs !== null && emptyMs >= MINUTE
          ? resolve(
              msg("Empty in ~{emptyIn}, short ~{dry}", {
                emptyIn: formatDuration(emptyMs, resolve),
                dry: dryLabel,
              }),
            )
          : resolve(msg("Empty within 1m, short ~{dry}", { dry: dryLabel }));

    return {
      verdict,
      chartAnnotation: resolve(msg("{duration} dry", { duration: dryLabel })),
      paceText,
      safeChip,
      safeDetail,
      burnSummary,
      outcomeSummary,
    };
  }

  if (forecast.category === "on_pace") {
    const estSpare = Math.round(forecast.projectedEndLeftPct ?? forecast.leftPct);
    const early = forecast.confidence === "early";
    const safeRate =
      forecast.safeMultiplier !== null ? formatPaceMultiplier(forecast.safeMultiplier) : null;
    return {
      verdict: resolve(msg("On pace")),
      chartAnnotation: early
        ? resolve(msg("early · ~{pct}% est.", { pct: estSpare }))
        : resolve(msg("~{pct}% est.", { pct: estSpare })),
      paceText:
        early && forecast.paceRatio !== null
          ? resolve(msg("{pace} (early)", { pace: formatPaceMultiplier(forecast.paceRatio) }))
          : formatPaceMultiplier(forecast.paceRatio ?? 1),
      safeChip: safeRate ? resolve(msg("{rate} even", { rate: safeRate })) : "",
      safeDetail: safeRate
        ? resolve(msg("{rate} (even)", { rate: safeRate }))
        : resolve(msg("Even pace")),
      burnSummary,
      outcomeSummary: early
        ? resolve(msg("Early window · ~{pct}% est. spare", { pct: estSpare }))
        : resolve(msg("On pace · ~{pct}% est. at reset", { pct: estSpare })),
    };
  }

  const spare = Math.round(forecast.projectedEndLeftPct ?? forecast.leftPct);
  const verdict = resolve(msg("~{pct}% spare", { pct: spare }));
  const safeRate =
    forecast.safeMultiplier !== null ? formatPaceMultiplier(forecast.safeMultiplier) : null;
  const highHeadroom = forecast.safeMultiplier !== null && forecast.safeMultiplier >= 1.5;

  return {
    verdict,
    chartAnnotation: verdict,
    paceText: formatPaceMultiplier(forecast.paceRatio ?? 0),
    safeChip: safeRate
      ? highHeadroom
        ? resolve(msg("{rate} free", { rate: safeRate }))
        : resolve(msg("{rate} even", { rate: safeRate }))
      : "",
    safeDetail:
      safeRate && forecast.safeRatePerDayPct !== null
        ? highHeadroom
          ? resolve(
              msg("{rate} ({perDay}%/day)", {
                rate: safeRate,
                perDay: formatRatePercent(forecast.safeRatePerDayPct),
              }),
            )
          : resolve(msg("{rate} (even)", { rate: safeRate }))
        : resolve(msg("Room to spare")),
    burnSummary,
    outcomeSummary:
      forecast.confidence === "mild"
        ? resolve(msg("Projected ~{pct}% spare (early-cycle est.)", { pct: spare }))
        : resolve(msg("Projected ~{pct}% spare at reset", { pct: spare })),
  };
}
