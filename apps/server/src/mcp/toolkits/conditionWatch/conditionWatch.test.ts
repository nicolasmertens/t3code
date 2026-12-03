import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  type ConditionWatchCreateInput,
  type ConditionWatchView,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";

import {
  ConditionWatchError,
  ConditionWatchService,
} from "../../../browne/ConditionWatchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const environmentId = EnvironmentId.make("environment-condition-watch-test");
const threadId = ThreadId.make("thread-watch-caller");

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "condition-watch-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "condition-watch-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const callerScope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "provider:caller",
  thread: {
    threadId,
    providerSessionId: "provider:caller",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const makeView = (input: ConditionWatchCreateInput): ConditionWatchView => ({
  threadId: input.threadId,
  condition: input.condition,
  sources: input.sources ?? ["email"],
  status: "active",
  judge: "standard",
  createdAt: "2026-12-03T12:00:00.000Z",
  maxWaitUntil: input.maxWaitUntil,
  lastCheckedAt: null,
  endedAt: null,
  held: [],
  fired: null,
  lastError: null,
  ...(input.action === undefined ? {} : { action: input.action }),
  ...(input.onMatchPrompt === undefined ? {} : { onMatchPrompt: input.onMatchPrompt }),
  ...(input.onTimeoutPrompt === undefined ? {} : { onTimeoutPrompt: input.onTimeoutPrompt }),
  ...(input.wakeOnCompletion === undefined ? {} : { wakeOnCompletion: input.wakeOnCompletion }),
});

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

it.effect(
  "watch_condition and cancel_condition_watch forward options for the calling thread",
  () => {
    const created: Array<ConditionWatchCreateInput> = [];
    const cancelled: Array<ThreadId> = [];

    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const callTool = (name: string, args: Record<string, unknown>) =>
        server
          .callTool({ name, arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, callerScope),
            Effect.provideService(McpSchema.McpServerClient, client),
          );

      yield* TestClock.setTime(Date.parse("2026-12-03T12:00:00.000Z"));
      const basic = yield* callTool("watch_condition", {
        condition: "DocuSign arrives",
      });
      expect(basic.isError).toBe(false);
      expect(created).toHaveLength(1);
      expect(created[0]?.threadId).toBe(threadId);
      expect(created[0]?.condition).toBe("DocuSign arrives");
      expect(created[0]?.maxWaitUntil).toBe("2026-12-10T12:00:00.000Z");

      const autopilot = yield* callTool("watch_condition", {
        condition: "Vendor confirms invoice paid",
        sources: ["email", "bank_tx"],
        maxWaitUntil: "2099-01-01T00:00:00.000Z",
        action: "run_agent",
        onMatchPrompt: "Archive invoice PDF and finalize",
        onTimeoutPrompt: "Send polite payment reminder",
        wakeOnCompletion: true,
      });
      expect(autopilot.isError).toBe(false);
      expect(autopilot.structuredContent).toMatchObject({
        watch: {
          threadId,
          action: "run_agent",
          onMatchPrompt: "Archive invoice PDF and finalize",
          onTimeoutPrompt: "Send polite payment reminder",
          wakeOnCompletion: true,
        },
      });

      const past = yield* callTool("watch_condition", {
        condition: "Too late",
        maxWaitUntil: "2000-01-01T00:00:00.000Z",
      });
      expect(declaredFailure(past)).toMatchObject({ code: "invalid_request" });

      const cancelResult = yield* callTool("cancel_condition_watch", {});
      expect(cancelResult.isError).toBe(false);
      expect(cancelled).toEqual([threadId]);
    }).pipe(
      Effect.provide(
        McpHttpServer.layerConditionWatchToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
              getProjectThreadRecords: ({ threadId: id }) =>
                Effect.succeed(
                  McpToolAccessTestkit.idleThreadProjection(
                    McpToolAccessTestkit.liveThreadShell(id),
                  ),
                ),
            }),
          ),
          Layer.provide(
            Layer.mock(ConditionWatchService)({
              create: (input) => {
                created.push(input);
                return Effect.succeed({ watch: makeView(input) });
              },
              cancel: (input) => {
                cancelled.push(input.threadId);
                return Effect.succeed({ watch: null });
              },
            }),
          ),
        ),
      ),
    );
  },
);

it.effect("watch_condition maps ConditionWatchError cleanly", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({
        name: "watch_condition",
        arguments: { condition: "Missing thread check" },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, callerScope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(declaredFailure(result)).toMatchObject({
      code: "invalid_request",
      message: "Thread not found.",
    });
  }).pipe(
    Effect.provide(
      McpHttpServer.layerConditionWatchToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
            getProjectThreadRecords: ({ threadId: id }) =>
              Effect.succeed(
                McpToolAccessTestkit.idleThreadProjection(McpToolAccessTestkit.liveThreadShell(id)),
              ),
          }),
        ),
        Layer.provide(
          Layer.mock(ConditionWatchService)({
            create: () => Effect.fail(new ConditionWatchError({ detail: "Thread not found." })),
          }),
        ),
      ),
    ),
  ),
);
