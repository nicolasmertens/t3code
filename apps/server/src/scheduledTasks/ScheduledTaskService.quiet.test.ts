import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  type ScheduledTaskUpsertInput,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";
import { QuietTaskStore } from "./quietTaskStore.ts";

interface MockThreadState {
  snoozedUntil: DateTime.Utc | null;
  snoozedAt: DateTime.Utc | null;
  waitingOnAt: DateTime.Utc | null;
  settledOverride: "active" | "settled" | null;
  lastVisitedAt: DateTime.Utc | null;
}

function makeThreadManagementMock(
  projectId: ProjectId,
  options?: {
    readonly initialState?: Partial<MockThreadState>;
    readonly onDispatch?: (cmd: Record<string, unknown>) => Effect.Effect<void>;
    readonly onWaitForThread?: (runId: string) => Effect.Effect<{
      readonly status: "completed" | "failed";
      readonly completedAt: DateTime.Utc;
    }>;
  },
) {
  const dispatched: Array<Record<string, unknown>> = [];
  const sends: Array<{
    readonly threadId: ThreadId;
    readonly text: string;
    readonly preserveSnooze?: boolean;
  }> = [];
  const state: MockThreadState = {
    snoozedUntil: null,
    snoozedAt: null,
    waitingOnAt: null,
    settledOverride: null,
    lastVisitedAt: null,
    ...options?.initialState,
  };
  let nextRunSeq = 1;
  let lastRunId = "run:1";
  let lastMessageId = "message:1";

  const getShell = () =>
    ({
      id: ThreadId.make("thread:quiet"),
      projectId,
      archivedAt: null,
      deletedAt: null,
      ...state,
    }) as never;

  const layer = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: () => Effect.succeed(getShell()),
    getProjectThreadRecords: () =>
      Effect.succeed({
        runs: [{ id: lastRunId, status: "failed", userMessageId: lastMessageId }],
        messages: [{ id: lastMessageId, runId: lastRunId }],
        turnItems: [],
      } as never),
    dispatch: (command) => {
      const cmd = command as unknown as Record<string, unknown>;
      dispatched.push(cmd);
      const now = DateTime.makeUnsafe("2026-12-03T12:00:00.000Z");
      switch (cmd.type) {
        case "thread.snooze":
          state.snoozedUntil = DateTime.makeUnsafe(String(cmd.snoozedUntil));
          state.snoozedAt = now;
          state.waitingOnAt = null;
          break;
        case "thread.unsnooze":
          state.snoozedUntil = null;
          state.snoozedAt = null;
          break;
        case "thread.clear-waiting-on":
          state.waitingOnAt = null;
          break;
        case "thread.settle":
          state.settledOverride = "settled";
          state.snoozedUntil = null;
          state.snoozedAt = null;
          break;
        case "thread.unsettle":
          state.settledOverride = "active";
          break;
        case "thread.visit":
          state.lastVisitedAt = DateTime.makeUnsafe(String(cmd.visitedAt));
          break;
      }
      return (options?.onDispatch ? options.onDispatch(cmd) : Effect.void).pipe(
        Effect.as({ sequence: dispatched.length } as never),
      );
    },
    sendToThread: (input) => {
      const runId = `run:${nextRunSeq}`;
      nextRunSeq += 1;
      lastRunId = runId;
      lastMessageId = input.messageId;
      sends.push({
        threadId: input.threadId,
        text: input.text,
        ...(input.preserveSnooze === undefined ? {} : { preserveSnooze: input.preserveSnooze }),
      });
      return Effect.succeed({
        run: { id: runId, rootNodeId: "node:root", status: "running" },
      } as never);
    },
    waitForThread: (input) =>
      (options?.onWaitForThread
        ? options.onWaitForThread(input.runId ?? lastRunId)
        : Effect.succeed({
            status: "completed" as const,
            completedAt: DateTime.makeUnsafe("2026-12-03T12:01:00.000Z"),
          })
      ).pipe(
        Effect.map(
          (outcome) =>
            ({
              threadId: input.threadId,
              run: {
                id: input.runId,
                status: outcome.status,
                completedAt: outcome.completedAt,
                userMessageId: lastMessageId,
              },
              timedOut: false,
            }) as never,
        ),
      ),
  });

  return { dispatched, sends, state, layer };
}

function makeBaseInput(projectId: ProjectId, threadId: ThreadId): ScheduledTaskUpsertInput {
  return {
    id: ScheduledTaskId.make("task:quiet-test"),
    title: "Monitor payment receipt",
    prompt: "Check for confirmation",
    enabled: true,
    schedule: { type: "interval", everyMs: 60_000 },
    projectId,
    threadId,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    quiet: true,
    wakeOnCompletion: false,
  };
}

function buildQuietLayer(
  stateRoot: string,
  threadLayer: Layer.Layer<ThreadManagementService.ThreadManagementService>,
) {
  return ScheduledTaskService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(stateRoot, stateRoot).pipe(Layer.provide(NodeServices.layer)),
        ManagedPolicy.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        threadLayer,
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.succeed(false),
        }),
        NodeCrypto.layer,
        Scheduler.layer,
      ),
    ),
  );
}

it.effect("QuietTaskStore persists sidecar settings across reopen and deletes on removal", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "quiet-store-test-" });
    const store1 = yield* Effect.promise(() => QuietTaskStore.open(dir));
    const quietId = ScheduledTaskId.make("task:1");
    const defaultId = ScheduledTaskId.make("task:2");
    yield* Effect.promise(() =>
      store1.set(quietId, {
        quiet: true,
        precheckCommand: "  test -f /tmp/ready  ",
        wakeOnCompletion: true,
      }),
    );
    yield* Effect.promise(() =>
      store1.set(defaultId, { quiet: false, precheckCommand: null, wakeOnCompletion: false }),
    );

    const store2 = yield* Effect.promise(() => QuietTaskStore.open(dir));
    assert.deepEqual(store2.get(quietId), {
      quiet: true,
      precheckCommand: "test -f /tmp/ready",
      wakeOnCompletion: true,
    });
    assert.deepEqual(store2.get(defaultId), {
      quiet: false,
      precheckCommand: null,
      wakeOnCompletion: false,
    });

    yield* Effect.promise(() => store2.delete(quietId));
    const store3 = yield* Effect.promise(() => QuietTaskStore.open(dir));
    assert.isFalse(store3.get(quietId).quiet);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("precheck skip extends snooze without dispatching a turn", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-12-03T12:00:00.000Z"));
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "quiet-precheck-skip-" });
    const projectId = ProjectId.make("project:quiet");
    const threadId = ThreadId.make("thread:quiet");
    const mock = makeThreadManagementMock(projectId);
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const input = {
        ...makeBaseInput(projectId, threadId),
        precheckCommand: "exit 1",
      };
      const { task } = yield* service.upsert(input);
      assert.equal(task.quiet, true);
      assert.equal(task.precheckCommand, "exit 1");

      yield* service.runNow({ id: task.id });
      const updated = (yield* service.list()).tasks.find((candidate) => candidate.id === task.id);
      assert.equal(updated?.lastRunStatus, "succeeded");
      assert.lengthOf(mock.sends, 0);
      assert.isTrue(mock.dispatched.some((cmd) => cmd.type === "thread.snooze"));
      assert.isFalse(mock.dispatched.some((cmd) => cmd.type === "thread.unsnooze"));
    }).pipe(Effect.provide(buildQuietLayer(dir, mock.layer)));
  }).pipe(Effect.provide(Layer.mergeAll(SqlitePersistence.layerMemory, NodeServices.layer))),
);

it.effect("precheck error wakes the thread and records failure", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-12-03T12:00:00.000Z"));
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "quiet-precheck-err-" });
    const projectId = ProjectId.make("project:quiet");
    const threadId = ThreadId.make("thread:quiet");
    const mock = makeThreadManagementMock(projectId, {
      initialState: { snoozedUntil: DateTime.makeUnsafe("2026-12-04T00:00:00.000Z") },
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert({
        ...makeBaseInput(projectId, threadId),
        precheckCommand: "echo 'auth missing' >&2; exit 2",
      });

      yield* service.runNow({ id: task.id });
      const updated = (yield* service.list()).tasks.find((candidate) => candidate.id === task.id);
      assert.equal(updated?.lastRunStatus, "failed");
      assert.include(updated?.lastRunError ?? "", "Pre-check exited with code 2");
      assert.lengthOf(mock.sends, 0);
      assert.isTrue(mock.dispatched.some((cmd) => cmd.type === "thread.unsnooze"));
      assert.isTrue(mock.dispatched.some((cmd) => cmd.type === "thread.mark-unread"));
    }).pipe(Effect.provide(buildQuietLayer(dir, mock.layer)));
  }).pipe(Effect.provide(Layer.mergeAll(SqlitePersistence.layerMemory, NodeServices.layer))),
);

it.effect("quiet run preserves snooze and marks visited while enabled task continues", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-12-03T12:00:00.000Z"));
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "quiet-run-continue-" });
    const projectId = ProjectId.make("project:quiet");
    const threadId = ThreadId.make("thread:quiet");
    const ended = yield* Deferred.make<void>();
    const visited = yield* Deferred.make<void>();
    const mock = makeThreadManagementMock(projectId, {
      onDispatch: (cmd) =>
        cmd.type === "thread.visit"
          ? Deferred.succeed(visited, undefined).pipe(Effect.asVoid)
          : Effect.void,
      onWaitForThread: () =>
        Deferred.await(ended).pipe(
          Effect.as({
            status: "completed" as const,
            completedAt: DateTime.makeUnsafe("2026-12-03T12:01:00.000Z"),
          }),
        ),
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(makeBaseInput(projectId, threadId));

      const settled = yield* service.subscribeList().pipe(
        Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
        Stream.filter((current) => current?.lastRunStatus === "succeeded"),
        Stream.runHead,
        Effect.forkChild,
      );

      yield* service.runNow({ id: task.id });
      assert.lengthOf(mock.sends, 1);
      assert.equal(mock.sends[0]?.preserveSnooze, true);
      assert.include(mock.sends[0]?.text ?? "", "[Autopilot quiet run:");

      yield* Deferred.succeed(ended, undefined);
      yield* Fiber.join(settled);
      yield* Deferred.await(visited);

      assert.isNotNull(mock.state.snoozedUntil);
      assert.isTrue(mock.dispatched.some((cmd) => cmd.type === "thread.visit"));
      assert.isFalse(mock.dispatched.some((cmd) => cmd.type === "thread.unsnooze"));
      assert.isFalse(mock.dispatched.some((cmd) => cmd.type === "thread.settle"));
    }).pipe(Effect.provide(buildQuietLayer(dir, mock.layer)));
  }).pipe(Effect.provide(Layer.mergeAll(SqlitePersistence.layerMemory, NodeServices.layer))),
);

it.effect("failed quiet run wakes the thread", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-12-03T12:00:00.000Z"));
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "quiet-run-fail-" });
    const projectId = ProjectId.make("project:quiet");
    const threadId = ThreadId.make("thread:quiet");
    const ended = yield* Deferred.make<void>();
    const woken = yield* Deferred.make<void>();
    const mock = makeThreadManagementMock(projectId, {
      onDispatch: (cmd) =>
        cmd.type === "thread.mark-unread"
          ? Deferred.succeed(woken, undefined).pipe(Effect.asVoid)
          : Effect.void,
      onWaitForThread: () =>
        Deferred.await(ended).pipe(
          Effect.as({
            status: "failed" as const,
            completedAt: DateTime.makeUnsafe("2026-12-03T12:01:00.000Z"),
          }),
        ),
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(makeBaseInput(projectId, threadId));
      const failed = yield* service.subscribeList().pipe(
        Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
        Stream.filter((current) => current?.lastRunStatus === "failed"),
        Stream.runHead,
        Effect.forkChild,
      );

      yield* service.runNow({ id: task.id });
      yield* Deferred.succeed(ended, undefined);
      yield* Fiber.join(failed);
      yield* Deferred.await(woken);

      assert.isTrue(mock.dispatched.some((cmd) => cmd.type === "thread.unsnooze"));
      assert.isTrue(mock.dispatched.some((cmd) => cmd.type === "thread.mark-unread"));
    }).pipe(Effect.provide(buildQuietLayer(dir, mock.layer)));
  }).pipe(Effect.provide(Layer.mergeAll(SqlitePersistence.layerMemory, NodeServices.layer))),
);

it.effect.each([
  { wakeOnCompletion: false, expectsSettle: true },
  { wakeOnCompletion: true, expectsSettle: false },
] as const)(
  "self-disabled quiet task wakeOnCompletion=$wakeOnCompletion handles fruition cleanly",
  ({ wakeOnCompletion, expectsSettle }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-03T12:00:00.000Z"));
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({
        prefix: `quiet-complete-${wakeOnCompletion}-`,
      });
      const projectId = ProjectId.make("project:quiet");
      const threadId = ThreadId.make("thread:quiet");
      const started = yield* Deferred.make<void>();
      const ended = yield* Deferred.make<void>();
      const finalized = yield* Deferred.make<void>();
      const mock = makeThreadManagementMock(projectId, {
        onDispatch: (cmd) =>
          (expectsSettle ? cmd.type === "thread.settle" : cmd.type === "thread.mark-unread")
            ? Deferred.succeed(finalized, undefined).pipe(Effect.asVoid)
            : Effect.void,
        onWaitForThread: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(ended)),
            Effect.as({
              status: "completed" as const,
              completedAt: DateTime.makeUnsafe("2026-12-03T12:01:00.000Z"),
            }),
          ),
      });
      yield* Effect.gen(function* () {
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const { task } = yield* service.upsert({
          ...makeBaseInput(projectId, threadId),
          wakeOnCompletion,
        });
        const finished = yield* service.subscribeList().pipe(
          Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
          Stream.filter(
            (current) => current?.enabled === false && current.lastRunStatus === "succeeded",
          ),
          Stream.runHead,
          Effect.forkChild,
        );

        yield* service.runNow({ id: task.id });
        yield* Deferred.await(started);
        yield* service.setEnabled({ id: task.id, enabled: false });
        yield* Deferred.succeed(ended, undefined);
        yield* Fiber.join(finished);
        yield* Deferred.await(finalized);

        if (expectsSettle) {
          assert.isTrue(mock.dispatched.some((cmd) => cmd.type === "thread.settle"));
          assert.isFalse(mock.dispatched.some((cmd) => cmd.type === "thread.unsnooze"));
        } else {
          assert.isFalse(mock.dispatched.some((cmd) => cmd.type === "thread.settle"));
          assert.isTrue(mock.dispatched.some((cmd) => cmd.type === "thread.unsnooze"));
          assert.isTrue(mock.dispatched.some((cmd) => cmd.type === "thread.mark-unread"));
        }
      }).pipe(Effect.provide(buildQuietLayer(dir, mock.layer)));
    }).pipe(Effect.provide(Layer.mergeAll(SqlitePersistence.layerMemory, NodeServices.layer))),
);
