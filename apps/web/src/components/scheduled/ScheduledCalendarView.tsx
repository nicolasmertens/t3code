import type { ConditionWatchView, EnvironmentId, ScheduledTask } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, useLocale, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Clock3Icon,
  EyeIcon,
  PlayIcon,
  PlusIcon,
  ShieldAlertIcon,
  WebhookIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { formatTimeOfDay } from "../../timestampFormat";
import {
  addDaysToYmd,
  formatDurationCompact,
  formatScheduledRelativeLabel,
  getZonedParts,
  parseYmd,
  zonedDayKey,
  zonedWallTimeToEpochMs,
  type ScheduledTaskRef,
  type ScheduledTimelineItem,
} from "./scheduledAutomations.logic";
import type { InspectorSelection } from "./ScheduledTaskInspector";

export type CalendarMode = "day" | "week" | "month";

const HOUR_HEIGHT_PX = 52;
const HOURS = Array.from({ length: 24 }, (_, idx) => idx);

function itemToneClasses(status: ScheduledTimelineItem["status"]): string {
  switch (status) {
    case "running":
      return "border-primary/60 bg-primary/15 text-foreground";
    case "succeeded":
      return "border-success/45 bg-success/12 text-foreground";
    case "failed":
      return "border-destructive/60 bg-destructive/15 text-destructive";
    case "needs_attention":
      return "border-warning/60 bg-warning/15 text-warning-foreground";
    case "scheduled":
      return "border-dashed border-primary/40 bg-card/90 text-foreground hover:border-primary/70";
    case "paused":
      return "border-dashed border-border bg-muted/40 text-muted-foreground opacity-70";
    case "queued":
    case "waiting":
      return "border-info/45 bg-info/10 text-foreground";
    case "interrupted":
    case "cancelled":
      return "border-border bg-muted/60 text-muted-foreground";
  }
}

function layoutDayColumns(items: readonly ScheduledTimelineItem[]) {
  const sorted = items.toSorted((left, right) => left.startedAtMs - right.startedAtMs);
  const placed: Array<{
    item: ScheduledTimelineItem;
    startMin: number;
    endMin: number;
    col: number;
    cols: number;
  }> = [];

  // Greedy sweep-line columns for overlapping events inside a day.
  let cluster: typeof placed = [];
  let clusterMaxEnd = -1;

  const flushCluster = () => {
    if (cluster.length === 0) return;
    const maxCols = Math.max(...cluster.map((c) => c.col + 1));
    for (const entry of cluster) entry.cols = maxCols;
    cluster = [];
    clusterMaxEnd = -1;
  };

  for (const item of sorted) {
    const startDate = new Date(item.startedAtMs);
    const startMin = startDate.getHours() * 60 + startDate.getMinutes();
    const rawDurMin =
      item.durationMs !== null && item.durationMs > 0
        ? Math.max(28, Math.round(item.durationMs / 60_000))
        : 32;
    const endMin = Math.min(24 * 60, startMin + rawDurMin);

    if (startMin >= clusterMaxEnd) {
      flushCluster();
    }

    const usedCols = new Set<number>();
    for (const prev of cluster) {
      if (prev.endMin > startMin) usedCols.add(prev.col);
    }
    let col = 0;
    while (usedCols.has(col)) col += 1;

    const entry = { item, startMin, endMin, col, cols: 1 };
    placed.push(entry);
    cluster.push(entry);
    clusterMaxEnd = Math.max(clusterMaxEnd, endMin);
  }
  flushCluster();
  return placed;
}

function startOfWeekYmd(ymd: string): string {
  const { year, month, day } = parseYmd(ymd);
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  // Monday start (1..7, Sunday = 0 -> -6)
  const delta = utcDay === 0 ? -6 : 1 - utcDay;
  return addDaysToYmd(ymd, delta);
}

export function calendarVisibleRange(
  anchorYmd: string,
  mode: CalendarMode,
  timeZone: string,
): { readonly days: string[]; readonly rangeStartMs: number; readonly rangeEndMs: number } {
  if (mode === "day") {
    const { year, month, day } = parseYmd(anchorYmd);
    const startMs = zonedWallTimeToEpochMs(year, month, day, 0, 0, timeZone);
    const nextYmd = addDaysToYmd(anchorYmd, 1);
    const nextParts = parseYmd(nextYmd);
    const endMs = zonedWallTimeToEpochMs(
      nextParts.year,
      nextParts.month,
      nextParts.day,
      0,
      0,
      timeZone,
    );
    return { days: [anchorYmd], rangeStartMs: startMs, rangeEndMs: endMs };
  }
  if (mode === "week") {
    const first = startOfWeekYmd(anchorYmd);
    const days = Array.from({ length: 7 }, (_, i) => addDaysToYmd(first, i));
    const startParts = parseYmd(days[0]!);
    const endParts = parseYmd(addDaysToYmd(days[6]!, 1));
    return {
      days,
      rangeStartMs: zonedWallTimeToEpochMs(
        startParts.year,
        startParts.month,
        startParts.day,
        0,
        0,
        timeZone,
      ),
      rangeEndMs: zonedWallTimeToEpochMs(
        endParts.year,
        endParts.month,
        endParts.day,
        0,
        0,
        timeZone,
      ),
    };
  }
  const { year, month } = parseYmd(anchorYmd);
  const firstOfMonth = `${year}-${String(month).padStart(2, "0")}-01`;
  const gridStart = startOfWeekYmd(firstOfMonth);
  const days = Array.from({ length: 42 }, (_, i) => addDaysToYmd(gridStart, i));
  const startParts = parseYmd(days[0]!);
  const endParts = parseYmd(addDaysToYmd(days[41]!, 1));
  return {
    days,
    rangeStartMs: zonedWallTimeToEpochMs(
      startParts.year,
      startParts.month,
      startParts.day,
      0,
      0,
      timeZone,
    ),
    rangeEndMs: zonedWallTimeToEpochMs(endParts.year, endParts.month, endParts.day, 0, 0, timeZone),
  };
}

export function ScheduledCalendarView({
  mode,
  anchorYmd,
  timeZone,
  nowMs,
  timestampFormat,
  items,
  taskRefs,
  watches,
  projectByKey,
  selectedId,
  inspectorOpen,
  onModeChange,
  onAnchorChange,
  onSelect,
  onQuickCreateAt,
  onRescheduleItem,
  onRunNow,
}: {
  readonly mode: CalendarMode;
  readonly anchorYmd: string;
  readonly timeZone: string;
  readonly nowMs: number;
  readonly timestampFormat: TimestampFormat;
  readonly items: readonly ScheduledTimelineItem[];
  readonly taskRefs: readonly ScheduledTaskRef[];
  readonly watches: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly watch: ConditionWatchView;
  }>;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly selectedId: string | null;
  readonly inspectorOpen: boolean;
  readonly onModeChange: (mode: CalendarMode) => void;
  readonly onAnchorChange: (ymd: string) => void;
  readonly onSelect: (selection: InspectorSelection) => void;
  readonly onQuickCreateAt: (epochMs: number) => void;
  readonly onRescheduleItem: (item: ScheduledTimelineItem, targetEpochMs: number) => Promise<void>;
  readonly onRunNow: (environmentId: EnvironmentId, task: ScheduledTask) => Promise<void>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const didInitialScrollRef = useRef(false);
  const [draggingItem, setDraggingItem] = useState<ScheduledTimelineItem | null>(null);
  const [dragOverSlot, setDragOverSlot] = useState<string | null>(null);

  const todayYmd = zonedDayKey(nowMs, timeZone);
  const { days } = calendarVisibleRange(anchorYmd, mode, timeZone);
  const webhookRefs = taskRefs.filter((ref) => ref.task.schedule.type === "webhook");

  const itemsByDay = new Map<string, ScheduledTimelineItem[]>();
  for (const item of items) {
    const dayKey = zonedDayKey(item.startedAtMs, timeZone);
    const list = itemsByDay.get(dayKey);
    if (list) list.push(item);
    else itemsByDay.set(dayKey, [item]);
  }

  // Scroll the hourly grid to morning (07:00) on first mount so daytime runs are centered.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- positions scrollable hourly container to morning viewport
  useEffect(() => {
    if (mode === "month" || didInitialScrollRef.current) return;
    const node = scrollContainerRef.current;
    if (!node) return;
    didInitialScrollRef.current = true;
    node.scrollTop = 7 * HOUR_HEIGHT_PX - 12;
  }, [mode]);

  const formatDayLabel = (ymd: string, opts: Intl.DateTimeFormatOptions) => {
    const { year, month, day } = parseYmd(ymd);
    return new Intl.DateTimeFormat(locale, { ...opts, timeZone: "UTC" }).format(
      new Date(Date.UTC(year, month - 1, day)),
    );
  };

  const rangeHeading = (() => {
    if (mode === "day") {
      return formatDayLabel(anchorYmd, {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
      });
    }
    if (mode === "month") {
      return formatDayLabel(anchorYmd, { month: "long", year: "numeric" });
    }
    const first = days[0]!;
    const last = days[days.length - 1]!;
    return `${formatDayLabel(first, { month: "short", day: "numeric" })} - ${formatDayLabel(last, {
      month: "short",
      day: "numeric",
      year: "numeric",
    })}`;
  })();

  const stepRange = (direction: -1 | 1) => {
    if (mode === "day") {
      onAnchorChange(addDaysToYmd(anchorYmd, direction));
      return;
    }
    if (mode === "week") {
      onAnchorChange(addDaysToYmd(anchorYmd, direction * 7));
      return;
    }
    const { year, month } = parseYmd(anchorYmd);
    const shifted = new Date(Date.UTC(year, month - 1 + direction, 1));
    onAnchorChange(
      `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-01`,
    );
  };

  const nowParts = getZonedParts(nowMs, timeZone);
  const nowMinutes = nowParts.hour * 60 + nowParts.minute;
  const nowTopPx = (nowMinutes / 60) * HOUR_HEIGHT_PX;

  const upNext = items
    .filter((item) => item.status === "scheduled" && item.startedAtMs >= nowMs - 60_000)
    .slice(0, 7);

  const canDragItem = (item: ScheduledTimelineItem) =>
    item.kind === "upcoming" &&
    item.task !== null &&
    (item.task.schedule.type === "once" || item.task.schedule.type === "fixed_time");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <div className="flex items-center gap-1.5">
          <div className="flex items-center rounded-md border border-border bg-background/60 p-0.5">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Previous period")}
              onClick={() => stepRange(-1)}
            >
              <ChevronLeftIcon className="size-3.5" />
            </Button>
            <Button size="xs" variant="ghost" onClick={() => onAnchorChange(todayYmd)}>
              <T>Today</T>
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Next period")}
              onClick={() => stepRange(1)}
            >
              <ChevronRightIcon className="size-3.5" />
            </Button>
          </div>
          <h2 className="ms-1 text-sm font-semibold text-foreground">{rangeHeading}</h2>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant="outline" size="sm" className="hidden sm:inline-flex">
            <span className="text-muted-foreground">{timeZone}</span>
          </Badge>
          <ToggleGroup
            aria-label={gt("Calendar granularity")}
            variant="segmented"
            value={[mode]}
            onValueChange={(next) => {
              const first = next[0];
              if (first === "day" || first === "week" || first === "month") {
                onModeChange(first);
              }
            }}
          >
            <Toggle value="day">
              <T>Day</T>
            </Toggle>
            <Toggle value="week">
              <T>Week</T>
            </Toggle>
            <Toggle value="month">
              <T>Month</T>
            </Toggle>
          </ToggleGroup>
        </div>
      </div>

      {webhookRefs.length > 0 || watches.length > 0 ? (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-border bg-muted/20 px-4 py-1.5">
          <span className="shrink-0 text-2xs font-medium uppercase tracking-wider text-muted-foreground">
            <T>Event triggers</T>
          </span>
          {webhookRefs.map(({ environmentId, task, timeZone: taskZone }) => (
            <button
              key={`wh:${environmentId}:${task.id}`}
              type="button"
              onClick={() =>
                onSelect({
                  kind: "task",
                  environmentId,
                  task,
                  timeZone: taskZone,
                })
              }
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-2xs transition-colors hover:bg-accent",
                selectedId === `task:${environmentId}:${task.id}`
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border bg-card/80 text-muted-foreground",
              )}
            >
              <WebhookIcon className="size-3 text-primary" />
              <span className="max-w-44 truncate font-medium text-foreground">{task.title}</span>
              <span className="tabular-nums opacity-75">({task.runCount})</span>
            </button>
          ))}
          {watches.map(({ environmentId, watch }) => (
            <button
              key={`watch:${environmentId}:${watch.threadId}`}
              type="button"
              onClick={() =>
                onSelect({
                  kind: "watch",
                  environmentId,
                  watch,
                  timeZone,
                })
              }
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-2xs transition-colors hover:bg-accent",
                selectedId === `watch:${environmentId}:${watch.threadId}`
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border bg-card/80 text-muted-foreground",
              )}
            >
              <EyeIcon className="size-3 text-warning-foreground" />
              <span className="max-w-44 truncate font-medium text-foreground">
                {watch.condition}
              </span>
              {watch.held.length > 0 ? (
                <span className="tabular-nums text-warning-foreground">{watch.held.length}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {mode === "month" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="grid grid-cols-7 border-b border-border bg-muted/20">
              {days.slice(0, 7).map((ymd) => (
                <div
                  key={ymd}
                  className="px-2 py-1.5 text-center text-2xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  {formatDayLabel(ymd, { weekday: "short" })}
                </div>
              ))}
            </div>
            <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6 divide-x divide-y divide-border overflow-y-auto">
              {days.map((ymd) => {
                const dayItems = itemsByDay.get(ymd) ?? [];
                const isToday = ymd === todayYmd;
                const outsideMonth = ymd.slice(0, 7) !== anchorYmd.slice(0, 7);
                const { year, month, day } = parseYmd(ymd);
                return (
                  <div
                    key={ymd}
                    onClick={() =>
                      onQuickCreateAt(zonedWallTimeToEpochMs(year, month, day, 9, 0, timeZone))
                    }
                    className={cn(
                      "group relative flex min-h-24 cursor-pointer flex-col gap-1 p-1.5 transition-colors hover:bg-muted/25",
                      outsideMonth && "bg-muted/15 opacity-55",
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={cn(
                          "inline-flex size-5 items-center justify-center rounded-full text-2xs font-medium tabular-nums",
                          isToday ? "bg-primary text-primary-foreground" : "text-muted-foreground",
                        )}
                      >
                        {day}
                      </span>
                      <PlusIcon className="size-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {dayItems.slice(0, 3).map((item) => {
                        const time = formatTimeOfDay(
                          `${String(getZonedParts(item.startedAtMs, timeZone).hour).padStart(2, "0")}:${String(getZonedParts(item.startedAtMs, timeZone).minute).padStart(2, "0")}`,
                          timestampFormat,
                        );
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              onSelect({ kind: "run", item, timeZone });
                            }}
                            className={cn(
                              "flex w-full cursor-pointer items-center gap-1 truncate rounded border px-1.5 py-0.5 text-left text-2xs",
                              itemToneClasses(item.status),
                              selectedId === item.id && "ring-1 ring-primary",
                            )}
                          >
                            <span className="shrink-0 tabular-nums opacity-75">{time}</span>
                            <span className="min-w-0 truncate font-medium">{item.taskTitle}</span>
                          </button>
                        );
                      })}
                      {dayItems.length > 3 ? (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            onAnchorChange(ymd);
                            onModeChange("day");
                          }}
                          className="cursor-pointer px-1 text-left text-2xs font-medium text-primary hover:underline"
                        >
                          {gt("+{count} more", { count: dayItems.length - 3 })}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div
              className="grid shrink-0 border-b border-border bg-background/95"
              style={{ gridTemplateColumns: `56px repeat(${days.length}, minmax(0, 1fr))` }}
            >
              <div className="border-r border-border px-2 py-2 text-right text-2xs text-muted-foreground">
                {getZonedParts(nowMs, timeZone).hour.toString().padStart(2, "0")}:
                {getZonedParts(nowMs, timeZone).minute.toString().padStart(2, "0")}
              </div>
              {days.map((ymd) => {
                const isToday = ymd === todayYmd;
                return (
                  <div
                    key={ymd}
                    className={cn(
                      "flex items-center justify-center gap-1.5 border-r border-border py-2 text-xs last:border-r-0",
                      isToday
                        ? "bg-primary/5 font-semibold text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    <span>{formatDayLabel(ymd, { weekday: "short" })}</span>
                    <span
                      className={cn(
                        "inline-flex size-5 items-center justify-center rounded-full tabular-nums",
                        isToday && "bg-primary text-primary-foreground",
                      )}
                    >
                      {parseYmd(ymd).day}
                    </span>
                  </div>
                );
              })}
            </div>

            <div
              ref={scrollContainerRef}
              className="min-h-0 flex-1 overflow-y-auto"
              data-testid="scheduled-calendar-grid"
            >
              <div
                className="relative grid"
                style={{
                  gridTemplateColumns: `56px repeat(${days.length}, minmax(0, 1fr))`,
                  height: HOURS.length * HOUR_HEIGHT_PX,
                }}
              >
                <div className="relative border-r border-border bg-muted/10">
                  {HOURS.map((hour) => (
                    <div
                      key={hour}
                      className="pr-2 text-right text-2xs tabular-nums text-muted-foreground"
                      style={{ height: HOUR_HEIGHT_PX }}
                    >
                      {hour === 0 ? "" : `${String(hour).padStart(2, "0")}:00`}
                    </div>
                  ))}
                </div>

                {days.map((ymd) => {
                  const dayItems = itemsByDay.get(ymd) ?? [];
                  const placed = layoutDayColumns(dayItems);
                  const isToday = ymd === todayYmd;
                  const { year, month, day } = parseYmd(ymd);
                  return (
                    <div
                      key={ymd}
                      className={cn(
                        "relative border-r border-border last:border-r-0",
                        isToday && "bg-primary/[0.025]",
                      )}
                    >
                      {HOURS.map((hour) => {
                        const slotKey = `${ymd}:${hour}`;
                        const slotEpochMs = zonedWallTimeToEpochMs(
                          year,
                          month,
                          day,
                          hour,
                          0,
                          timeZone,
                        );
                        return (
                          <div
                            key={slotKey}
                            onClick={() => onQuickCreateAt(slotEpochMs)}
                            onDragOver={(event) => {
                              if (!draggingItem) return;
                              event.preventDefault();
                              if (dragOverSlot !== slotKey) setDragOverSlot(slotKey);
                            }}
                            onDragLeave={() => {
                              if (dragOverSlot === slotKey) setDragOverSlot(null);
                            }}
                            onDrop={(event) => {
                              event.preventDefault();
                              setDragOverSlot(null);
                              if (!draggingItem) return;
                              const item = draggingItem;
                              setDraggingItem(null);
                              void onRescheduleItem(item, slotEpochMs);
                            }}
                            className={cn(
                              "group relative border-b border-border/50 transition-colors hover:bg-muted/20",
                              dragOverSlot === slotKey &&
                                "bg-primary/15 ring-1 ring-inset ring-primary/50",
                            )}
                            style={{ height: HOUR_HEIGHT_PX }}
                          >
                            <span className="pointer-events-none absolute top-1 right-1.5 text-2xs text-muted-foreground opacity-0 transition-opacity group-hover:opacity-80">
                              +
                            </span>
                          </div>
                        );
                      })}

                      {isToday ? (
                        <div
                          aria-hidden
                          className="pointer-events-none absolute inset-x-0 z-20 flex items-center"
                          style={{ top: nowTopPx }}
                        >
                          <span className="-ml-1 size-2 rounded-full bg-primary" />
                          <span className="h-px flex-1 bg-primary" />
                        </div>
                      ) : null}

                      {placed.map(({ item, startMin, endMin, col, cols }) => {
                        const topPx = (startMin / 60) * HOUR_HEIGHT_PX + 1;
                        const heightPx = Math.max(
                          24,
                          ((endMin - startMin) / 60) * HOUR_HEIGHT_PX - 2,
                        );
                        const widthPct = 100 / cols;
                        const leftPct = col * widthPct;
                        const durationText = formatDurationCompact(item.durationMs);
                        const proj = item.projectId
                          ? projectByKey.get(`${item.environmentId}:${item.projectId}`)
                          : undefined;
                        const parts = getZonedParts(item.startedAtMs, timeZone);
                        const timeStr = formatTimeOfDay(
                          `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`,
                          timestampFormat,
                        );
                        const draggable = canDragItem(item);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            draggable={draggable}
                            onDragStart={() => setDraggingItem(item)}
                            onDragEnd={() => {
                              setDraggingItem(null);
                              setDragOverSlot(null);
                            }}
                            onClick={(event) => {
                              event.stopPropagation();
                              onSelect({ kind: "run", item, timeZone });
                            }}
                            style={{
                              top: topPx,
                              height: heightPx,
                              left: `calc(${leftPct}% + 2px)`,
                              width: `calc(${widthPct}% - 4px)`,
                            }}
                            className={cn(
                              "absolute z-10 flex cursor-pointer flex-col overflow-hidden rounded-md border px-1.5 py-0.5 text-left text-2xs shadow-xs transition-shadow hover:z-20 hover:shadow-sm",
                              itemToneClasses(item.status),
                              selectedId === item.id && "ring-2 ring-primary",
                            )}
                          >
                            <div className="flex items-center gap-1 font-medium">
                              {item.status === "succeeded" ? (
                                <CheckCircle2Icon className="size-3 shrink-0 text-success-foreground" />
                              ) : item.status === "failed" ? (
                                <AlertTriangleIcon className="size-3 shrink-0 text-destructive" />
                              ) : item.status === "needs_attention" ? (
                                <ShieldAlertIcon className="size-3 shrink-0 text-warning-foreground" />
                              ) : (
                                <Clock3Icon className="size-3 shrink-0 opacity-75" />
                              )}
                              <span className="min-w-0 flex-1 truncate">{item.taskTitle}</span>
                            </div>
                            {heightPx >= 36 ? (
                              <div className="flex items-center gap-1.5 truncate text-3xs text-muted-foreground">
                                <span className="tabular-nums">{timeStr}</span>
                                {durationText ? <span>({durationText})</span> : null}
                                {proj ? <span className="truncate">{proj.title}</span> : null}
                              </div>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {!inspectorOpen && mode !== "month" ? (
          <aside className="hidden w-64 shrink-0 flex-col border-l border-border bg-card/30 xl:flex">
            <div className="border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
              <T>Up next</T>
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto p-2.5">
              {upNext.length === 0 ? (
                <p className="px-1 py-4 text-center text-xs text-muted-foreground">
                  <T>No upcoming runs in this window.</T>
                </p>
              ) : (
                upNext.map((item) => {
                  const relLabel = formatScheduledRelativeLabel(
                    new Date(item.startedAtMs).toISOString(),
                    nowMs,
                    messages,
                  );
                  return (
                    <div
                      key={item.id}
                      onClick={() => onSelect({ kind: "run", item, timeZone })}
                      className="group flex cursor-pointer items-start justify-between gap-2 rounded-lg border border-border/70 bg-background/60 p-2 text-xs transition-colors hover:border-primary/40 hover:bg-accent/50"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-foreground">{item.taskTitle}</div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
                          <Clock3Icon className="size-3" />
                          <span>{relLabel}</span>
                        </div>
                      </div>
                      {item.task ? (
                        <div className="shrink-0 opacity-0 transition-opacity group-hover:opacity-100">
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt("Run {title} now", { title: item.task.title })}
                            onClick={(event) => {
                              event.stopPropagation();
                              void onRunNow(item.environmentId, item.task!);
                            }}
                          >
                            <PlayIcon className="size-3" />
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
