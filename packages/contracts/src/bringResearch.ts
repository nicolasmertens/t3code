import * as Schema from "effect/Schema";

import { EnvironmentId, ProjectId, ThreadId } from "./baseSchemas.ts";

export const BringResearchInput = Schema.Struct({
  url: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  source: Schema.optional(Schema.String),
  clientRequestId: Schema.optional(Schema.String),
});
export type BringResearchInput = typeof BringResearchInput.Type;

export const BringResearchResult = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  title: Schema.String,
  canonicalUrl: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  created: Schema.Boolean,
  dispatched: Schema.Boolean,
  deepLink: Schema.String,
});
export type BringResearchResult = typeof BringResearchResult.Type;
