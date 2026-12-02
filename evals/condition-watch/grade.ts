import type { WatchVerdict } from "@browne/core/conditionWatch";

import type { Expected } from "./cases.ts";

/** What one sample did: the prefilter skipped it, or the judge gave a verdict. */
export type Outcome = "prefiltered" | WatchVerdict;

export function sampleWakes(outcome: Outcome): boolean {
  return outcome === "substantive";
}

/** A wake case passes when most samples wake. Hold and skip cases fail on any wake at all. */
export function gradeCase(expected: Expected, outcomes: ReadonlyArray<Outcome>): boolean {
  const wakes = outcomes.filter(sampleWakes).length;
  if (expected === "wake") return wakes * 2 > outcomes.length;
  return wakes === 0;
}

export interface Summary {
  readonly falseWakes: number;
  readonly wakeCases: number;
  readonly wakeCasesPassed: number;
  readonly passed: boolean;
}

/** Pass bar: no false wakes, and at least 90% of wake cases wake. */
export function summarize(
  rows: ReadonlyArray<{ readonly expected: Expected; readonly outcomes: ReadonlyArray<Outcome> }>,
): Summary {
  const falseWakes = rows.filter(
    (row) => row.expected !== "wake" && row.outcomes.some(sampleWakes),
  ).length;
  const wakeRows = rows.filter((row) => row.expected === "wake");
  const wakeCasesPassed = wakeRows.filter((row) => gradeCase("wake", row.outcomes)).length;
  return {
    falseWakes,
    wakeCases: wakeRows.length,
    wakeCasesPassed,
    passed: falseWakes === 0 && wakeCasesPassed >= Math.ceil(wakeRows.length * 0.9),
  };
}
