// @effect-diagnostics globalDate:off - drives the pure engine with an explicit epoch-ms clock.
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createEmptyQuotaWarningStore,
  evaluateQuotaWarnings,
  type ExternalRouterHealthRecord,
} from "./quotaWarningEngine.ts";

const BASE_MS = Date.parse("2026-12-06T18:00:00.000Z"); // 1:00 PM ET
const FIVE_HOURS_MINS = 5 * 60;
const SEVEN_DAYS_MINS = 7 * 24 * 60;

function makeProvider(input: {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName?: string;
  readonly email?: string;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make(input.driver),
    ...(input.displayName ? { displayName: input.displayName } : {}),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: {
      status: "authenticated",
      ...(input.email ? { email: input.email } : {}),
    },
    checkedAt: new Date(BASE_MS).toISOString(),
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: new Date(BASE_MS).toISOString(),
      windows: input.windows,
    },
  };
}

describe("quotaWarningEngine", () => {
  it("seeds on first bootstrap without alert storms and tracks both Antigravity accounts separately", () => {
    const empty = createEmptyQuotaWarningStore();
    const resetsAt = new Date(BASE_MS + 4 * 60 * 60_000).toISOString(); // 4h left in 5h window (20% elapsed)
    const agy1 = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      windows: [
        {
          id: "claude",
          kind: "session",
          label: "Claude / GPT",
          usedPercent: 85, // already below 25% remaining on first boot
          resetsAt,
          windowDurationMins: FIVE_HOURS_MINS,
        },
      ],
    });
    const agy2 = makeProvider({
      instanceId: "antigravity_max_antigravity",
      driver: "antigravity",
      displayName: "Max Antigravity",
      windows: [
        {
          id: "claude",
          kind: "session",
          label: "Claude / GPT",
          usedPercent: 10, // 90% left
          resetsAt,
          windowDurationMins: FIVE_HOURS_MINS,
        },
      ],
    });

    const boot = evaluateQuotaWarnings(empty, {
      providers: [agy1, agy2],
      sources: [],
      routerHealth: null,
      nowMs: BASE_MS,
    });
    expect(boot.nextState.bootstrapped).toBe(true);
    expect(boot.alerts).toEqual([]);
    expect(boot.trackedAccounts).toBe(2);

    // Same 85% reading does not fire because low_25/burn_short were seeded.
    const repeat = evaluateQuotaWarnings(boot.nextState, {
      providers: [agy1, agy2],
      sources: [],
      routerHealth: null,
      nowMs: BASE_MS + 60_000,
    });
    expect(repeat.alerts).toEqual([]);

    // Dropping to 92% used (8% left) fires low_10 once and notes Max Antigravity headroom.
    const agy1Low10 = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      windows: [
        {
          id: "claude",
          kind: "session",
          label: "Claude / GPT",
          usedPercent: 92,
          resetsAt,
          windowDurationMins: FIVE_HOURS_MINS,
        },
      ],
    });
    const drop = evaluateQuotaWarnings(repeat.nextState, {
      providers: [agy1Low10, agy2],
      sources: [],
      routerHealth: null,
      nowMs: BASE_MS + 120_000,
    });
    expect(drop.alerts).toHaveLength(1);
    expect(drop.alerts[0]?.kind).toBe("low_10");
    expect(drop.alerts[0]?.body).toContain("Antigravity (Claude / GPT): 8% left");
    expect(drop.alerts[0]?.body).toContain("Max Antigravity has 90% left.");
    expect(drop.alerts[0]?.body).toContain("ET");
    expect(drop.alerts[0]?.body).not.toContain("\u2014");
    expect(drop.alerts[0]?.body).not.toContain("\u2013");

    // 3-minute resetsAt jitter does not start a new cycle or re-fire.
    const jitterReset = new Date(Date.parse(resetsAt) + 3 * 60_000).toISOString();
    const agy1Jitter = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      windows: [
        {
          id: "claude",
          kind: "session",
          label: "Claude / GPT",
          usedPercent: 93,
          resetsAt: jitterReset,
          windowDurationMins: FIVE_HOURS_MINS,
        },
      ],
    });
    const afterJitter = evaluateQuotaWarnings(drop.nextState, {
      providers: [agy1Jitter, agy2],
      sources: [],
      routerHealth: null,
      nowMs: BASE_MS + 180_000,
    });
    expect(afterJitter.alerts).toEqual([]);

    // Next reset cycle clears fired stages and triggers fresh burn_short when pace flips to short.
    const nextCycleReset = new Date(BASE_MS + 7 * 24 * 60 * 60_000).toISOString();
    const claudeShort = makeProvider({
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      displayName: "Claude",
      windows: [
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 35,
          resetsAt: new Date(BASE_MS + 5 * 24 * 60 * 60_000).toISOString(), // ~28.6% elapsed
          windowDurationMins: SEVEN_DAYS_MINS,
        },
      ],
    });
    const res1 = evaluateQuotaWarnings(afterJitter.nextState, {
      providers: [agy1Jitter, agy2, claudeShort],
      sources: [],
      routerHealth: null,
      nowMs: BASE_MS + 240_000,
    });
    expect(res1.alerts).toHaveLength(1);
    expect(res1.alerts[0]?.kind).toBe("burn_short");
    expect(res1.alerts[0]?.title).toContain("Quota burn: Claude (Weekly)");

    const resNextCycle = evaluateQuotaWarnings(res1.nextState, {
      providers: [
        makeProvider({
          instanceId: "antigravity",
          driver: "antigravity",
          displayName: "Antigravity",
          windows: [
            {
              id: "claude",
              kind: "session",
              label: "Claude / GPT",
              usedPercent: 50,
              resetsAt: nextCycleReset,
              windowDurationMins: SEVEN_DAYS_MINS,
            },
          ],
        }),
        agy2,
      ],
      sources: [],
      routerHealth: null,
      nowMs: BASE_MS + 24 * 60 * 60_000, // 14% elapsed, 50% used -> burn_short
    });
    expect(resNextCycle.alerts).toHaveLength(1);
    expect(resNextCycle.alerts[0]?.kind).toBe("burn_short");
  });

  it("suppresses lower stages on a sudden jump to depleted across Claude, Codex, and Grok", () => {
    const store = { ...createEmptyQuotaWarningStore(), bootstrapped: true };
    const resetsAt = new Date(BASE_MS + 3 * 24 * 60 * 60_000).toISOString();
    const res = evaluateQuotaWarnings(store, {
      providers: [
        makeProvider({
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          windows: [
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 100,
              resetsAt,
              windowDurationMins: SEVEN_DAYS_MINS,
            },
          ],
        }),
        makeProvider({
          instanceId: "codex",
          driver: "codex",
          windows: [
            {
              id: "secondary",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 95,
              resetsAt,
              windowDurationMins: SEVEN_DAYS_MINS,
            },
          ],
        }),
        makeProvider({
          instanceId: "grok",
          driver: "grok",
          windows: [
            {
              id: "subscription",
              kind: "monthly",
              label: "Monthly",
              usedPercent: 80,
              resetsAt,
              windowDurationMins: 30 * 24 * 60,
            },
          ],
        }),
      ],
      sources: [],
      routerHealth: null,
      nowMs: BASE_MS,
    });
    expect(res.alerts.map((a) => [a.key, a.kind])).toEqual([
      ["native:claudeAgent:seven_day", "depleted"],
      ["native:codex:secondary", "low_10"],
      ["native:grok:subscription", "low_25"],
    ]);

    // Subsequent poll at same levels fires nothing.
    const res2 = evaluateQuotaWarnings(res.nextState, {
      providers: [
        makeProvider({
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          windows: [
            {
              id: "seven_day",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 100,
              resetsAt,
              windowDurationMins: SEVEN_DAYS_MINS,
            },
          ],
        }),
      ],
      sources: [],
      routerHealth: null,
      nowMs: BASE_MS + 60_000,
    });
    expect(res2.alerts).toEqual([]);
  });

  it("coordinates macmini cooldown enter/exit alerts without duplicating Charlie WA", () => {
    const store = { ...createEmptyQuotaWarningStore(), bootstrapped: true };
    const nowSec = Math.floor(BASE_MS / 1_000);
    const until = nowSec + 7200;

    // Case 1: macmini already alerted Charlie (cooldown_alerted_until matches until) -> APNs only.
    const r1: Record<string, ExternalRouterHealthRecord> = {
      anthropic: {
        provider: "anthropic",
        state: "cooldown",
        until,
        reason: "weekly limit reached",
        cooldown_alerted_until: until,
      },
      openai: {
        provider: "openai",
        state: "cooldown",
        until,
        reason: "usage limit",
        cooldown_alerted_until: null, // legacy / unalerted -> both APNs + Charlie
      },
    };
    const enter = evaluateQuotaWarnings(store, {
      providers: [],
      sources: [],
      routerHealth: r1,
      nowMs: BASE_MS,
    });
    expect(enter.alerts).toHaveLength(2);
    expect(enter.alerts[0]?.kind).toBe("cooldown_entered");
    expect(enter.alerts[0]?.channels).toEqual({ apns: true, charlie: false });
    expect(enter.alerts[1]?.kind).toBe("cooldown_entered");
    expect(enter.alerts[1]?.channels).toEqual({ apns: true, charlie: true });

    // Transient SSH error (routerHealth: null) keeps state intact and never falsely clears cooldown.
    const sshDrop = evaluateQuotaWarnings(enter.nextState, {
      providers: [],
      sources: [],
      routerHealth: null,
      nowMs: BASE_MS + 300_000,
    });
    expect(sshDrop.alerts).toEqual([]);
    expect(sshDrop.nextState.routerCooldowns["macmini:anthropic"]?.state).toBe("cooldown");

    // Recovery to healthy fires cooldown_exited once via APNs (macmini handles Charlie WA).
    const recovered = evaluateQuotaWarnings(sshDrop.nextState, {
      providers: [],
      sources: [],
      routerHealth: {
        anthropic: { provider: "anthropic", state: "healthy", until: 0 },
        openai: { provider: "openai", state: "healthy", until: 0 },
      },
      nowMs: BASE_MS + 7_500_000,
    });
    expect(recovered.alerts).toHaveLength(2);
    expect(recovered.alerts[0]?.kind).toBe("cooldown_exited");
    expect(recovered.alerts[0]?.channels).toEqual({ apns: true, charlie: false });
    expect(recovered.alerts[0]?.body).toContain("ET");
    expect(recovered.alerts[0]?.body).not.toContain("\u2014");
    expect(recovered.alerts[0]?.body).not.toContain("\u2013");

    // Staying healthy emits nothing.
    const steady = evaluateQuotaWarnings(recovered.nextState, {
      providers: [],
      sources: [],
      routerHealth: {
        anthropic: { provider: "anthropic", state: "healthy", until: 0 },
        openai: { provider: "openai", state: "healthy", until: 0 },
      },
      nowMs: BASE_MS + 7_800_000,
    });
    expect(steady.alerts).toEqual([]);
  });
});
