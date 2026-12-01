import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_DOMAIN_PACK_MANIFEST,
  buildMinimalBlock0,
  validatePrefixCacheSafety,
} from "./prefix.ts";

describe("validatePrefixCacheSafety", () => {
  it("accepts clean static kernel prefixes", () => {
    const result = validatePrefixCacheSafety(
      "Always verify with tests before replying. Available packs: tax-be, odoo-erp.",
    );
    expect(result.safe).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("flags cache-busting volatiles placed at the start of the prefix", () => {
    const result = validatePrefixCacheSafety(
      "Current time: 2026-11-24T17:00:00\nShackle #2\nThread: 123e4567-e89b-12d3-a456-426614174000",
    );
    expect(result.safe).toBe(false);
    const kinds = result.violations.map((v) => v.kind);
    expect(kinds).toContain("iso_timestamp");
    expect(kinds).toContain("changing_shackle_id");
    expect(kinds).toContain("uuid");
  });
});

describe("buildMinimalBlock0", () => {
  it("builds a lean, cache-safe Block 0 above the OpenAI/Gemini cache floors", () => {
    const fillerRules = Array.from(
      { length: 40 },
      (_, idx) =>
        `Rule ${idx + 1}: Verify changed files with deterministic checks before reporting completion and cite primary sources read in-session.`,
    ).join("\n");
    const built = buildMinimalBlock0({
      coreRules: fillerRules,
      coreToolsSummary: "read_file, write_file, edit_file, run_command, load_pack",
      packs: DEFAULT_DOMAIN_PACK_MANIFEST,
    });

    expect(built.safety.safe).toBe(true);
    expect(built.meetsOpenAiFloor).toBe(true);
    expect(built.estimatedTokens).toBeLessThan(4_000);
    expect(built.text).toContain("load_pack(id)");
    expect(built.text).toContain("tax-be");
    expect(built.text).toContain("odoo-erp");
  });
});
