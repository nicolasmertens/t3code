import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import {
  buildFallbackDiscussEmailsPrompt,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";

import { resolveSidebarThreadStatus } from "./components/Sidebar.logic";
import { stackedThreadToast, toastManager } from "./components/ui/toast";
import { useComposerDraftStore } from "./composerDraftStore";
import {
  buildDockMenu,
  type DockMenuLabels,
  type DockProject,
  type DockThread,
  parseDockAction,
} from "./desktopDockMenu.logic";
import { createNewThreadHandler } from "./hooks/useHandleNewThread";
import { createScratchProjectActions } from "./hooks/useScratchProject";
import { m } from "./i18n/messages";
import { dispatchSnapShotComposerFocus } from "./lib/desktopSnapShot";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { appendToComposerPrompt, fleetPanelEnvironment } from "./state/fleetPanel";
import { environmentPresentations } from "./state/presentation";
import { primaryEnvironmentIdAtom } from "./state/primaryEnvironment";
import { environmentProjects } from "./state/projects";
import { environmentThreadShells } from "./state/threads";
import { resolveThreadRouteTarget } from "./threadRoutes";

const PUSH_DELAY_MS = 400;
const COMPOSER_FOCUS_FRAMES = 60;

function dockLabels(): DockMenuLabels {
  return {
    needsYou: m(msg("Needs you", { $context: "dock menu section header" })),
    recent: m(msg("Recent", { $context: "dock menu section header, recent threads" })),
    newBlank: m(msg("New blank thread")),
    newFromClipboard: m(msg("New thread from clipboard")),
    discussEmails: m(msg("Discuss emails")),
    newInProject: m(msg("New thread in", { $context: "dock submenu, followed by project names" })),
    attention: {
      approval: m(msg("approval", { $context: "dock menu, thread waits for an approval" })),
      input: m(msg("question", { $context: "dock menu, thread waits for an answer" })),
      request: m(msg("guest", { $context: "dock menu, a guest waits on the owner" })),
    },
  };
}

function isComposerFocused(): boolean {
  const active = document.activeElement;
  return active instanceof Element && active.closest('[data-testid="composer-editor"]') !== null;
}

/** A new draft mounts its composer a few frames after navigation; focus it once it exists. */
function focusComposerWhenReady(): Promise<boolean> {
  return new Promise((resolve) => {
    let frames = 0;
    const attempt = () => {
      dispatchSnapShotComposerFocus();
      if (isComposerFocused()) return resolve(true);
      frames += 1;
      if (frames >= COMPOSER_FOCUS_FRAMES) return resolve(false);
      window.requestAnimationFrame(attempt);
    };
    window.requestAnimationFrame(attempt);
  });
}

/**
 * The macOS dock menu: threads that need the user, recent threads, and ways to start one.
 * The desktop host only renders what this sends and hands clicks back as menu actions.
 */
export function installDesktopDockMenu(router: AnyRouter): () => void {
  const bridge = window.desktopBridge;
  const setDockMenu = bridge?.setDockMenu;
  if (bridge === undefined || setDockMenu === undefined) return () => {};

  const handleNewThread = createNewThreadHandler(router);
  const scratch = createScratchProjectActions({
    environments: () =>
      [...appAtomRegistry.get(environmentPresentations.presentationsAtom)].map(
        ([environmentId, presentation]) => ({ ...presentation, environmentId }),
      ),
    primaryEnvironmentId: () => appAtomRegistry.get(primaryEnvironmentIdAtom),
    registry: appAtomRegistry,
    handleNewThread,
  });

  const routeEnvironmentId = (): EnvironmentId | null => {
    const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    if (!target) return null;
    return target.kind === "server"
      ? target.threadRef.environmentId
      : (useComposerDraftStore.getState().getDraftSession(target.draftId)?.environmentId ?? null);
  };
  const scratchEnvironmentId = () => scratch.scratchEnvironmentId(routeEnvironmentId());

  const readMenu = () => {
    const delegatedUnderParent = appAtomRegistry.get(
      environmentThreadShells.delegatedUnderParentAtom,
    );
    const threads: DockThread[] = [];
    for (const thread of appAtomRegistry.get(environmentThreadShells.quietThreadShellsAtom)) {
      if (thread.archivedAt !== null) continue;
      const ref = { environmentId: thread.environmentId, threadId: thread.id };
      if (isShownUnderParent(ref, thread.lineage, delegatedUnderParent)) continue;
      const status = resolveSidebarThreadStatus(thread);
      const activityAt = Date.parse(thread.latestUserMessageAt ?? thread.updatedAt);
      threads.push({
        environmentId: thread.environmentId,
        threadId: thread.id,
        projectKey: scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
        title: thread.title,
        attention:
          status === "approval" || status === "input" || status === "request" ? status : null,
        activityAt: Number.isFinite(activityAt) ? activityAt : 0,
      });
    }
    const projects: DockProject[] = [];
    for (const project of appAtomRegistry.get(environmentProjects.projectsAtom)) {
      if (project.archivedAt) continue;
      if (isScratchProject(project, scratch.scratchWorkspaceRootFor(project.environmentId))) {
        continue;
      }
      projects.push({
        environmentId: project.environmentId,
        projectId: project.id,
        projectKey: scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
        title: project.title,
      });
    }
    return buildDockMenu({
      threads,
      projects,
      labels: dockLabels(),
      canStartWithoutProject: scratchEnvironmentId() !== null,
    });
  };

  let pushed = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const push = () => {
    timer = null;
    const menu = readMenu();
    const serialized = JSON.stringify(menu);
    if (serialized === pushed) return;
    pushed = serialized;
    void setDockMenu(menu).catch(() => {
      pushed = "";
    });
  };
  const schedulePush = () => {
    if (timer === null) timer = setTimeout(push, PUSH_DELAY_MS);
  };

  const reportFailure = (title: string, error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );

  const startBlank = async (): Promise<boolean> => {
    const environmentId = scratchEnvironmentId();
    if (environmentId === null) return false;
    await scratch.startScratchThread(environmentId);
    return focusComposerWhenReady();
  };

  const startDiscussEmails = async () => {
    const environmentId = scratchEnvironmentId();
    if (environmentId === null) return;
    const toastId = toastManager.add({
      type: "loading",
      title: m(msg("Reading your inbox on Postroom…")),
      timeout: 0,
    });
    const [project, prepared] = await Promise.all([
      scratch.openScratchProject(environmentId, m(msg("Could not discuss emails"))),
      runAtomCommand(
        appAtomRegistry,
        fleetPanelEnvironment.prepareDiscussEmails,
        { environmentId, input: { scope: "core" } },
        { reportFailure: false },
      ),
    ]).finally(() => toastManager.close(toastId));
    if (project === null) return;
    let prompt: string;
    if (prepared._tag === "Success") {
      prompt = prepared.value.prompt;
    } else {
      if (isAtomCommandInterrupted(prepared)) return;
      reportFailure(
        m(msg("Could not preload emails")),
        squashAtomCommandFailure(prepared) ?? new Error("unknown"),
      );
      prompt = buildFallbackDiscussEmailsPrompt("core");
    }
    const created = await handleNewThread(scopeProjectRef(project.environmentId, project.id), {
      prompt,
    }).catch((error: unknown) => {
      reportFailure(m(msg("Could not discuss emails")), error);
      return null;
    });
    if (created === null) return;
    // A reused draft that already held text keeps it; the digest goes after it.
    const current = useComposerDraftStore.getState().getComposerDraft(created.draftId)?.prompt;
    if (current !== prompt && !current?.includes(prompt)) {
      appendToComposerPrompt(created.draftId, prompt);
    }
    await focusComposerWhenReady();
  };

  const runAction = async (action: string) => {
    const parsed = parseDockAction(action);
    if (parsed === null) return;
    switch (parsed.kind) {
      case "open-thread":
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: parsed.environmentId as EnvironmentId,
            threadId: parsed.threadId as ThreadId,
          },
        });
        return;
      case "new-in-project":
        await handleNewThread(
          scopeProjectRef(parsed.environmentId as EnvironmentId, parsed.projectId as ProjectId),
        );
        await focusComposerWhenReady();
        return;
      case "new-blank":
        await startBlank();
        return;
      case "new-from-clipboard":
        // A real paste, so images arrive as attachments and the caret lands after the text.
        if (await startBlank()) await bridge.pasteAsText();
        return;
      case "discuss-emails":
        await startDiscussEmails();
        return;
    }
  };

  const unsubscribers = [
    appAtomRegistry.subscribe(environmentThreadShells.quietThreadShellsAtom, schedulePush),
    appAtomRegistry.subscribe(environmentThreadShells.delegatedUnderParentAtom, schedulePush),
    appAtomRegistry.subscribe(environmentProjects.projectsAtom, schedulePush),
    appAtomRegistry.subscribe(environmentPresentations.presentationsAtom, schedulePush),
    bridge.onMenuAction((action) => {
      if (!action.startsWith("dock:")) return;
      void runAction(action).catch((error: unknown) =>
        reportFailure(m(msg("Could not run that dock action")), error),
      );
    }),
  ];
  schedulePush();

  return () => {
    if (timer !== null) clearTimeout(timer);
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
}
