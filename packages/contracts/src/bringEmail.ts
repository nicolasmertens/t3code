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

export const BringEmailInput = Schema.Struct({
  accountId: Schema.String,
  accountEmail: Schema.optional(Schema.String),
  mailThreadId: Schema.String,
  messageId: Schema.optional(Schema.String),
  subject: Schema.String,
  messages: Schema.Array(BringEmailMessage),
  prompt: Schema.optional(Schema.String),
  clientRequestId: Schema.optional(Schema.String),
});
export type BringEmailInput = typeof BringEmailInput.Type;

export const BringEmailResult = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  tags: Schema.Array(Schema.String),
  created: Schema.Boolean,
  dispatched: Schema.Boolean,
  deepLink: Schema.String,
});
export type BringEmailResult = typeof BringEmailResult.Type;
