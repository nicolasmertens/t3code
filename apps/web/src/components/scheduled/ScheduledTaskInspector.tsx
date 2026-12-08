import type {
  ConditionWatchView,
  EnvironmentId,
  ScheduledTask,
  ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  Clock3Icon,
  EyeIcon,
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  RepeatIcon,
  ShieldAlertIcon,
  Trash2Icon,
  WebhookIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { ProjectFavicon } from "../ProjectFavicon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { formatDateTimeTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import {
  formatCompactScheduleBadge,
  formatDurationCompact,
  formatScheduledRelativeLabel,
  type ScheduledTimelineItem,
  type ScheduledTimelineStatus,
} from "./scheduledAutomations.logic";

export type InspectorSelection =
  | {
      readonly kind: "task";
      readonly environmentId: EnvironmentId;
      readonly task: ScheduledTask;
      readonly timeZone: string;
      readonly item?: ScheduledTimelineItem | undefined;
    }
  | {
      readonly kind: "run";
      readonly item: ScheduledTimelineItem;
      readonly timeZone: string;
    }
  | {
      readonly kind: "watch";
      readonly environmentId: EnvironmentId;
      readonly watch: ConditionWatchView;
      readonly timeZone: string;
    };

type InspectorBadgeVariant =
  | "default"
  | "secondary"
  | "outline"
  | "success"
  | "warning"
  | "error"
  | "info";

function statusPresentation(status: ScheduledTimelineStatus | "enabled" | "disabled"): {
  readonly label: string;
  readonly variant: InspectorBadgeVariant;
} {
  switch (status) {
    case "running":
      return { label: msg("Running"), variant: "default" };
    case "succeeded":
      return { label: msg("Succeeded"), variant: "success" };
    case "enabled":
      return { label: msg("Active"), variant: "success" };
    case "failed":
      return { label: msg("Failed"), variant: "error" };
    case "needs_attention":
      return { label: msg("Needs attention"), variant: "warning" };
    case "scheduled":
      return { label: msg("Scheduled"), variant: "outline" };
    case "paused":
    case "disabled":
      return { label: msg("Paused"), variant: "secondary" };
    case "queued":
    case "waiting":
      return { label: msg("Waiting"), variant: "info" };
    case "interrupted":
      return { label: msg("Interrupted"), variant: "secondary" };
    case "cancelled":
      return { label: msg("Skipped"), variant: "secondary" };
  }
}

export function TriggerGlyph({
  type,
  className,
}: {
  readonly type: "fixed_time" | "interval" | "once" | "webhook";
  readonly className?: string;
}) {
  switch (type) {
    case "webhook":
      return <WebhookIcon className={cn("size-3.5", className)} />;
    case "interval":
      return <RepeatIcon className={cn("size-3.5", className)} />;
    case "once":
      return <CalendarClockIcon className={cn("size-3.5", className)} />;
    case "fixed_time":
      return <Clock3Icon className={cn("size-3.5", className)} />;
  }
}

export function ScheduledTaskInspector({
  selection,
  recentRunsForTask,
  projectByKey,
  environmentLabelById,
  canOperate,
  timestampFormat,
  nowMs,
  onClose,
  onOpenThread,
  onRunNow,
  onToggleEnabled,
  onEdit,
  onDelete,
}: {
  readonly selection: InspectorSelection;
  readonly recentRunsForTask: readonly ScheduledTimelineItem[];
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
  readonly timestampFormat: TimestampFormat;
  readonly nowMs: number;
  readonly onClose: () => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  readonly onRunNow: (environmentId: EnvironmentId, task: ScheduledTask) => Promise<void>;
  readonly onToggleEnabled: (
    environmentId: EnvironmentId,
    task: ScheduledTask,
    enabled: boolean,
  ) => Promise<void>;
  readonly onEdit: (environmentId: EnvironmentId, task: ScheduledTask) => void;
  readonly onDelete: (environmentId: EnvironmentId, task: ScheduledTask) => Promise<void>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<"run" | "toggle" | "delete" | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window Escape key to dismiss inspector
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  if (selection.kind === "watch") {
    const { watch, environmentId } = selection;
    const envLabel = environmentLabelById.get(environmentId);
    return (
      <aside
        data-testid="scheduled-inspector"
        className="flex h-full w-full shrink-0 flex-col border-l border-border bg-card/70 sm:w-90"
      >
        <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <EyeIcon className="size-3.5 text-primary" />
              <span>
                <T>Condition watch</T>
              </span>
              {envLabel ? <span className="truncate">({envLabel})</span> : null}
            </div>
            <h2 className="mt-1 line-clamp-2 text-sm font-semibold text-foreground">
              {watch.condition}
            </h2>
          </div>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Close inspector")}
            onClick={onClose}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-4 p-4 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline">
                <span className="capitalize">{watch.status}</span>
              </Badge>
              <Badge variant="outline">{watch.judge}</Badge>
              {watch.sources.map((src) => (
                <Badge key={src} variant="secondary" size="sm">
                  <span className="font-mono">{src}</span>
                </Badge>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-background/70 p-3">
              <div>
                <div className="text-muted-foreground">
                  <T>Max wait until</T>
                </div>
                <div className="mt-0.5 font-medium">
                  {formatDateTimeTimestamp(watch.maxWaitUntil, timestampFormat)}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">
                  <T>Last checked</T>
                </div>
                <div className="mt-0.5 font-medium">
                  {watch.lastCheckedAt
                    ? formatRelativeTimeLabel(watch.lastCheckedAt, nowMs, messages) ||
                      gt("Just now")
                    : gt("Pending")}
                </div>
              </div>
            </div>

            {watch.lastError ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-destructive">
                {watch.lastError}
              </div>
            ) : null}

            <div className="space-y-2">
              <div className="font-medium text-muted-foreground">
                {gt("Held signals ({count})", { count: watch.held.length })}
              </div>
              {watch.held.length === 0 ? (
                <p className="text-muted-foreground">
                  <T>No holding signals recorded yet.</T>
                </p>
              ) : (
                watch.held.map((obs) => (
                  <div
                    key={`${obs.signalId}:${obs.judgedAt}`}
                    className="rounded-lg border border-border bg-background/60 p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                      <span className="font-mono">{obs.source}</span>
                      <span>{obs.eta ? gt("ETA: {eta}", { eta: obs.eta }) : obs.verdict}</span>
                    </div>
                    <div className="mt-1 font-medium text-foreground">{obs.summary}</div>
                    {obs.reason ? (
                      <div className="mt-0.5 text-muted-foreground">{obs.reason}</div>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </div>
        </ScrollArea>

        <div className="flex items-center gap-2 border-t border-border p-3">
          <Button
            size="sm"
            className="flex-1"
            onClick={() => onOpenThread(environmentId, watch.threadId)}
          >
            <MessageSquareIcon className="size-3.5" />
            <T>Open thread</T>
          </Button>
        </div>
      </aside>
    );
  }

  const task = selection.kind === "task" ? selection.task : selection.item.task;
  const item = selection.kind === "task" ? selection.item : selection.item;
  const environmentId =
    selection.kind === "task" ? selection.environmentId : selection.item.environmentId;
  const projectId = task?.projectId ?? item?.projectId ?? null;
  const threadId = task?.threadId ?? item?.threadId ?? null;
  const project = projectId ? (projectByKey.get(`${environmentId}:${projectId}`) ?? null) : null;
  const envLabel = environmentLabelById.get(environmentId);
  const title = task?.title ?? item?.taskTitle ?? gt("Scheduled automation");
  const triggerKind = task?.schedule.type ?? item?.triggerKind ?? "fixed_time";
  const effectiveStatus: ScheduledTimelineStatus | "enabled" | "disabled" =
    item?.status ?? (task ? (task.enabled ? "enabled" : "disabled") : "scheduled");
  const badgeStyle = statusPresentation(effectiveStatus);
  const operable = canOperate(environmentId);
  const deleteArmed = task !== null && confirmDeleteId === `${environmentId}:${task.id}`;

  const cadenceText = task
    ? formatCompactScheduleBadge(
        task.schedule,
        timestampFormat,
        selection.timeZone,
        messages,
        locale,
      )
    : triggerKind;

  const nextRunIso = task?.nextRunAt ?? null;
  const lastRunIso =
    item?.kind === "run" ? new Date(item.startedAtMs).toISOString() : (task?.lastRunAt ?? null);
  const durationText = formatDurationCompact(item?.durationMs);
  const latestSummary = item?.summary ?? recentRunsForTask[0]?.summary ?? null;
  const latestError = item?.error ?? task?.lastRunError ?? null;
  const modelLabel = item?.model ?? task?.modelSelection.model ?? null;
  const promptText = task?.prompt ?? item?.promptPreview ?? null;

  return (
    <aside
      data-testid="scheduled-inspector"
      className="flex h-full w-full shrink-0 flex-col border-l border-border bg-card/70 sm:w-90"
    >
      <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <TriggerGlyph type={triggerKind} />
            <span>{cadenceText}</span>
            {envLabel ? <span className="truncate">({envLabel})</span> : null}
          </div>
          <h2 className="mt-1 line-clamp-2 text-sm font-semibold text-foreground">{title}</h2>
        </div>
        <Button size="icon-xs" variant="ghost" aria-label={gt("Close inspector")} onClick={onClose}>
          <XIcon className="size-3.5" />
        </Button>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 p-4 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={badgeStyle.variant}>{messages(badgeStyle.label)}</Badge>
            {project ? (
              <Badge variant="secondary">
                <ProjectFavicon project={project} className="size-3" />
                <span className="max-w-36 truncate">{project.title}</span>
              </Badge>
            ) : null}
            {modelLabel ? (
              <Badge variant="outline" size="sm">
                <span className="max-w-44 truncate font-mono">{modelLabel}</span>
              </Badge>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-2.5 rounded-lg border border-border bg-background/70 p-3">
            <div>
              <div className="text-muted-foreground">
                {item?.kind === "run" ? <T>Run started</T> : <T>Last run</T>}
              </div>
              <div className="mt-0.5 font-medium text-foreground">
                {lastRunIso ? formatDateTimeTimestamp(lastRunIso, timestampFormat) : gt("Never")}
              </div>
            </div>
            <div>
              <div className="text-muted-foreground">
                {durationText ? <T>Duration</T> : <T>Next run</T>}
              </div>
              <div className="mt-0.5 font-medium text-foreground">
                {durationText
                  ? durationText
                  : nextRunIso
                    ? formatDateTimeTimestamp(nextRunIso, timestampFormat)
                    : triggerKind === "webhook"
                      ? gt("On webhook")
                      : gt("None")}
              </div>
            </div>
            {task ? (
              <>
                <div>
                  <div className="text-muted-foreground">
                    <T>Next scheduled</T>
                  </div>
                  <div className="mt-0.5 font-medium text-foreground">
                    {nextRunIso
                      ? formatScheduledRelativeLabel(nextRunIso, nowMs, messages)
                      : triggerKind === "webhook"
                        ? gt("Event driven")
                        : gt("Paused or finished")}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">
                    <T>Total runs</T>
                  </div>
                  <div className="mt-0.5 font-medium tabular-nums text-foreground">
                    {task.runCount}
                  </div>
                </div>
              </>
            ) : null}
          </div>

          {recentRunsForTask.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-muted-foreground">
                <span>
                  <T>Recent runs</T>
                </span>
                <span className="tabular-nums">{recentRunsForTask.length}</span>
              </div>
              <div className="flex items-center gap-1">
                {recentRunsForTask
                  .slice(0, 14)
                  .toReversed()
                  .map((run) => {
                    const color =
                      run.status === "succeeded"
                        ? "bg-success"
                        : run.status === "failed"
                          ? "bg-destructive"
                          : run.status === "needs_attention"
                            ? "bg-warning"
                            : run.status === "running"
                              ? "bg-primary animate-pulse"
                              : "bg-muted-foreground/40";
                    return (
                      <span
                        key={run.id}
                        aria-label={`${formatDateTimeTimestamp(new Date(run.startedAtMs).toISOString(), timestampFormat)} (${run.status})`}
                        className={cn(
                          "h-4 flex-1 rounded-xs transition-opacity hover:opacity-80",
                          color,
                        )}
                      />
                    );
                  })}
              </div>
            </div>
          ) : null}

          {latestError ? (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/35 bg-destructive/10 p-3 text-destructive">
              <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
              <div className="min-w-0 wrap-break-word">{latestError}</div>
            </div>
          ) : null}

          {latestSummary ? (
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 font-medium text-muted-foreground">
                {effectiveStatus === "needs_attention" ? (
                  <ShieldAlertIcon className="size-3.5 text-warning-foreground" />
                ) : (
                  <CheckCircle2Icon className="size-3.5 text-success-foreground" />
                )}
                <span>
                  <T>Latest outcome</T>
                </span>
              </div>
              <p className="rounded-lg border border-border bg-background/60 p-3 leading-relaxed text-foreground/90">
                {latestSummary}
              </p>
            </div>
          ) : null}

          {promptText ? (
            <div className="space-y-1">
              <div className="font-medium text-muted-foreground">
                <T>Prompt</T>
              </div>
              <p className="max-h-44 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-background/50 p-3 font-mono text-2xs leading-relaxed text-muted-foreground">
                {promptText}
              </p>
            </div>
          ) : null}
        </div>
      </ScrollArea>

      <div className="flex flex-col gap-2 border-t border-border p-3">
        <div className="flex items-center gap-1.5">
          {threadId ? (
            <Button
              size="sm"
              variant="default"
              className="flex-1"
              onClick={() => onOpenThread(environmentId, threadId)}
            >
              <MessageSquareIcon className="size-3.5" />
              <T>Open thread</T>
            </Button>
          ) : null}
          {task ? (
            <Button
              size="sm"
              variant={threadId ? "outline" : "default"}
              className={threadId ? undefined : "flex-1"}
              disabled={!operable || busyAction !== null || task.lastRunStatus === "running"}
              onClick={() => {
                setBusyAction("run");
                void onRunNow(environmentId, task).finally(() => setBusyAction(null));
              }}
            >
              <PlayIcon className="size-3.5" />
              <T>Run now</T>
            </Button>
          ) : null}
        </div>

        {task ? (
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              className="flex-1"
              disabled={!operable || busyAction !== null}
              onClick={() => {
                setBusyAction("toggle");
                void onToggleEnabled(environmentId, task, !task.enabled).finally(() =>
                  setBusyAction(null),
                );
              }}
            >
              {task.enabled ? (
                <>
                  <PauseIcon className="size-3" />
                  <T>Pause</T>
                </>
              ) : (
                <>
                  <PlayIcon className="size-3" />
                  <T>Resume</T>
                </>
              )}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              className="flex-1"
              disabled={!operable || busyAction !== null}
              onClick={() => onEdit(environmentId, task)}
            >
              <PencilIcon className="size-3" />
              <T>Edit</T>
            </Button>
            {deleteArmed ? (
              <Button
                size="xs"
                variant="destructive"
                disabled={!operable || busyAction !== null}
                onClick={() => {
                  setBusyAction("delete");
                  void onDelete(environmentId, task).finally(() => {
                    setBusyAction(null);
                    setConfirmDeleteId(null);
                  });
                }}
              >
                <T>Confirm</T>
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                disabled={!operable || busyAction !== null}
                aria-label={gt("Delete scheduled task")}
                onClick={() => setConfirmDeleteId(`${environmentId}:${task.id}`)}
              >
                <Trash2Icon className="size-3 text-destructive" />
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
