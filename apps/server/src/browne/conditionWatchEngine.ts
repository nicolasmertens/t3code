// @effect-diagnostics globalDate:off - plain async engine; the service supplies the clock.
import type {
  ConditionWatchFailedCandidate,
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
/** Failed candidate evaluations retained for user review. */
const MAX_FAILED_CANDIDATES = 10;
/** Judge calls per watch per rolling hour. Rows over the cap wait for the next tick. */
export const MAX_JUDGE_CALLS_PER_HOUR = 6;
/** Per-row non-systemic evaluation attempts before saving to failedCandidates and advancing. */
export const MAX_ROW_JUDGE_ATTEMPTS = 3;
/** Minimum delay before retrying failed/empty LLM hint derivation. */
export const HINT_RETRY_INTERVAL_MS = 15 * 60_000;
const FETCH_LIMIT = 2000;
const HOUR_MS = 3_600_000;
/** Ended watches stay readable this long so the woken thread can show what woke it. */
const ENDED_RETENTION_MS = 14 * 24 * HOUR_MS;

const SYSTEMIC_JUDGE_ERROR_PATTERN =
  /\b(?:401|403|429)\b|unauthorized|unauthenticated|auth(?:entication)?\s*(?:expired|failed|invalid|required)|not logged in|please(?:\s+\w+){0,3}\s+login|rate[\s_-]*limit|usage[\s_-]*limit|quota|enoent|spawn\s+claude/i;

function isSystemicJudgeError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return SYSTEMIC_JUDGE_ERROR_PATTERN.test(message);
}

export interface StoredWatch {
  readonly threadId: ThreadId;
  readonly condition: string;
  readonly threadTitle: string;
  /** What the thread already knows, captured when the watch starts. */
  readonly threadContext?: string;
  readonly sources: ReadonlyArray<ConditionWatchSource>;
  readonly judge: "frontier" | "standard";
  hints: WatchMatchHints | null;
  hintsSource?: "model" | "fallback";
  lastHintAttemptAt?: number | null;
  readonly createdAt: string;
  maxWaitUntil: string;
  status: ConditionWatchStatus;
  endedAt: string | null;
  wakeDeliveredAt?: string | null;
  lastCheckedAt: string | null;
  /** Rows up to this signal id have been considered. */
  afterSignalId: number;
  held: Array<ConditionWatchObservation>;
  fired: ConditionWatchObservation | null;
  lastError: string | null;
  judgeCallTimes: Array<number>;
  rowFailures?: Record<string, number>;
  failedCandidates?: Array<ConditionWatchFailedCandidate>;
}

export interface ConditionWatchStoreFile {
  readonly version: 1;
  readonly watches: Record<string, StoredWatch>;
}

export interface ConditionWatchWakeInput {
  readonly threadId: ThreadId;
  readonly signalId: number;
  readonly watch: ConditionWatchView;
  readonly observation: ConditionWatchObservation;
}

export interface ConditionWatchThreadState {
  readonly exists: boolean;
  readonly snoozedUntil: string | null;
  readonly ended: boolean;
}

export interface ConditionWatchDeps {
  readonly fetchSignals: (input: {
    readonly afterId: number | null;
    readonly sources: ReadonlyArray<string>;
    readonly limit: number;
  }) => Promise<{
    readonly maxId: number;
    readonly rows: ReadonlyArray<WatchSignal>;
    readonly truncated?: boolean;
  }>;
  readonly deriveHints: (watch: StoredWatch) => Promise<WatchMatchHints | null>;
  readonly judge: (watch: StoredWatch, row: WatchSignal) => Promise<WatchJudgement>;
  /** Deliver the wake notice and unsnooze/mark unread; throw on failure so the engine retries. */
  readonly wake: (input: ConditionWatchWakeInput) => Promise<void>;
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
    ...(watch.wakeDeliveredAt === undefined ? {} : { wakeDeliveredAt: watch.wakeDeliveredAt }),
    ...(watch.failedCandidates && watch.failedCandidates.length > 0
      ? { failedCandidates: watch.failedCandidates }
      : {}),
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

function failedCandidate(
  row: WatchSignal,
  error: string,
  attempts: number,
  nowMs: number,
): ConditionWatchFailedCandidate {
  return {
    signalId: row.id,
    source: row.source,
    occurredAt: row.occurredAt === null ? null : iso(row.occurredAt),
    summary: row.summary.slice(0, 300),
    excerpt: signalExcerpt(row),
    error,
    attempts,
    failedAt: iso(nowMs),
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
    // Start from the newest signal so a new watch never wakes on history.
    const { maxId } = await this.deps.fetchSignals({ afterId: null, sources: [], limit: 1 });
    const threadContext = (input.threadContext ?? "").slice(0, 4000);
    const watch: StoredWatch = {
      threadId: input.threadId,
      condition: input.condition.trim(),
      threadTitle: input.threadTitle,
      threadContext,
      sources,
      judge: watchNeedsFrontierJudge({
        condition: input.condition,
        threadTitle: input.threadTitle,
        threadContext,
        sources,
      })
        ? "frontier"
        : "standard",
      hints: null,
      lastHintAttemptAt: null,
      createdAt: iso(nowMs),
      maxWaitUntil: iso(maxWaitMs),
      status: "active",
      endedAt: null,
      wakeDeliveredAt: null,
      lastCheckedAt: null,
      afterSignalId: maxId,
      held: [],
      fired: null,
      lastError: null,
      judgeCallTimes: [],
      rowFailures: {},
      failedCandidates: [],
    };
    this.watches.set(watch.threadId, watch);
    await this.save();
    return toView(watch);
  }

  async cancel(threadId: ThreadId): Promise<ConditionWatchView | null> {
    const watch = this.watches.get(threadId);
    if (!watch) return null;
    if (watch.status === "active" || watch.status === "pending_wake") {
      this.end(watch, "cancelled");
    }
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
    if (!watch || (watch.status !== "active" && watch.status !== "pending_wake")) return;
    const nowMs = this.deps.now();
    if (input.ended) {
      this.end(watch, "cancelled");
      await this.save();
      return;
    }
    if (watch.status === "pending_wake") {
      // Keep pending_wake until the transcript notice and unsnooze are confirmed delivered.
      return;
    }
    if (input.snoozedUntil !== null) {
      const untilMs = Date.parse(input.snoozedUntil);
      if (Number.isFinite(untilMs) && untilMs > nowMs) watch.maxWaitUntil = iso(untilMs);
    } else {
      // The snooze ended by itself at its time, or the user woke the thread.
      this.end(watch, nowMs >= Date.parse(watch.maxWaitUntil) - 60_000 ? "expired" : "cancelled");
    }
    await this.save();
  }

  /** Reconciles persisted active and pending-wake watches against current thread state on startup. */
  async reconcile(
    lookup: (threadId: ThreadId) => Promise<ConditionWatchThreadState>,
  ): Promise<void> {
    let changed = false;
    const nowMs = this.deps.now();
    for (const watch of this.watches.values()) {
      if (watch.status !== "active" && watch.status !== "pending_wake") continue;
      const state = await lookup(watch.threadId);
      if (!state.exists || state.ended) {
        this.end(watch, "cancelled");
        changed = true;
        continue;
      }
      if (watch.status !== "active") continue;
      if (state.snoozedUntil === null) {
        this.end(watch, nowMs >= Date.parse(watch.maxWaitUntil) - 60_000 ? "expired" : "cancelled");
        changed = true;
        continue;
      }
      const untilMs = Date.parse(state.snoozedUntil);
      if (Number.isFinite(untilMs) && untilMs > nowMs) {
        const synced = iso(untilMs);
        if (watch.maxWaitUntil !== synced) {
          watch.maxWaitUntil = synced;
          changed = true;
        }
      }
    }
    if (changed) {
      await this.save();
    }
  }

  /** One pass over new signals. Overlapping calls share the running pass. */
  tick(): Promise<void> {
    if (this.ticking) return this.ticking;
    this.ticking = this.runTick().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  private end(
    watch: StoredWatch,
    status: Exclude<ConditionWatchStatus, "active" | "pending_wake">,
  ): void {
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

  private async deliverWake(watch: StoredWatch): Promise<void> {
    if (watch.status !== "pending_wake" || watch.fired === null) return;
    try {
      await this.deps.wake({
        threadId: watch.threadId,
        signalId: watch.fired.signalId,
        watch: toView(watch),
        observation: watch.fired,
      });
      if (watch.status !== "pending_wake" || this.watches.get(watch.threadId) !== watch) return;
      const deliveredIso = iso(this.deps.now());
      watch.status = "fired";
      watch.endedAt = deliveredIso;
      watch.wakeDeliveredAt = deliveredIso;
      watch.lastError = null;
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      watch.lastError = `Matched, but waking the thread failed (will retry): ${detail.slice(0, 200)}`;
    }
    await this.save();
  }

  private async runTick(): Promise<void> {
    const pendingWakes = [...this.watches.values()].filter(
      (watch) => watch.status === "pending_wake",
    );
    for (const watch of pendingWakes) {
      if (watch.fired === null) {
        this.end(watch, "cancelled");
        await this.save();
      } else {
        await this.deliverWake(watch);
      }
    }

    const startMs = this.deps.now();
    for (const watch of this.watches.values()) {
      if (watch.status === "active" && startMs >= Date.parse(watch.maxWaitUntil)) {
        this.end(watch, "expired");
      }
    }
    const active = [...this.watches.values()].filter((watch) => watch.status === "active");
    if (active.length === 0) {
      await this.save();
      return;
    }

    for (const watch of active) {
      const hintsSource = watch.hintsSource ?? (watch.hints !== null ? "model" : undefined);
      const needsHintAttempt = watch.hints === null || hintsSource === "fallback";
      if (!needsHintAttempt) continue;
      if (
        watch.lastHintAttemptAt != null &&
        startMs - watch.lastHintAttemptAt < HINT_RETRY_INTERVAL_MS
      ) {
        continue;
      }
      watch.lastHintAttemptAt = startMs;
      const derived = await this.deps.deriveHints(watch).catch((cause: unknown) => {
        this.deps.log("condition-watch.hints-failed", { threadId: watch.threadId, cause });
        return null;
      });
      if (derived !== null) {
        watch.hints = derived;
        watch.hintsSource = "model";
      } else {
        watch.hints = null;
        watch.hintsSource = "fallback";
      }
    }

    const cursorGroups = new Map<number, Array<StoredWatch>>();
    for (const watch of active) {
      const existingGroup = cursorGroups.get(watch.afterSignalId);
      if (existingGroup) {
        existingGroup.push(watch);
      } else {
        cursorGroups.set(watch.afterSignalId, [watch]);
      }
    }

    for (const [afterId, groupWatches] of cursorGroups) {
      const groupSources = [...new Set(groupWatches.flatMap((watch) => watch.sources))];
      let batch: Awaited<ReturnType<ConditionWatchDeps["fetchSignals"]>>;
      try {
        batch = await this.deps.fetchSignals({
          afterId,
          sources: groupSources,
          limit: FETCH_LIMIT,
        });
      } catch (cause) {
        const message = `Could not read the fleet signal store: ${String(cause).slice(0, 200)}`;
        for (const watch of groupWatches) {
          watch.lastError = message;
        }
        continue;
      }
      const lastFetchedId = batch.rows.at(-1)?.id ?? afterId;
      // A full or byte-bounded page means more rows may wait; only advance as far as read.
      const readThrough =
        batch.truncated === true || batch.rows.length >= FETCH_LIMIT ? lastFetchedId : batch.maxId;

      for (const watch of groupWatches) {
        await this.processWatch(watch, batch.rows, readThrough);
      }
    }
    await this.save();
  }

  private async processWatch(
    watch: StoredWatch,
    rows: ReadonlyArray<WatchSignal>,
    readThrough: number,
  ): Promise<void> {
    if (watch.status !== "active") return;
    const hints =
      watch.hints ??
      fallbackMatchHints(watch.condition, watch.threadTitle, watch.threadContext ?? "");
    const definition = {
      condition: watch.condition,
      threadTitle: watch.threadTitle,
      sources: watch.sources,
      hints,
    };
    const candidates = dedupeSignals(
      rows.filter((row) => row.id > watch.afterSignalId && prefilterSignal(definition, row)),
    );
    let stickyError: string | null = null;
    for (const row of candidates) {
      if (watch.status !== "active") return;
      const nowMs = this.deps.now();
      watch.judgeCallTimes = watch.judgeCallTimes.filter((at) => nowMs - at < HOUR_MS);
      if (watch.judgeCallTimes.length >= MAX_JUDGE_CALLS_PER_HOUR) {
        // Resume at this row next tick.
        watch.afterSignalId = Math.max(watch.afterSignalId, row.id - 1);
        watch.lastCheckedAt = iso(nowMs);
        watch.lastError = stickyError;
        return;
      }
      let judgement: WatchJudgement;
      try {
        judgement = await this.deps.judge(watch, row);
      } catch (cause) {
        const failMs = this.deps.now();
        const detail = (cause instanceof Error ? cause.message : String(cause)).slice(0, 200);
        watch.lastCheckedAt = iso(failMs);
        if (isSystemicJudgeError(cause)) {
          watch.lastError = `Judge unavailable: ${detail}`;
          watch.afterSignalId = Math.max(watch.afterSignalId, row.id - 1);
          return;
        }
        watch.rowFailures ??= {};
        const key = String(row.id);
        const attempts = (watch.rowFailures[key] ?? 0) + 1;
        if (attempts < MAX_ROW_JUDGE_ATTEMPTS) {
          watch.rowFailures[key] = attempts;
          watch.lastError = `Judge failed (attempt ${attempts}/${MAX_ROW_JUDGE_ATTEMPTS}): ${detail}`;
          watch.afterSignalId = Math.max(watch.afterSignalId, row.id - 1);
          return;
        }
        delete watch.rowFailures[key];
        watch.failedCandidates = [
          ...(watch.failedCandidates ?? []),
          failedCandidate(row, detail, attempts, failMs),
        ].slice(-MAX_FAILED_CANDIDATES);
        watch.afterSignalId = Math.max(watch.afterSignalId, row.id);
        stickyError = "Unable to evaluate an update (saved for review).";
        watch.lastError = stickyError;
        continue;
      }
      watch.judgeCallTimes.push(this.deps.now());
      if (watch.rowFailures) {
        delete watch.rowFailures[String(row.id)];
      }
      // The user may have cancelled or woken the thread while the judge ran.
      if (watch.status !== "active" || this.watches.get(watch.threadId) !== watch) return;
      const judgedMs = this.deps.now();
      if (judgedMs >= Date.parse(watch.maxWaitUntil)) {
        this.end(watch, "expired");
        return;
      }
      const seen = observation(row, judgement, judgedMs);
      watch.afterSignalId = Math.max(watch.afterSignalId, row.id);
      if (judgement.verdict === "holding") {
        watch.held = [...watch.held, seen].slice(-MAX_HELD);
      } else if (judgement.verdict === "substantive") {
        watch.fired = seen;
        watch.status = "pending_wake";
        watch.endedAt = null;
        watch.lastError = null;
        watch.lastCheckedAt = iso(judgedMs);
        await this.save();
        await this.deliverWake(watch);
        return;
      }
    }
    watch.afterSignalId = Math.max(watch.afterSignalId, readThrough);
    if (watch.rowFailures) {
      for (const id of Object.keys(watch.rowFailures)) {
        if (Number(id) <= watch.afterSignalId) {
          delete watch.rowFailures[id];
        }
      }
    }
    watch.lastCheckedAt = iso(this.deps.now());
    watch.lastError = stickyError;
  }
}
