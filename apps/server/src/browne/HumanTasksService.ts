// @effect-diagnostics nodeBuiltinImport:off globalDate:off - atomic JSON persistence and millisecond clock in the engine.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  CommandId,
  HumanTaskId,
  MessageId,
  type HumanTask,
  type HumanTaskCompleteInput,
  type HumanTaskCreateInput,
  type HumanTaskIdInput,
  type HumanTaskListQuery,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { HumanTasksEngine, type HumanTasksStoreFile } from "./humanTasksEngine.ts";

export class HumanTasksError extends Schema.TaggedError<HumanTasksError>()("HumanTasksError", {
  kind: Schema.Literals(["invalid_input", "not_found", "internal"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

export interface HumanTasksServiceShape {
  readonly list: (
    query?: HumanTaskListQuery,
  ) => Effect.Effect<{ readonly tasks: ReadonlyArray<HumanTask> }>;
  readonly create: (
    input: HumanTaskCreateInput,
    options?: { readonly createdBy?: "agent" | "user" | undefined },
  ) => Effect.Effect<{ readonly task: HumanTask }, HumanTasksError>;
  readonly complete: (
    input: HumanTaskCompleteInput,
  ) => Effect.Effect<{ readonly task: HumanTask }, HumanTasksError>;
  readonly reopen: (
    input: HumanTaskIdInput,
  ) => Effect.Effect<{ readonly task: HumanTask }, HumanTasksError>;
  readonly dismiss: (
    input: HumanTaskIdInput,
  ) => Effect.Effect<{ readonly task: HumanTask }, HumanTasksError>;
}

async function readStore(filePath: string): Promise<HumanTasksStoreFile | null> {
  try {
    const parsed = JSON.parse(await NodeFSP.readFile(filePath, "utf8")) as HumanTasksStoreFile;
    return parsed.version === 1 && parsed.tasks ? parsed : null;
  } catch {
    return null;
  }
}

async function writeStore(filePath: string, file: HumanTasksStoreFile): Promise<void> {
  const tmp = `${filePath}.${process.pid}.tmp`;
  await NodeFSP.writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  await NodeFSP.rename(tmp, filePath);
}

export class HumanTasksService extends Context.Service<HumanTasksService, HumanTasksServiceShape>()(
  "t3/browne/HumanTasksService",
) {
  static readonly layer = Layer.effect(
    HumanTasksService,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const storePath = NodePath.join(config.stateDir, "browne-human-tasks.json");
      const initial = yield* Effect.promise(() => readStore(storePath));

      const engine = new HumanTasksEngine(
        {
          persist: (file) => writeStore(storePath, file),
          now: () => Date.now(),
          newId: () => HumanTaskId.make(`task_${NodeCrypto.randomUUID().slice(0, 12)}`),
        },
        initial,
      );

      return HumanTasksService.of({
        list: Effect.fn("HumanTasksService.list")(function* (query) {
          return yield* Effect.sync(() => ({ tasks: engine.list(query) }));
        }),

        create: Effect.fn("HumanTasksService.create")(function* (input, options) {
          const shell =
            input.threadId != null
              ? yield* projections.getThreadShell(input.threadId).pipe(
                  Effect.mapError(
                    (cause) =>
                      new HumanTasksError({
                        kind: "internal",
                        detail: `Thread lookup failed: ${cause}`,
                      }),
                  ),
                )
              : null;

          if (input.threadId != null && shell === null) {
            return yield* new HumanTasksError({
              kind: "not_found",
              detail: "Thread not found.",
            });
          }

          const task = yield* Effect.tryPromise({
            try: () =>
              engine.create({
                title: input.title,
                details: input.details,
                actionUrl: input.actionUrl,
                threadId: shell?.id ?? input.threadId ?? null,
                threadTitle: shell?.title ?? null,
                projectId: shell?.projectId ?? input.projectId ?? null,
                createdBy: options?.createdBy ?? "user",
              }),
            catch: (cause) =>
              new HumanTasksError({
                kind: "invalid_input",
                detail: cause instanceof Error ? cause.message : String(cause),
              }),
          });

          if (input.markThreadWaiting === true && shell !== null && shell.waitingOnAt == null) {
            yield* threads
              .dispatch({
                type: "thread.wait-on",
                commandId: CommandId.make(`human-task:${task.id}:wait-on`),
                threadId: shell.id,
                reason: task.title.slice(0, 160),
              })
              .pipe(Effect.ignore);
          }

          return { task };
        }),

        complete: Effect.fn("HumanTasksService.complete")(function* (input) {
          const existing = engine.get(input.taskId);
          if (existing === null) {
            return yield* new HumanTasksError({
              kind: "not_found",
              detail: "Human task not found.",
            });
          }

          const shouldWake = input.wakeThread !== false && existing.threadId !== null;
          let task = yield* Effect.tryPromise({
            try: () =>
              engine.complete({
                taskId: input.taskId,
                note: input.note,
                wakeStatus: shouldWake ? null : "skipped",
                wakeError: null,
              }),
            catch: (cause) =>
              new HumanTasksError({
                kind: "internal",
                detail: cause instanceof Error ? cause.message : String(cause),
              }),
          });

          if (shouldWake && existing.threadId !== null) {
            const shell = yield* projections
              .getThreadShell(existing.threadId)
              .pipe(Effect.orElseSucceed(() => null));

            if (shell === null || shell.archivedAt !== null) {
              task = yield* Effect.promise(() =>
                engine.setWakeResult(task.id, { wakeStatus: "skipped", wakeError: null }),
              ).pipe(Effect.orElseSucceed(() => task));
              return { task };
            }

            if (shell.waitingOnAt != null) {
              const clearMs = yield* Clock.currentTimeMillis;
              yield* threads
                .dispatch({
                  type: "thread.clear-waiting-on",
                  commandId: CommandId.make(`human-task:${task.id}:clear-waiting:${clearMs}`),
                  threadId: shell.id,
                  reason: "user",
                })
                .pipe(Effect.ignore);
            }

            const noteText = input.note?.trim();
            const text = noteText
              ? `[Your task completed] ${existing.title}\n\nNote: ${noteText}`
              : `[Your task completed] ${existing.title}`;
            const wakeMs = yield* Clock.currentTimeMillis;
            const wakeToken = `${task.id}:wake:${wakeMs}`;
            const sendOutcome = yield* Effect.result(
              threads.sendToThread({
                projectId: shell.projectId,
                commandId: CommandId.make(`human-task:${wakeToken}`),
                threadId: shell.id,
                messageId: MessageId.make(`human-task:${wakeToken}`),
                text,
                attachments: [],
                mode: "auto",
                createdBy: "user",
                creationSource: "web",
              }),
            );

            if (sendOutcome._tag === "Success") {
              const wakeStatus = shell.activeRunId !== null ? "queued" : "sent";
              task = yield* Effect.promise(() =>
                engine.setWakeResult(task.id, { wakeStatus, wakeError: null }),
              ).pipe(Effect.orElseSucceed(() => task));
            } else {
              const wakeError =
                sendOutcome.failure instanceof Error
                  ? sendOutcome.failure.message
                  : String(sendOutcome.failure);
              task = yield* Effect.promise(() =>
                engine.setWakeResult(task.id, {
                  wakeStatus: "failed",
                  wakeError: wakeError.slice(0, 400),
                }),
              ).pipe(Effect.orElseSucceed(() => task));
            }
          }

          return { task };
        }),

        reopen: Effect.fn("HumanTasksService.reopen")(function* (input) {
          if (engine.get(input.taskId) === null) {
            return yield* new HumanTasksError({
              kind: "not_found",
              detail: "Human task not found.",
            });
          }
          const task = yield* Effect.tryPromise({
            try: () => engine.reopen(input.taskId),
            catch: (cause) =>
              new HumanTasksError({
                kind: "internal",
                detail: cause instanceof Error ? cause.message : String(cause),
              }),
          });
          return { task };
        }),

        dismiss: Effect.fn("HumanTasksService.dismiss")(function* (input) {
          if (engine.get(input.taskId) === null) {
            return yield* new HumanTasksError({
              kind: "not_found",
              detail: "Human task not found.",
            });
          }
          const task = yield* Effect.tryPromise({
            try: () => engine.dismiss(input.taskId),
            catch: (cause) =>
              new HumanTasksError({
                kind: "internal",
                detail: cause instanceof Error ? cause.message : String(cause),
              }),
          });
          return { task };
        }),
      });
    }),
  );
}
