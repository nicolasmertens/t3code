import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type ServerSettings,
} from "@t3tools/contracts";

import { resolveServerSmartRouteModelSelection } from "./smartRouteResolver.ts";

const NOW = Date.parse("2026-12-07T18:00:00.000Z");
const CHECKED_AT = IsoDateTime.make("2026-12-07T17:55:00.000Z");
const PROJECT_ID = ProjectId.make("project:scratch");

function makeProvider(
  overrides: Omit<Partial<ServerProvider>, "instanceId" | "driver" | "models"> & {
    instanceId: string;
    driver: string;
    models: ReadonlyArray<{ slug: string; name: string; isDefault?: boolean }>;
    windows?: ReadonlyArray<ServerProviderUsageWindow>;
  },
): ServerProvider {
  const { instanceId, driver, models, windows, ...rest } = overrides;
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: CHECKED_AT,
    models: models.map((m) => ({
      slug: m.slug,
      name: m.name,
      isCustom: false,
      supportsReasoning: true,
      capabilities: null,
      ...(m.isDefault ? { isDefault: true } : {}),
    })),
    slashCommands: [],
    skills: [],
    ...(windows
      ? {
          usageLimits: {
            checkedAt: CHECKED_AT,
            windows: [...windows],
          },
        }
      : {}),
    ...rest,
  };
}

function makeBaseProviders(overrides?: {
  claudeOpusUsedPct?: number;
  maxAgGeminiUsedPct?: number;
  maxAg3pUsedPct?: number;
  agGeminiUsedPct?: number;
}): ServerProvider[] {
  return [
    makeProvider({
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      displayName: "Claude",
      models: [
        { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isDefault: true },
        { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
      ],
      windows: [
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent: overrides?.claudeOpusUsedPct ?? 10,
          resetsAt: "2026-12-08T18:00:00.000Z",
        },
      ],
    }),
    makeProvider({
      instanceId: "antigravity_max_antigravity",
      driver: "antigravity",
      displayName: "Max Antigravity",
      models: [
        { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
        { slug: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
        { slug: "claude-opus-5-5", name: "Claude Opus 5.5" },
      ],
      windows: [
        {
          id: "gemini-5h",
          kind: "session",
          label: "Gemini · 5-hour",
          usedPercent: overrides?.maxAgGeminiUsedPct ?? 10,
          resetsAt: "2026-12-07T19:00:00.000Z",
        },
        {
          id: "3p-weekly",
          kind: "weekly",
          label: "Claude & GPT · Weekly",
          usedPercent: overrides?.maxAg3pUsedPct ?? 0,
          resetsAt: "2026-12-10T18:00:00.000Z",
        },
      ],
    }),
    makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      models: [
        { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
        { slug: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
      ],
      windows: [
        {
          id: "gemini-5h",
          kind: "session",
          label: "Gemini · 5-hour",
          usedPercent: overrides?.agGeminiUsedPct ?? 5,
          resetsAt: "2026-12-07T22:00:00.000Z",
        },
      ],
    }),
  ];
}

function settingsWithProviders(
  providers: ReadonlyArray<ServerProvider>,
  extra?: Partial<ServerSettings>,
): ServerSettings {
  const providerInstances: Record<string, { driver: ProviderDriverKind; enabled: boolean }> = {};
  for (const p of providers) {
    providerInstances[p.instanceId] = { driver: p.driver, enabled: p.enabled };
  }
  return {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: providerInstances as ServerSettings["providerInstances"],
    ...extra,
  };
}

describe("resolveServerSmartRouteModelSelection", () => {
  it("selects Smart Dial daily (Max Antigravity Gemini 4 Neon) over Claude Opus", () => {
    const providers = makeBaseProviders();
    const resolved = resolveServerSmartRouteModelSelection({
      intent: "daily",
      providers,
      settings: settingsWithProviders(providers),
      projectId: PROJECT_ID,
      usageLimitSources: [],
      latencyModels: [],
      nowMs: NOW,
    });

    expect(resolved?.selection).toEqual({
      instanceId: ProviderInstanceId.make("antigravity_max_antigravity"),
      model: "gemini-4-neon",
    });
  });

  it("picks a healthy non-exhausted model when Claude Opus is 100% exhausted and Gemini Neon is slow or unavailable", () => {
    const providers = makeBaseProviders({
      claudeOpusUsedPct: 100,
      maxAgGeminiUsedPct: 100,
      maxAg3pUsedPct: 0,
      agGeminiUsedPct: 20,
    });

    const slowNeon = resolveServerSmartRouteModelSelection({
      intent: "daily",
      providers,
      settings: settingsWithProviders(providers),
      projectId: PROJECT_ID,
      usageLimitSources: [],
      latencyModels: [
        {
          providerInstanceId: "antigravity",
          model: "gemini-4-neon",
          sampleCount: 5,
          medianTurnSec: 90,
          medianSecPerItem: 12.0,
        },
        {
          providerInstanceId: "antigravity_max_antigravity",
          model: "claude-opus-5-5",
          sampleCount: 5,
          medianTurnSec: 16,
          medianSecPerItem: 3.4,
        },
      ],
      nowMs: NOW,
    });

    expect(slowNeon?.selection).toEqual({
      instanceId: ProviderInstanceId.make("antigravity_max_antigravity"),
      model: "claude-opus-5-5",
    });

    // Also verifies exhausted claudeAgent Opus is never selected when Antigravity 3p is also exhausted.
    const onlyAgNeonHealthy = makeBaseProviders({
      claudeOpusUsedPct: 100,
      maxAgGeminiUsedPct: 100,
      maxAg3pUsedPct: 100,
      agGeminiUsedPct: 20,
    });
    const resolved = resolveServerSmartRouteModelSelection({
      intent: "daily",
      providers: onlyAgNeonHealthy,
      settings: settingsWithProviders(onlyAgNeonHealthy),
      projectId: PROJECT_ID,
      usageLimitSources: [],
      latencyModels: [
        {
          providerInstanceId: "antigravity",
          model: "gemini-4-neon",
          sampleCount: 5,
          medianTurnSec: 90,
          medianSecPerItem: 12.0,
        },
      ],
      nowMs: NOW,
    });

    expect(resolved?.selection).toEqual({
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
    });
  });

  it("returns null when all daily rule models are 100% exhausted", () => {
    const providers = [
      ...makeBaseProviders({
        claudeOpusUsedPct: 100,
        maxAgGeminiUsedPct: 100,
        maxAg3pUsedPct: 100,
        agGeminiUsedPct: 100,
      }),
      makeProvider({
        instanceId: "grok",
        driver: "grok",
        displayName: "Grok Build",
        models: [{ slug: "grok-4.7", name: "Grok 4.7", isDefault: true }],
      }),
    ];

    const resolved = resolveServerSmartRouteModelSelection({
      intent: "daily",
      providers,
      settings: settingsWithProviders(providers),
      projectId: PROJECT_ID,
      usageLimitSources: [],
      latencyModels: [],
      nowMs: NOW,
    });

    expect(resolved).toBeNull();
  });

  it("respects resolveProjectProviderInstanceEnabled and isProviderAvailable", () => {
    const providers = makeBaseProviders().map((p) =>
      p.instanceId === "antigravity" ? { ...p, availability: "unavailable" as const } : p,
    );
    const settings = settingsWithProviders(providers, {
      projectSettingsOverrides: {
        [PROJECT_ID]: {
          providerInstances: {
            [ProviderInstanceId.make("antigravity_max_antigravity")]: { enabled: false },
          },
        },
      },
    });

    const resolved = resolveServerSmartRouteModelSelection({
      intent: "daily",
      providers,
      settings,
      projectId: PROJECT_ID,
      usageLimitSources: [],
      latencyModels: [],
      nowMs: NOW,
    });

    expect(resolved?.selection).toEqual({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-5-5",
    });
  });
});
