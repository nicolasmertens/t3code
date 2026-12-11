import { describe, expect, it } from "@effect/vitest";

import { evaluateDecisionCardNorms, parseRecommendedOption } from "./decisionCardNorms.ts";

describe("decisionCardNorms", () => {
  it("parses explicit and parenthetical/bracketed recommended labels cleanly", () => {
    expect(parseRecommendedOption({ label: "Ship now (Recommended)" })).toEqual({
      isRecommended: true,
      displayLabel: "Ship now",
    });
    expect(parseRecommendedOption({ label: "[recommended] Keep current" })).toEqual({
      isRecommended: true,
      displayLabel: "Keep current",
    });
    expect(parseRecommendedOption({ label: "Hold", recommended: true })).toEqual({
      isRecommended: true,
      displayLabel: "Hold",
    });
    expect(parseRecommendedOption({ label: "(Recommended)" })).toEqual({
      isRecommended: true,
      displayLabel: "(Recommended)",
    });
    expect(parseRecommendedOption({ label: "Abort" })).toEqual({
      isRecommended: false,
      displayLabel: "Abort",
    });
  });

  it("flags oversized headlines, raw IDs, and missing recommendations on multi-option cards", () => {
    const hints = evaluateDecisionCardNorms([
      {
        question: `${"a".repeat(250)} thread e1851391-aaab-4209-8154-fb0437e9c964`,
        options: [{ label: "Ship" }, { label: "Hold" }],
      },
    ]);
    expect(hints).toHaveLength(3);
  });

  it("passes concise plain-English cards with a recommended option", () => {
    expect(
      evaluateDecisionCardNorms([
        {
          header: "Merge PR #42",
          question: "Ready to merge the billing fix to main?",
          options: [{ label: "Merge now", recommended: true }, { label: "Wait for review" }],
        },
      ]),
    ).toEqual([]);
  });
});
