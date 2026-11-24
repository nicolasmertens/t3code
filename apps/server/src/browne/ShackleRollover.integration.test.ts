import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { deliverContextHandoffs } from "../orchestration-v2/ContextHandoffDelivery.ts";
import * as ContextHandoffService from "../orchestration-v2/ContextHandoffService.ts";
import { evaluateAndPrepareShackleRollover } from "./ShackleRolloverHook.ts";

const layerTest = ContextHandoffService.layer.pipe(Layer.provide(IdAllocator.layer));
const now = DateTime.makeUnsafe("2026-11-24T21:00:00.000Z");
const threadId = ThreadId.make("thread:shackle-integration");
const providerInstanceId = ProviderInstanceId.make("antigravity_max_antigravity");

function makeFixture(input: {
  readonly usedTokens: number;
  readonly autoShackleDisabled?: boolean;
  readonly priorShackles?: ReadonlyArray<OrchestrationV2ContextHandoff>;
}) {
  const pt1 = ProviderThreadId.make("pt-shackle-1");
  const pt2 = ProviderThreadId.make("pt-shackle-2");
  const run1Id = RunId.make("run:thread:shackle:ordinal:1");
  const run2Id = RunId.make("run:thread:shackle:ordinal:2");
  const node1 = NodeId.make("node-1");

  const activeProviderThread: OrchestrationV2ProviderThread = {
    id: pt1,
    driver: ProviderDriverKind.make("antigravity"),
    providerInstanceId,
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: {
      driver: ProviderDriverKind.make("antigravity"),
      strength: "strong",
      nativeId: "native:shackle-1",
    },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    contextUsage: {
      usedTokens: input.usedTokens,
      maxTokens: 200_000,
    },
    createdAt: now,
    updatedAt: now,
  };

  const runs: Array<OrchestrationV2Run> = [
    {
      id: run1Id,
      threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gemini-4-neon" },
      providerThreadId: pt1,
      userMessageId: MessageId.make("msg-1"),
      rootNodeId: node1,
      activeAttemptId: null,
      status: "completed",
      queuePosition: null,
      requestedAt: now,
      startedAt: now,
      completedAt: now,
      checkpointId: null,
      contextHandoffId: null,
    },
  ];

  const items: Array<OrchestrationV2TurnItem> = [
    {
      id: TurnItemId.make("item-1"),
      threadId,
      runId: run1Id,
      nodeId: node1,
      providerThreadId: pt1,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "user_message",
      messageId: MessageId.make("msg-1"),
      createdBy: "user",
      creationSource: "web",
      inputIntent: "turn_start",
      text: "Refactor invoice parser and avoid raw mega-thread context.",
      attachments: [],
    },
    {
      id: TurnItemId.make("item-2"),
      threadId,
      runId: run1Id,
      nodeId: node1,
      providerThreadId: pt1,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "failed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "command_execution",
      input: "vp test run invoice.test.ts",
      exitCode: 1,
      output: "Missing currency normalization",
      outputIndicatesFailure: true,
    },
    {
      id: TurnItemId.make("item-3"),
      threadId,
      runId: run1Id,
      nodeId: node1,
      providerThreadId: pt1,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 3,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "assistant_message",
      messageId: MessageId.make("msg-2"),
      streaming: false,
      text: "Locked decision: normalize EUR comma decimals before deterministic sum.",
    },
  ];

  const projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "turnItems" | "contextHandoffs" | "contextTransfers"
  > = {
    thread: {
      id: threadId,
      projectId: ProjectId.make("proj-1"),
      title: "Shackle Thread",
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gemini-4-neon" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: "/repo/browne-lab",
      activeProviderThreadId: pt1,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
      ...(input.autoShackleDisabled === undefined
        ? {}
        : { autoShackleDisabled: input.autoShackleDisabled }),
    },
    runs,
    turnItems: items,
    contextHandoffs: [...(input.priorShackles ?? [])],
    contextTransfers: [],
  };

  return { projection, activeProviderThread, pt2, run2Id, items };
}

it.layer(layerTest)("ShackleRolloverHook integration", (it) => {
  it.effect("returns null below watermark and when autoShackleDisabled is true", () =>
    Effect.gen(function* () {
      const handoffService = yield* ContextHandoffService.ContextHandoffServiceV2;
      const below = makeFixture({ usedTokens: 90_000 });
      const resBelow = yield* evaluateAndPrepareShackleRollover({
        projection: below.projection,
        activeProviderThread: below.activeProviderThread,
        nextProviderThreadId: below.pt2,
        targetRunId: below.run2Id,
        providerInstanceId,
        hasBlockingBackgroundWork: false,
        enabledOverride: true,
        now,
        contextHandoffService: handoffService,
        readHandoffItems: () => Effect.succeed(below.items),
        collectGit: (cwd) =>
          Effect.succeed({
            isGitRepo: true,
            cwd,
            branch: "feat/browne-engine",
            headSha: "deadbeef",
            dirtyFiles: [],
            recentCommits: [],
          }),
      });
      assert.isNull(resBelow);

      const optedOut = makeFixture({ usedTokens: 195_000, autoShackleDisabled: true });
      const resOptedOut = yield* evaluateAndPrepareShackleRollover({
        projection: optedOut.projection,
        activeProviderThread: optedOut.activeProviderThread,
        nextProviderThreadId: optedOut.pt2,
        targetRunId: optedOut.run2Id,
        providerInstanceId,
        hasBlockingBackgroundWork: false,
        enabledOverride: true,
        now,
        contextHandoffService: handoffService,
        readHandoffItems: () => Effect.succeed(optedOut.items),
      });
      assert.isNull(resOptedOut);
    }),
  );

  it.effect(
    "rolls over at soft watermark, compiles conclusion, and delivers cleanly without raw item bloat",
    () =>
      Effect.gen(function* () {
        const handoffService = yield* ContextHandoffService.ContextHandoffServiceV2;
        const fixture = makeFixture({ usedTokens: 162_000 });

        const prepared = yield* evaluateAndPrepareShackleRollover({
          projection: fixture.projection,
          activeProviderThread: fixture.activeProviderThread,
          nextProviderThreadId: fixture.pt2,
          targetRunId: fixture.run2Id,
          providerInstanceId,
          hasBlockingBackgroundWork: false,
          enabledOverride: true,
          now,
          contextHandoffService: handoffService,
          readHandoffItems: () => Effect.succeed(fixture.items),
          collectGit: (cwd) =>
            Effect.succeed({
              isGitRepo: true,
              cwd,
              branch: "feat/browne-engine",
              headSha: "1234abcd",
              dirtyFiles: ["M src/invoice.ts"],
              recentCommits: ["1234abcd fix(invoice): parse EUR"],
            }),
        });

        assert.isNotNull(prepared);
        assert.equal(prepared!.handoff.strategy, "shackle_conclusion");
        assert.equal(prepared!.shackleIndex, 2);
        assert.isUndefined(prepared!.handoff.history);
        assert.include(prepared!.handoff.summaryText, "# Shackle Link #2");
        assert.include(prepared!.handoff.summaryText, "feat/browne-engine");
        assert.include(prepared!.handoff.summaryText, "Missing currency normalization");
        assert.include(prepared!.handoff.summaryText, "normalize EUR comma decimals");

        const persisted: Array<OrchestrationV2ContextHandoff> = [];
        const delivered = yield* deliverContextHandoffs({
          handoffs: [prepared!.handoff],
          providerThread: {
            ...fixture.activeProviderThread,
            id: fixture.pt2,
            nativeThreadRef: null,
          },
          budget: 16_000,
          alreadyDeliveredItemIds: new Set(),
          persist: (handoff) =>
            Effect.sync(() => {
              persisted.push(handoff);
            }),
        });

        assert.include(delivered.context, "Shackle link context (automatic fresh session");
        assert.include(delivered.context, "normalize EUR comma decimals");
        assert.notInclude(delivered.context, "[Historical user;");
        assert.equal(persisted.length, 1);

        // Verify chained hop #2 -> #3 preserves prior locked decisions and dead ends.
        const hop2Fixture = makeFixture({
          usedTokens: 191_000,
          priorShackles: [prepared!.handoff],
        });
        const hop3 = yield* evaluateAndPrepareShackleRollover({
          projection: hop2Fixture.projection,
          activeProviderThread: hop2Fixture.activeProviderThread,
          nextProviderThreadId: ProviderThreadId.make("pt-shackle-3"),
          targetRunId: RunId.make("run:thread:shackle:ordinal:3"),
          providerInstanceId,
          hasBlockingBackgroundWork: false,
          enabledOverride: true,
          now,
          contextHandoffService: handoffService,
          readHandoffItems: () => Effect.succeed([]),
          collectGit: (cwd) =>
            Effect.succeed({
              isGitRepo: true,
              cwd,
              branch: "feat/browne-engine",
              headSha: "1234abcd",
              dirtyFiles: [],
              recentCommits: [],
            }),
        });
        assert.isNotNull(hop3);
        assert.equal(hop3!.shackleIndex, 3);
        assert.include(hop3!.handoff.summaryText, "normalize EUR comma decimals");
        assert.include(hop3!.handoff.summaryText, "Missing currency normalization");
      }),
  );
});
