import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ScheduledTaskId,
  type ConditionWatchView,
  type ScheduledActivityEntry,
  type ScheduledActivityTriggerKind,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
  type ThreadId,
} from "@t3tools/contracts";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  CalendarIcon,
  GanttChartIcon,
  PlusIcon,
  ScrollTextIcon,
  SearchIcon,
  SettingsIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { conditionWatchEnvironment } from "../../state/conditionWatch";
import { useProjects } from "../../state/entities";
import { environmentIdsKey } from "../../state/environmentAtomList";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { scheduledActivityEnvironment } from "../../state/scheduledActivity";
import { useConnectedScheduledTasks } from "../../state/scheduledTasks";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  ScheduledTaskEditorDialog,
  type ScheduledTaskInitialSlot,
} from "../settings/ScheduledTasksSettings";
import { toDateTimeLocalValue } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  buildScheduledTimelineItems,
  getZonedParts,
  parseMinuteTickIso,
  rescheduleTaskSchedule,
  zonedDayKey,
  type ScheduledTaskRef,
  type ScheduledTimelineItem,
} from "./scheduledAutomations.logic";
import {
  ScheduledCalendarView,
  calendarVisibleRange,
  type CalendarMode,
} from "./ScheduledCalendarView";
import { ScheduledGanttView, ganttWindowRange, type GanttWindow } from "./ScheduledGanttView";
import { ScheduledJournalView } from "./ScheduledJournalView";
import { ScheduledTaskInspector, type InspectorSelection } from "./ScheduledTaskInspector";

export type ScheduledAutomationsView = "calendar" | "gantt" | "journal";
export type TriggerFilter = "all" | "recurring" | "once" | "webhook";

export interface ScheduledAutomationsSearch {
  readonly view?: ScheduledAutomationsView;
  readonly calendarMode?: CalendarMode;
  readonly ganttWindow?: GanttWindow;
  readonly taskId?: ScheduledTaskId;
  readonly environmentId?: EnvironmentId;
}

const VALID_VIEWS = new Set<ScheduledAutomationsView>(["calendar", "gantt", "journal"]);
const VALID_CALENDAR_MODES = new Set<CalendarMode>(["day", "week", "month"]);
const VALID_GANTT_WINDOWS = new Set<GanttWindow>(["24h", "7d", "30d"]);

export function validateScheduledAutomationsSearch(
  search: Record<string, unknown>,
): ScheduledAutomationsSearch {
  const view =
    typeof search.view === "string" && VALID_VIEWS.has(search.view as ScheduledAutomationsView)
      ? (search.view as ScheduledAutomationsView)
      : undefined;
  const calendarMode =
    typeof search.calendarMode === "string" &&
    VALID_CALENDAR_MODES.has(search.calendarMode as CalendarMode)
      ? (search.calendarMode as CalendarMode)
      : undefined;
  const ganttWindow =
    typeof search.ganttWindow === "string" &&
    VALID_GANTT_WINDOWS.has(search.ganttWindow as GanttWindow)
      ? (search.ganttWindow as GanttWindow)
      : undefined;
  const taskId =
    typeof search.taskId === "string" && search.taskId.trim().length > 0
      ? ScheduledTaskId.make(search.taskId.trim())
      : undefined;
  const environmentId =
    typeof search.environmentId === "string" && search.environmentId.trim().length > 0
      ? EnvironmentId.make(search.environmentId.trim())
      : undefined;
  return {
    ...(view ? { view } : {}),
    ...(calendarMode ? { calendarMode } : {}),
    ...(ganttWindow ? { ganttWindow } : {}),
    ...(taskId ? { taskId } : {}),
    ...(environmentId ? { environmentId } : {}),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

const connectedScheduledActivityAtom = Atom.family((compositeKey: string) => {
  const [envKey = "", from = "", to = ""] = compositeKey.split("\0");
  const ids = envKey === "" ? [] : (envKey.split("\n") as EnvironmentId[]);
  return Atom.make((get) =>
    ids.map((environmentId) =>
      get(
        scheduledActivityEnvironment.list({
          environmentId,
          input: { from, to, limit: 300 },
        }),
      ),
    ),
  ).pipe(Atom.withLabel(`web-connected-scheduled-activity:${compositeKey}`));
});

const connectedConditionWatchesAtom = Atom.family((envKey: string) => {
  const ids = envKey === "" ? [] : (envKey.split("\n") as EnvironmentId[]);
  return Atom.make((get) =>
    ids.map((environmentId) => get(conditionWatchEnvironment.list({ environmentId, input: {} }))),
  ).pipe(Atom.withLabel(`web-connected-condition-watches:${envKey}`));
});

function matchesTriggerFilter(
  triggerKind: ScheduledActivityTriggerKind,
  filter: TriggerFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "recurring":
      return triggerKind === "fixed_time" || triggerKind === "interval";
    case "once":
      return triggerKind === "once";
    case "webhook":
      return triggerKind === "webhook";
  }
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.closest("[role='dialog'], [role='menu'], [role='listbox']")) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function selectedTimelineId(selection: InspectorSelection | null): string | null {
  if (!selection) return null;
  if (selection.kind === "watch") return `watch:${selection.watch.threadId}`;
  if (selection.kind === "run") return selection.item.id;
  if (selection.item) return selection.item.id;
  return `task:${selection.environmentId}:${selection.task.id}`;
}

export function ScheduledAutomationsPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const search = validateScheduledAutomationsSearch(rawSearch);

  const nowMinuteIso = useNowMinute();
  const nowMs = parseMinuteTickIso(nowMinuteIso);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const browserTimeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const operableEnvironments = useEnvironmentsWithScope(
    environments,
    AuthOrchestrationOperateScope,
  );
  const projects = useProjects();
  const connectedTasks = useConnectedScheduledTasks();

  const [viewState, setViewState] = useState<ScheduledAutomationsView>(search.view ?? "calendar");
  const [calendarModeState, setCalendarModeState] = useState<CalendarMode>(
    search.calendarMode ?? "week",
  );
  const [ganttWindowState, setGanttWindowState] = useState<GanttWindow>(
    search.ganttWindow ?? "24h",
  );

  const activeView = search.view ?? viewState;
  const activeCalendarMode = search.calendarMode ?? calendarModeState;
  const activeGanttWindow = search.ganttWindow ?? ganttWindowState;

  const primaryTimeZone =
    (primaryEnvironmentId
      ? connectedTasks.timeZoneByEnvironment.get(primaryEnvironmentId)
      : undefined) ??
    connectedTasks.entries[0]?.timeZone ??
    browserTimeZone;

  const [anchorYmd, setAnchorYmd] = useState<string>(() => zonedDayKey(nowMs, primaryTimeZone));
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [triggerFilter, setTriggerFilter] = useState<TriggerFilter>("all");
  const [query, setQuery] = useState<string>("");
  const [manualSelection, setManualSelection] = useState<InspectorSelection | null | undefined>(
    undefined,
  );
  const [editorState, setEditorState] = useState<{
    readonly environmentId: EnvironmentId;
    readonly task: ScheduledTask | null;
    readonly initialSlot?: ScheduledTaskInitialSlot | undefined;
  } | null>(null);

  const updateRouteSearch = (patch: Partial<ScheduledAutomationsSearch>) => {
    void navigate({
      to: "/scheduled",
      search: {
        ...search,
        ...patch,
      },
      replace: true,
    });
  };

  const setActiveView = (nextView: ScheduledAutomationsView) => {
    setViewState(nextView);
    updateRouteSearch({ view: nextView });
  };

  const setActiveCalendarMode = (nextMode: CalendarMode) => {
    setCalendarModeState(nextMode);
    updateRouteSearch({ calendarMode: nextMode });
  };

  const setActiveGanttWindow = (nextWindow: GanttWindow) => {
    setGanttWindowState(nextWindow);
    updateRouteSearch({ ganttWindow: nextWindow });
  };

  // Keyboard shortcuts 1 / 2 / 3 to switch views when not typing.
  const handleGlobalKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (isCommandPaletteOpen() || isTerminalFocused() || isEditableKeyboardTarget(event.target)) {
      return;
    }
    if (event.key === "1") {
      event.preventDefault();
      setActiveView("calendar");
    } else if (event.key === "2") {
      event.preventDefault();
      setActiveView("gantt");
    } else if (event.key === "3") {
      event.preventDefault();
      setActiveView("journal");
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers global 1/2/3 view shortcuts while mounted
  useEffect(() => {
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  // Build visible range [rangeStartMs, rangeEndMs] for timeline expansion + stable activity query bounds.
  const { rangeStartMs, rangeEndMs } = (() => {
    if (activeView === "calendar") {
      const range = calendarVisibleRange(anchorYmd, activeCalendarMode, primaryTimeZone);
      return {
        rangeStartMs: range.rangeStartMs - DAY_MS,
        rangeEndMs: range.rangeEndMs + DAY_MS,
      };
    }
    if (activeView === "gantt") {
      const range = ganttWindowRange(activeGanttWindow, 0, nowMs);
      return {
        rangeStartMs: range.startMs - DAY_MS,
        rangeEndMs: range.endMs + DAY_MS,
      };
    }
    return {
      rangeStartMs: nowMs - 14 * DAY_MS,
      rangeEndMs: nowMs + 7 * DAY_MS,
    };
  })();

  // Round query bounds to whole UTC days so 60s ticks never churn activity requests.
  const queryFromIso = new Date(Math.floor(rangeStartMs / DAY_MS) * DAY_MS).toISOString();
  const queryToIso = new Date(Math.ceil((rangeEndMs + DAY_MS) / DAY_MS) * DAY_MS).toISOString();
  const envKey = environmentIdsKey(connectedEnvironmentIds);
  const activityAtomKey = `${envKey}\0${queryFromIso}\0${queryToIso}`;

  const activityResults = useAtomValue(connectedScheduledActivityAtom(activityAtomKey));
  const watchResults = useAtomValue(connectedConditionWatchesAtom(envKey));

  const activityRefreshing = activityResults.some((res) => res._tag === "Initial");

  const projectByKey = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    projectByKey.set(`${project.environmentId}:${project.id}`, project);
  }

  const environmentLabelById = new Map<EnvironmentId, string>();
  for (const env of environments) {
    environmentLabelById.set(env.environmentId, env.label);
  }

  const allActivitiesByEnv = new Map<EnvironmentId, ScheduledActivityEntry[]>();
  for (let i = 0; i < connectedEnvironmentIds.length; i += 1) {
    const envId = connectedEnvironmentIds[i]!;
    const res = activityResults[i];
    if (!res) continue;
    const data = AsyncResult.getOrElse(res, () => null);
    if (!data) continue;
    allActivitiesByEnv.set(envId, [...data.entries]);
  }

  const allWatches: Array<{
    readonly environmentId: EnvironmentId;
    readonly watch: ConditionWatchView;
  }> = [];
  for (let i = 0; i < connectedEnvironmentIds.length; i += 1) {
    const envId = connectedEnvironmentIds[i]!;
    const res = watchResults[i];
    if (!res) continue;
    const data = AsyncResult.getOrElse(res, () => null);
    if (!data) continue;
    for (const watch of data.watches) {
      allWatches.push({ environmentId: envId, watch });
    }
  }

  const normalizedQuery = query.trim().toLocaleLowerCase();

  const matchesTaskOrActivity = (input: {
    readonly environmentId: EnvironmentId;
    readonly projectId: string | null;
    readonly triggerKind: ScheduledActivityTriggerKind;
    readonly title: string;
    readonly prompt?: string | undefined;
  }): boolean => {
    if (projectFilter !== "all") {
      if (`${input.environmentId}:${input.projectId ?? ""}` !== projectFilter) {
        return false;
      }
    }
    if (!matchesTriggerFilter(input.triggerKind, triggerFilter)) {
      return false;
    }
    if (normalizedQuery) {
      const projTitle =
        input.projectId !== null
          ? (projectByKey.get(`${input.environmentId}:${input.projectId}`)?.title ?? "")
          : "";
      const haystack = `${input.title} ${input.prompt ?? ""} ${projTitle}`.toLocaleLowerCase();
      if (!haystack.includes(normalizedQuery)) {
        return false;
      }
    }
    return true;
  };

  const allTaskRefs: ScheduledTaskRef[] = connectedTasks.entries.map((entry) => ({
    environmentId: entry.environmentId,
    task: entry.task,
    timeZone: entry.timeZone ?? primaryTimeZone,
  }));

  const filteredTaskRefs = allTaskRefs.filter((ref) =>
    matchesTaskOrActivity({
      environmentId: ref.environmentId,
      projectId: ref.task.projectId,
      triggerKind: ref.task.schedule.type,
      title: ref.task.title,
      prompt: ref.task.prompt,
    }),
  );

  const filteredActivitiesByEnv = new Map<EnvironmentId, ScheduledActivityEntry[]>();
  for (const [envId, entries] of allActivitiesByEnv) {
    const matched: ScheduledActivityEntry[] = [];
    for (const entry of entries) {
      if (
        matchesTaskOrActivity({
          environmentId: envId,
          projectId: entry.projectId,
          triggerKind: entry.triggerKind,
          title: entry.taskTitle,
        })
      ) {
        matched.push(entry);
      }
    }
    if (matched.length > 0) {
      filteredActivitiesByEnv.set(envId, matched);
    }
  }

  const timelineItems = buildScheduledTimelineItems({
    taskRefs: filteredTaskRefs,
    activityEntriesByEnvironment: filteredActivitiesByEnv,
    rangeStartMs,
    rangeEndMs,
    fallbackTimeZone: primaryTimeZone,
    nowMs,
  });

  // Resolve live inspector selection so task edits / toggles update the drawer live.
  const resolvedSelection: InspectorSelection | null = (() => {
    const candidate: InspectorSelection | null = (() => {
      if (manualSelection !== undefined) return manualSelection;
      if (!search.taskId) return null;
      const found = allTaskRefs.find(
        (ref) =>
          ref.task.id === search.taskId &&
          (!search.environmentId || ref.environmentId === search.environmentId),
      );
      if (!found) return null;
      return {
        kind: "task",
        environmentId: found.environmentId,
        task: found.task,
        timeZone: found.timeZone,
      };
    })();
    if (!candidate) return null;
    if (candidate.kind === "task") {
      const liveTask = allTaskRefs.find(
        (ref) => ref.environmentId === candidate.environmentId && ref.task.id === candidate.task.id,
      );
      if (!liveTask) return null;
      return {
        ...candidate,
        task: liveTask.task,
        timeZone: liveTask.timeZone,
      };
    }
    if (candidate.kind === "watch") {
      const liveWatch = allWatches.find(
        (entry) =>
          entry.environmentId === candidate.environmentId &&
          entry.watch.threadId === candidate.watch.threadId,
      );
      return liveWatch ? { ...candidate, watch: liveWatch.watch } : null;
    }
    const matchingItem = timelineItems.find((it) => it.id === candidate.item.id);
    if (matchingItem) {
      return { ...candidate, item: matchingItem };
    }
    const liveTask = allTaskRefs.find(
      (ref) =>
        ref.environmentId === candidate.item.environmentId && ref.task.id === candidate.item.taskId,
    );
    return {
      ...candidate,
      item: {
        ...candidate.item,
        task: liveTask?.task ?? candidate.item.task,
      },
    };
  })();

  const recentRunsForSelectedTask: ScheduledTimelineItem[] = (() => {
    if (!resolvedSelection || resolvedSelection.kind === "watch") return [];
    const targetEnvId =
      resolvedSelection.kind === "task"
        ? resolvedSelection.environmentId
        : resolvedSelection.item.environmentId;
    const targetTaskId =
      resolvedSelection.kind === "task" ? resolvedSelection.task.id : resolvedSelection.item.taskId;
    return timelineItems
      .filter(
        (item) =>
          item.kind === "run" && item.environmentId === targetEnvId && item.taskId === targetTaskId,
      )
      .toSorted((left, right) => right.startedAtMs - left.startedAtMs)
      .slice(0, 8);
  })();

  const refreshAllData = () => {
    for (const envId of connectedEnvironmentIds) {
      appAtomRegistry.refresh(
        scheduledActivityEnvironment.list({
          environmentId: envId,
          input: {
            from: queryFromIso,
            to: queryToIso,
            limit: 300,
          },
        }),
      );
      appAtomRegistry.refresh(
        conditionWatchEnvironment.list({
          environmentId: envId,
          input: {},
        }),
      );
    }
  };

  const canOperate = (environmentId: EnvironmentId) => operableEnvironments.has(environmentId);

  const runScheduledNowCmd = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled-automations:run-now",
  });
  const setEnabledCmd = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled-automations:set-enabled",
  });
  const deleteTaskCmd = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled-automations:delete",
  });
  const upsertTaskCmd = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled-automations:upsert",
  });

  const showCommandError = (title: string, err: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: thrownErrorMessage(err),
      }),
    );
  };

  const handleRunNow = async (environmentId: EnvironmentId, task: ScheduledTask) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    const result = await runScheduledNowCmd({ environmentId, input: { id: task.id } });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        showCommandError(gt("Could not run automation"), squashAtomCommandFailure(result));
      }
      return;
    }
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt("Started {title}", { title: task.title }),
      }),
    );
    refreshAllData();
  };

  const handleToggleEnabled = async (
    environmentId: EnvironmentId,
    task: ScheduledTask,
    enabled: boolean,
  ) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    const result = await setEnabledCmd({ environmentId, input: { id: task.id, enabled } });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        showCommandError(gt("Could not update automation"), squashAtomCommandFailure(result));
      }
    }
  };

  const handleDeleteTask = async (environmentId: EnvironmentId, task: ScheduledTask) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    const result = await deleteTaskCmd({ environmentId, input: { id: task.id } });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        showCommandError(gt("Could not delete automation"), squashAtomCommandFailure(result));
      }
      return;
    }
    setManualSelection(null);
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt("Deleted {title}", { title: task.title }),
      }),
    );
    refreshAllData();
  };

  const handleRescheduleItem = async (item: ScheduledTimelineItem, targetEpochMs: number) => {
    const taskRef = allTaskRefs.find(
      (ref) => ref.environmentId === item.environmentId && ref.task.id === item.taskId,
    );
    if (!taskRef) return;
    if (!readEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope)) return;
    const nextSchedule = rescheduleTaskSchedule(taskRef.task, targetEpochMs, taskRef.timeZone);
    if (!nextSchedule) return;

    const input: ScheduledTaskUpsertInput = {
      id: taskRef.task.id,
      requireExisting: true,
      title: taskRef.task.title,
      prompt: taskRef.task.prompt,
      enabled: taskRef.task.enabled,
      schedule: nextSchedule,
      projectId: taskRef.task.projectId,
      ...(taskRef.task.threadMode ? { threadMode: taskRef.task.threadMode } : {}),
      workspaceStrategy: taskRef.task.workspaceStrategy,
      modelSelection: taskRef.task.modelSelection,
      runtimeMode: taskRef.task.runtimeMode,
      interactionMode: taskRef.task.interactionMode,
      creationSource: "web",
    };

    const result = await upsertTaskCmd({ environmentId: item.environmentId, input });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        showCommandError(gt("Could not reschedule automation"), squashAtomCommandFailure(result));
      }
      return;
    }
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt("Rescheduled {title}", { title: taskRef.task.title }),
      }),
    );
    refreshAllData();
  };

  const handleQuickCreateAt = (epochMs: number) => {
    const targetEnvId =
      projectFilter !== "all"
        ? (projectFilter.split(":")[0] as EnvironmentId)
        : (primaryEnvironmentId ?? connectedEnvironmentIds[0] ?? null);
    if (!targetEnvId) return;
    const filteredProjectId =
      projectFilter !== "all" ? projectFilter.slice(projectFilter.indexOf(":") + 1) : undefined;
    const parts = getZonedParts(epochMs, primaryTimeZone);
    const timeOfDay = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
    setEditorState({
      environmentId: targetEnvId,
      task: null,
      initialSlot: {
        scheduleMode: "once",
        runAt: toDateTimeLocalValue(new Date(epochMs)),
        timeOfDay,
        weekdays: [parts.weekday],
        ...(filteredProjectId ? { projectId: filteredProjectId } : {}),
      },
    });
  };

  const handleOpenNewDialog = () => {
    const targetEnvId =
      projectFilter !== "all"
        ? (projectFilter.split(":")[0] as EnvironmentId)
        : (primaryEnvironmentId ?? connectedEnvironmentIds[0] ?? null);
    if (!targetEnvId) return;
    const filteredProjectId =
      projectFilter !== "all" ? projectFilter.slice(projectFilter.indexOf(":") + 1) : undefined;
    setEditorState({
      environmentId: targetEnvId,
      task: null,
      ...(filteredProjectId ? { initialSlot: { projectId: filteredProjectId } } : {}),
    });
  };

  const handleOpenThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };

  const createEnvId =
    projectFilter !== "all"
      ? (projectFilter.split(":")[0] as EnvironmentId)
      : (primaryEnvironmentId ?? connectedEnvironmentIds[0] ?? null);
  const canCreateAny =
    createEnvId !== null && operableEnvironments.has(createEnvId) && projects.length > 0;

  const selectedProjectLabel =
    projectFilter === "all"
      ? gt("All projects")
      : (projectByKey.get(projectFilter)?.title ?? gt("Project"));

  const triggerLabels: Record<TriggerFilter, string> = {
    all: gt("All triggers"),
    recurring: gt("Recurring"),
    once: gt("One-time"),
    webhook: gt("Webhook"),
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative shrink-0 bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt("Scheduled breadcrumb")}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Scheduled / Automations</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>

          <div className="min-w-0 flex-1" />

          {/* View switcher & filters */}
          <div className="flex flex-wrap items-center gap-2 [-webkit-app-region:no-drag]">
            <ToggleGroup
              aria-label={gt("Automation view mode")}
              variant="segmented"
              value={[activeView]}
              onValueChange={(next) => {
                const value = next[0] as ScheduledAutomationsView | undefined;
                if (value && VALID_VIEWS.has(value)) setActiveView(value);
              }}
            >
              <Toggle value="calendar" title={gt("Calendar (1)")}>
                <CalendarIcon className="mr-1.5 size-3.5" />
                <span>
                  <T>Calendar</T>
                </span>
              </Toggle>
              <Toggle value="gantt" title={gt("Gantt (2)")}>
                <GanttChartIcon className="mr-1.5 size-3.5" />
                <span>
                  <T>Gantt</T>
                </span>
              </Toggle>
              <Toggle value="journal" title={gt("Journal (3)")}>
                <ScrollTextIcon className="mr-1.5 size-3.5" />
                <span>
                  <T>Journal</T>
                </span>
              </Toggle>
            </ToggleGroup>

            {/* Project filter */}
            {projects.length > 1 ? (
              <Select value={projectFilter} onValueChange={(val) => setProjectFilter(val ?? "all")}>
                <SelectTrigger size="sm" className="w-36" aria-label={gt("Project filter")}>
                  <SelectValue>{selectedProjectLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end">
                  <SelectItem value="all">{gt("All projects")}</SelectItem>
                  {projects.map((proj) => {
                    const key = `${proj.environmentId}:${proj.id}`;
                    return (
                      <SelectItem key={key} value={key}>
                        {proj.title}
                      </SelectItem>
                    );
                  })}
                </SelectPopup>
              </Select>
            ) : null}

            {/* Trigger filter */}
            <Select
              value={triggerFilter}
              onValueChange={(val) => setTriggerFilter((val as TriggerFilter) ?? "all")}
            >
              <SelectTrigger size="sm" className="w-32" aria-label={gt("Trigger filter")}>
                <SelectValue>{triggerLabels[triggerFilter]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem value="all">{gt("All triggers")}</SelectItem>
                <SelectItem value="recurring">{gt("Recurring")}</SelectItem>
                <SelectItem value="once">{gt("One-time")}</SelectItem>
                <SelectItem value="webhook">{gt("Webhook")}</SelectItem>
              </SelectPopup>
            </Select>

            {/* Quick search */}
            <div className="hidden w-44 sm:block">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="sm"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={gt("Search automations...")}
                  aria-label={gt("Search automations")}
                />
              </InputGroup>
            </div>

            {canCreateAny ? (
              <Button size="xs" onClick={handleOpenNewDialog}>
                <PlusIcon className="size-3.5" />
                <span>
                  <T>New</T>
                </span>
              </Button>
            ) : null}

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt("Manage in Settings")}
                    render={<Link to="/settings/scheduled-tasks" />}
                  >
                    <SettingsIcon className="size-3.5" />
                  </Button>
                }
              />
              <TooltipPopup side="bottom">
                <T>Manage in Settings</T>
              </TooltipPopup>
            </Tooltip>
          </div>
        </WorkspacePageHeader>

        {/* Main workspace + slide-over Inspector */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {activeView === "calendar" ? (
              <ScheduledCalendarView
                mode={activeCalendarMode}
                anchorYmd={anchorYmd}
                timeZone={primaryTimeZone}
                nowMs={nowMs}
                timestampFormat={timestampFormat}
                items={timelineItems}
                taskRefs={filteredTaskRefs}
                watches={allWatches}
                projectByKey={projectByKey}
                selectedId={selectedTimelineId(resolvedSelection)}
                inspectorOpen={resolvedSelection !== null}
                onModeChange={setActiveCalendarMode}
                onAnchorChange={setAnchorYmd}
                onSelect={(next) => setManualSelection(next)}
                onQuickCreateAt={handleQuickCreateAt}
                onRescheduleItem={handleRescheduleItem}
                onRunNow={handleRunNow}
              />
            ) : activeView === "gantt" ? (
              <ScheduledGanttView
                windowKind={activeGanttWindow}
                timeZone={primaryTimeZone}
                nowMs={nowMs}
                timestampFormat={timestampFormat}
                taskRefs={filteredTaskRefs}
                items={timelineItems}
                projectByKey={projectByKey}
                selectedId={selectedTimelineId(resolvedSelection)}
                canOperate={canOperate}
                onWindowChange={setActiveGanttWindow}
                onSelect={(next) => setManualSelection(next)}
                onRunNow={handleRunNow}
                onToggleEnabled={handleToggleEnabled}
                onOpenThread={handleOpenThread}
              />
            ) : (
              <ScheduledJournalView
                timeZone={primaryTimeZone}
                nowMs={nowMs}
                timestampFormat={timestampFormat}
                items={timelineItems}
                taskRefs={filteredTaskRefs}
                projectByKey={projectByKey}
                selectedId={selectedTimelineId(resolvedSelection)}
                refreshing={activityRefreshing}
                canOperate={canOperate}
                onRefresh={refreshAllData}
                onSelect={(next) => setManualSelection(next)}
                onRunNow={handleRunNow}
                onOpenThread={handleOpenThread}
              />
            )}
          </div>

          {resolvedSelection ? (
            <ScheduledTaskInspector
              selection={resolvedSelection}
              recentRunsForTask={recentRunsForSelectedTask}
              projectByKey={projectByKey}
              environmentLabelById={environmentLabelById}
              canOperate={canOperate}
              timestampFormat={timestampFormat}
              nowMs={nowMs}
              onClose={() => setManualSelection(null)}
              onOpenThread={handleOpenThread}
              onRunNow={handleRunNow}
              onToggleEnabled={handleToggleEnabled}
              onEdit={(envId, task) => setEditorState({ environmentId: envId, task })}
              onDelete={handleDeleteTask}
            />
          ) : null}
        </div>
      </div>

      {editorState ? (
        <ScheduledTaskEditorDialog
          initialEnvironmentId={editorState.environmentId}
          task={editorState.task}
          initialSlot={editorState.initialSlot}
          onClose={() => {
            setEditorState(null);
            refreshAllData();
          }}
        />
      ) : null}
    </SidebarInset>
  );
}
