import { describe, expect, it } from "vite-plus/test";

import {
  applyIncomingShareSummarizePreset,
  applyIncomingXShareDefaults,
  buildIncomingShareResearchPayload,
  defaultXShareResearchPrompt,
  stripIncomingSharePrefillPrompt,
} from "./incoming-share-presets";

describe("incoming-share-presets", () => {
  it("extracts the cleaned primary URL, strips default X prefill, and forwards normalized tags", () => {
    const prefill = defaultXShareResearchPrompt();
    expect(
      buildIncomingShareResearchPayload(
        `  https://x.com/boringlocalseo/status/2128637767387361531?a=abc&s=12\n\n${prefill}  `,
        {
          tags: ["research", "x", "#Step48", "Research"],
          prefillPrompt: prefill,
        },
      ),
    ).toEqual({
      url: "https://x.com/boringlocalseo/status/2128637767387361531",
      text: "https://x.com/boringlocalseo/status/2128637767387361531?a=abc&s=12",
      tags: ["research", "x", "Step48"],
      source: "mobile-share-preset",
    });

    expect(buildIncomingShareResearchPayload("  Local-first sync trade-offs  ")).toEqual({
      text: "Local-first sync trade-offs",
      source: "mobile-share-preset",
    });
  });

  it("pre-tags X shares and prefills the research prompt only for bare X links", () => {
    const prefill = defaultXShareResearchPrompt();
    expect(
      applyIncomingXShareDefaults({
        text: "https://x.com/karpathy/status/2128547859805131210",
      }),
    ).toEqual({
      text: `https://x.com/karpathy/status/2128547859805131210\n\n${prefill}`,
      tags: ["research", "x"],
    });

    expect(
      applyIncomingXShareDefaults({
        text: "https://x.com/karpathy/status/2128547859805131210\n\nWhat can we learn?",
      }),
    ).toEqual({
      text: "https://x.com/karpathy/status/2128547859805131210\n\nWhat can we learn?",
      tags: ["research", "x"],
    });

    expect(
      applyIncomingXShareDefaults({
        text: "https://example.com/article",
      }),
    ).toEqual({
      text: "https://example.com/article",
    });
  });

  it("strips the prefill prompt for Just paste and Summarize presets", () => {
    const prefill = defaultXShareResearchPrompt();
    const withPrefill = `https://x.com/karpathy/status/2128547859805131210\n\n${prefill}`;
    expect(stripIncomingSharePrefillPrompt(withPrefill, prefill)).toBe(
      "https://x.com/karpathy/status/2128547859805131210",
    );
    expect(
      stripIncomingSharePrefillPrompt(
        "https://x.com/karpathy/status/2128547859805131210\n\nCustom question",
        prefill,
      ),
    ).toBe("https://x.com/karpathy/status/2128547859805131210\n\nCustom question");

    const instruction = "Summarize the key points and concrete takeaways:";
    const once = applyIncomingShareSummarizePreset(withPrefill, instruction, prefill);
    expect(once).toBe(`${instruction}\n\nhttps://x.com/karpathy/status/2128547859805131210`);
    expect(applyIncomingShareSummarizePreset(once, instruction, prefill)).toBe(once);
  });
});
