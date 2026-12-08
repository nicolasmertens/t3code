import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  type LocalApi,
  ProjectId,
  ProviderInstanceId,
  type ScopedThreadRef,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTask,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { fakeTimers, render } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { readMoveThreadProjectTargets, useThreadActions } from "../hooks/useThreadActions";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { readLocalApi } from "../localApi";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { useConnectedScheduledTasks } from "../state/scheduledTasks";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useUiStateStore } from "../uiStateStore";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import type { SidebarRouteReveal } from "./sidebar/routeReveal";
import { SidebarProvider } from "./ui/sidebar";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadActions", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../state/scheduledTasks", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-atom-command", { spy: true });
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const ENV = EnvironmentId.make("local");
const SCRATCH_ROOT = "/tmp/t3-scratch";

function makeProject(id: string, title: string, overrides: Partial<Project> = {}): Project {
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
    ...overrides,
  };
}

function setupSidebarMocks(
  stack: DisposableStack,
  projects: Project[],
  threads: EnvironmentThreadShell[],
  routeThread: EnvironmentThreadShell,
) {
  const prevSettings = getClientSettings();
  const prevUiState = useUiStateStore.getState();
  stack.defer(() => __setClientSettingsForTests(prevSettings));
  stack.defer(() => useUiStateStore.setState(prevUiState, true));
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  useUiStateStore.setState({
    ...prevUiState,
    projectExpandedById: {},
    sidebarProjectScopeKeys: [],
    sidebarGroupMode: null,
    sidebarUrgencyOrder: true,
    sidebarAutoCollapseDone: false,
    sidebarOldestFirst: false,
    sidebarStatusGroupExpandedById: {},
    sidebarShelfFolderExpandedById: {},
  });

  const moveMock = vi.fn(async () => AsyncResult.success(undefined));
  const prevMoveTargets = vi.mocked(readMoveThreadProjectTargets).getMockImplementation();
  stack.defer(() => {
    if (prevMoveTargets) {
      vi.mocked(readMoveThreadProjectTargets).mockImplementation(prevMoveTargets);
    } else {
      vi.mocked(readMoveThreadProjectTargets).mockReset();
    }
  });
  vi.mocked(readMoveThreadProjectTargets).mockReturnValue(
    projects
      .filter((project) => !project.isScratch)
      .map((project) => ({ id: project.id, name: project.title })),
  );
  vi.mocked(useNowMinute).mockReturnValue("2026-03-10T12:00");
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV]);
  vi.mocked(useConnectedScheduledTasks).mockReturnValue({
    entries: [],
    tasksByEnvironment: new Map(),
    timeZoneByEnvironment: new Map(),
    isLoading: false,
  });
  vi.mocked(useProjects).mockReturnValue(projects);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(readEnvironmentScope).mockReturnValue(true);
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(useAtomCommand).mockReturnValue(moveMock as never);
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        ENV,
        {
          scratchWorkspaceRoot: SCRATCH_ROOT,
          shellThreadFamilies: false,
          environment: { capabilities: { threadProjectMove: true } },
        } as unknown as EnvironmentServerConfig,
      ],
    ]),
  );
  const routeRef = scopeThreadRef(ENV, routeThread.id);
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeRef });
  const handleNewThread = vi.fn().mockResolvedValue(null);
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: routeThread,
    defaultProjectRef: scopeProjectRef(ENV, projects[0]!.id),
    defaultProjectFallbackReady: true,
    handleNewThread,
    routeDraftId: null,
    routeThreadRef: routeRef,
  });

  return { moveMock, handleNewThread };
}

describe("sidebar queue grouping and triage", () => {
  it("switches between Flat, By project, and By status via header menu and g p chord, with triage chips and rollups", async () => {
    using stack = new DisposableStack();
    const fleet = makeProject("fleet", "Fleet Architecture");
    const godwit = makeProject("godwit", "GodWit Mail");
    const scratch = makeProject("scratch", "No project", {
      workspaceRoot: SCRATCH_ROOT,
      isScratch: true,
    });

    const latestCompletedRun = {
      runId: "run-1" as never,
      status: "completed" as const,
      requestedAt: "2026-03-10T10:00:00.000Z",
      startedAt: "2026-03-10T10:00:05.000Z",
      completedAt: "2026-03-10T10:05:00.000Z",
      assistantMessageId: null,
    };

    const completedRuntime = {
      status: "completed" as const,
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-03-10T10:05:00.000Z",
    };

    const pinnedThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-pinned"),
      projectId: scratch.id,
      title: "Pinned HeyGen Ads",
      pinnedAt: "2026-03-10T09:00:00.000Z",
      latestRun: latestCompletedRun,
      runtime: completedRuntime,
      lastVisitedAt: "2026-03-10T10:06:00.000Z",
    });
    const limitedThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-limited"),
      projectId: fleet.id,
      title: "Fleet Storage Cutover",
      latestRun: latestCompletedRun,
      lastVisitedAt: "2026-03-10T10:06:00.000Z",
      runtime: {
        status: "failed",
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: "Quota reached",
        lastErrorClass: "usage_limit",
        updatedAt: "2026-03-10T10:05:00.000Z",
      },
    });
    const doneThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-done"),
      projectId: godwit.id,
      title: "JMAP Integration Audit",
      latestRun: latestCompletedRun,
      runtime: completedRuntime,
      lastVisitedAt: "2026-03-10T10:04:00.000Z",
    });
    const scratchThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-scratch"),
      projectId: scratch.id,
      title: "MRTNS books audit",
      latestRun: latestCompletedRun,
      runtime: completedRuntime,
      lastVisitedAt: "2026-03-10T10:06:00.000Z",
    });

    setupSidebarMocks(
      stack,
      [godwit, fleet, scratch],
      [pinnedThread, limitedThread, doneThread, scratchThread],
      scratchThread,
    );

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: `/local/${scratchThread.id}` },
    );

    // Starts in Flat mode by default: no project folders or triage filter bar.
    expect(screen.container.querySelector('[data-testid="sidebar-project-folder"]')).toBeNull();
    expect(screen.container.querySelector('[data-testid="sidebar-triage-filters"]')).toBeNull();

    // Press "g" then "p" to toggle into By project grouped mode.
    await userEvent.keyboard("g");
    await userEvent.keyboard("p");

    await expect.element(screen.getByTestId("sidebar-triage-filters")).toBeVisible();
    await expect.element(screen.getByTestId("sidebar-pinned-strip")).toBeVisible();
    await expect.element(screen.getByText("Pinned HeyGen Ads")).toBeVisible();

    // Urgency order puts Fleet (Limited) before GodWit (Done-only) and pins quiet No project at bottom.
    const folderTexts = Array.from(
      screen.container.querySelectorAll('[data-testid="sidebar-project-folder"]'),
    ).map((el) => el.textContent ?? "");
    expect(folderTexts[0]).toContain("Fleet Architecture");
    expect(folderTexts[1]).toContain("GodWit Mail");
    expect(folderTexts[2]).toContain("No project");

    // Collapsing Fleet surfaces the attention rollup pill ("1 !").
    const fleetBtn = screen.getByRole("button", { name: /^Fleet Architecture/ });
    await userEvent.click(fleetBtn);
    await expect.element(screen.getByTestId("sidebar-folder-rollup-attention")).toBeVisible();
    await expect
      .element(screen.getByTestId("sidebar-folder-rollup-attention"))
      .toHaveTextContent("1 !");

    // Clicking the Attention triage chip filters down to only the attention thread.
    await userEvent.click(screen.getByTestId("sidebar-triage-chip-attention"));
    expect(screen.container.querySelectorAll('[data-testid="sidebar-project-folder"]').length).toBe(
      1,
    );

    // Reset filter by clicking Attention again.
    await userEvent.click(screen.getByTestId("sidebar-triage-chip-attention"));
    expect(screen.container.querySelectorAll('[data-testid="sidebar-project-folder"]').length).toBe(
      3,
    );

    // Switch to By status via header group mode menu.
    await userEvent.click(screen.getByTestId("sidebar-group-mode-trigger"));
    await userEvent.click(page.getByRole("menuitemradio", { name: /By status/ }));

    await expect.element(screen.getByTestId("sidebar-status-group-attention")).toBeVisible();
    await expect.element(screen.getByTestId("sidebar-status-group-active")).toBeVisible();
    await expect.element(screen.getByTestId("sidebar-status-group-done")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect
      .element(page.getByRole("menuitemradio", { name: /By status/ }))
      .not.toBeInTheDocument();

    // Toggle back to Flat via g p chord.
    await userEvent.keyboard("g");
    await userEvent.keyboard("p");
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector('[data-testid="sidebar-status-group-attention"]'),
      ).toBeNull(),
    );
  });

  it("opens quick-assign via m shortcut and Organize popover for No project threads", async () => {
    using stack = new DisposableStack();
    const humble = makeProject("humble", "Humble Tools");
    const scratch = makeProject("scratch", "No project", {
      workspaceRoot: SCRATCH_ROOT,
      isScratch: true,
    });
    const scratchThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-scratch"),
      projectId: scratch.id,
      title: "Humble Tools Funnels",
    });

    const { moveMock } = setupSidebarMocks(
      stack,
      [humble, scratch],
      [scratchThread],
      scratchThread,
    );
    useUiStateStore.getState().setSidebarGroupMode("project");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: `/local/${scratchThread.id}` },
    );

    // Click Organize on No project header to open the organize dialog.
    await expect.element(screen.getByTestId("sidebar-organize-no-project")).toBeVisible();
    await userEvent.click(screen.getByTestId("sidebar-organize-no-project"));
    await expect.element(page.getByText("Organize No project threads")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Organize No project threads")).not.toBeInTheDocument();

    // Press "m" to open the quick Move thread to project dialog and pick Humble Tools.
    await userEvent.keyboard("m");
    await expect.element(page.getByText("Move thread to project")).toBeVisible();
    await userEvent.click(page.getByTestId(`sidebar-move-target-${humble.id}`));

    await vi.waitFor(() =>
      expect(moveMock).toHaveBeenCalledWith({
        environmentId: ENV,
        input: { threadId: scratchThread.id, projectId: humble.id },
      }),
    );
  });

  it("folds working threads into the bottom Working shelf in By project mode and groups Working, Snoozed, and Settled by project", async () => {
    using stack = new DisposableStack();
    for (const key of [
      "t3code:sidebar:working-expanded",
      "t3code:sidebar:snoozed-expanded",
      "t3code:sidebar:settled-expanded",
    ]) {
      const previous = localStorage.getItem(key);
      stack.defer(() => {
        if (previous === null) localStorage.removeItem(key);
        else localStorage.setItem(key, previous);
      });
      localStorage.setItem(key, "false");
    }

    const fleet = makeProject("fleet", "Fleet Architecture");
    const godwit = makeProject("godwit", "GodWit Mail");

    const latestCompletedRun = {
      runId: "run-1" as never,
      status: "completed" as const,
      requestedAt: "2026-03-10T10:00:00.000Z",
      startedAt: "2026-03-10T10:00:05.000Z",
      completedAt: "2026-03-10T10:05:00.000Z",
      assistantMessageId: null,
    };

    const completedRuntime = {
      status: "completed" as const,
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-03-10T10:05:00.000Z",
    };

    const activeThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-active"),
      projectId: fleet.id,
      title: "Idle Fleet Thread",
      latestRun: latestCompletedRun,
      runtime: completedRuntime,
      lastVisitedAt: "2026-03-10T10:06:00.000Z",
    });
    const workingFleet = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-working-fleet"),
      projectId: fleet.id,
      title: "Working Fleet Task",
      runtime: {
        status: "running",
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: "2026-03-10T11:30:00.000Z",
      },
    });
    const workingGodwit = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-working-godwit"),
      projectId: godwit.id,
      title: "Working GodWit Task",
      runtime: {
        status: "running",
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: "2026-03-10T11:31:00.000Z",
      },
    });
    const snoozedGodwit = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-snoozed-godwit"),
      projectId: godwit.id,
      title: "Snoozed GodWit Task",
      snoozedAt: "2026-03-10T11:00:00.000Z",
      snoozedUntil: "2099-03-10T15:00:00.000Z",
    });
    const settledFleet = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-settled-fleet"),
      projectId: fleet.id,
      title: "Settled Fleet Task",
      settledOverride: "settled",
      settledAt: "2026-03-10T10:30:00.000Z",
      latestRun: latestCompletedRun,
      runtime: completedRuntime,
      lastVisitedAt: "2026-03-10T10:04:00.000Z",
    });

    setupSidebarMocks(
      stack,
      [fleet, godwit],
      [activeThread, workingFleet, workingGodwit, snoozedGodwit, settledFleet],
      activeThread,
    );
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });
    useUiStateStore.getState().setSidebarGroupMode("project");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: `/local/${activeThread.id}` },
    );

    // Working shelf appears at the bottom in By project mode and hides working tasks until expanded.
    const workingHeader = screen.getByTestId("sidebar-working-shelf-toggle");
    await expect.element(workingHeader).toBeVisible();
    expect(screen.container.textContent).not.toContain("Working Fleet Task");

    // Expand Working, Snoozed, and Settled shelves.
    await userEvent.click(workingHeader);
    await userEvent.click(screen.getByTestId("sidebar-snoozed-shelf-toggle"));
    await userEvent.click(screen.getByTestId("sidebar-settled-shelf-toggle"));

    // All three shelves group their threads under per-project folders.
    await expect.element(screen.getByText("Working Fleet Task")).toBeVisible();
    await expect.element(screen.getByText("Working GodWit Task")).toBeVisible();
    await expect.element(screen.getByText("Snoozed GodWit Task")).toBeVisible();
    await expect.element(screen.getByText("Settled Fleet Task")).toBeVisible();

    expect(
      screen.container.querySelectorAll('[data-testid="sidebar-working-project-folder"]').length,
    ).toBe(2);
    expect(
      screen.container.querySelectorAll('[data-testid="sidebar-snoozed-project-folder"]').length,
    ).toBe(1);
    expect(
      screen.container.querySelectorAll('[data-testid="sidebar-settled-project-folder"]').length,
    ).toBe(1);

    // Collapsing Fleet inside Working hides Working Fleet Task while leaving the top Fleet folder open.
    const workingFleetFolderBtn = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>(
        '[data-testid="sidebar-working-project-folder"] button',
      ),
    ).find((btn) => btn.textContent?.includes("Fleet Architecture"));
    expect(workingFleetFolderBtn).toBeDefined();
    await userEvent.click(workingFleetFolderBtn!);
    await vi.waitFor(() =>
      expect(screen.container.textContent).not.toContain("Working Fleet Task"),
    );
    await expect.element(screen.getByText("Idle Fleet Thread")).toBeVisible();

    // Toggling Working section off in the group menu moves working tasks back into top project folders.
    await userEvent.click(screen.getByTestId("sidebar-group-mode-trigger"));
    await userEvent.click(page.getByRole("menuitemcheckbox", { name: /Working section/ }));
    await expect.element(screen.getByText("Working Fleet Task")).toBeVisible();
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-testid="sidebar-working-header"]')).toBeNull(),
    );
  });

  it("keeps bundle and project filters active in By project mode when the active thread is pinned or filtered from view", async () => {
    const groupingSettings = selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS);

    // Part A: active thread is pinned and rendered inside SidebarPinnedStrip.
    {
      using stack = new DisposableStack();
      const mrtns = makeProject("mrtns", "MRTNS - BBB532");
      const fleetA = makeProject("fleet-a", "Fleet Architecture");
      const fleetB = makeProject("fleet-b", "GodWit Mail");
      const untagged = makeProject("untagged", "Personal");

      const mrtnsKey = deriveLogicalProjectKeyFromSettings(mrtns, groupingSettings);
      const fleetAKey = deriveLogicalProjectKeyFromSettings(fleetA, groupingSettings);
      const fleetBKey = deriveLogicalProjectKeyFromSettings(fleetB, groupingSettings);

      const pinnedMrtns = makeThreadFixture({
        environmentId: ENV,
        id: ThreadId.make("t-pinned-mrtns"),
        projectId: mrtns.id,
        title: "BB532 Centrale Regie",
        pinnedAt: "2026-03-10T10:00:00.000Z",
      });
      const fleetAThread = makeThreadFixture({
        environmentId: ENV,
        id: ThreadId.make("t-fleet-a"),
        projectId: fleetA.id,
        title: "Fleet Ops Thread",
      });
      const fleetBThread = makeThreadFixture({
        environmentId: ENV,
        id: ThreadId.make("t-fleet-b"),
        projectId: fleetB.id,
        title: "GodWit Sync Thread",
      });
      const untaggedThread = makeThreadFixture({
        environmentId: ENV,
        id: ThreadId.make("t-untagged"),
        projectId: untagged.id,
        title: "Personal Note",
      });

      setupSidebarMocks(
        stack,
        [mrtns, fleetA, fleetB, untagged],
        [pinnedMrtns, fleetAThread, fleetBThread, untaggedThread],
        pinnedMrtns,
      );
      useUiStateStore.setState({
        projectTagsByKey: {
          [mrtnsKey]: ["MRTNS"],
          [fleetAKey]: ["Fleet"],
          [fleetBKey]: ["Fleet"],
        },
        projectTagAutoRules: [],
        sidebarProjectTagExclusion: null,
        projectBundleExpandedByTag: {},
        sidebarGroupMode: "project",
      });

      const routeReveal: SidebarRouteReveal = { observedKey: null, pendingKey: null };
      await using screen = await render(
        <SidebarProvider>
          <Sidebar routeReveal={routeReveal} />
        </SidebarProvider>,
        { router: `/local/${pinnedMrtns.id}` },
      );

      await vi.waitFor(() => expect(routeReveal.pendingKey).toBeNull());

      await userEvent.click(screen.getByRole("combobox", { name: "Projects" }));
      await userEvent.click(page.getByRole("button", { name: "Fleet (2)" }));

      await vi.waitFor(() =>
        expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([fleetAKey, fleetBKey]),
      );
      await expect.element(screen.getByText("Fleet Ops Thread")).toBeVisible();
      await expect.element(screen.getByText("GodWit Sync Thread")).toBeVisible();
      await vi.waitFor(() => {
        expect(screen.container.textContent).not.toContain("BB532 Centrale Regie");
        expect(screen.container.textContent).not.toContain("Personal Note");
      });
      expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([fleetAKey, fleetBKey]);

      await userEvent.click(screen.getByRole("combobox", { name: "Projects: Fleet" }));
      await userEvent.click(page.getByRole("button", { name: "Fleet Architecture", exact: true }));

      await vi.waitFor(() =>
        expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([fleetAKey]),
      );
      await expect.element(screen.getByText("Fleet Ops Thread")).toBeVisible();
      await vi.waitFor(() =>
        expect(screen.container.textContent).not.toContain("GodWit Sync Thread"),
      );
      expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([fleetAKey]);
    }

    // Part B: active thread is hidden by Attention triage filter, leaving routeReveal pending until scope choice.
    {
      using stack = new DisposableStack();
      const mrtns = makeProject("mrtns-b", "MRTNS - BBB532");
      const fleetA = makeProject("fleet-a-b", "Fleet Architecture");
      const fleetB = makeProject("fleet-b-b", "GodWit Mail");
      const untagged = makeProject("untagged-b", "Personal");

      const mrtnsKey = deriveLogicalProjectKeyFromSettings(mrtns, groupingSettings);
      const fleetAKey = deriveLogicalProjectKeyFromSettings(fleetA, groupingSettings);
      const fleetBKey = deriveLogicalProjectKeyFromSettings(fleetB, groupingSettings);

      const latestCompletedRun = {
        runId: "run-b-1" as never,
        status: "completed" as const,
        requestedAt: "2026-03-10T10:00:00.000Z",
        startedAt: "2026-03-10T10:00:05.000Z",
        completedAt: "2026-03-10T10:05:00.000Z",
        assistantMessageId: null,
      };
      const completedRuntime = {
        status: "completed" as const,
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: "2026-03-10T10:05:00.000Z",
      };

      const attentionRuntime = {
        status: "failed" as const,
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: "Quota reached",
        lastErrorClass: "usage_limit" as const,
        updatedAt: "2026-03-10T10:05:00.000Z",
      };

      const doneMrtns = makeThreadFixture({
        environmentId: ENV,
        id: ThreadId.make("t-done-mrtns"),
        projectId: mrtns.id,
        title: "Done MRTNS Thread",
        latestRun: latestCompletedRun,
        runtime: completedRuntime,
        lastVisitedAt: "2026-03-10T10:06:00.000Z",
      });
      const fleetAThread = makeThreadFixture({
        environmentId: ENV,
        id: ThreadId.make("t-fleet-a-b"),
        projectId: fleetA.id,
        title: "Fleet Active Thread",
        latestRun: latestCompletedRun,
        runtime: attentionRuntime,
        lastVisitedAt: "2026-03-10T10:06:00.000Z",
      });
      const fleetBThread = makeThreadFixture({
        environmentId: ENV,
        id: ThreadId.make("t-fleet-b-b"),
        projectId: fleetB.id,
        title: "GodWit Active Thread",
      });
      const untaggedThread = makeThreadFixture({
        environmentId: ENV,
        id: ThreadId.make("t-untagged-b"),
        projectId: untagged.id,
        title: "Personal Active Thread",
        latestRun: latestCompletedRun,
        runtime: attentionRuntime,
        lastVisitedAt: "2026-03-10T10:06:00.000Z",
      });

      setupSidebarMocks(
        stack,
        [mrtns, fleetA, fleetB, untagged],
        [doneMrtns, fleetAThread, fleetBThread, untaggedThread],
        fleetAThread,
      );
      useUiStateStore.setState({
        projectTagsByKey: {
          [mrtnsKey]: ["MRTNS"],
          [fleetAKey]: ["Fleet"],
          [fleetBKey]: ["Fleet"],
        },
        projectTagAutoRules: [],
        sidebarProjectTagExclusion: null,
        projectBundleExpandedByTag: {},
        sidebarGroupMode: "project",
      });

      const routeReveal: SidebarRouteReveal = { observedKey: null, pendingKey: null };
      await using screen = await render(
        <SidebarProvider>
          <Sidebar routeReveal={routeReveal} />
        </SidebarProvider>,
        { router: `/local/${fleetAThread.id}` },
      );

      await vi.waitFor(() => expect(routeReveal.pendingKey).toBeNull());

      await userEvent.click(screen.getByTestId("sidebar-triage-chip-attention"));
      await vi.waitFor(() =>
        expect(screen.container.textContent).not.toContain("Done MRTNS Thread"),
      );

      vi.mocked(useThreadRouteTarget).mockReturnValue({
        kind: "server",
        threadRef: scopeThreadRef(ENV, doneMrtns.id),
      });
      await screen.rerender(
        <SidebarProvider>
          <Sidebar routeReveal={routeReveal} />
        </SidebarProvider>,
      );

      await vi.waitFor(() => expect(routeReveal.pendingKey).toBe(`${ENV}:${doneMrtns.id}`));

      await userEvent.click(screen.getByRole("combobox", { name: "Projects" }));
      await userEvent.click(page.getByRole("button", { name: "Fleet (2)" }));

      await vi.waitFor(() => expect(routeReveal.pendingKey).toBeNull());
      expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([fleetAKey, fleetBKey]);
      await expect.element(screen.getByText("Fleet Active Thread")).toBeVisible();
      await vi.waitFor(() =>
        expect(screen.container.textContent).not.toContain("Personal Active Thread"),
      );

      await userEvent.click(screen.getByRole("combobox", { name: "Projects: Fleet" }));
      await userEvent.click(page.getByTestId("project-scope-untagged-pill"));

      await vi.waitFor(() =>
        expect(useUiStateStore.getState().sidebarProjectTagExclusion).toEqual({
          mode: "untagged",
        }),
      );
      await expect.element(screen.getByText("Personal Active Thread")).toBeVisible();
      await vi.waitFor(() =>
        expect(screen.container.textContent).not.toContain("Fleet Active Thread"),
      );
      expect(useUiStateStore.getState().sidebarProjectTagExclusion).toEqual({
        mode: "untagged",
      });
    }
  });
});

function mockProjectSnoozeActions(stack: DisposableStack) {
  const snoozeThread = vi.fn(async (_target: ScopedThreadRef, _snoozedUntil: string) =>
    AsyncResult.success({ sequence: 1 }),
  );
  const unsnoozeThread = vi.fn(async (_target: ScopedThreadRef) =>
    AsyncResult.success({ sequence: 1 }),
  );
  const prevUseThreadActions = vi.mocked(useThreadActions).getMockImplementation();
  stack.defer(() => {
    if (prevUseThreadActions) {
      vi.mocked(useThreadActions).mockImplementation(prevUseThreadActions);
    }
  });
  vi.mocked(useThreadActions).mockImplementation(() => ({
    ...(prevUseThreadActions
      ? prevUseThreadActions()
      : ({} as ReturnType<typeof useThreadActions>)),
    snoozeThread,
    unsnoozeThread,
  }));
  return { snoozeThread, unsnoozeThread };
}

function mockSidebarContextMenu(stack: DisposableStack, selectedId: string | null = null) {
  const show = vi.fn().mockResolvedValue(selectedId);
  const prevReadLocalApi = vi.mocked(readLocalApi).getMockImplementation();
  stack.defer(() => {
    if (prevReadLocalApi) {
      vi.mocked(readLocalApi).mockImplementation(prevReadLocalApi);
    }
  });
  vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as unknown as LocalApi);
  return show;
}

describe("sidebar project folder snooze and wake", () => {
  it("snoozes a collapsed project folder via hover SnoozePopover Tomorrow", async () => {
    using stack = new DisposableStack();
    const fleet = makeProject("fleet", "Fleet");
    const mubo = makeProject("mubo", "Mubo");
    const routeThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-fleet"),
      projectId: fleet.id,
      title: "Fleet Task",
      latestUserMessageAt: "2026-03-10T11:55:00.000Z",
    });
    const mubo1 = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-mubo-1"),
      projectId: mubo.id,
      title: "Mubo One",
      latestUserMessageAt: "2026-03-10T11:50:00.000Z",
    });
    const mubo2 = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-mubo-2"),
      projectId: mubo.id,
      title: "Mubo Two",
      latestUserMessageAt: "2026-03-10T11:45:00.000Z",
    });

    setupSidebarMocks(stack, [fleet, mubo], [routeThread, mubo1, mubo2], routeThread);
    const { snoozeThread } = mockProjectSnoozeActions(stack);
    useUiStateStore.setState({ sidebarGroupMode: "project" });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    const muboFolder = screen
      .getByTestId("sidebar-project-folder")
      .filter({ hasText: "Mubo" })
      .first();
    await expect.element(muboFolder).toBeVisible();
    // Collapse Mubo so its threads are hidden, then hover its header snooze button.
    const muboToggle = muboFolder.getByRole("button", { name: /^Mubo/ });
    await userEvent.click(muboToggle);
    await expect.element(muboToggle).toHaveAttribute("aria-expanded", "false");
    await vi.waitFor(() => expect(screen.container.textContent).not.toContain("Mubo One"));

    await userEvent.hover(muboFolder);
    await userEvent.click(muboFolder.getByTestId("sidebar-project-folder-snooze"));
    await expect
      .element(page.getByRole("tab", { name: "Interval" }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.click(page.getByRole("button", { name: /Tomorrow/ }));

    await vi.waitFor(() => expect(snoozeThread).toHaveBeenCalledTimes(2));
    const snoozedIds = snoozeThread.mock.calls.map(([ref]) => ref.threadId);
    expect(snoozedIds).toEqual(expect.arrayContaining([mubo1.id, mubo2.id]));
  });

  it("snoozes an expanded project folder via hover SnoozePopover", async () => {
    using stack = new DisposableStack();
    using _timers = fakeTimers({ now: new Date("2026-03-10T12:00:00.000Z") });
    const fleet = makeProject("fleet", "Fleet");
    const mubo = makeProject("mubo", "Mubo");
    const routeThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-fleet"),
      projectId: fleet.id,
      title: "Fleet Task",
      latestUserMessageAt: "2026-03-10T11:55:00.000Z",
    });
    const mubo1 = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-mubo-exp-1"),
      projectId: mubo.id,
      title: "Expanded Mubo One",
      latestUserMessageAt: "2026-03-10T11:50:00.000Z",
    });

    setupSidebarMocks(stack, [fleet, mubo], [routeThread, mubo1], routeThread);
    const { snoozeThread } = mockProjectSnoozeActions(stack);
    useUiStateStore.setState({ sidebarGroupMode: "project" });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Expanded Mubo One")).toBeVisible();
    const muboFolder = screen
      .getByTestId("sidebar-project-folder")
      .filter({ hasText: "Mubo" })
      .first();
    await userEvent.hover(muboFolder);
    await userEvent.click(muboFolder.getByTestId("sidebar-project-folder-snooze"));
    await userEvent.click(page.getByRole("button", { name: /Tomorrow/ }));

    await vi.waitFor(() => expect(snoozeThread).toHaveBeenCalledTimes(1));
    expect(snoozeThread.mock.calls[0]?.[0]).toEqual(scopeThreadRef(ENV, mubo1.id));
  });

  it("snoozes eligible threads via context menu while skipping approval-blocked threads", async () => {
    using stack = new DisposableStack();
    using _timers = fakeTimers({ now: new Date("2026-03-10T12:00:00.000Z") });
    const fleet = makeProject("fleet", "Fleet");
    const mubo = makeProject("mubo", "Mubo");
    const routeThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-fleet"),
      projectId: fleet.id,
      title: "Fleet Task",
    });
    const eligible = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-mubo-ok"),
      projectId: mubo.id,
      title: "Mubo Eligible",
      latestUserMessageAt: "2026-03-10T11:50:00.000Z",
    });
    const blocked = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-mubo-blocked"),
      projectId: mubo.id,
      title: "Mubo Approval",
      hasPendingApprovals: true,
      latestUserMessageAt: "2026-03-10T11:52:00.000Z",
    });

    setupSidebarMocks(stack, [fleet, mubo], [routeThread, eligible, blocked], routeThread);
    const { snoozeThread } = mockProjectSnoozeActions(stack);
    const showMenu = mockSidebarContextMenu(stack, "snooze-project:at:tomorrow:09:00");
    useUiStateStore.setState({ sidebarGroupMode: "project" });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    const muboHeader = screen
      .getByTestId("sidebar-project-folder")
      .filter({ hasText: "Mubo" })
      .getByRole("button", { name: /^Mubo/ });
    await userEvent.click(muboHeader, { button: "right" });

    await vi.waitFor(() => expect(showMenu).toHaveBeenCalledTimes(1));
    const menuItems = showMenu.mock.calls[0]?.[0] as ReadonlyArray<{
      readonly id: string;
      readonly label: string;
    }>;
    expect(menuItems.find((item) => item.id === "snooze-project")?.label).toBe(
      "Snooze project (1)",
    );

    await vi.waitFor(() => expect(snoozeThread).toHaveBeenCalledTimes(1));
    expect(snoozeThread.mock.calls[0]?.[0]).toEqual(scopeThreadRef(ENV, eligible.id));
  });

  it("wakes all snoozed threads in a collapsed Snoozed project via hover Wake button and context menu", async () => {
    using stack = new DisposableStack();
    const fleet = makeProject("fleet", "Fleet");
    const mubo = makeProject("mubo", "Mubo");
    const routeThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-fleet"),
      projectId: fleet.id,
      title: "Fleet Task",
    });
    const snoozed1 = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-mubo-snoozed-1"),
      projectId: mubo.id,
      title: "Snoozed Mubo 1",
      snoozedAt: "2026-03-10T11:00:00.000Z",
      snoozedUntil: "2099-03-10T15:00:00.000Z",
    });
    const snoozed2 = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-mubo-snoozed-2"),
      projectId: mubo.id,
      title: "Snoozed Mubo 2",
      snoozedAt: "2026-03-10T11:00:00.000Z",
      snoozedUntil: "2099-03-10T15:00:00.000Z",
    });

    setupSidebarMocks(stack, [fleet, mubo], [routeThread, snoozed1, snoozed2], routeThread);
    const { unsnoozeThread } = mockProjectSnoozeActions(stack);
    const showMenu = mockSidebarContextMenu(stack, "wake-project");
    useUiStateStore.setState({ sidebarGroupMode: "project" });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByTestId("sidebar-snoozed-shelf-toggle"));
    const snoozedMubo = screen
      .getByTestId("sidebar-snoozed-project-folder")
      .filter({ hasText: "Mubo" })
      .first();
    await expect.element(snoozedMubo).toBeVisible();
    // Collapse the Snoozed Mubo sub-folder and wake via the hover button.
    const snoozedMuboToggle = snoozedMubo.getByRole("button", { name: /^Mubo/ });
    await userEvent.click(snoozedMuboToggle);
    await expect.element(snoozedMuboToggle).toHaveAttribute("aria-expanded", "false");
    await vi.waitFor(() => expect(screen.container.textContent).not.toContain("Snoozed Mubo 1"));

    await userEvent.hover(snoozedMubo);
    await userEvent.click(snoozedMubo.getByTestId("sidebar-shelf-folder-wake"));
    await vi.waitFor(() => expect(unsnoozeThread).toHaveBeenCalledTimes(2));

    // Context menu on the Snoozed Mubo sub-folder also exposes Wake project (2).
    await userEvent.click(snoozedMuboToggle, { button: "right" });
    await vi.waitFor(() => expect(showMenu).toHaveBeenCalledTimes(1));
    const menuItems = showMenu.mock.calls[0]?.[0] as ReadonlyArray<{
      readonly id: string;
      readonly label: string;
    }>;
    expect(menuItems.find((item) => item.id === "wake-project")?.label).toBe("Wake project (2)");
    await vi.waitFor(() => expect(unsnoozeThread).toHaveBeenCalledTimes(4));
  });

  it("starts a new thread from hover New thread buttons on Working, Snoozed, and Settled shelf project folders", async () => {
    using stack = new DisposableStack();
    for (const key of [
      "t3code:sidebar:working-expanded",
      "t3code:sidebar:snoozed-expanded",
      "t3code:sidebar:settled-expanded",
    ]) {
      const previous = localStorage.getItem(key);
      stack.defer(() => {
        if (previous === null) localStorage.removeItem(key);
        else localStorage.setItem(key, previous);
      });
      localStorage.setItem(key, "false");
    }

    const fleet = makeProject("fleet", "Fleet Architecture");
    const godwit = makeProject("godwit", "GodWit Mail");
    const latestCompletedRun = {
      runId: "run-1" as never,
      status: "completed" as const,
      requestedAt: "2026-03-10T10:00:00.000Z",
      startedAt: "2026-03-10T10:00:05.000Z",
      completedAt: "2026-03-10T10:05:00.000Z",
      assistantMessageId: null,
    };
    const completedRuntime = {
      status: "completed" as const,
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-03-10T10:05:00.000Z",
    };

    const activeThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-active"),
      projectId: fleet.id,
      title: "Idle Fleet Thread",
      latestRun: latestCompletedRun,
      runtime: completedRuntime,
      lastVisitedAt: "2026-03-10T10:06:00.000Z",
    });
    const workingFleet = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-working-fleet"),
      projectId: fleet.id,
      title: "Working Fleet Task",
      runtime: {
        status: "running",
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: "2026-03-10T11:30:00.000Z",
      },
    });
    const snoozedGodwit = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-snoozed-godwit"),
      projectId: godwit.id,
      title: "Snoozed GodWit Task",
      snoozedAt: "2026-03-10T11:00:00.000Z",
      snoozedUntil: "2099-03-10T15:00:00.000Z",
    });
    const settledFleet = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-settled-fleet"),
      projectId: fleet.id,
      title: "Settled Fleet Task",
      settledOverride: "settled",
      settledAt: "2026-03-10T10:30:00.000Z",
      latestRun: latestCompletedRun,
      runtime: completedRuntime,
      lastVisitedAt: "2026-03-10T10:04:00.000Z",
    });

    const { handleNewThread } = setupSidebarMocks(
      stack,
      [fleet, godwit],
      [activeThread, workingFleet, snoozedGodwit, settledFleet],
      activeThread,
    );
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });
    useUiStateStore.getState().setSidebarGroupMode("project");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: `/local/${activeThread.id}` },
    );

    await userEvent.click(screen.getByTestId("sidebar-working-shelf-toggle"));
    await userEvent.click(screen.getByTestId("sidebar-snoozed-shelf-toggle"));
    await userEvent.click(screen.getByTestId("sidebar-settled-shelf-toggle"));

    const workingFleetFolder = screen
      .getByTestId("sidebar-working-project-folder")
      .filter({ hasText: "Fleet Architecture" })
      .first();
    await userEvent.hover(workingFleetFolder);
    await expect
      .element(workingFleetFolder.getByTestId("sidebar-shelf-folder-snooze"))
      .toBeVisible();
    await userEvent.click(workingFleetFolder.getByTestId("sidebar-shelf-folder-new-thread"));
    await vi.waitFor(() => expect(handleNewThread).toHaveBeenCalledTimes(1));
    expect(handleNewThread).toHaveBeenLastCalledWith(scopeProjectRef(ENV, fleet.id));

    const snoozedGodwitFolder = screen
      .getByTestId("sidebar-snoozed-project-folder")
      .filter({ hasText: "GodWit Mail" })
      .first();
    await userEvent.hover(snoozedGodwitFolder);
    await expect
      .element(snoozedGodwitFolder.getByTestId("sidebar-shelf-folder-wake"))
      .toBeVisible();
    await userEvent.click(snoozedGodwitFolder.getByTestId("sidebar-shelf-folder-new-thread"));
    await vi.waitFor(() => expect(handleNewThread).toHaveBeenCalledTimes(2));
    expect(handleNewThread).toHaveBeenLastCalledWith(scopeProjectRef(ENV, godwit.id));

    const settledFleetFolder = screen
      .getByTestId("sidebar-settled-project-folder")
      .filter({ hasText: "Fleet Architecture" })
      .first();
    await userEvent.hover(settledFleetFolder);
    await userEvent.click(settledFleetFolder.getByTestId("sidebar-shelf-folder-new-thread"));
    await vi.waitFor(() => expect(handleNewThread).toHaveBeenCalledTimes(3));
    expect(handleNewThread).toHaveBeenLastCalledWith(scopeProjectRef(ENV, fleet.id));
  });

  it("toggles Oldest first in Flat and grouped modes, reorders active threads FIFO, and publishes queue preference", async () => {
    using stack = new DisposableStack();
    const fleet = makeProject("fleet", "Fleet Architecture");
    const olderThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-older"),
      projectId: fleet.id,
      title: "Older Inbox Item",
      createdAt: "2026-03-10T08:00:00.000Z",
      updatedAt: "2026-03-10T08:00:00.000Z",
    });
    const newerThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-newer"),
      projectId: fleet.id,
      title: "Newer Inbox Item",
      createdAt: "2026-03-10T11:00:00.000Z",
      updatedAt: "2026-03-10T11:00:00.000Z",
    });

    const { moveMock } = setupSidebarMocks(stack, [fleet], [olderThread, newerThread], olderThread);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          ENV,
          {
            scratchWorkspaceRoot: SCRATCH_ROOT,
            shellThreadFamilies: false,
            environment: { capabilities: { threadProjectMove: true } },
            settings: {},
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });
    useUiStateStore.getState().setSidebarGroupMode("flat");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: `/local/${olderThread.id}` },
    );

    const renderedOrder = () =>
      Array.from(screen.container.querySelectorAll('[data-testid="sidebar-row-card"]')).map(
        (node) => (node.textContent?.includes("Older Inbox Item") ? "older" : "newer"),
      );

    expect(renderedOrder()).toEqual(["newer", "older"]);

    await userEvent.click(screen.getByTestId("sidebar-group-mode-trigger"));
    const oldestFirstItem = page.getByRole("menuitemcheckbox", { name: /Oldest first/ });
    await expect.element(oldestFirstItem).toBeVisible();
    await userEvent.click(oldestFirstItem);

    await vi.waitFor(() => expect(renderedOrder()).toEqual(["older", "newer"]));
    expect(useUiStateStore.getState().sidebarOldestFirst).toBe(true);
    expect(moveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: ENV,
        input: {
          patch: {
            sidebarQueuePreferences: expect.objectContaining({
              oldestFirst: true,
            }),
          },
        },
      }),
    );

    // Also present in grouped mode.
    await userEvent.click(page.getByRole("menuitemradio", { name: /By project/ }));
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: /Oldest first/ }))
      .toBeVisible();
  });

  it("separates enabled scheduled-task threads into the Scheduled shelf and escalates attention-needed runs to the main inbox", async () => {
    using stack = new DisposableStack();
    const fleet = makeProject("fleet", "Fleet Architecture");

    const regularThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-regular"),
      projectId: fleet.id,
      title: "Interactive Refactor",
      createdAt: "2026-03-10T09:00:00.000Z",
      updatedAt: "2026-03-10T09:00:00.000Z",
    });
    const calmScheduledThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-sched-calm"),
      projectId: fleet.id,
      title: "Calm Nightly Audit",
      createdAt: "2026-03-10T08:00:00.000Z",
      updatedAt: "2026-03-10T08:00:00.000Z",
    });
    const approvalScheduledThread = makeThreadFixture({
      environmentId: ENV,
      id: ThreadId.make("t-sched-approval"),
      projectId: fleet.id,
      title: "Escalated Scheduled Run",
      createdAt: "2026-03-10T08:30:00.000Z",
      updatedAt: "2026-03-10T08:30:00.000Z",
      hasPendingApprovals: true,
    });

    setupSidebarMocks(
      stack,
      [fleet],
      [regularThread, calmScheduledThread, approvalScheduledThread],
      regularThread,
    );

    const calmTask: ScheduledTask = {
      id: ScheduledTaskId.make("task-calm"),
      title: "Nightly Audit",
      prompt: "Audit repo",
      enabled: true,
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
      projectId: fleet.id,
      threadId: calmScheduledThread.id,
      threadMode: "fresh_session",
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-10T00:00:00.000Z",
      nextRunAt: "2026-03-10T14:00:00.000Z",
      lastRunAt: "2026-03-09T14:00:00.000Z",
      lastRunStatus: "succeeded",
      lastRunError: null,
      runCount: 4,
    };
    const escalatedTask: ScheduledTask = {
      ...calmTask,
      id: ScheduledTaskId.make("task-escalated"),
      title: "Deploy Checker",
      threadId: approvalScheduledThread.id,
    };

    vi.mocked(useConnectedScheduledTasks).mockReturnValue({
      entries: [
        { environmentId: ENV, task: calmTask, timeZone: "America/New_York" },
        { environmentId: ENV, task: escalatedTask, timeZone: "America/New_York" },
      ],
      tasksByEnvironment: new Map([[ENV, [calmTask, escalatedTask]]]),
      timeZoneByEnvironment: new Map([[ENV, "America/New_York"]]),
      isLoading: false,
    });

    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarScheduledShelfEnabled: true,
    });
    useUiStateStore.getState().setSidebarGroupMode("flat");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: `/local/${regularThread.id}` },
    );

    // Main inbox shows interactive + escalated thread; calm scheduled thread is on Scheduled shelf.
    await expect.element(screen.getByText("Interactive Refactor")).toBeVisible();
    await expect.element(screen.getByText("Escalated Scheduled Run")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Calm Nightly Audit");

    // Expand Scheduled shelf and confirm calm scheduled thread appears there.
    const scheduledHeader = screen.getByRole("button", { name: /^Scheduled/ });
    await expect.element(scheduledHeader).toBeVisible();
    await userEvent.click(scheduledHeader);
    await expect.element(screen.getByText("Calm Nightly Audit")).toBeVisible();
  });
});
