import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Fleet signal sources a condition watch can read (Browne). */
export const ConditionWatchSource = Schema.Literals([
  "email",
  "whatsapp",
  "imessage",
  "call",
  "call-digest",
  "recording",
  "calendar_event",
  "apple-note",
  "contact",
  "x-bookmark",
  "bank_tx",
]);
export type ConditionWatchSource = typeof ConditionWatchSource.Type;

export const ConditionWatchStatus = Schema.Literals(["active", "fired", "expired", "cancelled"]);
export type ConditionWatchStatus = typeof ConditionWatchStatus.Type;

export const ConditionWatchVerdict = Schema.Literals(["unrelated", "holding", "substantive"]);
export type ConditionWatchVerdict = typeof ConditionWatchVerdict.Type;

export const ConditionWatchAction = Schema.Literals(["wake_user", "run_agent"]);
export type ConditionWatchAction = typeof ConditionWatchAction.Type;

export const ConditionWatchObservation = Schema.Struct({
  signalId: Schema.Number,
  source: Schema.String,
  occurredAt: Schema.NullOr(IsoDateTime),
  summary: Schema.String,
  excerpt: Schema.String,
  verdict: ConditionWatchVerdict,
  reason: Schema.String,
  eta: Schema.NullOr(Schema.String),
  judgedAt: IsoDateTime,
});
export type ConditionWatchObservation = typeof ConditionWatchObservation.Type;

export const ConditionWatchView = Schema.Struct({
  threadId: ThreadId,
  condition: Schema.String,
  sources: Schema.Array(ConditionWatchSource),
  status: ConditionWatchStatus,
  /** "frontier" when the condition or a source is finance/tax and only frontier models judge. */
  judge: Schema.Literals(["frontier", "standard"]),
  createdAt: IsoDateTime,
  maxWaitUntil: IsoDateTime,
  lastCheckedAt: Schema.NullOr(IsoDateTime),
  endedAt: Schema.NullOr(IsoDateTime),
  held: Schema.Array(ConditionWatchObservation),
  fired: Schema.NullOr(ConditionWatchObservation),
  lastError: Schema.NullOr(Schema.String),
  action: Schema.optional(ConditionWatchAction),
  onMatchPrompt: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(4000)))),
  onTimeoutPrompt: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(4000)))),
  wakeOnCompletion: Schema.optional(Schema.Boolean),
});
export type ConditionWatchView = typeof ConditionWatchView.Type;

export const ConditionWatchCreateInput = Schema.Struct({
  threadId: ThreadId,
  condition: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  sources: Schema.optional(Schema.Array(ConditionWatchSource)),
  maxWaitUntil: IsoDateTime,
  action: Schema.optional(ConditionWatchAction),
  onMatchPrompt: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(4000)))),
  onTimeoutPrompt: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(4000)))),
  wakeOnCompletion: Schema.optional(Schema.Boolean),
});
export type ConditionWatchCreateInput = typeof ConditionWatchCreateInput.Type;

export const ConditionWatchThreadInput = Schema.Struct({ threadId: ThreadId });
export type ConditionWatchThreadInput = typeof ConditionWatchThreadInput.Type;

export const ConditionWatchResult = Schema.Struct({ watch: Schema.NullOr(ConditionWatchView) });
export type ConditionWatchResult = typeof ConditionWatchResult.Type;

export const ConditionWatchListResult = Schema.Struct({
  watches: Schema.Array(ConditionWatchView),
});
export type ConditionWatchListResult = typeof ConditionWatchListResult.Type;
