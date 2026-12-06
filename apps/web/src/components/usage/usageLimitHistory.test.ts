import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { burnDownCycleKey, readBurnDownHistory, recordBurnDownSamples } from "./usageLimitHistory";

const STORAGE_KEY = "t3code:usage-limit-history:v1";
const now = Date.parse("2026-09-03T12:00:00.000Z");
let values: Map<string, string>;

beforeEach(() => {
  values = new Map();
  const storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
  vi.stubGlobal("window", { localStorage: storage });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("usageLimitHistory", () => {
  it("records samples per cycle key, deduplicates tiny changes, and caps at 24 samples", () => {
    const resetsAtMs = now + 2 * 60 * 60_000;
    const key = burnDownCycleKey("claudeAgent", "seven_day", resetsAtMs);

    recordBurnDownSamples([{ cycleKey: key, resetsAtMs, elapsedPct: 10, remainingPct: 90 }], now);
    // Tiny delta below 1.0 in both dimensions is ignored.
    recordBurnDownSamples(
      [{ cycleKey: key, resetsAtMs, elapsedPct: 10.4, remainingPct: 89.5 }],
      now,
    );
    expect(readBurnDownHistory(key, resetsAtMs)).toEqual([{ elapsedPct: 10, remainingPct: 90 }]);

    for (let step = 1; step <= 26; step += 1) {
      recordBurnDownSamples(
        [
          {
            cycleKey: key,
            resetsAtMs,
            elapsedPct: 10 + step * 3,
            remainingPct: Math.max(0, 90 - step * 3),
          },
        ],
        now,
      );
    }

    const stored = readBurnDownHistory(key, resetsAtMs);
    expect(stored).toHaveLength(24);
    expect(stored[0]?.elapsedPct).toBe(19);
    expect(stored[23]?.elapsedPct).toBe(88);
  });

  it("prunes expired cycles and recovers cleanly from corrupt JSON", () => {
    const activeReset = now + 60 * 60_000;
    const expiredReset = now - 5 * 60_000;
    const activeKey = burnDownCycleKey("grok", "weekly", activeReset);
    const expiredKey = burnDownCycleKey("claudeAgent", "five_hour", expiredReset);

    recordBurnDownSamples(
      [{ cycleKey: expiredKey, resetsAtMs: expiredReset, elapsedPct: 50, remainingPct: 40 }],
      expiredReset - 120_000,
    );
    expect(readBurnDownHistory(expiredKey, expiredReset)).toHaveLength(1);

    recordBurnDownSamples(
      [{ cycleKey: activeKey, resetsAtMs: activeReset, elapsedPct: 25, remainingPct: 80 }],
      now,
    );
    expect(readBurnDownHistory(expiredKey, expiredReset)).toEqual([]);
    expect(readBurnDownHistory(activeKey, activeReset)).toEqual([
      { elapsedPct: 25, remainingPct: 80 },
    ]);

    values.set(STORAGE_KEY, "{not-valid-json");
    expect(readBurnDownHistory(activeKey, activeReset)).toEqual([]);
    recordBurnDownSamples(
      [{ cycleKey: activeKey, resetsAtMs: activeReset, elapsedPct: 30, remainingPct: 75 }],
      now,
    );
    expect(readBurnDownHistory(activeKey, activeReset)).toEqual([
      { elapsedPct: 30, remainingPct: 75 },
    ]);
  });
});
