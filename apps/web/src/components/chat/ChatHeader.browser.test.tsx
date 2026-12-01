import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({
  title: "",
  tagCalls: [] as Array<{ threadId: string; tag: string; tagged: boolean }>,
  knownTags: [] as string[],
  projects: [] as EnvironmentProject[],
  serverConfigs: new Map<EnvironmentId, unknown>(),
  threadShell: null as EnvironmentThreadShell | null,
  moveCalls: [] as Array<{ environmentId: string; threadId: string; projectId: string }>,
  moveResult: {
    _tag: "Success" as const,
    value: { projectId: "beta" },
  } as unknown,
  promoteCalls: [] as Array<{ environmentId: string; threadId: string }>,
  promoteResult: {
    _tag: "Success" as const,
    value: { projectId: "promoted" },
  } as unknown,
}));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("~/hooks/useProjectTags"), async (importOriginal) => ({
  ...(await importOriginal()),
  useKnownThreadAndProjectTags: () => ({
    allKnownTags: persisted.knownTags,
    activeScopeTags: [],
  }),
}));
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useProjects: () => persisted.projects,
  useServerConfigs: () => persisted.serverConfigs as never,
  useQuietThreadShell: (ref: unknown) => (ref === null ? null : persisted.threadShell),
}));
vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: ((command: { readonly label?: string }) =>
    async ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: { threadId: string; projectId?: string };
    }) => {
      if (command.label === "environment-data:projects:move-thread" && input.projectId) {
        persisted.moveCalls.push({
          environmentId,
          threadId: input.threadId,
          projectId: input.projectId,
        });
        return persisted.moveResult;
      }
      if (command.label === "environment-data:projects:create-from-thread") {
        persisted.promoteCalls.push({
          environmentId,
          threadId: input.threadId,
        });
        return persisted.promoteResult;
      }
      return { _tag: "Success", value: undefined };
    }) as never,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({
      input,
    }: {
      input: { title?: string; threadId?: string; tag?: string; tagged?: boolean };
    }) => {
      if (typeof input.title === "string") {
        persisted.title = input.title;
      } else if (typeof input.threadId === "string" && typeof input.tag === "string") {
        persisted.tagCalls.push({
          threadId: input.threadId,
          tag: input.tag,
          tagged: Boolean(input.tagged),
        });
      }
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({ openMenu, closeMenu: () => {} }),
}));

import appCss from "../../index.css?inline";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { toastManager } from "~/components/ui/toast";
import { useUiStateStore } from "~/uiStateStore";
import { makeThreadFixture } from "../../test-fixtures";
import { render, stubGlobal } from "../../../test/render";
import { ChatHeader } from "./ChatHeader";

function setupPersisted(): Disposable {
  persisted.title = "";
  persisted.tagCalls = [];
  persisted.knownTags = [];
  persisted.projects = [];
  persisted.serverConfigs = new Map();
  persisted.threadShell = null;
  persisted.moveCalls = [];
  persisted.moveResult = { _tag: "Success", value: { projectId: ProjectId.make("beta") } };
  persisted.promoteCalls = [];
  persisted.promoteResult = { _tag: "Success", value: { projectId: ProjectId.make("promoted") } };
  return {
    [Symbol.dispose]() {
      persisted.title = "";
      persisted.tagCalls = [];
      persisted.knownTags = [];
      persisted.projects = [];
      persisted.serverConfigs = new Map();
      persisted.threadShell = null;
      persisted.moveCalls = [];
      persisted.promoteCalls = [];
    },
  };
}

function makeProjectFixture(input: {
  id: string;
  environmentId: EnvironmentId;
  title: string;
  workspaceRoot: string;
  isScratch?: true;
}): EnvironmentProject {
  return {
    id: ProjectId.make(input.id),
    environmentId: input.environmentId,
    title: input.title,
    workspaceRoot: input.workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    ...(input.isScratch ? { isScratch: true as const } : {}),
  } as unknown as EnvironmentProject;
}

function header(title: string) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    using _persisted = setupPersisted();
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await screen.getByText("Outside rename").click();

    await expect.element(input).not.toBeInTheDocument();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    expect(persisted.title).toBe("My edited title");
  },
);

it("opens the thread menu on a desktop title click without waiting", async () => {
  using _persisted = setupPersisted();
  openMenu.mockClear();
  using _bridge = stubGlobal("desktopBridge", {});
  await using screen = await render(header("New thread"));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).click();
  expect(openMenu).toHaveBeenCalledOnce();
});

it("keeps the Escape that cancels a rename from also reaching window shortcuts", async () => {
  using _persisted = setupPersisted();
  persisted.title = "New thread";
  await using screen = await render(header(persisted.title));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await input.fill("Unsaved title");

  // The thread find bar closes from a window keydown listener that skips handled events.
  const windowEscapes: boolean[] = [];
  const recordEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") windowEscapes.push(event.defaultPrevented);
  };
  window.addEventListener("keydown", recordEscape);
  using _listener = {
    [Symbol.dispose]: () => window.removeEventListener("keydown", recordEscape),
  };
  await userEvent.keyboard("{Escape}");

  await expect.element(input).not.toBeInTheDocument();
  expect(persisted.title).toBe("New thread");
  expect(windowEscapes).toEqual([true]);
});

it("renders tags and faint +tag trigger at the end of regular and scratch thread titles and supports existing or new tags", async () => {
  using _persisted = setupPersisted();
  const environmentId = EnvironmentId.make("environment");
  persisted.knownTags = ["MRTNS", "Infra", "Backend"];
  const regularProject = makeProjectFixture({
    id: "regular",
    environmentId,
    title: "Core Repo",
    workspaceRoot: "/workspace/core",
  });

  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Regular chat"
      activeThreadTags={["MRTNS"]}
      isServerThread
      activeProject={regularProject}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );

  const currentBreadcrumb = screen.container.querySelector<HTMLElement>('[aria-current="page"]');
  const headerTags = currentBreadcrumb?.querySelector<HTMLElement>(
    '[data-scratch-thread-tags="header"]',
  );
  expect(headerTags).not.toBeNull();
  expect(headerTags?.textContent).toContain("MRTNS");
  expect(headerTags?.textContent).toContain("tag");

  const projectBreadcrumb = screen.container.querySelector("nav ol > li:first-child");
  expect(projectBreadcrumb?.querySelector('[data-scratch-thread-tags="header"]')).toBeNull();

  const trigger = screen.container.querySelector<HTMLElement>(
    '[data-scratch-tag-trigger="header"]',
  );
  if (!trigger) throw new Error("Header tag trigger did not render.");
  await userEvent.click(trigger);

  await expect.element(page.getByRole("button", { name: "Infra" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Infra" }));
  await vi.waitFor(() => {
    expect(persisted.tagCalls).toContainEqual({
      threadId: "thread",
      tag: "Infra",
      tagged: true,
    });
  });

  const input = page.getByRole("textbox", { name: "Add tag" });
  await input.fill("Urgent");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(persisted.tagCalls).toContainEqual({
      threadId: "thread",
      tag: "Urgent",
      tagged: true,
    });
  });

  await userEvent.click(screen.getByRole("button", { name: "Remove tag MRTNS" }));
  await vi.waitFor(() => {
    expect(persisted.tagCalls).toContainEqual({
      threadId: "thread",
      tag: "MRTNS",
      tagged: false,
    });
  });

  // Also shows faint "+ tag" trigger on a regular project thread with no tags yet.
  await screen.rerender(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Untitled task"
      activeThreadTags={[]}
      isServerThread
      activeProject={regularProject}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );
  const emptyTrigger = screen.container.querySelector<HTMLElement>(
    '[data-scratch-tag-trigger="header"]',
  );
  expect(emptyTrigger?.textContent).toContain("tag");
});

it("moves a running server thread when clicking the project breadcrumb and announces scheduled moves", async () => {
  using _persisted = setupPersisted();
  const environmentId = EnvironmentId.make("environment");
  const threadId = ThreadId.make("thread-running");
  const scratchProject = makeProjectFixture({
    id: "scratch",
    environmentId,
    title: "No project",
    workspaceRoot: "/scratch",
    isScratch: true,
  });
  const alphaProject = makeProjectFixture({
    id: "alpha",
    environmentId,
    title: "Alpha",
    workspaceRoot: "/workspace/alpha",
  });
  const betaProject = makeProjectFixture({
    id: "beta",
    environmentId,
    title: "Beta",
    workspaceRoot: "/workspace/beta",
  });
  persisted.projects = [scratchProject, alphaProject, betaProject];
  persisted.serverConfigs = new Map([
    [
      environmentId,
      {
        scratchWorkspaceRoot: "/scratch",
        environment: {
          capabilities: { threadProjectMove: true, threadProjectFromScratch: true },
        },
      },
    ],
  ]);
  persisted.threadShell = makeThreadFixture({
    environmentId,
    id: threadId,
    projectId: scratchProject.id,
    runtime: {
      status: "running",
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  }) as unknown as EnvironmentThreadShell;
  persisted.moveResult = {
    _tag: "Success",
    value: { projectId: betaProject.id, scheduled: true },
  };
  const toastSpy = vi.spyOn(toastManager, "add");
  using _restoreSpy = { [Symbol.dispose]: () => toastSpy.mockRestore() };

  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={threadId}
      activeThreadTitle="Running thread"
      isServerThread
      activeProject={scratchProject}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );

  const projectTrigger = screen.container.querySelector<HTMLElement>(
    "[data-header-project-move-trigger]",
  );
  if (!projectTrigger) throw new Error("Header project move trigger did not render.");
  await userEvent.click(projectTrigger);

  const filterInput = page.getByRole("textbox", { name: "Filter target projects" });
  await expect.element(filterInput).toBeVisible();
  await filterInput.fill("Bet");
  await expect.element(page.getByTestId("header-move-target-alpha")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("header-move-target-beta")).toBeVisible();

  await userEvent.click(page.getByTestId("header-move-target-beta"));
  await vi.waitFor(() => {
    expect(persisted.moveCalls).toEqual([
      { environmentId: "environment", threadId: "thread-running", projectId: "beta" },
    ]);
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "success",
        title: "Move scheduled",
        description: "Moves to Beta when this turn finishes",
      }),
    );
  });
});

it("turns an eligible running No project thread into a project from the header popover", async () => {
  using _persisted = setupPersisted();
  const environmentId = EnvironmentId.make("environment");
  const threadId = ThreadId.make("thread-promote");
  const scratchProject = makeProjectFixture({
    id: "scratch",
    environmentId,
    title: "No project",
    workspaceRoot: "/scratch",
    isScratch: true,
  });
  const alphaProject = makeProjectFixture({
    id: "alpha",
    environmentId,
    title: "Alpha",
    workspaceRoot: "/workspace/alpha",
  });
  persisted.projects = [scratchProject, alphaProject];
  persisted.serverConfigs = new Map([
    [
      environmentId,
      {
        scratchWorkspaceRoot: "/scratch",
        environment: {
          capabilities: { threadProjectMove: true, threadProjectFromScratch: true },
        },
      },
    ],
  ]);
  persisted.threadShell = makeThreadFixture({
    environmentId,
    id: threadId,
    projectId: scratchProject.id,
    worktreePath: "/scratch/worktree-1",
    runtime: {
      status: "running",
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  }) as unknown as EnvironmentThreadShell;
  persisted.promoteResult = {
    _tag: "Success",
    value: { projectId: ProjectId.make("promoted"), scheduled: true },
  };
  const toastSpy = vi.spyOn(toastManager, "add");
  using _restoreSpy = { [Symbol.dispose]: () => toastSpy.mockRestore() };

  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={threadId}
      activeThreadTitle="Scratch worktree"
      isServerThread
      activeProject={scratchProject}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );

  const projectTrigger = screen.container.querySelector<HTMLElement>(
    "[data-header-project-move-trigger]",
  );
  if (!projectTrigger) throw new Error("Header project move trigger did not render.");
  await userEvent.click(projectTrigger);

  await expect.element(page.getByTestId("header-turn-into-project")).toBeVisible();
  await userEvent.click(page.getByTestId("header-turn-into-project"));

  await vi.waitFor(() => {
    expect(persisted.promoteCalls).toEqual([
      { environmentId: "environment", threadId: "thread-promote" },
    ]);
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "success",
        title: "Project creation scheduled",
        description: "Turns into a project when this turn finishes",
      }),
    );
  });
});

it("moves a draft thread to another project from the header breadcrumb while keeping its tags", async () => {
  using _persisted = setupPersisted();
  const environmentId = EnvironmentId.make("environment");
  const draftId = DraftId.make("draft-header-move");
  const scratchProject = makeProjectFixture({
    id: "scratch",
    environmentId,
    title: "No project",
    workspaceRoot: "/scratch",
    isScratch: true,
  });
  const betaProject = makeProjectFixture({
    id: "beta",
    environmentId,
    title: "Beta",
    workspaceRoot: "/workspace/beta",
  });
  persisted.projects = [scratchProject, betaProject];
  persisted.serverConfigs = new Map([
    [
      environmentId,
      {
        scratchWorkspaceRoot: "/scratch",
        environment: {
          capabilities: { threadProjectMove: true },
        },
      },
    ],
  ]);

  const scratchRef = scopeProjectRef(environmentId, scratchProject.id);
  const betaRef = scopeProjectRef(environmentId, betaProject.id);
  useComposerDraftStore.getState().setProjectDraftThreadId(scratchRef, draftId, {
    tags: ["MRTNS"],
  });
  using _cleanup = {
    [Symbol.dispose]: () => {
      useComposerDraftStore.getState().clearComposerContent(draftId);
      useComposerDraftStore.getState().clearProjectDraftThreadId(scratchRef);
      useComposerDraftStore.getState().clearProjectDraftThreadId(betaRef);
    },
  };

  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make(draftId)}
      activeThreadTitle="New thread"
      activeThreadTags={["MRTNS"]}
      isServerThread={false}
      draftId={draftId}
      activeProject={scratchProject}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );

  const projectTrigger = screen.container.querySelector<HTMLElement>(
    "[data-header-project-move-trigger]",
  );
  if (!projectTrigger) throw new Error("Header project move trigger did not render.");
  await userEvent.click(projectTrigger);
  await userEvent.click(page.getByTestId("header-move-target-beta"));

  await vi.waitFor(() => {
    const session = useComposerDraftStore.getState().getDraftSession(draftId);
    expect(session?.projectId).toBe(betaProject.id);
    expect(session?.tags).toEqual(["MRTNS"]);
  });
});

it("renders unclipped -15deg monochrome header tags that toggle click-to-filter separately from hover remove", async () => {
  using _persisted = setupPersisted();
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  const prevUiState = useUiStateStore.getState();
  stack.defer(() => useUiStateStore.setState(prevUiState, true));
  useUiStateStore.setState({ ...prevUiState, sidebarThreadTagFilter: null });

  const environmentId = EnvironmentId.make("environment");
  const regularProject = makeProjectFixture({
    id: "regular",
    environmentId,
    title: "Core Repo",
    workspaceRoot: "/workspace/core",
  });

  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Header tag continuity"
      activeThreadTags={["MRTNS", "Docs"]}
      isServerThread
      activeProject={regularProject}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );

  const breadcrumbNav = screen.container.querySelector<HTMLElement>(
    "nav[aria-label='Thread breadcrumb']",
  );
  expect(breadcrumbNav).not.toBeNull();
  expect(getComputedStyle(breadcrumbNav!).overflow).toBe("visible");

  const pillWrapper = screen.container.querySelector<HTMLElement>('[data-angled-tag="MRTNS"]')!;
  const pillFilterButton = screen.container.querySelector<HTMLElement>(
    '[data-angled-tag-button="MRTNS"]',
  )!;
  expect(getComputedStyle(pillWrapper).transform).not.toBe("none");

  await userEvent.click(pillFilterButton);
  expect(useUiStateStore.getState().sidebarThreadTagFilter).toBe("MRTNS");
  await vi.waitFor(() => {
    expect(pillWrapper.getAttribute("data-active-filter")).toBe("true");
    expect(pillFilterButton.getAttribute("aria-pressed")).toBe("true");
  });

  await userEvent.click(pillFilterButton);
  expect(useUiStateStore.getState().sidebarThreadTagFilter).toBeNull();
  expect(pillWrapper.getAttribute("data-active-filter")).toBeNull();

  await userEvent.hover(pillWrapper);
  const removeButton = screen.getByRole("button", { name: "Remove tag MRTNS" });
  await expect.element(removeButton).toBeVisible();
  await userEvent.click(removeButton);
  await vi.waitFor(() => {
    expect(persisted.tagCalls).toContainEqual({
      threadId: "thread",
      tag: "MRTNS",
      tagged: false,
    });
  });
  expect(useUiStateStore.getState().sidebarThreadTagFilter).toBeNull();
});
