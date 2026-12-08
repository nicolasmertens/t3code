import {
  DecisionId,
  EnvironmentId,
  HumanTaskId,
  ProjectId,
  ThreadId,
  type DecisionRecord,
  type HumanTask,
  type ThreadTouchClaim,
  type TouchCollision,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { resetUndoableSubmissionsForTest } from "../chat/useUndoableDecisionSubmit";
import { SidebarProvider } from "../ui/sidebar";
import { ToastProvider } from "../ui/toast";

const ENV = EnvironmentId.make("env-hub-1");
const PROJ = ProjectId.make("proj-hub-1");
const THREAD_A = ThreadId.make("thread-hub-a");
const THREAD_B = ThreadId.make("thread-hub-b");

const completedTask: HumanTask = {
  id: HumanTaskId.make("task_done_1"),
  title: "Approve production deploy",
  details: null,
  actionUrl: null,
  threadId: THREAD_A,
  threadTitle: "Release branch",
  projectId: PROJ,
  createdBy: "agent",
  status: "completed",
  createdAt: "2026-12-08T09:00:00.000Z",
  completedAt: "2026-12-08T09:10:00.000Z",
  completionNote: "Approved",
  wakeStatus: "sent",
  wakeError: null,
};

const decisionPostgres: DecisionRecord = {
  id: DecisionId.make("dec_pg"),
  threadId: THREAD_A,
  projectId: PROJ,
  threadTitle: "Database storage plan",
  branch: "feat/storage",
  requestId: null,
  source: "user_input",
  summary: "Storage backend: Use PostgreSQL",
  entries: [
    {
      questionId: "q1",
      header: "Storage backend",
      question: "Which DB should we use?",
      options: ["PostgreSQL", "SQLite"],
      recommended: "PostgreSQL",
      answer: "PostgreSQL",
    },
  ],
  decidedBy: "user",
  decidedAt: "2026-12-08T10:30:00.000Z",
};

const decisionTelemetry: DecisionRecord = {
  id: DecisionId.make("dec_telemetry"),
  threadId: THREAD_B,
  projectId: PROJ,
  threadTitle: "Analytics toggle",
  branch: "feat/metrics",
  requestId: null,
  source: "recorded",
  summary: "Drop legacy telemetry pipeline",
  entries: [],
  decidedBy: "user",
  decidedAt: "2026-12-08T08:00:00.000Z",
};

const claimA: ThreadTouchClaim = {
  threadId: THREAD_A,
  projectId: PROJ,
  threadTitle: "Release branch",
  branch: "feat/release",
  worktreePath: "/repo/wt-a",
  touches: ["apps/server/src/server.ts"],
  note: "Wiring HTTP routes",
  updatedAt: "2026-12-08T11:00:00.000Z",
};

const collisionForA: TouchCollision = {
  otherThreadId: THREAD_B,
  otherThreadTitle: "Metrics cleanup",
  otherBranch: "feat/metrics",
  otherWorktreePath: "/repo/wt-b",
  otherStatus: "working",
  reason: "declared_touch",
  overlappingTouches: ["apps/server/src/server.ts"],
  otherNote: null,
  updatedAt: "2026-12-08T11:01:00.000Z",
};

const mocks = vi.hoisted(() => ({
  commandMock: vi.fn(),
  refreshMock: vi.fn(),
}));

vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  useConnectedEnvironmentIds: () => [ENV],
  usePrimaryEnvironmentId: () => ENV,
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as never,
    environments: [{ environmentId: ENV, label: "Agents" } as never],
    presentationById: new Map(),
  }),
}));

vi.mock("../../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/session")>()),
  useEnvironmentsWithScope: () => new Set([ENV]),
}));

vi.mock("../../state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/entities")>()),
  useProjects: () => [
    {
      id: PROJ,
      environmentId: ENV,
      title: "Browne Core",
      workspaceRoot: "/repo",
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
      scripts: [],
    } as never,
  ],
  useVisibleThreadShells: () => [
    { id: THREAD_A, environmentId: ENV, projectId: PROJ, title: "Release branch" } as never,
  ],
}));

vi.mock("../../state/browneCoordination", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/browneCoordination")>()),
  useConnectedHumanTasks: () => ({
    tasks: [{ environmentId: ENV, task: completedTask }],
    loading: false,
  }),
  useConnectedDecisions: () => ({
    decisions: [
      { environmentId: ENV, decision: decisionPostgres },
      { environmentId: ENV, decision: decisionTelemetry },
    ],
    loading: false,
  }),
  useConnectedTouches: () => ({
    claims: [{ environmentId: ENV, claim: claimA }],
    collisionsByScopedThreadKey: new Map([
      [scopedThreadKey(scopeThreadRef(ENV, THREAD_A)), [collisionForA]],
    ]),
    loading: false,
  }),
  refreshBrowneCoordinationQueries: mocks.refreshMock,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mocks.commandMock,
}));

import { CoordinationHubPage } from "./CoordinationHubPage";

function withCleanup(): Disposable {
  return {
    [Symbol.dispose]() {
      resetUndoableSubmissionsForTest();
      vi.clearAllMocks();
    },
  };
}

describe("CoordinationHubPage", () => {
  it("switches across tabs, filters decisions, reopens tasks, and releases touches", async () => {
    using _cleanup = withCleanup();
    mocks.commandMock.mockResolvedValue(
      AsyncResult.success({ task: completedTask, released: true }),
    );

    await using screen = await render(
      <ToastProvider>
        <SidebarProvider>
          <CoordinationHubPage />
        </SidebarProvider>
      </ToastProvider>,
      { router: "/decisions?tab=decisions" },
    );

    // Decisions tab shows both decisions and filters by search query.
    await expect.element(screen.getByText("Storage backend: Use PostgreSQL")).toBeVisible();
    await expect.element(screen.getByText("Drop legacy telemetry pipeline")).toBeVisible();

    const searchInput = screen.getByRole("searchbox", { name: "Search coordination records" });
    await userEvent.fill(searchInput, "PostgreSQL");
    await expect.element(screen.getByText("Storage backend: Use PostgreSQL")).toBeVisible();
    await expect
      .element(screen.getByText("Drop legacy telemetry pipeline"))
      .not.toBeInTheDocument();

    await userEvent.clear(searchInput);

    // Active touches tab shows overlap and allows releasing touches.
    await userEvent.click(screen.getByRole("button", { name: "Active touches" }));
    await expect.element(screen.getByText("apps/server/src/server.ts")).toBeVisible();
    await expect.element(screen.getByText("Metrics cleanup")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Release touches for Release branch" }),
    );
    expect(mocks.commandMock).toHaveBeenCalledWith({
      environmentId: ENV,
      input: { threadId: THREAD_A },
    });

    // Switch to Your tasks tab and reopen the completed task.
    await userEvent.click(screen.getByRole("button", { name: "Your tasks" }));
    await userEvent.click(screen.getByRole("combobox", { name: "Task status filter" }));
    await userEvent.click(screen.getByRole("option", { name: "Completed" }));
    await expect.element(screen.getByText("Approve production deploy")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Reopen task Approve production deploy" }),
    );
    expect(mocks.commandMock).toHaveBeenCalledWith({
      environmentId: ENV,
      input: { taskId: completedTask.id },
    });
  });
});
