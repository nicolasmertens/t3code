import * as Schema from "effect/Schema";

export const DiscussEmailsScope = Schema.Literals(["core", "all"]);
export type DiscussEmailsScope = typeof DiscussEmailsScope.Type;

export const DiscussEmailsSourceKind = Schema.Literals(["postroom", "journal", "offline"]);
export type DiscussEmailsSourceKind = typeof DiscussEmailsSourceKind.Type;

export const DiscussEmailsBucket = Schema.Literals(["urgent", "decision", "follow_up"]);
export type DiscussEmailsBucket = typeof DiscussEmailsBucket.Type;

export const DiscussEmailItem = Schema.Struct({
  id: Schema.String,
  postroomEmailId: Schema.optional(Schema.String),
  account: Schema.String,
  subject: Schema.String,
  from: Schema.String,
  date: Schema.String,
  snippet: Schema.String,
  bucket: DiscussEmailsBucket,
  score: Schema.Number,
  reasons: Schema.Array(Schema.String),
  unreadCount: Schema.Number,
  flagged: Schema.Boolean,
  hasAttachments: Schema.Boolean,
  waitingDays: Schema.optional(Schema.Number),
  deadline: Schema.optional(Schema.NullOr(Schema.String)),
  amount: Schema.optional(Schema.NullOr(Schema.String)),
  realm: Schema.optional(Schema.String),
  victorAllowlisted: Schema.Boolean,
});
export type DiscussEmailItem = typeof DiscussEmailItem.Type;

export const PrepareDiscussEmailsInput = Schema.Struct({
  scope: Schema.optional(DiscussEmailsScope),
  limit: Schema.optional(Schema.Number),
});
export type PrepareDiscussEmailsInput = typeof PrepareDiscussEmailsInput.Type;

export const PrepareDiscussEmailsResult = Schema.Struct({
  generatedAt: Schema.String,
  title: Schema.String,
  prompt: Schema.String,
  primarySource: DiscussEmailsSourceKind,
  degradedNotes: Schema.Array(Schema.String),
  accountsChecked: Schema.Array(Schema.String),
  totalCandidates: Schema.Number,
  items: Schema.Array(DiscussEmailItem),
});
export type PrepareDiscussEmailsResult = typeof PrepareDiscussEmailsResult.Type;

/** Used when the server could not pre-fetch a digest; the agent reads Postroom-server itself. */
export function buildFallbackDiscussEmailsPrompt(scope: DiscussEmailsScope = "core"): string {
  const scopeNote =
    scope === "core"
      ? "Focus on Nick's core accounts (nicolas@mrtns.io, nicolas@nicolasmertens.com, nick@mrtns.us, nicolas@stylecom.be)."
      : "Check all configured accounts on Postroom-server (including mubotoys.com and peopleand.tech).";

  return [
    "Fetch Nick's most urgent and important emails right now so we can triage and discuss them.",
    "",
    scopeNote,
    "- Postroom-server (Stalwart on mx1) is the only mail source; never read from or open a mail client. Read live inbox mail with `ssh maxbook '~/dev/40-bin/postroom-search --json --since <10 days ago>'`, plus recent `~/system-architecture/data/mail/triage/decisions.jsonl` on `maxbook` and open mail/waiting loops in `/srv/journal/planner/primary/now.json` on `journal`.",
    "- Open with a crisp, mobile-scannable briefing grouped into **Urgent / Act now**, **Needs your decision**, and **Follow-ups (incl. Victor candidates)**, then ask Nick which item(s) to open or draft.",
    "- Follow `~/.agents/skills/nick-email/SKILL.md`, `~/.grok/rules/mail-stalwart-client.md`, `~/.grok/rules/mail-from-aliases.md`, and `~/.grok/rules/mail-follow-up-owned.md`: read-only on launch, drafts only in chat + Postroom-server Drafts, and never send email without Nick's explicit instruction in this thread.",
  ].join("\n");
}
