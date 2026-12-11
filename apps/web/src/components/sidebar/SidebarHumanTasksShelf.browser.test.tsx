import {
  EnvironmentId,
  HumanTaskId,
  ProjectId,
  ThreadId,
  type HumanTask,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { resetUndoableSubmissionsForTest } from "../chat/useUndoableDecisionSubmit";
import { ToastProvider } from "../ui/toast";

const ENV = EnvironmentId.make("env-tasks-1");
const THREAD = ThreadId.make("thread-tasks-1");
const PROJ = ProjectId.make("proj-tasks-1");

const sampleTask: HumanTask = {
  id: HumanTaskId.make("task_open_1"),
  title: "Rotate staging API key",
  details: "Paste new token in 1Password vault",
  actionUrl: "https://example.com/vault",
  threadId: THREAD,
  threadTitle: "Auth migration",
  projectId: PROJ,
  createdBy: "agent",
  status: "open",
  createdAt: "2026-12-08T10:00:00.000Z",
  completedAt: null,
  completionNote: null,
  wakeStatus: null,
  wakeError: null,
};

const mocks = vi.hoisted(() => ({
  tasks: [] as Array<{ readonly environmentId: EnvironmentId; readonly task: HumanTask }>,
  commandMock: vi.fn(),
  refreshMock: vi.fn(),
}));

vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  useConnectedEnvironmentIds: () => [ENV],
  usePrimaryEnvironmentId: () => ENV,
}));

vi.mock("../../state/browneCoordination", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/browneCoordination")>()),
  useConnectedHumanTasks: () => ({ tasks: mocks.tasks, loading: false }),
  refreshBrowneCoordinationQueries: mocks.refreshMock,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mocks.commandMock,
}));

import { SidebarHumanTasksShelf } from "./SidebarHumanTasksShelf";

function withCleanup(): Disposable {
  return {
    [Symbol.dispose]() {
      resetUndoableSubmissionsForTest();
      mocks.tasks = [];
      vi.clearAllMocks();
    },
  };
}

describe("SidebarHumanTasksShelf", () => {
  it("hides when there are zero open tasks", async () => {
    using _cleanup = withCleanup();
    mocks.tasks = [];
    await using screen = await render(
      <ToastProvider>
        <SidebarHumanTasksShelf />
      </ToastProvider>,
    );

    expect(screen.container.querySelector("[data-testid='sidebar-human-tasks-shelf']")).toBeNull();
  });

  it("supports completing with 6s undo and Send now wake-up", async () => {
    using _cleanup = withCleanup();
    mocks.tasks = [{ environmentId: ENV, task: sampleTask }];
    mocks.commandMock.mockResolvedValue(
      AsyncResult.success({
        task: { ...sampleTask, status: "completed", wakeStatus: "sent" },
      }),
    );

    await using screen = await render(
      <ToastProvider>
        <SidebarHumanTasksShelf />
      </ToastProvider>,
    );

    await expect.element(screen.getByText("Your tasks")).toBeVisible();
    await expect.element(screen.getByText("Rotate staging API key")).toBeVisible();
    await expect.element(screen.getByText("Wakes thread")).toBeVisible();

    // Checking the task optimistically hides the shelf item and raises an Undo toast.
    await userEvent.click(
      screen.getByRole("button", { name: "Complete task Rotate staging API key" }),
    );
    await expect.element(page.getByTestId("sidebar-human-tasks-shelf")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Undo" })).toBeVisible();
    expect(mocks.commandMock).not.toHaveBeenCalled();

    // Clicking Undo restores the task and never calls completeTask.
    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    await expect.element(page.getByTestId("sidebar-human-tasks-shelf")).toBeVisible();
    await expect.element(screen.getByText("Rotate staging API key")).toBeVisible();
    expect(mocks.commandMock).not.toHaveBeenCalled();

    // Complete again and click "Send now" to trigger immediate commit + wakeThread: true.
    await userEvent.click(
      screen.getByRole("button", { name: "Complete task Rotate staging API key" }),
    );
    await expect.element(page.getByRole("button", { name: "Send now" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Send now" }));

    expect(mocks.commandMock).toHaveBeenCalledWith({
      environmentId: ENV,
      input: {
        taskId: sampleTask.id,
        wakeThread: true,
      },
    });
  });
});
