// @effect-diagnostics globalDate:off - drives the plain async engine with a fake millisecond clock.
import { ThreadId } from "@t3tools/contracts";
import type { WatchJudgement, WatchMatchHints, WatchSignal } from "@browne/core/conditionWatch";
import { describe, expect, it } from "vite-plus/test";

import {
  ConditionWatchEngine,
  HINT_RETRY_INTERVAL_MS,
  MAX_JUDGE_CALLS_PER_HOUR,
  MAX_ROW_JUDGE_ATTEMPTS,
  type ConditionWatchDeps,
  type ConditionWatchStoreFile,
  type ConditionWatchWakeInput,
} from "./conditionWatchEngine.ts";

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
  readonly initial?: ConditionWatchStoreFile | null;
  readonly deriveHints?: ConditionWatchDeps["deriveHints"];
  readonly onFetch?: (input: {
    readonly afterId: number | null;
    readonly sources: ReadonlyArray<string>;
    readonly limit: number;
  }) => {
    readonly maxId?: number;
    readonly rows?: ReadonlyArray<WatchSignal>;
    readonly truncated?: boolean;
  } | null;
  readonly onJudge?: (
    row: WatchSignal,
    advance: (ms: number) => void,
  ) => Promise<WatchJudgement> | WatchJudgement;
  readonly onWake?: (input: ConditionWatchWakeInput) => void;
}) {
  const rows = options.rows ?? [];
  let nowMs = START;
  const judged: Array<number> = [];
  const woken: Array<number> = [];
  const wakeInputs: Array<ConditionWatchWakeInput> = [];
  const fetchCalls: Array<{
    readonly afterId: number | null;
    readonly sources: ReadonlyArray<string>;
    readonly limit: number;
  }> = [];
  let saved: ConditionWatchStoreFile | null = options.initial
    ? structuredClone(options.initial)
    : null;
  const advance = (ms: number) => {
    nowMs += ms;
  };
  const deps: ConditionWatchDeps = {
    fetchSignals: async (input) => {
      fetchCalls.push(input);
      const override = options.onFetch?.(input);
      if (override) {
        const defaultMaxId = Math.max(100, ...rows.map((row) => row.id));
        return {
          maxId: override.maxId ?? defaultMaxId,
          rows: override.rows ?? [],
          ...(override.truncated ? { truncated: true } : {}),
        };
      }
      const maxId = Math.max(100, ...rows.map((row) => row.id));
      if (input.afterId === null) return { maxId, rows: [] };
      const afterId = input.afterId;
      return {
        maxId,
        rows: rows
          .filter((row) => row.id > afterId && input.sources.includes(row.source))
          .slice(0, input.limit),
      };
    },
    deriveHints:
      options.deriveHints ?? (async () => ({ keywords: ["VAT", "BTW"], people: ["Noel"] })),
    judge: async (_watch, row) => {
      judged.push(row.id);
      if (options.onJudge) {
        return await options.onJudge(row, advance);
      }
      return {
        verdict: options.verdicts?.[row.id] ?? "unrelated",
        reason: `verdict for ${row.id}`,
        eta: null,
      };
    },
    wake: async (input) => {
      options.onWake?.(input);
      woken.push(input.signalId);
      wakeInputs.push(input);
    },
    persist: async (file) => {
      saved = structuredClone(file);
    },
    now: () => nowMs,
    log: () => undefined,
  };
  const engine = new ConditionWatchEngine(deps, options.initial);
  return {
    engine,
    rows,
    judged,
    woken,
    wakeInputs,
    fetchCalls,
    saved: () => saved,
    advance,
    create: (
      threadId: ThreadId = THREAD,
      overrides: { condition?: string; threadTitle?: string } = {},
    ) =>
      engine.create({
        threadId,
        condition: overrides.condition ?? "We have any update on this VAT story",
        threadTitle: overrides.threadTitle ?? "Noel's Email on Double VAT",
        maxWaitUntil: new Date(nowMs + 7 * 24 * 3_600_000).toISOString(),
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
    expect(h.wakeInputs[0]?.observation.signalId).toBe(103);
    expect(h.wakeInputs[0]?.watch.held.map((item) => item.signalId)).toEqual([101]);
    const view = h.engine.get(THREAD);
    expect(view?.status).toBe("fired");
    expect(view?.held.map((item) => item.signalId)).toEqual([101]);
    expect(view?.fired?.signalId).toBe(103);
    expect(view?.wakeDeliveredAt).toBeTruthy();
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

  it("keeps pending_wake across failed wakes and retries on the next tick", async () => {
    let failWake = true;
    const h = harness({
      verdicts: { 101: "substantive", 102: "substantive" },
      onWake: () => {
        if (failWake) throw new Error("orchestrator busy");
      },
    });
    await h.create();
    h.rows.push(signal(101, { summary: "Re: VAT", body: "Resolved today." }));
    await h.engine.tick();

    expect(h.woken).toEqual([]);
    expect(h.engine.get(THREAD)?.status).toBe("pending_wake");
    expect(h.engine.get(THREAD)?.endedAt).toBeNull();
    expect(h.engine.get(THREAD)?.fired?.signalId).toBe(101);
    expect(h.engine.get(THREAD)?.lastError).toContain("will retry");
    expect(h.saved()?.watches[THREAD]?.status).toBe("pending_wake");

    // Partial/intermediate unsnooze event while pending_wake must not cancel the watch,
    // whereas ending the thread (delete/archive/settle) must cancel it.
    await h.engine.onThreadChanged({ threadId: THREAD, snoozedUntil: null, ended: false });
    expect(h.engine.get(THREAD)?.status).toBe("pending_wake");

    failWake = false;
    h.advance(60_000);
    await h.engine.tick();
    expect(h.woken).toEqual([101]);
    expect(h.engine.get(THREAD)?.status).toBe("fired");
    expect(h.engine.get(THREAD)?.lastError).toBeNull();
    expect(h.engine.get(THREAD)?.wakeDeliveredAt).toBe(new Date(START + 60_000).toISOString());

    // Verify ended: true cancels a pending_wake watch.
    failWake = true;
    const thread2 = ThreadId.make("thread-vat-2");
    await h.create(thread2);
    h.rows.push(signal(102, { summary: "Re: VAT 2", body: "Resolved." }));
    await h.engine.tick();
    expect(h.engine.get(thread2)?.status).toBe("pending_wake");
    await h.engine.onThreadChanged({ threadId: thread2, snoozedUntil: null, ended: true });
    expect(h.engine.get(thread2)?.status).toBe("cancelled");
  });

  it("reconciles persisted active and pending_wake watches on boot", async () => {
    const future = new Date(START + 5 * 24 * 3_600_000).toISOString();
    const nearExpiry = new Date(START + 30_000).toISOString();
    const extended = new Date(START + 9 * 24 * 3_600_000).toISOString();
    const mkStored = (
      id: string,
      overrides: Partial<ConditionWatchStoreFile["watches"][string]>,
    ) => ({
      threadId: ThreadId.make(id),
      condition: "Any update",
      threadTitle: `Thread ${id}`,
      sources: ["email"] as const,
      judge: "standard" as const,
      hints: { keywords: ["VAT"], people: [] },
      createdAt: new Date(START - 3_600_000).toISOString(),
      maxWaitUntil: future,
      status: "active" as const,
      endedAt: null,
      lastCheckedAt: null,
      afterSignalId: 100,
      held: [],
      fired: null,
      lastError: null,
      judgeCallTimes: [],
      ...overrides,
    });
    const initial: ConditionWatchStoreFile = {
      version: 1,
      watches: {
        "t-deleted": mkStored("t-deleted", {}),
        "t-ended": mkStored("t-ended", {}),
        "t-unsnoozed": mkStored("t-unsnoozed", {}),
        "t-expired": mkStored("t-expired", { maxWaitUntil: nearExpiry }),
        "t-extended": mkStored("t-extended", {}),
        "t-pending": mkStored("t-pending", {
          status: "pending_wake",
          fired: {
            signalId: 99,
            source: "email",
            occurredAt: new Date(START - 60_000).toISOString(),
            summary: "VAT credit",
            excerpt: "Credit note",
            verdict: "substantive",
            reason: "Issued",
            eta: null,
            judgedAt: new Date(START - 60_000).toISOString(),
          },
        }),
      },
    };
    const h = harness({ initial });
    await h.engine.reconcile(async (threadId) => {
      switch (threadId) {
        case "t-deleted":
          return { exists: false, snoozedUntil: null, ended: true };
        case "t-ended":
          return { exists: true, snoozedUntil: future, ended: true };
        case "t-unsnoozed":
          return { exists: true, snoozedUntil: null, ended: false };
        case "t-expired":
          return { exists: true, snoozedUntil: null, ended: false };
        case "t-extended":
          return { exists: true, snoozedUntil: extended, ended: false };
        case "t-pending":
          return { exists: true, snoozedUntil: null, ended: false };
        default:
          return { exists: false, snoozedUntil: null, ended: true };
      }
    });

    expect(h.engine.get(ThreadId.make("t-deleted"))?.status).toBe("cancelled");
    expect(h.engine.get(ThreadId.make("t-ended"))?.status).toBe("cancelled");
    expect(h.engine.get(ThreadId.make("t-unsnoozed"))?.status).toBe("cancelled");
    expect(h.engine.get(ThreadId.make("t-expired"))?.status).toBe("expired");
    expect(h.engine.get(ThreadId.make("t-extended"))?.maxWaitUntil).toBe(extended);
    expect(h.engine.get(ThreadId.make("t-pending"))?.status).toBe("pending_wake");

    await h.engine.tick();
    expect(h.woken).toContain(99);
    expect(h.engine.get(ThreadId.make("t-pending"))?.status).toBe("fired");
  });

  it("isolates per-watch cursors and does not skip unread rows on truncated batches", async () => {
    const threadA = ThreadId.make("thread-a");
    const threadB = ThreadId.make("thread-b");
    let truncateEmpty = false;
    const h = harness({
      verdicts: { 101: "substantive", 106: "substantive" },
      onFetch: (input) => {
        if (!truncateEmpty || input.afterId === null) return null;
        return { maxId: 120, rows: [], truncated: true };
      },
    });
    await h.create(threadA);
    h.rows.push(signal(105, { summary: "Noise 105" }));
    await h.create(threadB);
    h.rows.push(signal(101, { summary: "Re: VAT update A" }));
    h.rows.push(signal(106, { summary: "Re: VAT update B" }));

    await h.engine.tick();
    const afterIds = h.fetchCalls.map((call) => call.afterId).filter((id) => id !== null);
    expect(afterIds).toEqual([100, 105]);
    expect(h.engine.get(threadA)?.status).toBe("fired");
    expect(h.engine.get(threadB)?.status).toBe("fired");

    // Truncated empty batch must preserve afterId instead of jumping to maxId.
    const threadC = ThreadId.make("thread-c");
    await h.create(threadC); // maxId at create is 106
    truncateEmpty = true;
    await h.engine.tick();
    expect(h.saved()?.watches[threadC]?.afterSignalId).toBe(106);

    // Truncated non-empty batch advances only to last fetched row id.
    truncateEmpty = false;
    const h2 = harness({
      onFetch: (input) => {
        if (input.afterId === null) return { maxId: 100, rows: [] };
        if (input.afterId === 100) {
          return { maxId: 120, rows: [signal(101, { summary: "Noise" })], truncated: true };
        }
        return { maxId: 120, rows: [signal(115, { summary: "Re: VAT delayed row" })] };
      },
      verdicts: { 115: "substantive" },
    });
    await h2.create();
    await h2.engine.tick();
    expect(h2.saved()?.watches[THREAD]?.afterSignalId).toBe(101);
    expect(h2.woken).toEqual([]);
    await h2.engine.tick();
    expect(h2.woken).toEqual([115]);
  });

  it("does not burn hourly judge budget on failed judge calls", async () => {
    let failJudge = true;
    const h = harness({
      onJudge: async (row) => {
        if (failJudge) throw new Error("HTTP 429 rate limit exceeded");
        return { verdict: "unrelated", reason: `ok ${row.id}`, eta: null };
      },
    });
    await h.create();
    h.rows.push(signal(101, { summary: "Re: VAT 101" }));

    for (let i = 0; i < MAX_JUDGE_CALLS_PER_HOUR + 2; i += 1) {
      await h.engine.tick();
    }
    expect(h.engine.get(THREAD)?.lastError).toContain("Judge unavailable");

    failJudge = false;
    for (let id = 102; id < 101 + MAX_JUDGE_CALLS_PER_HOUR; id += 1) {
      h.rows.push(signal(id, { summary: `Re: VAT ${id}` }));
    }
    const judgedBeforeRecovery = h.judged.length;
    await h.engine.tick();
    expect(h.judged.length - judgedBeforeRecovery).toBe(MAX_JUDGE_CALLS_PER_HOUR);
  });

  it("distinguishes systemic judge errors from poison-row failures saved to failedCandidates", async () => {
    let mode: "systemic" | "poison" | "ok" = "systemic";
    const h = harness({
      onJudge: async (row) => {
        if (mode === "systemic") throw new Error("401 Unauthorized: please login");
        if (mode === "poison" && row.id === 101) throw new Error("Malformed JSON schema");
        return {
          verdict: row.id === 102 ? "substantive" : "unrelated",
          reason: `ok ${row.id}`,
          eta: null,
        };
      },
    });
    await h.create();
    h.rows.push(
      signal(101, { summary: "Re: VAT corrupt message", body: "Bad bytes" }),
      signal(102, { summary: "Re: VAT real reply", body: "Credit note issued." }),
    );

    await h.engine.tick();
    await h.engine.tick();
    expect(h.engine.get(THREAD)?.lastError).toContain("Judge unavailable");
    expect(h.saved()?.watches[THREAD]?.rowFailures).toEqual({});
    expect(h.engine.get(THREAD)?.failedCandidates ?? []).toEqual([]);

    mode = "poison";
    await h.engine.tick();
    expect(h.engine.get(THREAD)?.lastError).toContain(`attempt 1/${MAX_ROW_JUDGE_ATTEMPTS}`);
    expect(h.engine.get(THREAD)?.status).toBe("active");

    await h.engine.tick();
    expect(h.engine.get(THREAD)?.lastError).toContain(`attempt 2/${MAX_ROW_JUDGE_ATTEMPTS}`);

    // Third failure moves row 101 into failedCandidates, advances cursor, and judges row 102.
    await h.engine.tick();
    const view = h.engine.get(THREAD);
    expect(view?.failedCandidates).toHaveLength(1);
    expect(view?.failedCandidates?.[0]?.signalId).toBe(101);
    expect(view?.failedCandidates?.[0]?.attempts).toBe(MAX_ROW_JUDGE_ATTEMPTS);
    expect(view?.failedCandidates?.[0]?.error).toContain("Malformed JSON schema");
    expect(view?.status).toBe("fired");
    expect(h.woken).toEqual([102]);
  });

  it("retries failed hint derivation after HINT_RETRY_INTERVAL_MS without locking fallback", async () => {
    let hintCalls = 0;
    let hints: WatchMatchHints | null = null;
    const h = harness({
      deriveHints: async () => {
        hintCalls += 1;
        if (hints === null) throw new Error("temporary hint timeout");
        return hints;
      },
      verdicts: { 101: "substantive" },
    });
    await h.create();
    await h.engine.tick();
    expect(hintCalls).toBe(1);
    expect(h.saved()?.watches[THREAD]?.hintsSource).toBe("fallback");

    // Within retry interval: does not hammer deriveHints.
    h.advance(5 * 60_000);
    await h.engine.tick();
    expect(hintCalls).toBe(1);

    // After retry interval: upgrades to model hints and catches keyword-matched signal.
    hints = { keywords: ["CustomToken"], people: [] };
    h.advance(HINT_RETRY_INTERVAL_MS);
    h.rows.push(signal(101, { summary: "CustomToken settlement", body: "All cleared." }));
    await h.engine.tick();
    expect(hintCalls).toBe(2);
    expect(h.saved()?.watches[THREAD]?.hintsSource).toBe("model");
    expect(h.woken).toEqual([101]);
  });

  it("expires instead of waking when maxWaitUntil elapses during judge execution", async () => {
    const h = harness({
      onJudge: async (row, advance) => {
        advance(7 * 24 * 3_600_000);
        return { verdict: "substantive", reason: `late ${row.id}`, eta: null };
      },
    });
    await h.create();
    h.rows.push(signal(101, { summary: "Re: VAT", body: "Late arrival." }));
    await h.engine.tick();
    expect(h.judged).toEqual([101]);
    expect(h.woken).toEqual([]);
    expect(h.engine.get(THREAD)?.status).toBe("expired");
  });
});
