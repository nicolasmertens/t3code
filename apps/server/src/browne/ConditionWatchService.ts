// @effect-diagnostics nodeBuiltinImport:off globalDate:off - the watch engine is plain async code with a millisecond clock.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  CommandId,
  type ConditionWatchCreateInput,
  type ConditionWatchListResult,
  type ConditionWatchResult,
  type ConditionWatchThreadInput,
  MessageId,
  type OrchestrationV2DomainEvent,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import {
  type ConditionWatchAutopilotTrigger,
  ConditionWatchEngine,
  type ConditionWatchStoreFile,
  type StoredWatch,
} from "./conditionWatchEngine.ts";
import {
  FRONTIER_JUDGE_MODEL,
  STANDARD_JUDGE_MODEL,
  deriveMatchHints,
  fetchSignals,
  judgeSignal,
} from "./conditionWatchIo.ts";

const TICK_INTERVAL = Duration.minutes(5);

export class ConditionWatchError extends Schema.TaggedError<ConditionWatchError>()(
  "ConditionWatchError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface ConditionWatchServiceShape {
  readonly create: (
    input: ConditionWatchCreateInput,
  ) => Effect.Effect<ConditionWatchResult, ConditionWatchError>;
  readonly cancel: (input: ConditionWatchThreadInput) => Effect.Effect<ConditionWatchResult>;
  readonly get: (input: ConditionWatchThreadInput) => Effect.Effect<ConditionWatchResult>;
  readonly list: Effect.Effect<ConditionWatchListResult>;
}

const THREAD_ENDING_EVENTS = new Set(["thread.archived", "thread.deleted", "thread.settled"]);

function judgeModel(watch: StoredWatch): string {
  return watch.judge === "frontier" ? FRONTIER_JUDGE_MODEL : STANDARD_JUDGE_MODEL;
}

const AUTOPILOT_RUN_OUTCOME_WAIT_MS = 24 * 60 * 60 * 1_000;
const AUTOPILOT_TIMEOUT_SNOOZE_BUFFER_MS = 30 * 60 * 1_000;

function buildAutopilotPrompt(input: ConditionWatchAutopilotTrigger): string {
  const { watch, trigger, observation, held } = input;
  const header =
    trigger === "match"
      ? "[Condition watch autopilot: matched signal]"
      : "[Condition watch autopilot: max wait reached]";
  const lines: Array<string> = [header, "", `Watched condition: ${watch.condition}`];
  if (observation !== null) {
    lines.push(
      "",
      "Matched signal:",
      `- Source: ${observation.source}`,
      ...(observation.occurredAt ? [`- Time: ${observation.occurredAt}`] : []),
      `- Summary: ${observation.summary}`,
      `- Excerpt: ${observation.excerpt}`,
      `- Judge reason: ${observation.reason}`,
    );
  }
  if (held.length > 0) {
    lines.push("", "Earlier held updates:");
    for (const item of held.slice(-5)) {
      lines.push(`- [${item.source}] ${item.summary} (${item.reason})`);
    }
  }
  const instructions =
    trigger === "match"
      ? watch.onMatchPrompt?.trim() ||
        "Handle this update autonomously and pursue the thread's goal to fruition."
      : watch.onTimeoutPrompt?.trim() ||
        "The max wait elapsed without a match. Decide and take the next autonomous follow-up step.";
  const completionLine = watch.wakeOnCompletion
    ? "When resolved with nothing left to wait on, finish normally and Browne will wake Nick with your result."
    : "When resolved with nothing left to wait on, finish normally and Browne will settle the thread quietly.";
  lines.push(
    "",
    `Instructions: ${instructions}`,
    "",
    `Outcome rules: Keep working autonomously. If you still need to wait on another reply or external signal, call watch_condition to re-arm the watch (stays quietly in Snoozed). If Nick must decide or intervene, call t3_thread_organize(action: "wake"). ${completionLine}`,
  );
  return lines.join("\n");
}

async function readStore(filePath: string): Promise<ConditionWatchStoreFile | null> {
  try {
    const parsed = JSON.parse(await NodeFSP.readFile(filePath, "utf8")) as ConditionWatchStoreFile;
    return parsed.version === 1 && parsed.watches ? parsed : null;
  } catch {
    return null;
  }
}

async function writeStore(filePath: string, file: ConditionWatchStoreFile): Promise<void> {
  const tmp = `${filePath}.${process.pid}.tmp`;
  await NodeFSP.writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  await NodeFSP.rename(tmp, filePath);
}

/**
 * Browne condition watches: a snoozed thread wakes early when a new fleet signal (mail,
 * WhatsApp, calendar, ...) actually advances the condition the user wrote. The snooze's own wake
 * time stays the backstop.
 */
export class ConditionWatchService extends Context.Service<
  ConditionWatchService,
  ConditionWatchServiceShape
>()("t3/browne/ConditionWatchService") {
  static readonly layer = Layer.effect(
    ConditionWatchService,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const random = yield* SecureRandom.SecureRandom;
      const serviceScope = yield* Effect.scope;
      const storePath = NodePath.join(config.stateDir, "condition-watches.json");
      const initial = yield* Effect.promise(() => readStore(storePath));

      const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
      const runFork = Effect.runForkWith(yield* Effect.context<never>());
      const wakeThread = Effect.fn("ConditionWatchService.wake")(function* (
        threadId: ThreadId,
        signalId: number,
      ) {
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) return;
        const suffix = `${signalId}:${yield* random.uuidV4()}`;
        if (shell.snoozedUntil != null) {
          yield* threads.dispatch({
            type: "thread.unsnooze",
            commandId: CommandId.make(`condition-watch:${threadId}:${suffix}:unsnooze`),
            threadId,
            reason: "user",
          });
        }
        if (shell.waitingOnAt != null) {
          yield* threads.dispatch({
            type: "thread.clear-waiting-on",
            commandId: CommandId.make(`condition-watch:${threadId}:${suffix}:clear-waiting-on`),
            threadId,
            reason: "user",
          });
        }
        if (shell.settledOverride === "settled") {
          yield* threads.dispatch({
            type: "thread.unsettle",
            commandId: CommandId.make(`condition-watch:${threadId}:${suffix}:unsettle`),
            threadId,
            reason: "user",
          });
        }
        yield* threads
          .dispatch({
            type: "thread.mark-unread",
            commandId: CommandId.make(`condition-watch:${threadId}:${suffix}:unread`),
            threadId,
          })
          .pipe(Effect.ignore);
      });

      const markThreadVisited = Effect.fn("ConditionWatchService.markThreadVisited")(function* (
        threadId: ThreadId,
        visitedAtIso: string,
      ) {
        yield* threads
          .dispatch({
            type: "thread.visit",
            commandId: CommandId.make(
              `condition-watch:${threadId}:visit:${yield* random.uuidV4()}`,
            ),
            threadId,
            visitedAt: visitedAtIso,
          })
          .pipe(
            Effect.asVoid,
            Effect.catchCause((cause) =>
              Effect.logWarning("condition-watch.visit-failed", { threadId, cause }),
            ),
          );
      });

      const settleQuietThread = Effect.fn("ConditionWatchService.settleQuietThread")(function* (
        threadId: ThreadId,
        visitedAtIso: string,
      ) {
        yield* markThreadVisited(threadId, visitedAtIso);
        yield* threads
          .dispatch({
            type: "thread.settle",
            commandId: CommandId.make(
              `condition-watch:${threadId}:settle:${yield* random.uuidV4()}`,
            ),
            threadId,
          })
          .pipe(
            Effect.asVoid,
            Effect.catchCause((cause) =>
              Effect.logWarning("condition-watch.settle-failed", { threadId, cause }),
            ),
          );
      });

      let engine!: ConditionWatchEngine;

      const recordAutopilotOutcome = Effect.fn("ConditionWatchService.recordAutopilotOutcome")(
        function* (
          watch: ConditionWatchAutopilotTrigger["watch"],
          projectId: ProjectId,
          runId: RunId,
        ) {
          const { run } = yield* threads.waitForThread({
            projectId,
            threadId: watch.threadId,
            runId,
            timeoutMs: AUTOPILOT_RUN_OUTCOME_WAIT_MS,
          });
          if (run === null || !ThreadManagement.isTerminalRunStatus(run.status)) return;
          if (run.status !== "completed") {
            yield* wakeThread(watch.threadId, watch.fired?.signalId ?? 0);
            return;
          }
          const latestShell = yield* threads
            .getThreadShell(watch.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (
            latestShell === null ||
            latestShell.deletedAt !== null ||
            latestShell.archivedAt !== null
          ) {
            return;
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const completedAtMs = run.completedAt ? DateTime.toEpochMillis(run.completedAt) : nowMs;
          const visitedAtIso = DateTime.formatIso(
            DateTime.makeUnsafe(Math.max(nowMs, completedAtMs)),
          );
          if (latestShell.waitingOnAt != null || latestShell.settledOverride === "settled") {
            yield* markThreadVisited(watch.threadId, visitedAtIso);
            return;
          }
          if (latestShell.snoozedUntil == null) {
            return;
          }
          if (engine.get(watch.threadId)?.status === "active") {
            yield* markThreadVisited(watch.threadId, visitedAtIso);
            return;
          }
          if (watch.wakeOnCompletion === true) {
            yield* wakeThread(watch.threadId, watch.fired?.signalId ?? 0);
          } else {
            yield* settleQuietThread(watch.threadId, visitedAtIso);
          }
        },
      );

      const dispatchAutopilot = Effect.fn("ConditionWatchService.dispatchAutopilot")(function* (
        triggerInput: ConditionWatchAutopilotTrigger,
      ) {
        const { watch, trigger, observation } = triggerInput;
        const shell = yield* threads
          .getThreadShell(watch.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) return;
        const nowMs = yield* Clock.currentTimeMillis;
        if (trigger === "timeout" || shell.snoozedUntil == null) {
          yield* threads.dispatch({
            type: "thread.snooze",
            commandId: CommandId.make(
              `condition-watch:${watch.threadId}:autopilot-snooze:${nowMs}`,
            ),
            threadId: watch.threadId,
            snoozedUntil: DateTime.formatIso(
              DateTime.makeUnsafe(nowMs + AUTOPILOT_TIMEOUT_SNOOZE_BUFFER_MS),
            ),
          });
        }
        const fireKey = `${watch.threadId}:${trigger}:${observation?.signalId ?? "timeout"}:${nowMs}`;
        const sent = yield* threads.sendToThread({
          projectId: shell.projectId,
          commandId: CommandId.make(`condition-watch:autopilot:${fireKey}`),
          threadId: watch.threadId,
          messageId: MessageId.make(`condition-watch:autopilot-msg:${fireKey}`),
          preserveSnooze: true,
          text: buildAutopilotPrompt(triggerInput),
          attachments: [],
          mode: "queue",
          createdBy: "agent",
          creationSource: "mcp",
        });
        yield* recordAutopilotOutcome(watch, shell.projectId, sent.run.id).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("condition-watch.autopilot-outcome-failed", {
              threadId: watch.threadId,
              cause,
            }),
          ),
          Effect.forkIn(serviceScope),
        );
      });

      engine = new ConditionWatchEngine(
        {
          fetchSignals,
          deriveHints: (watch) =>
            deriveMatchHints({
              model: judgeModel(watch),
              condition: watch.condition,
              threadTitle: watch.threadTitle,
              threadContext: watch.threadContext ?? "",
            }),
          judge: (watch, row) =>
            judgeSignal({
              model: judgeModel(watch),
              condition: watch.condition,
              threadTitle: watch.threadTitle,
              threadContext: watch.threadContext ?? "",
              row,
            }),
          wake: (threadId, signalId) => runPromise(wakeThread(threadId, signalId)),
          onAutopilotTrigger: (triggerInput) => runPromise(dispatchAutopilot(triggerInput)),
          persist: (file) => writeStore(storePath, file),
          now: () => Date.now(),
          log: (message, detail) => {
            runFork(Effect.logWarning(message, detail));
          },
        },
        initial,
      );

      const tick = Effect.tryPromise({
        try: () => engine.tick(),
        catch: (cause) => new ConditionWatchError({ detail: String(cause) }),
      }).pipe(Effect.catch((cause) => Effect.logWarning("condition-watch.tick-failed", { cause })));

      yield* forkParked(tick.pipe(Effect.repeat(Schedule.spaced(TICK_INTERVAL))));

      const followThread = Effect.fn("ConditionWatchService.followThread")(function* (
        event: OrchestrationV2DomainEvent,
      ) {
        if (!event.type.startsWith("thread.") || !("payload" in event)) return;
        const payload = event.payload as {
          readonly id?: unknown;
          readonly snoozedUntil?: DateTime.Utc | null;
          readonly archivedAt?: unknown;
          readonly settledOverride?: unknown;
        };
        if (typeof payload.id !== "string") return;
        if (engine.get(payload.id as ThreadId)?.status !== "active") return;
        const ended =
          THREAD_ENDING_EVENTS.has(event.type) ||
          payload.archivedAt != null ||
          payload.settledOverride === "settled";
        yield* Effect.promise(() =>
          engine.onThreadChanged({
            threadId: payload.id as ThreadId,
            snoozedUntil: payload.snoozedUntil ? DateTime.formatIso(payload.snoozedUntil) : null,
            ended,
          }),
        );
      });
      yield* forkParked(
        Stream.runForEach(orchestrator.streamDomainEvents, followThread).pipe(
          Effect.catch((cause) => Effect.logWarning("condition-watch.events-failed", { cause })),
        ),
      );

      const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
      // The thread's opening request (often the pasted mail) and its latest reply tell the judge
      // what is already known, so "held back and credited later" reads as news on the right topic.
      const readThreadContext = Effect.fn("ConditionWatchService.readThreadContext")(function* (
        threadId: ThreadId,
        shell: { readonly latestVisibleMessage: { readonly text: string } | null },
      ) {
        const transcript = yield* threads
          .getThreadTranscript(threadId)
          .pipe(
            Effect.provideService(ServerEnvironment.ServerEnvironmentIdentity, environment),
            Effect.option,
          );
        const opening =
          transcript._tag === "Some"
            ? transcript.value.items
                .map((entry) => entry.item)
                .find((item) => item.type === "user_message")
            : undefined;
        const openingText = opening && "text" in opening ? opening.text : "";
        const latest = shell.latestVisibleMessage?.text ?? "";
        return [
          openingText ? `Opening request:\n${openingText.slice(0, 2500)}` : "",
          latest && latest !== openingText ? `Latest message:\n${latest.slice(0, 1500)}` : "",
        ]
          .filter((part) => part.length > 0)
          .join("\n\n");
      });

      return ConditionWatchService.of({
        create: Effect.fn("ConditionWatchService.create")(function* (input) {
          const shell = yield* projections
            .getThreadShell(input.threadId)
            .pipe(
              Effect.mapError(
                (cause) => new ConditionWatchError({ detail: `Thread lookup failed: ${cause}` }),
              ),
            );
          if (shell === null) {
            return yield* new ConditionWatchError({ detail: "Thread not found." });
          }
          const threadContext = yield* readThreadContext(input.threadId, shell);
          const alreadySnoozedAtTarget =
            shell.snoozedUntil != null &&
            Math.abs(DateTime.toEpochMillis(shell.snoozedUntil) - Date.parse(input.maxWaitUntil)) <
              1_000;
          if (!alreadySnoozedAtTarget) {
            yield* threads
              .dispatch({
                type: "thread.snooze",
                commandId: CommandId.make(
                  `condition-watch:${input.threadId}:snooze:${yield* random.uuidV4()}`,
                ),
                threadId: input.threadId,
                snoozedUntil: input.maxWaitUntil,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new ConditionWatchError({
                      detail:
                        cause instanceof Error
                          ? cause.message
                          : `Could not snooze thread: ${String(cause)}`,
                    }),
                ),
              );
          }
          const watch = yield* Effect.tryPromise({
            try: () =>
              engine.create({
                threadId: input.threadId,
                condition: input.condition,
                threadTitle: shell.title,
                threadContext,
                sources: input.sources,
                maxWaitUntil: input.maxWaitUntil,
                action: input.action,
                onMatchPrompt: input.onMatchPrompt,
                onTimeoutPrompt: input.onTimeoutPrompt,
                wakeOnCompletion: input.wakeOnCompletion,
              }),
            catch: (cause) =>
              new ConditionWatchError({
                detail: cause instanceof Error ? cause.message : String(cause),
              }),
          });
          // Derive the match hints now instead of in five minutes.
          yield* Effect.forkDetach(tick);
          return { watch };
        }),
        cancel: Effect.fn("ConditionWatchService.cancel")(function* (input) {
          return { watch: yield* Effect.promise(() => engine.cancel(input.threadId)) };
        }),
        get: Effect.fn("ConditionWatchService.get")((input) =>
          Effect.sync(() => ({ watch: engine.get(input.threadId) })),
        ),
        list: Effect.sync(() => ({ watches: engine.list() })),
      });
    }),
  );
}
