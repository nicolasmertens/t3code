import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const ThreadTouchClaim = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  threadTitle: Schema.String,
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  touches: Schema.Array(Schema.String),
  note: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
});
export type ThreadTouchClaim = typeof ThreadTouchClaim.Type;

export const TouchCollisionReason = Schema.Literals(["declared_touch", "linked_pr", "same_branch"]);
export type TouchCollisionReason = typeof TouchCollisionReason.Type;

export const TouchCollision = Schema.Struct({
  otherThreadId: ThreadId,
  otherThreadTitle: Schema.String,
  otherBranch: Schema.NullOr(Schema.String),
  otherWorktreePath: Schema.NullOr(Schema.String),
  otherStatus: Schema.String,
  reason: TouchCollisionReason,
  overlappingTouches: Schema.Array(Schema.String),
  otherNote: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
});
export type TouchCollision = typeof TouchCollision.Type;

export const ThreadTouchesListQuery = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  threadId: Schema.optionalKey(ThreadId),
});
export type ThreadTouchesListQuery = typeof ThreadTouchesListQuery.Type;

export const ThreadTouchesSnapshotResult = Schema.Struct({
  claims: Schema.Array(ThreadTouchClaim),
  collisionsByThreadId: Schema.Record(Schema.String, Schema.Array(TouchCollision)),
});
export type ThreadTouchesSnapshotResult = typeof ThreadTouchesSnapshotResult.Type;

export const ThreadTouchReleaseInput = Schema.Struct({
  threadId: ThreadId,
});
export type ThreadTouchReleaseInput = typeof ThreadTouchReleaseInput.Type;

export const ThreadTouchReleaseResult = Schema.Struct({
  released: Schema.Boolean,
});
export type ThreadTouchReleaseResult = typeof ThreadTouchReleaseResult.Type;

export const HumanTaskId = TrimmedNonEmptyString.pipe(Schema.brand("HumanTaskId"));
export type HumanTaskId = typeof HumanTaskId.Type;

export const HumanTaskStatus = Schema.Literals(["open", "completed", "dismissed"]);
export type HumanTaskStatus = typeof HumanTaskStatus.Type;

export const HumanTaskWakeStatus = Schema.Literals(["sent", "queued", "skipped", "failed"]);
export type HumanTaskWakeStatus = typeof HumanTaskWakeStatus.Type;

export const HumanTask = Schema.Struct({
  id: HumanTaskId,
  title: TrimmedNonEmptyString,
  details: Schema.NullOr(Schema.String),
  actionUrl: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  threadTitle: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(ProjectId),
  createdBy: Schema.Literals(["agent", "user"]),
  status: HumanTaskStatus,
  createdAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
  completionNote: Schema.NullOr(Schema.String),
  wakeStatus: Schema.NullOr(HumanTaskWakeStatus),
  wakeError: Schema.NullOr(Schema.String),
});
export type HumanTask = typeof HumanTask.Type;

export const HumanTaskListQuery = Schema.Struct({
  status: Schema.optionalKey(Schema.Literals(["open", "completed", "dismissed", "all"])),
  threadId: Schema.optionalKey(ThreadId),
  projectId: Schema.optionalKey(ProjectId),
});
export type HumanTaskListQuery = typeof HumanTaskListQuery.Type;

export const HumanTaskListResult = Schema.Struct({
  tasks: Schema.Array(HumanTask),
});
export type HumanTaskListResult = typeof HumanTaskListResult.Type;

export const HumanTaskCreateInput = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  details: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(4000)))),
  actionUrl: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(2000)))),
  threadId: Schema.optional(Schema.NullOr(ThreadId)),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  markThreadWaiting: Schema.optional(Schema.Boolean),
});
export type HumanTaskCreateInput = typeof HumanTaskCreateInput.Type;

export const HumanTaskCompleteInput = Schema.Struct({
  taskId: HumanTaskId,
  note: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(2000)))),
  wakeThread: Schema.optional(Schema.Boolean),
});
export type HumanTaskCompleteInput = typeof HumanTaskCompleteInput.Type;

export const HumanTaskIdInput = Schema.Struct({
  taskId: HumanTaskId,
});
export type HumanTaskIdInput = typeof HumanTaskIdInput.Type;

export const HumanTaskMutationResult = Schema.Struct({
  task: HumanTask,
});
export type HumanTaskMutationResult = typeof HumanTaskMutationResult.Type;

export const DecisionId = TrimmedNonEmptyString.pipe(Schema.brand("DecisionId"));
export type DecisionId = typeof DecisionId.Type;

export const DecisionSource = Schema.Literals(["user_input", "approval_feedback", "recorded"]);
export type DecisionSource = typeof DecisionSource.Type;

export const DecisionAnswerEntry = Schema.Struct({
  questionId: Schema.String,
  header: Schema.String,
  question: Schema.String,
  options: Schema.Array(Schema.String),
  recommended: Schema.NullOr(Schema.String),
  answer: Schema.String,
});
export type DecisionAnswerEntry = typeof DecisionAnswerEntry.Type;

export const DecisionRecord = Schema.Struct({
  id: DecisionId,
  threadId: ThreadId,
  projectId: ProjectId,
  threadTitle: Schema.String,
  branch: Schema.NullOr(Schema.String),
  requestId: Schema.NullOr(RuntimeRequestId),
  source: DecisionSource,
  summary: Schema.String,
  entries: Schema.Array(DecisionAnswerEntry),
  decidedBy: Schema.String,
  decidedAt: IsoDateTime,
});
export type DecisionRecord = typeof DecisionRecord.Type;

export const DecisionListQuery = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  threadId: Schema.optionalKey(ThreadId),
  since: Schema.optionalKey(IsoDateTime),
  q: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.FiniteFromString),
});
export type DecisionListQuery = typeof DecisionListQuery.Type;

export const DecisionListResult = Schema.Struct({
  decisions: Schema.Array(DecisionRecord),
});
export type DecisionListResult = typeof DecisionListResult.Type;

export const DecisionRecordInput = Schema.Struct({
  threadId: ThreadId,
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
  entries: Schema.optional(Schema.Array(DecisionAnswerEntry)),
  decidedBy: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
});
export type DecisionRecordInput = typeof DecisionRecordInput.Type;

export const DecisionRecordResult = Schema.Struct({
  decision: DecisionRecord,
});
export type DecisionRecordResult = typeof DecisionRecordResult.Type;
