import { describe, expect, it } from "vite-plus/test";
import {
  buildCrossCheckPrompt,
  parseCrossCheckVerdict,
  selectDecorrelatedReviewer,
  shouldAutoCrossCheck,
} from "./crosscheck.ts";
import { resolveDomainPolicy } from "./policy.ts";
import { auditGroundingProvenance } from "./provenance.ts";

describe("selectDecorrelatedReviewer", () => {
  const candidates = [
    {
      providerInstanceId: "opencode_refuseless",
      model: "refuseless/deepseek-v4.1-flash-fast",
    },
    {
      providerInstanceId: "opencode_together",
      model: "together/deepseek-ai/DeepSeek-V4.1-Flash-1017",
    },
    {
      providerInstanceId: "venice",
      model: "venice/deepseek-v4-1-flash-1017-uncensored",
    },
    {
      providerInstanceId: "antigravity_max_antigravity",
      model: "gemini-4-neon",
    },
    {
      providerInstanceId: "claudeAgent",
      model: "claude-opus-5-5",
    },
    {
      providerInstanceId: "codex",
      model: "gpt-6-astra",
    },
  ];

  it("never picks a same-family reviewer (DS1017 is reviewed by Google/Anthropic frontier)", () => {
    const picked = selectDecorrelatedReviewer({
      authorProviderInstanceId: "opencode_refuseless",
      authorModel: "refuseless/deepseek-v4.1-flash-fast",
      candidates,
    });
    expect(picked).not.toBeNull();
    expect(picked?.authorFamily).toBe("deepseek");
    expect(picked?.reviewerFamily).toBe("google");
    expect(picked?.reviewer.model).toBe("gemini-4-neon");
  });

  it("picks Anthropic or OpenAI frontier when author is Google Neon", () => {
    const picked = selectDecorrelatedReviewer({
      authorProviderInstanceId: "antigravity_max_antigravity",
      authorModel: "gemini-pro-orchestrator-neon",
      candidates,
    });
    expect(picked).not.toBeNull();
    expect(picked?.authorFamily).toBe("google");
    expect(picked?.reviewerFamily).toBe("anthropic");
    expect(picked?.reviewer.model).toBe("claude-opus-5-5");
  });

  it("returns null instead of falling back to same-family self-review", () => {
    const picked = selectDecorrelatedReviewer({
      authorProviderInstanceId: "opencode_refuseless",
      authorModel: "refuseless/deepseek-v4.1-flash-fast",
      candidates: [
        {
          providerInstanceId: "opencode_together",
          model: "together/deepseek-ai/DeepSeek-V4.1-Flash-1017",
        },
      ],
    });
    expect(picked).toBeNull();
  });
});

describe("buildCrossCheckPrompt & parseCrossCheckVerdict", () => {
  it("parses fenced JSON verdict cleanly and respects budget caps", () => {
    const provenanceReport = auditGroundingProvenance({
      assistantText: "Apply 21% VAT.",
      toolEvidence: [],
      requireProvenance: true,
    });
    const prompt = buildCrossCheckPrompt({
      userPrompt: "Check invoice VAT",
      assistantResponse: "Apply 21% VAT.",
      gitDiff: "+ const vat = 0.21;",
      provenanceReport,
      domain: "tax",
      maxChars: 2_000,
    });
    expect(prompt.length).toBeLessThanOrEqual(2_000);
    expect(prompt).toContain("Uncited binding claims detected deterministically");

    const parsed = parseCrossCheckVerdict(
      'Here is my review:\n```json\n{"verdict":"flawed","summary":"Missing exemption check","whatsGood":["Correct syntax"],"risksAndErrors":["21% rate uncited"],"reasoningBlindSpots":["Did not check reverse-charge"],"uncitedBindingClaims":["21%"],"recommendedAction":"escalate_frontier"}\n```',
    );
    expect(parsed.verdict).toBe("flawed");
    expect(parsed.recommendedAction).toBe("escalate_frontier");
    expect(parsed.uncitedBindingClaims).toEqual(["21%"]);
  });

  it("falls back safely to caveats when critic returns unstructured prose", () => {
    const parsed = parseCrossCheckVerdict("Looks mostly okay but watch edge cases.");
    expect(parsed.verdict).toBe("caveats");
    expect(parsed.recommendedAction).toBe("fix_in_thread");
    expect(parsed.summary).toContain("unstructured");
  });
});

describe("shouldAutoCrossCheck", () => {
  it("triggers on test edits or uncited claims on cheap/low runs", () => {
    const general = resolveDomainPolicy({ promptText: "Update unit tests" });
    const testCheck = shouldAutoCrossCheck({
      domainPolicy: general,
      isCheapLane: true,
      touchedFiles: ["src/foo.test.ts"],
    });
    expect(testCheck.trigger).toBe(true);
    expect(testCheck.reasons.some((r) => r.includes("test files"))).toBe(true);

    const benignCheck = shouldAutoCrossCheck({
      domainPolicy: general,
      isCheapLane: true,
      touchedFiles: ["src/ui/Button.tsx"],
    });
    expect(benignCheck.trigger).toBe(false);
  });
});
