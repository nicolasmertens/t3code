import {
  CommandId,
  isDelegatedAppThread,
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { threadHasUnfinishedWork } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectService from "./ProjectService.ts";

export class ThreadProjectMoveError extends Schema.TaggedError<ThreadProjectMoveError>()(
  "ThreadProjectMoveError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export class ThreadProjectMove extends Context.Service<
  ThreadProjectMove,
  {
    /**
     * Moves a listed thread to an existing active project's root checkout,
     * detaching live sessions and rebinding the thread's scheduled tasks.
     * When the thread is still busy, schedules the move to apply automatically
     * once the thread becomes idle.
     */
    readonly move: (input: {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
    }) => Effect.Effect<
      { readonly projectId: ProjectId; readonly scheduled?: true },
      ThreadProjectMoveError
    >;
  }
>()("t3/project/ThreadProjectMove") {}

export const DEFERRED_PROJECT_CHANGE_WAIT_MS = 24 * 60 * 60 * 1_000;
const BACKGROUND_WORK_PROBE_INTERVAL = Duration.seconds(5);
const LIFECYCLE_EVENT_TYPES = [
  "run.updated",
  "runtime-request.updated",
  "provider-thread.updated",
  "provider-session.detached",
  "subagent.updated",
  "run.background-work-cancelled",
  "thread.deleted",
] as const satisfies ReadonlyArray<OrchestrationV2DomainEvent["type"]>;

export function isBusyProjectMoveDispatchCause(cause: unknown): boolean {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "_tag" in cause &&
    cause._tag === "OrchestratorDispatchError" &&
    "cause" in cause &&
    typeof cause.cause === "string" &&
    (cause.cause.includes("still has running background agents or commands") ||
      cause.cause.includes("still has work in progress"))
  );
}

/**
 * Merges thread lifecycle stored-event streams so deferred project moves and
 * scratch promotions wake as soon as any blocking run, request, or session ends.
 */
export function streamThreadLifecycleEvents(
  threads: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "streamStoredEventsFrom"
  >,
  threadId: ThreadId,
  afterSequence: number,
) {
  return Stream.mergeAll(
    LIFECYCLE_EVENT_TYPES.map((eventType) =>
      threads.streamStoredEventsFrom({
        threadId,
        afterSequence,
        eventType,
      }),
    ),
    { concurrency: "unbounded" },
  ).pipe(Stream.map(() => undefined));
}

function dispatchFailureReason(cause: unknown, threadTitle: string): string {
  if (
    typeof cause === "object" &&
    cause !== null &&
    "_tag" in cause &&
    cause._tag === "OrchestratorDispatchError" &&
    "cause" in cause &&
    typeof cause.cause === "string"
  ) {
    if (cause.cause.includes("still has running background agents or commands")) {
      return `"${threadTitle}" still has running background agents or commands. Wait for them to finish, or press Stop, then try again.`;
    }
    if (cause.cause.includes("still has work in progress")) {
      return `"${threadTitle}" is still working. Finish or stop it first.`;
    }
  }
  return "Could not move thread to project.";
}

const make = Effect.gen(function* () {
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;
  const layerScope = yield* Effect.scope;

  interface PendingMove {
    readonly token: symbol;
    readonly projectId: ProjectId;
    fiber: Fiber.Fiber<void, never> | undefined;
  }
  const pendingMoves = new Map<ThreadId, PendingMove>();

  const cancelPending = (threadId: ThreadId) => {
    const existing = pendingMoves.get(threadId);
    pendingMoves.delete(threadId);
    return existing?.fiber ? Fiber.interrupt(existing.fiber).pipe(Effect.ignore) : Effect.void;
  };

  const fail = (reason: string) => (cause: unknown) =>
    new ThreadProjectMoveError({ reason, cause });

  const validateMoveInput = Effect.fn("ThreadProjectMove.validateMoveInput")(function* (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
  }) {
    const rawThread = yield* threads
      .getThreadShell(input.threadId)
      .pipe(Effect.mapError(fail("Could not read the thread.")));
    if (rawThread === null || rawThread.deletedAt !== null) {
      return yield* new ThreadProjectMoveError({ reason: "Thread not found." });
    }
    if (!isListedThreadLineage(rawThread.lineage) || isDelegatedAppThread(rawThread)) {
      return yield* new ThreadProjectMoveError({
        reason: "Subagent, side chat, and workflow threads cannot be moved to another project.",
      });
    }
    const target = yield* projects
      .getById(input.projectId)
      .pipe(Effect.mapError(fail("Could not read the target project.")));
    if (Option.isNone(target) || target.value.deletedAt !== null) {
      return yield* new ThreadProjectMoveError({ reason: "Project not found." });
    }
    if (target.value.archivedAt !== null) {
      return yield* new ThreadProjectMoveError({
        reason: "Archived projects cannot accept moved threads.",
      });
    }
    if (yield* managedFolders.isScratchProject(input.projectId)) {
      return yield* new ThreadProjectMoveError({
        reason: "Threads cannot be moved into No project.",
      });
    }
    return rawThread;
  });

  const executeMove = (threadId: ThreadId, threadTitle: string, targetProjectId: ProjectId) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const commandId = CommandId.make(`thread-project-move:${yield* random.uuidV4()}`);
        yield* threads
          .dispatch({
            type: "thread.project.move",
            commandId,
            threadId,
            projectId: targetProjectId,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ThreadProjectMoveError({
                  reason: dispatchFailureReason(cause, threadTitle),
                  cause,
                }),
            ),
          );
        yield* scheduledTasks
          .moveThreadTasks({ threadIds: [threadId], projectId: targetProjectId })
          .pipe(Effect.mapError(fail("Could not move the thread's scheduled tasks.")));
      }),
    );

  const scheduleMove = Effect.fn("ThreadProjectMove.scheduleMove")(function* (
    threadId: ThreadId,
    targetProjectId: ProjectId,
    initialAfterSequence: number,
    initialWaitingOnBackgroundWork: boolean,
  ) {
    yield* cancelPending(threadId);
    const token = Symbol("pending-thread-project-move");
    const entry: PendingMove = { token, projectId: targetProjectId, fiber: undefined };
    pendingMoves.set(threadId, entry);
    let waitingOnBackgroundWork = initialWaitingOnBackgroundWork;

    const tryMove: Effect.Effect<boolean> = Effect.gen(function* () {
      if (pendingMoves.get(threadId)?.token !== token) return true;
      const validated = yield* validateMoveInput({ threadId, projectId: targetProjectId }).pipe(
        Effect.result,
      );
      if (Result.isFailure(validated)) {
        return true;
      }
      const currentThread = validated.success;
      if (
        currentThread.projectId === targetProjectId &&
        currentThread.worktreePath === null &&
        currentThread.branch === null
      ) {
        return true;
      }
      const recordsResult = yield* threads
        .getThreadRecords(threadId, ["runs", "runtimeRequests"], { turnItemTypes: [] })
        .pipe(Effect.result);
      if (Result.isFailure(recordsResult)) {
        return false;
      }
      if (threadHasUnfinishedWork(recordsResult.success)) {
        waitingOnBackgroundWork = false;
        return false;
      }
      const moveResult = yield* executeMove(threadId, currentThread.title, targetProjectId).pipe(
        Effect.result,
      );
      if (Result.isSuccess(moveResult)) {
        return true;
      }
      if (isBusyProjectMoveDispatchCause(moveResult.failure.cause)) {
        waitingOnBackgroundWork = true;
        return false;
      }
      yield* Effect.logWarning("Deferred thread project move failed", {
        threadId,
        targetProjectId,
        reason: moveResult.failure.message,
      });
      return true;
    });

    const eventStream = streamThreadLifecycleEvents(threads, threadId, initialAfterSequence);
    const backgroundPollStream = Stream.fromSchedule(
      Schedule.spaced(BACKGROUND_WORK_PROBE_INTERVAL),
    ).pipe(
      Stream.filter(() => waitingOnBackgroundWork),
      Stream.map(() => undefined),
    );
    const watchStream = Stream.merge(eventStream, backgroundPollStream);

    const fiber = yield* Stream.fromEffect(tryMove).pipe(
      Stream.concat(watchStream.pipe(Stream.mapEffect(() => tryMove))),
      Stream.filter((done) => done),
      Stream.runHead,
      Effect.timeoutOption(Duration.millis(DEFERRED_PROJECT_CHANGE_WAIT_MS)),
      Effect.ignoreCause({ log: true }),
      Effect.ensuring(
        Effect.sync(() => {
          if (pendingMoves.get(threadId)?.token === token) {
            pendingMoves.delete(threadId);
          }
        }),
      ),
      Effect.forkIn(layerScope),
    );
    if (pendingMoves.get(threadId)?.token === token) {
      entry.fiber = fiber;
    }
  });

  const move: ThreadProjectMove["Service"]["move"] = Effect.fn("ThreadProjectMove.move")(
    function* (input) {
      let thread = yield* validateMoveInput(input);
      if (pendingMoves.has(thread.id)) {
        yield* cancelPending(thread.id);
        thread = yield* validateMoveInput(input);
      }

      if (
        thread.projectId === input.projectId &&
        thread.worktreePath === null &&
        thread.branch === null
      ) {
        return { projectId: input.projectId };
      }

      const afterSequence = yield* threads
        .getThreadEventSequence(thread.id)
        .pipe(Effect.orElseSucceed(() => 0));
      const records = yield* threads
        .getThreadRecords(thread.id, ["runs", "runtimeRequests"], { turnItemTypes: [] })
        .pipe(Effect.mapError(fail(`Could not read "${thread.title}".`)));

      if (!threadHasUnfinishedWork(records)) {
        const result = yield* executeMove(thread.id, thread.title, input.projectId).pipe(
          Effect.result,
        );
        if (Result.isSuccess(result)) {
          return { projectId: input.projectId };
        }
        if (isBusyProjectMoveDispatchCause(result.failure.cause)) {
          yield* scheduleMove(thread.id, input.projectId, afterSequence, true);
          return { projectId: input.projectId, scheduled: true as const };
        }
        return yield* result.failure;
      }

      yield* scheduleMove(thread.id, input.projectId, afterSequence, false);
      return { projectId: input.projectId, scheduled: true as const };
    },
  );

  return ThreadProjectMove.of({ move });
});

export const layer = Layer.effect(ThreadProjectMove, make);
