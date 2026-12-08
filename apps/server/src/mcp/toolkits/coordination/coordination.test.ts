import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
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
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as DecisionAuditService from "../../../browne/DecisionAuditService.ts";
import * as HumanTasksService from "../../../browne/HumanTasksService.ts";
import * as ThreadTouchesService from "../../../browne/ThreadTouchesService.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "../../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PROJECT_ID = ProjectId.make("project-coord");
const THREAD_A = ThreadId.make("thread-coord-a");
const THREAD_B = ThreadId.make("thread-coord-b");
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
    activeProviderThreadId: "prov-thread-a" as never,
    lineage: { rootThreadId: THREAD_A, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: "run-1" as never,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: "feat/a",
    linkedPullRequest: null,
    status: "running",
    activityRunStatus: "running",
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: "run-1" as never,
    latestRunRequestedAt: NOW,
    latestRunStartedAt: NOW,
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

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "coord-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "coord-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

function scopeFor(threadId: ThreadId): McpInvocationContext.McpInvocationScope {
  return {
    environmentId: EnvironmentId.make("env-coord"),
    requestNamespace: "session-coord",
    thread: {
      threadId,
      providerSessionId: "session-coord",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    issuedAt: 0,
    capabilities: new Set(["orchestration"]),
  };
}

function parseResult(result: McpSchema.CallToolResult): Record<string, unknown> {
  const first = result.content[0];
  if (first?.type !== "text") {
    throw new Error("Expected text MCP tool result");
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

it.live("t3_thread_touches, t3_human_task, and t3_decisions work end-to-end via MCP", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const tmpDir = yield* fs.makeTempDirectory({ prefix: "mcp-coord-test-" });
    const eventQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const sendCalls: Array<unknown> = [];

    const shellA = makeShell({ id: THREAD_A, title: "Server refactor" });
    const shellB = makeShell({ id: THREAD_B, title: "Web sidebar", branch: "feat/b" });
    const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
      [THREAD_A, shellA],
      [THREAD_B, shellB],
    ]);

    const baseLayer = Layer.mergeAll(
      ServerConfig.layerTest(tmpDir, { prefix: "mcp-coord-" }),
      NodeCrypto.layer,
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
      Layer.mock(Orchestrator.OrchestratorV2)({
        streamDomainEvents: Stream.fromQueue(eventQueue),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (id) => Effect.succeed(shells.get(id) ?? null),
        dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
        sendToThread: (input) =>
          Effect.sync(() => {
            sendCalls.push(input);
            return {} as never;
          }),
      }),
      Layer.mock(PeerForwarding.PeerForwarding)({}),
      Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
      Layer.mock(PeerLinks.PeerLinks)({}),
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    );

    const servicesLayer = Layer.mergeAll(
      ThreadTouchesService.ThreadTouchesService.layer,
      HumanTasksService.HumanTasksService.layer,
      DecisionAuditService.DecisionAuditService.layer,
    ).pipe(Layer.provideMerge(baseLayer));

    const layer = McpHttpServer.layerCoordinationToolkit.pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(servicesLayer),
    );

    yield* Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      const callAs = (threadId: ThreadId, name: string, args: Record<string, unknown>) =>
        mcp
          .callTool({ name, arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(threadId)),
            Effect.provideService(McpSchema.McpServerClient, mcpClient),
          );

      // 1. t3_thread_touches: claim on A, check & claim overlap on B, release on A.
      const claimA = parseResult(
        yield* callAs(THREAD_A, "t3_thread_touches", {
          action: "claim",
          touches: ["apps/server/src/browne/**", "#12"],
          note: "Working on coordination services",
        }),
      );
      expect(claimA.collisions).toEqual([]);

      const claimB = parseResult(
        yield* callAs(THREAD_B, "t3_thread_touches", {
          action: "claim",
          touches: ["apps/server/src/browne/Service.ts", "PR #12"],
        }),
      );
      const collisions = claimB.collisions as Array<{
        otherThreadId: string;
        reason: string;
        link: string;
      }>;
      expect(collisions).toHaveLength(1);
      expect(collisions[0]?.otherThreadId).toBe(THREAD_A);
      expect(collisions[0]?.link).toContain(THREAD_A);

      // 2. t3_human_task: create, list, complete (wakeThread defaults false for agent calls).
      const createdTask = parseResult(
        yield* callAs(THREAD_A, "t3_human_task", {
          action: "create",
          title: "Verify billing webhook in Stripe",
          actionUrl: "https://dashboard.stripe.com",
        }),
      );
      const task = createdTask.task as { id: string; status: string; link?: string };
      expect(task.status).toBe("open");
      expect(task.link).toContain(THREAD_A);

      const completedTask = parseResult(
        yield* callAs(THREAD_A, "t3_human_task", {
          action: "complete",
          taskId: task.id,
          note: "Handled directly",
        }),
      );
      expect((completedTask.task as { wakeStatus: string }).wakeStatus).toBe("skipped");
      expect(sendCalls).toHaveLength(0);

      // 3. t3_decisions: record and query back.
      const recorded = parseResult(
        yield* callAs(THREAD_A, "t3_decisions", {
          action: "record",
          question: "Deploy timing",
          answer: "Ship tonight",
          options: ["Ship tonight", "Wait"],
          recommended: "Ship tonight",
        }),
      );
      expect((recorded.decision as { summary: string }).summary).toBe(
        "Deploy timing: Ship tonight",
      );

      const listed = parseResult(
        yield* callAs(THREAD_B, "t3_decisions", {
          action: "list",
          query: "tonight",
        }),
      );
      const decisions = listed.decisions as Array<{ link: string; summary: string }>;
      expect(decisions).toHaveLength(1);
      expect(decisions[0]?.link).toContain(THREAD_A);
    }).pipe(
      Effect.provide(layer),
      Effect.ensuring(fs.remove(tmpDir, { recursive: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
