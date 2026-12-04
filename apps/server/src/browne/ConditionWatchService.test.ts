// @effect-diagnostics nodeBuiltinImport:off globalDate:off - tests file-store persistence and ConditionWatchService lifecycle.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it as effectIt } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import { it } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ServerActivation } from "../serverActivation.ts";
import type { ConditionWatchStoreFile } from "./conditionWatchEngine.ts";
import {
  ConditionWatchService,
  createSerializedStoreWriter,
  readConditionWatchStore,
} from "./ConditionWatchService.ts";

const modelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "test-model",
};

const testRandom = SecureRandom.make((size) => new Uint8Array(size).fill(7));

describe("createSerializedStoreWriter", () => {
  it("serializes concurrent writes atomically without leaving temp files", async () => {
    const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-cw-store-"));
    try {
      const storePath = NodePath.join(tempDir, "condition-watches.json");
      const writeStore = createSerializedStoreWriter(storePath);
      const makeFile = (seq: number): ConditionWatchStoreFile => ({
        version: 1,
        watches: {
          "thread-1": {
            threadId: ThreadId.make("thread-1"),
            condition: `Condition #${seq}`,
            threadTitle: "VAT check",
            sources: ["email"],
            judge: "standard",
            hints: null,
            createdAt: "2026-12-02T15:00:00.000Z",
            maxWaitUntil: "2026-12-09T15:00:00.000Z",
            status: "active",
            endedAt: null,
            lastCheckedAt: null,
            afterSignalId: seq,
            held: [],
            fired: null,
            lastError: null,
            judgeCallTimes: [],
          },
        },
      });

      await Promise.all(
        Array.from({ length: 20 }, (_unused, index) => writeStore(makeFile(index + 1))),
      );

      const loaded = await readConditionWatchStore(storePath);
      expect(loaded?.version).toBe(1);
      expect(loaded?.watches["thread-1"]?.condition).toBe("Condition #20");
      expect(loaded?.watches["thread-1"]?.afterSignalId).toBe(20);
      const dirEntries = await NodeFSP.readdir(tempDir);
      expect(dirEntries).toEqual(["condition-watches.json"]);
    } finally {
      await NodeFSP.rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("ConditionWatchService validation", () => {
  const makeServiceLayer = (shells: Record<string, Partial<OrchestrationV2ThreadShell> | null>) => {
    const serverConfigLayer = ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-cw-svc-",
    }).pipe(Layer.provide(NodeServices.layer));
    return ConditionWatchService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(ServerActivation, Effect.never),
          serverConfigLayer,
          Layer.mock(ServerEnvironment.ServerEnvironmentIdentity)({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("env-test")),
          }),
          Layer.mock(ProjectionStoreV2.ProjectionStoreV2)({
            getThreadShell: (threadId) =>
              Effect.succeed((shells[threadId] ?? null) as OrchestrationV2ThreadShell | null),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: () => Effect.die(new Error("unexpected dispatch")),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.empty,
          }),
          Layer.succeed(SecureRandom.SecureRandom, testRandom),
        ),
      ),
    );
  };

  effectIt.effect("rejects missing, deleted, and archived threads on create", () => {
    const now = DateTime.makeUnsafe("2026-12-02T15:00:00.000Z");
    const deletedId = ThreadId.make("thread-deleted");
    const archivedId = ThreadId.make("thread-archived");
    const missingId = ThreadId.make("thread-missing");

    const layer = makeServiceLayer({
      [deletedId]: { id: deletedId, deletedAt: now, archivedAt: null },
      [archivedId]: { id: archivedId, deletedAt: null, archivedAt: now },
    });

    return Effect.gen(function* () {
      const service = yield* ConditionWatchService;
      const maxWaitUntil = IsoDateTime.make("2026-12-09T15:00:00.000Z");

      const missingExit = yield* Effect.exit(
        service.create({ threadId: missingId, condition: "Any reply", maxWaitUntil }),
      );
      expect(Exit.isFailure(missingExit)).toBe(true);
      if (Exit.isFailure(missingExit)) {
        expect(String(missingExit.cause)).toContain("Thread not found");
      }

      const deletedExit = yield* Effect.exit(
        service.create({ threadId: deletedId, condition: "Any reply", maxWaitUntil }),
      );
      expect(Exit.isFailure(deletedExit)).toBe(true);
      if (Exit.isFailure(deletedExit)) {
        expect(String(deletedExit.cause)).toContain("Thread not found");
      }

      const archivedExit = yield* Effect.exit(
        service.create({ threadId: archivedId, condition: "Any reply", maxWaitUntil }),
      );
      expect(Exit.isFailure(archivedExit)).toBe(true);
      if (Exit.isFailure(archivedExit)) {
        expect(String(archivedExit.cause)).toContain("archived thread");
      }
    }).pipe(Effect.provide(layer));
  });
});

describe("OrchestratorV2 thread.condition-watch.wake-notice", () => {
  effectIt.effect("appends an idempotent system_notice and ignores missing threads", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:cw-notice");

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd:create-cw-thread"),
        threadId,
        projectId: ProjectId.make("project:cw"),
        title: "Noel VAT thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });

      const noticeCommand = {
        type: "thread.condition-watch.wake-notice" as const,
        commandId: CommandId.make("cmd:cw-notice-1"),
        threadId,
        turnItemId: TurnItemId.make(`turn-item:condition-watch:${threadId}:103`),
        title: "Condition watch woke this thread",
        message: "Credit note arrived with updated VAT total.",
        conditionWatchWake: {
          signalId: 103,
          source: "email",
          occurredAt: IsoDateTime.make("2026-12-02T16:00:00.000Z"),
          summary: "Re: Double VAT | from Noel",
          excerpt: "Credit note attached.",
          reason: "Credit note arrived with updated VAT total.",
          eta: null,
          condition: "Any update on this VAT story",
          judge: "frontier" as const,
          heldCount: NonNegativeInt.make(1),
        },
      };

      yield* orchestrator.dispatch(noticeCommand);

      // Replay with the same turnItemId but a different commandId must be an idempotent no-op.
      yield* orchestrator.dispatch({
        ...noticeCommand,
        commandId: CommandId.make("cmd:cw-notice-2"),
      });

      const projection = yield* orchestrator.getThreadProjection(threadId);
      const wakeItems = projection.turnItems.filter(
        (item) => item.type === "system_notice" && item.conditionWatchWake !== undefined,
      );
      assert.lengthOf(wakeItems, 1);
      const item = wakeItems[0]!;
      assert.equal(item.type, "system_notice");
      if (item.type === "system_notice") {
        assert.equal(item.level, "info");
        assert.equal(item.conditionWatchWake?.signalId, 103);
        assert.equal(item.conditionWatchWake?.heldCount, 1);
      }

      // Missing thread is a clean no-op (no OrchestratorDispatchError).
      yield* orchestrator.dispatch({
        ...noticeCommand,
        commandId: CommandId.make("cmd:cw-notice-missing"),
        threadId: ThreadId.make("thread:does-not-exist"),
      });
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: "condition-watch-wake-notice" },
          ProviderAdapterRegistry.layerFromAdapters([]),
          { runEffectWorker: false },
        ),
      ),
    ),
  );
});
