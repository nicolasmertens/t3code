import { describe, expect, it } from "vite-plus/test";
import { formatBlockActionHref, parseBlockActionHref } from "./blockActions.ts";

describe("blockActions", () => {
  it("parses supported t3-action:// run and sidechat links", () => {
    expect(parseBlockActionHref("t3-action://run")).toEqual({
      kind: "run",
      prompt: null,
      title: null,
    });
    expect(parseBlockActionHref("  T3-ACTION://sidechat  ")).toEqual({
      kind: "run",
      prompt: null,
      title: null,
    });
    expect(
      parseBlockActionHref("t3-action://v1/run?prompt=Send%20to%20Noel&title=Mail%20Noel"),
    ).toEqual({
      kind: "run",
      prompt: "Send to Noel",
      title: "Mail Noel",
    });
    expect(parseBlockActionHref("t3-action://v1/sidechat/?prompt=%20%20")).toEqual({
      kind: "run",
      prompt: null,
      title: null,
    });
  });

  it("clamps oversized prompt and title query parameters without splitting surrogates", () => {
    const longPrompt = `${"x".repeat(1999)}😀tail`;
    const longTitle = `${"t".repeat(79)}😀tail`;
    const href = formatBlockActionHref({ prompt: longPrompt, title: longTitle });
    const parsed = parseBlockActionHref(href);
    expect(parsed).not.toBeNull();
    expect(parsed!.prompt!.length).toBeLessThanOrEqual(2000);
    expect(parsed!.prompt!.endsWith("\ud83d")).toBe(false);
    expect(parsed!.title!.length).toBeLessThanOrEqual(80);
    expect(parsed!.title!.endsWith("\ud83d")).toBe(false);
  });

  it("rejects non-action schemes and unsupported hosts or paths", () => {
    expect(parseBlockActionHref("https://example.com")).toBeNull();
    expect(parseBlockActionHref("t3-thread://v2/env/thread")).toBeNull();
    expect(parseBlockActionHref("t3-action://unknown")).toBeNull();
    expect(parseBlockActionHref("t3-action://run/extra")).toBeNull();
    expect(parseBlockActionHref("t3-action://v2/run")).toBeNull();
  });
});
