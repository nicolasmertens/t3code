import { parseBlockActionHref } from "@t3tools/shared/blockActions";
import { describe, expect, it } from "vite-plus/test";

import {
  blockActionStateKey,
  buildMobileBlockActionRequest,
  deriveMobileBlockActionTitle,
  stripBlockActionDisambiguationHash,
} from "./blockActionLinks";
import { markdownWithDisambiguatedBlockActions } from "./markdownDocument";

describe("blockActionLinks", () => {
  it("clamps long action titles to 60 chars while respecting surrogate pairs", () => {
    const plain = `# ${"a".repeat(75)}\nSecond line`;
    expect(deriveMobileBlockActionTitle(plain)).toBe(`${"a".repeat(59)}…`);

    const prefixWithSurrogateAtEnd = `${"a".repeat(58)}\u{1F680}bc`;
    const clamped = deriveMobileBlockActionTitle(prefixWithSurrogateAtEnd);
    expect(clamped).toBe(`${"a".repeat(58)}…`);
    expect(Number.isNaN(clamped.codePointAt(57))).toBe(false);
  });

  it("builds mobile block-action requests from explicit prompts and fallback link labels", () => {
    expect(
      buildMobileBlockActionRequest({
        href: "t3-action://run?prompt=Run%20the%20smoke%20tests&title=Smoke%20tests",
        label: "Fix both now",
      }),
    ).toEqual({
      label: "Fix both now",
      title: "Smoke tests",
      prompt: "Run the smoke tests",
      copyText: "Run the smoke tests",
    });

    expect(
      buildMobileBlockActionRequest({
        href: "t3-action://run",
        label: "Approve deploy",
      }),
    ).toEqual({
      label: "Approve deploy",
      title: "Approve deploy",
      prompt:
        'Carry out "Approve deploy" based on the context above and report the outcome concisely.',
      copyText: "Approve deploy",
    });

    expect(
      buildMobileBlockActionRequest({
        href: "t3-action://run#t3-action-1",
        label: "t3-action://run",
      }),
    ).toEqual({
      label: "Run action",
      title: "Run action",
      prompt: 'Carry out "Run action" based on the context above and report the outcome concisely.',
      copyText: "Run action",
    });

    expect(buildMobileBlockActionRequest({ href: "https://example.com" })).toBeNull();
  });

  it("strips only mobile disambiguation hashes from action hrefs", () => {
    expect(stripBlockActionDisambiguationHash("t3-action://run#t3-action-1")).toBe(
      "t3-action://run",
    );
    expect(stripBlockActionDisambiguationHash("t3-action://run#section-dup-2")).toBe(
      "t3-action://run#section",
    );
    expect(blockActionStateKey("t3-action://run#t3-action-1", "item-7")).toBe(
      "item-7:t3-action://run#t3-action-1",
    );
  });

  it("disambiguates duplicate t3-action links without touching unique links, angle brackets, or code", () => {
    const source = [
      "- [Approve](t3-action://run)",
      "- [Cancel](t3-action://run)",
      "- [Retry](<t3-action://run>)",
      "- [Specific](t3-action://run?prompt=Check%20logs)",
      "- [Already hashed](t3-action://run#existing)",
      "- [Already hashed again](t3-action://run#existing)",
      "",
      "Inline `[Duplicate](t3-action://run)` stays literal.",
      "",
      "```md",
      "[Code](t3-action://run)",
      "```",
    ].join("\n");

    const transformed = markdownWithDisambiguatedBlockActions(source);

    expect(transformed).toContain("- [Approve](t3-action://run)");
    expect(transformed).toContain("- [Cancel](t3-action://run#t3-action-1)");
    expect(transformed).toContain("- [Retry](<t3-action://run#t3-action-2>)");
    expect(transformed).toContain("- [Specific](t3-action://run?prompt=Check%20logs)");
    expect(transformed).toContain("- [Already hashed](t3-action://run#existing)");
    expect(transformed).toContain("- [Already hashed again](t3-action://run#existing-dup-1)");
    expect(transformed).toContain("Inline `[Duplicate](t3-action://run)` stays literal.");
    expect(transformed).toContain("[Code](t3-action://run)");

    expect(parseBlockActionHref("t3-action://run#t3-action-1")).toEqual({
      kind: "run",
      prompt: null,
      title: null,
    });
    expect(parseBlockActionHref("t3-action://run#existing-dup-1")).toEqual({
      kind: "run",
      prompt: null,
      title: null,
    });
  });
});
