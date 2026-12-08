import type { EnvironmentId, ScheduledTask, ThreadId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, MessageSquareIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { ProjectFavicon } from "../ProjectFavicon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import {
  computeGanttLoadBuckets,
  formatCompactScheduleBadge,
  formatDurationCompact,
  getZonedParts,
  type ScheduledTaskRef,
  type ScheduledTimelineItem,
} from "./scheduledAutomations.logic";
import { TriggerGlyph, type InspectorSelection } from "./ScheduledTaskInspector";

export type GanttWindow = "24h" | "7d" | "30d";
export type GanttGrouping = "project" | "trigger";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export function ganttWindowRange(
  windowKind: GanttWindow,
  offsetSteps: number,
  nowMs: number,
): { readonly startMs: number; readonly endMs: number } {
  if (windowKind === "24h") {
    const startMs = nowMs - 8 * HOUR_MS + offsetSteps * 12 * HOUR_MS;
    return { startMs, endMs: startMs + 24 * HOUR_MS };
  }
  if (windowKind === "7d") {
    const startMs = nowMs - 2 * DAY_MS + offsetSteps * 3 * DAY_MS;
    return { startMs, endMs: startMs + 7 * DAY_MS };
  }
  const startMs = nowMs - 7 * DAY_MS + offsetSteps * 7 * DAY_MS;
  return { startMs, endMs: startMs + 30 * DAY_MS };
}

function barColorClass(status: ScheduledTimelineItem["status"]): string {
  switch (status) {
    case "running":
      return "bg-primary border-primary text-primary-foreground animate-pulse";
    case "succeeded":
      return "bg-success/80 border-success-foreground/40";
    case "failed":
      return "bg-destructive border-destructive";
    case "needs_attention":
      return "bg-warning border-warning-foreground/40";
    case "scheduled":
      return "border-primary/70 bg-primary/25";
    case "paused":
      return "border-border bg-muted-foreground/30";
    case "queued":
    case "waiting":
      return "bg-info/75 border-info-foreground/40";
    case "interrupted":
    case "cancelled":
      return "bg-muted-foreground/45 border-border";
  }
}

export function ScheduledGanttView({
  windowKind,
  timeZone,
  nowMs,
  timestampFormat,
  taskRefs,
  items,
  projectByKey,
  selectedId,
  canOperate,
  onWindowChange,
  onSelect,
  onRunNow,
  onToggleEnabled,
  onOpenThread,
}: {
  readonly windowKind: GanttWindow;
  readonly timeZone: string;
  readonly nowMs: number;
  readonly timestampFormat: TimestampFormat;
  readonly taskRefs: readonly ScheduledTaskRef[];
  readonly items: readonly ScheduledTimelineItem[];
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly selectedId: string | null;
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
  readonly onWindowChange: (kind: GanttWindow) => void;
  readonly onSelect: (selection: InspectorSelection) => void;
  readonly onRunNow: (environmentId: EnvironmentId, task: ScheduledTask) => Promise<void>;
  readonly onToggleEnabled: (
    environmentId: EnvironmentId,
    task: ScheduledTask,
    enabled: boolean,
  ) => Promise<void>;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const [offsetSteps, setOffsetSteps] = useState(0);
  const [grouping, setGrouping] = useState<GanttGrouping>("project");
  const [showPaused, setShowPaused] = useState(false);

  const { startMs, endMs } = ganttWindowRange(windowKind, offsetSteps, nowMs);
  const spanMs = Math.max(1, endMs - startMs);
  const nowPct = ((nowMs - startMs) / spanMs) * 100;

  const visibleTaskRefs = taskRefs.filter((ref) => showPaused || ref.task.enabled);
  const itemsByTaskKey = new Map<string, ScheduledTimelineItem[]>();
  for (const item of items) {
    if (item.completedAtMs !== null && item.completedAtMs < startMs) continue;
    if (item.startedAtMs > endMs) continue;
    const key = `${item.environmentId}:${item.taskId}`;
    const list = itemsByTaskKey.get(key);
    if (list) list.push(item);
    else itemsByTaskKey.set(key, [item]);
  }

  const bucketCount = windowKind === "24h" ? 48 : windowKind === "7d" ? 56 : 60;
  const loadBuckets = computeGanttLoadBuckets(
    items.filter((item) => item.status !== "paused"),
    startMs,
    endMs,
    bucketCount,
  );
  const maxLoad = Math.max(1, ...loadBuckets.map((b) => b.count));

  const tickCount = windowKind === "24h" ? 6 : windowKind === "7d" ? 7 : 6;
  const ticks = Array.from({ length: tickCount }, (_, idx) => {
    const tickMs = startMs + ((idx + 0.5) * spanMs) / tickCount;
    const pct = ((tickMs - startMs) / spanMs) * 100;
    const parts = getZonedParts(tickMs, timeZone);
    const label =
      windowKind === "24h"
        ? `${String(parts.hour).padStart(2, "0")}:00`
        : new Intl.DateTimeFormat(locale, {
            weekday: windowKind === "7d" ? "short" : undefined,
            month: "short",
            day: "numeric",
            timeZone,
          }).format(new Date(tickMs));
    return { tickMs, pct, label };
  });

  const groups = (() => {
    const map = new Map<
      string,
      {
        readonly key: string;
        readonly label: string;
        readonly project: EnvironmentProject | null;
        readonly rows: ScheduledTaskRef[];
      }
    >();
    for (const ref of visibleTaskRefs) {
      if (grouping === "project") {
        const projKey = `${ref.environmentId}:${ref.task.projectId}`;
        const proj = projectByKey.get(projKey) ?? null;
        let bucket = map.get(projKey);
        if (!bucket) {
          bucket = {
            key: projKey,
            label: proj?.title ?? gt("Other project"),
            project: proj,
            rows: [],
          };
          map.set(projKey, bucket);
        }
        bucket.rows.push(ref);
      } else {
        const tKind = ref.task.schedule.type;
        const triggerLabels: Record<ScheduledTask["schedule"]["type"], string> = {
          fixed_time: gt("Recurring schedule"),
          interval: gt("Interval polling"),
          once: gt("One-time runs"),
          webhook: gt("Webhook triggers"),
        };
        let bucket = map.get(tKind);
        if (!bucket) {
          bucket = { key: tKind, label: triggerLabels[tKind], project: null, rows: [] };
          map.set(tKind, bucket);
        }
        bucket.rows.push(ref);
      }
    }
    return [...map.values()];
  })();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <div className="flex items-center gap-1.5">
          <div className="flex items-center rounded-md border border-border bg-background/60 p-0.5">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Pan earlier")}
              onClick={() => setOffsetSteps((s) => s - 1)}
            >
              <ChevronLeftIcon className="size-3.5" />
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setOffsetSteps(0)}>
              <T>Now</T>
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Pan later")}
              onClick={() => setOffsetSteps((s) => s + 1)}
            >
              <ChevronRightIcon className="size-3.5" />
            </Button>
          </div>
          <ToggleGroup
            aria-label={gt("Gantt grouping")}
            variant="segmented"
            value={[grouping]}
            onValueChange={(next) => {
              const first = next[0];
              if (first === "project" || first === "trigger") setGrouping(first);
            }}
          >
            <Toggle value="project">
              <T>By project</T>
            </Toggle>
            <Toggle value="trigger">
              <T>By trigger</T>
            </Toggle>
          </ToggleGroup>
        </div>

        <div className="flex items-center gap-3">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <Switch checked={showPaused} onCheckedChange={(v) => setShowPaused(Boolean(v))} />
            <span>
              <T>Show paused</T>
            </span>
          </label>
          <ToggleGroup
            aria-label={gt("Gantt horizon")}
            variant="segmented"
            value={[windowKind]}
            onValueChange={(next) => {
              const first = next[0];
              if (first === "24h" || first === "7d" || first === "30d") {
                setOffsetSteps(0);
                onWindowChange(first);
              }
            }}
          >
            <Toggle value="24h">24h</Toggle>
            <Toggle value="7d">7d</Toggle>
            <Toggle value="30d">30d</Toggle>
          </ToggleGroup>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto" data-testid="scheduled-gantt-board">
        <div className="min-w-[740px]">
          <div className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur-xs">
            <div className="grid" style={{ gridTemplateColumns: "260px minmax(0, 1fr)" }}>
              <div className="flex flex-col justify-between border-r border-border px-3 py-1.5">
                <span className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                  <T>Automation</T>
                </span>
                <span className="text-3xs text-muted-foreground tabular-nums">
                  {gt("Peak load: {count} parallel", { count: maxLoad })}
                </span>
              </div>
              <div className="flex flex-col">
                <div className="relative h-6 border-b border-border/60">
                  {ticks.map((tick) => (
                    <span
                      key={tick.tickMs}
                      style={{ left: `${tick.pct}%` }}
                      className="absolute top-1 -translate-x-1/2 text-2xs tabular-nums text-muted-foreground"
                    >
                      {tick.label}
                    </span>
                  ))}
                </div>
                <div
                  className="flex h-6 items-end gap-px px-0.5 py-1"
                  aria-label={gt("Scheduled run concurrency")}
                >
                  {loadBuckets.map((bucket) => {
                    const heightPct =
                      bucket.count === 0 ? 10 : Math.round((bucket.count / maxLoad) * 100);
                    const bucketTooltip = gt("{time}: {count} active", {
                      time: formatDateTimeTimestamp(
                        new Date(bucket.startMs).toISOString(),
                        timestampFormat,
                      ),
                      count: bucket.count,
                    });
                    return (
                      <Tooltip key={bucket.startMs}>
                        <TooltipTrigger
                          render={
                            <span
                              aria-label={bucketTooltip}
                              style={{ height: `${heightPct}%` }}
                              className={cn(
                                "flex-1 rounded-xs transition-all",
                                bucket.count === 0
                                  ? "bg-muted/40"
                                  : bucket.failedCount > 0
                                    ? "bg-destructive/75"
                                    : "bg-primary/65",
                              )}
                            />
                          }
                        />
                        <TooltipPopup side="top">{bucketTooltip}</TooltipPopup>
                      </Tooltip>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {groups.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-muted-foreground">
              <T>No scheduled tasks match the current filter.</T>
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.key}>
                <div
                  className="grid border-b border-border bg-muted/25"
                  style={{ gridTemplateColumns: "260px minmax(0, 1fr)" }}
                >
                  <div className="flex items-center gap-2 border-r border-border px-3 py-1.5 text-xs font-medium text-foreground">
                    {group.project ? (
                      <ProjectFavicon project={group.project} className="size-3.5" />
                    ) : null}
                    <span className="truncate">{group.label}</span>
                    <Badge variant="secondary" size="sm" className="ms-auto">
                      <span className="tabular-nums">{group.rows.length}</span>
                    </Badge>
                  </div>
                  <div className="relative">
                    {nowPct >= 0 && nowPct <= 100 ? (
                      <span
                        aria-hidden
                        style={{ left: `${nowPct}%` }}
                        className="absolute inset-y-0 w-px bg-primary/40"
                      />
                    ) : null}
                  </div>
                </div>

                {group.rows.map((ref) => {
                  const key = `${ref.environmentId}:${ref.task.id}`;
                  const rowItems = itemsByTaskKey.get(key) ?? [];
                  const cadence = formatCompactScheduleBadge(
                    ref.task.schedule,
                    timestampFormat,
                    ref.timeZone,
                    messages,
                    locale,
                  );
                  const operable = canOperate(ref.environmentId);
                  return (
                    <div
                      key={key}
                      onClick={() =>
                        onSelect({
                          kind: "task",
                          environmentId: ref.environmentId,
                          task: ref.task,
                          timeZone: ref.timeZone,
                        })
                      }
                      className={cn(
                        "group grid cursor-pointer border-b border-border/70 transition-colors hover:bg-muted/20",
                        selectedId === `task:${key}` && "bg-primary/5",
                      )}
                      style={{ gridTemplateColumns: "260px minmax(0, 1fr)" }}
                    >
                      <div className="flex items-center justify-between gap-2 border-r border-border px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <TriggerGlyph
                            type={ref.task.schedule.type}
                            className={cn(
                              "shrink-0",
                              ref.task.enabled ? "text-primary" : "text-muted-foreground",
                            )}
                          />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-foreground">
                              {ref.task.title}
                            </div>
                            <div className="truncate text-3xs text-muted-foreground">{cadence}</div>
                          </div>
                        </div>
                        <div
                          className="flex shrink-0 items-center gap-1"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                            {ref.task.threadId ? (
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt("Open thread")}
                                onClick={() => onOpenThread(ref.environmentId, ref.task.threadId!)}
                              >
                                <MessageSquareIcon className="size-3" />
                              </Button>
                            ) : null}
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt("Run now")}
                              disabled={!operable || ref.task.lastRunStatus === "running"}
                              onClick={() => void onRunNow(ref.environmentId, ref.task)}
                            >
                              <PlayIcon className="size-3" />
                            </Button>
                          </div>
                          <Switch
                            checked={ref.task.enabled}
                            disabled={!operable}
                            aria-label={gt("Toggle {title}", { title: ref.task.title })}
                            onCheckedChange={(checked) =>
                              void onToggleEnabled(ref.environmentId, ref.task, Boolean(checked))
                            }
                          />
                        </div>
                      </div>

                      <div className="relative flex items-center px-1 py-2">
                        {ticks.map((tick) => (
                          <span
                            key={tick.tickMs}
                            aria-hidden
                            style={{ left: `${tick.pct}%` }}
                            className="pointer-events-none absolute inset-y-0 w-px bg-border/35"
                          />
                        ))}
                        {nowPct >= 0 && nowPct <= 100 ? (
                          <span
                            aria-hidden
                            style={{ left: `${nowPct}%` }}
                            className="pointer-events-none absolute inset-y-0 z-10 w-px bg-primary/70"
                          />
                        ) : null}
                        <span
                          aria-hidden
                          className="pointer-events-none absolute inset-x-0 h-px bg-border/50"
                        />

                        {rowItems.map((item) => {
                          const startPct = Math.max(
                            0,
                            Math.min(100, ((item.startedAtMs - startMs) / spanMs) * 100),
                          );
                          const rawEndMs =
                            item.completedAtMs ??
                            (item.durationMs !== null
                              ? item.startedAtMs + item.durationMs
                              : item.startedAtMs);
                          const endPct = Math.max(
                            startPct,
                            Math.min(100, ((rawEndMs - startMs) / spanMs) * 100),
                          );
                          const widthPct = Math.max(0, endPct - startPct);
                          const durationLabel = formatDurationCompact(item.durationMs);
                          const titleText = [
                            item.taskTitle,
                            formatDateTimeTimestamp(
                              new Date(item.startedAtMs).toISOString(),
                              timestampFormat,
                            ),
                            durationLabel ? `(${durationLabel})` : null,
                            item.summary ?? null,
                          ]
                            .filter(Boolean)
                            .join(" ");

                          if (item.kind === "upcoming") {
                            return (
                              <Tooltip key={item.id}>
                                <TooltipTrigger
                                  render={
                                    <button
                                      type="button"
                                      aria-label={titleText}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        onSelect({ kind: "run", item, timeZone });
                                      }}
                                      style={{ left: `${startPct}%` }}
                                      className={cn(
                                        "absolute z-10 size-3 -translate-x-1/2 rotate-45 cursor-pointer rounded-xs border transition-transform hover:scale-125",
                                        barColorClass(item.status),
                                        selectedId === item.id && "ring-2 ring-primary",
                                      )}
                                    />
                                  }
                                />
                                <TooltipPopup side="top">{titleText}</TooltipPopup>
                              </Tooltip>
                            );
                          }

                          return (
                            <Tooltip key={item.id}>
                              <TooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    aria-label={titleText}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      onSelect({ kind: "run", item, timeZone });
                                    }}
                                    style={{
                                      left: `${startPct}%`,
                                      width: `max(10px, ${widthPct}%)`,
                                    }}
                                    className={cn(
                                      "absolute z-10 h-3.5 cursor-pointer rounded-sm border transition-opacity hover:opacity-90",
                                      barColorClass(item.status),
                                      selectedId === item.id && "ring-2 ring-primary",
                                    )}
                                  />
                                }
                              />
                              <TooltipPopup side="top">{titleText}</TooltipPopup>
                            </Tooltip>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
