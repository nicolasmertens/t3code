import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  isScratchProject,
  selectMoveTargetProjects,
  type MoveTargetProject,
} from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ChevronDownIcon, FolderInputIcon, FolderPlusIcon, SearchIcon } from "lucide-react";
import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { getClientSettings } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";
import { useProjects, useQuietThreadShell, useServerConfigs } from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { ProjectFavicon } from "../ProjectFavicon";
import { Input } from "../ui/input";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

interface HeaderProjectMovePopoverProps {
  readonly activeProject: EnvironmentProject;
  readonly activeProjectName: string;
  readonly activeThreadEnvironmentId: EnvironmentId;
  readonly activeThreadId: ThreadId;
  readonly activeThreadTitle: string;
  readonly activeThreadTags: readonly string[];
  readonly isServerThread: boolean;
  readonly draftId: DraftId | null;
  readonly canOperateThread: boolean;
  readonly onNewThreadInProject: () => void;
}

/** Displays the project breadcrumb in ChatHeader with a move-to-project / promote popover. */
export function HeaderProjectMovePopover(props: HeaderProjectMovePopoverProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  const activeThreadRef = scopeThreadRef(props.activeThreadEnvironmentId, props.activeThreadId);
  const activeThreadShell = useQuietThreadShell(props.isServerThread ? activeThreadRef : null);
  const moveThreadToProject = useAtomCommand(projectEnvironment.moveThread, {
    reportFailure: false,
  });
  const createProjectFromThread = useAtomCommand(projectEnvironment.createFromThread, {
    reportFailure: false,
  });

  const serverConfig = serverConfigs.get(props.activeThreadEnvironmentId);
  const scratchWorkspaceRoot = serverConfig?.scratchWorkspaceRoot;

  let moveTargets: ReadonlyArray<MoveTargetProject> = [];
  let canTurnIntoProject = false;
  if (props.isServerThread && props.canOperateThread) {
    moveTargets = selectMoveTargetProjects({
      thread: activeThreadShell,
      projects,
      scratchWorkspaceRoot,
      supported: serverConfig?.environment.capabilities.threadProjectMove === true,
    });
    canTurnIntoProject =
      Boolean(activeThreadShell?.worktreePath) &&
      serverConfig?.environment.capabilities.threadProjectFromScratch === true &&
      isScratchProject(props.activeProject, scratchWorkspaceRoot);
  } else if (!props.isServerThread && props.draftId !== null) {
    moveTargets = projects
      .filter(
        (project) =>
          project.environmentId === props.activeThreadEnvironmentId &&
          project.id !== props.activeProject.id &&
          project.archivedAt == null &&
          !isScratchProject(project, scratchWorkspaceRoot),
      )
      .sort((left, right) =>
        left.title.localeCompare(right.title, undefined, { sensitivity: "base" }),
      )
      .map((project) => ({ id: project.id, name: project.title }));
  }

  const projectById = new Map<ProjectId, EnvironmentProject>();
  for (const project of projects) {
    if (project.environmentId === props.activeThreadEnvironmentId) {
      projectById.set(project.id, project);
    }
  }

  if (moveTargets.length === 0 && !canTurnIntoProject) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={gt("New thread in {project}", { project: props.activeProjectName })}
              onClick={props.onNewThreadInProject}
              className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <ProjectFavicon project={props.activeProject} className="size-3.5" />
          <MiddleTruncate
            data-slot="workspace-breadcrumb-text"
            value={props.activeProjectName}
            showTitle={false}
            variant="cap-aligned"
          />
        </TooltipTrigger>
        <TooltipPopup side="top">
          <T>
            New thread in <Var>{props.activeProjectName}</Var>
          </T>
        </TooltipPopup>
      </Tooltip>
    );
  }

  const normalizedQuery = query.trim().toLowerCase();
  const filteredTargets =
    normalizedQuery.length === 0
      ? moveTargets
      : moveTargets.filter((target) => target.name.toLowerCase().includes(normalizedQuery));

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setQuery("");
    }
  };

  const handleSelectProject = (target: MoveTargetProject) => {
    handleOpenChange(false);
    if (props.isServerThread) {
      void moveThreadToProject({
        environmentId: props.activeThreadEnvironmentId,
        input: { threadId: props.activeThreadId, projectId: target.id },
      }).then((result) => {
        if (result._tag === "Success") {
          if (result.value?.scheduled) {
            toastManager.add({
              type: "success",
              title: gt("Move scheduled"),
              description: gt("Moves to {project} when this turn finishes", {
                project: target.name,
              }),
            });
          } else {
            toastManager.add({
              type: "success",
              title: gt("Thread moved to project"),
              description: target.name,
            });
          }
        } else if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Could not move thread to project"),
              description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
            }),
          );
        }
      });
      return;
    }

    if (props.draftId === null) return;
    const targetProject = projectById.get(target.id);
    if (!targetProject) return;
    const targetLogicalKey = deriveLogicalProjectKeyFromSettings(
      targetProject,
      selectProjectGroupingSettings(getClientSettings()),
    );
    useComposerDraftStore
      .getState()
      .setLogicalProjectDraftThreadId(
        targetLogicalKey,
        scopeProjectRef(targetProject.environmentId, targetProject.id),
        props.draftId,
        { tags: props.activeThreadTags },
      );
    toastManager.add({
      type: "success",
      title: gt("Thread moved to project"),
      description: target.name,
    });
  };

  const handleTurnIntoProject = () => {
    handleOpenChange(false);
    void createProjectFromThread({
      environmentId: props.activeThreadEnvironmentId,
      input: { threadId: props.activeThreadId },
    }).then((result) => {
      if (result._tag === "Success") {
        if (result.value?.scheduled) {
          toastManager.add({
            type: "success",
            title: gt("Project creation scheduled"),
            description: gt("Turns into a project when this turn finishes"),
          });
        } else {
          toastManager.add({
            type: "success",
            title: gt("Project created"),
            description: props.activeThreadTitle,
          });
        }
      } else if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not turn thread into a project"),
            description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
          }),
        );
      }
    });
  };

  const handleFilterKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      handleOpenChange(false);
      return;
    }
    if (event.key === "Enter" && filteredTargets.length > 0) {
      event.preventDefault();
      handleSelectProject(filteredTargets[0]!);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Tooltip disabled={open}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-header-project-move-trigger
                  aria-label={gt("Move to project")}
                  className="group/project-move inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [-webkit-app-region:no-drag]"
                />
              }
            />
          }
        >
          <ProjectFavicon project={props.activeProject} className="size-3.5" />
          <MiddleTruncate
            data-slot="workspace-breadcrumb-text"
            value={props.activeProjectName}
            showTitle={false}
            variant="cap-aligned"
          />
          <ChevronDownIcon
            aria-hidden
            className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/project-move:opacity-100 group-focus-visible/project-move:opacity-100"
          />
        </TooltipTrigger>
        <TooltipPopup side="top">{gt("Move to project")}</TooltipPopup>
      </Tooltip>
      <PopoverPopup
        align="start"
        side="bottom"
        padding="none"
        className="w-64 overflow-hidden"
        onClick={(event) => event.stopPropagation()}
      >
        {moveTargets.length > 0 ? (
          <>
            <div className="border-b border-border/70 p-2">
              <div className="flex items-center gap-2 rounded-md border border-border px-2">
                <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <Input
                  autoFocus
                  size="sm"
                  unstyled
                  value={query}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  placeholder={gt("Filter projects...")}
                  aria-label={gt("Filter target projects")}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={handleFilterKeyDown}
                />
              </div>
            </div>
            {filteredTargets.length === 0 ? (
              <p className="px-3 py-3 text-center text-xs text-muted-foreground">
                <T>No available projects to move this thread into.</T>
              </p>
            ) : (
              <ul className="flex max-h-60 flex-col gap-0.5 overflow-y-auto p-1">
                {filteredTargets.map((target) => {
                  const project = projectById.get(target.id);
                  return (
                    <li key={target.id} className="list-none">
                      <button
                        type="button"
                        data-testid={`header-move-target-${target.id}`}
                        onClick={() => handleSelectProject(target)}
                        className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm text-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        {project ? (
                          <ProjectFavicon project={project} className="size-3.5 shrink-0" />
                        ) : (
                          <FolderInputIcon
                            aria-hidden
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        )}
                        <span className="min-w-0 flex-1 truncate">{target.name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        ) : null}
        {canTurnIntoProject ? (
          <div className={moveTargets.length > 0 ? "border-t border-border/70 p-1" : "p-1"}>
            <button
              type="button"
              data-testid="header-turn-into-project"
              onClick={handleTurnIntoProject}
              className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm text-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <FolderPlusIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{gt("Turn into project")}</span>
            </button>
          </div>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
