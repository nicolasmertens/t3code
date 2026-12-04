import appCss from "../index.css?inline";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import * as shelfHooks from "../state/olderSettledShelf";
import { createWorkspaceFocusController, workspaceAreaProps } from "../lib/workspaceFocus";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  type ConditionWatchView,
  type LocalApi,
  ProjectId,
  ProviderInstanceId,
  type ScheduledTask,
  ScheduledTaskId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import {
  readEnvironmentServerConfigLoaded,
  readThreadShell,
  useProjects,
  useServerConfigs,
  useQuietThreadShells,
} from "../state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { readLocalApi } from "../localApi";
import type { Project } from "../types";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { useUiStateStore } from "../uiStateStore";
import { AsyncResult } from "effect/reactivity";
import Sidebar from "./Sidebar";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "./Sidebar.logic";
import { SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { SidebarProvider } from "./ui/sidebar";

vi.mock(import("../state/olderSettledShelf"), async (original) => {
  const actual = await original();
  return { ...actual, useOlderSettledShelf: vi.fn(actual.useOlderSettledShelf) };
});
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarThreadRow", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../localApi", { spy: true });
const autopilotState = vi.hoisted(() => ({
  watches: null as ReadonlyArray<ConditionWatchView> | null,
  tasks: null as ReadonlyArray<ScheduledTask> | null,
}));
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  // The desktop defaults: holding Mod alone already matches a thread jump.
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "thread.jump.1" },
    { key: "mod+2", command: "thread.jump.2" },
    { key: "mod+shift+[", command: "thread.previous" },
  ]);
  return {
    ...actual,
    primaryServerKeybindingsAtom: Atom.make(keybindings),
    serverEnvironment: {
      ...actual.serverEnvironment,
      scheduledTasksLive: (input: {
        readonly environmentId: EnvironmentId;
        readonly input: Record<string, never>;
      }) =>
        autopilotState.tasks !== null
          ? Atom.make(AsyncResult.success({ timeZone: "UTC", tasks: autopilotState.tasks }))
          : actual.serverEnvironment.scheduledTasksLive(input),
    },
  };
});
vi.mock(import("../state/conditionWatch"), async (original) => {
  const actual = await original();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    ...actual,
    conditionWatchEnvironment: {
      ...actual.conditionWatchEnvironment,
      list: (input: {
        readonly environmentId: EnvironmentId;
        readonly input: Record<string, never>;
      }) =>
        autopilotState.watches !== null
          ? Atom.make(AsyncResult.success({ watches: autopilotState.watches }))
          : actual.conditionWatchEnvironment.list(input),
    },
  };
});
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("sidebar header new thread", () => {
  it.each([
    { mode: "normal", count: 2, shift: false, picker: true },
    { mode: "boring", count: 2, shift: false, picker: true },
    { mode: "boring", count: 2, shift: true, picker: false },
    { mode: "boring", count: 1, shift: false, picker: false },
  ] as const)("$mode sidebar, $count projects, shift=$shift: picker=$picker", async (scenario) => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: scenario.mode === "boring",
    });
    const projects = [project("active"), project("idle")].slice(0, scenario.count);
    const currentProjectRef = {
      environmentId: projects[0]!.environmentId,
      projectId: projects[0]!.id,
    };
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: currentProjectRef,
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    vi.mocked(openCommandPalette).mockClear();
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "New thread", exact: true }), {
      modifiers: scenario.shift ? ["Shift"] : [],
    });

    if (scenario.picker) {
      expect(openCommandPalette).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
      expect(startThread).not.toHaveBeenCalled();
    } else {
      expect(openCommandPalette).not.toHaveBeenCalled();
      expect(startThread).toHaveBeenCalledExactlyOnceWith(currentProjectRef);
    }
  });
});

// regression: #41549 a grouped project's folder New thread went to the primary copy
describe("sidebar project folder new thread", () => {
  it("starts in the copy of the viewed thread, as the new-thread shortcut does", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
    const primary = EnvironmentId.make("local");
    const dev1 = EnvironmentId.make("dev1");
    const repositoryIdentity = {
      canonicalKey: "github.com/acme/demo-repo",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/acme/demo-repo.git",
      },
      displayName: "acme/demo-repo",
    };
    const primaryCopy = { ...project("demo-primary"), repositoryIdentity };
    const dev1Copy = {
      ...project("demo-dev1"),
      environmentId: dev1,
      repositoryIdentity,
    };
    vi.mocked(usePrimaryEnvironmentId).mockReturnValue(primary);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([primary, dev1]);
    vi.mocked(useProjects).mockReturnValue([primaryCopy, dev1Copy]);
    const dev1Thread = makeThreadFixture({
      environmentId: dev1,
      id: ThreadId.make("dev1-thread"),
      projectId: dev1Copy.id,
      title: "dev1 work",
    });
    vi.mocked(useQuietThreadShells).mockReturnValue([dev1Thread]);
    const threadRef = scopeThreadRef(dev1, dev1Thread.id);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    const dev1ProjectRef = scopeProjectRef(dev1, dev1Copy.id);
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: dev1Thread,
      defaultProjectRef: dev1ProjectRef,
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: threadRef,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "New thread in acme/demo-repo" }));

    expect(startThread).toHaveBeenCalledExactlyOnceWith(dev1ProjectRef);
  });
});

// regression: #38623 unsent drafts are listed above threads but mod+1..9 skipped them
describe("sidebar numbered jumps", () => {
  it("numbers the unsent draft at the top before the threads below it", async () => {
    const initial = useComposerDraftStore.getState();
    using stack = new DisposableStack();
    stack.defer(() => useComposerDraftStore.setState(initial, true));
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const web = project("web");
    vi.mocked(useProjects).mockReturnValue([web]);
    const thread = threadShell(web.id, 0);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn(),
      routeDraftId: null,
      routeThreadRef: threadRef,
    });
    const draftId = DraftId.make("unsent-draft");
    initial.setProjectDraftThreadId(scopeProjectRef(web.environmentId, web.id), draftId, {
      threadId: ThreadId.make("unsent-draft-thread"),
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    initial.setPrompt(draftId, "Unsent prompt");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const draftRow = screen.getByTestId("sidebar-draft-row");
    await expect.element(draftRow).toBeInTheDocument();
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    await userEvent.keyboard("{Control>}");
    await expect.element(screen.getByText("Ctrl+1")).toBeVisible();
    await expect.element(draftRow.getByText("Ctrl+1")).toBeVisible();
    await expect.element(screen.getByText("Ctrl+2")).toBeVisible();
    await userEvent.keyboard("{/Control}");

    // Previous thread from the open thread steps up to the draft above it.
    await userEvent.keyboard("{Control>}{Shift>}{BracketLeft}{/Shift}{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}2{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).not.toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}1{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
  });
});

function threadShell(projectId: ProjectId, index: number): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title: `Thread ${index}`,
  });
}

describe("sidebar render isolation", () => {
  // regression: #33100 Cmd+J re-rendered every sidebar row, which took hundreds of ms with many threads
  it("does not re-render thread rows when a quick Mod shortcut opens and focuses the terminal", async () => {
    using stack = new DisposableStack();
    const activeProject = project("active");
    const threads = Array.from({ length: 5 }, (_, index) => threadShell(activeProject.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    threads.unshift(threadShell(activeProject.id, 100));
    // A real wall-clock minute tick mid-test re-renders every row and reads as a leak.
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    const terminal = document.createElement("div");
    terminal.dataset.terminalOwner = "drawer";
    const terminalInput = document.createElement("textarea");
    terminal.append(terminalInput);
    document.body.append(terminal);
    stack.defer(() => terminal.remove());
    stack.defer(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, false));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 4").first()).toBeInTheDocument();
    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;

    using _timers = fakeTimers();
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const beforeShortcut = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, true));
    await act(() => terminalInput.focus());
    await userEvent.keyboard(`{/${modifier}}`);
    await act(() => terminalInput.blur());
    expect(
      rowRenders() - beforeShortcut,
      "thread rows re-rendered while opening the terminal with a quick Mod shortcut",
    ).toBe(0);

    const jumpLabelsSince = (start: number) =>
      vi
        .mocked(SortableThreadRow)
        .mock.calls.slice(start)
        .map(([props]) => props.jumpLabel)
        .filter((label) => label !== null);
    const beforeHold = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
    expect(jumpLabelsSince(beforeHold), "holding Mod showed no jump hints").toHaveLength(2);
    const beforeRelease = rowRenders();
    await userEvent.keyboard(`{/${modifier}}`);
    expect(rowRenders()).toBeGreaterThan(beforeRelease);
    expect(jumpLabelsSince(beforeRelease)).toEqual([]);
  });
});

describe("sidebar thread rename", () => {
  // regression: #35151 an untouched rename wrote back the title it opened with over a newer one
  it.each(["{Enter}", "{Tab}"])(
    "ending an untouched rename with %s keeps a title that arrived while it was open",
    async (finish) => {
      const activeProject = project("active");
      const routeThreadRef: ScopedThreadRef = {
        environmentId: activeProject.environmentId,
        threadId: ThreadId.make("thread-0"),
      };
      const shellTitled = (title: string) => ({ ...threadShell(activeProject.id, 0), title });
      const updateMetadata = vi.fn().mockResolvedValue({ _tag: "Success" });
      vi.mocked(useOrchestrationCommand).mockReturnValue(updateMetadata);
      vi.mocked(readEnvironmentScope).mockReturnValue(true);
      vi.mocked(useEnvironmentScope).mockReturnValue(true);
      vi.mocked(useProjects).mockReturnValue([activeProject]);
      vi.mocked(useQuietThreadShells).mockReturnValue([shellTitled("Fix the login redirect")]);
      vi.mocked(useThreadRouteTarget).mockReturnValue({
        kind: "server",
        threadRef: routeThreadRef,
      });
      vi.mocked(useHandleNewThread).mockReturnValue({
        activeDraftThread: null,
        activeThread: null,
        defaultProjectRef: {
          environmentId: activeProject.environmentId,
          projectId: activeProject.id,
        },
        defaultProjectFallbackReady: true,
        handleNewThread: vi.fn().mockResolvedValue(null),
        routeDraftId: null,
        routeThreadRef,
      });
      const tree = () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      );
      await using screen = await render(tree());
      await userEvent.dblClick(screen.getByText("Fix the login redirect").first());
      const input = screen.getByRole("textbox", { name: "Thread title" });
      await expect.element(input).toHaveValue("Fix the login redirect");

      vi.mocked(useQuietThreadShells).mockReturnValue([shellTitled("Generated title")]);
      await screen.rerender(tree());
      await userEvent.keyboard(finish);

      await expect.element(input).not.toBeInTheDocument();
      expect(updateMetadata).not.toHaveBeenCalled();
    },
  );
});

describe("sidebar thread click", () => {
  // regression: #40715 macOS counts quick clicks on different rows, so the next row got detail 2 and was ignored
  it("opens another thread when the click arrives with a double-click count", async () => {
    const activeProject = project("active");
    const threads = [threadShell(activeProject.id, 0), threadShell(activeProject.id, 1)];
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-0" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

    const openRow = screen.getByText("Thread 0").first().element();
    await act(() => {
      openRow.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }),
      );
    });
    expect(navigate).not.toHaveBeenCalled();

    const row = screen.getByText("Thread 1").first().element();
    await act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
    });

    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ threadId: "thread-1" }) }),
    );
  });
});

describe("sidebar thread menu", () => {
  it("tells the menu whether the keyboard opened it", async () => {
    const activeProject = project("active");
    const thread = threadShell(activeProject.id, 0);
    const threadRef = { environmentId: activeProject.environmentId, threadId: thread.id };
    const show = vi.fn().mockResolvedValue(null);
    vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as unknown as LocalApi);
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: threadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const row = screen.getByText("Thread 0").first();
    await expect.element(row).toBeInTheDocument();
    row.element().closest<HTMLElement>("[data-sidebar-row]")!.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(show.mock.lastCall?.[2]).toBe("keyboard");
    await userEvent.click(row, { button: "right" });
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    expect(show.mock.lastCall?.[2]).toBe("mouse");
  });
});

describe("sidebar settled pagination", () => {
  it("keeps the viewport in place when showing more settled threads", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const focusController = createWorkspaceFocusController(document);
    stack.defer(() => focusController.dispose());
    let loading = false;
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => ({
      ...originalShelf(input),
      loading,
      retry: () => {
        loading = true;
      },
    }));
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${index}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    threads.unshift(threadShell(activeProject.id, 100));
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({
      kind: "server",
      threadRef: { environmentId: activeProject.environmentId, threadId: threads[0]!.id },
    });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: { environmentId: activeProject.environmentId, threadId: threads[0]!.id },
    });
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    await using screen = await render(
      <SidebarProvider
        {...workspaceAreaProps("sidebar", 0, "Threads")}
        style={{ height: 400, minHeight: 400 }}
      >
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const more = screen.getByRole("button", { name: "Show 25 more", exact: true });
    await expect.element(more).toBeInTheDocument();
    const moreButton = more.element() as HTMLButtonElement;
    const viewport = moreButton.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
    viewport.style.height = "300px";
    viewport.style.maxHeight = "300px";
    moreButton.scrollIntoView({ block: "nearest" });
    const before = viewport.scrollTop;
    expect(before).toBeGreaterThan(0);
    moreButton.focus({ preventScroll: true });
    await act(() => moreButton.click());
    await expect
      .element(screen.getByRole("button", { name: "Loading", exact: true }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Loading", exact: true }))
      .toHaveFocus();
    expect(viewport.scrollTop).toBe(before);
    const loadedRows = screen.container.querySelectorAll("[data-thread-item]").length;
    await act(() => moreButton.click());
    expect(screen.container.querySelectorAll("[data-thread-item]")).toHaveLength(loadedRows);
  });
});

function setupScratchEnvironment(stack: DisposableStack, scratchWorkspaceRoot = "/scratch") {
  const local = EnvironmentId.make("local");
  const prevServerConfigs = vi.mocked(useServerConfigs).getMockImplementation();
  const prevConnected = vi.mocked(useConnectedEnvironmentIds).getMockImplementation();
  const prevPrimary = vi.mocked(usePrimaryEnvironmentId).getMockImplementation();
  const prevProjects = vi.mocked(useProjects).getMockImplementation();
  const prevThreads = vi.mocked(useQuietThreadShells).getMockImplementation();
  const prevRouteTarget = vi.mocked(useThreadRouteTarget).getMockImplementation();
  const prevNewThread = vi.mocked(useHandleNewThread).getMockImplementation();

  stack.defer(() => {
    if (prevServerConfigs) vi.mocked(useServerConfigs).mockImplementation(prevServerConfigs);
    if (prevConnected) vi.mocked(useConnectedEnvironmentIds).mockImplementation(prevConnected);
    if (prevPrimary) vi.mocked(usePrimaryEnvironmentId).mockImplementation(prevPrimary);
    if (prevProjects) vi.mocked(useProjects).mockImplementation(prevProjects);
    if (prevThreads) vi.mocked(useQuietThreadShells).mockImplementation(prevThreads);
    if (prevRouteTarget) vi.mocked(useThreadRouteTarget).mockImplementation(prevRouteTarget);
    if (prevNewThread) vi.mocked(useHandleNewThread).mockImplementation(prevNewThread);
  });

  const activeProject = project("active");
  const scratchProject: Project = {
    ...project("scratch"),
    title: "No project",
    workspaceRoot: scratchWorkspaceRoot,
  };
  vi.mocked(useProjects).mockReturnValue([activeProject, scratchProject]);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(local);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([local]);
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        local,
        {
          scratchWorkspaceRoot,
          shellThreadFamilies: false,
          environment: { capabilities: {} },
        } as unknown as EnvironmentServerConfig,
      ],
    ]),
  );

  return { local, activeProject, scratchProject };
}

function workingThreadShell(projectId: ProjectId, index: number): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(`working-${index}`),
    projectId,
    title: `Working ${index}`,
    runtime: {
      status: "running",
      activeRunId: null,
      providerInstanceId: "codex" as never,
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
}

describe("sidebar inbox-zero No project placeholder", () => {
  it("opens a No project draft when clicking empty space above Working, ignores shelf clicks, and clears selection first", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });
    const previousWorkingExpanded = localStorage.getItem("t3code:sidebar:working-expanded");
    stack.defer(() => {
      if (previousWorkingExpanded === null) {
        localStorage.removeItem("t3code:sidebar:working-expanded");
      } else {
        localStorage.setItem("t3code:sidebar:working-expanded", previousWorkingExpanded);
      }
    });
    stack.defer(() => useThreadSelectionStore.getState().clearSelection());

    const { local, activeProject, scratchProject } = setupScratchEnvironment(stack);
    const workingThread = workingThreadShell(activeProject.id, 0);
    const routeThreadRef = scopeThreadRef(local, workingThread.id);
    const startThread = vi.fn().mockResolvedValue({
      draftId: DraftId.make("scratch-draft"),
      threadId: ThreadId.make("scratch-thread"),
    });

    vi.mocked(useQuietThreadShells).mockReturnValue([workingThread]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: workingThread,
      defaultProjectRef: scopeProjectRef(activeProject.environmentId, activeProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef,
    });

    await using screen = await render(
      <SidebarProvider style={{ height: 480, minHeight: 480 }}>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/working-0" },
    );

    const workingHeader = screen.container.querySelector<HTMLElement>(
      '[data-testid="sidebar-working-header"]',
    )!;
    const sidebarContent = screen.container.querySelector<HTMLElement>(
      '[data-slot="sidebar-content"]',
    )!;
    await expect.element(workingHeader).toBeInTheDocument();

    // Clicking the Working header or working thread row must not open a No project draft.
    await userEvent.click(workingHeader.querySelector("button")!);
    const workingRow = screen.getByText("Working 0").first().element();
    await userEvent.click(workingRow);
    expect(startThread).not.toHaveBeenCalled();

    const headerRect = workingHeader.getBoundingClientRect();
    const contentRect = sidebarContent.getBoundingClientRect();
    expect(headerRect.top - contentRect.top).toBeGreaterThan(40);
    const emptyY = contentRect.top + 20;
    const emptyX = contentRect.left + contentRect.width / 2;

    // With multi-selection active, clicking empty space clears selection first.
    await act(() => useThreadSelectionStore.getState().toggleThread(`local:${workingThread.id}`));
    expect(useThreadSelectionStore.getState().hasSelection()).toBe(true);
    await act(() => {
      sidebarContent.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          clientX: emptyX,
          clientY: emptyY,
        }),
      );
    });
    expect(useThreadSelectionStore.getState().hasSelection()).toBe(false);
    expect(startThread).not.toHaveBeenCalled();

    // Clicking empty space again opens the No project placeholder draft.
    await act(() => {
      sidebarContent.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          clientX: emptyX,
          clientY: emptyY,
        }),
      );
    });
    await vi.waitFor(() =>
      expect(startThread).toHaveBeenCalledExactlyOnceWith(
        scopeProjectRef(scratchProject.environmentId, scratchProject.id),
        undefined,
      ),
    );
  });

  it("auto-opens a No project draft when the open last active thread moves to working", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });

    const { local, activeProject, scratchProject } = setupScratchEnvironment(stack);
    const initialThread = threadShell(activeProject.id, 0);
    const routeThreadRef = scopeThreadRef(local, initialThread.id);
    const startThread = vi.fn().mockResolvedValue({
      draftId: DraftId.make("scratch-draft"),
      threadId: ThreadId.make("scratch-thread"),
    });

    vi.mocked(useQuietThreadShells).mockReturnValue([initialThread]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: initialThread,
      defaultProjectRef: scopeProjectRef(activeProject.environmentId, activeProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef,
    });

    const tree = () => (
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    );
    await using screen = await render(tree(), { router: "/local/thread-0" });
    expect(startThread).not.toHaveBeenCalled();

    const movedToWorking = {
      ...initialThread,
      runtime: {
        status: "running" as const,
        activeRunId: null,
        providerInstanceId: "codex" as never,
        providerName: "Codex",
        lastError: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    vi.mocked(useQuietThreadShells).mockReturnValue([movedToWorking]);
    await screen.rerender(tree());

    await vi.waitFor(() =>
      expect(startThread).toHaveBeenCalledExactlyOnceWith(
        scopeProjectRef(scratchProject.environmentId, scratchProject.id),
        undefined,
      ),
    );
  });

  it("does not auto-open when switching directly to an already-working thread or when another active thread remains", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });

    const { local, activeProject } = setupScratchEnvironment(stack);
    const activeThread = threadShell(activeProject.id, 0);
    const otherActive = threadShell(activeProject.id, 1);
    const alreadyWorking = workingThreadShell(activeProject.id, 2);
    const startThread = vi.fn().mockResolvedValue(null);

    vi.mocked(useQuietThreadShells).mockReturnValue([activeThread, otherActive, alreadyWorking]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({
      kind: "server",
      threadRef: scopeThreadRef(local, activeThread.id),
    });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread,
      defaultProjectRef: scopeProjectRef(activeProject.environmentId, activeProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: scopeThreadRef(local, activeThread.id),
    });

    const tree = () => (
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    );
    await using screen = await render(tree(), { router: "/local/thread-0" });

    // Transitioning open thread to working while another active thread remains stays put.
    const movedFirstToWorking = {
      ...activeThread,
      runtime: alreadyWorking.runtime,
    };
    vi.mocked(useQuietThreadShells).mockReturnValue([
      movedFirstToWorking,
      otherActive,
      alreadyWorking,
    ]);
    await screen.rerender(tree());
    expect(startThread).not.toHaveBeenCalled();

    // Explicitly switching route to an already-working thread when inbox is empty stays put.
    vi.mocked(useQuietThreadShells).mockReturnValue([alreadyWorking]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({
      kind: "server",
      threadRef: scopeThreadRef(local, alreadyWorking.id),
    });
    await screen.rerender(tree());
    expect(startThread).not.toHaveBeenCalled();
  });

  it("opens a No project draft when settling the last active thread while the Working shelf is expanded", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });
    const previousWorkingExpanded = localStorage.getItem("t3code:sidebar:working-expanded");
    stack.defer(() => {
      if (previousWorkingExpanded === null) {
        localStorage.removeItem("t3code:sidebar:working-expanded");
      } else {
        localStorage.setItem("t3code:sidebar:working-expanded", previousWorkingExpanded);
      }
    });

    const prevReadConfigLoaded = vi
      .mocked(readEnvironmentServerConfigLoaded)
      .getMockImplementation();
    const prevReadThreadShell = vi.mocked(readThreadShell).getMockImplementation();
    const prevUseCommand = vi.mocked(useOrchestrationCommand).getMockImplementation();
    stack.defer(() => {
      if (prevReadConfigLoaded) {
        vi.mocked(readEnvironmentServerConfigLoaded).mockImplementation(prevReadConfigLoaded);
      }
      if (prevReadThreadShell) {
        vi.mocked(readThreadShell).mockImplementation(prevReadThreadShell);
      }
      if (prevUseCommand) {
        vi.mocked(useOrchestrationCommand).mockImplementation(prevUseCommand);
      }
    });

    const { local, activeProject, scratchProject } = setupScratchEnvironment(stack);
    const activeThread = threadShell(activeProject.id, 0);
    const workingThread = workingThreadShell(activeProject.id, 1);
    const routeThreadRef = scopeThreadRef(local, activeThread.id);
    const startThread = vi.fn().mockResolvedValue({
      draftId: DraftId.make("scratch-draft"),
      threadId: ThreadId.make("scratch-thread"),
    });

    let currentShell: EnvironmentThreadShell = activeThread;
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(readThreadShell).mockImplementation((ref) =>
      ref.threadId === activeThread.id
        ? currentShell
        : ref.threadId === workingThread.id
          ? workingThread
          : null,
    );
    vi.mocked(useOrchestrationCommand).mockImplementation(
      () =>
        vi.fn(async () => {
          currentShell = {
            ...activeThread,
            settledOverride: "settled",
            settledAt: "2026-01-01T00:00:00.000Z",
          };
          return AsyncResult.success(undefined);
        }) as never,
    );
    vi.mocked(useQuietThreadShells).mockReturnValue([activeThread, workingThread]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread,
      defaultProjectRef: scopeProjectRef(activeProject.environmentId, activeProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-0" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
    const lastMatch = screen.router!.state.matches.at(-1);
    if (lastMatch) {
      (lastMatch as { params: Record<string, string> }).params = {
        environmentId: local,
        threadId: activeThread.id,
      };
    }

    const workingShelfToggle = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:working"]',
    )!;
    if (workingShelfToggle.getAttribute("aria-expanded") === "false") {
      await act(() => workingShelfToggle.click());
    }
    await expect.element(screen.getByText("Working 1").first()).toBeInTheDocument();

    await userEvent.hover(screen.getByText("Thread 0").first());
    const settleButton = screen.getByRole("button", { name: "Settle thread" }).first();
    await userEvent.click(settleButton);

    await vi.waitFor(() =>
      expect(startThread).toHaveBeenCalledExactlyOnceWith(
        scopeProjectRef(scratchProject.environmentId, scratchProject.id),
        undefined,
      ),
    );
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("sidebar project tag filtering with No project threads", () => {
  it("seeds active sidebar project tag onto No project draft when clicking empty sidebar space", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const prevSettings = getClientSettings();
    const prevUiState = useUiStateStore.getState();
    stack.defer(() => __setClientSettingsForTests(prevSettings));
    stack.defer(() => useUiStateStore.setState(prevUiState, true));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });

    const { local, activeProject, scratchProject } = setupScratchEnvironment(stack);
    const activeProjectKey = deriveLogicalProjectKeyFromSettings(
      activeProject,
      selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS),
    );
    useUiStateStore.setState({
      ...prevUiState,
      projectTagsByKey: { [activeProjectKey]: ["MRTNS"] },
      sidebarProjectScopeKeys: [activeProjectKey],
      sidebarGroupMode: null,
    });

    const workingThread = workingThreadShell(activeProject.id, 0);
    const routeThreadRef = scopeThreadRef(local, workingThread.id);
    const startThread = vi.fn().mockResolvedValue({
      draftId: DraftId.make("scratch-draft-tagged"),
      threadId: ThreadId.make("scratch-thread-tagged"),
    });

    vi.mocked(useQuietThreadShells).mockReturnValue([workingThread]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: workingThread,
      defaultProjectRef: scopeProjectRef(activeProject.environmentId, activeProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef,
    });

    await using screen = await render(
      <SidebarProvider style={{ height: 480, minHeight: 480 }}>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/working-0" },
    );

    const workingHeader = screen.container.querySelector<HTMLElement>(
      '[data-testid="sidebar-working-header"]',
    )!;
    const sidebarContent = screen.container.querySelector<HTMLElement>(
      '[data-slot="sidebar-content"]',
    )!;
    await expect.element(workingHeader).toBeInTheDocument();

    const headerRect = workingHeader.getBoundingClientRect();
    const contentRect = sidebarContent.getBoundingClientRect();
    expect(headerRect.top - contentRect.top).toBeGreaterThan(40);
    const emptyY = contentRect.top + 20;
    const emptyX = contentRect.left + contentRect.width / 2;

    await act(() => {
      sidebarContent.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          clientX: emptyX,
          clientY: emptyY,
        }),
      );
    });

    await vi.waitFor(() =>
      expect(startThread).toHaveBeenCalledExactlyOnceWith(
        scopeProjectRef(scratchProject.environmentId, scratchProject.id),
        { tags: ["MRTNS"] },
      ),
    );
  });

  it("shows only matching tagged No project threads in the No project folder under active tag filter", async () => {
    using stack = new DisposableStack();
    const prevSettings = getClientSettings();
    const prevUiState = useUiStateStore.getState();
    stack.defer(() => __setClientSettingsForTests(prevSettings));
    stack.defer(() => useUiStateStore.setState(prevUiState, true));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const { local, activeProject, scratchProject } = setupScratchEnvironment(stack);
    const taggedScratchProject: Project = { ...scratchProject, isScratch: true };
    vi.mocked(useProjects).mockReturnValue([activeProject, taggedScratchProject]);
    const groupingSettings = selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS);
    const activeProjectKey = deriveLogicalProjectKeyFromSettings(activeProject, groupingSettings);
    const scratchProjectKey = deriveLogicalProjectKeyFromSettings(
      taggedScratchProject,
      groupingSettings,
      { groupScratchProjects: true },
    );
    useUiStateStore.setState({
      ...prevUiState,
      projectTagsByKey: { [activeProjectKey]: ["MRTNS"] },
      sidebarProjectScopeKeys: [activeProjectKey],
      sidebarGroupMode: "project",
      projectExpandedById: {
        [`project:${activeProjectKey}`]: true,
        [`project:${scratchProjectKey}`]: true,
      },
    });

    const scratchMatched = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("scratch-mrtns"),
      projectId: scratchProject.id,
      title: "Scratch MRTNS",
      tags: ["MRTNS"],
    });
    const scratchOtherTag = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("scratch-mubo"),
      projectId: scratchProject.id,
      title: "Scratch Mubo",
      tags: ["Mubo"],
    });
    const scratchUntagged = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("scratch-plain"),
      projectId: scratchProject.id,
      title: "Scratch Plain",
    });
    const routeThreadRef = scopeThreadRef(local, scratchMatched.id);

    vi.mocked(useQuietThreadShells).mockReturnValue([
      scratchMatched,
      scratchOtherTag,
      scratchUntagged,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: scratchMatched,
      defaultProjectRef: scopeProjectRef(activeProject.environmentId, activeProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/scratch-mrtns" },
    );

    await expect.element(screen.getByText("No project").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Scratch MRTNS").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Scratch Mubo")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Scratch Plain")).not.toBeInTheDocument();
  });
});

describe("sidebar monochrome angled tag stack and click-to-filter", () => {
  it("clicks a row tag pill to filter threads across thread and project tags without navigating, preserves attached fillets, and clears via chip", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());

    const prevSettings = getClientSettings();
    const prevUiState = useUiStateStore.getState();
    stack.defer(() => __setClientSettingsForTests(prevSettings));
    stack.defer(() => useUiStateStore.setState(prevUiState, true));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const { local, activeProject, scratchProject } = setupScratchEnvironment(stack);
    const taggedProject = project("tagged-project");
    vi.mocked(useProjects).mockReturnValue([activeProject, taggedProject, scratchProject]);

    const groupingSettings = selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS);
    const taggedProjectKey = deriveLogicalProjectKeyFromSettings(taggedProject, groupingSettings);
    useUiStateStore.setState({
      ...prevUiState,
      projectTagsByKey: { [taggedProjectKey]: ["mrtns"] },
      sidebarProjectScopeKeys: [],
      sidebarGroupMode: null,
      sidebarThreadTagFilter: null,
    });

    const threadWithDirectTag = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("direct-tag-thread"),
      projectId: activeProject.id,
      title: "Direct MRTNS thread",
      tags: ["MRTNS"],
    });
    const threadWithProjectTag = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("project-tag-thread"),
      projectId: taggedProject.id,
      title: "Inherited mrtns thread",
    });
    const threadWithOtherTag = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("other-tag-thread"),
      projectId: activeProject.id,
      title: "Other Infra thread",
      tags: ["Infra"],
    });
    const routeThreadRef = scopeThreadRef(local, threadWithDirectTag.id);

    vi.mocked(useQuietThreadShells).mockReturnValue([
      threadWithDirectTag,
      threadWithProjectTag,
      threadWithOtherTag,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: threadWithDirectTag,
      defaultProjectRef: scopeProjectRef(activeProject.environmentId, activeProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/direct-tag-thread" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

    const activeRowEl = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="local:direct-tag-thread"]',
    )!;
    const activeLiEl = activeRowEl.closest("li")!;
    expect(getComputedStyle(activeRowEl).overflow).toBe("visible");
    expect(activeRowEl.querySelectorAll('svg[viewBox="0 0 10 10"]')).toHaveLength(2);

    await userEvent.hover(activeLiEl);
    expect(getComputedStyle(activeLiEl).zIndex).toBe("30");

    const mrtnsPill = activeRowEl.querySelector<HTMLElement>('[data-angled-tag="MRTNS"]')!;
    expect(getComputedStyle(mrtnsPill).transform).not.toBe("none");

    await userEvent.click(mrtnsPill);
    expect(navigate).not.toHaveBeenCalled();
    expect(useUiStateStore.getState().sidebarThreadTagFilter).toBe("MRTNS");

    await expect.element(screen.getByText("Direct MRTNS thread").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Inherited mrtns thread").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Other Infra thread")).not.toBeInTheDocument();

    const activeFilterChip = screen.getByTestId("sidebar-triage-chip-tag");
    await expect.element(activeFilterChip).toBeInTheDocument();
    expect(
      screen.container
        .querySelector('[data-sidebar-row="local:direct-tag-thread"] [data-angled-tag="MRTNS"]')
        ?.getAttribute("data-active-filter"),
    ).toBe("true");
    expect(
      screen.container
        .querySelector('[data-sidebar-row="local:project-tag-thread"] [data-angled-tag="mrtns"]')
        ?.getAttribute("data-active-filter"),
    ).toBe("true");

    await userEvent.click(activeFilterChip);
    expect(useUiStateStore.getState().sidebarThreadTagFilter).toBeNull();
    await expect.element(screen.getByText("Other Infra thread").first()).toBeInTheDocument();
  });

  it("clears tag filter alongside grouped triage chips when clicking All", async () => {
    using stack = new DisposableStack();
    const prevSettings = getClientSettings();
    const prevUiState = useUiStateStore.getState();
    stack.defer(() => __setClientSettingsForTests(prevSettings));
    stack.defer(() => useUiStateStore.setState(prevUiState, true));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const { local, activeProject, scratchProject } = setupScratchEnvironment(stack);
    const groupingSettings = selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS);
    const activeProjectKey = deriveLogicalProjectKeyFromSettings(activeProject, groupingSettings);
    useUiStateStore.setState({
      ...prevUiState,
      sidebarProjectScopeKeys: [],
      sidebarGroupMode: "project",
      sidebarThreadTagFilter: null,
      projectExpandedById: { [`project:${activeProjectKey}`]: true },
    });

    const taggedThread = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("grouped-tagged"),
      projectId: activeProject.id,
      title: "Grouped Docs thread",
      tags: ["Docs"],
    });
    const otherThread = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("grouped-other"),
      projectId: activeProject.id,
      title: "Grouped Plain thread",
    });
    const routeThreadRef = scopeThreadRef(local, taggedThread.id);

    vi.mocked(useProjects).mockReturnValue([activeProject, scratchProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([taggedThread, otherThread]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: taggedThread,
      defaultProjectRef: scopeProjectRef(activeProject.environmentId, activeProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/grouped-tagged" },
    );

    const docsPill = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="local:grouped-tagged"] [data-angled-tag="Docs"]',
    )!;
    await userEvent.click(docsPill);

    await expect.element(screen.getByTestId("sidebar-triage-chip-tag")).toBeInTheDocument();
    await expect.element(screen.getByText("Grouped Docs thread").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Grouped Plain thread")).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId("sidebar-triage-chip-all"));
    expect(useUiStateStore.getState().sidebarThreadTagFilter).toBeNull();
    await expect.element(screen.getByText("Grouped Plain thread").first()).toBeInTheDocument();
  });
});

describe("sidebar inverse project tag filtering (Untagged & excluded tags)", () => {
  function setupBundleProjects(stack: DisposableStack) {
    const { local, scratchProject } = setupScratchEnvironment(stack);
    const taggedScratchProject: Project = { ...scratchProject, isScratch: true };
    const fleetProject: Project = {
      ...project("fleet-core"),
      title: "Fleet Core",
      pinnedAt: "2026-01-01T00:00:00.000Z",
    };
    const mrtnsProject: Project = { ...project("mrtns-erp"), title: "MRTNS ERP" };
    const step48Project: Project = { ...project("step48-web"), title: "Step48 Web" };
    const untaggedProject: Project = { ...project("side-quest"), title: "Side Quest" };
    const allProjects = [
      fleetProject,
      mrtnsProject,
      step48Project,
      untaggedProject,
      taggedScratchProject,
    ];
    vi.mocked(useProjects).mockReturnValue(allProjects);

    const groupingSettings = selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS);
    const keyOf = (proj: Project) => deriveLogicalProjectKeyFromSettings(proj, groupingSettings);
    const fleetKey = keyOf(fleetProject);
    const mrtnsKey = keyOf(mrtnsProject);
    const step48Key = keyOf(step48Project);
    const untaggedKey = keyOf(untaggedProject);
    const scratchKey = deriveLogicalProjectKeyFromSettings(taggedScratchProject, groupingSettings, {
      groupScratchProjects: true,
    });

    const fleetThread = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("fleet-thread"),
      projectId: fleetProject.id,
      title: "Fleet infra task",
    });
    const mrtnsThread = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("mrtns-thread"),
      projectId: mrtnsProject.id,
      title: "MRTNS invoice",
    });
    const step48Thread = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("step48-thread"),
      projectId: step48Project.id,
      title: "Step48 client order",
    });
    const untaggedThread = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("untagged-thread"),
      projectId: untaggedProject.id,
      title: "Side quest note",
    });
    const scratchFleetThread = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("scratch-fleet"),
      projectId: taggedScratchProject.id,
      title: "Scratch Fleet task",
      tags: ["Fleet"],
    });
    const scratchPlainThread = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("scratch-plain"),
      projectId: taggedScratchProject.id,
      title: "Scratch Plain task",
    });
    const scratchVatThread = makeThreadFixture({
      environmentId: local,
      id: ThreadId.make("scratch-vat"),
      projectId: taggedScratchProject.id,
      title: "Scratch VAT task",
      tags: ["VAT-2026"],
    });

    const routeThreadRef = scopeThreadRef(local, untaggedThread.id);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      fleetThread,
      mrtnsThread,
      step48Thread,
      untaggedThread,
      scratchFleetThread,
      scratchPlainThread,
      scratchVatThread,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: untaggedThread,
      defaultProjectRef: scopeProjectRef(untaggedProject.environmentId, untaggedProject.id),
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });

    return {
      fleetKey,
      mrtnsKey,
      step48Key,
      untaggedKey,
      scratchKey,
      projectTagsByKey: {
        [fleetKey]: ["Fleet"],
        [mrtnsKey]: ["MRTNS"],
        [step48Key]: ["Step48"],
      },
    };
  }

  it("clicks Untagged to hide tagged projects and matching scratch threads, hides pinned tagged folders, and clears via chip", async () => {
    using stack = new DisposableStack();
    const prevSettings = getClientSettings();
    const prevUiState = useUiStateStore.getState();
    stack.defer(() => __setClientSettingsForTests(prevSettings));
    stack.defer(() => useUiStateStore.setState(prevUiState, true));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const { fleetKey, mrtnsKey, step48Key, untaggedKey, scratchKey, projectTagsByKey } =
      setupBundleProjects(stack);

    useUiStateStore.setState({
      ...prevUiState,
      projectTagsByKey,
      sidebarProjectScopeKeys: [],
      sidebarProjectTagExclusion: null,
      sidebarGroupMode: "project",
      sidebarThreadTagFilter: null,
      projectExpandedById: {
        [`project:${fleetKey}`]: true,
        [`project:${mrtnsKey}`]: true,
        [`project:${step48Key}`]: true,
        [`project:${untaggedKey}`]: true,
        [`project:${scratchKey}`]: true,
      },
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/untagged-thread" },
    );

    await userEvent.click(screen.getByRole("combobox", { name: "Projects" }));
    const untaggedPill = page.getByTestId("project-scope-untagged-pill");
    await expect.element(untaggedPill).toBeVisible();
    await expect.element(untaggedPill).toHaveTextContent("Untagged(1)");

    await userEvent.click(untaggedPill);

    expect(useUiStateStore.getState().sidebarProjectTagExclusion).toEqual({ mode: "untagged" });
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([]);
    await expect
      .element(screen.getByRole("combobox", { name: "Projects: Untagged" }))
      .toBeInTheDocument();

    const excludedChip = screen.getByTestId("sidebar-triage-chip-excluded-tags");
    await expect.element(excludedChip).toBeInTheDocument();
    await expect.element(excludedChip).toHaveTextContent("Untagged");

    await expect.element(screen.getByText("Side quest note").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Scratch Plain task").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Scratch VAT task").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Fleet infra task")).not.toBeInTheDocument();
    await expect.element(screen.getByText("MRTNS invoice")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Step48 client order")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Scratch Fleet task")).not.toBeInTheDocument();
    // Pinned tagged project must not render an empty folder while excluded.
    await expect.element(screen.getByText("Fleet Core")).not.toBeInTheDocument();

    await userEvent.click(excludedChip);

    expect(useUiStateStore.getState().sidebarProjectTagExclusion).toBeNull();
    await expect.element(screen.getByText("Fleet infra task").first()).toBeInTheDocument();
    await expect.element(screen.getByText("MRTNS invoice").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Scratch Fleet task").first()).toBeInTheDocument();
  });

  it("right-clicks and Alt-clicks tag pills to exclude selectively without closing the popover", async () => {
    using stack = new DisposableStack();
    const prevSettings = getClientSettings();
    const prevUiState = useUiStateStore.getState();
    stack.defer(() => __setClientSettingsForTests(prevSettings));
    stack.defer(() => useUiStateStore.setState(prevUiState, true));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const { projectTagsByKey } = setupBundleProjects(stack);
    useUiStateStore.setState({
      ...prevUiState,
      projectTagsByKey,
      sidebarProjectScopeKeys: [],
      sidebarProjectTagExclusion: null,
      sidebarGroupMode: null,
      sidebarThreadTagFilter: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/untagged-thread" },
    );

    await userEvent.click(screen.getByRole("combobox", { name: "Projects" }));
    const fleetPill = page.getByRole("button", { name: /^Fleet\s*\(1\)/ });
    const mrtnsPill = page.getByRole("button", { name: /^MRTNS\s*\(1\)/ });
    await expect.element(fleetPill).toBeVisible();

    await userEvent.click(fleetPill, { button: "right" });
    await expect.element(fleetPill).toHaveAttribute("data-excluded", "true");
    // Popover stays open after right-click exclusion.
    await expect.element(mrtnsPill).toBeVisible();

    await userEvent.keyboard("{Alt>}");
    await userEvent.click(mrtnsPill);
    await userEvent.keyboard("{/Alt}");
    await expect.element(mrtnsPill).toHaveAttribute("data-excluded", "true");

    expect(useUiStateStore.getState().sidebarProjectTagExclusion).toEqual({
      mode: "tags",
      tags: ["Fleet", "MRTNS"],
    });

    const excludedChip = screen.getByTestId("sidebar-triage-chip-excluded-tags");
    await expect.element(excludedChip).toHaveTextContent("Except Fleet, MRTNS");

    await expect.element(screen.getByText("Step48 client order").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Side quest note").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Scratch Plain task").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Fleet infra task")).not.toBeInTheDocument();
    await expect.element(screen.getByText("MRTNS invoice")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Scratch Fleet task")).not.toBeInTheDocument();

    // Right-clicking an excluded pill stops excluding that tag while keeping the other excluded.
    await userEvent.click(fleetPill, { button: "right" });
    await expect.element(fleetPill).not.toHaveAttribute("data-excluded", "true");
    await expect.element(mrtnsPill).toHaveAttribute("data-excluded", "true");
    await expect.element(screen.getByText("Fleet infra task").first()).toBeInTheDocument();
    await expect.element(screen.getByText("MRTNS invoice")).not.toBeInTheDocument();
  });

  it("un-excludes one tag from Untagged when Shift-clicking it in the reopened popover", async () => {
    using stack = new DisposableStack();
    const prevSettings = getClientSettings();
    const prevUiState = useUiStateStore.getState();
    stack.defer(() => __setClientSettingsForTests(prevSettings));
    stack.defer(() => useUiStateStore.setState(prevUiState, true));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const { projectTagsByKey } = setupBundleProjects(stack);
    useUiStateStore.setState({
      ...prevUiState,
      projectTagsByKey,
      sidebarProjectScopeKeys: [],
      sidebarProjectTagExclusion: null,
      sidebarGroupMode: null,
      sidebarThreadTagFilter: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/untagged-thread" },
    );

    await userEvent.click(screen.getByRole("combobox", { name: "Projects" }));
    await userEvent.click(page.getByTestId("project-scope-untagged-pill"));
    await expect.element(screen.getByText("Step48 client order")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("combobox", { name: "Projects: Untagged" }));
    const step48Pill = page.getByRole("button", { name: /^Step48\s*\(1\)/ });
    await expect.element(step48Pill).toBeVisible();

    await userEvent.keyboard("{Shift>}");
    await userEvent.click(step48Pill);
    await userEvent.keyboard("{/Shift}");

    expect(useUiStateStore.getState().sidebarProjectTagExclusion).toEqual({
      mode: "tags",
      tags: ["Fleet", "MRTNS"],
    });
    await expect.element(screen.getByText("Step48 client order").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Side quest note").first()).toBeInTheDocument();
    await expect.element(screen.getByText("Fleet infra task")).not.toBeInTheDocument();
    await expect.element(screen.getByText("MRTNS invoice")).not.toBeInTheDocument();
  });
});

describe("quiet autopilot sidebar placement and badges", () => {
  it("routes a snoozed working thread into Working while executing and back to Snoozed when idle", async () => {
    using stack = new DisposableStack();
    const prevSettings = getClientSettings();
    const prevWorkingExpanded = localStorage.getItem("t3code:sidebar:working-expanded");
    const prevSnoozedExpanded = localStorage.getItem("t3code:sidebar:snoozed-expanded");
    stack.defer(() => __setClientSettingsForTests(prevSettings));
    stack.defer(() => {
      if (prevWorkingExpanded === null) localStorage.removeItem("t3code:sidebar:working-expanded");
      else localStorage.setItem("t3code:sidebar:working-expanded", prevWorkingExpanded);
      if (prevSnoozedExpanded === null) localStorage.removeItem("t3code:sidebar:snoozed-expanded");
      else localStorage.setItem("t3code:sidebar:snoozed-expanded", prevSnoozedExpanded);
    });
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });

    const { local, activeProject } = setupScratchEnvironment(stack);
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([local]);

    const snoozedThreadId = ThreadId.make("snoozed-quiet-working");
    const snoozedWorking = makeThreadFixture({
      environmentId: local,
      id: snoozedThreadId,
      projectId: activeProject.id,
      title: "Quiet working thread",
      snoozedAt: "2026-12-03T10:00:00.000Z",
      snoozedUntil: "2099-01-01T00:00:00.000Z",
      runtime: {
        status: "running",
        activeRunId: null,
        providerInstanceId: "codex" as never,
        providerName: "Codex",
        lastError: null,
        updatedAt: "2026-12-03T10:05:00.000Z",
      },
    });
    vi.mocked(useQuietThreadShells).mockReturnValue([snoozedWorking]);

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    const workingShelfToggle = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:working"]',
    )!;
    if (workingShelfToggle.getAttribute("aria-expanded") === "false") {
      await act(() => workingShelfToggle.click());
    }
    await expect.element(screen.getByText("Quiet working thread").first()).toBeInTheDocument();
    expect(screen.container.querySelector('[data-sidebar-row="shelf:snoozed"]')).toBeNull();

    const snoozedIdle = {
      ...snoozedWorking,
      runtime: null,
    };
    vi.mocked(useQuietThreadShells).mockReturnValue([snoozedIdle]);
    await screen.rerender(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    const snoozedShelfToggle = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:snoozed"]',
    )!;
    if (snoozedShelfToggle.getAttribute("aria-expanded") === "false") {
      await act(() => snoozedShelfToggle.click());
    }
    await expect.element(screen.getByText("Quiet working thread").first()).toBeInTheDocument();
    expect(screen.container.querySelector('[data-sidebar-row="shelf:working"]')).toBeNull();
  });

  it("renders autopilot watch and quiet schedule badges on snoozed rows", async () => {
    using stack = new DisposableStack();
    const prevSettings = getClientSettings();
    const prevSnoozedExpanded = localStorage.getItem("t3code:sidebar:snoozed-expanded");
    stack.defer(() => __setClientSettingsForTests(prevSettings));
    stack.defer(() => {
      if (prevSnoozedExpanded === null) localStorage.removeItem("t3code:sidebar:snoozed-expanded");
      else localStorage.setItem("t3code:sidebar:snoozed-expanded", prevSnoozedExpanded);
      autopilotState.watches = null;
      autopilotState.tasks = null;
    });
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });

    const { activeProject } = setupScratchEnvironment(stack);
    const autopilotEnv = EnvironmentId.make("local-autopilot-badges");
    const autopilotProject: Project = { ...activeProject, environmentId: autopilotEnv };
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([autopilotEnv]);
    vi.mocked(useProjects).mockReturnValue([autopilotProject]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          autopilotEnv,
          {
            scratchWorkspaceRoot: "/scratch",
            shellThreadFamilies: false,
            environment: { capabilities: {} },
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );

    const watchThreadId = ThreadId.make("snoozed-watch-row");
    const quietTaskThreadId = ThreadId.make("snoozed-task-row");
    autopilotState.watches = [
      {
        threadId: watchThreadId,
        condition: "DocuSign arrives",
        sources: ["email"],
        status: "active",
        judge: "standard",
        createdAt: "2026-12-03T10:00:00.000Z",
        maxWaitUntil: "2099-01-01T00:00:00.000Z",
        lastCheckedAt: null,
        endedAt: null,
        held: [],
        fired: null,
        lastError: null,
        action: "run_agent",
      },
    ];
    autopilotState.tasks = [
      {
        id: ScheduledTaskId.make("quiet-task-1"),
        title: "HSA check",
        prompt: "Check HSA balance",
        enabled: true,
        quiet: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId: autopilotProject.id,
        threadId: quietTaskThreadId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "user",
        creationSource: "web",
        createdAt: "2026-12-03T10:00:00.000Z",
        updatedAt: "2026-12-03T10:00:00.000Z",
        nextRunAt: "2099-01-01T00:00:00.000Z",
        lastRunAt: null,
        lastRunStatus: "never",
        lastRunError: null,
        runCount: 0,
      },
    ];

    const watchThread = makeThreadFixture({
      environmentId: autopilotEnv,
      id: watchThreadId,
      projectId: autopilotProject.id,
      title: "DocuSign autopilot",
      snoozedAt: "2026-12-03T10:00:00.000Z",
      snoozedUntil: "2099-01-01T00:00:00.000Z",
    });
    const taskThread = makeThreadFixture({
      environmentId: autopilotEnv,
      id: quietTaskThreadId,
      projectId: autopilotProject.id,
      title: "HSA loop",
      snoozedAt: "2026-12-03T10:00:00.000Z",
      snoozedUntil: "2099-01-02T00:00:00.000Z",
    });
    vi.mocked(useQuietThreadShells).mockReturnValue([watchThread, taskThread]);

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    const snoozedShelfToggle = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:snoozed"]',
    )!;
    if (snoozedShelfToggle.getAttribute("aria-expanded") === "false") {
      await act(() => snoozedShelfToggle.click());
    }
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-autopilot-badge="watch_autopilot"]'),
      ).not.toBeNull();
      expect(
        screen.container.querySelector('[data-autopilot-badge="scheduled_quiet"]'),
      ).not.toBeNull();
    });
  });
});
