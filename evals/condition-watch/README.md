# condition-watch

Measures whether the Browne condition-watch judge wakes a snoozed thread only on a real update. Each
case is a watch (condition, thread title, match hints, optional thread context) and one incoming
message. The case runs the real prefilter and, when it passes, the real judge prompt through the Claude
CLI with the model the server would pick (`watchNeedsFrontierJudge`).

- `wake`: an answer, decision, figure, request for the user, change of plan, or a delay that breaks a
  deadline. Passes when most samples wake.
- `hold`: related but nothing new (acknowledgements, ETAs, auto-replies). Fails on any wake.
- `skip`: unrelated, or the fleet's own echo (screen captures, transcripts, agent-run calendar entries).
  Fails on any wake.

Pass bar: no false wakes and at least 90% of wake cases wake.

## Run

```sh
pnpm condition-watch --out runs/<name> [--samples 2] [--case <id>] [--model <id>]
```

Needs a logged-in `claude` CLI. A full run is about 50 judge calls, finance cases on the frontier model.

## Add a case

Add it to `cases.ts` with its source. Invent every person, company and amount; never paste real mail.
