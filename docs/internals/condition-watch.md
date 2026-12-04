# Condition watch (Browne)

A snoozed thread can carry a plain-language condition ("any update on the double VAT story"). The server
checks new fleet signals every five minutes and wakes the thread early only when one actually advances
the condition. The snooze's own wake time stays the backstop. Code: `apps/server/src/browne/` and
`packages/browne-core/src/conditionWatch.ts`; eval: `evals/condition-watch/`.

## Decisions that are easy to undo by accident

- **Browne fleet only.** Signals come from the fleet's canonical `signal.db` on host `journal`, read over
  SSH. A server without that host returns an error on create and the snooze still works.
- **Qualify before waking.** A free word match picks candidates; a model sorts each into unrelated,
  holding ("received", "still working on it, 3 more days") or substantive. Only substantive wakes.
  Holding items are kept and shown on the thread so nothing is silently dropped. When unsure, the judge
  wakes: a wrong wake costs a glance, a missed one defeats the feature.
- **Never read the fleet's own echoes.** Screen captures, agent transcripts, agent memory, handoffs,
  agent-run calendar entries and the user's own outgoing mail and messages are excluded in
  `isSelfSignal`. Without this a watch fires on its own thread within minutes, because those sources
  repeat the thread title and condition verbatim.
- **Fixed judge model, no fallback.** Finance and tax watches (and any watch over bank transactions or matching thread context) are
  judged by a frontier model only. The judge calls the Claude CLI directly instead of the shared
  text-generation service, because that service falls back to other models when one is unavailable.
  Judge failures distinguish systemic unavailability (401/403/429/quota/missing binary, paused and retried without spending hourly slots)
  from single poison rows (retried up to `MAX_ROW_JUDGE_ATTEMPTS = 3` times before moving to `failedCandidates` for user review).
- **Reliable wake delivery and transcript notice.** Substantive matches enter `pending_wake` first and transition to `fired`
  only after idempotent `thread.condition-watch.wake-notice` creation, thread unsnooze, and unread marking succeed; failed deliveries retry each tick.
- **Per-watch cursors, byte-bounded fetches, and hint retries.** Each distinct `afterSignalId` cursor is fetched separately with a 4 MiB byte cap
  (`truncated: true` avoids skipping past unread rows). Failed `deriveMatchHints` runs retry on `HINT_RETRY_INTERVAL_MS` rather than locking fallback hints,
  and candidate/judge prompts escape delimiter tags and include held updates plus balanced opening/latest thread context.
- **The watch follows its thread.** A new snooze time moves the max wait; waking, settling, archiving or
  deleting the thread ends the watch (including on startup reconciliation via `ConditionWatchEngine.reconcile`), while the watch's own
  `pending_wake` / `fired` transitions preserve the wake notice. Sidebar snoozed rows show active held-update counts and health warnings,
  and clicking the transcript wake notice sends the quoted signal into the thread to continue.
- **State is a serialized JSON file in the state dir**, written through an ordered temp-file queue rather than a migration,
  so the fork never collides with upstream migration numbers.
