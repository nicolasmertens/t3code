import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import { createInboxReturnTracker } from "@t3tools/client-runtime/state/thread-inbox";
import {
  areAllVisibleThreadsSelected,
  beginThreadSelectionDelete,
  enterThreadSelection,
  exitThreadSelection,
  finishThreadSelectionDelete,
  IDLE_THREAD_SELECTION,
  pruneThreadSelection,
  removeSelectedThreadKeys,
  resolveBulkThreadActions,
  threadSelectionKey,
  toggleSelectAllThreads,
  toggleThreadSelection,
} from "@t3tools/client-runtime/state/thread-selection";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { planPinnedReorder } from "@t3tools/client-runtime/state/thread-sort";
import {
  createPendingThreadOrder,
  createThreadMovePlanner,
  threadOrderAfterMove,
  threadDropLifecycle,
  reconcilePendingThreadOrder,
  type PendingThreadOrder,
} from "./threadOrder";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type { MenuAction } from "@react-native-menu/menu";
import { describe, expect, it, vi } from "vite-plus/test";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { makeRawThreadShell, makeThreadShellFixture } from "../../test-fixtures";
import { threadJumpTarget } from "../keyboard/threadKeyboardShortcuts";
import {
  buildThreadListV2Items,
  buildThreadListV2ListItems,
  buildThreadListV2ListState,
  classifyThreadListV2Triage,
  getThreadListV2OrderedSection,
  layoutThreadListV2RowMenuActions,
  resolveThreadListV2RowStatus,
  resolveThreadListV2Status,
  resolveThreadListV2SwipeActions,
  resolveThreadListV2WokeAt,
  threadListV2ListItemsAreEqual,
  threadHasUnseenCompletion,
  type ThreadListV2ProjectFolderScope,
} from "./threadListV2";

const environmentId = EnvironmentId.make("environment-1");
const decodeThreadShell = Schema.decodeUnknownSync(OrchestrationV2ThreadShell);

function makeThread(
  input: Partial<EnvironmentThreadShell> & Pick<EnvironmentThreadShell, "id" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    environmentId,
    ...input,
  });
}

const NOW = "2026-06-02T00:00:00.000Z";

describe("layoutThreadListV2RowMenuActions", () => {
  const actions = (...ids: string[]): MenuAction[] => ids.map((id) => ({ id, title: id }));
  const leafIds = (items: readonly MenuAction[]): string[] =>
    items.flatMap((item) => (item.subactions ? leafIds(item.subactions) : [item.id!]));

  it("keeps every action once while nesting iOS secondary actions under More", () => {
    const full = {
      direct: actions("new-thread-on-branch", "copy-thread", "copy-thread-id", "settle", "snooze"),
      reorder: actions("arrange", "move-up", "move-down"),
      pin: actions("unpin"),
      secondary: actions("rename", "regenerate-title", "turn-into-project", "archive", "delete"),
    };
    const flat = layoutThreadListV2RowMenuActions({ ...full, nested: false });
    const nested = layoutThreadListV2RowMenuActions({ ...full, nested: true });

    expect(flat.map((action) => action.id)).toEqual(
      [...full.direct, ...full.reorder, ...full.pin, ...full.secondary].map((action) => action.id),
    );
    expect(nested.map((action) => action.id)).toEqual([
      "new-thread-on-branch",
      "copy-thread",
      "copy-thread-id",
      "settle",
      "snooze",
      "unpin",
      "more",
    ]);
    expect(nested.at(-1)?.subactions?.map((action) => action.id)).toEqual([
      "arrange-menu",
      "rename",
      "regenerate-title",
      "turn-into-project",
      "archive",
      "delete",
    ]);
    expect(leafIds(nested).toSorted()).toEqual(leafIds(flat).toSorted());

    // Slim rows only offer "Arrange threads…", which needs no submenu of its own.
    const slim = layoutThreadListV2RowMenuActions({
      ...full,
      reorder: actions("arrange"),
      nested: true,
    });
    expect(slim.at(-1)?.subactions?.[0]?.id).toBe("arrange");
  });

  it("preserves move-to-project target subactions in flat and nested layouts", () => {
    const moveAction: MenuAction = {
      id: "move-to-project",
      title: "Move to project",
      subactions: [
        { id: "move-to-project:proj-a", title: "Alpha" },
        { id: "move-to-project:proj-b", title: "Beta" },
      ],
    };
    const flat = layoutThreadListV2RowMenuActions({
      nested: false,
      direct: [],
      reorder: [],
      pin: [],
      secondary: [moveAction],
    });
    const nested = layoutThreadListV2RowMenuActions({
      nested: true,
      direct: [],
      reorder: [],
      pin: [],
      secondary: [moveAction],
    });

    expect(flat.find((action) => action.id === "move-to-project")?.subactions).toEqual(
      moveAction.subactions,
    );
    expect(
      nested.at(-1)?.subactions?.find((action) => action.id === "move-to-project")?.subactions,
    ).toEqual(moveAction.subactions);
  });
});

describe("resolveThreadListV2Status", () => {
  it.each(["failed", "completed"] as const)(
    "preserves a cached %s outcome while disconnected",
    (status) => {
      const thread = presentThreadShell(
        environmentId,
        makeRawThreadShell({
          status,
          latestRunId: RunId.make("run-ended"),
          latestRunCompletedAt: DateTime.makeUnsafe(NOW),
          lastVisitedAt: DateTime.makeUnsafe("2026-06-01T23:59:00.000Z"),
        }),
      );
      const disconnected = { ...thread, connectionPhase: "reconnecting" as const };
      expect(resolveThreadListV2Status(disconnected)).toBe(
        status === "failed" ? "failed" : "ready",
      );
      expect(threadHasUnseenCompletion(disconnected)).toBe(threadHasUnseenCompletion(thread));
    },
  );

  it.each([
    ["connecting", "connecting"],
    ["reconnecting", "reconnecting"],
    ["offline", "offline"],
    ["connected", "working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, expected) => {
      const thread = makeThread({
        id: ThreadId.make("disconnected"),
        title: "Disconnected",
        runtime: {
          status: "running",
          activeRunId: RunId.make("run-disconnected"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "Codex",
          lastError: null,
          updatedAt: NOW,
        },
        connectionPhase,
      });
      expect(resolveThreadListV2Status(thread)).toBe(expected);
      expect(resolveThreadListV2Status({ ...thread, hasPendingApprovals: true })).toBe("approval");
      expect(resolveThreadListV2Status({ ...thread, hasPendingUserInput: true })).toBe("input");
    },
  );

  it("presents decoded thread waits as Waiting while preserving requests and older servers", () => {
    const raw = makeRawThreadShell({
      status: "running",
      activeRunId: RunId.make("run-wait"),
      latestRunId: RunId.make("run-wait"),
    });
    const present = (shell: unknown) => presentThreadShell(environmentId, decodeThreadShell(shell));

    expect(resolveThreadListV2Status(present(raw))).toBe("working");
    const blocked = present({ ...raw, blockedOnThreadWait: true });
    expect(
      resolveThreadListV2Status({
        ...blocked,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
      }),
    ).toBe("approval");
    expect(resolveThreadListV2Status({ ...blocked, hasPendingUserInput: true })).toBe("input");
    expect(resolveThreadListV2Status(blocked)).toBe("waiting");
    expect(resolveThreadListV2Status(present({ ...raw, blockedOnThreadWait: false }))).toBe(
      "working",
    );
  });

  it("settles a failure the user opened to ready in the row, keeping the raw status", () => {
    const failed = presentThreadShell(
      environmentId,
      makeRawThreadShell({
        status: "failed",
        latestRunId: RunId.make("run-failed"),
        latestRunCompletedAt: DateTime.makeUnsafe("2026-06-01T23:59:00.000Z"),
        lastVisitedAt: DateTime.makeUnsafe(NOW),
      }),
    );

    expect(resolveThreadListV2Status(failed)).toBe("failed");
    expect(resolveThreadListV2RowStatus(failed)).toBe("ready");
    expect(resolveThreadListV2RowStatus({ ...failed, lastVisitedAt: null })).toBe("failed");
  });

  it("shows a waiting guest message as Request, after the agent's own requests", () => {
    const thread = presentThreadShell(
      environmentId,
      decodeThreadShell(makeRawThreadShell({ status: "running" })),
    );
    const guest = { ...thread, pendingGuestMessageCount: 1 };

    expect(resolveThreadListV2Status(guest)).toBe("request");
    expect(resolveThreadListV2Status({ ...guest, hasPendingUserInput: true })).toBe("input");
    expect(resolveThreadListV2Status({ ...guest, hasPendingApprovals: true })).toBe("approval");
  });

  it.each([
    { roster: "dev server", task: { kind: "command" }, status: "ready" },
    { roster: "awaited command", task: { kind: "command", awaited: true }, status: "waiting" },
  ] as const)(
    "presents an unseen completion with a $roster roster as $status",
    ({ task, status }) => {
      const thread = presentThreadShell(
        environmentId,
        makeRawThreadShell({
          latestRunId: RunId.make("run-background-completion"),
          status: "completed",
          latestRunCompletedAt: DateTime.makeUnsafe(NOW),
          lastVisitedAt: DateTime.makeUnsafe("2026-06-01T23:59:00.000Z"),
          pendingBackgroundTasks: [{ taskId: "background-work", ...task }],
        }),
      );

      expect(resolveThreadListV2Status(thread)).toBe(status);
      expect(threadHasUnseenCompletion(thread)).toBe(true);
    },
  );

  it.each(["interrupted", "cancelled"] as const)(
    "does not present a %s run as an unseen completion",
    (status) => {
      const thread = presentThreadShell(
        environmentId,
        makeRawThreadShell({
          latestRunId: RunId.make("run-stopped"),
          status,
          latestRunCompletedAt: DateTime.makeUnsafe(NOW),
          lastVisitedAt: DateTime.makeUnsafe("2026-06-01T23:59:00.000Z"),
        }),
      );

      expect(threadHasUnseenCompletion(thread)).toBe(false);
    },
  );
});

describe("search lists ranked matches", () => {
  const matchKey = (id: string) =>
    threadSearchMatchKey({ environmentId, threadId: ThreadId.make(id) });

  it("lists matches by rank across shelves, then threads listed for their messages", () => {
    const layout = buildThreadListV2Items({
      threads: [
        makeThread({ id: ThreadId.make("notes"), title: "Deploy notes" }),
        makeThread({ id: ThreadId.make("mentioned"), title: "Weekly notes" }),
        makeThread({ id: ThreadId.make("exact"), title: "Deploy", settledOverride: "settled" }),
      ],
      environmentId: null,
      searchQuery: "deploy",
      matchedThreadKeys: new Set([matchKey("mentioned"), matchKey("notes")]),
      settledShelfExpanded: false,
      now: NOW,
    });
    // The exact title leads even from a collapsed Settled shelf, and keeps its look.
    expect(layout.items.map((item) => [item.thread.id, item.variant])).toEqual([
      ["exact", "slim"],
      ["notes", "card"],
      ["mentioned", "card"],
    ]);
    expect([...layout.contentOnlyThreadKeys]).toEqual([matchKey("mentioned")]);
  });
});

describe("getThreadListV2OrderedSection", () => {
  it("uses each saved order and excludes settled, snoozed, and archived rows", () => {
    const threads = [
      makeThread({ id: ThreadId.make("active-later"), title: "Later", activeOrderKey: "t" }),
      makeThread({ id: ThreadId.make("active-first"), title: "First", activeOrderKey: "f" }),
      makeThread({ id: ThreadId.make("active-new"), title: "New" }),
      makeThread({
        id: ThreadId.make("pinned-later"),
        title: "Pinned later",
        pinnedAt: NOW,
        pinOrderKey: "t",
        activeOrderKey: "f",
      }),
      makeThread({
        id: ThreadId.make("pinned-first"),
        title: "Pinned first",
        pinnedAt: NOW,
        pinOrderKey: "f",
        activeOrderKey: "t",
      }),
      makeThread({ id: ThreadId.make("settled"), title: "Settled", settledOverride: "settled" }),
      makeThread({ id: ThreadId.make("archived"), title: "Archived", archivedAt: NOW }),
      makeThread({
        id: ThreadId.make("snoozed"),
        title: "Snoozed",
        snoozedUntil: "2026-06-03T10:00:00.000Z",
        snoozedAt: NOW,
      }),
      makeThread({
        id: ThreadId.make("pinned-snoozed"),
        title: "Pinned snoozed",
        pinnedAt: NOW,
        snoozedUntil: "2026-06-03T10:00:00.000Z",
        snoozedAt: NOW,
      }),
    ];
    expect(
      getThreadListV2OrderedSection({ threads, section: "active", now: NOW }).map(
        (thread) => thread.id,
      ),
    ).toEqual(["active-new", "active-first", "active-later"]);
    expect(
      getThreadListV2OrderedSection({ threads, section: "pinned", now: NOW }).map(
        (thread) => thread.id,
      ),
    ).toEqual(["pinned-first", "pinned-later"]);
  });
});

describe("buildThreadListV2Items", () => {
  it("hides snoozed threads and counts them — visibility parity with web", () => {
    const layout = buildThreadListV2Items({
      threads: [
        makeThread({ id: ThreadId.make("active"), title: "Active" }),
        makeThread({
          id: ThreadId.make("snoozed"),
          title: "Snoozed",
          snoozedUntil: "2026-06-03T09:00:00.000Z",
          snoozedAt: "2026-06-01T12:00:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("woken"),
          title: "Woken",
          snoozedUntil: "2026-06-01T18:00:00.000Z",
          snoozedAt: "2026-06-01T12:00:00.000Z",
        }),
      ],
      environmentId: null,
      searchQuery: "",
      now: NOW,
    });

    expect(layout.items.map((item) => item.thread.id)).toEqual(["active", "woken"]);
    expect(layout.snoozedCount).toBe(1);
  });

  it("builds snoozed rows between active and settled when the shelf is expanded", () => {
    const layout = buildThreadListV2Items({
      threads: [
        makeThread({ id: ThreadId.make("active"), title: "Active" }),
        makeThread({
          id: ThreadId.make("settled"),
          title: "Settled",
          settledOverride: "settled",
          settledAt: NOW,
        }),
        makeThread({
          id: ThreadId.make("later"),
          title: "Wakes later",
          snoozedUntil: "2026-06-03T09:00:00.000Z",
          snoozedAt: "2026-06-01T12:00:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("sooner"),
          title: "Wakes sooner",
          snoozedUntil: "2026-06-02T09:00:00.000Z",
          snoozedAt: "2026-06-01T12:00:00.000Z",
        }),
      ],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      snoozedShelfExpanded: true,
    });

    expect(layout.items.map((item) => item.thread.id)).toEqual([
      "active",
      "sooner",
      "later",
      "settled",
    ]);
    expect(layout.items.map((item) => item.snoozed)).toEqual([false, true, true, false]);
    expect(layout.snoozedShelfHeaderIndex).toBe(1);
    expect(layout.snoozedCount).toBe(2);
  });

  it("partitions settled threads into a slim shelf", () => {
    const layout = buildThreadListV2Items({
      threads: [
        makeThread({ id: ThreadId.make("active"), title: "Active" }),
        makeThread({
          id: ThreadId.make("settled"),
          title: "Settled",
          settledOverride: "settled",
          settledAt: NOW,
        }),
        makeThread({
          id: ThreadId.make("settled-2"),
          title: "Settled 2",
          settledOverride: "settled",
          settledAt: NOW,
        }),
      ],
      environmentId: null,
      searchQuery: "",
      now: NOW,
    });

    expect(layout.items.map((item) => [item.thread.id, item.variant])).toEqual([
      ["active", "card"],
      ["settled", "slim"],
      ["settled-2", "slim"],
    ]);
    expect(layout.items.map((item) => item.isLast)).toEqual([false, false, true]);
    expect(layout.settledCount).toBe(2);
    expect(layout.settledShelfHeaderIndex).toBe(1);
  });

  it("keeps settled threads in the tail and filters by search query", () => {
    const { items } = buildThreadListV2Items({
      threads: [
        makeThread({ id: ThreadId.make("match"), title: "Fix login bug" }),
        makeThread({ id: ThreadId.make("miss"), title: "Greeting" }),
        makeThread({
          id: ThreadId.make("settled"),
          title: "Fix login again",
          settledOverride: "settled",
          settledAt: NOW,
        }),
      ],
      environmentId: null,
      searchQuery: "login",
      now: NOW,
    });

    expect(items.map((item) => [item.thread.id, item.variant])).toEqual([
      ["match", "card"],
      ["settled", "slim"],
    ]);
  });

  it("scopes the flat list to every environment member of a logical project", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const projectId = ProjectId.make("project-1");
    const { items } = buildThreadListV2Items({
      threads: [
        makeThread({ id: ThreadId.make("local"), projectId, title: "Local" }),
        makeThread({
          environmentId: remoteEnvironmentId,
          id: ThreadId.make("remote"),
          projectId,
          title: "Remote",
        }),
      ],
      environmentId: null,
      projectRefs: [
        { environmentId, projectId },
        { environmentId: remoteEnvironmentId, projectId },
      ],
      searchQuery: "",
      now: NOW,
    });

    expect(items.map((item) => item.thread.id)).toEqual(["local", "remote"]);
  });
});

describe("buildThreadListV2Items settled paging", () => {
  it("caps the settled tail at settledLimit and reports the hidden count", () => {
    const threads = [
      makeThread({ id: ThreadId.make("active"), title: "Active" }),
      ...Array.from({ length: 4 }, (_, index) =>
        makeThread({
          id: ThreadId.make(`settled-${index}`),
          title: `Settled ${index}`,
          settledOverride: "settled",
          settledAt: `2026-06-01T0${index}:10:00.000Z`,
          latestUserMessageAt: `2026-06-01T0${index}:00:00.000Z`,
          latestRun: {
            runId: RunId.make(`run-${index}`),
            status: "completed",
            requestedAt: `2026-06-01T0${index}:00:00.000Z`,
            startedAt: `2026-06-01T0${index}:00:00.000Z`,
            completedAt: `2026-06-01T0${index}:10:00.000Z`,
            assistantMessageId: null,
          },
        }),
      ),
    ];

    const layout = buildThreadListV2Items({
      threads,
      environmentId: null,
      searchQuery: "",
      settledLimit: 2,
      now: NOW,
    });

    expect(layout.hiddenSettledCount).toBe(2);
    expect(layout.items.filter((item) => item.variant === "slim")).toHaveLength(2);
    expect(layout.items.map((item) => item.thread.id)).toEqual([
      "active",
      "settled-3",
      "settled-2",
    ]);
  });

  it("lists only loaded settled rows and counts the threads the shell left out", () => {
    const settled = (index: number) =>
      makeThread({
        id: ThreadId.make(`settled-${index}`),
        title: `Settled ${index}`,
        settledOverride: "settled",
        settledAt: `2026-06-0${index}T00:00:00.000Z`,
      });
    const threads = [settled(1), settled(2), settled(3)];
    const layout = buildThreadListV2Items({
      threads,
      environmentId: null,
      searchQuery: "",
      settledLimit: 10,
      now: NOW,
      // settled-1 came back mid-session, below the loaded range; the route keeps it visible.
      isListedSettled: (thread) => thread.id !== "settled-1",
      unloadedSettledCount: 40,
      selectedThreadKey: `${threads[0]!.environmentId}:settled-1`,
    });
    expect(layout.items.map((item) => item.thread.id)).toEqual([
      "settled-3",
      "settled-2",
      "settled-1",
    ]);
    expect(layout.settledCount).toBe(43);
    expect(layout.hiddenSettledCount).toBe(40);

    // A scope whose settled threads are all older still shows its Settled header.
    const unloadedOnly = buildThreadListV2Items({
      threads: [],
      environmentId: null,
      searchQuery: "",
      settledLimit: 10,
      now: NOW,
      unloadedSettledCount: 5,
    });
    expect(unloadedOnly.settledCount).toBe(5);
    expect(unloadedOnly.settledShelfHeaderIndex).toBe(0);
  });
});

describe("buildThreadListV2Items settled sort reuse", () => {
  function makeSettled(
    id: string,
    settledAt: string,
    overrides: Partial<EnvironmentThreadShell> = {},
  ): EnvironmentThreadShell {
    return makeThread({
      id: ThreadId.make(id),
      title: id,
      settledOverride: "settled",
      settledAt,
      ...overrides,
    });
  }

  function settledOrder(
    threads: ReadonlyArray<EnvironmentThreadShell>,
    scope: EnvironmentId | null = null,
  ) {
    return buildThreadListV2Items({
      threads,
      environmentId: scope,
      searchQuery: "",
      now: NOW,
    })
      .items.filter((item) => item.variant === "slim")
      .map((item) => `${item.thread.environmentId}:${item.thread.id}`);
  }

  const older = makeSettled("older", "2026-06-01T01:00:00.000Z");
  const newer = makeSettled("newer", "2026-06-01T03:00:00.000Z");
  const middle = makeSettled("middle", "2026-06-01T02:00:00.000Z");

  it("re-sorts when a settled row is replaced, added, or removed", () => {
    expect(settledOrder([older, newer])).toEqual([
      `${environmentId}:newer`,
      `${environmentId}:older`,
    ]);
    const resettledOlder = makeSettled("older", "2026-06-01T04:00:00.000Z");
    expect(settledOrder([resettledOlder, newer])).toEqual([
      `${environmentId}:older`,
      `${environmentId}:newer`,
    ]);
    expect(settledOrder([resettledOlder, newer, middle])).toEqual([
      `${environmentId}:older`,
      `${environmentId}:newer`,
      `${environmentId}:middle`,
    ]);
    expect(settledOrder([newer, middle])).toEqual([
      `${environmentId}:newer`,
      `${environmentId}:middle`,
    ]);
  });
});

function makePendingTask(id: string): PendingNewTask {
  const creation = {
    projectId: ProjectId.make("project-1"),
    workspaceMode: "worktree" as const,
    branch: null,
    worktreePath: null,
  };
  return {
    kind: "pending",
    key: `pending-task:${id}`,
    environmentId,
    projectId: creation.projectId,
    projectTitle: undefined,
    projectCwd: undefined,
    branch: null,
    title: id,
    createdAt: NOW,
    message: {
      environmentId,
      threadId: ThreadId.make(`thread-${id}`),
      messageId: MessageId.make(id),
      commandId: CommandId.make(`command-${id}`),
      text: id,
      attachments: [],
      createdAt: NOW,
      creation,
    },
    creation,
  };
}

describe("buildThreadListV2ListItems", () => {
  const layout = buildThreadListV2Items({
    threads: [
      makeThread({ id: ThreadId.make("active"), title: "active" }),
      makeThread({
        id: ThreadId.make("settled"),
        title: "settled",
        settledOverride: "settled",
        settledAt: NOW,
      }),
    ],
    environmentId: null,
    searchQuery: "",
    now: NOW,
  });

  it("leads the list with unsent drafts and queued tasks, preserving section dividers", () => {
    const items = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [
        {
          kind: "draft",
          key: "draft-task:new-task:unsent",
          environmentId,
          projectId: ProjectId.make("project-1"),
          projectTitle: undefined,
          projectCwd: undefined,
          title: "unsent",
          createdAt: NOW,
          draftKey: "new-task:unsent",
          draft: {
            text: "unsent",
            attachments: [],
            project: { environmentId, projectId: ProjectId.make("project-1"), createdAt: NOW },
          },
        },
        makePendingTask("queued-1"),
        makePendingTask("queued-2"),
      ],
      settledCount: layout.settledCount,
      settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
    });

    expect(
      items.map((item) =>
        item.type === "v2-pending"
          ? item.pendingTask.title
          : item.type === "v2-thread"
            ? item.item.thread.id
            : item.type === "v2-snoozed-shelf"
              ? "snoozed-shelf"
              : "settled-shelf",
      ),
    ).toEqual(["unsent", "queued-1", "queued-2", "active", "settled-shelf", "settled"]);
    expect(threadJumpTarget(items, "thread.jump.1")).toMatchObject({
      pendingTask: { draftKey: "new-task:unsent" },
    });
    expect(
      items.flatMap((item) => (item.type === "v2-pending" ? [item.showPendingDivider] : [])),
    ).toEqual([true, false, false]);
    expect(
      items.map((item) =>
        item.type === "v2-thread" || item.type === "v2-pending" ? item.showTrailingDivider : null,
      ),
    ).toEqual([true, true, true, false, null, false]);
  });
});

describe("pending mobile thread moves", () => {
  function fixture(section: "active" | "pinned" = "active") {
    const rows = ["a", "b", "c"].map((id, index) =>
      makeThread({
        id: ThreadId.make(id),
        title: id === "a" ? "hidden" : "match",
        createdAt: `2026-06-01T0${3 - index}:00:00.000Z`,
        pinnedAt: section === "pinned" ? `2026-06-01T0${3 - index}:00:00.000Z` : null,
      }),
    );
    const ordered = getThreadListV2OrderedSection({ threads: rows, section, now: NOW });
    const orderedIds = ordered.map((row) => `${row.environmentId}:${row.id}`);
    const movedId = orderedIds[2]!;
    const assignments = planPinnedReorder({
      orderedIds: orderedIds.toSpliced(2, 1).toSpliced(1, 0, movedId),
      keysById: new Map(orderedIds.map((id) => [id, null])),
      movedId,
    })!;
    const pending = createPendingThreadOrder({
      section,
      ordered,
      movedId,
      direction: "up",
      assignments,
    });
    const update = (current: EnvironmentThreadShell[], assignment: (typeof assignments)[number]) =>
      current.map((row) =>
        `${row.environmentId}:${row.id}` === assignment.id
          ? {
              ...row,
              [section === "pinned" ? "pinOrderKey" : "activeOrderKey"]: assignment.orderKey,
            }
          : row,
      );
    return { rows, assignments, pending, update };
  }

  function layout(
    rows: EnvironmentThreadShell[],
    pendingOrder: PendingThreadOrder | null,
    searchQuery = "",
  ) {
    return buildThreadListV2Items({
      threads: rows,
      pendingOrder,
      environmentId: null,
      searchQuery,
      now: NOW,
    }).items.map((item) => item.thread.id);
  }

  it.each(["active"] as const)(
    "holds %s order through every intermediate key upsert",
    (section) => {
      const { rows, assignments, pending, update } = fixture(section);
      let current = rows;
      let hold: PendingThreadOrder | null = pending;
      const desired = pending.orderedIds.map((id) => id.split(":")[1]);
      expect(layout(current, hold)).toEqual(desired);
      for (const assignment of assignments) {
        current = update(current, assignment);
        hold = reconcilePendingThreadOrder(
          hold!,
          getThreadListV2OrderedSection({ threads: current, section, now: NOW }),
        );
        expect(hold).not.toBeNull();
        expect(layout(current, hold)).toEqual(desired);
      }
      expect(reconcilePendingThreadOrder({ ...hold!, commandsComplete: true }, current)).toBeNull();
      expect(layout(current, null)).toEqual(desired);
    },
  );

  it("releases for real section membership and foreign key changes", () => {
    const { rows, pending } = fixture();
    expect(reconcilePendingThreadOrder(pending, rows.slice(1))).toBeNull();
    const newRow = makeThread({ id: ThreadId.make("new"), title: "new" });
    expect(reconcilePendingThreadOrder(pending, [...rows, newRow])).toBeNull();
    expect(
      reconcilePendingThreadOrder(
        pending,
        rows.map((row, index) => (index === 0 ? { ...row, activeOrderKey: "zz" } : row)),
      ),
    ).toBeNull();
    const settled = rows.map((row, index) =>
      index === 0 ? { ...row, settledOverride: "settled" as const } : row,
    );
    expect(layout(settled, pending)).toEqual(layout(settled, null));
  });
});

describe("thread drag destinations", () => {
  it("moves across multiple rows while keeping hidden anchors in place", () => {
    expect(
      threadOrderAfterMove(["a", "hidden", "b", "c"], "c", {
        targetId: "a",
        placement: "before",
      }),
    ).toEqual(["c", "a", "hidden", "b"]);
    expect(
      threadOrderAfterMove(["a", "hidden", "b", "c"], "a", {
        targetId: "b",
        placement: "after",
      }),
    ).toEqual(["hidden", "b", "a", "c"]);
  });

  it.each(["pinned"] as const)(
    "persists a dropped %s row and holds its order until confirmed",
    (section) => {
      const ordered = ["a", "b", "c", "d"].map((id) =>
        makeThread({
          id: ThreadId.make(id),
          title: id,
          pinnedAt: section === "pinned" ? NOW : null,
        }),
      );
      const ids = ordered.map((row) => `${row.environmentId}:${row.id}`);
      const direction = { targetId: ids[0]!, placement: "before" as const };
      const assignments = createThreadMovePlanner({
        ordered,
        section,
        reorderableEnvironmentIds: new Set([environmentId]),
      })(ids[3]!, direction)!;
      const pending = createPendingThreadOrder({
        section,
        ordered,
        movedId: ids[3]!,
        direction,
        assignments,
      });
      expect(pending.orderedIds).toEqual([ids[3], ids[0], ids[1], ids[2]]);
      const field = section === "pinned" ? "pinOrderKey" : "activeOrderKey";
      const confirmed = ordered.map((row) => ({
        ...row,
        [field]:
          assignments.find((a) => a.id === `${row.environmentId}:${row.id}`)?.orderKey ??
          row[field],
      }));
      expect(
        getThreadListV2OrderedSection({ threads: confirmed, section, now: NOW }).map(
          (row) => `${row.environmentId}:${row.id}`,
        ),
      ).toEqual(pending.orderedIds);
      expect(
        reconcilePendingThreadOrder({ ...pending, commandsComplete: true }, confirmed),
      ).toBeNull();
    },
  );
});

describe("cross-section thread drops", () => {
  it.each(["pinned"] as const)("inserts into an empty %s section", (section) => {
    const thread = makeThread({ id: ThreadId.make("source"), title: "source" });
    const id = `${thread.environmentId}:${thread.id}`;
    const destination = { section, targetId: null, placement: "before" as const };
    expect(threadOrderAfterMove([], id, destination)).toEqual([id]);
    const plan = createThreadMovePlanner({
      ordered: [],
      allThreads: [thread],
      section,
      reorderableEnvironmentIds: new Set([environmentId]),
    })(id, destination);
    expect(plan).toHaveLength(1);
    expect(plan![0]!.id).toBe(id);
  });
  it("places an incoming row between existing anchors without rewriting them", () => {
    const a = makeThread({ id: ThreadId.make("a"), title: "a", pinOrderKey: "h" });
    const b = makeThread({ id: ThreadId.make("b"), title: "b", pinOrderKey: "z" });
    const source = makeThread({ id: ThreadId.make("source"), title: "source" });
    const id = `${environmentId}:source`;
    const destination = {
      section: "pinned" as const,
      targetId: `${environmentId}:b`,
      placement: "before" as const,
    };
    const plan = createThreadMovePlanner({
      ordered: [a, b],
      allThreads: [a, b, source],
      section: "pinned",
      reorderableEnvironmentIds: new Set([environmentId]),
    })(id, destination);
    expect(plan).toHaveLength(1);
    expect(plan![0]!.orderKey > "h" && plan![0]!.orderKey < "z").toBe(true);
    expect(
      threadOrderAfterMove([`${environmentId}:a`, `${environmentId}:b`], id, destination),
    ).toEqual([`${environmentId}:a`, id, `${environmentId}:b`]);
  });
  it("clears pinning, settlement and snooze when returning a parked thread to Active", () => {
    const thread = makeThread({
      id: ThreadId.make("parked"),
      title: "parked",
      pinnedAt: NOW,
      settledOverride: "settled",
      snoozedAt: NOW,
      snoozedUntil: "2099-01-01T00:00:00.000Z",
    });
    expect(threadDropLifecycle(thread, "active", NOW)).toEqual({
      pin: false,
      unpin: true,
      unsettle: true,
      unsnooze: true,
      clearWaitingOn: false,
    });
    expect(threadDropLifecycle(thread, "pinned", NOW)).toEqual({
      pin: true,
      unpin: false,
      unsettle: false,
      unsnooze: false,
      clearWaitingOn: false,
    });
  });
});

it("excludes subagents from navigation, search and ordering while retaining user forks", () => {
  const root = makeThread({ id: ThreadId.make("root"), title: "Root" });
  const child = makeThread({
    id: ThreadId.make("child"),
    title: "Child",
    lineage: { parentThreadId: root.id, rootThreadId: root.id, relationshipToParent: "subagent" },
  });
  const fork = makeThread({
    id: ThreadId.make("fork"),
    title: "Fork",
    lineage: { parentThreadId: root.id, rootThreadId: root.id, relationshipToParent: "fork" },
  });
  const threads = [root, child, fork];
  expect(
    buildThreadListV2Items({ threads, environmentId: null, searchQuery: "", now: NOW }).items.map(
      (item) => item.thread.id,
    ),
  ).toEqual([fork.id, root.id]);
  expect(
    buildThreadListV2Items({ threads, environmentId: null, searchQuery: "Child", now: NOW }).items,
  ).toEqual([]);
  expect(
    getThreadListV2OrderedSection({ threads, section: "active", now: NOW }).map(
      (thread) => thread.id,
    ),
  ).toEqual([fork.id, root.id]);
});

const BASE_MS = Date.parse(NOW);
const isoAt = (ms: number) => new Date(ms).toISOString();
const MINUTE_MS = 60_000;

describe("threadListV2ListItemsAreEqual", () => {
  const thread = makeThread({
    id: ThreadId.make("eq"),
    title: "eq",
    latestUserMessageAt: isoAt(BASE_MS - 5 * MINUTE_MS),
  });
  const layout = buildThreadListV2Items({
    threads: [thread],
    environmentId: null,
    searchQuery: "",
    now: NOW,
  });
  const queued = makePendingTask("eq-queued");
  const build = () =>
    buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [queued],
      snoozeLabelNow: NOW,
    });

  it("treats rebuilt wrappers over identical rows as equal and detects reorderSupported changes", () => {
    const first = build();
    const second = build();
    expect(first.length).toBe(second.length);
    for (let index = 0; index < first.length; index += 1) {
      expect(first[index]).not.toBe(second[index]);
      expect(threadListV2ListItemsAreEqual(first[index]!, second[index]!)).toBe(true);
    }
    const reorderable = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [queued],
      snoozeLabelNow: NOW,
      activeReorderEnvironmentIds: new Set([thread.environmentId]),
      workingShelfEnabled: false,
    });
    expect(threadListV2ListItemsAreEqual(first[0]!, reorderable[0]!)).toBe(true);
    expect(threadListV2ListItemsAreEqual(first[1]!, reorderable[1]!)).toBe(false);
    expect(first[1]).toMatchObject({ type: "v2-thread", reorderSupported: false });
    expect(reorderable[1]).toMatchObject({ type: "v2-thread", reorderSupported: true });
  });
});

describe("thread list Woke marker", () => {
  const wokeAt = isoAt(BASE_MS - MINUTE_MS);
  const thread = makeThread({
    id: ThreadId.make("woke"),
    title: "Woke",
    latestUserMessageAt: isoAt(BASE_MS - 90 * MINUTE_MS),
    snoozedAt: isoAt(BASE_MS - 60 * MINUTE_MS),
    snoozedUntil: wokeAt,
    lastVisitedAt: null,
  });

  it("keeps a timer wake through a plain visit until acknowledgement reaches its timestamp", () => {
    expect(resolveThreadListV2WokeAt(thread, { now: NOW })).toBe(wokeAt);
    expect(
      resolveThreadListV2WokeAt(
        { ...thread, lastVisitedAt: isoAt(BASE_MS - 30 * MINUTE_MS) },
        { now: NOW },
      ),
    ).toBe(wokeAt);
    expect(
      resolveThreadListV2WokeAt({ ...thread, lastVisitedAt: wokeAt }, { now: NOW }),
    ).toBeNull();
    expect(resolveThreadListV2WokeAt({ ...thread, lastVisitedAt: "invalid" }, { now: NOW })).toBe(
      wokeAt,
    );
  });
});

describe("Working section beta", () => {
  const running = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: NOW,
  };
  const finishedAt = (id: string, completedAt: string) =>
    makeThread({
      id: ThreadId.make(id),
      title: id,
      createdAt: "2026-06-01T00:00:00.000Z",
      latestRun: {
        runId: RunId.make(`run-${id}`),
        status: "completed",
        requestedAt: "2026-06-01T00:00:00.000Z",
        startedAt: "2026-06-01T00:00:00.000Z",
        completedAt,
        assistantMessageId: null,
      },
    });
  const threads = [
    finishedAt("finished-early", "2026-06-01T01:00:00.000Z"),
    finishedAt("finished-late", "2026-06-01T03:00:00.000Z"),
    makeThread({ id: ThreadId.make("working"), title: "working", runtime: running }),
    makeThread({
      id: ThreadId.make("asks-approval"),
      title: "asks-approval",
      createdAt: "2026-06-01T02:00:00.000Z",
      runtime: running,
      hasPendingApprovals: true,
    }),
    makeThread({
      id: ThreadId.make("pinned-working"),
      title: "pinned-working",
      runtime: running,
      pinnedAt: "2026-06-01T00:00:00.000Z",
    }),
  ];
  const build = (input: Partial<Parameters<typeof buildThreadListV2Items>[0]> = {}) =>
    buildThreadListV2Items({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      ...input,
    });
  const ids = (layout: ReturnType<typeof buildThreadListV2Items>) =>
    layout.items.map((item) => item.thread.id);

  it("folds unpinned working threads into a collapsed shelf", () => {
    const layout = build();
    expect(ids(layout)).toEqual([
      "pinned-working",
      "finished-late",
      "asks-approval",
      "finished-early",
    ]);
    expect(layout.workingCount).toBe(1);
    expect(layout.workingShelfHeaderIndex).toBe(4);

    const off = build({ workingShelfEnabled: false });
    expect(ids(off)).toContain("working");
    expect(off.workingCount).toBe(0);
  });

  it("keeps an inactive row in Working during the shared grace and returns it on expiry", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    const tracker = createInboxReturnTracker();
    const working = makeThread({ id: ThreadId.make("grace"), title: "grace", runtime: running });
    const inactive = { ...working, runtime: null };
    const render = () =>
      build({
        threads: [inactive],
        workingShelfExpanded: true,
        isWorking: tracker.isWorking,
        inboxReturnAt: tracker.returnedAt,
      });
    try {
      tracker.observe([working]);
      tracker.observe([inactive]);
      expect(render().workingCount).toBe(1);
      expect(render().items[0]?.thread.runtime).toBeNull();
      vi.advanceTimersByTime(2_000);
      expect(render().workingCount).toBe(0);
      expect(ids(render())).toEqual(["grace"]);
      expect(tracker.returnedAt(inactive)).toBe(Date.parse(NOW) + 2_000);
    } finally {
      tracker.observe(null);
      vi.useRealTimers();
    }
  });

  it("orders the inbox by the latest return this device observed", () => {
    const layout = build({
      inboxReturnAt: (thread) =>
        thread.id === "finished-early" ? Date.parse("2026-06-01T04:00:00.000Z") : undefined,
    });
    expect(ids(layout).slice(1)).toEqual(["finished-early", "finished-late", "asks-approval"]);
  });

  it("orders active inbox threads oldest-first when oldestFirst is enabled while preserving pinned and shelves", () => {
    const scopeAlpha = {
      key: `${environmentId}:alpha`,
      title: "Alpha",
      representative: {
        id: ProjectId.make("alpha"),
        environmentId,
        title: "Alpha",
        workspaceRoot: "/workspaces/alpha",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      },
      projectRefs: [{ environmentId, projectId: ProjectId.make("alpha") }],
      isScratch: false,
      pinned: false,
      archived: false,
    };
    const alphaOld = makeThread({
      id: ThreadId.make("alpha-old"),
      projectId: ProjectId.make("alpha"),
      title: "Alpha Old",
      createdAt: "2026-06-01T01:00:00.000Z",
      activeOrderKey: "z-manual",
    });
    const alphaNew = makeThread({
      id: ThreadId.make("alpha-new"),
      projectId: ProjectId.make("alpha"),
      title: "Alpha New",
      createdAt: "2026-06-01T05:00:00.000Z",
      activeOrderKey: "a-manual",
    });
    const alphaReturned = makeThread({
      id: ThreadId.make("alpha-returned"),
      projectId: ProjectId.make("alpha"),
      title: "Alpha Returned",
      createdAt: "2026-06-01T00:30:00.000Z",
    });
    const pinnedNew = makeThread({
      id: ThreadId.make("pinned-new"),
      projectId: ProjectId.make("alpha"),
      title: "Pinned New",
      createdAt: "2026-06-01T06:00:00.000Z",
      pinnedAt: "2026-06-01T06:00:00.000Z",
    });
    const settledOld = makeThread({
      id: ThreadId.make("settled-old"),
      projectId: ProjectId.make("alpha"),
      title: "Settled Old",
      settledOverride: "settled",
      settledAt: "2026-06-01T01:00:00.000Z",
    });
    const settledNew = makeThread({
      id: ThreadId.make("settled-new"),
      projectId: ProjectId.make("alpha"),
      title: "Settled New",
      settledOverride: "settled",
      settledAt: "2026-06-01T07:00:00.000Z",
    });

    const withWorkingOn = buildThreadListV2Items({
      threads: [alphaNew, alphaReturned, alphaOld, pinnedNew, settledOld, settledNew],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      oldestFirst: true,
      settledShelfExpanded: true,
      inboxReturnAt: (thread) =>
        thread.id === "alpha-returned" ? Date.parse("2026-06-01T08:00:00.000Z") : undefined,
    });
    expect(withWorkingOn.items.map((item) => item.thread.id)).toEqual([
      "pinned-new",
      "alpha-old",
      "alpha-new",
      "alpha-returned",
      "settled-new",
      "settled-old",
    ]);

    const withWorkingOff = buildThreadListV2Items({
      threads: [alphaNew, alphaOld, pinnedNew],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: false,
      oldestFirst: true,
    });
    expect(withWorkingOff.items.map((item) => item.thread.id)).toEqual([
      "pinned-new",
      "alpha-old",
      "alpha-new",
    ]);

    const projectGrouped = buildThreadListV2ListItems({
      items: withWorkingOn.items,
      pendingTasks: [],
      workingCount: withWorkingOn.workingCount,
      settledCount: withWorkingOn.settledCount,
      settledShelfHeaderIndex: withWorkingOn.settledShelfHeaderIndex,
      settledShelfExpanded: true,
      groupMode: "project",
      projectScopes: [scopeAlpha],
    });
    expect(
      projectGrouped.filter((item) => item.type === "v2-thread").map((item) => item.item.thread.id),
    ).toEqual(["alpha-old", "alpha-new", "alpha-returned", "settled-new", "settled-old"]);

    const statusGrouped = buildThreadListV2ListItems({
      items: withWorkingOn.items,
      pendingTasks: [],
      workingCount: withWorkingOn.workingCount,
      settledCount: withWorkingOn.settledCount,
      settledShelfHeaderIndex: withWorkingOn.settledShelfHeaderIndex,
      settledShelfExpanded: true,
      groupMode: "status",
      projectScopes: [scopeAlpha],
    });
    expect(
      statusGrouped.filter((item) => item.type === "v2-thread").map((item) => item.item.thread.id),
    ).toEqual(["alpha-old", "alpha-new", "alpha-returned", "settled-new", "settled-old"]);
  });

  it("places the shelf after queued tasks and before snoozed and settled threads", () => {
    const layout = buildThreadListV2Items({
      threads: [
        makeThread({ id: ThreadId.make("active"), title: "active" }),
        makeThread({ id: ThreadId.make("working"), title: "working", runtime: running }),
        makeThread({
          id: ThreadId.make("snoozed"),
          title: "snoozed",
          runtime: running,
          snoozedUntil: "2026-06-03T09:00:00.000Z",
          snoozedAt: "2026-06-01T12:00:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("settled"),
          title: "settled",
          settledOverride: "settled",
          settledAt: NOW,
        }),
      ],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      workingShelfExpanded: true,
      snoozedShelfExpanded: true,
    });
    const items = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [makePendingTask("queued")],
      workingCount: layout.workingCount,
      workingShelfExpanded: true,
      workingShelfHeaderIndex: layout.workingShelfHeaderIndex,
      snoozedCount: layout.snoozedCount,
      snoozedShelfExpanded: true,
      snoozedShelfHeaderIndex: layout.snoozedShelfHeaderIndex,
      settledCount: layout.settledCount,
      settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
    });
    expect(
      items.map((item) =>
        item.type === "v2-thread"
          ? item.item.thread.id
          : item.type === "v2-pending"
            ? item.pendingTask.title
            : item.type,
      ),
    ).toEqual([
      "queued",
      "active",
      "v2-working-shelf",
      "working",
      "v2-snoozed-shelf",
      "snoozed",
      "v2-settled-shelf",
      "settled",
    ]);
  });
});

describe("thread list search filtering and multi-environment metadata", () => {
  it("excludes remote delegates and departed copies when searching and matches project/environment labels", () => {
    const envBee = EnvironmentId.make("env-bee");
    const listed = makeThread({
      environmentId: envBee,
      id: ThreadId.make("listed"),
      title: "Fix compaction",
    });
    const remoteDelegate = makeThread({
      environmentId: envBee,
      id: ThreadId.make("delegate"),
      title: "Fix compaction",
      delegatedFrom: {
        environmentId,
        threadId: ThreadId.make("parent"),
        title: "Fix compaction",
      },
    });
    const departed = makeThread({
      environmentId: envBee,
      id: ThreadId.make("departed"),
      title: "Fix compaction",
      handoff: {
        handoffId: "h-1",
        state: "departed",
        environmentId,
        label: "Local",
        threadId: ThreadId.make("moved"),
      },
    });

    const layout = buildThreadListV2Items({
      threads: [listed, remoteDelegate, departed],
      environmentId: null,
      searchQuery: "beebox compaction",
      now: NOW,
      projectTitleByKey: new Map([[`${envBee}:${listed.projectId}`, "t3code"]]),
      environmentLabelById: new Map([
        [environmentId, "MacBook"],
        [envBee, "BeeBox"],
      ]),
    });

    expect(layout.items.map((item) => item.thread.id)).toEqual(["listed"]);
  });
});

describe("mobile queue grouping and triage", () => {
  function makeScope(
    id: string,
    title: string,
    options?: { readonly isScratch?: boolean },
  ): ThreadListV2ProjectFolderScope {
    const projectId = ProjectId.make(id);
    const project: EnvironmentProject = {
      id: projectId,
      environmentId,
      title,
      workspaceRoot: `/workspaces/${id}`,
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
      ...(options?.isScratch ? { isScratch: true } : {}),
    };
    return {
      key: `${environmentId}:${id}`,
      title,
      representative: project,
      projectRefs: [{ environmentId, projectId }],
      isScratch: options?.isScratch === true,
      pinned: false,
      archived: false,
    };
  }

  const runningRuntime: EnvironmentThreadShell["runtime"] = {
    status: "running",
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: NOW,
  };
  const failedRuntime: EnvironmentThreadShell["runtime"] = {
    status: "failed",
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: "boom",
    lastErrorClass: "unknown",
    updatedAt: NOW,
  };

  it("classifies thread triage for approvals, unseen failures, woke, done, and idle", () => {
    const approval = makeThread({
      id: ThreadId.make("approval"),
      title: "Approval",
      hasPendingApprovals: true,
    });
    expect(classifyThreadListV2Triage(approval, NOW)).toMatchObject({
      isAttention: true,
      urgencyTier: 4,
    });

    const failed = makeThread({
      id: ThreadId.make("failed"),
      title: "Failed",
      runtime: failedRuntime,
      lastVisitedAt: "2026-06-01T00:00:00.000Z",
      latestRun: {
        runId: RunId.make("run-fail"),
        status: "failed",
        requestedAt: "2026-06-01T23:00:00.000Z",
        startedAt: "2026-06-01T23:00:00.000Z",
        completedAt: "2026-06-01T23:05:00.000Z",
        assistantMessageId: null,
      },
    });
    expect(classifyThreadListV2Triage(failed, NOW)).toMatchObject({
      isFailed: true,
      isAttention: true,
      urgencyTier: 3,
    });

    const done = makeThread({
      id: ThreadId.make("done"),
      title: "Done",
      lastVisitedAt: "2026-06-01T00:00:00.000Z",
      latestRun: {
        runId: RunId.make("run-ok"),
        status: "completed",
        requestedAt: "2026-06-01T23:00:00.000Z",
        startedAt: "2026-06-01T23:00:00.000Z",
        completedAt: "2026-06-01T23:05:00.000Z",
        assistantMessageId: null,
      },
    });
    expect(classifyThreadListV2Triage(done, NOW)).toMatchObject({
      isDone: true,
      isAttention: false,
      urgencyTier: 1,
    });

    const idle = makeThread({ id: ThreadId.make("idle"), title: "Idle" });
    expect(classifyThreadListV2Triage(idle, NOW)).toMatchObject({
      isDone: false,
      isAttention: false,
      urgencyTier: 2,
    });
  });

  it("groups active threads by project with pinned strip, urgency sort, rollups, auto-collapse, and shelf sub-folders", () => {
    const scopeAlpha = makeScope("alpha", "Alpha");
    const scopeBeta = makeScope("beta", "Beta");
    const scopeScratch = makeScope("scratch", "No project", { isScratch: true });
    const scopes = [scopeAlpha, scopeBeta, scopeScratch];

    const threads = [
      makeThread({
        id: ThreadId.make("pinned-1"),
        title: "Pinned",
        projectId: ProjectId.make("alpha"),
        pinnedAt: "2026-06-01T01:00:00.000Z",
      }),
      makeThread({
        id: ThreadId.make("alpha-done"),
        title: "Alpha Done",
        projectId: ProjectId.make("alpha"),
        lastVisitedAt: "2026-06-01T00:00:00.000Z",
        latestRun: {
          runId: RunId.make("run-alpha"),
          status: "completed",
          requestedAt: "2026-06-01T23:00:00.000Z",
          startedAt: "2026-06-01T23:00:00.000Z",
          completedAt: "2026-06-01T23:05:00.000Z",
          assistantMessageId: null,
        },
      }),
      makeThread({
        id: ThreadId.make("beta-attn"),
        title: "Beta Approval",
        projectId: ProjectId.make("beta"),
        hasPendingApprovals: true,
      }),
      makeThread({
        id: ThreadId.make("scratch-idle"),
        title: "Scratch Note",
        projectId: ProjectId.make("scratch"),
      }),
      makeThread({
        id: ThreadId.make("working-beta"),
        title: "Working Beta",
        projectId: ProjectId.make("beta"),
        runtime: runningRuntime,
      }),
      makeThread({
        id: ThreadId.make("settled-alpha"),
        title: "Settled Alpha",
        projectId: ProjectId.make("alpha"),
        settledOverride: "settled",
        settledAt: "2026-06-01T12:00:00.000Z",
      }),
    ];

    const layout = buildThreadListV2Items({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      workingShelfExpanded: true,
      settledShelfExpanded: true,
    });

    const state = buildThreadListV2ListState({
      items: layout.items,
      pendingTasks: [],
      workingCount: layout.workingCount,
      workingShelfExpanded: true,
      workingShelfHeaderIndex: layout.workingShelfHeaderIndex,
      settledCount: layout.settledCount,
      settledShelfExpanded: true,
      settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
      snoozeLabelNow: NOW,
      groupMode: "project",
      urgencyOrder: true,
      autoCollapseDone: true,
      multilineRows: false,
      triageFilter: "all",
      projectScopes: scopes,
      canOrganizeNoProject: true,
    });

    expect(state.summary.triageCounts).toEqual({
      all: 3,
      attention: 1,
      done: 1,
      noProject: 1,
    });
    expect(state.summary.noProjectActiveThreads.map((t) => t.id)).toEqual(["scratch-idle"]);
    expect(state.items.map((item) => item.type)).toEqual([
      "v2-pinned-strip",
      "v2-project-folder", // Beta (tier 4 attention floats first)
      "v2-thread",
      "v2-project-folder", // Alpha (done-only, auto-collapsed!)
      "v2-project-folder", // No project (pinned to bottom, not done-only so expanded)
      "v2-thread",
      "v2-working-shelf",
      "v2-shelf-project-folder",
      "v2-thread",
      "v2-settled-shelf",
      "v2-shelf-project-folder",
      "v2-thread",
    ]);

    const betaFolder = state.items[1]!;
    expect(betaFolder).toMatchObject({
      type: "v2-project-folder",
      projectKey: `${environmentId}:beta`,
      collapsed: false,
      doneOnly: false,
      totalCount: 1,
      rollup: { attention: 1, failed: 0, working: 0, done: 0 },
    });
    const betaThreadRow = state.items[2]!;
    expect(betaThreadRow).toMatchObject({
      type: "v2-thread",
      hideProjectIcon: true,
      compactRow: true,
      indentedInFolder: true,
    });
    const alphaFolder = state.items[3]!;
    expect(alphaFolder).toMatchObject({
      type: "v2-project-folder",
      projectKey: `${environmentId}:alpha`,
      collapsed: true,
      doneOnly: true,
      rollup: { attention: 0, failed: 0, working: 0, done: 1 },
    });
    const scratchFolder = state.items[4]!;
    expect(scratchFolder).toMatchObject({
      type: "v2-project-folder",
      isScratch: true,
      canOrganize: true,
    });
    expect(threadJumpTarget(state.items, "thread.jump.1")).toMatchObject({
      type: "v2-thread",
      item: { thread: { id: "pinned-1" } },
    });

    // Opening Alpha explicitly keeps it expanded despite autoCollapseDone.
    const openedState = buildThreadListV2ListState({
      items: layout.items,
      pendingTasks: [],
      groupMode: "project",
      autoCollapseDone: true,
      multilineRows: false,
      projectScopes: scopes,
      autoCollapseOpenedKeys: new Set([`${environmentId}:alpha`]),
    });
    expect(
      openedState.items.find(
        (item) => item.type === "v2-project-folder" && item.projectKey === `${environmentId}:alpha`,
      ),
    ).toMatchObject({ collapsed: false });
  });

  it("supports By status mode, triage filtering with empty state, shelf collapse, search bypass, and item equality", () => {
    const scopeAlpha = makeScope("alpha", "Alpha");
    const scopeScratch = makeScope("scratch", "No project", { isScratch: true });
    const scopes = [scopeAlpha, scopeScratch];

    const threads = [
      makeThread({
        id: ThreadId.make("attn"),
        title: "Needs Approval",
        projectId: ProjectId.make("alpha"),
        hasPendingApprovals: true,
      }),
      makeThread({
        id: ThreadId.make("idle"),
        title: "Idle Note",
        projectId: ProjectId.make("scratch"),
      }),
    ];
    const layout = buildThreadListV2Items({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
    });

    const statusItems = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [],
      groupMode: "status",
      multilineRows: false,
      projectScopes: scopes,
    });
    expect(
      statusItems.map((item) =>
        item.type === "v2-status-group"
          ? `status:${item.bucketKey}`
          : item.type === "v2-thread"
            ? `${item.item.thread.id}:hideIcon=${String(item.hideProjectIcon)}`
            : item.type,
      ),
    ).toEqual(["status:attention", "attn:hideIcon=false", "status:active", "idle:hideIcon=false"]);

    const emptyTriage = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [],
      groupMode: "project",
      triageFilter: "done",
      projectScopes: scopes,
    });
    expect(emptyTriage).toEqual([
      {
        type: "v2-triage-empty",
        key: "v2:triage-empty",
        filter: "done",
      },
    ]);

    const searchBypass = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [],
      groupMode: "project",
      triageFilter: "done",
      searchActive: true,
      projectScopes: scopes,
    });
    expect(searchBypass.map((item) => item.type)).toEqual(["v2-thread", "v2-thread"]);

    const folderA = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [],
      groupMode: "project",
      projectScopes: scopes,
    })[0]!;
    const folderB = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [],
      groupMode: "project",
      projectScopes: scopes,
      collapsedProjectGroups: new Set([`${environmentId}:alpha`]),
    })[0]!;
    expect(threadListV2ListItemsAreEqual(folderA, folderA)).toBe(true);
    expect(threadListV2ListItemsAreEqual(folderA, folderB)).toBe(false);
  });
});

describe("project folder threads and equality", () => {
  function makeFolderScope(id: string, title: string) {
    const projectId = ProjectId.make(id);
    const representative: EnvironmentProject = {
      id: projectId,
      environmentId,
      title,
      workspaceRoot: `/workspaces/${id}`,
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    };
    return {
      key: `${environmentId}:${id}`,
      title,
      representative,
      projectRefs: [{ environmentId, projectId }],
      isScratch: false,
      pinned: false,
      archived: false,
    };
  }

  it("exposes full threads on collapsed active and shelf project folders and compares threads on equality", () => {
    const muboScope = makeFolderScope("mubo", "Mubo");
    const muboActive1 = makeThread({
      id: ThreadId.make("mubo-active-1"),
      projectId: muboScope.representative.id,
      title: "Mubo Active 1",
    });
    const muboActive2 = makeThread({
      id: ThreadId.make("mubo-active-2"),
      projectId: muboScope.representative.id,
      title: "Mubo Active 2",
    });
    const muboSnoozed1 = makeThread({
      id: ThreadId.make("mubo-snoozed-1"),
      projectId: muboScope.representative.id,
      title: "Mubo Snoozed 1",
      snoozedAt: NOW,
      snoozedUntil: "2026-06-03T09:00:00.000Z",
    });
    const muboSnoozed2 = makeThread({
      id: ThreadId.make("mubo-snoozed-2"),
      projectId: muboScope.representative.id,
      title: "Mubo Snoozed 2",
      snoozedAt: NOW,
      snoozedUntil: "2026-06-03T09:00:00.000Z",
    });
    const collapsedShelfKeys = new Set([`snoozed:${muboScope.key}`]);

    const buildCollapsedItems = (threads: ReturnType<typeof makeThread>[]) => {
      const layout = buildThreadListV2Items({
        threads,
        environmentId: null,
        searchQuery: "",
        now: NOW,
        snoozedShelfExpanded: true,
      });
      return buildThreadListV2ListItems({
        items: layout.items,
        pendingTasks: [],
        workingCount: layout.workingCount,
        workingShelfHeaderIndex: layout.workingShelfHeaderIndex,
        snoozedCount: layout.snoozedCount,
        snoozedShelfHeaderIndex: layout.snoozedShelfHeaderIndex,
        settledCount: layout.settledCount,
        settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
        groupMode: "project",
        projectScopes: [muboScope],
        collapsedProjectGroups: new Set([muboScope.key]),
        collapsedShelfProjectGroups: collapsedShelfKeys,
        snoozedShelfExpanded: true,
        snoozeLabelNow: NOW,
      });
    };

    const first = buildCollapsedItems([muboActive1, muboActive2, muboSnoozed1, muboSnoozed2]);
    const second = buildCollapsedItems([muboActive1, muboActive2, muboSnoozed1, muboSnoozed2]);

    const firstFolder = first.find((item) => item.type === "v2-project-folder");
    const secondFolder = second.find((item) => item.type === "v2-project-folder");
    expect(firstFolder?.type).toBe("v2-project-folder");
    if (firstFolder?.type !== "v2-project-folder" || secondFolder?.type !== "v2-project-folder") {
      throw new Error("missing v2-project-folder");
    }
    expect(firstFolder.collapsed).toBe(true);
    expect(firstFolder.threads.map((thread) => thread.id)).toEqual([
      muboActive1.id,
      muboActive2.id,
    ]);
    expect(first.filter((item) => item.type === "v2-thread")).toEqual([]);
    expect(threadListV2ListItemsAreEqual(firstFolder, secondFolder)).toBe(true);

    const firstShelfFolder = first.find((item) => item.type === "v2-shelf-project-folder");
    const secondShelfFolder = second.find((item) => item.type === "v2-shelf-project-folder");
    expect(firstShelfFolder?.type).toBe("v2-shelf-project-folder");
    if (
      firstShelfFolder?.type !== "v2-shelf-project-folder" ||
      secondShelfFolder?.type !== "v2-shelf-project-folder"
    ) {
      throw new Error("missing v2-shelf-project-folder");
    }
    expect(firstShelfFolder.collapsed).toBe(true);
    expect(firstShelfFolder.threads.map((thread) => thread.id)).toEqual([
      muboSnoozed1.id,
      muboSnoozed2.id,
    ]);
    expect(threadListV2ListItemsAreEqual(firstShelfFolder, secondShelfFolder)).toBe(true);

    const changed = buildCollapsedItems([
      { ...muboActive1, hasPendingApprovals: true },
      muboActive2,
      { ...muboSnoozed1, title: "Updated Snoozed" },
      muboSnoozed2,
    ]);
    const changedFolder = changed.find((item) => item.type === "v2-project-folder");
    const changedShelfFolder = changed.find((item) => item.type === "v2-shelf-project-folder");
    if (
      changedFolder?.type !== "v2-project-folder" ||
      changedShelfFolder?.type !== "v2-shelf-project-folder"
    ) {
      throw new Error("missing changed folder items");
    }
    expect(threadListV2ListItemsAreEqual(firstFolder, changedFolder)).toBe(false);
    expect(threadListV2ListItemsAreEqual(firstShelfFolder, changedShelfFolder)).toBe(false);
  });
});

describe("Waiting On shelf", () => {
  it("places Waiting On between Working and Snoozed and hides them from pinned/active ordered sections", () => {
    const waitingOlder = makeThread({
      id: ThreadId.make("waiting-older"),
      title: "Waiting older",
      pinnedAt: "2026-06-01T10:00:00.000Z",
      settledOverride: "settled",
      waitingOnAt: "2026-06-01T11:00:00.000Z",
      waitingOnReason: "first check",
    });
    const waitingNewer = makeThread({
      id: ThreadId.make("waiting-newer"),
      title: "Waiting newer",
      waitingOnAt: "2026-06-01T12:00:00.000Z",
      waitingOnReason: "monitoring, no response yet",
    });
    const snoozedAndWaiting = makeThread({
      id: ThreadId.make("snoozed"),
      title: "Snoozed takes precedence",
      waitingOnAt: "2026-06-01T12:30:00.000Z",
      snoozedAt: "2026-06-01T12:35:00.000Z",
      snoozedUntil: "2026-06-03T09:00:00.000Z",
    });
    const active = makeThread({ id: ThreadId.make("active"), title: "Active" });
    const working = makeThread({
      id: ThreadId.make("working"),
      title: "Working",
      runtime: {
        status: "running",
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: NOW,
      },
    });
    const settled = makeThread({
      id: ThreadId.make("settled"),
      title: "Settled",
      settledOverride: "settled",
      settledAt: NOW,
    });
    const allThreads = [waitingOlder, waitingNewer, snoozedAndWaiting, active, working, settled];

    expect(
      getThreadListV2OrderedSection({
        threads: allThreads,
        section: "pinned",
        now: NOW,
      }).map((thread) => thread.id),
    ).toEqual([]);
    expect(
      getThreadListV2OrderedSection({
        threads: allThreads,
        section: "active",
        now: NOW,
      }).map((thread) => thread.id),
    ).toEqual(["active", "working"]);

    const layout = buildThreadListV2Items({
      threads: allThreads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      workingShelfExpanded: true,
      waitingOnShelfExpanded: true,
      snoozedShelfExpanded: true,
      settledShelfExpanded: true,
    });

    expect(layout.items.map((item) => item.thread.id)).toEqual([
      "active",
      "working",
      "waiting-newer",
      "waiting-older",
      "snoozed",
      "settled",
    ]);
    expect(layout.waitingOnCount).toBe(2);

    const listItems = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [],
      workingCount: layout.workingCount,
      workingShelfExpanded: true,
      workingShelfHeaderIndex: layout.workingShelfHeaderIndex,
      waitingOnCount: layout.waitingOnCount,
      waitingOnShelfExpanded: true,
      waitingOnShelfHeaderIndex: layout.waitingOnShelfHeaderIndex,
      snoozedCount: layout.snoozedCount,
      snoozedShelfExpanded: true,
      snoozedShelfHeaderIndex: layout.snoozedShelfHeaderIndex,
      settledCount: layout.settledCount,
      settledShelfExpanded: true,
      settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
    });
    expect(
      listItems.filter((item) => item.type.endsWith("-shelf")).map((item) => item.type),
    ).toEqual(["v2-working-shelf", "v2-waiting-on-shelf", "v2-snoozed-shelf", "v2-settled-shelf"]);

    const shelfItem = listItems.find((item) => item.type === "v2-waiting-on-shelf");
    expect(shelfItem).toBeDefined();
    expect(threadListV2ListItemsAreEqual(shelfItem!, { ...shelfItem! })).toBe(true);
    expect(threadListV2ListItemsAreEqual(shelfItem!, { ...shelfItem!, count: 99 })).toBe(false);

    const searchLayout = buildThreadListV2Items({
      threads: allThreads,
      environmentId: null,
      searchQuery: "Waiting newer",
      now: NOW,
    });
    expect(searchLayout.items[0]).toMatchObject({
      variant: "slim",
      waitingOn: true,
      snoozed: false,
    });
  });

  it("uses clear-waiting-on as the primary swipe action and clears Waiting On on drop to Active", () => {
    expect(
      resolveThreadListV2SwipeActions({
        variant: "slim",
        settlementSupported: true,
        snoozeSupported: true,
        snoozable: false,
        waitingOn: true,
      }),
    ).toEqual({ primary: "clear-waiting-on", secondary: null });

    const waiting = makeThread({
      id: ThreadId.make("waiting"),
      title: "Waiting",
      waitingOnAt: "2026-06-01T12:00:00.000Z",
    });
    expect(threadDropLifecycle(waiting, "active", NOW)).toEqual({
      pin: false,
      unpin: false,
      unsettle: false,
      unsnooze: false,
      clearWaitingOn: true,
    });
    expect(threadDropLifecycle(waiting, "pinned", NOW)).toEqual({
      pin: true,
      unpin: false,
      unsettle: false,
      unsnooze: false,
      clearWaitingOn: false,
    });
  });
});

describe("thread multi-select state and bulk action planning", () => {
  it("tracks enter, toggle, select-all, prune, remove, and exit transitions", () => {
    expect(IDLE_THREAD_SELECTION).toEqual({ active: false });
    expect(toggleThreadSelection(IDLE_THREAD_SELECTION, "env:a")).toBe(IDLE_THREAD_SELECTION);
    expect(toggleSelectAllThreads(IDLE_THREAD_SELECTION, ["env:a"])).toBe(IDLE_THREAD_SELECTION);

    const entered = enterThreadSelection("env:a");
    expect(entered.active).toBe(true);
    expect(entered.active ? [...entered.selectedKeys] : []).toEqual(["env:a"]);

    const added = toggleThreadSelection(entered, "env:b");
    expect(added.active ? [...added.selectedKeys].toSorted() : []).toEqual(["env:a", "env:b"]);
    expect(areAllVisibleThreadsSelected(added, ["env:a", "env:b"])).toBe(true);

    const deselected = toggleSelectAllThreads(added, ["env:a", "env:b"]);
    expect(deselected.active).toBe(true);
    expect(deselected.active ? deselected.selectedKeys.size : -1).toBe(0);

    const selectedAll = toggleSelectAllThreads(deselected, ["env:a", "env:b", "env:c"]);
    expect(selectedAll.active ? [...selectedAll.selectedKeys].toSorted() : []).toEqual([
      "env:a",
      "env:b",
      "env:c",
    ]);

    const pruned = pruneThreadSelection(selectedAll, new Set(["env:a", "env:c"]));
    expect(pruned.active ? [...pruned.selectedKeys].toSorted() : []).toEqual(["env:a", "env:c"]);

    // Pruning + deleting the last visible selected thread exits selection instead of leaving 0 visible selected rows.
    const removedWithHiddenLeftover = removeSelectedThreadKeys(
      selectedAll,
      new Set(["env:a", "env:c"]),
      new Set(["env:a", "env:c"]),
    );
    expect(removedWithHiddenLeftover).toEqual({ active: false });

    const deleting = beginThreadSelectionDelete(pruned);
    expect(deleting).toMatchObject({ active: true, phase: "deleting" });
    expect(toggleThreadSelection(deleting, "env:a")).toBe(deleting);
    expect(toggleSelectAllThreads(deleting, ["env:a", "env:c"])).toBe(deleting);

    const cancelled = finishThreadSelectionDelete(deleting, new Set(), new Set(["env:a", "env:c"]));
    expect(cancelled).toMatchObject({ active: true, phase: "selecting" });

    const partial = finishThreadSelectionDelete(
      beginThreadSelectionDelete(pruned),
      new Set(["env:a"]),
      new Set(["env:a", "env:c"]),
    );
    expect(
      partial.active && partial.phase === "selecting" ? [...partial.selectedKeys] : [],
    ).toEqual(["env:c"]);

    const finished = finishThreadSelectionDelete(
      beginThreadSelectionDelete(selectedAll),
      new Set(["env:a", "env:c"]),
      new Set(["env:a", "env:c"]),
    );
    expect(finished).toEqual({ active: false });

    const removed = removeSelectedThreadKeys(pruned, new Set(["env:a", "env:c"]));
    expect(removed).toEqual({ active: false });
    expect(exitThreadSelection()).toEqual({ active: false });
  });

  it("resolves eligible bulk targets and primary/secondary actions across mixed thread states", () => {
    const legacyEnv = EnvironmentId.make("legacy");
    const triageOnlyEnv = EnvironmentId.make("triage-only");
    const readOnlyEnv = EnvironmentId.make("read-only");
    const completedRun = {
      runId: RunId.make("run-done"),
      status: "completed" as const,
      requestedAt: "2026-06-01T23:50:00.000Z",
      startedAt: "2026-06-01T23:50:00.000Z",
      completedAt: "2026-06-01T23:55:00.000Z",
      assistantMessageId: null,
    };

    const active = makeThread({
      id: ThreadId.make("active"),
      title: "Active",
      latestRun: completedRun,
    });
    const settled2 = makeThread({
      id: ThreadId.make("settled"),
      title: "Settled",
      settledOverride: "settled",
      settledAt: "2026-06-01T23:59:00.000Z",
      latestRun: completedRun,
    });
    const snoozed = makeThread({
      id: ThreadId.make("snoozed"),
      title: "Snoozed",
      snoozedUntil: "2026-06-03T00:00:00.000Z",
    });
    const pinnedWorking = makeThread({
      id: ThreadId.make("pinned-working"),
      title: "Pinned working",
      pinnedAt: "2026-06-01T20:00:00.000Z",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-active"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: NOW,
      },
    });
    const queued = makeThread({
      id: ThreadId.make("queued"),
      title: "Queued",
      settledOverride: "settled",
      settledAt: "2026-06-01T23:59:00.000Z",
    });
    const triageOnly = makeThread({
      id: ThreadId.make("triage-only"),
      environmentId: triageOnlyEnv,
      title: "Triage only",
      latestRun: completedRun,
    });
    const readOnly = makeThread({
      id: ThreadId.make("read-only"),
      environmentId: readOnlyEnv,
      title: "Read only",
    });
    const legacy = makeThread({
      id: ThreadId.make("legacy"),
      environmentId: legacyEnv,
      title: "Legacy",
    });

    const supported = new Set([environmentId, triageOnlyEnv, readOnlyEnv]);
    const plan = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
      resolveBulkThreadActions({
        threads,
        now: NOW,
        settlementEnvironmentIds: supported,
        snoozeEnvironmentIds: supported,
        pinningEnvironmentIds: supported,
        titleRegenerationEnvironmentIds: supported,
        canOperateEnvironment: (id) => id === environmentId || id === legacyEnv,
        isTriageAllowed: (id) => id !== readOnlyEnv,
        queuedThreadKeys: new Set([threadSelectionKey(queued)]),
      });

    const allSettled = plan([settled2]);
    expect(allSettled.primaryAction).toBe("unsettle");
    expect(allSettled.secondaryAction).toBe("snooze");

    const allSnoozed = plan([snoozed]);
    expect(allSnoozed.primaryAction).toBe("settle");
    expect(allSnoozed.secondaryAction).toBe("unsnooze");

    const allLegacy = plan([legacy]);
    expect(allLegacy.primaryAction).toBe("archive");
    expect(allLegacy.settle).toEqual([]);
    expect(allLegacy.archive.map((thread) => thread.id)).toEqual(["legacy"]);

    const queuedOnly = plan([queued]);
    expect(queuedOnly.settle).toEqual([]);
    expect(queuedOnly.unsettle).toEqual([]);
    expect(queuedOnly.primaryAction).toBeNull();

    const mixed = plan([
      active,
      settled2,
      snoozed,
      pinnedWorking,
      queued,
      triageOnly,
      readOnly,
      legacy,
    ]);
    expect(mixed.primaryAction).toBe("settle");
    expect(mixed.secondaryAction).toBe("snooze");
    expect(mixed.settle.map((thread) => thread.id)).toEqual([
      "active",
      "snoozed",
      "pinned-working",
      "triage-only",
    ]);
    expect(mixed.unsettle.map((thread) => thread.id)).toEqual(["settled"]);
    expect(mixed.snooze.map((thread) => thread.id)).toEqual([
      "active",
      "settled",
      "snoozed",
      "pinned-working",
      "queued",
      "triage-only",
    ]);
    expect(mixed.unsnooze.map((thread) => thread.id)).toEqual(["snoozed"]);
    expect(mixed.pin.map((thread) => thread.id)).toEqual([
      "active",
      "settled",
      "snoozed",
      "queued",
    ]);
    expect(mixed.unpin.map((thread) => thread.id)).toEqual(["pinned-working"]);
    expect(mixed.archive.map((thread) => thread.id)).toEqual([
      "active",
      "settled",
      "snoozed",
      "queued",
      "legacy",
    ]);
    expect(mixed.markUnread.map((thread) => thread.id)).toEqual(["active", "settled"]);
    expect(mixed.delete.map((thread) => thread.id)).toEqual([
      "active",
      "settled",
      "snoozed",
      "pinned-working",
      "queued",
      "legacy",
    ]);
  });
});
