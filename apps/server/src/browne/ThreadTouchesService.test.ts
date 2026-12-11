// @effect-diagnostics nodeBuiltinImport:off - polling persisted test JSON in vi.waitFor.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  EventId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import { ThreadTouchesService } from "./ThreadTouchesService.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");
const NOW = DateTime.makeUnsafe("2026-12-08T12:00:00.000Z");

function makeShell(overrides: Partial<OrchestrationV2ThreadShell>): OrchestrationV2ThreadShell {
  return {
    id: THREAD_A,
    projectId: PROJECT_ID,
    title: "Thread A",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: "/wt/a",
    activeProviderThreadId: null,
    lineage: { rootThreadId: THREAD_A, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: "feat/a",
    linkedPullRequest: null,
    status: "running",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

it.live("persists claims, returns live collisions, and auto-releases when a thread settles", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const tmpDir = yield* fs.makeTempDirectory({ prefix: "browne-touches-svc-" });
    const eventQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();

    const shellA = makeShell({
      id: THREAD_A,
      title: "Fix server",
      branch: "feat/server",
      linkedPullRequest: {
        projectId: PROJECT_ID,
        repository: "nicolasmertens/t3code",
        number: 42,
        url: "https://github.com/nicolasmertens/t3code/pull/42",
      },
    });
    const shellB = makeShell({
      id: THREAD_B,
      title: "Fix sidebar",
      branch: "feat/sidebar",
      linkedPullRequest: {
        projectId: PROJECT_ID,
        repository: "nicolasmertens/t3code",
        number: 42,
        url: "https://github.com/nicolasmertens/t3code/pull/42",
      },
    });
    const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
      [THREAD_A, shellA],
      [THREAD_B, shellB],
    ]);

    const layer = ThreadTouchesService.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(tmpDir, { prefix: "browne-touches-" })),
      Layer.provide(
        Layer.mock(ProjectionStoreV2.ProjectionStoreV2)({
          getThreadShell: (id) => Effect.succeed(shells.get(id) ?? null),
          getShellSnapshot: () =>
            Effect.succeed({
              schemaVersion: 1,
              snapshotSequence: 1,
              threads: [...shells.values()],
              archivedThreads: [],
            }),
        }),
      ),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.fromQueue(eventQueue),
        }),
      ),
    );

    yield* Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const touches = yield* ThreadTouchesService;
      const first = yield* touches.claim({
        threadId: THREAD_A,
        touches: ["apps/server/src/browne/**"],
        note: "Working on Browne services",
      });
      expect(first.claim.touches).toEqual(["apps/server/src/browne/**"]);

      const second = yield* touches.claim({
        threadId: THREAD_B,
        touches: ["apps/server/src/browne/Service.ts", "#42"],
      });
      expect(second.collisions.map((c) => [c.otherThreadId, c.reason])).toEqual([
        [THREAD_A, "declared_touch"],
        [THREAD_A, "linked_pr"],
      ]);

      const snap = yield* touches.snapshot();
      expect(snap.claims).toHaveLength(2);
      expect(snap.collisionsByThreadId[THREAD_A]?.length).toBeGreaterThan(0);

      // Emit thread.settled for THREAD_A and verify auto-release.
      yield* Queue.offer(eventQueue, {
        eventId: EventId.make("evt-1"),
        sequence: 1,
        threadId: THREAD_A,
        occurredAt: NOW,
        type: "thread.settled",
        payload: { id: THREAD_A, settledAt: NOW },
      } as unknown as OrchestrationV2DomainEvent);

      yield* Effect.promise(() =>
        vi.waitFor(async () => {
          const raw = await NodeFSP.readFile(
            NodePath.join(config.stateDir, "browne-touches.json"),
            "utf8",
          ).catch(() => "");
          expect(raw).toContain(THREAD_B);
          expect(raw).not.toContain(THREAD_A);
        }),
      );

      const afterSettle = yield* touches.snapshot();
      expect(afterSettle.claims.map((c) => c.threadId)).toEqual([THREAD_B]);
    }).pipe(
      Effect.provide(layer),
      Effect.ensuring(fs.remove(tmpDir, { recursive: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
