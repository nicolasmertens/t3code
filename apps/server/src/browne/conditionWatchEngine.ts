// @effect-diagnostics globalDate:off - plain async engine; the service supplies the clock.
import type {
  ConditionWatchAction,
  ConditionWatchObservation,
  ConditionWatchSource,
  ConditionWatchStatus,
  ConditionWatchView,
  ThreadId,
} from "@t3tools/contracts";
import {
  DEFAULT_WATCH_SOURCES,
  dedupeSignals,
  fallbackMatchHints,
  prefilterSignal,
  signalExcerpt,
  watchNeedsFrontierJudge,
  type WatchJudgement,
  type WatchMatchHints,
  type WatchSignal,
} from "@browne/core/conditionWatch";

/** Held observations kept per watch; the oldest drop off. */
const MAX_HELD = 20;
/** Judge calls per watch per rolling hour. Rows over the cap wait for the next tick. */
export const MAX_JUDGE_CALLS_PER_HOUR = 6;
const FETCH_LIMIT = 2000;
const HOUR_MS = 3_600_000;
/** Ended watches stay readable this long so the woken thread can show what woke it. */
const ENDED_RETENTION_MS = 14 * 24 * HOUR_MS;

export interface StoredWatch {
  readonly threadId: ThreadId;
  readonly condition: string;
  readonly threadTitle: string;
  /** What the thread already knows, captured when the watch starts. */
  readonly threadContext?: string;
  readonly sources: ReadonlyArray<ConditionWatchSource>;
  readonly judge: "frontier" | "standard";
  hints: WatchMatchHints | null;
  readonly createdAt: string;
  maxWaitUntil: string;
  status: ConditionWatchStatus;
  endedAt: string | null;
  lastCheckedAt: string | null;
  /** Rows up to this signal id have been considered. */
  afterSignalId: number;
  held: Array<ConditionWatchObservation>;
  fired: ConditionWatchObservation | null;
  lastError: string | null;
  judgeCallTimes: Array<number>;
  readonly action?: ConditionWatchAction;
  readonly onMatchPrompt?: string | null;
  readonly onTimeoutPrompt?: string | null;
  readonly wakeOnCompletion?: boolean;
}

export interface ConditionWatchAutopilotTrigger {
  readonly watch: ConditionWatchView;
  readonly trigger: "match" | "timeout";
  readonly observation: ConditionWatchObservation | null;
  readonly held: ReadonlyArray<ConditionWatchObservation>;
}

export interface ConditionWatchStoreFile {
  readonly version: 1;
  readonly watches: Record<string, StoredWatch>;
}

export interface ConditionWatchDeps {
  readonly fetchSignals: (input: {
    readonly afterId: number | null;
    readonly sources: ReadonlyArray<string>;
    readonly limit: number;
  }) => Promise<{ readonly maxId: number; readonly rows: ReadonlyArray<WatchSignal> }>;
  readonly deriveHints: (watch: StoredWatch) => Promise<WatchMatchHints | null>;
  readonly judge: (watch: StoredWatch, row: WatchSignal) => Promise<WatchJudgement>;
  /** Unsnooze and mark the thread unread. */
  readonly wake: (threadId: ThreadId, signalId: number) => Promise<void>;
  /** Dispatch an autopilot turn when an `action: "run_agent"` watch matches or times out. */
  readonly onAutopilotTrigger?: (input: ConditionWatchAutopilotTrigger) => Promise<void>;
  readonly persist: (file: ConditionWatchStoreFile) => Promise<void>;
  readonly now: () => number;
  readonly log: (message: string, detail: Record<string, unknown>) => void;
}

function toView(watch: StoredWatch): ConditionWatchView {
  return {
    threadId: watch.threadId,
    condition: watch.condition,
    sources: watch.sources,
    status: watch.status,
    judge: watch.judge,
    createdAt: watch.createdAt,
    maxWaitUntil: watch.maxWaitUntil,
    lastCheckedAt: watch.lastCheckedAt,
    endedAt: watch.endedAt,
    held: watch.held,
    fired: watch.fired,
    lastError: watch.lastError,
    ...(watch.action === undefined ? {} : { action: watch.action }),
    ...(watch.onMatchPrompt === undefined ? {} : { onMatchPrompt: watch.onMatchPrompt }),
    ...(watch.onTimeoutPrompt === undefined ? {} : { onTimeoutPrompt: watch.onTimeoutPrompt }),
    ...(watch.wakeOnCompletion === undefined ? {} : { wakeOnCompletion: watch.wakeOnCompletion }),
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function observation(
  row: WatchSignal,
  judgement: WatchJudgement,
  nowMs: number,
): ConditionWatchObservation {
  return {
    signalId: row.id,
    source: row.source,
    occurredAt: row.occurredAt === null ? null : iso(row.occurredAt),
    summary: row.summary.slice(0, 300),
    excerpt: signalExcerpt(row),
    verdict: judgement.verdict,
    reason: judgement.reason,
    eta: judgement.eta,
    judgedAt: iso(nowMs),
  };
}

export class ConditionWatchEngine {
  private readonly watches = new Map<string, StoredWatch>();
  private ticking: Promise<void> | null = null;
  private readonly deps: ConditionWatchDeps;

  constructor(deps: ConditionWatchDeps, initial?: ConditionWatchStoreFile | null) {
    this.deps = deps;
    for (const watch of Object.values(initial?.watches ?? {})) {
      this.watches.set(watch.threadId, watch);
    }
  }

  get(threadId: ThreadId): ConditionWatchView | null {
    const watch = this.watches.get(threadId);
    return watch ? toView(watch) : null;
  }

  list(): ReadonlyArray<ConditionWatchView> {
    return [...this.watches.values()].map(toView);
  }

  async create(input: {
    readonly threadId: ThreadId;
    readonly condition: string;
    readonly threadTitle: string;
    readonly threadContext?: string | undefined;
    readonly sources?: ReadonlyArray<ConditionWatchSource> | undefined;
    readonly maxWaitUntil: string;
    readonly action?: ConditionWatchAction | undefined;
    readonly onMatchPrompt?: string | null | undefined;
    readonly onTimeoutPrompt?: string | null | undefined;
    readonly wakeOnCompletion?: boolean | undefined;
  }): Promise<ConditionWatchView> {
    const nowMs = this.deps.now();
    const maxWaitMs = Date.parse(input.maxWaitUntil);
    if (!Number.isFinite(maxWaitMs) || maxWaitMs <= nowMs) {
      throw new Error("The max wait must be in the future.");
    }
    const sources =
      input.sources && input.sources.length > 0
        ? [...new Set(input.sources)]
        : [...DEFAULT_WATCH_SOURCES];
    const onMatchPrompt =
      typeof input.onMatchPrompt === "string" && input.onMatchPrompt.trim().length > 0
        ? input.onMatchPrompt.trim()
        : null;
    const onTimeoutPrompt =
      typeof input.onTimeoutPrompt === "string" && input.onTimeoutPrompt.trim().length > 0
        ? input.onTimeoutPrompt.trim()
        : null;
    const action: ConditionWatchAction | undefined =
      input.action ??
      (onMatchPrompt !== null || onTimeoutPrompt !== null ? "run_agent" : undefined);
    // Start from the newest signal so a new watch never wakes on history.
    const { maxId } = await this.deps.fetchSignals({ afterId: null, sources: [], limit: 1 });
    const watch: StoredWatch = {
      threadId: input.threadId,
      condition: input.condition.trim(),
      threadTitle: input.threadTitle,
      threadContext: (input.threadContext ?? "").slice(0, 4000),
      sources,
      judge: watchNeedsFrontierJudge({
        condition: input.condition,
        threadTitle: input.threadTitle,
        sources,
      })
        ? "frontier"
        : "standard",
      hints: null,
      createdAt: iso(nowMs),
      maxWaitUntil: iso(maxWaitMs),
      status: "active",
      endedAt: null,
      lastCheckedAt: null,
      afterSignalId: maxId,
      held: [],
      fired: null,
      lastError: null,
      judgeCallTimes: [],
      ...(action === undefined ? {} : { action }),
      ...(onMatchPrompt !== null ? { onMatchPrompt } : {}),
      ...(onTimeoutPrompt !== null ? { onTimeoutPrompt } : {}),
      ...(input.wakeOnCompletion ? { wakeOnCompletion: true } : {}),
    };
    this.watches.set(watch.threadId, watch);
    await this.save();
    return toView(watch);
  }

  async cancel(threadId: ThreadId): Promise<ConditionWatchView | null> {
    const watch = this.watches.get(threadId);
    if (!watch) return null;
    if (watch.status === "active") this.end(watch, "cancelled");
    await this.save();
    return toView(watch);
  }

  /**
   * The thread changed. A watch follows its thread's snooze: a new wake time moves the max wait,
   * and anything that ends the snooze (other than the watch firing) ends the watch.
   */
  async onThreadChanged(input: {
    readonly threadId: ThreadId;
    readonly snoozedUntil: string | null;
    readonly ended: boolean;
  }): Promise<void> {
    const watch = this.watches.get(input.threadId);
    if (!watch || watch.status !== "active") return;
    const nowMs = this.deps.now();
    if (input.ended) {
      this.end(watch, "cancelled");
    } else if (input.snoozedUntil !== null) {
      const untilMs = Date.parse(input.snoozedUntil);
      if (Number.isFinite(untilMs) && untilMs > nowMs) watch.maxWaitUntil = iso(untilMs);
    } else {
      // The snooze ended by itself at its time, or the user woke the thread.
      this.end(watch, nowMs >= Date.parse(watch.maxWaitUntil) - 60_000 ? "expired" : "cancelled");
    }
    await this.save();
  }

  /** One pass over new signals. Overlapping calls share the running pass. */
  tick(): Promise<void> {
    if (this.ticking) return this.ticking;
    this.ticking = this.runTick().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  private end(watch: StoredWatch, status: Exclude<ConditionWatchStatus, "active">): void {
    watch.status = status;
    watch.endedAt = iso(this.deps.now());
  }

  private async save(): Promise<void> {
    const nowMs = this.deps.now();
    for (const [threadId, watch] of this.watches) {
      if (watch.endedAt !== null && nowMs - Date.parse(watch.endedAt) > ENDED_RETENTION_MS) {
        this.watches.delete(threadId);
      }
    }
    await this.deps.persist({ version: 1, watches: Object.fromEntries(this.watches) });
  }

  private async runTick(): Promise<void> {
    const startMs = this.deps.now();
    const expiredAutopilot: Array<{
      readonly stored: StoredWatch;
      readonly view: ConditionWatchView;
      readonly held: ReadonlyArray<ConditionWatchObservation>;
    }> = [];
    for (const watch of this.watches.values()) {
      if (watch.status === "active" && startMs >= Date.parse(watch.maxWaitUntil)) {
        this.end(watch, "expired");
        if ((watch.action ?? "wake_user") === "run_agent" && watch.onTimeoutPrompt) {
          expiredAutopilot.push({
            stored: watch,
            view: toView(watch),
            held: [...watch.held],
          });
        }
      }
    }
    const active = [...this.watches.values()].filter((watch) => watch.status === "active");
    if (active.length === 0) {
      await this.save();
      for (const item of expiredAutopilot) {
        await this.dispatchTimeoutAutopilot(item.stored, item.view, item.held);
      }
      return;
    }

    for (const watch of active) {
      if (watch.hints !== null) continue;
      watch.hints = await this.deps.deriveHints(watch).catch((cause: unknown) => {
        this.deps.log("condition-watch.hints-failed", { threadId: watch.threadId, cause });
        return null;
      });
      watch.hints ??= fallbackMatchHints(watch.condition, watch.threadTitle);
    }

    const afterId = Math.min(...active.map((watch) => watch.afterSignalId));
    const sources = [...new Set(active.flatMap((watch) => watch.sources))];
    let batch: Awaited<ReturnType<ConditionWatchDeps["fetchSignals"]>>;
    try {
      batch = await this.deps.fetchSignals({ afterId, sources, limit: FETCH_LIMIT });
    } catch (cause) {
      const message = `Could not read the fleet signal store: ${String(cause).slice(0, 200)}`;
      for (const watch of active) watch.lastError = message;
      await this.save();
      return;
    }
    const lastFetchedId = batch.rows.at(-1)?.id ?? batch.maxId;
    // A full page means more rows wait; only go as far as what was read.
    const readThrough = batch.rows.length >= FETCH_LIMIT ? lastFetchedId : batch.maxId;

    for (const watch of active) {
      await this.processWatch(watch, batch.rows, readThrough);
    }
    await this.save();
    for (const item of expiredAutopilot) {
      await this.dispatchTimeoutAutopilot(item.stored, item.view, item.held);
    }
  }

  private async dispatchTimeoutAutopilot(
    watch: StoredWatch,
    view: ConditionWatchView,
    held: ReadonlyArray<ConditionWatchObservation>,
  ): Promise<void> {
    if (!this.deps.onAutopilotTrigger) return;
    await this.deps
      .onAutopilotTrigger({
        watch: view,
        trigger: "timeout",
        observation: null,
        held,
      })
      .catch(async (cause: unknown) => {
        watch.lastError = `Expired, and autopilot dispatch failed: ${String(cause).slice(0, 200)}`;
        await this.save();
        await this.deps.wake(watch.threadId, 0).catch(() => undefined);
      });
  }

  private async processWatch(
    watch: StoredWatch,
    rows: ReadonlyArray<WatchSignal>,
    readThrough: number,
  ): Promise<void> {
    const hints = watch.hints ?? fallbackMatchHints(watch.condition, watch.threadTitle);
    const definition = {
      condition: watch.condition,
      threadTitle: watch.threadTitle,
      sources: watch.sources,
      hints,
    };
    const candidates = dedupeSignals(
      rows.filter((row) => row.id > watch.afterSignalId && prefilterSignal(definition, row)),
    );
    watch.lastError = null;
    for (const row of candidates) {
      if (watch.status !== "active") return;
      const nowMs = this.deps.now();
      watch.judgeCallTimes = watch.judgeCallTimes.filter((at) => nowMs - at < HOUR_MS);
      if (watch.judgeCallTimes.length >= MAX_JUDGE_CALLS_PER_HOUR) {
        // Resume at this row next tick.
        watch.afterSignalId = Math.max(watch.afterSignalId, row.id - 1);
        watch.lastCheckedAt = new Date(nowMs).toISOString();
        return;
      }
      watch.judgeCallTimes.push(nowMs);
      let judgement: WatchJudgement;
      try {
        judgement = await this.deps.judge(watch, row);
      } catch (cause) {
        watch.lastError = `Judge failed: ${String(cause).slice(0, 200)}`;
        watch.afterSignalId = Math.max(watch.afterSignalId, row.id - 1);
        watch.lastCheckedAt = new Date(this.deps.now()).toISOString();
        return;
      }
      // The user may have cancelled or woken the thread while the judge ran.
      if (watch.status !== "active" || this.watches.get(watch.threadId) !== watch) return;
      const seen = observation(row, judgement, this.deps.now());
      watch.afterSignalId = Math.max(watch.afterSignalId, row.id);
      if (judgement.verdict === "holding") {
        watch.held = [...watch.held, seen].slice(-MAX_HELD);
      } else if (judgement.verdict === "substantive") {
        watch.fired = seen;
        this.end(watch, "fired");
        await this.save();
        if ((watch.action ?? "wake_user") === "run_agent" && this.deps.onAutopilotTrigger) {
          await this.deps
            .onAutopilotTrigger({
              watch: toView(watch),
              trigger: "match",
              observation: seen,
              held: [...watch.held],
            })
            .catch(async (cause: unknown) => {
              watch.lastError = `Matched, but autopilot dispatch failed: ${String(cause).slice(0, 200)}`;
              await this.save();
              await this.deps.wake(watch.threadId, row.id).catch(() => undefined);
            });
        } else {
          await this.deps.wake(watch.threadId, row.id).catch((cause: unknown) => {
            watch.lastError = `Matched, but waking the thread failed: ${String(cause).slice(0, 200)}`;
          });
        }
        return;
      }
    }
    watch.afterSignalId = Math.max(watch.afterSignalId, readThrough);
    watch.lastCheckedAt = new Date(this.deps.now()).toISOString();
  }
}
