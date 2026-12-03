import appCss from "../index.css?inline";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { useThreadSearch } from "../state/queries";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { useUiStateStore } from "../uiStateStore";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { openThreadFindOnQuery } from "./chat/threadFindStore";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../state/queries", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("./chat/threadFindStore", { spy: true });
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const ENV = EnvironmentId.make("local");

function makeProject(id: string, title: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: ENV,
    title,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

function setupSidebarSearchTest(
  stack: DisposableStack,
  options: {
    readonly projects: Project[];
    readonly threads: EnvironmentThreadShell[];
    readonly routeThread: EnvironmentThreadShell;
    readonly scopedProjectKeys?: string[];
  },
) {
  const prevSettings = getClientSettings();
  const prevUiState = useUiStateStore.getState();
  const prevThreadSearch = vi.mocked(useThreadSearch).getMockImplementation();
  const prevOpenFind = vi.mocked(openThreadFindOnQuery).getMockImplementation();

  stack.defer(() => __setClientSettingsForTests(prevSettings));
  stack.defer(() => useUiStateStore.setState(prevUiState, true));
  stack.defer(() => {
    if (prevThreadSearch) {
      vi.mocked(useThreadSearch).mockImplementation(prevThreadSearch);
    } else {
      vi.mocked(useThreadSearch).mockReset();
    }
    if (prevOpenFind) {
      vi.mocked(openThreadFindOnQuery).mockImplementation(prevOpenFind);
    } else {
      vi.mocked(openThreadFindOnQuery).mockReset();
    }
  });

  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  useUiStateStore.setState({
    ...prevUiState,
    projectExpandedById: {},
    sidebarProjectScopeKeys: options.scopedProjectKeys ?? [],
    sidebarProjectTagExclusion: null,
    sidebarThreadTagFilter: null,
    sidebarGroupMode: null,
    sidebarUrgencyOrder: true,
    sidebarAutoCollapseDone: false,
  });

  vi.mocked(useNowMinute).mockReturnValue("2026-12-03T14:30");
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV]);
  vi.mocked(useProjects).mockReturnValue(options.projects);
  vi.mocked(useQuietThreadShells).mockReturnValue(options.threads);
  vi.mocked(readEnvironmentScope).mockReturnValue(true);
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        ENV,
        {
          scratchWorkspaceRoot: "/tmp/t3-scratch",
          shellThreadFamilies: false,
          environment: { capabilities: {} },
        } as unknown as EnvironmentServerConfig,
      ],
    ]),
  );

  const routeRef = scopeThreadRef(ENV, options.routeThread.id);
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeRef });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: options.routeThread,
    defaultProjectRef: scopeProjectRef(ENV, options.projects[0]!.id),
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: routeRef,
  });
}

describe("sidebar session search", () => {
  it("surfaces message matches from other projects when scoped and opens in-thread find on selection", async () => {
    using stack = new DisposableStack();
    const projectA = makeProject("project-a", "T3 Code Project");
    const projectB = makeProject("project-b", "Step48.com");
    const threadA = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("thread-a"),
      projectId: projectA.id,
      title: "Alpha session",
    });
    const threadB = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("thread-b"),
      projectId: projectB.id,
      title: "Recruit Beta Testers With $1 Code",
    });

    const groupingSettings = selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS);
    const projectAKey = deriveLogicalProjectKeyFromSettings(projectA, groupingSettings);

    setupSidebarSearchTest(stack, {
      projects: [projectA, projectB],
      threads: [threadA, threadB],
      routeThread: threadA,
      scopedProjectKeys: [projectAKey],
    });

    vi.mocked(useThreadSearch).mockImplementation((environmentIds, query, scope = {}) => {
      if (environmentIds.length === 0 || query.trim().length < 3) {
        return { matches: [], query: "", isPending: false, failed: false };
      }
      if (scope.projectIds && scope.projectIds.includes(projectA.id)) {
        return { matches: [], query: query.trim(), isPending: false, failed: false };
      }
      return {
        matches: [
          {
            environmentId: ENV,
            threadId: threadB.id,
            projectId: projectB.id,
            messageId: MessageId.make("msg-aabeta"),
            source: "assistant",
            snippet: "…Mint a dedicated promo code AABETA1 on the same $749 coupon…",
            messageCreatedAt: "2026-12-03T19:17:19.160Z",
            hits: 1,
          },
        ],
        query: query.trim(),
        isPending: false,
        failed: false,
      };
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-a" },
    );

    const searchInput = page.getByRole("combobox", { name: "Search threads" });
    await userEvent.fill(searchInput, "AABETA");

    await expect.element(screen.getByText("Other projects")).toBeInTheDocument();
    await expect.element(screen.getByText("Recruit Beta Testers With $1 Code")).toBeInTheDocument();
    await expect.element(screen.getByText("Step48.com")).toBeInTheDocument();

    const highlightedMark = screen.container.querySelector("mark.search-match-highlight");
    expect(highlightedMark?.textContent).toBe("AABETA");

    await userEvent.click(screen.getByRole("option"));

    await expect.element(searchInput).toHaveValue("");
    expect(openThreadFindOnQuery).toHaveBeenCalledWith(
      scopedThreadKey(scopeThreadRef(ENV, threadB.id)),
      {
        query: "AABETA",
        start: { entryId: MessageId.make("msg-aabeta"), occurrence: 0 },
      },
    );
  });

  it("renders Titles and In messages sections, highlights matches, shows hit count, and shows pending indicator", async () => {
    using stack = new DisposableStack();
    const projectA = makeProject("project-a", "T3 Code Project");
    const titleThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("thread-title"),
      projectId: projectA.id,
      title: "Fix deployment check",
    });
    const contentThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("thread-content"),
      projectId: projectA.id,
      title: "Billing audit",
    });

    setupSidebarSearchTest(stack, {
      projects: [projectA],
      threads: [titleThread, contentThread],
      routeThread: titleThread,
    });

    let pendingState = true;
    vi.mocked(useThreadSearch).mockImplementation((environmentIds, query) => {
      if (environmentIds.length === 0 || query.trim().length < 3) {
        return { matches: [], query: "", isPending: false, failed: false };
      }
      if (pendingState) {
        return { matches: [], query: "", isPending: true, failed: false };
      }
      return {
        matches: [
          {
            environmentId: ENV,
            threadId: contentThread.id,
            projectId: projectA.id,
            messageId: MessageId.make("msg-deploy"),
            source: "user",
            snippet: "Please deploy the worker carefully",
            messageCreatedAt: "2026-12-03T19:00:00.000Z",
            hits: 3,
          },
        ],
        query: query.trim(),
        isPending: false,
        failed: false,
      };
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-title" },
    );

    const searchInput = page.getByRole("combobox", { name: "Search threads" });
    await userEvent.fill(searchInput, "deploy");

    await expect.element(screen.getByText("Titles")).toBeInTheDocument();
    await expect.element(screen.getByText("Searching thread messages…")).toBeInTheDocument();

    pendingState = false;
    await userEvent.clear(searchInput);
    await userEvent.fill(searchInput, "deploy");

    await expect.element(screen.getByText("Titles")).toBeInTheDocument();
    await expect.element(screen.getByText("In messages")).toBeInTheDocument();
    await expect.element(screen.getByText("(3)")).toBeInTheDocument();

    const marks = [...screen.container.querySelectorAll("mark.search-match-highlight")].map(
      (el) => el.textContent,
    );
    expect(marks).toEqual(["deploy", "deploy"]);
  });

  it("shows a 3+ characters hint when a short query has no title matches", async () => {
    using stack = new DisposableStack();
    const projectA = makeProject("project-a", "T3 Code Project");
    const threadA = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("thread-a"),
      projectId: projectA.id,
      title: "Alpha session",
    });

    setupSidebarSearchTest(stack, {
      projects: [projectA],
      threads: [threadA],
      routeThread: threadA,
    });

    vi.mocked(useThreadSearch).mockReturnValue({
      matches: [],
      query: "",
      isPending: false,
      failed: false,
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-a" },
    );

    await userEvent.fill(page.getByRole("combobox", { name: "Search threads" }), "zz");
    await expect
      .element(screen.getByText("No title matches. Type 3+ characters to search inside messages."))
      .toBeInTheDocument();
  });

  it("gives the sidebar search bar a distinct background color in light and dark modes", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    stack.defer(() => document.documentElement.classList.remove("dark"));

    const projectA = makeProject("project-a", "T3 Code Project");
    const threadA = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("thread-a"),
      projectId: projectA.id,
      title: "Alpha session",
    });

    setupSidebarSearchTest(stack, {
      projects: [projectA],
      threads: [threadA],
      routeThread: threadA,
    });

    vi.mocked(useThreadSearch).mockReturnValue({
      matches: [],
      query: "",
      isPending: false,
      failed: false,
    });

    await using screen = await render(
      <SidebarProvider>
        <div data-app-sidebar="" className="w-72 bg-sidebar text-sidebar-foreground">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
      { router: "/local/thread-a" },
    );

    const sidebarEl = screen.container.querySelector<HTMLElement>("[data-app-sidebar]")!;
    const searchField = screen.container.querySelector<HTMLElement>(
      '[data-slot="sidebar-search-field"]',
    )!;
    const searchInput = page.getByRole("combobox", { name: "Search threads" });

    expect(getComputedStyle(searchField).backgroundColor).not.toBe(
      getComputedStyle(sidebarEl).backgroundColor,
    );
    await userEvent.click(searchInput);
    expect(getComputedStyle(searchField).backgroundColor).not.toBe(
      getComputedStyle(sidebarEl).backgroundColor,
    );

    document.documentElement.classList.add("dark");
    await expect
      .poll(() => getComputedStyle(searchField).backgroundColor)
      .not.toBe(getComputedStyle(sidebarEl).backgroundColor);
    await userEvent.click(searchInput);
    expect(getComputedStyle(searchField).backgroundColor).not.toBe(
      getComputedStyle(sidebarEl).backgroundColor,
    );
  });
});
