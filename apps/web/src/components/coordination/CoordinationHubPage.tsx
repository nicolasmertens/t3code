import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  ProjectId,
  ThreadId,
  type DecisionRecord,
  type EnvironmentId,
  type HumanTask,
  type TouchCollision,
} from "@t3tools/contracts";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { T, Var, msg, useGT, useMessages } from "gt-react";
import {
  CheckSquareIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GitCompareArrowsIcon,
  ListChecksIcon,
  PlusIcon,
  RotateCcwIcon,
  ScrollTextIcon,
  SearchIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { type FormEvent, useState } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import {
  browneCoordinationEnvironment,
  refreshBrowneCoordinationQueries,
  useConnectedDecisions,
  useConnectedHumanTasks,
  useConnectedTouches,
} from "../../state/browneCoordination";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  scheduleUndoableSubmit,
  useUndoableSubmissionKeys,
} from "../chat/useUndoableDecisionSubmit";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export type CoordinationHubTab = "tasks" | "decisions" | "touches";
export type HumanTaskStatusFilter = "open" | "completed" | "dismissed" | "all";

export interface CoordinationHubSearch {
  readonly tab?: CoordinationHubTab;
}

const VALID_TABS = new Set<CoordinationHubTab>(["tasks", "decisions", "touches"]);

export function validateCoordinationHubSearch(
  search: Record<string, unknown>,
): CoordinationHubSearch {
  const tab =
    typeof search.tab === "string" && VALID_TABS.has(search.tab as CoordinationHubTab)
      ? (search.tab as CoordinationHubTab)
      : undefined;
  return tab ? { tab } : {};
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  return /^https?:\/\//i.test(url.trim());
}

function formatTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function humanTaskUndoKey(environmentId: EnvironmentId, taskId: HumanTask["id"]): string {
  return `human-task:${environmentId}:${taskId}`;
}

export function CoordinationHubPage() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const search = validateCoordinationHubSearch(rawSearch);

  const { environments } = useEnvironments();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const operableEnvironments = useEnvironmentsWithScope(
    environments,
    AuthOrchestrationOperateScope,
  );
  const projects = useProjects();
  const threadShells = useVisibleThreadShells();

  const { tasks } = useConnectedHumanTasks("all", connectedEnvironmentIds);
  const { decisions } = useConnectedDecisions(connectedEnvironmentIds);
  const { claims, collisionsByScopedThreadKey } = useConnectedTouches(connectedEnvironmentIds);
  const pendingUndoKeys = useUndoableSubmissionKeys();

  const createTaskCmd = useAtomCommand(browneCoordinationEnvironment.createTask);
  const completeTaskCmd = useAtomCommand(browneCoordinationEnvironment.completeTask);
  const reopenTaskCmd = useAtomCommand(browneCoordinationEnvironment.reopenTask);
  const dismissTaskCmd = useAtomCommand(browneCoordinationEnvironment.dismissTask);
  const releaseTouchesCmd = useAtomCommand(browneCoordinationEnvironment.releaseTouches);
  const recordDecisionCmd = useAtomCommand(browneCoordinationEnvironment.recordDecision);

  const [tabState, setTabState] = useState<CoordinationHubTab>(search.tab ?? "tasks");
  const activeTab = search.tab ?? tabState;

  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<HumanTaskStatusFilter>("open");
  const [query, setQuery] = useState("");
  const [completionNotes, setCompletionNotes] = useState<Record<string, string>>({});
  const [expandedDecisionKeys, setExpandedDecisionKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  // Add task form state
  const [showAddTaskForm, setShowAddTaskForm] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDetails, setTaskDetails] = useState("");
  const [taskActionUrl, setTaskActionUrl] = useState("");
  const [taskThreadSelection, setTaskThreadSelection] = useState<string>("none");
  const [markWaitingOn, setMarkWaitingOn] = useState(false);
  const [savingTask, setSavingTask] = useState(false);

  // Record decision form state
  const [showRecordDecisionForm, setShowRecordDecisionForm] = useState(false);
  const [decisionThreadSelection, setDecisionThreadSelection] = useState<string>("none");
  const [decisionSummary, setDecisionSummary] = useState("");
  const [savingDecision, setSavingDecision] = useState(false);

  const setActiveTab = (nextTab: CoordinationHubTab) => {
    setTabState(nextTab);
    void navigate({
      to: "/decisions",
      search: { tab: nextTab },
      replace: true,
    });
  };

  const projectByKey = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    projectByKey.set(`${project.environmentId}:${project.id}`, project);
  }

  const normalizedQuery = query.trim().toLowerCase();

  const matchesProject = (environmentId: EnvironmentId, projectId: ProjectId | null): boolean => {
    if (projectFilter === "all") return true;
    if (projectId === null) return false;
    return `${environmentId}:${projectId}` === projectFilter;
  };

  const filteredTasks = tasks.filter(({ environmentId, task }) => {
    if (pendingUndoKeys.has(humanTaskUndoKey(environmentId, task.id))) return false;
    if (!matchesProject(environmentId, task.projectId)) return false;
    if (statusFilter !== "all" && task.status !== statusFilter) return false;
    if (!normalizedQuery) return true;
    const haystack = [
      task.title,
      task.details ?? "",
      task.threadTitle ?? "",
      task.completionNote ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });

  const filteredDecisions = decisions.filter(({ environmentId, decision }) => {
    if (!matchesProject(environmentId, decision.projectId)) return false;
    if (!normalizedQuery) return true;
    const entriesText = decision.entries
      .map((entry) => `${entry.header} ${entry.question} ${entry.answer}`)
      .join(" ");
    const haystack = [decision.summary, decision.threadTitle, decision.branch ?? "", entriesText]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });

  const filteredClaims = claims.filter(({ environmentId, claim }) => {
    if (!matchesProject(environmentId, claim.projectId)) return false;
    if (!normalizedQuery) return true;
    const haystack = [claim.threadTitle, claim.branch ?? "", claim.note ?? "", ...claim.touches]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });

  const handleCompleteTask = (environmentId: EnvironmentId, task: HumanTask) => {
    const taskKey = `${environmentId}:${task.id}`;
    const note = completionNotes[taskKey]?.trim() || undefined;
    const threadRef = task.threadId ? scopeThreadRef(environmentId, task.threadId) : null;
    scheduleUndoableSubmit({
      key: humanTaskUndoKey(environmentId, task.id),
      title:
        task.threadId !== null
          ? messages(msg("Completing task and waking thread in 6s"))
          : messages(msg("Completing task in 6s")),
      description: task.title,
      threadRef,
      undoLabel: messages(msg("Undo")),
      sendNowLabel: messages(msg("Send now")),
      onCommit: async () => {
        const result = await completeTaskCmd({
          environmentId,
          input: {
            taskId: task.id,
            ...(note ? { note } : {}),
            wakeThread: task.threadId !== null,
          },
        });
        if (result._tag === "Success") {
          refreshBrowneCoordinationQueries([environmentId]);
          if (result.value.task.wakeStatus === "failed") {
            toastManager.add({
              type: "warning",
              title: messages(msg("Task completed, but thread wake-up failed")),
              ...(result.value.task.wakeError ? { description: result.value.task.wakeError } : {}),
              data: { threadRef },
            });
          }
        }
      },
    });
  };

  const handleReopenTask = async (environmentId: EnvironmentId, task: HumanTask) => {
    const result = await reopenTaskCmd({
      environmentId,
      input: { taskId: task.id },
    });
    if (result._tag === "Success") {
      refreshBrowneCoordinationQueries([environmentId]);
    }
  };

  const handleDismissTask = async (environmentId: EnvironmentId, task: HumanTask) => {
    const result = await dismissTaskCmd({
      environmentId,
      input: { taskId: task.id },
    });
    if (result._tag === "Success") {
      refreshBrowneCoordinationQueries([environmentId]);
    }
  };

  const handleReleaseTouches = async (environmentId: EnvironmentId, threadId: ThreadId) => {
    const result = await releaseTouchesCmd({
      environmentId,
      input: { threadId },
    });
    if (result._tag === "Success") {
      refreshBrowneCoordinationQueries([environmentId]);
      toastManager.add({
        type: "success",
        title: messages(msg("Touches released")),
        data: { threadRef: scopeThreadRef(environmentId, threadId) },
      });
    }
  };

  const handleCreateTask = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedTitle = taskTitle.trim();
    if (!trimmedTitle || savingTask) return;

    const selectedShell =
      taskThreadSelection !== "none"
        ? threadShells.find((shell) => `${shell.environmentId}:${shell.id}` === taskThreadSelection)
        : undefined;
    const filteredProjectEnv =
      projectFilter !== "all" ? (projectFilter.split(":")[0] as EnvironmentId) : undefined;
    const filteredProjectId =
      projectFilter !== "all"
        ? (projectFilter.slice(projectFilter.indexOf(":") + 1) as ProjectId)
        : undefined;
    const targetEnvId =
      selectedShell?.environmentId ??
      filteredProjectEnv ??
      primaryEnvironmentId ??
      connectedEnvironmentIds[0] ??
      null;
    if (!targetEnvId) return;

    setSavingTask(true);
    const trimmedDetails = taskDetails.trim();
    const trimmedUrl = taskActionUrl.trim();
    const result = await createTaskCmd({
      environmentId: targetEnvId,
      input: {
        title: trimmedTitle,
        ...(trimmedDetails ? { details: trimmedDetails } : {}),
        ...(trimmedUrl ? { actionUrl: trimmedUrl } : {}),
        ...(selectedShell
          ? { threadId: selectedShell.id, projectId: selectedShell.projectId }
          : filteredProjectId
            ? { projectId: filteredProjectId }
            : {}),
        ...(selectedShell && markWaitingOn ? { markThreadWaiting: true } : {}),
      },
    });
    setSavingTask(false);
    if (result._tag === "Success") {
      setTaskTitle("");
      setTaskDetails("");
      setTaskActionUrl("");
      setTaskThreadSelection("none");
      setMarkWaitingOn(false);
      setShowAddTaskForm(false);
      refreshBrowneCoordinationQueries([targetEnvId]);
    }
  };

  const handleRecordDecision = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedSummary = decisionSummary.trim();
    if (!trimmedSummary || decisionThreadSelection === "none" || savingDecision) return;
    const selectedShell = threadShells.find(
      (shell) => `${shell.environmentId}:${shell.id}` === decisionThreadSelection,
    );
    if (!selectedShell) return;

    setSavingDecision(true);
    const result = await recordDecisionCmd({
      environmentId: selectedShell.environmentId,
      input: {
        threadId: selectedShell.id,
        summary: trimmedSummary,
      },
    });
    setSavingDecision(false);
    if (result._tag === "Success") {
      setDecisionSummary("");
      setDecisionThreadSelection("none");
      setShowRecordDecisionForm(false);
      refreshBrowneCoordinationQueries([selectedShell.environmentId]);
      toastManager.add({
        type: "success",
        title: messages(msg("Decision recorded")),
        data: {
          threadRef: scopeThreadRef(selectedShell.environmentId, selectedShell.id),
        },
      });
    }
  };

  const toggleDecisionExpanded = (key: string) => {
    setExpandedDecisionKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedProjectLabel =
    projectFilter === "all"
      ? gt`All projects`
      : (projectByKey.get(projectFilter)?.title ?? gt`Project`);

  const statusFilterLabels: Record<HumanTaskStatusFilter, string> = {
    open: gt`Open`,
    completed: gt`Completed`,
    dismissed: gt`Dismissed`,
    all: gt`All`,
  };

  const canOperateAny = operableEnvironments.size > 0 || connectedEnvironmentIds.length > 0;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="relative shrink-0 bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt`Coordination hub breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Tasks & Decisions</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>

          <div className="min-w-0 flex-1" />

          <div className="flex flex-wrap items-center gap-2 [-webkit-app-region:no-drag]">
            <ToggleGroup
              aria-label={gt`Coordination section`}
              variant="segmented"
              value={[activeTab]}
              onValueChange={(next) => {
                const value = next[0] as CoordinationHubTab | undefined;
                if (value && VALID_TABS.has(value)) setActiveTab(value);
              }}
            >
              <Toggle value="tasks">
                <CheckSquareIcon className="mr-1.5 size-3.5" />
                <span>
                  <T>Your tasks</T>
                </span>
              </Toggle>
              <Toggle value="decisions">
                <ScrollTextIcon className="mr-1.5 size-3.5" />
                <span>
                  <T>Decisions</T>
                </span>
              </Toggle>
              <Toggle value="touches">
                <GitCompareArrowsIcon className="mr-1.5 size-3.5" />
                <span>
                  <T>Active touches</T>
                </span>
              </Toggle>
            </ToggleGroup>

            {projects.length > 1 ? (
              <Select value={projectFilter} onValueChange={(val) => setProjectFilter(val ?? "all")}>
                <SelectTrigger size="sm" className="w-36" aria-label={gt`Project filter`}>
                  <SelectValue>{selectedProjectLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end">
                  <SelectItem value="all">{gt`All projects`}</SelectItem>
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

            {activeTab === "tasks" ? (
              <Select
                value={statusFilter}
                onValueChange={(val) => setStatusFilter((val as HumanTaskStatusFilter) ?? "open")}
              >
                <SelectTrigger size="sm" className="w-28" aria-label={gt`Task status filter`}>
                  <SelectValue>{statusFilterLabels[statusFilter]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end">
                  <SelectItem value="open">{gt`Open`}</SelectItem>
                  <SelectItem value="completed">{gt`Completed`}</SelectItem>
                  <SelectItem value="dismissed">{gt`Dismissed`}</SelectItem>
                  <SelectItem value="all">{gt`All`}</SelectItem>
                </SelectPopup>
              </Select>
            ) : null}

            <div className="w-44">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="sm"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={gt`Search...`}
                  aria-label={gt`Search coordination records`}
                />
              </InputGroup>
            </div>

            {activeTab === "tasks" && canOperateAny ? (
              <Button type="button" size="xs" onClick={() => setShowAddTaskForm((prev) => !prev)}>
                <PlusIcon className="size-3.5" />
                <span>
                  <T>New task</T>
                </span>
              </Button>
            ) : null}

            {activeTab === "decisions" && canOperateAny && threadShells.length > 0 ? (
              <Button
                type="button"
                size="xs"
                onClick={() => setShowRecordDecisionForm((prev) => !prev)}
              >
                <PlusIcon className="size-3.5" />
                <span>
                  <T>Record decision</T>
                </span>
              </Button>
            ) : null}
          </div>
        </WorkspacePageHeader>

        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
            {activeTab === "tasks" ? (
              <>
                {showAddTaskForm ? (
                  <form
                    onSubmit={(event) => void handleCreateTask(event)}
                    className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5 shadow-xs"
                  >
                    <div className="text-sm font-medium text-foreground">
                      <T>Add follow-up task</T>
                    </div>
                    <input
                      type="text"
                      value={taskTitle}
                      onChange={(event) => setTaskTitle(event.target.value)}
                      placeholder={gt`What needs your input or action?`}
                      aria-label={gt`Task title`}
                      maxLength={200}
                      className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                    <textarea
                      value={taskDetails}
                      onChange={(event) => setTaskDetails(event.target.value)}
                      placeholder={gt`Optional context or steps...`}
                      aria-label={gt`Task details`}
                      rows={2}
                      maxLength={4000}
                      className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="url"
                        value={taskActionUrl}
                        onChange={(event) => setTaskActionUrl(event.target.value)}
                        placeholder={gt`Optional URL (https://...)`}
                        aria-label={gt`Task action URL`}
                        className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                      />
                      <select
                        value={taskThreadSelection}
                        onChange={(event) => setTaskThreadSelection(event.target.value)}
                        aria-label={gt`Linked thread`}
                        className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <option value="none">{gt`No linked thread`}</option>
                        {threadShells.map((shell) => {
                          const key = `${shell.environmentId}:${shell.id}`;
                          return (
                            <option key={key} value={key}>
                              {shell.title}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                    {taskThreadSelection !== "none" ? (
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
                        <input
                          type="checkbox"
                          checked={markWaitingOn}
                          onChange={(event) => setMarkWaitingOn(event.target.checked)}
                          className="size-3.5 rounded border-input accent-primary"
                        />
                        <span>
                          <T>Move linked thread to Waiting On</T>
                        </span>
                      </label>
                    ) : null}
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        onClick={() => setShowAddTaskForm(false)}
                      >
                        <T>Cancel</T>
                      </Button>
                      <Button
                        type="submit"
                        size="xs"
                        disabled={savingTask || taskTitle.trim() === ""}
                      >
                        {savingTask ? <T>Adding...</T> : <T>Add task</T>}
                      </Button>
                    </div>
                  </form>
                ) : null}

                {filteredTasks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border/80 px-4 py-8 text-center text-sm text-muted-foreground">
                    <ListChecksIcon className="mx-auto mb-2 size-5 opacity-60" />
                    <T>No human tasks match the current filters.</T>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {filteredTasks.map(({ environmentId, task }) => {
                      const taskKey = `${environmentId}:${task.id}`;
                      const safeUrl = isSafeHttpUrl(task.actionUrl) ? task.actionUrl : null;
                      return (
                        <div
                          key={taskKey}
                          className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3.5"
                        >
                          <div className="flex items-start gap-2.5">
                            {task.status === "open" ? (
                              <button
                                type="button"
                                aria-label={gt`Complete task ${task.title}`}
                                onClick={() => handleCompleteTask(environmentId, task)}
                                className="mt-0.5 shrink-0 cursor-pointer rounded text-muted-foreground hover:text-primary"
                              >
                                <SquareIcon className="size-4" />
                              </button>
                            ) : (
                              <CheckSquareIcon className="mt-0.5 size-4 shrink-0 text-primary" />
                            )}

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={cn(
                                    "text-sm font-medium",
                                    task.status !== "open" && "text-muted-foreground line-through",
                                  )}
                                >
                                  {task.title}
                                </span>
                                <Badge size="sm" variant="secondary">
                                  {task.status === "open" ? (
                                    <T>Open</T>
                                  ) : task.status === "completed" ? (
                                    <T>Completed</T>
                                  ) : (
                                    <T>Dismissed</T>
                                  )}
                                </Badge>
                                {task.wakeStatus ? (
                                  <Badge
                                    size="sm"
                                    variant={
                                      task.wakeStatus === "failed" ? "destructive" : "secondary"
                                    }
                                  >
                                    {task.wakeStatus === "sent" ? (
                                      <T>Woke thread</T>
                                    ) : task.wakeStatus === "queued" ? (
                                      <T>Queued wake</T>
                                    ) : task.wakeStatus === "failed" ? (
                                      <T>Wake failed</T>
                                    ) : (
                                      <T>No wake</T>
                                    )}
                                  </Badge>
                                ) : null}
                              </div>

                              {task.details ? (
                                <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">
                                  {task.details}
                                </p>
                              ) : null}

                              <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                                <span>{formatTimestamp(task.createdAt)}</span>
                                {task.threadId ? (
                                  <Link
                                    to="/$environmentId/$threadId"
                                    params={buildThreadRouteParams(
                                      scopeThreadRef(environmentId, task.threadId),
                                    )}
                                    className="font-medium text-primary underline-offset-2 hover:underline"
                                  >
                                    {task.threadTitle ?? gt`Open thread`}
                                  </Link>
                                ) : null}
                                {safeUrl ? (
                                  <a
                                    href={safeUrl}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                    className="inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline"
                                  >
                                    <ExternalLinkIcon className="size-3" />
                                    <T>Open link</T>
                                  </a>
                                ) : null}
                              </div>

                              {task.completionNote ? (
                                <div className="mt-1.5 rounded bg-muted/40 px-2 py-1 text-xs text-foreground">
                                  <T>
                                    Note: <Var>{task.completionNote}</Var>
                                  </T>
                                </div>
                              ) : null}

                              {task.status === "open" ? (
                                <div className="mt-2 flex items-center gap-2">
                                  <input
                                    type="text"
                                    value={completionNotes[taskKey] ?? ""}
                                    onChange={(event) =>
                                      setCompletionNotes((prev) => ({
                                        ...prev,
                                        [taskKey]: event.target.value,
                                      }))
                                    }
                                    placeholder={gt`Optional completion note sent on wake...`}
                                    aria-label={gt`Completion note for ${task.title}`}
                                    className="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                                  />
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    onClick={() => handleCompleteTask(environmentId, task)}
                                  >
                                    <T>Done</T>
                                  </Button>
                                </div>
                              ) : null}
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              {task.status === "open" ? (
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost-muted"
                                  aria-label={gt`Dismiss task ${task.title}`}
                                  onClick={() => void handleDismissTask(environmentId, task)}
                                >
                                  <XIcon />
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost-muted"
                                  aria-label={gt`Reopen task ${task.title}`}
                                  onClick={() => void handleReopenTask(environmentId, task)}
                                >
                                  <RotateCcwIcon className="size-3.5" />
                                  <span>
                                    <T>Reopen</T>
                                  </span>
                                </Button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            ) : null}

            {activeTab === "decisions" ? (
              <>
                {showRecordDecisionForm ? (
                  <form
                    onSubmit={(event) => void handleRecordDecision(event)}
                    className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5 shadow-xs"
                  >
                    <div className="text-sm font-medium text-foreground">
                      <T>Record decision</T>
                    </div>
                    <select
                      value={decisionThreadSelection}
                      onChange={(event) => setDecisionThreadSelection(event.target.value)}
                      aria-label={gt`Thread for decision`}
                      className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <option value="none">{gt`Select a thread...`}</option>
                      {threadShells.map((shell) => {
                        const key = `${shell.environmentId}:${shell.id}`;
                        return (
                          <option key={key} value={key}>
                            {shell.title}
                          </option>
                        );
                      })}
                    </select>
                    <input
                      type="text"
                      value={decisionSummary}
                      onChange={(event) => setDecisionSummary(event.target.value)}
                      placeholder={gt`Decision summary (e.g. Use PostgreSQL instead of SQLite)`}
                      aria-label={gt`Decision summary`}
                      maxLength={400}
                      className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        onClick={() => setShowRecordDecisionForm(false)}
                      >
                        <T>Cancel</T>
                      </Button>
                      <Button
                        type="submit"
                        size="xs"
                        disabled={
                          savingDecision ||
                          decisionThreadSelection === "none" ||
                          decisionSummary.trim() === ""
                        }
                      >
                        {savingDecision ? <T>Saving...</T> : <T>Save decision</T>}
                      </Button>
                    </div>
                  </form>
                ) : null}

                {filteredDecisions.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border/80 px-4 py-8 text-center text-sm text-muted-foreground">
                    <ScrollTextIcon className="mx-auto mb-2 size-5 opacity-60" />
                    <T>No recorded decisions match the current filters.</T>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {filteredDecisions.map(({ environmentId, decision }) => (
                      <DecisionCardRow
                        key={`${environmentId}:${decision.id}`}
                        environmentId={environmentId}
                        decision={decision}
                        expanded={expandedDecisionKeys.has(`${environmentId}:${decision.id}`)}
                        onToggle={() => toggleDecisionExpanded(`${environmentId}:${decision.id}`)}
                      />
                    ))}
                  </div>
                )}
              </>
            ) : null}

            {activeTab === "touches" ? (
              filteredClaims.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border/80 px-4 py-8 text-center text-sm text-muted-foreground">
                  <GitCompareArrowsIcon className="mx-auto mb-2 size-5 opacity-60" />
                  <T>No active touch claims match the current filters.</T>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {filteredClaims.map(({ environmentId, claim }) => {
                    const threadRef = scopeThreadRef(environmentId, claim.threadId);
                    const collisions =
                      collisionsByScopedThreadKey.get(scopedThreadKey(threadRef)) ?? [];
                    return (
                      <TouchClaimCardRow
                        key={`${environmentId}:${claim.threadId}`}
                        environmentId={environmentId}
                        threadTitle={claim.threadTitle}
                        threadId={claim.threadId}
                        branch={claim.branch}
                        note={claim.note}
                        updatedAt={claim.updatedAt}
                        touches={claim.touches}
                        collisions={collisions}
                        onRelease={() => void handleReleaseTouches(environmentId, claim.threadId)}
                      />
                    );
                  })}
                </div>
              )
            ) : null}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function DecisionCardRow(props: {
  readonly environmentId: EnvironmentId;
  readonly decision: DecisionRecord;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const { environmentId, decision } = props;
  const hasEntries = decision.entries.length > 0;
  return (
    <div className="rounded-xl border border-border bg-card p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge size="sm" variant="secondary">
              {decision.source === "user_input" ? (
                <T>Question</T>
              ) : decision.source === "approval_feedback" ? (
                <T>Approval feedback</T>
              ) : (
                <T>Recorded</T>
              )}
            </Badge>
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams(scopeThreadRef(environmentId, decision.threadId))}
              className="text-xs font-medium text-primary underline-offset-2 hover:underline"
            >
              {decision.threadTitle}
            </Link>
            {decision.branch ? (
              <span className="font-mono text-2xs text-muted-foreground">({decision.branch})</span>
            ) : null}
            <span className="text-xs text-muted-foreground">
              {formatTimestamp(decision.decidedAt)}
            </span>
          </div>
          <p className="mt-1 text-sm font-medium text-foreground">{decision.summary}</p>
        </div>

        {hasEntries ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-expanded={props.expanded}
            onClick={props.onToggle}
          >
            {props.expanded ? (
              <ChevronDownIcon className="size-3.5" />
            ) : (
              <ChevronRightIcon className="size-3.5" />
            )}
            <span>
              <T>Details</T>
            </span>
          </Button>
        ) : null}
      </div>

      {props.expanded && hasEntries ? (
        <div className="mt-2.5 flex flex-col gap-2 border-t border-border/60 pt-2.5">
          {decision.entries.map((entry) => (
            <div key={entry.questionId} className="rounded-md bg-muted/30 px-2.5 py-2 text-xs">
              <div className="font-medium text-foreground">{entry.header}</div>
              <div className="mt-0.5 text-muted-foreground">{entry.question}</div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">
                  <T>
                    Chosen: <Var>{entry.answer}</Var>
                  </T>
                </span>
                {entry.recommended ? (
                  <span className="text-muted-foreground">
                    <T>
                      (Recommended: <Var>{entry.recommended}</Var>)
                    </T>
                  </span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TouchClaimCardRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly branch: string | null;
  readonly note: string | null;
  readonly updatedAt: string;
  readonly touches: ReadonlyArray<string>;
  readonly collisions: ReadonlyArray<TouchCollision>;
  readonly onRelease: () => void;
}) {
  const gt = useGT();
  return (
    <div className="rounded-xl border border-border bg-card p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams(scopeThreadRef(props.environmentId, props.threadId))}
              className="text-sm font-medium text-primary underline-offset-2 hover:underline"
            >
              {props.threadTitle}
            </Link>
            {props.branch ? (
              <span className="font-mono text-xs text-muted-foreground">({props.branch})</span>
            ) : null}
            <span className="text-xs text-muted-foreground">
              {formatTimestamp(props.updatedAt)}
            </span>
            {props.collisions.length > 0 ? (
              <Badge size="sm" variant="warning">
                {gt`${{ count: props.collisions.length }} overlapping`}
              </Badge>
            ) : null}
          </div>

          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {props.touches.map((touch) => (
              <code
                key={touch}
                className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-xs text-foreground"
              >
                {touch}
              </code>
            ))}
          </div>

          {props.note ? <p className="mt-1.5 text-xs text-muted-foreground">{props.note}</p> : null}

          {props.collisions.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-warning-foreground">
              <span>
                <T>Overlaps with:</T>
              </span>
              {props.collisions.map((collision) => (
                <Link
                  key={`${collision.otherThreadId}:${collision.reason}`}
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(
                    scopeThreadRef(props.environmentId, collision.otherThreadId),
                  )}
                  className="rounded bg-warning/10 px-1.5 py-0.5 font-medium underline-offset-2 hover:underline"
                >
                  {collision.otherThreadTitle}
                </Link>
              ))}
            </div>
          ) : null}
        </div>

        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-label={gt`Release touches for ${props.threadTitle}`}
          onClick={props.onRelease}
        >
          <T>Release touches</T>
        </Button>
      </div>
    </div>
  );
}
