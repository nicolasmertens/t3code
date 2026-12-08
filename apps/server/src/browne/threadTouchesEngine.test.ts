// @effect-diagnostics globalDate:off - drives the plain async engine with a fake millisecond clock.
import { ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ThreadTouchesEngine,
  type LiveThreadCollisionContext,
  type ThreadTouchesStoreFile,
} from "./threadTouchesEngine.ts";

const START = Date.parse("2026-12-08T12:00:00.000Z");
const PROJECT_A = ProjectId.make("project-a");
const PROJECT_B = ProjectId.make("project-b");
const THREAD_1 = ThreadId.make("thread-1");
const THREAD_2 = ThreadId.make("thread-2");
const THREAD_3 = ThreadId.make("thread-3");

function makeHarness() {
  let nowMs = START;
  let saved: ThreadTouchesStoreFile | null = null;
  const engine = new ThreadTouchesEngine({
    persist: async (file) => {
      saved = structuredClone(file);
    },
    now: () => nowMs,
  });
  return {
    engine,
    saved: () => saved,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

function liveThread(overrides: Partial<LiveThreadCollisionContext>): LiveThreadCollisionContext {
  return {
    id: THREAD_1,
    projectId: PROJECT_A,
    title: "Thread 1",
    branch: "feat/one",
    worktreePath: "/wt/1",
    status: "running",
    isLive: true,
    ended: false,
    prNumbers: [],
    updatedAt: new Date(START).toISOString(),
    ...overrides,
  };
}

describe("ThreadTouchesEngine", () => {
  it("claims touches, detects declared_touch, linked_pr, and same_branch collisions, and scopes by project", async () => {
    const h = makeHarness();
    await h.engine.claim({
      threadId: THREAD_1,
      projectId: PROJECT_A,
      threadTitle: "Billing refactor",
      branch: "feat/billing",
      worktreePath: "/wt/billing",
      touches: ["./apps/server/src/browne/**", "PR #42"],
      note: "Updating billing handlers",
    });

    const liveThreads: LiveThreadCollisionContext[] = [
      liveThread({
        id: THREAD_1,
        title: "Billing refactor",
        branch: "feat/billing",
        prNumbers: [42],
      }),
      liveThread({
        id: THREAD_2,
        title: "Sidebar UI",
        branch: "feat/billing",
        prNumbers: [42],
      }),
      liveThread({
        id: THREAD_3,
        projectId: PROJECT_B,
        title: "Other repo",
        branch: "feat/billing",
        prNumbers: [42],
      }),
    ];

    const collisions = h.engine.computeCollisions({
      targetThreadId: THREAD_2,
      projectId: PROJECT_A,
      targetTouches: ["apps/server/src/browne/Service.ts", "#42"],
      targetBranch: "feat/billing",
      targetPrNumbers: [42],
      liveThreads,
    });

    expect(collisions.map((c) => [c.otherThreadId, c.reason, c.overlappingTouches])).toEqual([
      [THREAD_1, "declared_touch", ["apps/server/src/browne/**", "#42"]],
      [THREAD_1, "linked_pr", ["#42"]],
      [THREAD_1, "same_branch", ["feat/billing"]],
    ]);
    expect(collisions[0]?.otherNote).toBe("Updating billing handlers");
  });

  it("rejects empty touches and releases or prunes ended/idle claims", async () => {
    const h = makeHarness();
    await expect(
      h.engine.claim({
        threadId: THREAD_1,
        projectId: PROJECT_A,
        threadTitle: "Empty",
        branch: null,
        worktreePath: null,
        touches: ["  ", "/"],
      }),
    ).rejects.toThrow("touches");

    await h.engine.claim({
      threadId: THREAD_1,
      projectId: PROJECT_A,
      threadTitle: "Ended thread",
      branch: null,
      worktreePath: null,
      touches: ["src/a.ts"],
    });
    await h.engine.claim({
      threadId: THREAD_2,
      projectId: PROJECT_A,
      threadTitle: "Idle stale thread",
      branch: null,
      worktreePath: null,
      touches: ["src/b.ts"],
    });

    h.advance(25 * 3_600_000);
    const pruned = await h.engine.pruneEnded(
      new Map([
        [THREAD_1, liveThread({ id: THREAD_1, ended: true, isLive: false })],
        [THREAD_2, liveThread({ id: THREAD_2, ended: false, isLive: false })],
      ]),
    );
    expect(pruned).toBe(2);
    expect(h.engine.list()).toEqual([]);

    await h.engine.claim({
      threadId: THREAD_1,
      projectId: PROJECT_A,
      threadTitle: "Active",
      branch: null,
      worktreePath: null,
      touches: ["src/c.ts"],
    });
    expect(await h.engine.release(THREAD_1)).toBe(true);
    expect(await h.engine.release(THREAD_1)).toBe(false);
    expect(h.saved()?.claims).toEqual({});
  });
});
