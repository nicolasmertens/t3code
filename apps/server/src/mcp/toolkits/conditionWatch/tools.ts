import {
  ConditionWatchCreateInput,
  ConditionWatchResult,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ConditionWatchService from "../../../browne/ConditionWatchService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ConditionWatchService.ConditionWatchService,
  ],
};

const WatchConditionTool = Tool.make("watch_condition", {
  ...shared,
  description:
    "Watch fleet signals on a thread and keep it snoozed until `condition` matches or `maxWaitUntil` expires (default 7d). Omit `threadId` for this thread. Set `action: 'run_agent'` for quiet autopilot with optional `onMatchPrompt`, `onTimeoutPrompt`, and `wakeOnCompletion`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    condition: ConditionWatchCreateInput.fields.condition,
    sources: ConditionWatchCreateInput.fields.sources,
    maxWaitUntil: Schema.optional(ConditionWatchCreateInput.fields.maxWaitUntil),
    action: ConditionWatchCreateInput.fields.action,
    onMatchPrompt: ConditionWatchCreateInput.fields.onMatchPrompt,
    onTimeoutPrompt: ConditionWatchCreateInput.fields.onTimeoutPrompt,
    wakeOnCompletion: ConditionWatchCreateInput.fields.wakeOnCompletion,
  }),
  success: ConditionWatchResult,
}).annotate(Tool.Destructive, false);

const CancelConditionWatchTool = Tool.make("cancel_condition_watch", {
  ...shared,
  description: "Cancel the active condition watch on a thread. Omit `threadId` for this thread.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
  }),
  success: ConditionWatchResult,
}).annotate(Tool.Destructive, false);

export const ConditionWatchToolkit = Toolkit.make(WatchConditionTool, CancelConditionWatchTool);
