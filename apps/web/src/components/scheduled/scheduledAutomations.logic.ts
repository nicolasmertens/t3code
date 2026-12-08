import type {
  EnvironmentId,
  ProjectId,
  ScheduledActivityEntry,
  ScheduledActivityRunStatus,
  ScheduledActivityTriggerKind,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskSchedule,
  ScheduledTaskUpsertSchedule,
  ThreadId,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { msg } from "gt-react";

import { getActiveLocale, m, type MessageResolver } from "../../i18n/messages";
import { formatRelativeTime, formatTimeOfDay } from "../../timestampFormat";

const MINUTE_MS = 60_000;
const MAX_PROJECTED_PER_TASK = 96;
const RUN_DEDUPE_WINDOW_MS = 5 * MINUTE_MS;

export interface ZonedDateTimeParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  /** 0 = Sunday .. 6 = Saturday */
  readonly weekday: number;
}

const zonedFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = zonedFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    });
    zonedFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

const WEEKDAY_SHORT_TO_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getZonedParts(epochMs: number, timeZone: string): ZonedDateTimeParts {
  const parts = getZonedFormatter(timeZone).formatToParts(new Date(epochMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
    else if (part.type === "weekday") weekday = WEEKDAY_SHORT_TO_INDEX[part.value] ?? 0;
  }
  return { year, month, day, hour, minute, second, weekday };
}

export function zonedDayKey(epochMs: number, timeZone: string): string {
  const p = getZonedParts(epochMs, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function parseYmd(ymd: string): { year: number; month: number; day: number } {
  const [y, m, d] = ymd.split("-").map(Number);
  return { year: y ?? 1970, month: m ?? 1, day: d ?? 1 };
}

export function addDaysToYmd(ymd: string, deltaDays: number): string {
  const { year, month, day } = parseYmd(ymd);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

export function zonedWallTimeToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const targetUtcApprox = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  // Two-pass fixed-point adjustment handles DST spring-forward/fall-back accurately.
  let candidate = targetUtcApprox;
  for (let pass = 0; pass < 2; pass += 1) {
    const actual = getZonedParts(candidate, timeZone);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0,
    );
    candidate += targetUtcApprox - actualAsUtc;
  }
  return candidate;
}

function parseTimeOfDayMinutes(timeOfDay: string): { hour: number; minute: number } | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(timeOfDay.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function weekdayShort(day: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, 0, 7 + day)),
  );
}

export function formatCompactScheduleBadge(
  schedule: ScheduledTaskSchedule,
  timestampFormat: TimestampFormat,
  timeZone?: string,
  resolve: MessageResolver = m,
  locale: string = getActiveLocale(),
): string {
  if (schedule.type === "webhook") return resolve(msg("Webhook"));
  if (schedule.type === "interval") {
    const mins = Math.max(1, Math.round(schedule.everyMs / MINUTE_MS));
    if (mins % (24 * 60) === 0) {
      const days = mins / (24 * 60);
      return resolve(msg("Every {days}d", { days }));
    }
    if (mins % 60 === 0) {
      const hours = mins / 60;
      return resolve(msg("Every {hours}h", { hours }));
    }
    return resolve(msg("Every {minutes}m", { minutes: mins }));
  }
  if (schedule.type === "once") {
    const ms = Date.parse(schedule.runAt);
    if (!Number.isFinite(ms)) return resolve(msg("Once"));
    const zone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const day = new Intl.DateTimeFormat(locale, {
      weekday: "short",
      timeZone: zone,
    }).format(new Date(ms));
    const parts = getZonedParts(ms, zone);
    const time = formatTimeOfDay(
      `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`,
      timestampFormat,
    );
    return `${day} ${time}`;
  }
  const time = formatTimeOfDay(schedule.timeOfDay, timestampFormat);
  const weekdays = schedule.weekdays ?? [];
  if (weekdays.length === 0 || weekdays.length === 7) {
    return resolve(msg("Daily {time}", { time }));
  }
  if (weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5)) {
    return resolve(msg("Weekdays {time}", { time }));
  }
  const days = weekdays
    .filter((day) => day >= 0 && day <= 6)
    .map((day) => weekdayShort(day, locale))
    .join(", ");
  return `${days} ${time}`;
}

export function compareScheduledTasksSoonest(left: ScheduledTask, right: ScheduledTask): number {
  const leftRunning = left.lastRunStatus === "running" ? 0 : 1;
  const rightRunning = right.lastRunStatus === "running" ? 0 : 1;
  if (leftRunning !== rightRunning) return leftRunning - rightRunning;

  const leftNextParsed = left.nextRunAt ? Date.parse(left.nextRunAt) : Number.POSITIVE_INFINITY;
  const rightNextParsed = right.nextRunAt ? Date.parse(right.nextRunAt) : Number.POSITIVE_INFINITY;
  const leftNext = Number.isFinite(leftNextParsed) ? leftNextParsed : Number.POSITIVE_INFINITY;
  const rightNext = Number.isFinite(rightNextParsed) ? rightNextParsed : Number.POSITIVE_INFINITY;
  if (leftNext !== rightNext) return leftNext - rightNext;

  const leftLastParsed = left.lastRunAt ? Date.parse(left.lastRunAt) : Number.NEGATIVE_INFINITY;
  const rightLastParsed = right.lastRunAt ? Date.parse(right.lastRunAt) : Number.NEGATIVE_INFINITY;
  const leftLast = Number.isFinite(leftLastParsed) ? leftLastParsed : Number.NEGATIVE_INFINITY;
  const rightLast = Number.isFinite(rightLastParsed) ? rightLastParsed : Number.NEGATIVE_INFINITY;
  if (leftLast !== rightLast) return rightLast - leftLast;

  return left.title.localeCompare(right.title);
}

export interface ScheduledTaskRef {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly timeZone: string;
}

export type ScheduledTimelineStatus = ScheduledActivityRunStatus | "scheduled" | "paused";

export interface ScheduledTimelineItem {
  readonly id: string;
  readonly kind: "run" | "upcoming";
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTaskId;
  readonly taskTitle: string;
  readonly task: ScheduledTask | null;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId | null;
  readonly threadTitle: string | null;
  readonly runId: string | null;
  readonly startedAtMs: number;
  readonly completedAtMs: number | null;
  readonly durationMs: number | null;
  readonly status: ScheduledTimelineStatus;
  readonly triggerKind: ScheduledActivityTriggerKind;
  readonly provider: string | null;
  readonly model: string | null;
  readonly summary: string | null;
  readonly promptPreview: string | null;
  readonly error: string | null;
}

export function expandTaskOccurrenceMs(
  task: ScheduledTask,
  rangeStartMs: number,
  rangeEndMs: number,
  timeZone: string,
  nowMs: number,
): number[] {
  const results: number[] = [];
  if (task.schedule.type === "webhook") return results;

  if (task.schedule.type === "once") {
    const runAtMs = Date.parse(task.schedule.runAt);
    if (
      Number.isFinite(runAtMs) &&
      runAtMs >= rangeStartMs &&
      runAtMs <= rangeEndMs &&
      (runAtMs >= nowMs - MINUTE_MS || task.lastRunAt === null)
    ) {
      results.push(runAtMs);
    }
    return results;
  }

  if (task.schedule.type === "interval") {
    const stepMs = Math.max(task.schedule.everyMs, MINUTE_MS);
    let cursor = task.nextRunAt ? Date.parse(task.nextRunAt) : nowMs + stepMs;
    if (!Number.isFinite(cursor)) return results;
    if (cursor < Math.max(rangeStartMs, nowMs - MINUTE_MS)) {
      const jump = Math.ceil((Math.max(rangeStartMs, nowMs - MINUTE_MS) - cursor) / stepMs);
      cursor += jump * stepMs;
    }
    while (cursor <= rangeEndMs && results.length < MAX_PROJECTED_PER_TASK) {
      if (cursor >= rangeStartMs) results.push(cursor);
      cursor += stepMs;
    }
    return results;
  }

  const parsedTime = parseTimeOfDayMinutes(task.schedule.timeOfDay);
  if (!parsedTime) return results;
  const weekdays =
    task.schedule.weekdays && task.schedule.weekdays.length > 0
      ? new Set(task.schedule.weekdays)
      : null;

  const minMs = Math.max(rangeStartMs, nowMs - MINUTE_MS);
  const startYmd = addDaysToYmd(zonedDayKey(minMs, timeZone), -1);
  const endYmd = addDaysToYmd(zonedDayKey(rangeEndMs, timeZone), 1);

  let currentYmd = startYmd;
  let guard = 0;
  while (currentYmd <= endYmd && results.length < MAX_PROJECTED_PER_TASK && guard < 400) {
    guard += 1;
    const { year, month, day } = parseYmd(currentYmd);
    const epochMs = zonedWallTimeToEpochMs(
      year,
      month,
      day,
      parsedTime.hour,
      parsedTime.minute,
      timeZone,
    );
    const weekday = getZonedParts(epochMs, timeZone).weekday;
    if (epochMs >= minMs && epochMs <= rangeEndMs && (weekdays === null || weekdays.has(weekday))) {
      results.push(epochMs);
    }
    currentYmd = addDaysToYmd(currentYmd, 1);
  }
  return results;
}

export function buildScheduledTimelineItems(input: {
  readonly taskRefs: readonly ScheduledTaskRef[];
  readonly activityEntriesByEnvironment: ReadonlyMap<
    EnvironmentId,
    readonly ScheduledActivityEntry[]
  >;
  readonly rangeStartMs: number;
  readonly rangeEndMs: number;
  readonly fallbackTimeZone: string;
  readonly nowMs: number;
  readonly includePausedProjections?: boolean;
}): ScheduledTimelineItem[] {
  const taskByEnvAndId = new Map<string, ScheduledTaskRef>();
  for (const ref of input.taskRefs) {
    taskByEnvAndId.set(`${ref.environmentId}:${ref.task.id}`, ref);
  }

  const items: ScheduledTimelineItem[] = [];
  const recordedRunTimesByTask = new Map<string, number[]>();

  for (const [environmentId, entries] of input.activityEntriesByEnvironment) {
    for (const entry of entries) {
      const startedAtMs = Date.parse(entry.startedAt);
      const completedAtMs = entry.completedAt ? Date.parse(entry.completedAt) : null;
      if (!Number.isFinite(startedAtMs)) continue;
      const effectiveEndMs =
        completedAtMs !== null && Number.isFinite(completedAtMs) ? completedAtMs : startedAtMs;
      if (effectiveEndMs < input.rangeStartMs || startedAtMs > input.rangeEndMs) continue;

      const key = `${environmentId}:${entry.taskId}`;
      const list = recordedRunTimesByTask.get(key);
      if (list) list.push(startedAtMs);
      else recordedRunTimesByTask.set(key, [startedAtMs]);

      const taskRef = taskByEnvAndId.get(key);
      items.push({
        id: `${environmentId}:${entry.id}`,
        kind: "run",
        environmentId,
        taskId: entry.taskId,
        taskTitle: taskRef?.task.title ?? entry.taskTitle,
        task: taskRef?.task ?? null,
        projectId: entry.projectId ?? taskRef?.task.projectId ?? null,
        threadId: entry.threadId ?? taskRef?.task.threadId ?? null,
        threadTitle: entry.threadTitle,
        runId: entry.runId,
        startedAtMs,
        completedAtMs,
        durationMs: entry.durationMs,
        status: entry.status,
        triggerKind: entry.triggerKind,
        provider: entry.provider,
        model: entry.model ?? taskRef?.task.modelSelection.model ?? null,
        summary: entry.summary,
        promptPreview: entry.promptPreview,
        error: entry.error,
      });
    }
  }

  for (const ref of input.taskRefs) {
    if (!ref.task.enabled && !input.includePausedProjections) continue;
    const zone = ref.timeZone || input.fallbackTimeZone;
    const key = `${ref.environmentId}:${ref.task.id}`;
    const existingTimes = recordedRunTimesByTask.get(key) ?? [];
    const occurrences = expandTaskOccurrenceMs(
      ref.task,
      input.rangeStartMs,
      input.rangeEndMs,
      zone,
      input.nowMs,
    );
    for (const atMs of occurrences) {
      if (existingTimes.some((runMs) => Math.abs(runMs - atMs) <= RUN_DEDUPE_WINDOW_MS)) {
        continue;
      }
      items.push({
        id: `upcoming:${ref.environmentId}:${ref.task.id}:${atMs}`,
        kind: "upcoming",
        environmentId: ref.environmentId,
        taskId: ref.task.id,
        taskTitle: ref.task.title,
        task: ref.task,
        projectId: ref.task.projectId,
        threadId: ref.task.threadId,
        threadTitle: null,
        runId: null,
        startedAtMs: atMs,
        completedAtMs: null,
        durationMs: null,
        status: ref.task.enabled ? "scheduled" : "paused",
        triggerKind: ref.task.schedule.type,
        provider: null,
        model: ref.task.modelSelection.model,
        summary: null,
        promptPreview: ref.task.prompt.slice(0, 160),
        error: null,
      });
    }
  }

  items.sort(
    (left, right) => left.startedAtMs - right.startedAtMs || left.id.localeCompare(right.id),
  );
  return items;
}

export interface GanttLoadBucket {
  readonly startMs: number;
  readonly endMs: number;
  readonly count: number;
  readonly failedCount: number;
}

export function computeGanttLoadBuckets(
  items: readonly ScheduledTimelineItem[],
  windowStartMs: number,
  windowEndMs: number,
  bucketCount: number,
): GanttLoadBucket[] {
  const safeCount = Math.max(1, bucketCount);
  const span = Math.max(1, windowEndMs - windowStartMs);
  const step = span / safeCount;
  const buckets: Array<{ startMs: number; endMs: number; count: number; failedCount: number }> = [];
  for (let index = 0; index < safeCount; index += 1) {
    buckets.push({
      startMs: windowStartMs + index * step,
      endMs: windowStartMs + (index + 1) * step,
      count: 0,
      failedCount: 0,
    });
  }
  for (const item of items) {
    if (item.status === "paused") continue;
    const itemStart = item.startedAtMs;
    const itemEnd = item.completedAtMs ?? item.startedAtMs + 10 * MINUTE_MS;
    if (itemEnd < windowStartMs || itemStart > windowEndMs) continue;
    const firstBucket = Math.max(0, Math.floor((itemStart - windowStartMs) / step));
    const lastBucket = Math.min(safeCount - 1, Math.floor((itemEnd - windowStartMs) / step));
    for (let idx = firstBucket; idx <= lastBucket; idx += 1) {
      const bucket = buckets[idx];
      if (!bucket) continue;
      bucket.count += 1;
      if (item.status === "failed" || item.status === "needs_attention") {
        bucket.failedCount += 1;
      }
    }
  }
  return buckets;
}

export interface JournalDayGroup {
  readonly dayKey: string;
  readonly items: readonly ScheduledTimelineItem[];
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly attention: number;
  readonly totalDurationMs: number;
}

export function groupJournalItemsByDay(
  items: readonly ScheduledTimelineItem[],
  timeZone: string,
): JournalDayGroup[] {
  const sorted = items
    .filter((item) => item.kind === "run")
    .toSorted((left, right) => right.startedAtMs - left.startedAtMs);

  const byDay = new Map<string, ScheduledTimelineItem[]>();
  for (const item of sorted) {
    const key = zonedDayKey(item.startedAtMs, timeZone);
    const list = byDay.get(key);
    if (list) list.push(item);
    else byDay.set(key, [item]);
  }

  const groups: JournalDayGroup[] = [];
  for (const [dayKey, dayItems] of byDay) {
    let succeeded = 0;
    let failed = 0;
    let attention = 0;
    let totalDurationMs = 0;
    for (const item of dayItems) {
      if (item.status === "succeeded") succeeded += 1;
      else if (item.status === "failed") failed += 1;
      else if (item.status === "needs_attention") attention += 1;
      if (item.durationMs !== null && item.durationMs > 0) {
        totalDurationMs += item.durationMs;
      }
    }
    groups.push({
      dayKey,
      items: dayItems,
      total: dayItems.length,
      succeeded,
      failed,
      attention,
      totalDurationMs,
    });
  }
  return groups;
}

export function rescheduleTaskSchedule(
  task: ScheduledTask,
  targetEpochMs: number,
  timeZone: string,
): ScheduledTaskUpsertSchedule | null {
  if (task.schedule.type === "once") {
    return {
      type: "once",
      runAt: new Date(targetEpochMs).toISOString(),
    };
  }
  if (task.schedule.type === "fixed_time") {
    const parts = getZonedParts(targetEpochMs, timeZone);
    const timeOfDay = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
    const existingWeekdays = task.schedule.weekdays;
    const nextWeekdays =
      existingWeekdays && existingWeekdays.length === 1 ? [parts.weekday] : existingWeekdays;
    return {
      type: "fixed_time",
      timeOfDay,
      ...(nextWeekdays !== undefined ? { weekdays: [...nextWeekdays] } : {}),
    };
  }
  return null;
}

export function formatDurationCompact(durationMs: number | null | undefined): string | null {
  if (durationMs === null || durationMs === undefined || durationMs < 0) return null;
  if (durationMs === 0) return "<1s";
  const totalSec = Math.round(durationMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins === 0 ? `${hours}h` : `${hours}h ${remMins}m`;
}

/** Parse minuteTick UTC ISO string (which omits seconds and Z) into epoch ms. */
export function parseMinuteTickIso(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed}:00.000Z`
    : /([zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed)
      ? trimmed
      : `${trimmed}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Format both upcoming ("in 5m") and past ("5m ago") schedule timestamps. */
export function formatScheduledRelativeLabel(
  value: string | null,
  nowMs: number,
  resolve: MessageResolver = m,
): string {
  if (!value) return resolve(msg("Not scheduled"));
  const targetMs = Date.parse(value);
  if (!Number.isFinite(targetMs)) return resolve(msg("Not scheduled"));
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    const relative = formatRelativeTime(value, nowMs, resolve);
    if (!relative) return resolve(msg("Not scheduled"));
    return relative.label;
  }
  const minutes = Math.ceil(diffMs / 60_000);
  if (minutes < 2) return resolve(msg("in under a minute"));
  if (minutes < 60) return resolve(msg("in {minutes}m", { minutes }));
  const hours = Math.round(minutes / 60);
  if (hours < 24) return resolve(msg("in {hours}h", { hours }));
  return resolve(msg("in {days}d", { days: Math.round(hours / 24) }));
}
