#!/usr/bin/env node
// An eval script, not server code: it calls the Claude CLI the server uses and writes files.
// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalConsole:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { prefilterSignal, watchNeedsFrontierJudge } from "@browne/core/conditionWatch";

import {
  FRONTIER_JUDGE_MODEL,
  STANDARD_JUDGE_MODEL,
  judgeSignal,
} from "../../apps/server/src/browne/conditionWatchIo.ts";
import { cases, type Case } from "./cases.ts";
import { gradeCase, summarize, type Outcome } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "2" },
    concurrency: { type: "string", default: "4" },
  },
});
if (!values.out)
  throw new Error("Use --out <directory> [--model <id>] [--case <id>] [--samples n].");
const outDirectory = values.out;
const samples = Math.max(1, Number(values.samples));
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;

const modelFor = (entry: Case) =>
  values.model ??
  (watchNeedsFrontierJudge(entry.watch) ? FRONTIER_JUDGE_MODEL : STANDARD_JUDGE_MODEL);

async function runSample(entry: Case, index: number) {
  const row = {
    ...entry.message,
    id: index + 1,
    contentHash: null,
    occurredAt: Date.parse("2026-12-02T15:00:00Z"),
  };
  if (!prefilterSignal(entry.watch, row)) {
    return { outcome: "prefiltered" as Outcome, reason: "", eta: null as string | null };
  }
  const judgement = await judgeSignal({
    model: modelFor(entry),
    condition: entry.watch.condition,
    threadTitle: entry.watch.threadTitle,
    threadContext: entry.threadContext ?? "",
    row,
  });
  return { outcome: judgement.verdict as Outcome, reason: judgement.reason, eta: judgement.eta };
}

const jobs = selected.flatMap((entry) =>
  Array.from({ length: samples }, (_, index) => ({ entry, index })),
);
const results = new Map<string, Array<{ outcome: Outcome; reason: string; eta: string | null }>>();
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++]!;
    const result = await runSample(job.entry, job.index).catch((cause: unknown) => ({
      outcome: "unrelated" as Outcome,
      reason: `ERROR ${String(cause).slice(0, 200)}`,
      eta: null,
    }));
    const list = results.get(job.entry.id) ?? [];
    list.push(result);
    results.set(job.entry.id, list);
  }
}
await Promise.all(Array.from({ length: Math.max(1, Number(values.concurrency)) }, worker));

const rows = selected.map((entry) => {
  const sampleResults = results.get(entry.id) ?? [];
  const outcomes = sampleResults.map((item) => item.outcome);
  return {
    id: entry.id,
    expected: entry.expected,
    model: modelFor(entry),
    outcomes,
    passed: gradeCase(entry.expected, outcomes),
    reasons: sampleResults.map((item) => item.reason),
  };
});
const summary = summarize(rows);
NodeFS.mkdirSync(outDirectory, { recursive: true });
NodeFS.writeFileSync(
  NodePath.join(outDirectory, "results.json"),
  `${JSON.stringify({ summary, rows }, null, 2)}\n`,
);
for (const row of rows) {
  console.log(
    `${row.passed ? "PASS" : "FAIL"}  ${row.id.padEnd(30)} ${row.expected.padEnd(5)} ${row.outcomes.join(",")}`,
  );
}
console.log(
  `\nfalse wakes: ${summary.falseWakes}  wake cases: ${summary.wakeCasesPassed}/${summary.wakeCases}  ${
    summary.passed ? "PASS" : "FAIL"
  }`,
);
process.exitCode = summary.passed ? 0 : 1;
