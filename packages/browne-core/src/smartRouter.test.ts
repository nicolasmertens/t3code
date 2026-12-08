import { describe, expect, it } from "vite-plus/test";
import { resolveSmartRoute, summarizeSmartPools, type SmartRouteCandidate } from "./smartRouter.ts";

const NOW = 1_800_000_000_000;

function makeFleet(): SmartRouteCandidate[] {
  return [
    {
      instanceId: "antigravity_max_antigravity",
      driverKind: "antigravity",
      displayName: "Max Antigravity",
      model: "gemini-4-neon",
      modelName: "Gemini 4 Neon",
      remainingPct: 90,
      resetsAtMs: NOW + 42 * 60_000,
      remainingCreditsUsd: null,
      rollingMedianSecPerItem: 5.0,
      rollingMedianTurnSec: 43,
    },
    {
      instanceId: "antigravity_max_antigravity",
      driverKind: "antigravity",
      displayName: "Max Antigravity",
      model: "gemini-pro-orchestrator-neon",
      modelName: "Orchestrator (Neon)",
      remainingPct: 90,
      resetsAtMs: NOW + 42 * 60_000,
      remainingCreditsUsd: null,
      rollingMedianSecPerItem: 6.4,
      rollingMedianTurnSec: 141,
    },
    {
      instanceId: "antigravity_max_antigravity",
      driverKind: "antigravity",
      displayName: "Max Antigravity",
      model: "claude-opus-5-5",
      modelName: "Claude Opus 5.5",
      remainingPct: 100,
      resetsAtMs: NOW + 4 * 60 * 60_000,
      remainingCreditsUsd: null,
      rollingMedianSecPerItem: 3.4,
      rollingMedianTurnSec: 16,
    },
    {
      instanceId: "antigravity",
      driverKind: "antigravity",
      displayName: "Antigravity",
      model: "gemini-4-neon",
      modelName: "Gemini 4 Neon",
      remainingPct: 98,
      resetsAtMs: NOW + 5 * 60 * 60_000,
      remainingCreditsUsd: null,
      rollingMedianSecPerItem: 5.1,
      rollingMedianTurnSec: 44,
    },
    {
      instanceId: "antigravity",
      driverKind: "antigravity",
      displayName: "Antigravity",
      model: "gemini-pro-orchestrator-neon",
      modelName: "Orchestrator (Neon)",
      remainingPct: 98,
      resetsAtMs: NOW + 5 * 60 * 60_000,
      remainingCreditsUsd: null,
      rollingMedianSecPerItem: 6.4,
      rollingMedianTurnSec: 138,
    },
    {
      instanceId: "claudeAgent",
      driverKind: "claudeAgent",
      displayName: "Claude",
      model: "claude-opus-5-5",
      modelName: "Claude Opus 5.5",
      remainingPct: 88,
      resetsAtMs: NOW + 3 * 60 * 60_000,
      remainingCreditsUsd: null,
      rollingMedianSecPerItem: 3.5,
      rollingMedianTurnSec: 19,
    },
    {
      instanceId: "opencode_refuseless",
      driverKind: "opencode",
      displayName: "Refuseless",
      model: "refuseless/deepseek-v4.1-flash-fast",
      modelName: "DeepSeek V4.1 Flash 1017",
      remainingPct: null,
      resetsAtMs: null,
      remainingCreditsUsd: 14.8,
      rollingMedianSecPerItem: 2.8,
      rollingMedianTurnSec: 18,
    },
    {
      instanceId: "opencode_refuseless",
      driverKind: "opencode",
      displayName: "Refuseless",
      model: "refuseless/qwen4-35b-abliterated",
      modelName: "Qwen4 35B Abliterated",
      remainingPct: null,
      resetsAtMs: null,
      remainingCreditsUsd: 14.8,
      rollingMedianSecPerItem: 3.5,
      rollingMedianTurnSec: 24,
    },
    {
      instanceId: "opencode_refuseless",
      driverKind: "opencode",
      displayName: "Refuseless",
      model: "refuseless/deepseek-v4.1-flash-abliterated",
      modelName: "DeepSeek V4.1 Flash Abliterated",
      remainingPct: null,
      resetsAtMs: null,
      remainingCreditsUsd: 14.8,
      rollingMedianSecPerItem: 3.8,
      rollingMedianTurnSec: 28,
    },
    {
      instanceId: "opencode_venice",
      driverKind: "opencode",
      displayName: "Venice",
      model: "venice/deepseek-v4-1-flash-1017-uncensored",
      modelName: "DeepSeek V4.1 Flash Uncensored",
      remainingPct: null,
      resetsAtMs: null,
      remainingCreditsUsd: 3.4,
      rollingMedianSecPerItem: 4.1,
      rollingMedianTurnSec: 32,
    },
  ];
}

describe("resolveSmartRoute", () => {
  it("routes fast, daily, deep, and unfiltered intents cleanly", () => {
    const fleet = makeFleet();
    expect(resolveSmartRoute({ intent: "fast", candidates: fleet, nowMs: NOW })?.model).toBe(
      "claude-opus-5-5",
    );
    expect(resolveSmartRoute({ intent: "daily", candidates: fleet, nowMs: NOW })?.model).toBe(
      "gemini-4-neon",
    );
    expect(resolveSmartRoute({ intent: "deep", candidates: fleet, nowMs: NOW })?.model).toBe(
      "gemini-pro-orchestrator-neon",
    );
    expect(resolveSmartRoute({ intent: "unfiltered", candidates: fleet, nowMs: NOW })?.model).toBe(
      "refuseless/qwen4-35b-abliterated",
    );
  });

  it("falls back from Qwen4 to DS1017 abliterated (never non-abliterated DS1017) and then Venice", () => {
    const withoutQwen = makeFleet().filter((c) => c.model !== "refuseless/qwen4-35b-abliterated");
    expect(
      resolveSmartRoute({ intent: "unfiltered", candidates: withoutQwen, nowMs: NOW })?.model,
    ).toBe("refuseless/deepseek-v4.1-flash-abliterated");

    const withoutRefuselessAblit = withoutQwen.filter(
      (c) => c.model !== "refuseless/deepseek-v4.1-flash-abliterated",
    );
    expect(
      resolveSmartRoute({ intent: "unfiltered", candidates: withoutRefuselessAblit, nowMs: NOW })
        ?.model,
    ).toBe("venice/deepseek-v4-1-flash-1017-uncensored");
  });

  it("prefers the pool whose 5h window expires soonest when both are healthy", () => {
    const fleet = makeFleet();
    // MA Gemini resets in 42m (90%), AG Gemini resets in 5h (98%) -> MA should win
    const daily = resolveSmartRoute({ intent: "daily", candidates: fleet, nowMs: NOW });
    expect(daily?.instanceId).toBe("antigravity_max_antigravity");
    const deep = resolveSmartRoute({ intent: "deep", candidates: fleet, nowMs: NOW });
    expect(deep?.instanceId).toBe("antigravity_max_antigravity");
  });

  it("spills over to second Google account when MA Gemini drops below 15%", () => {
    const fleet = makeFleet().map((c) =>
      c.instanceId === "antigravity_max_antigravity" && c.model.includes("gemini")
        ? { ...c, remainingPct: 12 }
        : c,
    );
    const daily = resolveSmartRoute({ intent: "daily", candidates: fleet, nowMs: NOW });
    expect(daily?.instanceId === "antigravity" || daily?.model === "claude-opus-5-5").toBe(true);
    const deep = resolveSmartRoute({ intent: "deep", candidates: fleet, nowMs: NOW });
    expect(deep?.instanceId).toBe("antigravity");
  });

  it("shifts daily from Gemini Neon to Claude Opus during a Google slowdown", () => {
    const fleet = makeFleet().map((c) =>
      c.model === "gemini-4-neon"
        ? { ...c, rollingMedianSecPerItem: 10.6, rollingMedianTurnSec: 65 }
        : c,
    );
    const daily = resolveSmartRoute({ intent: "daily", candidates: fleet, nowMs: NOW });
    expect(daily?.model).toBe("claude-opus-5-5");
  });

  it("summarizes combined Gemini, Claude, and API pools", () => {
    const summary = summarizeSmartPools(makeFleet());
    expect(summary.geminiCombinedPct).toBe(188);
    expect(summary.claudeCombinedPct).toBe(188);
    expect(summary.apiCreditsUsd).toBe(18.2);
  });
});
