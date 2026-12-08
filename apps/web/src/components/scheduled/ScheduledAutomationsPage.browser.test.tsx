import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ThreadId,
  type ConditionWatchView,
  type ScheduledActivityEntry,
  type ScheduledTask,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useAnyBrowneExperimentalEnabled } from "../../hooks/useBrowneExperimentalModes";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useTalkToFleetActive } from "../../speech/talkToFleetClient";
import { conditionWatchEnvironment } from "../../state/conditionWatch";
import { useProjects } from "../../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  useIssuesSupported,
  usePrimaryEnvironmentId,
  usePullRequestsSupported,
} from "../../state/environments";
import { scheduledActivityEnvironment } from "../../state/scheduledActivity";
import { useConnectedScheduledTasks } from "../../state/scheduledTasks";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SidebarChromeFooter } from "../sidebar/SidebarChrome";
import { SidebarProvider } from "../ui/sidebar";
import { ScheduledAutomationsPage } from "./ScheduledAutomationsPage";

vi.mock("../../hooks/useNowMinute", { spy: true });
vi.mock("../../hooks/useBrowneExperimentalModes", { spy: true });
vi.mock("../../speech/talkToFleetClient", { spy: true });
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../state/scheduledTasks", { spy: true });
vi.mock("../../state/scheduledActivity", { spy: true });
vi.mock("../../state/conditionWatch", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../state/use-atom-command", { spy: true });

const ENV = EnvironmentId.make("local");
const PROJ = ProjectId.make("proj-browne");

const sampleTask: ScheduledTask = {
  id: ScheduledTaskId.make("task-triage"),
  title: "Morning PR Triage",
  prompt: "Inspect open pull requests and summarize blocking CI checks.",
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "09:00" },
  projectId: PROJ,
  threadId: ThreadId.make("thread-triage"),
  threadMode: "fresh_session",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-07T00:00:00.000Z",
  nextRunAt: "2026-12-08T14:00:00.000Z",
  lastRunAt: "2026-12-07T14:00:00.000Z",
  lastRunStatus: "succeeded",
  lastRunError: null,
  runCount: 6,
};

const webhookTask: ScheduledTask = {
  id: ScheduledTaskId.make("task-webhook"),
  title: "CI Failure Listener",
  prompt: "Diagnose failing workflow runs from GitHub webhook payload.",
  enabled: true,
  schedule: { type: "webhook", signature: null },
  projectId: PROJ,
  threadId: ThreadId.make("thread-webhook"),
  threadMode: "fresh_session",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-07T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

const sampleActivity: ScheduledActivityEntry = {
  id: "run-triage-1",
  taskId: sampleTask.id,
  taskTitle: sampleTask.title,
  projectId: PROJ,
  threadId: sampleTask.threadId,
  threadTitle: "PR Triage Thread",
  runId: "run-triage-1",
  startedAt: "2026-12-07T14:00:00.000Z",
  completedAt: "2026-12-07T14:03:00.000Z",
  durationMs: 180_000,
  status: "succeeded",
  triggerKind: "fixed_time",
  provider: "codex",
  model: "gpt-5.4",
  summary: "Reviewed 4 open PRs cleanly; 1 awaits review.",
  promptPreview: sampleTask.prompt,
  error: null,
};

const sampleWatch: ConditionWatchView = {
  threadId: ThreadId.make("thread-watch"),
  condition: "Wake once CI checks finish green on #412",
  sources: ["email"],
  status: "active",
  judge: "standard",
  createdAt: "2026-12-07T13:00:00.000Z",
  maxWaitUntil: "2026-12-08T13:00:00.000Z",
  lastCheckedAt: "2026-12-07T15:20:00.000Z",
  endedAt: null,
  held: [],
  fired: null,
  lastError: null,
};

function setupMocks(stack: DisposableStack) {
  const prevSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(prevSettings));
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);

  vi.mocked(useNowMinute).mockReturnValue("2026-12-07T15:30:00.000Z");
  vi.mocked(useAnyBrowneExperimentalEnabled).mockReturnValue(true);
  vi.mocked(useTalkToFleetActive).mockReturnValue(false);
  vi.mocked(usePullRequestsSupported).mockReturnValue(true);
  vi.mocked(useIssuesSupported).mockReturnValue(true);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(ENV);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([ENV]);
  vi.mocked(useEnvironments).mockReturnValue({
    isReady: true,
    networkStatus: "online" as never,
    environments: [
      {
        environmentId: ENV,
        label: "Agents",
        isLocal: true,
        entry: { enabled: true, target: { _tag: "PrimaryConnectionTarget" } },
        connection: { phase: "connected" },
        serverConfig: null,
      } as never,
    ],
    presentationById: new Map(),
  } as never);
  vi.mocked(useProjects).mockReturnValue([
    {
      id: PROJ,
      environmentId: ENV,
      title: "Browne Core",
      workspaceRoot: "/workspace/browne",
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-07T00:00:00.000Z",
      scripts: [],
    } as never,
  ]);
  vi.mocked(readEnvironmentScope).mockReturnValue(true);
  vi.mocked(useEnvironmentsWithScope).mockReturnValue(new Set([ENV]));
  vi.mocked(useConnectedScheduledTasks).mockReturnValue({
    entries: [
      { environmentId: ENV, task: sampleTask, timeZone: "America/New_York" },
      { environmentId: ENV, task: webhookTask, timeZone: "America/New_York" },
    ],
    tasksByEnvironment: new Map([[ENV, [sampleTask, webhookTask]]]),
    timeZoneByEnvironment: new Map([[ENV, "America/New_York"]]),
    isLoading: false,
  });

  const activityAtom = Atom.make(
    AsyncResult.success({
      entries: [sampleActivity],
      timeZone: "America/New_York",
    }),
  );
  vi.mocked(scheduledActivityEnvironment.list).mockImplementation(() => activityAtom as never);

  const watchAtom = Atom.make(
    AsyncResult.success({
      watches: [sampleWatch],
    }),
  );
  vi.mocked(conditionWatchEnvironment.list).mockImplementation(() => watchAtom as never);

  const commandMock = vi.fn(async () => AsyncResult.success({}));
  vi.mocked(useAtomCommand).mockReturnValue(commandMock as never);

  return { commandMock };
}

describe("ScheduledAutomationsPage and SidebarChrome entry", () => {
  it("switches across Calendar, Gantt, and Journal views and opens the Inspector Drawer", async () => {
    using stack = new DisposableStack();
    const { commandMock } = setupMocks(stack);
    const registry = AtomRegistry.make();

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <ScheduledAutomationsPage />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: "/scheduled" },
    );

    // Default Calendar view shows heading, webhook/watch strip, and task run.
    await expect.element(screen.getByText("Scheduled / Automations")).toBeVisible();
    await expect.element(screen.getByText("CI Failure Listener")).toBeVisible();
    await expect
      .element(screen.getByText("Wake once CI checks finish green on #412"))
      .toBeVisible();
    await expect.element(screen.getByText("Morning PR Triage").first()).toBeVisible();

    // Clicking an item opens the Inspector Drawer with Run now & Open thread actions.
    await userEvent.click(screen.getByText("Morning PR Triage").first());
    const inspector = screen.getByTestId("scheduled-inspector");
    await expect.element(inspector).toBeVisible();
    await expect.element(inspector.getByText("Open thread")).toBeVisible();

    await userEvent.click(inspector.getByRole("button", { name: "Run now" }));
    expect(commandMock).toHaveBeenCalledWith({
      environmentId: ENV,
      input: { id: sampleTask.id },
    });

    await userEvent.click(inspector.getByRole("button", { name: "Close inspector" }));
    await expect.element(screen.getByTestId("scheduled-inspector")).not.toBeInTheDocument();

    // Switch to Gantt view.
    await userEvent.click(screen.getByRole("button", { name: "Gantt" }));
    await expect.element(screen.getByTestId("scheduled-gantt-board")).toBeVisible();
    await expect.element(screen.getByText(/Peak load:/)).toBeVisible();
    await expect.element(screen.getByText("By project")).toBeVisible();

    // Switch to Journal view.
    await userEvent.click(screen.getByRole("button", { name: "Journal" }));
    await expect
      .element(screen.getByText("Reviewed 4 open PRs cleanly; 1 awaits review."))
      .toBeVisible();
    await expect.element(screen.getByText("Up next")).toBeVisible();
  });

  it("renders the Scheduled/Automations calendar icon immediately next to Talk to Fleet and navigates to /scheduled", async () => {
    using stack = new DisposableStack();
    setupMocks(stack);
    const registry = AtomRegistry.make();

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <SidebarChromeFooter />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { router: "/local/thread-1" },
    );

    const buttons = Array.from(screen.container.querySelectorAll("button")).map((el) =>
      el.getAttribute("aria-label"),
    );
    const talkIdx = buttons.indexOf("Talk to Fleet");
    const schedIdx = buttons.indexOf("Scheduled/Automations");
    expect(talkIdx).toBeGreaterThanOrEqual(0);
    expect(schedIdx).toBe(talkIdx + 1);

    const schedButton = screen.getByRole("button", { name: "Scheduled/Automations" });
    await userEvent.hover(schedButton);
    await expect.element(page.getByText("Scheduled/Automations")).toBeVisible();

    await userEvent.click(schedButton);
    expect(screen.router?.state.location.pathname).toBe("/scheduled");
  });
});
