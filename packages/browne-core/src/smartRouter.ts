export type SmartRouteIntent = "fast" | "daily" | "deep" | "unfiltered";

export interface SmartRouteCandidate {
  readonly instanceId: string;
  readonly driverKind: string;
  readonly displayName: string;
  readonly model: string;
  readonly modelName: string;
  /** Remaining quota percentage (0-100) for subscription pools, or null if unknown / API-billed. */
  readonly remainingPct: number | null;
  /** Epoch ms when the shortest active quota window resets, or null if unknown. */
  readonly resetsAtMs: number | null;
  /** Remaining credit balance in USD (for API-billed providers), or null. */
  readonly remainingCreditsUsd: number | null;
  /** Rolling median seconds per turn item from recent runs, or null if no recent data. */
  readonly rollingMedianSecPerItem: number | null;
  /** Rolling median total turn duration in seconds, or null. */
  readonly rollingMedianTurnSec: number | null;
}

export interface SmartRouteResult {
  readonly intent: SmartRouteIntent;
  readonly instanceId: string;
  readonly displayName: string;
  readonly model: string;
  readonly modelName: string;
  readonly effort: "low" | "medium" | "high" | null;
  readonly reason: string;
  readonly estimatedEtaSec: number;
  readonly remainingPct: number | null;
  readonly resetsAtMs: number | null;
  readonly remainingCreditsUsd: number | null;
}

export interface SmartPoolSummary {
  readonly geminiCombinedPct: number | null;
  readonly claudeCombinedPct: number | null;
  readonly apiCreditsUsd: number | null;
}

interface IntentRule {
  readonly rank: number;
  readonly effort: "low" | "medium" | "high" | null;
  readonly defaultEtaSec: number;
  readonly defaultSecPerItem: number;
  readonly match: (c: SmartRouteCandidate) => boolean;
}

const FAST_RULES: readonly IntentRule[] = [
  {
    rank: 100,
    effort: "medium",
    defaultEtaSec: 16,
    defaultSecPerItem: 3.5,
    match: (c) => c.driverKind === "antigravity" && c.model === "claude-opus-5-5",
  },
  {
    rank: 95,
    effort: "medium",
    defaultEtaSec: 19,
    defaultSecPerItem: 3.5,
    match: (c) => c.driverKind === "claudeAgent" && c.model === "claude-opus-5-5",
  },
  {
    rank: 88,
    effort: "medium",
    defaultEtaSec: 14,
    defaultSecPerItem: 2.8,
    match: (c) => c.model === "claude-sonnet-5-5",
  },
  {
    rank: 78,
    effort: "medium",
    defaultEtaSec: 28,
    defaultSecPerItem: 4.5,
    match: (c) => c.driverKind === "antigravity" && c.model === "gemini-4-hydrogen",
  },
  {
    rank: 72,
    effort: "medium",
    defaultEtaSec: 42,
    defaultSecPerItem: 5.5,
    match: (c) => c.driverKind === "antigravity" && c.model === "gemini-4-neon",
  },
];

const DAILY_RULES: readonly IntentRule[] = [
  {
    rank: 100,
    effort: "medium",
    defaultEtaSec: 43,
    defaultSecPerItem: 5.2,
    match: (c) => c.driverKind === "antigravity" && c.model === "gemini-4-neon",
  },
  {
    rank: 92,
    effort: "medium",
    defaultEtaSec: 48,
    defaultSecPerItem: 3.5,
    match: (c) => c.driverKind === "antigravity" && c.model === "claude-opus-5-5",
  },
  {
    rank: 90,
    effort: "medium",
    defaultEtaSec: 48,
    defaultSecPerItem: 3.5,
    match: (c) => c.driverKind === "claudeAgent" && c.model === "claude-opus-5-5",
  },
  {
    rank: 80,
    effort: "medium",
    defaultEtaSec: 35,
    defaultSecPerItem: 3.0,
    match: (c) => c.model === "claude-sonnet-5-5",
  },
];

const DEEP_RULES: readonly IntentRule[] = [
  {
    rank: 100,
    effort: null,
    defaultEtaSec: 150,
    defaultSecPerItem: 6.4,
    match: (c) => c.driverKind === "antigravity" && c.model === "gemini-pro-orchestrator-neon",
  },
  {
    rank: 85,
    effort: "high",
    defaultEtaSec: 120,
    defaultSecPerItem: 4.5,
    match: (c) => c.driverKind === "claudeAgent" && c.model === "claude-opus-5-5",
  },
  {
    rank: 80,
    effort: "high",
    defaultEtaSec: 120,
    defaultSecPerItem: 4.5,
    match: (c) => c.driverKind === "antigravity" && c.model === "claude-opus-5-5",
  },
];

const UNFILTERED_RULES: readonly IntentRule[] = [
  {
    rank: 100,
    effort: null,
    defaultEtaSec: 25,
    defaultSecPerItem: 3.5,
    match: (c) => {
      const m = c.model.toLowerCase();
      return (
        c.instanceId === "opencode_refuseless" && m.includes("qwen") && m.includes("abliterat")
      );
    },
  },
  {
    rank: 94,
    effort: null,
    defaultEtaSec: 35,
    defaultSecPerItem: 4.0,
    match: (c) => {
      const m = c.model.toLowerCase();
      return (
        c.instanceId === "opencode_refuseless" && m.includes("deepseek") && m.includes("abliterat")
      );
    },
  },
  {
    rank: 88,
    effort: null,
    defaultEtaSec: 35,
    defaultSecPerItem: 4.0,
    match: (c) =>
      c.instanceId === "opencode_venice" && c.model.toLowerCase().includes("uncensored"),
  },
  {
    rank: 82,
    effort: null,
    defaultEtaSec: 45,
    defaultSecPerItem: 5.0,
    match: (c) => {
      const m = c.model.toLowerCase();
      return m.includes("abliterated") || m.includes("uncensored");
    },
  },
];

const RULES_BY_INTENT: Record<SmartRouteIntent, readonly IntentRule[]> = {
  fast: FAST_RULES,
  daily: DAILY_RULES,
  deep: DEEP_RULES,
  unfiltered: UNFILTERED_RULES,
};

function scoreCandidate(
  candidate: SmartRouteCandidate,
  rule: IntentRule,
  intent: SmartRouteIntent,
  nowMs: number,
): { score: number; reason: string; etaSec: number } {
  let score = rule.rank;
  const reasons: string[] = [];

  // 1. Quota / credit health & automatic spillover
  if (candidate.remainingPct !== null) {
    if (candidate.remainingPct < 15) {
      score *= 0.1;
      reasons.push(`low quota (${Math.round(candidate.remainingPct)}%)`);
    } else if (candidate.remainingPct < 30) {
      score *= 0.7;
    } else if (candidate.remainingPct >= 90) {
      score *= 1.05;
    }
  }

  if (candidate.remainingCreditsUsd !== null) {
    if (candidate.remainingCreditsUsd <= 0.5) {
      score *= 0.05;
      reasons.push("credits depleted");
    } else if (candidate.remainingCreditsUsd < 5) {
      score *= 0.75;
    }
  }

  // 2. Burn expiring 5h quota first (healthy >= 30% left, high >= 50% left, resets <= 6h)
  if (
    candidate.remainingPct !== null &&
    candidate.remainingPct >= 50 &&
    candidate.resetsAtMs !== null
  ) {
    const msUntilReset = candidate.resetsAtMs - nowMs;
    const sixHoursMs = 6 * 60 * 60 * 1000;
    if (msUntilReset > 0 && msUntilReset <= sixHoursMs) {
      const urgency = 1 + 0.18 * (1 - msUntilReset / sixHoursMs);
      score *= urgency;
      const mins = Math.max(1, Math.round(msUntilReset / 60_000));
      reasons.push(
        mins >= 60
          ? `resets in ${Math.round(mins / 60)}h (${Math.round(candidate.remainingPct)}% left)`
          : `resets in ${mins}m (${Math.round(candidate.remainingPct)}% left)`,
      );
    }
  }

  // 3. Live latency adaptation (e.g. Google peak-hour slowdown)
  const secPerItem = candidate.rollingMedianSecPerItem ?? rule.defaultSecPerItem;
  if (candidate.rollingMedianSecPerItem !== null) {
    if (intent !== "deep" && candidate.rollingMedianSecPerItem > 8.5) {
      score *= 0.55;
      reasons.push(`slow right now (${candidate.rollingMedianSecPerItem.toFixed(1)}s/step)`);
    } else if (candidate.rollingMedianSecPerItem <= 4.0) {
      score *= 1.12;
      reasons.push(`fast live (${candidate.rollingMedianSecPerItem.toFixed(1)}s/step)`);
    }
  }

  const etaSec =
    candidate.rollingMedianTurnSec !== null
      ? Math.round(candidate.rollingMedianTurnSec)
      : Math.round(rule.defaultEtaSec * (secPerItem / rule.defaultSecPerItem));

  const summary =
    reasons.length > 0
      ? reasons.join(", ")
      : candidate.remainingPct !== null
        ? `${Math.round(candidate.remainingPct)}% quota left`
        : "healthy capacity";

  return { score, reason: summary, etaSec };
}

export function resolveSmartRoute(input: {
  readonly intent: SmartRouteIntent;
  readonly candidates: ReadonlyArray<SmartRouteCandidate>;
  readonly nowMs: number;
}): SmartRouteResult | null {
  const nowMs = input.nowMs;
  const rules = RULES_BY_INTENT[input.intent];

  let best: {
    candidate: SmartRouteCandidate;
    rule: IntentRule;
    score: number;
    reason: string;
    etaSec: number;
  } | null = null;

  for (const candidate of input.candidates) {
    for (const rule of rules) {
      if (!rule.match(candidate)) continue;
      const evaluated = scoreCandidate(candidate, rule, input.intent, nowMs);
      if (best === null || evaluated.score > best.score) {
        best = {
          candidate,
          rule,
          score: evaluated.score,
          reason: evaluated.reason,
          etaSec: evaluated.etaSec,
        };
      }
      break;
    }
  }

  if (!best) return null;

  return {
    intent: input.intent,
    instanceId: best.candidate.instanceId,
    displayName: best.candidate.displayName,
    model: best.candidate.model,
    modelName: best.candidate.modelName,
    effort: best.rule.effort,
    reason: best.reason,
    estimatedEtaSec: best.etaSec,
    remainingPct: best.candidate.remainingPct,
    resetsAtMs: best.candidate.resetsAtMs,
    remainingCreditsUsd: best.candidate.remainingCreditsUsd,
  };
}

export function summarizeSmartPools(
  candidates: ReadonlyArray<SmartRouteCandidate>,
): SmartPoolSummary {
  const geminiByInstance = new Map<string, number>();
  const claudeByInstance = new Map<string, number>();
  const apiByInstance = new Map<string, number>();

  for (const c of candidates) {
    if (c.remainingPct !== null) {
      if (c.model.includes("gemini")) {
        const prev = geminiByInstance.get(c.instanceId);
        if (prev === undefined || c.remainingPct < prev) {
          geminiByInstance.set(c.instanceId, c.remainingPct);
        }
      } else if (c.model.includes("claude")) {
        const prev = claudeByInstance.get(c.instanceId);
        if (prev === undefined || c.remainingPct < prev) {
          claudeByInstance.set(c.instanceId, c.remainingPct);
        }
      }
    }
    if (c.remainingCreditsUsd !== null) {
      apiByInstance.set(c.instanceId, c.remainingCreditsUsd);
    }
  }

  const sumValues = (m: Map<string, number>) =>
    m.size > 0 ? Math.round([...m.values()].reduce((a, b) => a + b, 0)) : null;

  return {
    geminiCombinedPct: sumValues(geminiByInstance),
    claudeCombinedPct: sumValues(claudeByInstance),
    apiCreditsUsd:
      apiByInstance.size > 0
        ? Math.round([...apiByInstance.values()].reduce((a, b) => a + b, 0) * 100) / 100
        : null,
  };
}
