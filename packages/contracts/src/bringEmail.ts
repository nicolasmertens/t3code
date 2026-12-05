import * as Schema from "effect/Schema";

import { EnvironmentId, ProjectId, ThreadId } from "./baseSchemas.ts";

export const BringEmailAttachment = Schema.Struct({
  name: Schema.String,
  contentType: Schema.optional(Schema.String),
  size: Schema.optional(Schema.Number),
  inline: Schema.optional(Schema.Boolean),
});
export type BringEmailAttachment = typeof BringEmailAttachment.Type;

export const BringEmailMessage = Schema.Struct({
  id: Schema.String,
  subject: Schema.String,
  from: Schema.String,
  to: Schema.Array(Schema.String),
  cc: Schema.optional(Schema.Array(Schema.String)),
  date: Schema.String,
  text: Schema.String,
  truncated: Schema.optional(Schema.Boolean),
  attachments: Schema.optional(Schema.Array(BringEmailAttachment)),
});
export type BringEmailMessage = typeof BringEmailMessage.Type;

export const BringEmailMode = Schema.Literals(["background", "interactive"]);
export type BringEmailMode = typeof BringEmailMode.Type;

export const BringEmailInput = Schema.Struct({
  accountId: Schema.String,
  accountEmail: Schema.optional(Schema.String),
  mailThreadId: Schema.String,
  messageId: Schema.optional(Schema.String),
  subject: Schema.String,
  messages: Schema.Array(BringEmailMessage),
  prompt: Schema.optional(Schema.String),
  mode: Schema.optional(BringEmailMode),
  clientRequestId: Schema.optional(Schema.String),
});
export type BringEmailInput = typeof BringEmailInput.Type;

export const BringEmailResult = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  tags: Schema.Array(Schema.String),
  background: Schema.Boolean,
  created: Schema.Boolean,
  dispatched: Schema.Boolean,
  deepLink: Schema.String,
});
export type BringEmailResult = typeof BringEmailResult.Type;

export const EmailThreadStatusQuery = Schema.Struct({
  accountId: Schema.String,
  mailThreadId: Schema.String,
});
export type EmailThreadStatusQuery = typeof EmailThreadStatusQuery.Type;

export const EmailThreadExchange = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  createdAt: Schema.String,
});
export type EmailThreadExchange = typeof EmailThreadExchange.Type;

export const EmailThreadStatus = Schema.Literals(["working", "needs_input", "failed", "done"]);
export type EmailThreadStatus = typeof EmailThreadStatus.Type;

export const EmailThreadStatusResult = Schema.Struct({
  found: Schema.Boolean,
  environmentId: EnvironmentId,
  threadId: Schema.optional(ThreadId),
  projectId: Schema.optional(ProjectId),
  projectTitle: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  background: Schema.optional(Schema.Boolean),
  settled: Schema.optional(Schema.Boolean),
  status: Schema.optional(EmailThreadStatus),
  statusDetail: Schema.optional(Schema.String),
  latestPrompt: Schema.optional(Schema.String),
  latestReply: Schema.optional(Schema.String),
  exchanges: Schema.optional(Schema.Array(EmailThreadExchange)),
  updatedAt: Schema.optional(Schema.String),
  deepLink: Schema.optional(Schema.String),
});
export type EmailThreadStatusResult = typeof EmailThreadStatusResult.Type;
