// @effect-diagnostics globalDate:off - drives the plain async engine with a fake millisecond clock.
import { HumanTaskId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { HumanTasksEngine, type HumanTasksStoreFile } from "./humanTasksEngine.ts";

const START = Date.parse("2026-12-08T12:00:00.000Z");

function makeHarness() {
  let nowMs = START;
  let seq = 0;
  let saved: HumanTasksStoreFile | null = null;
  const engine = new HumanTasksEngine({
    persist: async (file) => {
      saved = structuredClone(file);
    },
    now: () => nowMs,
    newId: () => HumanTaskId.make(`task-${++seq}`),
  });
  return {
    engine,
    saved: () => saved,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

describe("HumanTasksEngine", () => {
  it("validates actionUrl strictly and creates/completes/reopens/dismisses tasks", async () => {
    const h = makeHarness();
    await expect(
      h.engine.create({
        title: "Bad link",
        actionUrl: "javascript:alert(1)",
        createdBy: "agent",
      }),
    ).rejects.toThrow("http or https");

    const task = await h.engine.create({
      title: "Sign Stripe tax form",
      details: "Click Continue on the W-8BEN page",
      actionUrl: "https://dashboard.stripe.com/settings/tax",
      threadId: ThreadId.make("thread-1"),
      threadTitle: "Stripe setup",
      projectId: ProjectId.make("project-1"),
      createdBy: "agent",
    });

    expect(h.engine.list({ status: "open" })).toHaveLength(1);
    const completed = await h.engine.complete({
      taskId: task.id,
      note: "Signed and submitted",
      wakeStatus: "sent",
    });
    expect(completed.status).toBe("completed");
    expect(completed.completionNote).toBe("Signed and submitted");
    expect(h.engine.list({ status: "open" })).toHaveLength(0);
    expect(h.engine.list({ status: "all" })).toHaveLength(1);

    const reopened = await h.engine.reopen(task.id);
    expect(reopened.status).toBe("open");
    expect(reopened.completedAt).toBeNull();

    const dismissed = await h.engine.dismiss(task.id);
    expect(dismissed.status).toBe("dismissed");
    expect(h.saved()?.tasks[task.id]?.status).toBe("dismissed");
  });

  it("caps closed task retention at 200 while preserving all open tasks", async () => {
    const h = makeHarness();
    const open = await h.engine.create({ title: "Stay open", createdBy: "user" });
    for (let i = 0; i < 205; i += 1) {
      h.advance(1000);
      const t = await h.engine.create({ title: `Closed ${i}`, createdBy: "agent" });
      await h.engine.complete({ taskId: t.id });
    }
    expect(h.engine.list({ status: "open" }).map((t) => t.id)).toEqual([open.id]);
    expect(h.engine.list({ status: "completed" })).toHaveLength(200);
  });
});
