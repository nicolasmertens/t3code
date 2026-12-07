import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_BROWNE_POLICY,
  DS1017_FAILOVER_CHAIN,
  inferModelFamily,
  isCheapLaneModel,
  isDisallowedUncensoredVariant,
  isFrontierModel,
  resolveDomainPolicy,
} from "./policy.ts";

describe("inferModelFamily", () => {
  it("classifies major providers and models accurately", () => {
    expect(inferModelFamily("opencode_refuseless", "refuseless/deepseek-v4.1-flash-fast")).toBe(
      "deepseek",
    );
    expect(
      inferModelFamily("opencode_together", "together/deepseek-ai/DeepSeek-V4.1-Flash-1017"),
    ).toBe("deepseek");
    expect(inferModelFamily("antigravity_max_antigravity", "gemini-pro-orchestrator-neon")).toBe(
      "google",
    );
    expect(inferModelFamily("antigravity", "claude-opus-5-5")).toBe("anthropic");
    expect(inferModelFamily("claudeAgent", "claude-sonnet-5-5")).toBe("anthropic");
    expect(inferModelFamily("codex", "gpt-6-astra")).toBe("openai");
    expect(inferModelFamily("grok", "grok-4.7")).toBe("xai");
    expect(inferModelFamily("custom", "local-llama")).toBe("unknown");
  });
});

describe("variant & lane helpers", () => {
  it("blocks abliterated and uncensored variants while exposing DS1017 failover order", () => {
    expect(isDisallowedUncensoredVariant("refuseless/qwen4-35b-abliterated")).toBe(true);
    expect(isDisallowedUncensoredVariant("refuseless/deepseek-v4.1-flash-abliterated")).toBe(true);
    expect(isDisallowedUncensoredVariant("venice/deepseek-v4-1-flash-1017-uncensored")).toBe(true);
    expect(isDisallowedUncensoredVariant("refuseless/deepseek-v4.1-flash-fast")).toBe(false);
    expect(isFrontierModel("opencode_refuseless", "refuseless/qwen4-35b-abliterated")).toBe(false);
    expect(DS1017_FAILOVER_CHAIN.map((item) => item.providerInstanceId)).toEqual([
      "opencode_refuseless",
      "opencode_together",
    ]);
  });

  it("distinguishes cheap execution models from frontier models", () => {
    expect(isCheapLaneModel("opencode_refuseless", "refuseless/deepseek-v4.1-flash-fast")).toBe(
      true,
    );
    expect(isCheapLaneModel("antigravity", "gemini-4-hydrogen")).toBe(true);
    expect(isFrontierModel("antigravity", "gemini-4-hydrogen")).toBe(false);
    expect(isFrontierModel("antigravity", "gemini-pro-orchestrator-neon")).toBe(true);
    expect(isFrontierModel("claudeAgent", "claude-opus-5-5")).toBe(true);
  });
});

describe("resolveDomainPolicy", () => {
  it("enforces frontier-only + provenance on finance/tax prompts", () => {
    const policy = resolveDomainPolicy({
      projectTitle: "GodWit Mail",
      promptText: "Check Belgian VAT BTW-aangifte and Odoo account.move reconciliation",
    });
    expect(policy.frontierOnly).toBe(true);
    expect(policy.minEffort).toBe("high");
    expect(policy.autoDowngradeAllowed).toBe(false);
    expect(policy.requireProvenance).toBe(true);
    expect(policy.autoCrossCheck).toBe(true);
    expect(policy.matchedDomains).toContain("finance");
    expect(policy.matchedDomains).toContain("tax");
  });

  it("restricts sealed and persona work to anthropic frontier", () => {
    const sealed = resolveDomainPolicy({ promptText: "Inspect SEALED screen-observer frames" });
    expect(sealed.frontierOnly).toBe(true);
    expect(sealed.allowedFamilies).toEqual(["anthropic"]);
    expect(sealed.minEffort).toBe("high");
  });

  it("returns permissive general policy when no sensitive signal matches", () => {
    const general = resolveDomainPolicy({
      projectTitle: "T3 Code",
      promptText: "Rename sidebar grouping helper and run unit tests",
    });
    expect(general.domain).toBe(DEFAULT_BROWNE_POLICY.general.domain);
    expect(general.frontierOnly).toBe(false);
    expect(general.autoDowngradeAllowed).toBe(true);
    expect(general.minEffort).toBe("low");
  });
});
