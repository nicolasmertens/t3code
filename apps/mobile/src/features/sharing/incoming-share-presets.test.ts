import { describe, expect, it } from "vite-plus/test";

import {
  applyIncomingShareSummarizePreset,
  buildIncomingShareResearchPayload,
} from "./incoming-share-presets";

describe("incoming-share-presets", () => {
  it("extracts the cleaned primary URL when building research payloads", () => {
    expect(
      buildIncomingShareResearchPayload(
        "  Check https://x.com/boringlocalseo/status/2128637767387361531?a=abc&s=12  ",
      ),
    ).toEqual({
      url: "https://x.com/boringlocalseo/status/2128637767387361531",
      text: "Check https://x.com/boringlocalseo/status/2128637767387361531?a=abc&s=12",
      source: "mobile-share-preset",
    });

    expect(buildIncomingShareResearchPayload("  Local-first sync trade-offs  ")).toEqual({
      text: "Local-first sync trade-offs",
      source: "mobile-share-preset",
    });
  });

  it("prepends the summarize instruction idempotently", () => {
    const instruction = "Summarize the key points and concrete takeaways:";
    const once = applyIncomingShareSummarizePreset("https://example.com/article", instruction);
    expect(once).toBe(`${instruction}\n\nhttps://example.com/article`);
    expect(applyIncomingShareSummarizePreset(once, instruction)).toBe(once);
  });
});
