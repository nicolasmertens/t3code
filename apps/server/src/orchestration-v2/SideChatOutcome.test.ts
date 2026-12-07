import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection: ModelSelection = { instanceId, model: "test-model" };

function makeTestAdapter(cwd: string) {
  return Effect.gen(function* () {
    const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
    const capabilities = {
      ...CodexProviderCapabilitiesV2,
      threads: {
        ...CodexProviderCapabilitiesV2.threads,
        canForkThread: false,
        canForkFromTurn: false,
      },
    };
    const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(capabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: (input) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          return {
            instanceId,
            driver,
            providerSessionId: input.providerSessionId,
            providerSession: {
              id: input.providerSessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready",
              cwd,
              model: modelSelection.model,
              capabilities,
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
            events: Stream.fromQueue(events),
            ensureThread: ({ threadId }) =>
              Effect.succeed({
                id: ProviderThreadId.make(`provider-thread:${threadId}`),
                driver,
                providerInstanceId: instanceId,
                providerSessionId: input.providerSessionId,
                appThreadId: threadId,
                ownerNodeId: null,
                nativeThreadRef: {
                  driver,
                  nativeId: `native-thread:${threadId}`,
                  strength: "strong",
                },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }),
            resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
            startTurn: (turn) =>
              Effect.gen(function* () {
                started.push(turn);
                yield* Queue.offer(events, {
                  type: "provider_turn.updated",
                  driver,
                  providerTurn: {
                    id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                    providerThreadId: turn.providerThread.id,
                    nodeId: turn.rootNodeId,
                    runAttemptId: turn.attemptId,
                    nativeTurnRef: {
                      driver,
                      nativeId: `native:${turn.attemptId}`,
                      strength: "strong",
                    },
                    ordinal: turn.providerTurnOrdinal,
                    status: "running",
                    startedAt: now,
                    completedAt: null,
                  },
                });
              }),
            steerTurn: () => Effect.void,
            interruptTurn: () => Effect.void,
            respondToRuntimeRequest: () => Effect.void,
            readThreadSnapshot: () => Effect.die("unused"),
            rollbackThread: () => Effect.die("unused"),
            forkThread: () => Effect.die("unused"),
          };
        }),
    };
    return { adapter, events, started };
  });
}

it.effect(
  "syncs parent outcomes only for reportOutcomeToParent side chats and delivers them once inline",
  () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("side-chat-outcome-sync");
      const { adapter, events, started } = yield* makeTestAdapter(cwd);

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped({ startImmediately: true }),
          );

        const parentThreadId = ThreadId.make("thread:outcome-parent");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:create-parent"),
          threadId: parentThreadId,
          projectId: ProjectId.make("project:side-chat-outcome"),
          title: "Parent conversation",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });

        const completeTurn = Effect.fn("completeTurn")(function* (
          threadId: ThreadId,
          turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
          outcome:
            | { readonly status: "completed"; readonly assistantText: string }
            | { readonly status: "failed"; readonly errorText: string },
        ) {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const providerTurn = projection.providerTurns.find(
            (candidate) => candidate.runAttemptId === turnInput.attemptId,
          )!;
          const now = yield* DateTime.now;
          const settled = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.threadId === threadId &&
              event.payload.id === turnInput.runId &&
              event.payload.status === outcome.status,
          );

          if (outcome.status === "completed") {
            const assistantDone = yield* watch(
              (event) =>
                event.type === "turn-item.updated" &&
                event.threadId === threadId &&
                event.payload.type === "assistant_message" &&
                event.payload.status === "completed",
            );
            yield* Queue.offer(events, {
              type: "turn_item.updated",
              driver,
              turnItem: {
                id: TurnItemId.make(`turn-item:assistant:${turnInput.attemptId}`),
                threadId,
                runId: turnInput.runId,
                nodeId: turnInput.rootNodeId,
                providerThreadId: providerTurn.providerThreadId,
                providerTurnId: providerTurn.id,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: NonNegativeInt.make(0),
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "assistant_message",
                messageId: MessageId.make(`message:assistant:${turnInput.attemptId}`),
                text: outcome.assistantText,
                streaming: false,
              },
            });
            yield* Fiber.join(assistantDone);
            yield* Queue.offer(events, {
              type: "provider_turn.updated",
              driver,
              providerTurn: { ...providerTurn, status: "completed", completedAt: now },
            });
            yield* Queue.offer(events, {
              type: "turn.terminal",
              driver,
              providerThreadId: providerTurn.providerThreadId,
              providerTurnId: providerTurn.id,
              runOrdinal: turnInput.runOrdinal,
              status: "completed",
              failure: null,
              threadDisposition: "reusable",
            });
          } else {
            const errorWritten = yield* watch(
              (event) =>
                event.type === "turn-item.updated" &&
                event.threadId === threadId &&
                event.payload.type === "error",
            );
            const failure = {
              class: "unknown" as const,
              message: outcome.errorText,
              code: null,
              retryable: false,
            };
            yield* Queue.offer(events, {
              type: "turn_item.updated",
              driver,
              turnItem: {
                id: TurnItemId.make(`turn-item:error:${turnInput.attemptId}`),
                threadId,
                runId: turnInput.runId,
                nodeId: turnInput.rootNodeId,
                providerThreadId: providerTurn.providerThreadId,
                providerTurnId: providerTurn.id,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: NonNegativeInt.make(0),
                status: "failed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "error",
                failure,
              },
            });
            yield* Fiber.join(errorWritten);
            yield* Queue.offer(events, {
              type: "provider_turn.updated",
              driver,
              providerTurn: { ...providerTurn, status: "failed", completedAt: now },
            });
            yield* Queue.offer(events, {
              type: "turn.terminal",
              driver,
              providerThreadId: providerTurn.providerThreadId,
              providerTurnId: providerTurn.id,
              runOrdinal: turnInput.runOrdinal,
              status: "failed",
              failure,
              failureItemOrdinal: PositiveInt.make(1),
              threadDisposition: "reusable",
            });
          }
          yield* Fiber.join(settled);
          yield* worker.drain();
        });

        const dispatchAndAwaitRunning = Effect.fn("dispatchAndAwaitRunning")(function* (
          threadId: ThreadId,
          commandId: string,
          messageId: string,
          text: string,
          freshContext?: boolean,
        ) {
          const running = yield* watch(
            (event) =>
              event.type === "provider-turn.updated" &&
              event.threadId === threadId &&
              event.payload.status === "running",
          );
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(commandId),
            threadId,
            messageId: MessageId.make(messageId),
            text,
            attachments: [],
            ...(freshContext === undefined ? {} : { freshContext }),
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(running);
          return started.at(-1)!;
        });

        // 1. Complete an initial parent run so forks have a stable baseline.
        const parentTurn1 = yield* dispatchAndAwaitRunning(
          parentThreadId,
          "cmd:parent-msg-1",
          "msg:parent-1",
          "Check status for Noel",
        );
        yield* completeTurn(parentThreadId, parentTurn1, {
          status: "completed",
          assistantText: "Should I send the status update to Noel?",
        });

        // 2. Fork a reporting side chat, a failed reporting side chat, an ordinary side chat, and a regular fork.
        const reportingOkId = ThreadId.make("thread:reporting-ok");
        const reportingFailId = ThreadId.make("thread:reporting-fail");
        const plainSideChatId = ThreadId.make("thread:plain-side-chat");
        const regularForkId = ThreadId.make("thread:regular-fork");

        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("cmd:fork-reporting-ok"),
          sourceThreadId: parentThreadId,
          targetThreadId: reportingOkId,
          sourcePoint: { type: "latest_stable" },
          title: "Send update to Noel",
          sideChat: true,
          reportOutcomeToParent: true,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("cmd:fork-reporting-fail"),
          sourceThreadId: parentThreadId,
          targetThreadId: reportingFailId,
          sourcePoint: { type: "latest_stable" },
          title: "Deploy preview",
          sideChat: true,
          reportOutcomeToParent: true,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("cmd:fork-plain-side-chat"),
          sourceThreadId: parentThreadId,
          targetThreadId: plainSideChatId,
          sourcePoint: { type: "latest_stable" },
          title: "Plain side chat",
          sideChat: true,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("cmd:fork-regular"),
          sourceThreadId: parentThreadId,
          targetThreadId: regularForkId,
          sourcePoint: { type: "run", runId: parentTurn1.runId },
          title: "Independent fork",
          createdBy: "user",
          creationSource: "web",
        });

        // 3. Start reportingOk and verify parent receives a live running system_notice before completion.
        const runningNoticeWatch = yield* watch(
          (event) =>
            event.type === "turn-item.updated" &&
            event.threadId === parentThreadId &&
            event.payload.type === "system_notice" &&
            event.payload.sideChatOutcome?.sideChatThreadId === reportingOkId &&
            event.payload.sideChatOutcome.status === "running",
        );
        const reportingOkTurn = yield* dispatchAndAwaitRunning(
          reportingOkId,
          "cmd:run-reporting-ok",
          "msg:reporting-ok",
          "Send the update to Noel",
        );
        yield* Fiber.join(runningNoticeWatch);

        const midParent = yield* orchestrator.getThreadProjection(parentThreadId);
        const midParentAssistant = midParent.turnItems.find(
          (item) => item.type === "assistant_message" && item.runId === parentTurn1.runId,
        );
        assert.isDefined(midParentAssistant);
        const runningNotice = midParent.turnItems.find(
          (item) =>
            item.id === `turn-item:side-chat-outcome:${reportingOkId}:${reportingOkTurn.runId}`,
        );
        assert.isDefined(runningNotice);
        if (runningNotice?.type === "system_notice" && midParentAssistant) {
          assert.equal(runningNotice.runId, parentTurn1.runId);
          assert.isAbove(runningNotice.ordinal, midParentAssistant.ordinal);
          assert.equal(runningNotice.status, "running");
          assert.deepEqual(runningNotice.sideChatOutcome, {
            sideChatThreadId: reportingOkId,
            sideChatRunId: reportingOkTurn.runId,
            actionLabel: "Send update to Noel",
            status: "running",
          });
          const midVisibleIds = midParent.visibleTurnItems.map((row) => row.item.id);
          assert.isAbove(
            midVisibleIds.indexOf(runningNotice.id),
            midVisibleIds.indexOf(midParentAssistant.id),
          );
          const midWindow = yield* orchestrator.getThreadSnapshotWindow(parentThreadId, {
            rowLimit: 77,
            userTurnLimit: 10,
          });
          const midWindowIds = midWindow.projection.visibleTurnItems.map((row) => row.item.id);
          assert.isAbove(
            midWindowIds.indexOf(runningNotice.id),
            midWindowIds.indexOf(midParentAssistant.id),
          );
        }

        // Complete reportingOk -> updates parent notice in-place and adds ready side_chat_outcome handoff.
        const okParentSynced = yield* watch(
          (event) =>
            event.type === "context-handoff.updated" &&
            event.threadId === parentThreadId &&
            event.payload.id ===
              `handoff:side-chat-outcome:${reportingOkId}:${reportingOkTurn.runId}`,
        );
        yield* completeTurn(reportingOkId, reportingOkTurn, {
          status: "completed",
          assistantText: "Sent the status update to Noel.",
        });
        yield* Fiber.join(okParentSynced);

        // Start & fail reportingFail -> records failed outcome on parent.
        const reportingFailTurn = yield* dispatchAndAwaitRunning(
          reportingFailId,
          "cmd:run-reporting-fail",
          "msg:reporting-fail",
          "Deploy preview environment",
        );
        const failParentSynced = yield* watch(
          (event) =>
            event.type === "context-handoff.updated" &&
            event.threadId === parentThreadId &&
            event.payload.id ===
              `handoff:side-chat-outcome:${reportingFailId}:${reportingFailTurn.runId}`,
        );
        yield* completeTurn(reportingFailId, reportingFailTurn, {
          status: "failed",
          errorText: "Deploy hook returned 503",
        });
        yield* Fiber.join(failParentSynced);

        // Run ordinary side chat and regular fork -> must NOT touch parent.
        const plainTurn = yield* dispatchAndAwaitRunning(
          plainSideChatId,
          "cmd:run-plain-side-chat",
          "msg:plain-side-chat",
          "Quick side question",
        );
        yield* completeTurn(plainSideChatId, plainTurn, {
          status: "completed",
          assistantText: "Plain answer",
        });
        const forkTurn = yield* dispatchAndAwaitRunning(
          regularForkId,
          "cmd:run-regular-fork",
          "msg:regular-fork",
          "Explore another branch",
        );
        yield* completeTurn(regularForkId, forkTurn, {
          status: "completed",
          assistantText: "Independent fork answer",
        });

        const parentAfterChildren = yield* orchestrator.getThreadProjection(parentThreadId);
        const afterParentAssistant = parentAfterChildren.turnItems.find(
          (item) => item.type === "assistant_message" && item.runId === parentTurn1.runId,
        );
        assert.isDefined(afterParentAssistant);
        const afterVisibleIds = parentAfterChildren.visibleTurnItems.map((row) => row.item.id);
        const afterWindow = yield* orchestrator.getThreadSnapshotWindow(parentThreadId, {
          rowLimit: 77,
          userTurnLimit: 10,
        });
        const afterWindowIds = afterWindow.projection.visibleTurnItems.map((row) => row.item.id);
        const notices = parentAfterChildren.turnItems.filter(
          (item) => item.type === "system_notice",
        );
        assert.lengthOf(notices, 2);

        const okNotice = notices.find(
          (item) =>
            item.type === "system_notice" &&
            item.sideChatOutcome?.sideChatThreadId === reportingOkId,
        );
        assert.isDefined(okNotice);
        if (
          okNotice?.type === "system_notice" &&
          runningNotice?.type === "system_notice" &&
          afterParentAssistant
        ) {
          assert.equal(okNotice.runId, parentTurn1.runId);
          assert.equal(okNotice.ordinal, runningNotice.ordinal);
          assert.deepEqual(okNotice.startedAt, runningNotice.startedAt);
          assert.equal(okNotice.status, "completed");
          assert.equal(okNotice.message, "Sent the status update to Noel.");
          assert.equal(okNotice.sideChatOutcome?.status, "completed");
          assert.isAbove(
            afterVisibleIds.indexOf(okNotice.id),
            afterVisibleIds.indexOf(afterParentAssistant.id),
          );
          assert.isAbove(
            afterWindowIds.indexOf(okNotice.id),
            afterWindowIds.indexOf(afterParentAssistant.id),
          );
        }

        const failNotice = notices.find(
          (item) =>
            item.type === "system_notice" &&
            item.sideChatOutcome?.sideChatThreadId === reportingFailId,
        );
        assert.isDefined(failNotice);
        if (failNotice?.type === "system_notice" && afterParentAssistant) {
          assert.equal(failNotice.runId, parentTurn1.runId);
          assert.equal(failNotice.status, "failed");
          assert.equal(failNotice.sideChatOutcome?.status, "failed");
          assert.include(failNotice.message, "Deploy hook returned 503");
          assert.isAbove(
            afterVisibleIds.indexOf(failNotice.id),
            afterVisibleIds.indexOf(afterParentAssistant.id),
          );
          assert.isAbove(
            afterWindowIds.indexOf(failNotice.id),
            afterWindowIds.indexOf(afterParentAssistant.id),
          );
        }

        const outcomeHandoffs = parentAfterChildren.contextHandoffs.filter(
          (handoff) => handoff.strategy === "side_chat_outcome",
        );
        assert.lengthOf(outcomeHandoffs, 2);
        assert.isTrue(
          outcomeHandoffs.every(
            (handoff) => handoff.status === "ready" && handoff.delivery === undefined,
          ),
        );
        assert.include(
          outcomeHandoffs[0]?.summaryText ?? "",
          `[completed] Send update to Noel (side chat ${reportingOkId}): Sent the status update to Noel.`,
        );
        assert.include(outcomeHandoffs[1]?.summaryText ?? "", `[failed] Deploy preview`);

        // 4. Next normal parent turn prepends <background_side_chat_outcomes> inline and marks handoffs delivered.
        const parentTurn2 = yield* dispatchAndAwaitRunning(
          parentThreadId,
          "cmd:parent-msg-2",
          "msg:parent-2",
          "What happened in the background?",
        );
        assert.include(parentTurn2.message.text, "<background_side_chat_outcomes>");
        assert.include(
          parentTurn2.message.text,
          "Completed background side chats launched from this thread since your last turn:",
        );
        assert.include(parentTurn2.message.text, "Sent the status update to Noel.");
        assert.include(parentTurn2.message.text, "Deploy hook returned 503");
        assert.include(parentTurn2.message.text, "</background_side_chat_outcomes>");
        assert.include(parentTurn2.message.text, "What happened in the background?");

        yield* completeTurn(parentThreadId, parentTurn2, {
          status: "completed",
          assistantText: "Got both updates.",
        });

        const parentAfterTurn2 = yield* orchestrator.getThreadProjection(parentThreadId);
        const deliveredHandoffs = parentAfterTurn2.contextHandoffs.filter(
          (handoff) => handoff.strategy === "side_chat_outcome",
        );
        assert.lengthOf(deliveredHandoffs, 2);
        assert.isTrue(deliveredHandoffs.every((handoff) => handoff.delivery?.status === "inline"));

        // 5. Subsequent parent turn does NOT repeat already-delivered side chat outcomes.
        const parentTurn3 = yield* dispatchAndAwaitRunning(
          parentThreadId,
          "cmd:parent-msg-3",
          "msg:parent-3",
          "Move on to the next task",
        );
        assert.notInclude(parentTurn3.message.text, "<background_side_chat_outcomes>");
        assert.equal(parentTurn3.message.text, "Move on to the next task");
        yield* completeTurn(parentThreadId, parentTurn3, {
          status: "completed",
          assistantText: "On it.",
        });
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: "side-chat-outcome-sync" },
            ProviderAdapterRegistry.layerSingle(adapter),
            { runEffectWorker: false },
          ),
        ),
      );
    }),
);

it.effect(
  "skips injecting pending side_chat_outcome handoffs and supersedes them on an unscheduled freshContext run",
  () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("side-chat-outcome-fresh-context");
      const { adapter, events, started } = yield* makeTestAdapter(cwd);

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped({ startImmediately: true }),
          );

        const parentThreadId = ThreadId.make("thread:fresh-parent");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:create-fresh-parent"),
          threadId: parentThreadId,
          projectId: ProjectId.make("project:side-chat-fresh"),
          title: "Fresh parent",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });

        const dispatchAndAwaitRunning = (
          threadId: ThreadId,
          commandId: string,
          messageId: string,
          text: string,
          freshContext?: boolean,
        ) =>
          Effect.gen(function* () {
            const running = yield* watch(
              (event) =>
                event.type === "provider-turn.updated" &&
                event.threadId === threadId &&
                event.payload.status === "running",
            );
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(commandId),
              threadId,
              messageId: MessageId.make(messageId),
              text,
              attachments: [],
              ...(freshContext === undefined ? {} : { freshContext }),
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            yield* worker.drain();
            yield* Fiber.join(running);
            return started.at(-1)!;
          });

        const completeSuccess = (
          threadId: ThreadId,
          turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
          assistantText: string,
        ) =>
          Effect.gen(function* () {
            const projection = yield* orchestrator.getThreadProjection(threadId);
            const providerTurn = projection.providerTurns.find(
              (candidate) => candidate.runAttemptId === turnInput.attemptId,
            )!;
            const now = yield* DateTime.now;
            const settled = yield* watch(
              (event) =>
                event.type === "run.updated" &&
                event.threadId === threadId &&
                event.payload.id === turnInput.runId &&
                event.payload.status === "completed",
            );
            const assistantDone = yield* watch(
              (event) =>
                event.type === "turn-item.updated" &&
                event.threadId === threadId &&
                event.payload.type === "assistant_message" &&
                event.payload.status === "completed",
            );
            yield* Queue.offer(events, {
              type: "turn_item.updated",
              driver,
              turnItem: {
                id: TurnItemId.make(`turn-item:assistant:${turnInput.attemptId}`),
                threadId,
                runId: turnInput.runId,
                nodeId: turnInput.rootNodeId,
                providerThreadId: providerTurn.providerThreadId,
                providerTurnId: providerTurn.id,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: NonNegativeInt.make(0),
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "assistant_message",
                messageId: MessageId.make(`message:assistant:${turnInput.attemptId}`),
                text: assistantText,
                streaming: false,
              },
            });
            yield* Fiber.join(assistantDone);
            yield* Queue.offer(events, {
              type: "provider_turn.updated",
              driver,
              providerTurn: { ...providerTurn, status: "completed", completedAt: now },
            });
            yield* Queue.offer(events, {
              type: "turn.terminal",
              driver,
              providerThreadId: providerTurn.providerThreadId,
              providerTurnId: providerTurn.id,
              runOrdinal: turnInput.runOrdinal,
              status: "completed",
              failure: null,
              threadDisposition: "reusable",
            });
            yield* Fiber.join(settled);
            yield* worker.drain();
          });

        const parentTurn1 = yield* dispatchAndAwaitRunning(
          parentThreadId,
          "cmd:fresh-parent-1",
          "msg:fresh-parent-1",
          "Initial parent prompt",
        );
        yield* completeSuccess(parentThreadId, parentTurn1, "Parent baseline");

        const sideChatId = ThreadId.make("thread:fresh-side-chat");
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("cmd:fork-fresh-side"),
          sourceThreadId: parentThreadId,
          targetThreadId: sideChatId,
          sourcePoint: { type: "latest_stable" },
          title: "Cleanup task",
          sideChat: true,
          reportOutcomeToParent: true,
          createdBy: "user",
          creationSource: "web",
        });

        const sideTurn = yield* dispatchAndAwaitRunning(
          sideChatId,
          "cmd:run-fresh-side",
          "msg:fresh-side",
          "Clean temp branches",
        );
        const freshParentSynced = yield* watch(
          (event) =>
            event.type === "context-handoff.updated" &&
            event.threadId === parentThreadId &&
            event.payload.id === `handoff:side-chat-outcome:${sideChatId}:${sideTurn.runId}`,
        );
        yield* completeSuccess(sideChatId, sideTurn, "Cleaned 2 temp branches.");
        yield* Fiber.join(freshParentSynced);

        // Unscheduled freshContext turn must start clean and supersede the pending side_chat_outcome handoff.
        const freshTurn = yield* dispatchAndAwaitRunning(
          parentThreadId,
          "cmd:parent-fresh-reset",
          "msg:parent-fresh-reset",
          "Start fresh topic",
          true,
        );
        assert.notInclude(freshTurn.message.text, "<background_side_chat_outcomes>");
        assert.equal(freshTurn.message.text, "Start fresh topic");

        const projectionAfterFresh = yield* orchestrator.getThreadProjection(parentThreadId);
        const retired = projectionAfterFresh.contextHandoffs.filter(
          (handoff) => handoff.strategy === "side_chat_outcome",
        );
        assert.lengthOf(retired, 1);
        assert.equal(retired[0]?.status, "superseded");
        assert.isUndefined(retired[0]?.delivery);

        yield* completeSuccess(parentThreadId, freshTurn, "Fresh session started.");
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: "side-chat-outcome-fresh-context" },
            ProviderAdapterRegistry.layerSingle(adapter),
            { runEffectWorker: false },
          ),
        ),
      );
    }),
);

it.effect(
  "preserves explicit action title, syncs immediately on starting, and deduplicates across restart continuations",
  () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("side-chat-outcome-restart-dedup");
      const { adapter, events, started } = yield* makeTestAdapter(cwd);

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped({ startImmediately: true }),
          );

        const dispatchTurn = Effect.fn("dispatchTurn")(function* (input: {
          readonly threadId: ThreadId;
          readonly commandId: string;
          readonly messageId: string;
          readonly text: string;
          readonly titleSeed?: string;
          readonly restartContinuationOfRunId?: OrchestrationV2DomainEvent extends never
            ? never
            : NonNullable<
                Extract<
                  Parameters<typeof orchestrator.dispatch>[0],
                  { readonly type: "message.dispatch" }
                >["restartContinuationOfRunId"]
              >;
          readonly createdBy?: "user" | "agent";
          readonly creationSource?: "web" | "server";
        }) {
          const running = yield* watch(
            (event) =>
              event.type === "provider-turn.updated" &&
              event.threadId === input.threadId &&
              event.payload.status === "running",
          );
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(input.commandId),
            threadId: input.threadId,
            messageId: MessageId.make(input.messageId),
            text: input.text,
            attachments: [],
            ...(input.titleSeed === undefined ? {} : { titleSeed: input.titleSeed }),
            ...(input.restartContinuationOfRunId === undefined
              ? {}
              : { restartContinuationOfRunId: input.restartContinuationOfRunId }),
            dispatchMode: { type: "start_immediately" },
            createdBy: input.createdBy ?? "user",
            creationSource: input.creationSource ?? "web",
          });
          yield* worker.drain();
          yield* Fiber.join(running);
          return started.at(-1)!;
        });

        const completeSuccess = Effect.fn("completeSuccess")(function* (
          threadId: ThreadId,
          turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
          assistantText: string,
        ) {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const providerTurn = projection.providerTurns.find(
            (candidate) => candidate.runAttemptId === turnInput.attemptId,
          )!;
          const now = yield* DateTime.now;
          const settled = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.threadId === threadId &&
              event.payload.id === turnInput.runId &&
              event.payload.status === "completed",
          );
          const assistantDone = yield* watch(
            (event) =>
              event.type === "turn-item.updated" &&
              event.threadId === threadId &&
              event.payload.type === "assistant_message" &&
              event.payload.status === "completed",
          );
          yield* Queue.offer(events, {
            type: "turn_item.updated",
            driver,
            turnItem: {
              id: TurnItemId.make(`turn-item:assistant:${turnInput.attemptId}`),
              threadId,
              runId: turnInput.runId,
              nodeId: turnInput.rootNodeId,
              providerThreadId: providerTurn.providerThreadId,
              providerTurnId: providerTurn.id,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: NonNegativeInt.make(0),
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "assistant_message",
              messageId: MessageId.make(`message:assistant:${turnInput.attemptId}`),
              text: assistantText,
              streaming: false,
            },
          });
          yield* Fiber.join(assistantDone);
          yield* Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: { ...providerTurn, status: "completed", completedAt: now },
          });
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: providerTurn.providerThreadId,
            providerTurnId: providerTurn.id,
            runOrdinal: turnInput.runOrdinal,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          });
          yield* Fiber.join(settled);
          yield* worker.drain();
        });

        const actionLabel = "Zet help@atait.com in CC en verstuur";
        const parentThreadId = ThreadId.make("thread:pill-regression-parent");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:create-pill-parent"),
          threadId: parentThreadId,
          projectId: ProjectId.make("project:side-chat-pill"),
          title: "Email Thierry",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });

        const parentTurn1 = yield* dispatchTurn({
          threadId: parentThreadId,
          commandId: "cmd:pill-parent-msg-1",
          messageId: "msg:pill-parent-1",
          text: "Prepare draft for Thierry",
        });
        yield* completeSuccess(parentThreadId, parentTurn1, "Draft ready. Choose an action below.");

        const sideChatId = ThreadId.make("thread:pill-regression-side");
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("cmd:fork-pill-side"),
          sourceThreadId: parentThreadId,
          targetThreadId: sideChatId,
          sourcePoint: { type: "latest_stable" },
          title: actionLabel,
          sideChat: true,
          reportOutcomeToParent: true,
          createdBy: "user",
          creationSource: "web",
        });

        // Watch for parent running notice BEFORE dispatching or draining EffectWorker.
        const runningNoticeWatch = yield* watch(
          (event) =>
            event.type === "turn-item.updated" &&
            event.threadId === parentThreadId &&
            event.payload.type === "system_notice" &&
            event.payload.sideChatOutcome?.sideChatThreadId === sideChatId &&
            event.payload.sideChatOutcome.status === "running",
        );
        const turn1RunningWatch = yield* watch(
          (event) =>
            event.type === "provider-turn.updated" &&
            event.threadId === sideChatId &&
            event.payload.status === "running",
        );

        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("cmd:side-pill-msg-1"),
          threadId: sideChatId,
          messageId: MessageId.make("msg:side-pill-1"),
          text: "Zet help@atait.com in CC op de draft aan Thierry en verstuur.",
          attachments: [],
          titleSeed: actionLabel,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });

        // 1. Sync runs immediately on run.created (status: "starting") before worker.drain() boots provider.
        yield* Fiber.join(runningNoticeWatch);
        assert.lengthOf(started, 1);

        const childBeforeDrain = yield* orchestrator.getThreadProjection(sideChatId);
        assert.equal(childBeforeDrain.thread.title, actionLabel);
        assert.isNull(childBeforeDrain.thread.titleRegeneration);
        const run1 = childBeforeDrain.runs[0]!;
        assert.equal(run1.status, "starting");

        const parentWhileStarting = yield* orchestrator.getThreadProjection(parentThreadId);
        const parentAssistant = parentWhileStarting.turnItems.find(
          (item) => item.type === "assistant_message" && item.runId === parentTurn1.runId,
        )!;
        const startingNotice = parentWhileStarting.turnItems.find(
          (item) => item.id === `turn-item:side-chat-outcome:${sideChatId}:${run1.id}`,
        );
        assert.isDefined(startingNotice);
        if (startingNotice?.type === "system_notice") {
          assert.equal(startingNotice.status, "running");
          assert.equal(startingNotice.runId, parentTurn1.runId);
          assert.isAbove(startingNotice.ordinal, parentAssistant.ordinal);
          assert.deepEqual(startingNotice.sideChatOutcome, {
            sideChatThreadId: sideChatId,
            sideChatRunId: run1.id,
            actionLabel,
            status: "running",
          });
        }
        const originalRunningOrdinal = startingNotice!.ordinal;

        // Finish draining Run 1 start.
        yield* worker.drain();
        yield* Fiber.join(turn1RunningWatch);
        const sideWhileRunning = yield* orchestrator.getThreadProjection(sideChatId);
        const liveRun1 = sideWhileRunning.runs.find((run) => run.id === run1.id)!;
        assert.equal(liveRun1.status, "running");

        // 2. Simulate server restart cut on Run 1 with restart-continuation effect, then continue with Run 2.
        const cutNow = yield* DateTime.now;
        const cutCommandId = CommandId.make("command:runtime-reconcile:side-chat-restart");
        yield* eventSink.writeWithEffects({
          commandId: cutCommandId,
          events: [
            {
              id: EventId.make("event:side-chat-restart-cut"),
              type: "run.updated",
              threadId: sideChatId,
              runId: liveRun1.id,
              providerInstanceId: liveRun1.providerInstanceId,
              occurredAt: cutNow,
              payload: {
                ...liveRun1,
                status: "cancelled",
                queuePosition: null,
                completedAt: cutNow,
              },
            },
          ],
          effects: [
            {
              id: `effect:restart-continuation:${liveRun1.id}`,
              commandId: cutCommandId,
              threadId: sideChatId,
              request: { type: "provider-runtime.continue", sourceRunId: liveRun1.id },
            },
          ],
        });

        // Parent notice must still be running (not prematurely finalized as cancelled).
        const parentMidRestart = yield* orchestrator.getThreadProjection(parentThreadId);
        const midRestartNotices = parentMidRestart.turnItems.filter(
          (item) => item.type === "system_notice",
        );
        assert.lengthOf(midRestartNotices, 1);
        assert.equal(midRestartNotices[0]?.status, "running");

        const turn2 = yield* dispatchTurn({
          threadId: sideChatId,
          commandId: "cmd:side-pill-continuation-2",
          messageId: "msg:side-pill-continuation-2",
          text: "Continue after server restart.",
          restartContinuationOfRunId: liveRun1.id,
          createdBy: "agent",
          creationSource: "server",
        });

        const completedHandoffWatch = yield* watch(
          (event) =>
            event.type === "context-handoff.updated" &&
            event.threadId === parentThreadId &&
            event.payload.id === `handoff:side-chat-outcome:${sideChatId}:${run1.id}`,
        );
        yield* completeSuccess(sideChatId, turn2, "Sent after restart.");
        yield* Fiber.join(completedHandoffWatch);

        const parentFinal = yield* orchestrator.getThreadProjection(parentThreadId);
        const finalNotices = parentFinal.turnItems.filter((item) => item.type === "system_notice");
        assert.lengthOf(finalNotices, 1);
        const finalNotice = finalNotices[0]!;
        assert.equal(finalNotice.id, `turn-item:side-chat-outcome:${sideChatId}:${run1.id}`);
        if (finalNotice.type === "system_notice") {
          assert.equal(finalNotice.status, "completed");
          assert.equal(finalNotice.message, "Sent after restart.");
          assert.equal(finalNotice.runId, parentTurn1.runId);
          assert.equal(finalNotice.ordinal, originalRunningOrdinal);
          assert.deepEqual(finalNotice.sideChatOutcome, {
            sideChatThreadId: sideChatId,
            sideChatRunId: turn2.runId,
            actionLabel,
            status: "completed",
          });
        }

        const finalHandoffs = parentFinal.contextHandoffs.filter(
          (handoff) => handoff.strategy === "side_chat_outcome",
        );
        assert.lengthOf(finalHandoffs, 1);
        assert.equal(finalHandoffs[0]?.id, `handoff:side-chat-outcome:${sideChatId}:${run1.id}`);
        assert.include(finalHandoffs[0]?.summaryText ?? "", "Sent after restart.");
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: "side-chat-outcome-restart-dedup" },
            ProviderAdapterRegistry.layerSingle(adapter),
            { runEffectWorker: false },
          ),
        ),
      );
    }),
);
