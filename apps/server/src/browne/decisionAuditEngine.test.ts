// @effect-diagnostics globalDate:off - drives the plain async engine with a fake millisecond clock.
import { DecisionId, ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { DecisionAuditEngine, type DecisionAuditStoreFile } from "./decisionAuditEngine.ts";

const START = Date.parse("2026-12-08T12:00:00.000Z");

function makeHarness() {
  let nowMs = START;
  let seq = 0;
  let saved: DecisionAuditStoreFile | null = null;
  const engine = new DecisionAuditEngine({
    persist: async (file) => {
      saved = structuredClone(file);
    },
    now: () => nowMs,
    newId: () => DecisionId.make(`dec-${++seq}`),
  });
  return {
    engine,
    saved: () => saved,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

describe("DecisionAuditEngine", () => {
  it("records decisions, deduplicates by requestId, and filters by project, thread, since, and q", async () => {
    const h = makeHarness();
    const requestId = RuntimeRequestId.make("req-1");
    const projectA = ProjectId.make("project-a");
    const projectB = ProjectId.make("project-b");
    const thread1 = ThreadId.make("thread-1");
    const thread2 = ThreadId.make("thread-2");

    const first = await h.engine.record({
      threadId: thread1,
      projectId: projectA,
      threadTitle: "Deploy pipeline",
      branch: "feat/deploy",
      requestId,
      source: "user_input",
      summary: "Deploy: Ship to staging",
      entries: [
        {
          questionId: "q1",
          header: "Deploy",
          question: "Ship to staging first?",
          options: ["Ship to staging", "Hold"],
          recommended: "Ship to staging",
          answer: "Ship to staging",
        },
      ],
      decidedBy: "user",
    });

    const duplicate = await h.engine.record({
      threadId: thread1,
      projectId: projectA,
      threadTitle: "Deploy pipeline",
      branch: "feat/deploy",
      requestId,
      source: "user_input",
      summary: "Should be deduplicated",
      entries: [],
      decidedBy: "user",
    });
    expect(duplicate.id).toBe(first.id);

    h.advance(60_000);
    await h.engine.record({
      threadId: thread2,
      projectId: projectB,
      threadTitle: "Billing currency",
      branch: null,
      requestId: null,
      source: "recorded",
      summary: "Default to EUR invoices",
      entries: [],
      decidedBy: "user",
    });

    expect(h.engine.list({ projectId: projectA })).toHaveLength(1);
    expect(h.engine.list({ threadId: thread2 })).toHaveLength(1);
    expect(h.engine.list({ q: "eur" })).toHaveLength(1);
    expect(h.engine.list({ since: new Date(START + 30_000).toISOString() })).toHaveLength(1);
    expect(h.saved()?.decisions).toHaveLength(2);
  });

  it("caps stored records at 1000", async () => {
    const h = makeHarness();
    const projectId = ProjectId.make("project-a");
    const threadId = ThreadId.make("thread-1");
    for (let i = 0; i < 1005; i += 1) {
      h.advance(1000);
      await h.engine.record({
        threadId,
        projectId,
        threadTitle: "Loop",
        branch: null,
        requestId: null,
        source: "recorded",
        summary: `Decision ${i}`,
        entries: [],
        decidedBy: "user",
      });
    }
    expect(h.saved()?.decisions).toHaveLength(1000);
    expect(h.engine.list({ limit: 5 })).toHaveLength(5);
    expect(h.engine.list({ limit: 1 })[0]?.summary).toBe("Decision 1004");
  });
});
