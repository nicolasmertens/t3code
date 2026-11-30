import {
  CommandId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { threadHasUnfinishedWork } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectService from "./ProjectService.ts";
import {
  DEFERRED_PROJECT_CHANGE_WAIT_MS,
  isBusyProjectMoveDispatchCause,
  streamThreadLifecycleEvents,
} from "./ThreadProjectMove.ts";

export class ScratchThreadPromotionError extends Schema.TaggedError<ScratchThreadPromotionError>()(
  "ScratchThreadPromotionError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export class ScratchThreadPromotion extends Context.Service<
  ScratchThreadPromotion,
  {
    /**
     * Turns a No project thread's folder into a project, in place, and moves every
     * thread working in that folder into it. Running it again finishes a partial move.
     * When any thread in the folder is still busy, schedules promotion to run once all
     * threads in that folder become idle.
     */
    readonly promote: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<
      { readonly projectId: ProjectId; readonly scheduled?: true },
      ScratchThreadPromotionError
    >;
  }
>()("t3/project/ScratchThreadPromotion") {}

const make = Effect.gen(function* () {
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const layerScope = yield* Effect.scope;
  const realPath = (folder: string) =>
    fileSystem.realPath(folder).pipe(Effect.orElseSucceed(() => folder));

  interface PendingPromotion {
    readonly token: symbol;
    readonly projectId: ProjectId;
    fiber: Fiber.Fiber<void, never> | undefined;
  }
  const pendingPromotions = new Map<string, PendingPromotion>();

  const cancelPending = (folderKey: string) => {
    const existing = pendingPromotions.get(folderKey);
    pendingPromotions.delete(folderKey);
    return existing?.fiber ? Fiber.interrupt(existing.fiber).pipe(Effect.ignore) : Effect.void;
  };

  const fail = (reason: string) => (cause: unknown) =>
    new ScratchThreadPromotionError({ reason, cause });

  const randomId = random.uuidV4();

  // bootstrap returns the project that already owns the folder, so retries reuse it.
  const createProject = Effect.fn("ScratchThreadPromotion.createProject")(function* (
    title: string,
    workspaceRoot: string,
    preferredProjectId?: ProjectId,
  ) {
    const id = yield* randomId;
    const projectId = preferredProjectId ?? ProjectId.make(id);
    return yield* projects
      .bootstrap({
        commandId: CommandId.make(`scratch-promotion-project:${id}`),
        projectId,
        title,
        workspaceRoot,
      })
      .pipe(
        Effect.map(({ project }) => project.id),
        // bootstrap reads before locking; racing creates return the winner in a conflict.
        Effect.catchTags({
          ProjectConflictError: (conflict) => Effect.succeed(conflict.conflictingProjectId),
        }),
        Effect.mapError(fail("Could not create the project.")),
      );
  });

  const validateTarget = Effect.fn("ScratchThreadPromotion.validateTarget")(function* (
    threadId: ThreadId,
  ) {
    const rawThread = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError(fail("Could not read the thread.")));
    if (rawThread === null || rawThread.deletedAt !== null) {
      return yield* new ScratchThreadPromotionError({ reason: "Thread not found." });
    }
    const thread = rawThread;
    const project = yield* projects
      .getById(thread.projectId)
      .pipe(Effect.mapError(fail("Could not read the thread's project.")));
    const folder = thread.worktreePath ?? Option.getOrUndefined(project)?.workspaceRoot;
    const scratchRoot = Option.getOrUndefined(yield* managedFolders.scratchRoot);
    const isScratch = yield* managedFolders.isScratchProject(thread.projectId);
    // A thread already rooted at its folder is a partial earlier promotion; finish it.
    const alreadyPromoted =
      Option.isSome(project) && project.value.workspaceRoot === folder && !isScratch;
    if (
      folder === undefined ||
      scratchRoot === undefined ||
      (yield* realPath(path.dirname(folder))) !== (yield* realPath(scratchRoot)) ||
      !(isScratch || alreadyPromoted)
    ) {
      return yield* new ScratchThreadPromotionError({
        reason: "Only a No project thread with its own folder can become a project.",
      });
    }
    const folderKey = yield* realPath(folder);
    return { thread, project, folder, folderKey, isScratch, alreadyPromoted };
  });

  const collectMoveSet = Effect.fn("ScratchThreadPromotion.collectMoveSet")(function* (
    thread: OrchestrationV2ThreadShell,
    folder: string,
    isScratch: boolean,
  ) {
    const snapshot = yield* Effect.flatten(
      threads.readShellSnapshot({ worktreePath: folder }),
    ).pipe(Effect.mapError(fail("Could not read the threads in this folder.")));
    const moveSet = new Map<ThreadId, OrchestrationV2ThreadShell>();
    if (isScratch) moveSet.set(thread.id, thread);
    for (const candidate of [...snapshot.threads, ...snapshot.archivedThreads]) {
      if (
        candidate.deletedAt === null &&
        (yield* managedFolders.isScratchProject(candidate.projectId))
      ) {
        moveSet.set(candidate.id, candidate);
      }
    }
    return moveSet;
  });

  const findBusyCandidate = Effect.fn("ScratchThreadPromotion.findBusyCandidate")(function* (
    moveSet: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>,
  ) {
    for (const candidate of moveSet.values()) {
      const records = yield* threads
        .getThreadRecords(candidate.id, ["runs", "runtimeRequests"], { turnItemTypes: [] })
        .pipe(Effect.mapError(fail(`Could not read "${candidate.title}".`)));
      if (threadHasUnfinishedWork(records)) {
        return candidate;
      }
    }
    return null;
  });

  const executePromotion = (
    threadTitle: string,
    folder: string,
    moveSet: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>,
    preferredProjectId?: ProjectId,
  ) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const projectId = yield* createProject(threadTitle, folder, preferredProjectId);
        if (moveSet.size > 0) {
          yield* scheduledTasks
            .moveThreadTasks({ threadIds: [...moveSet.keys()], projectId })
            .pipe(Effect.mapError(fail("Could not move the thread's scheduled tasks.")));
        }
        for (const candidate of moveSet.values()) {
          const commandId = CommandId.make(`scratch-promotion:${yield* randomId}`);
          yield* threads
            .dispatch({
              type: "thread.project.adopt-folder",
              commandId,
              threadId: candidate.id,
              projectId,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ScratchThreadPromotionError({
                    reason: `Could not move "${candidate.title}". Try again.`,
                    cause,
                  }),
              ),
            );
        }
        return projectId;
      }),
    );

  const waitUntilCandidateIdle = Effect.fn("ScratchThreadPromotion.waitUntilCandidateIdle")(
    function* (candidateId: ThreadId, folderKey: string, token: symbol) {
      const afterSequence = yield* threads
        .getThreadEventSequence(candidateId)
        .pipe(Effect.orElseSucceed(() => 0));
      const checkIdle: Effect.Effect<boolean> = Effect.gen(function* () {
        if (pendingPromotions.get(folderKey)?.token !== token) return true;
        const shell = yield* threads.getThreadShell(candidateId).pipe(Effect.result);
        if (Result.isFailure(shell)) return false;
        if (shell.success === null || shell.success.deletedAt !== null) return true;
        const records = yield* threads
          .getThreadRecords(candidateId, ["runs", "runtimeRequests"], { turnItemTypes: [] })
          .pipe(Effect.result);
        if (Result.isFailure(records)) return false;
        return !threadHasUnfinishedWork(records.success);
      });
      const events = streamThreadLifecycleEvents(threads, candidateId, afterSequence);

      yield* Stream.fromEffect(checkIdle).pipe(
        Stream.concat(events.pipe(Stream.mapEffect(() => checkIdle))),
        Stream.filter((done) => done),
        Stream.runHead,
      );
    },
  );

  const schedulePromotion = Effect.fn("ScratchThreadPromotion.schedulePromotion")(function* (
    threadId: ThreadId,
    folderKey: string,
    projectId: ProjectId,
  ) {
    yield* cancelPending(folderKey);
    const token = Symbol("pending-scratch-promotion");
    const entry: PendingPromotion = { token, projectId, fiber: undefined };
    pendingPromotions.set(folderKey, entry);

    const runLoop = Effect.gen(function* () {
      while (pendingPromotions.get(folderKey)?.token === token) {
        const validated = yield* validateTarget(threadId).pipe(Effect.result);
        if (Result.isFailure(validated)) {
          return;
        }
        const current = validated.success;
        const moveSet = yield* collectMoveSet(
          current.thread,
          current.folder,
          current.isScratch,
        ).pipe(Effect.result);
        if (Result.isFailure(moveSet)) {
          yield* Effect.sleep(Duration.seconds(1));
          continue;
        }
        if (moveSet.success.size === 0 && current.alreadyPromoted) {
          return;
        }
        const busy = yield* findBusyCandidate(moveSet.success).pipe(Effect.result);
        if (Result.isFailure(busy)) {
          yield* Effect.sleep(Duration.seconds(1));
          continue;
        }
        if (busy.success !== null) {
          yield* waitUntilCandidateIdle(busy.success.id, folderKey, token);
          continue;
        }
        const executed = yield* executePromotion(
          current.thread.title,
          current.folder,
          moveSet.success,
          projectId,
        ).pipe(Effect.result);
        if (Result.isSuccess(executed)) {
          return;
        }
        if (isBusyProjectMoveDispatchCause(executed.failure.cause)) {
          continue;
        }
        yield* Effect.logWarning("Deferred scratch thread promotion failed", {
          threadId,
          folder: current.folder,
          reason: executed.failure.message,
        });
        return;
      }
    });

    const fiber = yield* runLoop.pipe(
      Effect.timeoutOption(Duration.millis(DEFERRED_PROJECT_CHANGE_WAIT_MS)),
      Effect.ignoreCause({ log: true }),
      Effect.ensuring(
        Effect.sync(() => {
          if (pendingPromotions.get(folderKey)?.token === token) {
            pendingPromotions.delete(folderKey);
          }
        }),
      ),
      Effect.forkIn(layerScope),
    );
    if (pendingPromotions.get(folderKey)?.token === token) {
      entry.fiber = fiber;
    }
  });

  const promote: ScratchThreadPromotion["Service"]["promote"] = Effect.fn(
    "ScratchThreadPromotion.promote",
  )(function* (input) {
    let validated = yield* validateTarget(input.threadId);
    const existingPendingProjectId = pendingPromotions.get(validated.folderKey)?.projectId;
    if (pendingPromotions.has(validated.folderKey)) {
      yield* cancelPending(validated.folderKey);
      validated = yield* validateTarget(input.threadId);
    }

    const moveSet = yield* collectMoveSet(validated.thread, validated.folder, validated.isScratch);
    const busyCandidate = yield* findBusyCandidate(moveSet);

    if (busyCandidate === null) {
      const projectId = yield* executePromotion(
        validated.thread.title,
        validated.folder,
        moveSet,
        existingPendingProjectId,
      );
      return { projectId };
    }

    let projectId: ProjectId;
    if (validated.alreadyPromoted && Option.isSome(validated.project)) {
      projectId = validated.project.value.id;
    } else {
      const existingByFolder = yield* projects
        .getByWorkspaceRoot(validated.folder)
        .pipe(Effect.mapError(fail("Could not read the folder's project.")));
      if (Option.isSome(existingByFolder) && existingByFolder.value.deletedAt === null) {
        projectId = existingByFolder.value.id;
      } else if (existingPendingProjectId !== undefined) {
        projectId = existingPendingProjectId;
      } else {
        projectId = ProjectId.make(yield* randomId);
      }
    }

    yield* schedulePromotion(input.threadId, validated.folderKey, projectId);
    return { projectId, scheduled: true as const };
  });

  return ScratchThreadPromotion.of({ promote });
});

export const layer = Layer.effect(ScratchThreadPromotion, make);
