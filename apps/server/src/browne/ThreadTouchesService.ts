// @effect-diagnostics nodeBuiltinImport:off globalDate:off - atomic JSON persistence and millisecond clock in the engine.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ThreadId,
  type ThreadTouchClaim,
  type ThreadTouchesListQuery,
  type ThreadTouchesSnapshotResult,
  type TouchCollision,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import {
  ThreadTouchesEngine,
  type LiveThreadCollisionContext,
  type ThreadTouchesStoreFile,
} from "./threadTouchesEngine.ts";

export class ThreadTouchesError extends Schema.TaggedError<ThreadTouchesError>()(
  "ThreadTouchesError",
  {
    kind: Schema.Literals(["invalid_input", "not_found", "internal"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface ThreadTouchesServiceShape {
  readonly claim: (input: {
    readonly threadId: ThreadId;
    readonly touches: ReadonlyArray<string>;
    readonly note?: string | null | undefined;
  }) => Effect.Effect<
    { readonly claim: ThreadTouchClaim; readonly collisions: ReadonlyArray<TouchCollision> },
    ThreadTouchesError
  >;
  readonly check: (input: {
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly touches?: ReadonlyArray<string> | undefined;
  }) => Effect.Effect<{ readonly collisions: ReadonlyArray<TouchCollision> }, ThreadTouchesError>;
  readonly release: (input: {
    readonly threadId: ThreadId;
  }) => Effect.Effect<{ readonly released: boolean }, ThreadTouchesError>;
  readonly snapshot: (
    query?: ThreadTouchesListQuery,
  ) => Effect.Effect<ThreadTouchesSnapshotResult, ThreadTouchesError>;
}

const THREAD_ENDING_EVENTS = new Set(["thread.archived", "thread.deleted", "thread.settled"]);

async function readStore(filePath: string): Promise<ThreadTouchesStoreFile | null> {
  try {
    const parsed = JSON.parse(await NodeFSP.readFile(filePath, "utf8")) as ThreadTouchesStoreFile;
    return parsed.version === 1 && parsed.claims ? parsed : null;
  } catch {
    return null;
  }
}

async function writeStore(filePath: string, file: ThreadTouchesStoreFile): Promise<void> {
  const tmp = `${filePath}.${process.pid}.tmp`;
  await NodeFSP.writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  await NodeFSP.rename(tmp, filePath);
}

function prNumbersOf(shell: OrchestrationV2ThreadShell): number[] {
  const seen = new Set<number>();
  if (shell.linkedPullRequest) seen.add(shell.linkedPullRequest.number);
  if (shell.branchPullRequest) seen.add(shell.branchPullRequest.number);
  for (const link of shell.pullRequests ?? []) {
    seen.add(link.number);
  }
  return [...seen];
}

function isEndedShell(shell: OrchestrationV2ThreadShell): boolean {
  return (
    shell.archivedAt !== null ||
    shell.settledOverride === "settled" ||
    (shell.settledOverride !== "active" && shell.settledAt !== null)
  );
}

function toLiveContext(shell: OrchestrationV2ThreadShell): LiveThreadCollisionContext {
  const ended = isEndedShell(shell);
  const isLive =
    !ended &&
    (shell.status === "running" ||
      shell.status === "waiting" ||
      shell.activeRunId !== null ||
      shell.pendingRuntimeRequest !== null);
  return {
    id: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    branch: shell.branch,
    worktreePath: shell.worktreePath,
    status: shell.status,
    isLive,
    ended,
    prNumbers: prNumbersOf(shell),
    updatedAt: DateTime.formatIso(shell.updatedAt),
  };
}

export class ThreadTouchesService extends Context.Service<
  ThreadTouchesService,
  ThreadTouchesServiceShape
>()("t3/browne/ThreadTouchesService") {
  static readonly layer = Layer.effect(
    ThreadTouchesService,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const storePath = NodePath.join(config.stateDir, "browne-touches.json");
      const initial = yield* Effect.promise(() => readStore(storePath));

      const engine = new ThreadTouchesEngine(
        {
          persist: (file) => writeStore(storePath, file),
          now: () => Date.now(),
        },
        initial,
      );

      const followThread = Effect.fn("ThreadTouchesService.followThread")(function* (
        event: OrchestrationV2DomainEvent,
      ) {
        if (!event.type.startsWith("thread.") || !("payload" in event)) return;
        const payload = event.payload as {
          readonly id?: unknown;
          readonly archivedAt?: unknown;
          readonly settledOverride?: unknown;
          readonly settledAt?: unknown;
        };
        if (typeof payload.id !== "string") return;
        const ended =
          THREAD_ENDING_EVENTS.has(event.type) ||
          payload.archivedAt != null ||
          payload.settledOverride === "settled" ||
          (payload.settledOverride !== "active" && payload.settledAt != null);
        if (!ended) return;
        yield* Effect.promise(() => engine.release(payload.id as ThreadId));
      });

      yield* forkParked(
        Stream.runForEach(orchestrator.streamDomainEvents, followThread).pipe(
          Effect.catch((cause) => Effect.logWarning("thread-touches.events-failed", { cause })),
        ),
      );

      const readLiveContexts = (projectId?: ProjectId) =>
        projections
          .getShellSnapshot({
            location: "active",
            unsettledOnly: true,
            ...(projectId ? { projectId } : {}),
          })
          .pipe(
            Effect.map((snap) => snap.threads.map(toLiveContext)),
            Effect.mapError(
              (cause) =>
                new ThreadTouchesError({
                  kind: "internal",
                  detail: `Failed to read active threads: ${String(cause)}`,
                }),
            ),
          );

      return ThreadTouchesService.of({
        claim: Effect.fn("ThreadTouchesService.claim")(function* (input) {
          const shell = yield* projections.getThreadShell(input.threadId).pipe(
            Effect.mapError(
              (cause) =>
                new ThreadTouchesError({
                  kind: "internal",
                  detail: `Thread lookup failed: ${cause}`,
                }),
            ),
          );
          if (shell === null) {
            return yield* new ThreadTouchesError({
              kind: "not_found",
              detail: "Thread not found.",
            });
          }
          const claim = yield* Effect.tryPromise({
            try: () =>
              engine.claim({
                threadId: shell.id,
                projectId: shell.projectId,
                threadTitle: shell.title,
                branch: shell.branch,
                worktreePath: shell.worktreePath,
                touches: input.touches,
                note: input.note,
              }),
            catch: (cause) =>
              new ThreadTouchesError({
                kind: "invalid_input",
                detail: cause instanceof Error ? cause.message : String(cause),
              }),
          });
          const liveThreads = yield* readLiveContexts(shell.projectId);
          const collisions = engine.computeCollisions({
            targetThreadId: shell.id,
            projectId: shell.projectId,
            targetTouches: claim.touches,
            targetBranch: shell.branch,
            targetPrNumbers: prNumbersOf(shell),
            liveThreads,
          });
          return { claim, collisions };
        }),

        check: Effect.fn("ThreadTouchesService.check")(function* (input) {
          const shell =
            input.threadId === undefined
              ? null
              : yield* projections.getThreadShell(input.threadId).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ThreadTouchesError({
                        kind: "internal",
                        detail: `Thread lookup failed: ${cause}`,
                      }),
                  ),
                );
          if (input.threadId !== undefined && shell === null) {
            return yield* new ThreadTouchesError({
              kind: "not_found",
              detail: "Thread not found.",
            });
          }
          const resolvedProjectId = shell?.projectId ?? input.projectId;
          if (resolvedProjectId === undefined) {
            return { collisions: [] };
          }
          const existingClaim = input.threadId ? engine.get(input.threadId) : null;
          const liveThreads = yield* readLiveContexts(resolvedProjectId);
          const collisions = engine.computeCollisions({
            targetThreadId: input.threadId ?? ThreadId.make("__unclaimed__"),
            projectId: resolvedProjectId,
            targetTouches: input.touches ?? existingClaim?.touches ?? [],
            targetBranch: shell?.branch ?? null,
            targetPrNumbers: shell ? prNumbersOf(shell) : [],
            liveThreads,
          });
          return { collisions };
        }),

        release: Effect.fn("ThreadTouchesService.release")(function* (input) {
          const released = yield* Effect.tryPromise({
            try: () => engine.release(input.threadId),
            catch: (cause) => new ThreadTouchesError({ kind: "internal", detail: String(cause) }),
          });
          return { released };
        }),

        snapshot: Effect.fn("ThreadTouchesService.snapshot")(function* (query) {
          const liveThreads = yield* readLiveContexts(query?.projectId);
          const liveById = new Map(liveThreads.map((thread) => [thread.id as string, thread]));
          if (query?.projectId === undefined) {
            yield* Effect.promise(() => engine.pruneEnded(liveById)).pipe(Effect.ignore);
          }

          const claims = engine.list({
            projectId: query?.projectId,
            threadId: query?.threadId,
          });

          const collisionsByThreadId: Record<string, ReadonlyArray<TouchCollision>> = {};
          const candidates = new Map<string, LiveThreadCollisionContext>();

          for (const live of liveThreads) {
            if (live.ended) continue;
            if (query?.threadId !== undefined && live.id !== query.threadId) continue;
            candidates.set(live.id, live);
          }
          for (const claim of claims) {
            if (!candidates.has(claim.threadId)) {
              const live = liveById.get(claim.threadId);
              if (live?.ended === true) continue;
              candidates.set(claim.threadId, {
                id: claim.threadId,
                projectId: claim.projectId,
                title: live?.title ?? claim.threadTitle,
                branch: live?.branch ?? claim.branch,
                worktreePath: live?.worktreePath ?? claim.worktreePath,
                status: live?.status ?? "active",
                isLive: live?.isLive ?? false,
                ended: false,
                prNumbers: live?.prNumbers ?? [],
                updatedAt: claim.updatedAt,
              });
            }
          }

          for (const candidate of candidates.values()) {
            const claim = engine.get(candidate.id);
            const collisions = engine.computeCollisions({
              targetThreadId: candidate.id,
              projectId: candidate.projectId,
              targetTouches: claim?.touches ?? [],
              targetBranch: candidate.branch,
              targetPrNumbers: candidate.prNumbers,
              liveThreads,
            });
            if (collisions.length > 0) {
              collisionsByThreadId[candidate.id] = collisions;
            }
          }

          return { claims, collisionsByThreadId };
        }),
      });
    }),
  );
}
