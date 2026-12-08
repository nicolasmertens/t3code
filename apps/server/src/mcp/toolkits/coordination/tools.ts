import {
  DecisionRecord,
  HumanTask,
  HumanTaskId,
  IsoDateTime,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  PositiveInt,
  ProjectId,
  ThreadId,
  ThreadTouchClaim,
  TouchCollision,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as DecisionAuditService from "../../../browne/DecisionAuditService.ts";
import * as HumanTasksService from "../../../browne/HumanTasksService.ts";
import * as ThreadTouchesService from "../../../browne/ThreadTouchesService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const CoordinationCollisionView = Schema.Struct({
  ...TouchCollision.fields,
  link: Schema.String,
});

const CoordinationTaskView = Schema.Struct({
  ...HumanTask.fields,
  link: Schema.optionalKey(Schema.String),
});

const CoordinationDecisionView = Schema.Struct({
  ...DecisionRecord.fields,
  link: Schema.String,
});

const commonDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
];

const ThreadTouchesTool = Tool.make("t3_thread_touches", {
  description:
    "Claim, check, release, or list active file/PR touches across parallel threads. Claim before editing shared files or PRs and heed collisions.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals(["claim", "check", "release", "list"]),
    threadId: Schema.optional(ThreadId),
    projectId: Schema.optional(ProjectId),
    touches: Schema.optional(Schema.Array(Schema.String)),
    note: Schema.optional(Schema.String),
  }),
  success: Schema.Union([
    Schema.Struct({
      claim: ThreadTouchClaim,
      collisions: Schema.Array(CoordinationCollisionView),
    }),
    Schema.Struct({
      collisions: Schema.Array(CoordinationCollisionView),
    }),
    Schema.Struct({
      released: Schema.Boolean,
    }),
    Schema.Struct({
      claims: Schema.Array(ThreadTouchClaim),
      collisionsByThreadId: Schema.Record(Schema.String, Schema.Array(CoordinationCollisionView)),
    }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...commonDependencies, ThreadTouchesService.ThreadTouchesService],
})
  .annotate(Tool.Title, "Coordinate file and PR touches")
  .annotate(Tool.Destructive, false);

const HumanTaskTool = Tool.make("t3_human_task", {
  description:
    "Create, list, complete, or dismiss quiet manual items in Your tasks (never buzzes phone). Checking one off wakes its linked thread.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals(["create", "list", "complete", "dismiss"]),
    title: Schema.optional(TrimmedNonEmptyString),
    details: Schema.optional(Schema.String),
    actionUrl: Schema.optional(Schema.String),
    threadId: Schema.optional(ThreadId),
    markThreadWaiting: Schema.optional(Schema.Boolean),
    taskId: Schema.optional(HumanTaskId),
    note: Schema.optional(Schema.String),
    status: Schema.optional(Schema.Literals(["open", "completed", "dismissed", "all"])),
  }),
  success: Schema.Union([
    Schema.Struct({ task: CoordinationTaskView }),
    Schema.Struct({ tasks: Schema.Array(CoordinationTaskView) }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...commonDependencies, HumanTasksService.HumanTasksService],
})
  .annotate(Tool.Title, "Manage quiet human tasks")
  .annotate(Tool.Destructive, false);

const DecisionsTool = Tool.make("t3_decisions", {
  description:
    "Query or record the human decision audit log across threads (useful to recover prior choices after compaction or rollover).",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals(["list", "record"]),
    projectId: Schema.optional(ProjectId),
    threadId: Schema.optional(ThreadId),
    since: Schema.optional(IsoDateTime),
    query: Schema.optional(Schema.String),
    limit: Schema.optional(PositiveInt),
    summary: Schema.optional(TrimmedNonEmptyString),
    question: Schema.optional(Schema.String),
    answer: Schema.optional(Schema.String),
    options: Schema.optional(Schema.Array(Schema.String)),
    recommended: Schema.optional(Schema.String),
    decidedBy: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Union([
    Schema.Struct({ decisions: Schema.Array(CoordinationDecisionView) }),
    Schema.Struct({ decision: CoordinationDecisionView }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...commonDependencies, DecisionAuditService.DecisionAuditService],
})
  .annotate(Tool.Title, "Query or record human decisions")
  .annotate(Tool.Destructive, false);

export const CoordinationToolkit = Toolkit.make(ThreadTouchesTool, HumanTaskTool, DecisionsTool);
