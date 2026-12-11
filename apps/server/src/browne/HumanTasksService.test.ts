import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { HumanTasksService } from "./HumanTasksService.ts";

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const NOW = DateTime.makeUnsafe("2026-12-08T12:00:00.000Z");

function makeShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Stripe tax",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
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
    branch: null,
    linkedPullRequest: null,
    status: "idle",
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
    waitingOnAt: NOW,
    pinnedAt: null,
    ...overrides,
  };
}

it.live("creates quiet tasks, clears waitingOn, and wakes the linked thread on completion", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const tmpDir = yield* fs.makeTempDirectory({ prefix: "browne-tasks-svc-" });
    const dispatched: Array<unknown> = [];
    const sentMessages: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];

    const layer = HumanTasksService.layer.pipe(
      Layer.provide(ServerConfig.layerTest(tmpDir, { prefix: "browne-tasks-" })),
      Layer.provide(
        Layer.mock(ProjectionStoreV2.ProjectionStoreV2)({
          getThreadShell: (id) => Effect.succeed(id === THREAD_ID ? makeShell() : null),
        }),
      ),
      Layer.provide(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          dispatch: (cmd) =>
            Effect.sync(() => {
              dispatched.push(cmd);
              return { sequence: 1, storedEvents: [] };
            }),
          sendToThread: (input) =>
            Effect.sync(() => {
              sentMessages.push({ threadId: input.threadId, text: input.text });
              return {} as never;
            }),
        }),
      ),
    );

    yield* Effect.gen(function* () {
      const tasks = yield* HumanTasksService;
      const created = yield* tasks.create(
        {
          title: "Approve W-8BEN form",
          details: "Log in to Stripe dashboard and accept tax form.",
          actionUrl: "https://dashboard.stripe.com",
          threadId: THREAD_ID,
          markThreadWaiting: true,
        },
        { createdBy: "agent" },
      );

      expect(created.task.status).toBe("open");
      expect(created.task.projectId).toBe(PROJECT_ID);

      const completed = yield* tasks.complete({
        taskId: created.task.id,
        note: "Submitted PDF",
      });

      expect(completed.task.status).toBe("completed");
      expect(completed.task.wakeStatus).toBe("sent");
      expect(
        dispatched.some((cmd) => (cmd as { type: string }).type === "thread.clear-waiting-on"),
      ).toBe(true);
      expect(sentMessages).toEqual([
        {
          threadId: THREAD_ID,
          text: "[Your task completed] Approve W-8BEN form\n\nNote: Submitted PDF",
        },
      ]);
    }).pipe(
      Effect.provide(layer),
      Effect.ensuring(fs.remove(tmpDir, { recursive: true }).pipe(Effect.ignore)),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
