// @effect-diagnostics globalDate:off - drives the plain async engine with a fake millisecond clock.
import { ThreadId } from "@t3tools/contracts";
import type { WatchJudgement, WatchSignal } from "@browne/core/conditionWatch";
import { describe, expect, it } from "vite-plus/test";

import type {
  ConditionWatchAutopilotTrigger,
  ConditionWatchDeps,
  ConditionWatchStoreFile,
} from "./conditionWatchEngine.ts";
import { ConditionWatchEngine, MAX_JUDGE_CALLS_PER_HOUR } from "./conditionWatchEngine.ts";

const THREAD = ThreadId.make("thread-vat");
const START = Date.parse("2026-12-02T15:00:00.000Z");

function signal(id: number, overrides: Partial<WatchSignal> = {}): WatchSignal {
  return {
    id,
    source: "email",
    sourceId: `stalwart:nicolas@mrtns.io:${id}`,
    occurredAt: START + id,
    summary: "",
    body: "",
    contentHash: `hash-${id}`,
    ...overrides,
  };
}

function harness(options: {
  readonly rows?: Array<WatchSignal>;
  readonly verdicts?: Record<number, WatchJudgement["verdict"]>;
  readonly onAutopilotTrigger?: ConditionWatchDeps["onAutopilotTrigger"];
}) {
  const rows = options.rows ?? [];
  let nowMs = START;
  const judged: Array<number> = [];
  const woken: Array<number> = [];
  const triggers: Array<ConditionWatchAutopilotTrigger> = [];
  let saved: ConditionWatchStoreFile | null = null;
  const deps: ConditionWatchDeps = {
    fetchSignals: async ({ afterId, sources, limit }) => {
      const maxId = Math.max(100, ...rows.map((row) => row.id));
      if (afterId === null) return { maxId, rows: [] };
      return {
        maxId,
        rows: rows
          .filter((row) => row.id > afterId && sources.includes(row.source))
          .slice(0, limit),
      };
    },
    deriveHints: async () => ({ keywords: ["VAT", "BTW"], people: ["Noel"] }),
    judge: async (_watch, row) => {
      judged.push(row.id);
      return {
        verdict: options.verdicts?.[row.id] ?? "unrelated",
        reason: `verdict for ${row.id}`,
        eta: null,
      };
    },
    wake: async (_threadId, signalId) => {
      woken.push(signalId);
    },
    onAutopilotTrigger: async (trigger) => {
      triggers.push(trigger);
      if (options.onAutopilotTrigger) {
        await options.onAutopilotTrigger(trigger);
      }
    },
    persist: async (file) => {
      saved = structuredClone(file);
    },
    now: () => nowMs,
    log: () => undefined,
  };
  const engine = new ConditionWatchEngine(deps);
  return {
    engine,
    rows,
    judged,
    woken,
    triggers,
    saved: () => saved,
    advance: (ms: number) => {
      nowMs += ms;
    },
    create: (overrides?: Partial<Parameters<ConditionWatchEngine["create"]>[0]>) =>
      engine.create({
        threadId: THREAD,
        condition: "We have any update on this VAT story",
        threadTitle: "Noel's Email on Double VAT",
        maxWaitUntil: new Date(START + 7 * 24 * 3_600_000).toISOString(),
        ...overrides,
      }),
  };
}

describe("ConditionWatchEngine", () => {
  it("never wakes on signals from before the watch existed", async () => {
    const h = harness({
      rows: [signal(50, { summary: "Re: VAT, all solved" })],
      verdicts: { 50: "substantive" },
    });
    await h.create();
    await h.engine.tick();
    expect(h.judged).toEqual([]);
    expect(h.engine.get(THREAD)?.status).toBe("active");
  });

  it("holds a progress note and wakes on the real answer", async () => {
    const h = harness({ verdicts: { 101: "holding", 103: "substantive" } });
    await h.create();
    h.rows.push(
      signal(101, {
        summary: "Re: Double VAT | from Noël",
        body: "Still working on it, 3 more days.",
      }),
      signal(102, { source: "screen", summary: "Browne: Noel's Email on Double VAT" }),
      signal(103, {
        summary: "Re: Double VAT | from Noël",
        body: "Credit note sent, VAT corrected.",
      }),
    );
    await h.engine.tick();
    expect(h.judged).toEqual([101, 103]);
    expect(h.woken).toEqual([103]);
    const view = h.engine.get(THREAD);
    expect(view?.status).toBe("fired");
    expect(view?.held.map((item) => item.signalId)).toEqual([101]);
    expect(view?.fired?.signalId).toBe(103);
    expect(h.saved()?.watches[THREAD]?.status).toBe("fired");
  });

  it("stays snoozed after a holding note and does not judge it twice", async () => {
    const h = harness({ verdicts: { 101: "holding" } });
    await h.create();
    h.rows.push(signal(101, { summary: "Re: BTW dossier", body: "Ontvangen, we kijken ernaar." }));
    await h.engine.tick();
    await h.engine.tick();
    expect(h.judged).toEqual([101]);
    expect(h.woken).toEqual([]);
    expect(h.engine.get(THREAD)?.held).toHaveLength(1);
  });

  it("caps judge calls per hour and resumes where it stopped", async () => {
    const h = harness({});
    await h.create();
    for (let id = 101; id <= 101 + MAX_JUDGE_CALLS_PER_HOUR; id += 1) {
      h.rows.push(signal(id, { summary: `VAT newsletter ${id}` }));
    }
    await h.engine.tick();
    expect(h.judged).toHaveLength(MAX_JUDGE_CALLS_PER_HOUR);
    h.advance(3_600_001);
    await h.engine.tick();
    expect(h.judged).toHaveLength(MAX_JUDGE_CALLS_PER_HOUR + 1);
    expect(new Set(h.judged).size).toBe(h.judged.length);
  });

  it("expires at the max wait without judging", async () => {
    const h = harness({ verdicts: { 101: "substantive" } });
    await h.create();
    h.rows.push(signal(101, { summary: "Re: VAT" }));
    h.advance(7 * 24 * 3_600_000);
    await h.engine.tick();
    expect(h.judged).toEqual([]);
    expect(h.engine.get(THREAD)?.status).toBe("expired");
  });

  it("follows the thread: a new snooze time moves the max wait, waking by hand cancels", async () => {
    const h = harness({});
    await h.create();
    const later = new Date(START + 10 * 24 * 3_600_000).toISOString();
    await h.engine.onThreadChanged({ threadId: THREAD, snoozedUntil: later, ended: false });
    expect(h.engine.get(THREAD)?.maxWaitUntil).toBe(later);
    await h.engine.onThreadChanged({ threadId: THREAD, snoozedUntil: null, ended: false });
    expect(h.engine.get(THREAD)?.status).toBe("cancelled");
  });

  it("ignores its own wake when the thread unsnoozes after firing", async () => {
    const h = harness({ verdicts: { 101: "substantive" } });
    await h.create();
    h.rows.push(signal(101, { summary: "Re: VAT" }));
    await h.engine.tick();
    await h.engine.onThreadChanged({ threadId: THREAD, snoozedUntil: null, ended: false });
    expect(h.engine.get(THREAD)?.status).toBe("fired");
  });

  it("refuses a max wait in the past", async () => {
    const h = harness({});
    await expect(
      h.engine.create({
        threadId: THREAD,
        condition: "x",
        threadTitle: "y",
        maxWaitUntil: new Date(START - 1).toISOString(),
      }),
    ).rejects.toThrow("future");
  });

  it("triggers autopilot on substantive match without calling wake when action is run_agent", async () => {
    const h = harness({ verdicts: { 101: "holding", 102: "substantive" } });
    await h.create({
      action: "run_agent",
      onMatchPrompt: "Verify credit note amount",
      wakeOnCompletion: false,
    });
    h.rows.push(
      signal(101, { summary: "Re: VAT", body: "Looking into it" }),
      signal(102, { summary: "Re: VAT", body: "Credit note attached" }),
    );
    await h.engine.tick();
    expect(h.woken).toEqual([]);
    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]?.trigger).toBe("match");
    expect(h.triggers[0]?.observation?.signalId).toBe(102);
    expect(h.triggers[0]?.held.map((item) => item.signalId)).toEqual([101]);
    expect(h.triggers[0]?.watch.action).toBe("run_agent");
    expect(h.engine.get(THREAD)?.status).toBe("fired");
  });

  it("triggers timeout autopilot when maxWaitUntil expires with onTimeoutPrompt", async () => {
    const h = harness({});
    await h.create({
      action: "run_agent",
      onTimeoutPrompt: "Follow up on missing VAT credit",
    });
    h.advance(7 * 24 * 3_600_000);
    await h.engine.tick();
    expect(h.woken).toEqual([]);
    expect(h.triggers).toHaveLength(1);
    expect(h.triggers[0]?.trigger).toBe("timeout");
    expect(h.triggers[0]?.observation).toBeNull();
    expect(h.engine.get(THREAD)?.status).toBe("expired");
  });

  it("falls back to wake if autopilot dispatch rejects on match", async () => {
    const h = harness({
      verdicts: { 101: "substantive" },
      onAutopilotTrigger: async () => {
        throw new Error("queue unavailable");
      },
    });
    await h.create({ action: "run_agent" });
    h.rows.push(signal(101, { summary: "Re: VAT", body: "Settled" }));
    await h.engine.tick();
    expect(h.woken).toEqual([101]);
    expect(h.engine.get(THREAD)?.lastError).toContain("autopilot dispatch failed");
  });
});
