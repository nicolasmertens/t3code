import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, HumanTask, ScopedThreadRef } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, msg, useGT, useMessages } from "gt-react";
import {
  CheckSquareIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  ListChecksIcon,
  PlusIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { type FormEvent, useState } from "react";

import { cn } from "~/lib/utils";
import {
  browneCoordinationEnvironment,
  refreshBrowneCoordinationQueries,
  useConnectedHumanTasks,
} from "../../state/browneCoordination";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  scheduleUndoableSubmit,
  useUndoableSubmissionKeys,
} from "../chat/useUndoableDecisionSubmit";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

function humanTaskUndoKey(environmentId: EnvironmentId, taskId: HumanTask["id"]): string {
  return `human-task:${environmentId}:${taskId}`;
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  return /^https?:\/\//i.test(url.trim());
}

export function SidebarHumanTasksShelf(props: {
  readonly activeThreadRef?: ScopedThreadRef | null | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { tasks } = useConnectedHumanTasks("open", connectedEnvironmentIds);
  const pendingUndoKeys = useUndoableSubmissionKeys();

  const createTask = useAtomCommand(browneCoordinationEnvironment.createTask);
  const completeTask = useAtomCommand(browneCoordinationEnvironment.completeTask);
  const dismissTask = useAtomCommand(browneCoordinationEnvironment.dismissTask);

  const [collapsed, setCollapsed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [linkActiveThread, setLinkActiveThread] = useState(true);
  const [submittingNew, setSubmittingNew] = useState(false);
  const [expandedTaskKeys, setExpandedTaskKeys] = useState<ReadonlySet<string>>(() => new Set());

  const visibleTasks = tasks.filter(
    ({ environmentId, task }) => !pendingUndoKeys.has(humanTaskUndoKey(environmentId, task.id)),
  );

  if (visibleTasks.length === 0 && !adding) {
    return null;
  }

  const toggleExpanded = (taskKey: string) => {
    setExpandedTaskKeys((prev) => {
      const next = new Set(prev);
      if (next.has(taskKey)) next.delete(taskKey);
      else next.add(taskKey);
      return next;
    });
  };

  const handleComplete = (environmentId: EnvironmentId, task: HumanTask) => {
    const key = humanTaskUndoKey(environmentId, task.id);
    const threadRef = task.threadId ? scopeThreadRef(environmentId, task.threadId) : null;
    scheduleUndoableSubmit({
      key,
      title:
        task.threadId !== null
          ? messages(msg("Completing task and waking thread in 6s"))
          : messages(msg("Completing task in 6s")),
      description: task.title,
      threadRef,
      undoLabel: messages(msg("Undo")),
      sendNowLabel: messages(msg("Send now")),
      onCommit: async () => {
        const result = await completeTask({
          environmentId,
          input: {
            taskId: task.id,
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

  const handleDismiss = async (environmentId: EnvironmentId, task: HumanTask) => {
    const result = await dismissTask({
      environmentId,
      input: { taskId: task.id },
    });
    if (result._tag === "Success") {
      refreshBrowneCoordinationQueries([environmentId]);
    }
  };

  const handleCreateSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed || submittingNew) return;
    const attachThread = linkActiveThread ? props.activeThreadRef : null;
    const targetEnvironmentId =
      attachThread?.environmentId ?? primaryEnvironmentId ?? connectedEnvironmentIds[0] ?? null;
    if (!targetEnvironmentId) return;

    setSubmittingNew(true);
    const result = await createTask({
      environmentId: targetEnvironmentId,
      input: {
        title: trimmed,
        ...(attachThread ? { threadId: attachThread.threadId } : {}),
      },
    });
    setSubmittingNew(false);
    if (result._tag === "Success") {
      setNewTitle("");
      setAdding(false);
      refreshBrowneCoordinationQueries([targetEnvironmentId]);
    }
  };

  return (
    <section
      aria-label={gt`Your tasks`}
      data-testid="sidebar-human-tasks-shelf"
      className="mx-2 mb-1.5 rounded-lg border border-sidebar-border/70 bg-muted/30 px-2 py-1.5 text-xs"
    >
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          className="flex min-w-0 cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-left font-medium text-sidebar-foreground/85 hover:text-sidebar-foreground"
        >
          {collapsed ? (
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <CheckSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">
            <T>Your tasks</T>
          </span>
          <span className="ml-0.5 rounded-full bg-sidebar-border/80 px-1.5 py-0.25 text-3xs font-semibold tabular-nums text-sidebar-foreground/80">
            {visibleTasks.length}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            size="icon-tiny"
            variant="ghost-muted"
            aria-label={adding ? gt`Close add task form` : gt`Add human task`}
            onClick={() => {
              setCollapsed(false);
              setAdding((prev) => !prev);
            }}
          >
            <PlusIcon />
          </Button>
          <Button
            size="icon-tiny"
            variant="ghost-muted"
            aria-label={gt`Open tasks and decisions`}
            render={<Link to="/decisions" />}
          >
            <ListChecksIcon />
          </Button>
        </div>
      </div>

      {!collapsed && adding ? (
        <form
          onSubmit={(event) => void handleCreateSubmit(event)}
          className="mt-1.5 flex flex-col gap-1.5 rounded-md border border-sidebar-border/60 bg-background/70 p-1.5"
        >
          <input
            type="text"
            value={newTitle}
            onChange={(event) => setNewTitle(event.target.value)}
            placeholder={gt`Add a follow-up task...`}
            aria-label={gt`New task title`}
            maxLength={200}
            className="w-full rounded border border-input bg-transparent px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          />
          {props.activeThreadRef ? (
            <label className="flex cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground select-none">
              <input
                type="checkbox"
                checked={linkActiveThread}
                onChange={(event) => setLinkActiveThread(event.target.checked)}
                className="size-3 rounded border-input accent-primary"
              />
              <span>
                <T>Wake active thread on completion</T>
              </span>
            </label>
          ) : null}
          <div className="flex items-center justify-end gap-1">
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              onClick={() => {
                setAdding(false);
                setNewTitle("");
              }}
            >
              <T>Cancel</T>
            </Button>
            <Button type="submit" size="micro" disabled={submittingNew || newTitle.trim() === ""}>
              {submittingNew ? <T>Adding...</T> : <T>Add</T>}
            </Button>
          </div>
        </form>
      ) : null}

      {!collapsed && visibleTasks.length > 0 ? (
        <ul className="mt-1.5 flex max-h-48 flex-col gap-1 overflow-y-auto">
          {visibleTasks.map(({ environmentId, task }) => {
            const taskKey = `${environmentId}:${task.id}`;
            const isExpanded = expandedTaskKeys.has(taskKey);
            const safeUrl = isSafeHttpUrl(task.actionUrl) ? task.actionUrl : null;
            return (
              <li
                key={taskKey}
                className="group/task flex flex-col gap-1 rounded-md px-1 py-1 hover:bg-sidebar-row-hover"
              >
                <div className="flex items-start gap-1.5">
                  <button
                    type="button"
                    aria-label={gt`Complete task ${task.title}`}
                    onClick={() => handleComplete(environmentId, task)}
                    className="mt-0.5 shrink-0 cursor-pointer rounded text-muted-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <SquareIcon className="size-3.5" />
                  </button>
                  <div className="min-w-0 flex-1">
                    {task.details ? (
                      <button
                        type="button"
                        onClick={() => toggleExpanded(taskKey)}
                        className="w-full cursor-pointer text-left font-medium text-sidebar-foreground hover:underline"
                      >
                        <span className={cn(!isExpanded && "line-clamp-2")}>{task.title}</span>
                      </button>
                    ) : (
                      <div className="line-clamp-2 font-medium text-sidebar-foreground">
                        {task.title}
                      </div>
                    )}
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                      {task.threadId ? (
                        <Link
                          to="/$environmentId/$threadId"
                          params={buildThreadRouteParams(
                            scopeThreadRef(environmentId, task.threadId),
                          )}
                          className="inline-flex items-center rounded bg-primary/10 px-1.5 py-0.25 text-3xs font-medium text-primary hover:bg-primary/15"
                        >
                          <T>Wakes thread</T>
                        </Link>
                      ) : null}
                      {safeUrl ? (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="inline-flex items-center gap-0.5 text-3xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                        >
                          <ExternalLinkIcon className="size-2.5" />
                          <span>
                            <T>Open</T>
                          </span>
                        </a>
                      ) : null}
                    </div>
                    {isExpanded && task.details ? (
                      <p className="mt-1 whitespace-pre-wrap text-2xs text-muted-foreground">
                        {task.details}
                      </p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    aria-label={gt`Dismiss task ${task.title}`}
                    onClick={() => void handleDismiss(environmentId, task)}
                    className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground/70 opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/task:opacity-100"
                  >
                    <XIcon className="size-3" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
