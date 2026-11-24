import { describe, expect, it } from "vite-plus/test";
import {
  NodeId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  MessageId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { compileDeterministicShackleConclusion } from "./conclusion.ts";

const now = DateTime.makeUnsafe("2026-11-24T20:00:00.000Z");
const threadId = ThreadId.make("thread-shackle-1");
const runId = RunId.make("run:thread:thread-shackle-1:ordinal:1");
const nodeId = NodeId.make("node-1");
const providerThreadId = ProviderThreadId.make("pt-1");

function baseFields(ordinal: number) {
  return {
    id: TurnItemId.make(`item-${ordinal}`),
    threadId,
    runId,
    nodeId,
    providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
  };
}

describe("compileDeterministicShackleConclusion", () => {
  it("distills decisions, workspace ground truth, dead ends, and archive pointer under budget", () => {
    const items: Array<OrchestrationV2TurnItem> = [
      {
        ...baseFields(1),
        type: "user_message",
        messageId: MessageId.make("m-1"),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Build automatic shackle rollover without breaking KV cache.",
        attachments: [],
      },
      {
        ...baseFields(2),
        type: "command_execution",
        input: "vp test run packages/browne-core",
        exitCode: 1,
        output: "TypeError: missing .ts extension",
        outputIndicatesFailure: true,
        status: "failed",
      },
      {
        ...baseFields(3),
        type: "file_change",
        fileName: "packages/browne-shackles/src/watermark.ts",
      },
      {
        ...baseFields(4),
        type: "assistant_message",
        messageId: MessageId.make("m-2"),
        streaming: false,
        text: "Decided: Keep Block 0 byte-identical and append Shackle Conclusion after static prefix. Fixed missing .ts extension and tests pass.",
      },
    ];

    const compiled = compileDeterministicShackleConclusion({
      threadId,
      shackleIndex: 2,
      coveredRunOrdinals: { from: 1, to: 14 },
      items,
      gitGroundTruth: {
        isGitRepo: true,
        cwd: "/repo/browne-lab",
        branch: "feat/browne-engine",
        headSha: "abc1234",
        dirtyFiles: ["M packages/browne-shackles/src/watermark.ts"],
        recentCommits: ["abc1234 feat: add browne-core"],
      },
      maxTokens: 2_500,
    });

    expect(compiled.estimatedTokens).toBeLessThanOrEqual(2_500);
    expect(compiled.stats).toEqual({
      userTurns: 1,
      assistantTurns: 1,
      filesTouched: 1,
      commandsRun: 1,
      failedCommands: 1,
    });
    expect(compiled.text).toContain("# Shackle Link #2");
    expect(compiled.text).toContain("feat/browne-engine");
    expect(compiled.text).toContain("abc1234");
    expect(compiled.text).toContain("Command failed (exit 1)");
    expect(compiled.text).toContain("runs 1-14");
    expect(compiled.text).toContain("t3_thread_read");
  });

  it("carries forward locked decisions and dead ends across chained hops within strict token cap", () => {
    const hop1 = compileDeterministicShackleConclusion({
      threadId,
      shackleIndex: 2,
      coveredRunOrdinals: { from: 1, to: 10 },
      items: [
        {
          ...baseFields(1),
          type: "user_message",
          messageId: MessageId.make("m-10"),
          createdBy: "user",
          creationSource: "web",
          inputIntent: "turn_start",
          text: "Migrate Odoo VAT connector.",
          attachments: [],
        },
        {
          ...baseFields(2),
          type: "command_execution",
          input: "pytest test_odoo.py",
          exitCode: 2,
          output: "odoo-ro role lacks write permission",
          status: "failed",
        },
        {
          ...baseFields(3),
          type: "assistant_message",
          messageId: MessageId.make("m-11"),
          streaming: false,
          text: "Locked constraint: Never mutate prod Odoo directly; use dry-run validator first.",
        },
      ],
      maxTokens: 600,
    });

    const hop2 = compileDeterministicShackleConclusion({
      threadId,
      shackleIndex: 3,
      coveredRunOrdinals: { from: 11, to: 20 },
      priorConclusionText: hop1.text,
      items: [
        {
          ...baseFields(4),
          type: "user_message",
          messageId: MessageId.make("m-12"),
          createdBy: "user",
          creationSource: "web",
          inputIntent: "turn_start",
          text: "Finish dry-run export formatting.",
          attachments: [],
        },
        ...Array.from({ length: 20 }, (_, i) => ({
          ...baseFields(5 + i),
          type: "file_change" as const,
          fileName: `src/odoo/module_${i}_with_long_file_path_for_budget_pressure_check.ts`,
        })),
      ],
      maxTokens: 450,
    });

    expect(hop2.estimatedTokens).toBeLessThanOrEqual(450);
    expect(hop2.text).toContain("Migrate Odoo VAT connector");
    expect(hop2.text).toContain("Never mutate prod Odoo directly");
    expect(hop2.text).toContain("odoo-ro role lacks write permission");
  });
});
