// @effect-diagnostics nodeBuiltinImport:off globalDate:off - the watch engine is plain async code with a millisecond clock.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  CommandId,
  type ConditionWatchCreateInput,
  type ConditionWatchListResult,
  type ConditionWatchResult,
  type ConditionWatchThreadInput,
  type OrchestrationV2DomainEvent,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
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
      const storePath = NodePath.join(config.stateDir, "condition-watches.json");
      const initial = yield* Effect.promise(() => readStore(storePath));

      const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
      const runFork = Effect.runForkWith(yield* Effect.context<never>());
      const dispatch = Effect.fn("ConditionWatchService.wake")(function* (
        threadId: ThreadId,
        signalId: number,
      ) {
        yield* threads.dispatch({
          type: "thread.unsnooze",
          commandId: CommandId.make(`condition-watch:${threadId}:${signalId}:unsnooze`),
          threadId,
          reason: "user",
        });
        yield* threads.dispatch({
          type: "thread.mark-unread",
          commandId: CommandId.make(`condition-watch:${threadId}:${signalId}:unread`),
          threadId,
        });
      });

      const engine = new ConditionWatchEngine(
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
          wake: (threadId, signalId) => runPromise(dispatch(threadId, signalId)),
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
          const watch = yield* Effect.tryPromise({
            try: () =>
              engine.create({
                threadId: input.threadId,
                condition: input.condition,
                threadTitle: shell.title,
                threadContext,
                sources: input.sources,
                maxWaitUntil: input.maxWaitUntil,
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
        get: (input) =>
          Effect.sync(() => ({ watch: engine.get(input.threadId) })).pipe(
            Effect.withSpan("ConditionWatchService.get"),
          ),
        list: Effect.sync(() => ({ watches: engine.list() })),
      });
    }),
  );
}
