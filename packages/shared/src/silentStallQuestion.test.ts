import { describe, expect, it } from "vite-plus/test";

import { detectSilentStallQuestion, extractSilentStallSnippet } from "./silentStallQuestion.ts";

describe("detectSilentStallQuestion", () => {
  it("detects trailing questions and English waiting phrases", () => {
    expect(
      detectSilentStallQuestion("Tests are green. Want me to open the pull request now?"),
    ).toEqual({
      phrase: "Want me to",
      snippet: "Tests are green. Want me to open the pull request now?",
    });

    expect(detectSilentStallQuestion("Branch is rebased and ready for your review.")).toEqual({
      phrase: "ready for your review",
      snippet: "Branch is rebased and ready for your review.",
    });

    expect(
      detectSilentStallQuestion("Everything compiled. Let me know if we should proceed."),
    ).toEqual({
      phrase: "Let me know",
      snippet: "Everything compiled. Let me know if we should proceed.",
    });

    expect(detectSilentStallQuestion("Which port should we bind by default?")).toEqual({
      phrase: "?",
      snippet: "Which port should we bind by default?",
    });
  });

  it("detects Dutch waiting phrases and trailing questions", () => {
    expect(
      detectSilentStallQuestion(
        "De prijzen zijn vergeleken. Wil je dat ik 2 favorieten als kort voorstel uitschrijf?",
      ),
    ).toEqual({
      phrase: "Wil je dat ik",
      snippet:
        "De prijzen zijn vergeleken. Wil je dat ik 2 favorieten als kort voorstel uitschrijf?",
    });

    expect(
      detectSilentStallQuestion("Alles is klaargezet; wacht op jouw akkoord voor de verzending."),
    ).toEqual({
      phrase: "wacht op jouw akkoord",
      snippet: "Alles is klaargezet; wacht op jouw akkoord voor de verzending.",
    });

    expect(detectSilentStallQuestion("Laat maar weten welke optie je voorkeur heeft.")).toEqual({
      phrase: "Laat maar weten",
      snippet: "Laat maar weten welke optie je voorkeur heeft.",
    });
  });

  it("respects negations and skips completed statements without questions", () => {
    expect(detectSilentStallQuestion("All checks passed. Nothing needs your approval.")).toBeNull();
    expect(
      detectSilentStallQuestion("Deployed v1.2.3. No longer awaiting your review."),
    ).toBeNull();
    expect(
      detectSilentStallQuestion("Implemented the fix and verified all 18 tests pass."),
    ).toBeNull();
  });

  it("ignores questions inside fenced code blocks and strips t3-action pills", () => {
    const withCode = [
      "Updated the parser.",
      "```ts",
      "const ok = shouldI ? true : false;",
      "// Want me to fail?",
      "```",
      "All unit tests pass.",
    ].join("\n");
    expect(detectSilentStallQuestion(withCode)).toBeNull();

    const withActionPills = [
      "Audit finished with two cleanup options.",
      "",
      "Want me to remove that stale campaign right now, or pause it instead?",
      "",
      "- [Remove asset](t3-action://run?prompt=Remove%20the%20asset%20and%20verify%20status)",
      "- [Pause campaign](t3-action://run?prompt=Pause%20campaign%20and%20let%20me%20know)",
    ].join("\n");
    const result = detectSilentStallQuestion(withActionPills);
    expect(result).not.toBeNull();
    expect(result?.phrase).toBe("Want me to");
    expect(result?.snippet).not.toContain("t3-action");
    expect(result?.snippet).toContain(
      "Want me to remove that stale campaign right now, or pause it instead?",
    );
  });

  it("preserves SNAKE_CASE underscores while stripping markdown emphasis", () => {
    const result = detectSilentStallQuestion(
      "As soon as `TRUSTED_BUSINESS` or _TRUSTED_ORGANIZATION_ flips, **let me know**.",
    );
    expect(result).not.toBeNull();
    expect(result?.snippet).toContain("TRUSTED_BUSINESS");
    expect(result?.snippet).toContain("TRUSTED_ORGANIZATION");
    expect(result?.snippet).not.toContain("**");
  });

  it("inspects only the closing 600-char window so early questions in reports do not trigger", () => {
    const longReport = `Early note: should I verify this? ${"Details about finished migration step. ".repeat(25)}Migration completed cleanly.`;
    expect(detectSilentStallQuestion(longReport)).toBeNull();
  });

  it("extends short trailing fragments and truncates oversized single sentences cleanly", () => {
    const shortTail =
      "We hebben de accounts gecontroleerd op toegang en herstelrechten. " +
      "Wil je dat ik de aanvraag voorbereid voor het hoofdaccount (bijv. Eline)?";
    const shortSnippet = extractSilentStallSnippet(shortTail, 140);
    expect(shortSnippet.length).toBeLessThanOrEqual(140);
    expect(shortSnippet).toContain("Eline)?");
    expect(shortSnippet.length).toBeGreaterThan(40);

    const longSentence =
      "Want me to go ahead in your Safari session right now to test creating a fresh Business Portfolio, set up the Pixel and CAPI token, verify DNS in Cloudflare, and deploy the landing page live?";
    const longSnippet = extractSilentStallSnippet(longSentence, 140);
    expect(longSnippet.length).toBeLessThanOrEqual(140);
    expect(longSnippet.endsWith("...")).toBe(true);
    expect(longSnippet.startsWith("Want me to go ahead")).toBe(true);
  });
});
