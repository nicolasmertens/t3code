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
- **Fixed judge model, no fallback.** Finance and tax watches (and any watch over bank transactions) are
  judged by a frontier model only. The judge calls the Claude CLI directly instead of the shared
  text-generation service, because that service falls back to other models when one is unavailable.
- **The watch follows its thread.** A new snooze time moves the max wait; waking, settling, archiving or
  deleting the thread ends the watch. The watch's own wake is recognized by its `fired` status.
- **Autopilot mode (`action: "run_agent"`).** Instead of waking the user directly on match, the watch can
  dispatch an agent turn (`onMatchPrompt`) with `preserveSnooze: true`, keeping the thread quietly in
  `Snoozed` (or flashing in `Working` while a run executes when the Working shelf is enabled) until the
  turn completes. An optional `onTimeoutPrompt` runs when `maxWaitUntil` expires. On completion with no
  remaining watch or active quiet schedule, the thread settles silently unless `wakeOnCompletion: true`,
  a run fails, or the agent calls `t3_thread_organize(action: "wake")`.
- **Agent MCP control.** Agents can inspect and manage watches and quiet schedules directly via
  `watch_condition`, `cancel_condition_watch`, `schedule_task` (`quiet`, `precheckCommand`,
  `wakeOnCompletion`), and `t3_thread_organize(action: "wake")`.
- **Quiet scheduled tasks.** Scheduled tasks with `quiet: true` also stay in `Snoozed` (or `Working`
  while executing), support an optional `precheckCommand` shell gate (exit `1` or JSON
  `{"wakeAgent":false}` skips silently and extends snooze; exit `0` runs the turn; exit `2+` or timeout
  alerts the thread), and persist their metadata in `browne-scheduled-task-quiet.json`.
- **State is JSON in the state dir**, not a migration (`condition-watches.json` and
  `browne-scheduled-task-quiet.json`), so the fork never collides with upstream migration numbers.
