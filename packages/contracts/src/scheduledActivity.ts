import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const ScheduledActivityRunStatus = Schema.Literals([
  "running",
  "succeeded",
  "failed",
  "interrupted",
  "cancelled",
  "queued",
  "waiting",
  "needs_attention",
]);
export type ScheduledActivityRunStatus = typeof ScheduledActivityRunStatus.Type;

export const ScheduledActivityTriggerKind = Schema.Literals([
  "fixed_time",
  "interval",
  "once",
  "webhook",
]);
export type ScheduledActivityTriggerKind = typeof ScheduledActivityTriggerKind.Type;

export const ScheduledActivityEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  taskId: ScheduledTaskId,
  taskTitle: Schema.String,
  projectId: Schema.NullOr(ProjectId),
  threadId: Schema.NullOr(ThreadId),
  threadTitle: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(TrimmedNonEmptyString),
  startedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
  durationMs: Schema.NullOr(Schema.Number),
  status: ScheduledActivityRunStatus,
  triggerKind: ScheduledActivityTriggerKind,
  provider: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  summary: Schema.NullOr(Schema.String),
  promptPreview: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type ScheduledActivityEntry = typeof ScheduledActivityEntry.Type;

export const ScheduledActivityQueryInput = Schema.Struct({
  from: Schema.optional(IsoDateTime),
  to: Schema.optional(IsoDateTime),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
});
export type ScheduledActivityQueryInput = typeof ScheduledActivityQueryInput.Type;

export const ScheduledActivityResult = Schema.Struct({
  entries: ForwardCompatibleArray(ScheduledActivityEntry),
  timeZone: TrimmedNonEmptyString,
});
export type ScheduledActivityResult = typeof ScheduledActivityResult.Type;
