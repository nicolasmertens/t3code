import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isThreadWorking as isSidebarThreadWorking,
  sortInboxThreadsByReturn,
} from "@t3tools/client-runtime/state/thread-inbox";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { AsyncResult } from "effect/reactivity";
import {
  filterSidebarV2VisibleThreads,
  isPointInSidebarEmptySpace,
  SIDEBAR_EMPTY_SPACE_BELOW_SHELF_MIN_PX,
  SIDEBAR_EMPTY_SPACE_MIN_GAP_PX,
  shouldAutoOpenInboxZeroPlaceholder,
  shouldCreateNewThreadInCurrentProject,
  type ObservedSidebarRouteThread,
  type SidebarEmptySpaceRowRect,
  resolveScopedNewThreadProjectRef,
  deleteSelectedThreadEntries,
  getFallbackThreadIdAfterDelete,
  isScheduledThreadNeedingAttention,
  pinOrderKeyBetween,
  resolveSidebarSweepKeys,
  resolveThreadStatusPill,
  resolveSidebarDropTarget,
  planSidebarThreadDrop,
  applySidebarThreadDrop,
  resolveSidebarThreadSection,
  resolveSidebarReorderableThreadKeys,
  sortPinnedThreadsForSidebar,
  shouldNavigateAfterThreadPark,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
  resolveSidebarDropVerb,
  groupSidebarThreadsByProject,
  threadMatchesTagFilter,
  withoutRemovedCheckout,
} from "./Sidebar.logic";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  shouldRecedeThreadListRow,
} from "@t3tools/client-runtime/state/thread-status";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE, type Thread } from "../types";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../test-fixtures";
import { resolveSidebarRouteReveal } from "./sidebar/routeReveal";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("deleteSelectedThreadEntries", () => {
  const entries = [{ threadKey: "one" }, { threadKey: "two" }, { threadKey: "three" }] as const;
  const success = AsyncResult.success(undefined);

  it("waits for each delete and excludes only earlier successes from worktree checks", async () => {
    let resolveDelete!: (result: typeof success) => void;
    const pendingDelete = new Promise<typeof success>((resolve) => {
      resolveDelete = resolve;
    });
    const worktreeChecks: { threadKey: string; deletedThreadKeys: string[] }[] = [];
    const deletion = deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }, deletedThreadKeys) => {
        worktreeChecks.push({ threadKey, deletedThreadKeys: [...deletedThreadKeys] });
        return threadKey === "one" ? pendingDelete : success;
      },
    });

    expect(worktreeChecks).toEqual([{ threadKey: "one", deletedThreadKeys: [] }]);
    resolveDelete(success);
    const outcome = await deletion;

    expect(worktreeChecks).toEqual([
      { threadKey: "one", deletedThreadKeys: [] },
      { threadKey: "two", deletedThreadKeys: ["one"] },
      { threadKey: "three", deletedThreadKeys: ["one", "two"] },
    ]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["one", "two", "three"]),
      firstFailure: null,
    });
  });
});

function makeLatestRun(overrides?: {
  completedAt?: string | null;
  startedAt?: string | null;
}): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt:
      overrides?.startedAt !== undefined ? overrides.startedAt : "2026-03-09T10:00:00.000Z",
    completedAt:
      overrides?.completedAt !== undefined ? overrides.completedAt : "2026-03-09T10:05:00.000Z",
  };
}

describe("withoutRemovedCheckout", () => {
  const worktree = { branch: "t3/task", worktreePath: "/worktrees/task" };
  const removed = { branch: null, worktreePath: null };

  it.each([
    { why: "a live checkout", thread: worktree, isRepo: true, project: null, to: worktree },
    { why: "a removed worktree", thread: worktree, isRepo: false, project: null, to: removed },
  ])("$why", ({ thread, isRepo, project, to }) => {
    expect(withoutRemovedCheckout(thread, { isRepo }, project)).toEqual(to);
  });
});

describe("resolveThreadStatusPill", () => {
  const baseThread = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "plan" as const,
    latestRun: null,
    lastVisitedAt: undefined,
    runtime: {
      status: "running" as const,
      providerName: "Codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      activeRunId: "turn-1" as never,
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    },
  };

  it.each([
    ["connecting", "connecting", "Connecting"],
    ["reconnecting", "reconnecting", "Reconnecting"],
    ["offline", "offline", "Offline"],
    ["connected", "working", "Working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, status, label) => {
      const thread = { ...baseThread, connectionPhase };
      expect(resolveThreadListStatus(thread)).toBe(status);
      expect(resolveThreadStatusPill({ thread })).toMatchObject({
        label,
        pulse: status === "working",
      });
      expect(thread.runtime.status).toBe("running");
    },
  );

  it("keeps cached requests and terminal outcomes when the connection is lost", () => {
    const thread = { ...baseThread, connectionPhase: "reconnecting" as const };
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingApprovals: true } })?.label,
    ).toBe("Pending Approval");
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingUserInput: true } })?.label,
    ).toBe("Awaiting Input");
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          runtime: { ...baseThread.runtime, status: "completed", activeRunId: null },
          latestRun: {
            runId: "run-silent" as never,
            status: "completed",
            requestedAt: "2026-03-09T09:59:00.000Z",
            startedAt: "2026-03-09T09:59:01.000Z",
            completedAt: "2026-03-09T10:00:00.000Z",
            assistantMessageId: null,
          },
          lastVisitedAt: "2026-03-09T09:59:30.000Z",
          silentQuestionSnippet: "Want me to deploy now?",
        },
      })?.label,
    ).toBe("Awaiting Input");
    for (const status of ["failed", "completed", "cancelled", "interrupted", "idle"] as const) {
      const online = {
        ...baseThread,
        runtime: { ...baseThread.runtime, status, activeRunId: null },
      };
      const disconnected = { ...online, connectionPhase: "reconnecting" as const };
      expect(resolveThreadListStatus(disconnected)).toBe(resolveThreadListStatus(online));
      expect(resolveThreadStatusPill({ thread: disconnected })).toEqual(
        resolveThreadStatusPill({ thread: online }),
      );
    }
  });

  it("shows plan ready when a settled plan turn has a proposed plan ready for follow-up", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Plan Ready", pulse: false });
  });

  it("shows completed when there is an unseen completion and no active blocker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: makeLatestRun(),
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Completed", pulse: false });
  });

  it("shows failed, not completed, when the unseen run failed", () => {
    const failed = {
      ...baseThread,
      interactionMode: "default" as const,
      latestRun: { ...makeLatestRun(), status: "failed" as const },
      lastVisitedAt: "2026-03-09T10:04:00.000Z",
      runtime: {
        ...baseThread.runtime,
        status: "failed" as const,
        activeRunId: null,
        lastError: "Provider turn failed.",
      },
    };
    expect(resolveThreadStatusPill({ thread: failed })).toMatchObject({
      label: "Failed",
      pulse: false,
    });
    // The failure sends the thread to the inbox, so its pill must not say it is still waiting.
    const watching = {
      ...failed,
      pendingBackgroundTasks: [
        {
          taskId: "pr-watch",
          description: "Watching pull request #7",
          kind: "monitor" as const,
          awaited: true as const,
        },
      ],
    };
    expect(isSidebarThreadWorking(watching)).toBe(false);
    expect(resolveThreadStatusPill({ thread: watching })).toMatchObject({ label: "Failed" });
    // A run blocked on another thread is still waiting, as its sidebar row says.
    const blocked = {
      ...watching,
      runtime: { ...failed.runtime, status: "running" as const },
      blockedOnThreadWait: true,
    };
    expect(resolveThreadListStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({ label: "Waiting" });
  });
  it("suppresses the completed pill when the thread is effectively Waiting On", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: makeLatestRun(),
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: null,
          waitingOnAt: "2026-03-09T10:03:00.000Z",
          waitingOnReason: "monitoring, no response yet",
        },
      }),
    ).toBeNull();
  });
});

function makeThread(overrides: ThreadFixtureOverrides = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: localEnvironmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...overrides?.modelSelection,
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-09T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("getFallbackThreadIdAfterDelete", () => {
  it("skips other threads being deleted in the same action", () => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-active"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:05:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-newest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:10:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-next"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:07:00.000Z",
          messages: [],
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      deletedThreadIds: new Set([ThreadId.make("thread-active"), ThreadId.make("thread-newest")]),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set(),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-next"));
  });

  it.each([
    ["settled", { settledOverride: "settled", settledAt: "2026-03-09T10:06:00.000Z" }],
    [
      "subagent",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "subagent",
        },
      },
    ],
  ] as const)("skips a %s thread the sidebar does not list", (_state, parked) => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-visible"),
          createdAt: "2026-03-09T10:01:00.000Z",
          updatedAt: "2026-03-09T10:01:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("thread-parked"),
          createdAt: "2026-03-09T10:02:00.000Z",
          updatedAt: "2026-03-09T10:06:00.000Z",
          ...parked,
        }),
        makeThread({
          id: ThreadId.make("thread-active"),
          createdAt: "2026-03-09T10:03:00.000Z",
          updatedAt: "2026-03-09T10:03:00.000Z",
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set([
        threadKey({
          environmentId: localEnvironmentId,
          threadId: ThreadId.make("thread-delegated"),
        }),
      ]),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-visible"));
  });
});

describe("pinOrderKeyBetween", () => {
  it("stays strictly ordered under repeated top insertion", () => {
    let head: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(null, head)!;
      expect(key).not.toBeNull();
      if (head !== null) expect(key < head).toBe(true);
      keys.push(key);
      head = key;
    }
    expect(new Set(keys).size).toBe(100);
  });

  it("stays strictly ordered under repeated middle insertion", () => {
    let low = pinOrderKeyBetween(null, null)!;
    let high = pinOrderKeyBetween(low, null)!;
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(low, high)!;
      expect(low < key && key < high).toBe(true);
      if (i % 2 === 0) low = key;
      else high = key;
    }
  });
});

describe("sortPinnedThreadsForSidebar", () => {
  const pinnable = (input: { id: string; createdAt: string; pinOrderKey?: string | null }) => ({
    id: input.id,
    createdAt: input.createdAt,
    pinOrderKey: input.pinOrderKey ?? null,
  });

  it("sorts keyed threads by key ahead of keyless threads in creation order", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "keyless-old", createdAt: "2026-03-09T08:00:00.000Z" }),
      pinnable({ id: "second", createdAt: "2026-03-09T09:00:00.000Z", pinOrderKey: "t" }),
      pinnable({ id: "keyless-new", createdAt: "2026-03-09T12:00:00.000Z" }),
      pinnable({ id: "first", createdAt: "2026-03-09T07:00:00.000Z", pinOrderKey: "g" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "first",
      "second",
      "keyless-new",
      "keyless-old",
    ]);
  });
});

describe("resolveSidebarSweepKeys", () => {
  const ordered = ["a", "b", "c", "d", "blocked"];
  const canSettle = (key: string) => key !== "blocked";

  it("leaves out rows that cannot settle and rows that left the list", () => {
    expect(resolveSidebarSweepKeys(ordered, "c", "blocked", canSettle)).toEqual(["c", "d"]);
    expect(resolveSidebarSweepKeys(ordered, "gone", "a", canSettle)).toEqual([]);
  });
});

describe("navigation after parking a thread", () => {
  it.each([
    ["settle", "settled", null, "thread", true],
    ["settle", "settled", null, "other-thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", true],
  ] as const)(
    "%s with state %s / %s on %s navigates: %s",
    (
      action,
      settledOverride,
      snoozedUntil,
      currentThreadKey,
      expected,
      hasPendingApprovals: boolean = false,
    ) => {
      expect(
        shouldNavigateAfterThreadPark({
          threadKey: "thread",
          currentThreadKey,
          action,
          now: "2026-09-12T10:00:00.000Z",
          thread: {
            settledOverride,
            snoozedUntil,
            snoozedAt: null,
            session: null,
            latestTurn: null,
            hasPendingApprovals,
            hasPendingUserInput: false,
          },
        }),
      ).toBe(expected);
    },
  );
});

describe("unseen completion with background work", () => {
  it.each([
    {
      roster: "dev server",
      task: { kind: "command" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "awaited command",
      task: { kind: "command", awaited: true },
      status: "waiting",
      receded: true,
      pill: "Waiting",
    },
  ] as const)("presents a completed thread with a $roster roster", (expected) => {
    const thread = presentThreadShell(localEnvironmentId, {
      ...makeThreadFixture().source,
      latestRunId: RunId.make("run-background-completion"),
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-06-20T00:59:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "background-work", ...expected.task }],
    });
    const status = resolveThreadListStatus(thread);
    const isUnread = hasUnseenCompletion(thread);

    expect(isUnread).toBe(true);
    expect(status).toBe(expected.status);
    expect(
      shouldRecedeThreadListRow({
        status,
        isUnread,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(expected.receded);
    expect(isSidebarThreadWorking(thread)).toBe(expected.receded);
    expect(resolveThreadStatusPill({ thread })).toMatchObject({ label: expected.pill });
  });
});

describe("Working shelf (beta)", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const backgroundTask = {
    taskId: "bg-1",
    description: "Watch build",
    kind: "monitor" as const,
    awaited: true as const,
  };
  const idle = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: makeLatestRun(),
    runtime: null,
  };
  const waiting = {
    ...idle,
    runtime: { ...runtime, status: "idle" as const },
    pendingBackgroundTasks: [backgroundTask],
  };

  it("folds away running threads and threads waiting on background work only", () => {
    expect(isSidebarThreadWorking({ ...idle, runtime })).toBe(true);
    expect(isSidebarThreadWorking(waiting)).toBe(true);
    expect(isSidebarThreadWorking(idle)).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingApprovals: true })).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingUserInput: true })).toBe(false);
    expect(
      isSidebarThreadWorking({
        ...waiting,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe(false);
  });

  describe("sortInboxThreadsByReturn", () => {
    const thread = (
      id: string,
      input: { createdAt: string; completedAt?: string | null; unsettledAt?: string },
    ) => ({
      id: ThreadId.make(id),
      environmentId: localEnvironmentId,
      createdAt: input.createdAt,
      unsettledAt: input.unsettledAt ?? null,
      latestRun:
        input.completedAt === undefined
          ? null
          : { ...makeLatestRun({ completedAt: input.completedAt }), requestedAt: input.createdAt },
    });

    it("puts the thread that finished last on top, whatever its age", () => {
      const sorted = sortInboxThreadsByReturn([
        thread("new", { createdAt: "2026-03-09T11:00:00.000Z" }),
        thread("old-finished-now", {
          createdAt: "2026-03-01T09:00:00.000Z",
          completedAt: "2026-03-09T12:00:00.000Z",
        }),
        thread("reopened", {
          createdAt: "2026-03-02T09:00:00.000Z",
          unsettledAt: "2026-03-09T11:30:00.000Z",
        }),
      ]);
      expect(sorted.map((entry) => entry.id)).toEqual(["old-finished-now", "reopened", "new"]);
    });
  });

  describe("dragging", () => {
    const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
    const row = (key: string, section: SidebarSection): SidebarListItem => ({
      kind: "thread",
      key,
      section,
    });
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      row("a1", "active"),
      row("a2", "active"),
      marker("working-header"),
      row("w1", "working"),
      marker("settled-header"),
      row("s1", "settled"),
    ];

    it("never drops into the Working shelf, and keeps it out of the inbox order", () => {
      expect(resolveSidebarDropTarget(items, "a1", "w1")).toBeNull();
      expect(resolveSidebarDropTarget(items, "p1", "a2")).toEqual({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "a2", "p1"],
      });
      expect(resolveSidebarDropVerb("active", "working")).toBeNull();
    });

    describe("reordering with cached offline configuration", () => {
      const onlineEnvironmentId = EnvironmentId.make("online");
      const offlineEnvironmentId = EnvironmentId.make("offline");
      const capabilities = {
        repositoryIdentity: true,
        threadPinning: true,
        threadPinReorder: true,
        threadActiveReorder: true,
      };
      const config = (environmentId: EnvironmentId) => ({
        environment: {
          environmentId,
          label: environmentId,
          platform: { os: "linux" as const, arch: "x64" as const },
          serverVersion: "0.1.1",
          capabilities,
        },
      });
      const serverConfigs = new Map([
        [onlineEnvironmentId, config(onlineEnvironmentId)],
        [offlineEnvironmentId, config(offlineEnvironmentId)],
      ]);
      const thread = (
        id: string,
        environmentId = onlineEnvironmentId,
        key: string | null = null,
      ) => ({
        id: ThreadId.make(id),
        environmentId,
        createdAt: `2026-03-09T${id === "offline" ? "12" : id === "online" ? "11" : "10"}:00:00.000Z`,
        activeOrderKey: key,
        pinOrderKey: key,
      });
      const keyOf = (entry: ReturnType<typeof thread>) =>
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.id));
      const planDrop = (input: {
        section: "active" | "pinned";
        rows: ReturnType<typeof thread>[];
        moved: ReturnType<typeof thread>;
        order: ReturnType<typeof thread>[];
        from?: "active" | "pinned";
        connectedEnvironmentIds?: EnvironmentId[];
      }) => {
        const writable = resolveSidebarReorderableThreadKeys({
          threads: input.rows,
          serverConfigs,
          connectedEnvironmentIds: input.connectedEnvironmentIds ?? [onlineEnvironmentId],
        });
        const sort = (rows: typeof input.rows) =>
          input.section === "active"
            ? sortActiveThreadsByOrderKey(rows)
            : sortPinnedThreadsByOrderKey(rows);
        const originalOrder = sort(input.rows).map(keyOf);
        const targetOrder = input.order.map(keyOf);
        const keysById = new Map(
          input.rows.map((entry) => [
            keyOf(entry),
            input.section === "active" ? activeThreadSortKey(entry) : entry.pinOrderKey,
          ]),
        );
        const plan = planSidebarThreadDrop({
          activeKey: keyOf(input.moved),
          activeSection: input.from ?? input.section,
          target: { section: input.section, pinnedOrder: targetOrder, activeOrder: targetOrder },
          pinnedOrder: originalOrder,
          activeOrder: originalOrder,
          pinnedKeysById: keysById,
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        const assignments =
          plan.kind === "move-active" || plan.kind === "reorder-pinned"
            ? plan.assignments
            : plan.kind === "pin"
              ? [
                  ...plan.extraAssignments,
                  ...(plan.orderKey === undefined
                    ? []
                    : [{ id: keyOf(input.moved), orderKey: plan.orderKey }]),
                ]
              : [];
        const assignedKeys = new Map(assignments.map(({ id, orderKey }) => [id, orderKey]));
        const actualOrder = sort(
          input.rows.map((entry) => ({
            ...entry,
            activeOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.activeOrderKey,
            pinOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.pinOrderKey,
          })),
        ).map(keyOf);

        return { plan, assignments, actualOrder, targetOrder };
      };

      it.each(["active", "pinned"] as const)("preserves a keyed offline bound in %s", (section) => {
        const bound = thread("offline", offlineEnvironmentId, "m");
        const moved = thread("online", onlineEnvironmentId, "t");
        const result = planDrop({ section, rows: [bound, moved], moved, order: [moved, bound] });

        expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });

      it("splits matching pin keys without writing to the offline environment", () => {
        const offline = thread("a", offlineEnvironmentId, "m");
        const online = thread("b", onlineEnvironmentId, "m");
        const moved = thread("c", onlineEnvironmentId, "z");
        const result = planDrop({
          section: "pinned",
          rows: [offline, online, moved],
          moved,
          order: [offline, moved, online],
        });
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved), keyOf(online)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });
    });

    it("only changes lifecycle when the inbox is time-ordered", () => {
      const base = {
        pinnedOrder: ["p1"],
        pinnedKeysById: new Map([["p1", "m"]]),
        activeOrder: ["a1", "a2"],
        activeKeysById: new Map([
          ["a1", "f"],
          ["a2", "t"],
        ]),
        reorderableKeys: new Set(["p1", "a1", "a2"]),
        activeTimeOrdered: true,
      };
      expect(
        planSidebarThreadDrop({
          ...base,
          activeKey: "a1",
          activeSection: "active",
          target: { section: "active", pinnedOrder: ["p1"], activeOrder: ["a2", "a1"] },
        }),
      ).toEqual({ kind: "none" });
      expect(
        planSidebarThreadDrop({
          ...base,
          activeKey: "p1",
          activeSection: "pinned",
          target: { section: "active", pinnedOrder: [], activeOrder: ["a1", "p1", "a2"] },
        }),
      ).toEqual({
        kind: "move-active",
        order: null,
        assignments: [],
        unpin: true,
        unsettle: false,
        unsnooze: false,
        clearWaitingOn: false,
      });
    });
  });
});

describe("resolveSidebarRouteReveal", () => {
  const scopedProjectKeys = new Set(["environment-test:project-scoped"]);
  const hidden = makeThreadFixture({ projectId: ProjectId.make("project-other") });
  const hiddenKey = "environment-test:thread-test";
  const findThread = (key: string) => (key === hiddenKey ? hidden : undefined);

  it("widens the scope for a newly opened thread the scope hides", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: "environment-test:other", pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, widensScope: true });
  });
});

describe("groupSidebarThreadsByProject", () => {
  it("puts each thread in its project's folder and drops empty projects unless kept", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const t3code = ProjectId.make("t3code");
    const t3codeRemote = ProjectId.make("t3code-remote");
    const fleet = ProjectId.make("fleet");
    const thread = (id: string, environmentId: EnvironmentId, projectId: ProjectId) => ({
      id,
      environmentId,
      projectId,
    });
    const groups = [
      {
        projectKey: "t3code",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: t3code },
          { environmentId: remoteEnvironmentId, projectId: t3codeRemote },
        ],
      },
      {
        projectKey: "fleet",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: fleet }],
      },
      {
        projectKey: "notes",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: ProjectId.make("notes") },
        ],
      },
    ];

    const threads = [
      thread("a", localEnvironmentId, t3code),
      thread("orphan", localEnvironmentId, ProjectId.make("deleted")),
      thread("b", remoteEnvironmentId, t3codeRemote),
    ];
    const summarize = (keepEmpty: (group: (typeof groups)[number]) => boolean) =>
      groupSidebarThreadsByProject(groups, threads, keepEmpty).map((folder) => ({
        projectKey: folder.group.projectKey,
        threads: folder.threads.map((entry) => entry.id),
      }));

    expect(summarize(() => true)).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
      { projectKey: "notes", threads: [] },
    ]);
    expect(summarize(() => false)).toEqual([{ projectKey: "t3code", threads: ["a", "b"] }]);
    // A pinned project keeps its empty folder while other empty projects drop out.
    expect(summarize((group) => group.projectKey === "fleet")).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
    ]);
  });
});

describe("shouldCreateNewThreadInCurrentProject", () => {
  it("opens the picker when several projects are open, or only archived ones exist", () => {
    expect(shouldCreateNewThreadInCurrentProject(false, 2, 3)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 2)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 1, 3)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 0)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(true, 2, 2)).toBe(true);
  });
});

describe("resolveScopedNewThreadProjectRef", () => {
  const local = { environmentId: "env-local", projectId: "api" };
  const remote = { environmentId: "env-remote", projectId: "api-remote" };
  const api = { environmentId: "env-local", id: "api", memberProjectRefs: [local, remote] };
  const viewedWeb = { environmentId: "env-local", projectId: "web" };

  it("starts in the one scoped project even while another project's thread is open", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBe(local);
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: null,
      }),
    ).toBe(local);
  });

  it("keeps the viewed thread's environment when that thread is in the scoped project", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: { environmentId: "env-remote", projectId: "api-remote" },
      }),
    ).toBe(remote);
  });
});

describe("shouldAutoOpenInboxZeroPlaceholder", () => {
  const baseInput = {
    inboxEmpty: true,
    modalOpen: false,
    viewingSubagentChild: false,
    hasUnsentComposerContent: false,
    manuallyParking: false,
  };

  it.each([
    ["active", "working"],
    ["active", "settled"],
    ["active", "snoozed"],
    ["pinned", "settled"],
  ] as const)(
    "returns true when the open thread moves from %s to %s in an empty inbox",
    (fromSection, toSection) => {
      const previous: ObservedSidebarRouteThread = {
        routeKind: "server",
        threadKey: "local:thread-1",
        section: fromSection,
      };
      const current: ObservedSidebarRouteThread = {
        routeKind: "server",
        threadKey: "local:thread-1",
        section: toSection,
      };
      expect(shouldAutoOpenInboxZeroPlaceholder({ ...baseInput, previous, current })).toBe(true);
    },
  );

  it("returns true when a newly sent draft promotes into working with an empty inbox", () => {
    expect(
      shouldAutoOpenInboxZeroPlaceholder({
        ...baseInput,
        previous: { routeKind: "draft", threadKey: "local:thread-1", section: null },
        current: { routeKind: "server", threadKey: "local:thread-1", section: "working" },
      }),
    ).toBe(true);
  });

  it("returns false when a draft promotes into settled", () => {
    expect(
      shouldAutoOpenInboxZeroPlaceholder({
        ...baseInput,
        previous: { routeKind: "draft", threadKey: "local:thread-1", section: null },
        current: { routeKind: "server", threadKey: "local:thread-1", section: "settled" },
      }),
    ).toBe(false);
  });

  it("returns false when the inbox still has other active, pinned, or draft items", () => {
    expect(
      shouldAutoOpenInboxZeroPlaceholder({
        ...baseInput,
        inboxEmpty: false,
        previous: { routeKind: "server", threadKey: "local:thread-1", section: "active" },
        current: { routeKind: "server", threadKey: "local:thread-1", section: "working" },
      }),
    ).toBe(false);
  });

  it("returns false when navigating directly to a working, settled, or snoozed thread", () => {
    expect(
      shouldAutoOpenInboxZeroPlaceholder({
        ...baseInput,
        previous: { routeKind: "server", threadKey: "local:thread-1", section: "active" },
        current: { routeKind: "server", threadKey: "local:thread-2", section: "working" },
      }),
    ).toBe(false);
    expect(
      shouldAutoOpenInboxZeroPlaceholder({
        ...baseInput,
        previous: { routeKind: "draft", threadKey: null, section: null },
        current: { routeKind: "server", threadKey: "local:thread-2", section: "settled" },
      }),
    ).toBe(false);
  });

  it("returns false when already viewing a working thread and the inbox becomes empty", () => {
    expect(
      shouldAutoOpenInboxZeroPlaceholder({
        ...baseInput,
        previous: { routeKind: "server", threadKey: "local:thread-1", section: "working" },
        current: { routeKind: "server", threadKey: "local:thread-1", section: "working" },
      }),
    ).toBe(false);
  });

  it("returns false on initial mount or bootstrap onto a working thread", () => {
    expect(
      shouldAutoOpenInboxZeroPlaceholder({
        ...baseInput,
        previous: null,
        current: { routeKind: "server", threadKey: "local:thread-1", section: "working" },
      }),
    ).toBe(false);
    expect(
      shouldAutoOpenInboxZeroPlaceholder({
        ...baseInput,
        previous: { routeKind: "server", threadKey: "local:thread-1", section: null },
        current: { routeKind: "server", threadKey: "local:thread-1", section: "working" },
      }),
    ).toBe(false);
  });

  it.each([
    "modalOpen",
    "viewingSubagentChild",
    "hasUnsentComposerContent",
    "manuallyParking",
  ] as const)("returns false when %s is true", (guard) => {
    expect(
      shouldAutoOpenInboxZeroPlaceholder({
        ...baseInput,
        [guard]: true,
        previous: { routeKind: "server", threadKey: "local:thread-1", section: "active" },
        current: { routeKind: "server", threadKey: "local:thread-1", section: "working" },
      }),
    ).toBe(false);
  });
});

describe("isPointInSidebarEmptySpace", () => {
  const row = (
    top: number,
    bottom: number,
    opts: { isShelfHeader?: boolean; isShelfRow?: boolean } = {},
  ): SidebarEmptySpaceRowRect => ({
    top,
    bottom,
    isShelfHeader: opts.isShelfHeader ?? false,
    isShelfRow: opts.isShelfRow ?? false,
  });

  it("accepts clicks when the list has no rows", () => {
    expect(isPointInSidebarEmptySpace(150, [])).toBe(true);
  });

  it("accepts clicks in an empty inbox above a bottom-anchored Working shelf", () => {
    const rows = [row(420, 452, { isShelfHeader: true }), row(453, 531, { isShelfRow: true })];
    expect(isPointInSidebarEmptySpace(200, rows)).toBe(true);
    expect(isPointInSidebarEmptySpace(430, rows)).toBe(false);
    expect(isPointInSidebarEmptySpace(452.5, rows)).toBe(false);
    expect(isPointInSidebarEmptySpace(531 + SIDEBAR_EMPTY_SPACE_BELOW_SHELF_MIN_PX - 1, rows)).toBe(
      false,
    );
    expect(isPointInSidebarEmptySpace(531 + SIDEBAR_EMPTY_SPACE_BELOW_SHELF_MIN_PX, rows)).toBe(
      true,
    );
  });

  it("accepts the gap above Working when active rows exist, but rejects horizontal row gutters and seams", () => {
    const rows = [row(100, 178), row(179, 257), row(420, 452, { isShelfHeader: true })];
    expect(isPointInSidebarEmptySpace(340, rows)).toBe(true);
    expect(isPointInSidebarEmptySpace(140, rows)).toBe(false);
    expect(isPointInSidebarEmptySpace(94, rows)).toBe(false);
    expect(isPointInSidebarEmptySpace(178.5, rows)).toBe(false);
  });

  it("rejects a collapsed gap below the minimum threshold above a shelf header", () => {
    const rows = [
      row(100, 178),
      row(178 + SIDEBAR_EMPTY_SPACE_MIN_GAP_PX - 1, 210, { isShelfHeader: true }),
    ];
    expect(isPointInSidebarEmptySpace(180, rows)).toBe(false);
  });

  it("accepts empty space below active/folder rows when no bottom shelves exist", () => {
    const rows = [row(100, 132), row(133, 169)];
    expect(isPointInSidebarEmptySpace(220, rows)).toBe(true);
    expect(isPointInSidebarEmptySpace(95, rows)).toBe(false);
  });
});

describe("filterSidebarV2VisibleThreads with scopedThreadTags", () => {
  const env = EnvironmentId.make("local");
  const makeThread = (id: string, projectId: string, tags?: string[]) => ({
    id: ThreadId.make(id),
    projectId: ProjectId.make(projectId),
    environmentId: env,
    archivedAt: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    ...(tags ? { tags } : {}),
  });

  it("includes matching tagged scratch threads and excludes untagged or other-project threads", () => {
    const scratchKeys = new Set([`${env}:scratch`]);
    const scopedProjectKeys = new Set([`${env}:mrtns-1`]);
    const scopedThreadTags = new Set(["mrtns"]);
    const threads = [
      makeThread("in-project", "mrtns-1"),
      makeThread("scratch-mrtns", "scratch", ["MRTNS"]),
      makeThread("scratch-mubo", "scratch", ["Mubo"]),
      makeThread("scratch-untagged", "scratch"),
      makeThread("other-project-tagged", "mubo-1", ["MRTNS"]),
    ];

    const visible = filterSidebarV2VisibleThreads(threads, scopedProjectKeys, new Set(), {
      scopedThreadTags,
      scratchProjectKeys: scratchKeys,
    });
    expect(visible.map((t) => t.id)).toEqual(["in-project", "scratch-mrtns"]);
  });
});

describe("threadMatchesTagFilter & filterSidebarV2VisibleThreads with threadTagFilter", () => {
  const env = EnvironmentId.make("local");
  const makeThread = (id: string, projectId: string, tags?: string[]) => ({
    id: ThreadId.make(id),
    projectId: ProjectId.make(projectId),
    environmentId: env,
    archivedAt: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    ...(tags ? { tags } : {}),
  });

  it("matches thread.tags or effective project tags case-insensitively", () => {
    expect(
      threadMatchesTagFilter({
        threadTags: ["MRTNS"],
        projectTags: [],
        tagFilter: "mrtns",
      }),
    ).toBe(true);
    expect(
      threadMatchesTagFilter({
        threadTags: undefined,
        projectTags: ["VAT-2026"],
        tagFilter: "#vat-2026",
      }),
    ).toBe(true);
    expect(
      threadMatchesTagFilter({
        threadTags: ["INFRA"],
        projectTags: ["MUBO"],
        tagFilter: "MRTNS",
      }),
    ).toBe(false);
    expect(
      threadMatchesTagFilter({
        threadTags: undefined,
        projectTags: undefined,
        tagFilter: null,
      }),
    ).toBe(true);
  });

  it("filters threads by either explicit thread tags or effective project tags", () => {
    const effectiveTagsByProjectRefKey = new Map<string, readonly string[]>([
      [`${env}:proj-mrtns`, ["MRTNS", "INFRA"]],
      [`${env}:proj-other`, ["OTHER"]],
    ]);
    const threads = [
      makeThread("proj-match", "proj-mrtns"),
      makeThread("thread-match-case", "proj-other", ["mrtns"]),
      makeThread("scratch-match", "scratch", ["#MRTNS"]),
      makeThread("non-match", "proj-other", ["OTHER"]),
      makeThread("untagged", "scratch"),
    ];

    const visible = filterSidebarV2VisibleThreads(threads, null, new Set(), {
      threadTagFilter: "MRTNS",
      effectiveTagsByProjectRefKey,
    });
    expect(visible.map((t) => t.id)).toEqual(["proj-match", "thread-match-case", "scratch-match"]);
  });
});

describe("filterSidebarV2VisibleThreads and resolveSidebarRouteReveal with tag exclusions", () => {
  const env = EnvironmentId.make("local");
  const makeThread = (id: string, projectId: string, tags?: string[]) => ({
    id: ThreadId.make(id),
    projectId: ProjectId.make(projectId),
    environmentId: env,
    archivedAt: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    ...(tags ? { tags } : {}),
  });

  it("excludes projects in excludedProjectKeys and threads carrying excludedThreadTags while keeping untagged and unrelated threads", () => {
    const excludedProjectKeys = new Set([`${env}:fleet-1`, `${env}:mrtns-1`]);
    const excludedThreadTags = new Set(["fleet", "mrtns"]);
    const threads = [
      makeThread("fleet-thread", "fleet-1"),
      makeThread("mrtns-thread", "mrtns-1"),
      makeThread("step48-thread", "step48-1"),
      makeThread("untagged-project-thread", "misc-project"),
      makeThread("non-scratch-with-excluded-tag", "misc-project", ["MRTNS"]),
      makeThread("scratch-excluded-case", "scratch", ["#Fleet"]),
      makeThread("scratch-untagged", "scratch"),
      makeThread("scratch-vat", "scratch", ["VAT-2026"]),
    ];

    const visible = filterSidebarV2VisibleThreads(threads, null, new Set(), {
      excludedProjectKeys,
      excludedThreadTags,
    });
    expect(visible.map((t) => t.id)).toEqual([
      "step48-thread",
      "untagged-project-thread",
      "scratch-untagged",
      "scratch-vat",
    ]);
  });

  it("sets widensScope when navigating to a thread hidden by excludedProjectKeys or excludedThreadTags", () => {
    const hiddenByProject = makeThread("hidden-proj", "fleet-1");
    const hiddenByTag = makeThread("hidden-tag", "scratch", ["MRTNS"]);
    const visibleThread = makeThread("visible-other", "misc-project");
    const threads = [hiddenByProject, hiddenByTag, visibleThread];
    const findThread = (key: string) =>
      threads.find((thread) => `${thread.environmentId}:${thread.id}` === key);

    const projectReveal = resolveSidebarRouteReveal({
      reveal: { observedKey: null, pendingKey: null },
      routeKey: `${env}:hidden-proj`,
      routeKeyInPlace: false,
      isSearching: false,
      scopedProjectKeys: null,
      excludedProjectKeys: new Set([`${env}:fleet-1`]),
      excludedThreadTags: null,
      delegatedUnderParent: new Set(),
      findThread,
    });
    expect(projectReveal.widensScope).toBe(true);

    const tagReveal = resolveSidebarRouteReveal({
      reveal: { observedKey: null, pendingKey: null },
      routeKey: `${env}:hidden-tag`,
      routeKeyInPlace: false,
      isSearching: false,
      scopedProjectKeys: null,
      excludedProjectKeys: null,
      excludedThreadTags: new Set(["mrtns"]),
      delegatedUnderParent: new Set(),
      findThread,
    });
    expect(tagReveal.widensScope).toBe(true);

    const visibleReveal = resolveSidebarRouteReveal({
      reveal: { observedKey: null, pendingKey: null },
      routeKey: `${env}:visible-other`,
      routeKeyInPlace: false,
      isSearching: false,
      scopedProjectKeys: null,
      excludedProjectKeys: new Set([`${env}:fleet-1`]),
      excludedThreadTags: new Set(["mrtns"]),
      delegatedUnderParent: new Set(),
      findThread,
    });
    expect(visibleReveal.widensScope).toBe(false);
  });
});

describe("Waiting On sidebar logic", () => {
  it("enforces shelf precedence snoozed > waiting-on > settled > pinned > active", () => {
    expect(
      resolveSidebarThreadSection({ snoozed: true, waitingOn: true, settled: true, pinned: true }),
    ).toBe("snoozed");
    expect(
      resolveSidebarThreadSection({ snoozed: false, waitingOn: true, settled: true, pinned: true }),
    ).toBe("waiting-on");
    expect(
      resolveSidebarThreadSection({
        snoozed: false,
        waitingOn: false,
        settled: true,
        pinned: true,
      }),
    ).toBe("settled");
  });

  it("routes non-pinned, non-snoozed scheduled threads to scheduled and escalates attention items", () => {
    expect(
      resolveSidebarThreadSection({
        snoozed: false,
        scheduled: true,
        waitingOn: true,
        settled: true,
        pinned: false,
      }),
    ).toBe("scheduled");
    expect(
      resolveSidebarThreadSection({
        snoozed: false,
        scheduled: true,
        waitingOn: false,
        settled: false,
        pinned: true,
      }),
    ).toBe("pinned");
    expect(
      resolveSidebarThreadSection({
        snoozed: true,
        scheduled: true,
        waitingOn: false,
        settled: false,
        pinned: false,
      }),
    ).toBe("snoozed");

    const quietThread = makeThread({ id: ThreadId.make("sched-quiet") });
    expect(isScheduledThreadNeedingAttention(quietThread)).toBe(false);

    const approvalThread = makeThread({
      id: ThreadId.make("sched-approval"),
      hasPendingApprovals: true,
    });
    expect(isScheduledThreadNeedingAttention(approvalThread)).toBe(true);

    const failedThread = makeThread({
      id: ThreadId.make("sched-failed"),
      latestRun: {
        status: "failed",
        completedAt: "2026-03-09T10:05:00.000Z",
      } as never,
    });
    expect(isScheduledThreadNeedingAttention(failedThread)).toBe(true);
  });

  it("navigates away when parking a thread into Waiting On and skips Waiting On fallback on delete", () => {
    const deleted = makeThread({ id: ThreadId.make("deleted") });
    const waiting = makeThread({
      id: ThreadId.make("waiting"),
      waitingOnAt: "2026-03-09T10:05:00.000Z",
      waitingOnReason: "awaiting reply",
    });
    const fallback = makeThread({ id: ThreadId.make("fallback") });
    expect(
      shouldNavigateAfterThreadPark({
        threadKey: `${waiting.environmentId}:${waiting.id}`,
        currentThreadKey: `${waiting.environmentId}:${waiting.id}`,
        action: "wait-on",
        now: "2026-03-09T10:06:00.000Z",
        thread: waiting,
      }),
    ).toBe(true);
    expect(
      getFallbackThreadIdAfterDelete({
        threads: [deleted, waiting, fallback],
        deletedThreadId: deleted.id,
        sortOrder: "updated_at",
        deletedThreadIds: new Set<ThreadId>(),
        delegatedUnderParent: new Set<string>(),
        now: "2026-03-09T10:06:00.000Z",
      }),
    ).toBe(fallback.id);
  });

  it("plans and applies drag transitions into and out of Waiting On", () => {
    const dropIn = planSidebarThreadDrop({
      activeKey: "a",
      activeSection: "active",
      supportsWaitingOn: true,
      activeCanWaitOn: true,
      target: { section: "waiting-on", pinnedOrder: [], activeOrder: [] },
      pinnedOrder: [],
      pinnedKeysById: new Map(),
      reorderableKeys: new Set(["a"]),
      activeOrder: ["a"],
      activeKeysById: new Map(),
    });
    expect(dropIn).toEqual({ kind: "wait-on" });

    const blockedDropIn = planSidebarThreadDrop({
      activeKey: "a",
      activeSection: "active",
      supportsWaitingOn: true,
      activeCanWaitOn: false,
      target: { section: "waiting-on", pinnedOrder: [], activeOrder: [] },
      pinnedOrder: [],
      pinnedKeysById: new Map(),
      reorderableKeys: new Set(["a"]),
      activeOrder: ["a"],
      activeKeysById: new Map(),
    });
    expect(blockedDropIn).toEqual({ kind: "none" });

    const dropOut = planSidebarThreadDrop({
      activeKey: "w",
      activeSection: "waiting-on",
      target: { section: "active", pinnedOrder: [], activeOrder: [] },
      pinnedOrder: [],
      pinnedKeysById: new Map(),
      reorderableKeys: new Set(["w"]),
      activeOrder: [],
      activeKeysById: new Map(),
    });
    expect(dropOut).toMatchObject({ kind: "move-active", clearWaitingOn: true });

    const thread = makeThread({ id: ThreadId.make("w"), waitingOnAt: "2026-03-09T10:05:00.000Z" });
    const cleared = applySidebarThreadDrop(thread, "active", "2026-03-09T10:06:00.000Z");
    expect(cleared.waitingOnAt).toBeNull();
    expect(cleared.waitingOnReason).toBeNull();
  });

  it("hides quiet background threads by default, surfaces ones needing attention, and reveals them on #email filter or explicit toggle", () => {
    const projectId = ProjectId.make("project:inbox");
    const visibleThread = makeThread({
      id: ThreadId.make("visible"),
      projectId,
      tags: ["email"],
    });
    const quietBackground = makeThread({
      id: ThreadId.make("bg-quiet"),
      projectId,
      tags: ["email"],
      background: true,
    });
    const approvalBackground = makeThread({
      id: ThreadId.make("bg-approval"),
      projectId,
      tags: ["email"],
      background: true,
      hasPendingApprovals: true,
    });
    const failedBackground = makeThread({
      id: ThreadId.make("bg-failed"),
      projectId,
      tags: ["email"],
      background: true,
      latestRun: {
        ...makeLatestRun(),
        runId: RunId.make("run:bg-failed"),
        status: "failed",
      },
    });
    const all = [visibleThread, quietBackground, approvalBackground, failedBackground];

    expect(filterSidebarV2VisibleThreads(all, null, new Set()).map((t) => t.id)).toEqual([
      visibleThread.id,
      approvalBackground.id,
      failedBackground.id,
    ]);

    expect(
      filterSidebarV2VisibleThreads(all, null, new Set(), { threadTagFilter: "email" }).map(
        (t) => t.id,
      ),
    ).toEqual([visibleThread.id, quietBackground.id, approvalBackground.id, failedBackground.id]);

    expect(
      filterSidebarV2VisibleThreads(all, null, new Set(), { showBackgroundThreads: true }).map(
        (t) => t.id,
      ),
    ).toEqual([visibleThread.id, quietBackground.id, approvalBackground.id, failedBackground.id]);
  });
});
