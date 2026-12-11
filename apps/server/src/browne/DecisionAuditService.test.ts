// @effect-diagnostics nodeBuiltinImport:off - polling persisted test JSON in vi.waitFor.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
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
import { DecisionAuditService } from "./DecisionAuditService.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const REQUEST_ID = RuntimeRequestId.make("req-1");
const NOW = DateTime.makeUnsafe("2026-12-08T12:00:00.000Z");

function makeProjection(): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Ship release",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "feat/release",
      worktreePath: null,
      lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      activeProviderThreadId: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    checkpointScopes: [],
    checkpoints: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    turnItems: [
      {
        id: TurnItemId.make("item-1"),
        threadId: THREAD_ID,
        runId: null,
        nodeId: NodeId.make("node-1"),
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: NOW,
        completedAt: NOW,
        updatedAt: NOW,
        type: "user_input_request",
        requestId: REQUEST_ID,
        questions: [
          {
            id: "rollout",
            header: "Rollout",
            question: "Ready to deploy?",
            options: [
              { label: "Deploy now (Recommended)", description: "Push to prod" },
              { label: "Wait", description: "Hold" },
            ],
          },
        ],
      },
    ],
    plans: [],
    contextHandoffs: [],
    contextTransfers: [],
    queuedMessages: [],
    updatedAt: NOW,
  } as unknown as OrchestrationV2ThreadProjection;
}

it.live("captures resolved user_input runtime requests and manual decision records", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const tmpDir = yield* fs.makeTempDirectory({ prefix: "browne-decisions-svc-" });
    const eventQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const projection = makeProjection();

    const layer = DecisionAuditService.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(tmpDir, { prefix: "browne-decisions-" })),
      Layer.provide(
        Layer.mock(ProjectionStoreV2.ProjectionStoreV2)({
          getThreadProjection: () => Effect.succeed(projection),
          getThreadShell: () =>
            Effect.succeed({
              ...projection.thread,
              activeRunId: null,
              latestVisibleMessage: null,
              hasActionableProposedPlan: false,
              itemCount: 0,
              visibleItemCount: 0,
              status: "idle",
              pendingRuntimeRequest: null,
              latestRunId: null,
              latestRunRequestedAt: null,
              latestRunStartedAt: null,
              latestRunCompletedAt: null,
              latestUserMessageAt: null,
            } as unknown as OrchestrationV2ThreadProjection["thread"] & never),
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
      const decisions = yield* DecisionAuditService;

      yield* Queue.offer(eventQueue, {
        eventId: EventId.make("evt-dec-1"),
        sequence: 1,
        threadId: THREAD_ID,
        occurredAt: NOW,
        type: "runtime-request.updated",
        payload: {
          id: REQUEST_ID,
          nodeId: NodeId.make("node-1"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "resolved",
          responseCapability: { type: "message" },
          createdAt: NOW,
          resolvedAt: NOW,
          answers: { rollout: "Deploy now (Recommended)" },
        },
      } as unknown as OrchestrationV2DomainEvent);

      yield* Effect.promise(() =>
        vi.waitFor(async () => {
          const raw = await NodeFSP.readFile(
            NodePath.join(config.stateDir, "browne-decisions.json"),
            "utf8",
          ).catch(() => "");
          expect(raw).toContain("Deploy now");
        }),
      );

      yield* decisions.record({
        threadId: THREAD_ID,
        summary: "Keep manual approval for billing migrations",
      });

      const list = yield* decisions.list({ projectId: PROJECT_ID });
      expect(list.decisions).toHaveLength(2);
      const captured = list.decisions.find((d) => d.source === "user_input");
      expect(captured?.summary).toBe("Rollout: Deploy now (Recommended)");
      expect(captured?.entries[0]?.recommended).toBe("Deploy now");
      expect(captured?.entries[0]?.options).toEqual(["Deploy now", "Wait"]);
    }).pipe(
      Effect.provide(layer),
      Effect.ensuring(fs.remove(tmpDir, { recursive: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
