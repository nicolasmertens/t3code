import type { EnvironmentId, ScheduledTask, ThreadId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, useLocale, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Clock3Icon,
  MessageSquareIcon,
  PlayIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { ProjectFavicon } from "../ProjectFavicon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { formatTimeOfDay } from "../../timestampFormat";
import {
  addDaysToYmd,
  formatCompactScheduleBadge,
  formatDurationCompact,
  formatScheduledRelativeLabel,
  getZonedParts,
  groupJournalItemsByDay,
  parseYmd,
  zonedDayKey,
  type ScheduledTaskRef,
  type ScheduledTimelineItem,
} from "./scheduledAutomations.logic";
import { TriggerGlyph, type InspectorSelection } from "./ScheduledTaskInspector";

export type JournalFilter = "all" | "succeeded" | "attention" | "webhooks" | "upcoming";

function formatEpochTimeOfDay(
  epochMs: number,
  timeZone: string,
  timestampFormat: TimestampFormat,
): string {
  const parts = getZonedParts(epochMs, timeZone);
  return formatTimeOfDay(
    `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`,
    timestampFormat,
  );
}

type JournalBadgeVariant =
  | "default"
  | "secondary"
  | "outline"
  | "success"
  | "warning"
  | "error"
  | "info";

function journalStatusBadge(
  item: ScheduledTimelineItem,
  gt: ReturnType<typeof useGT>,
): { readonly label: string; readonly variant: JournalBadgeVariant } {
  switch (item.status) {
    case "running":
      return { label: gt("Running"), variant: "default" };
    case "succeeded":
      return { label: gt("Succeeded"), variant: "success" };
    case "failed":
      return { label: gt("Failed"), variant: "error" };
    case "needs_attention":
      return { label: gt("Needs attention"), variant: "warning" };
    case "queued":
      return { label: gt("Queued"), variant: "info" };
    case "waiting":
      return { label: gt("Waiting"), variant: "info" };
    case "scheduled":
      return { label: gt("Upcoming"), variant: "default" };
    case "paused":
      return { label: gt("Paused"), variant: "secondary" };
    case "interrupted":
      return { label: gt("Interrupted"), variant: "secondary" };
    case "cancelled":
      return { label: gt("Cancelled"), variant: "secondary" };
  }
}

export function ScheduledJournalView({
  timeZone,
  nowMs,
  timestampFormat,
  items,
  taskRefs,
  projectByKey,
  selectedId,
  refreshing,
  canOperate,
  onRefresh,
  onSelect,
  onRunNow,
  onOpenThread,
}: {
  readonly timeZone: string;
  readonly nowMs: number;
  readonly timestampFormat: TimestampFormat;
  readonly items: readonly ScheduledTimelineItem[];
  readonly taskRefs: readonly ScheduledTaskRef[];
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly selectedId: string | null;
  readonly refreshing: boolean;
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
  readonly onRefresh: () => void;
  readonly onSelect: (selection: InspectorSelection) => void;
  readonly onRunNow: (environmentId: EnvironmentId, task: ScheduledTask) => Promise<void>;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const [filter, setFilter] = useState<JournalFilter>("all");
  const [expandedPromptIds, setExpandedPromptIds] = useState<ReadonlySet<string>>(() => new Set());
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);

  const taskByKey = new Map<string, ScheduledTaskRef>();
  for (const ref of taskRefs) {
    taskByKey.set(`${ref.environmentId}:${ref.task.id}`, ref);
  }

  const todayYmd = zonedDayKey(nowMs, timeZone);
  const yesterdayYmd = addDaysToYmd(todayYmd, -1);

  const formatDayHeading = (ymd: string) => {
    if (ymd === todayYmd) return gt("Today");
    if (ymd === yesterdayYmd) return gt("Yesterday");
    const { year, month, day } = parseYmd(ymd);
    return new Intl.DateTimeFormat(locale, {
      weekday: "long",
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(year, month - 1, day)));
  };

  const upcomingItems = items
    .filter((item) => item.status === "scheduled" && item.startedAtMs >= nowMs - 60_000)
    .toSorted((left, right) => left.startedAtMs - right.startedAtMs);

  const filteredRuns = items.filter((item) => {
    if (item.kind !== "run") return false;
    switch (filter) {
      case "all":
        return true;
      case "succeeded":
        return item.status === "succeeded";
      case "attention":
        return item.status === "failed" || item.status === "needs_attention";
      case "webhooks":
        return item.triggerKind === "webhook";
      case "upcoming":
        return false;
    }
  });

  const dayGroups = groupJournalItemsByDay(filteredRuns, timeZone);

  const togglePrompt = (id: string) => {
    setExpandedPromptIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectItem = (item: ScheduledTimelineItem) => {
    if (item.kind === "upcoming" && item.task) {
      onSelect({
        kind: "task",
        environmentId: item.environmentId,
        task: item.task,
        timeZone,
        item,
      });
      return;
    }
    onSelect({ kind: "run", item, timeZone });
  };

  const triggerRunNow = async (environmentId: EnvironmentId, task: ScheduledTask) => {
    const key = `${environmentId}:${task.id}`;
    setRunningTaskId(key);
    try {
      await onRunNow(environmentId, task);
    } finally {
      setRunningTaskId((current) => (current === key ? null : current));
    }
  };

  const filterOptions: ReadonlyArray<{ readonly id: JournalFilter; readonly label: string }> = [
    { id: "all", label: gt("All") },
    { id: "succeeded", label: gt("Succeeded") },
    { id: "attention", label: gt("Needs attention") },
    { id: "webhooks", label: gt("Webhooks") },
    { id: "upcoming", label: gt("Upcoming") },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <div className="flex flex-wrap items-center gap-1">
          {filterOptions.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setFilter(option.id)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                filter === option.id
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>

        <Button
          size="xs"
          variant="outline"
          disabled={refreshing}
          onClick={onRefresh}
          aria-label={gt("Refresh journal")}
        >
          <RefreshIcon refreshing={refreshing} />
          <span>
            <T>Refresh</T>
          </span>
        </Button>
      </div>

      {/* Main scroll feed */}
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-4xl space-y-6">
          {/* Up next section for All or Upcoming filter */}
          {(filter === "all" || filter === "upcoming") && upcomingItems.length > 0 ? (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <CalendarClockIcon className="size-3.5 text-primary" />
                  <span>
                    <T>Up next</T>
                  </span>
                </h2>
                <span className="text-2xs tabular-nums text-muted-foreground">
                  {filter === "upcoming"
                    ? gt("{count} upcoming runs", { count: upcomingItems.length })
                    : gt("Next {count} scheduled", {
                        count: Math.min(4, upcomingItems.length),
                      })}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {(filter === "upcoming" ? upcomingItems : upcomingItems.slice(0, 4)).map((item) => {
                  const taskRef = taskByKey.get(`${item.environmentId}:${item.taskId}`);
                  const project =
                    item.projectId === null
                      ? null
                      : (projectByKey.get(`${item.environmentId}:${item.projectId}`) ?? null);
                  const relative = formatScheduledRelativeLabel(
                    new Date(item.startedAtMs).toISOString(),
                    nowMs,
                    messages,
                  );
                  const timeStr = formatEpochTimeOfDay(item.startedAtMs, timeZone, timestampFormat);
                  const selected = selectedId === item.id;
                  const busy = runningTaskId === `${item.environmentId}:${item.taskId}`;

                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => selectItem(item)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          selectItem(item);
                        }
                      }}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors",
                        selected
                          ? "border-primary bg-primary/10"
                          : "border-border bg-card/60 hover:bg-accent/50",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        {project ? (
                          <ProjectFavicon project={project} className="size-4 shrink-0" />
                        ) : null}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <TriggerGlyph
                              type={item.triggerKind}
                              className="size-3 shrink-0 text-primary"
                            />
                            <span className="truncate text-xs font-medium text-foreground">
                              {item.taskTitle}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                            {relative ? (
                              <span className="font-medium text-primary">{relative}</span>
                            ) : null}
                            {relative ? <span>·</span> : null}
                            <span className="tabular-nums">{timeStr}</span>
                            {project ? (
                              <>
                                <span>·</span>
                                <span className="truncate">{project.title}</span>
                              </>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {taskRef && canOperate(item.environmentId) ? (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={busy}
                          aria-label={gt("Run {title} now", { title: item.taskTitle })}
                          onClick={(event) => {
                            event.stopPropagation();
                            void triggerRunNow(item.environmentId, taskRef.task);
                          }}
                        >
                          <PlayIcon className="size-3" />
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* Historical / active day groups */}
          {filter !== "upcoming" && dayGroups.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-card/40 px-6 py-12 text-center">
              <Clock3Icon className="size-7 text-muted-foreground/60" />
              <h3 className="mt-3 text-sm font-medium text-foreground">
                <T>No automation runs match this filter</T>
              </h3>
              <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                <T>
                  Scheduled task executions, webhook triggers, and manual runs appear here in
                  chronological order with duration, model, and summary details.
                </T>
              </p>
            </div>
          ) : null}

          {filter === "upcoming" && upcomingItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-card/40 px-6 py-12 text-center">
              <CalendarClockIcon className="size-7 text-muted-foreground/60" />
              <h3 className="mt-3 text-sm font-medium text-foreground">
                <T>No upcoming runs in this window</T>
              </h3>
              <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                <T>
                  Enable a fixed-time, interval, or one-time automation or create a new schedule to
                  see upcoming executions here.
                </T>
              </p>
            </div>
          ) : null}

          {dayGroups.map((group) => {
            const totalDurationLabel = formatDurationCompact(group.totalDurationMs);
            return (
              <section key={group.dayKey} className="space-y-2.5">
                {/* Day heading */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-1.5">
                  <h2 className="text-xs font-semibold text-foreground">
                    {formatDayHeading(group.dayKey)}
                  </h2>
                  <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                    <span className="tabular-nums">
                      {group.total === 1 ? gt("1 run") : gt("{count} runs", { count: group.total })}
                    </span>
                    {group.succeeded > 0 ? (
                      <Badge variant="success" size="sm">
                        {gt("{count} ok", { count: group.succeeded })}
                      </Badge>
                    ) : null}
                    {group.failed + group.attention > 0 ? (
                      <Badge variant="warning" size="sm">
                        {gt("{count} needs attention", {
                          count: group.failed + group.attention,
                        })}
                      </Badge>
                    ) : null}
                    {totalDurationLabel ? (
                      <span className="tabular-nums">{totalDurationLabel}</span>
                    ) : null}
                  </div>
                </div>

                {/* Day entries */}
                <div className="space-y-2">
                  {group.items.map((item) => {
                    const project =
                      item.projectId === null
                        ? null
                        : (projectByKey.get(`${item.environmentId}:${item.projectId}`) ?? null);
                    const taskRef = taskByKey.get(`${item.environmentId}:${item.taskId}`);
                    const statusBadge = journalStatusBadge(item, gt);
                    const startTime = formatEpochTimeOfDay(
                      item.startedAtMs,
                      timeZone,
                      timestampFormat,
                    );
                    const durationLabel = formatDurationCompact(item.durationMs);
                    const selected = selectedId === item.id;
                    const promptOpen = expandedPromptIds.has(item.id);
                    const busy = runningTaskId === `${item.environmentId}:${item.taskId}`;

                    return (
                      <article
                        key={item.id}
                        className={cn(
                          "group rounded-lg border transition-colors",
                          selected
                            ? "border-primary bg-primary/8"
                            : "border-border bg-card/55 hover:border-border/90 hover:bg-card",
                        )}
                      >
                        <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start sm:gap-3">
                          {/* Left timestamp rail */}
                          <div className="flex shrink-0 items-center gap-2 sm:w-20 sm:flex-col sm:items-start sm:gap-0.5">
                            <span className="text-xs font-medium tabular-nums text-foreground">
                              {startTime}
                            </span>
                            {durationLabel ? (
                              <span className="text-2xs tabular-nums text-muted-foreground">
                                {durationLabel}
                              </span>
                            ) : null}
                          </div>

                          {/* Entry body */}
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => selectItem(item)}
                                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                              >
                                {project ? (
                                  <ProjectFavicon project={project} className="size-4 shrink-0" />
                                ) : null}
                                <TriggerGlyph
                                  type={item.triggerKind}
                                  className="size-3.5 shrink-0 text-muted-foreground"
                                />
                                <span className="truncate text-sm font-medium text-foreground">
                                  {item.taskTitle}
                                </span>
                                {item.status === "needs_attention" ? (
                                  <ShieldAlertIcon className="size-3.5 shrink-0 text-warning-foreground" />
                                ) : item.status === "failed" ? (
                                  <AlertTriangleIcon className="size-3.5 shrink-0 text-destructive" />
                                ) : null}
                              </button>

                              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                <Badge variant={statusBadge.variant} size="sm">
                                  {statusBadge.label}
                                </Badge>
                                {item.model ? (
                                  <Badge variant="secondary" size="sm">
                                    <span className="font-mono text-muted-foreground">
                                      {item.model}
                                    </span>
                                  </Badge>
                                ) : null}
                              </div>
                            </div>

                            {/* Metadata line */}
                            <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                              {project ? <span>{project.title}</span> : null}
                              {project && taskRef ? <span>·</span> : null}
                              {taskRef ? (
                                <span>
                                  {formatCompactScheduleBadge(
                                    taskRef.task.schedule,
                                    timestampFormat,
                                    timeZone,
                                    messages,
                                    locale,
                                  )}
                                </span>
                              ) : null}
                              {item.threadTitle ? (
                                <>
                                  <span>·</span>
                                  <span className="truncate">{item.threadTitle}</span>
                                </>
                              ) : null}
                            </div>

                            {/* Assistant summary or error */}
                            {item.error ? (
                              <p className="rounded border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                                {item.error}
                              </p>
                            ) : item.summary ? (
                              <p className="line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
                                {item.summary}
                              </p>
                            ) : null}

                            {/* Collapsible prompt + quick actions */}
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                              {taskRef ? (
                                <button
                                  type="button"
                                  onClick={() => togglePrompt(item.id)}
                                  className="inline-flex items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
                                >
                                  {promptOpen ? (
                                    <ChevronDownIcon className="size-3" />
                                  ) : (
                                    <ChevronRightIcon className="size-3" />
                                  )}
                                  <span>{promptOpen ? gt("Hide prompt") : gt("Show prompt")}</span>
                                </button>
                              ) : (
                                <span />
                              )}

                              <div className="flex items-center gap-1.5">
                                {item.threadId !== null ? (
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => onOpenThread(item.environmentId, item.threadId!)}
                                  >
                                    <MessageSquareIcon className="size-3" />
                                    <span>
                                      <T>Open thread</T>
                                    </span>
                                  </Button>
                                ) : null}
                                {taskRef && canOperate(item.environmentId) ? (
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() =>
                                      void triggerRunNow(item.environmentId, taskRef.task)
                                    }
                                  >
                                    <PlayIcon className="size-3" />
                                    <span>
                                      <T>Run again</T>
                                    </span>
                                  </Button>
                                ) : null}
                                <Button size="xs" variant="ghost" onClick={() => selectItem(item)}>
                                  <span>
                                    <T>Details</T>
                                  </span>
                                </Button>
                              </div>
                            </div>

                            {promptOpen && taskRef ? (
                              <pre className="whitespace-pre-wrap rounded-md border border-border bg-muted/40 p-2.5 font-sans text-xs text-muted-foreground">
                                {taskRef.task.prompt}
                              </pre>
                            ) : null}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
