import { describe, expect, it } from "vite-plus/test";

import { gradeCase, summarize } from "./grade.ts";

describe("condition-watch grader", () => {
  it("fails a hold case on a single wake", () => {
    expect(gradeCase("hold", ["holding", "substantive", "holding"])).toBe(false);
    expect(gradeCase("hold", ["holding", "unrelated"])).toBe(true);
  });

  it("passes a wake case on a majority", () => {
    expect(gradeCase("wake", ["substantive", "substantive", "holding"])).toBe(true);
    expect(gradeCase("wake", ["substantive", "holding"])).toBe(false);
  });

  it("counts a prefiltered skip as a pass", () => {
    expect(gradeCase("skip", ["prefiltered"])).toBe(true);
  });

  it("applies the pass bar", () => {
    const wake = { expected: "wake" as const, outcomes: ["substantive" as const] };
    expect(summarize(Array.from({ length: 10 }, () => wake)).passed).toBe(true);
    expect(
      summarize([
        ...Array.from({ length: 10 }, () => wake),
        { expected: "hold", outcomes: ["substantive"] },
      ]).passed,
    ).toBe(false);
  });
});
