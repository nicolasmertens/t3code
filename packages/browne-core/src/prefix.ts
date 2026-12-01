export interface DomainPackManifestEntry {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly triggerKeywords: ReadonlyArray<string>;
  readonly approxTokens: number;
}

export interface PrefixSafetyViolation {
  readonly kind:
    | "iso_timestamp"
    | "wall_clock_time"
    | "changing_shackle_id"
    | "uuid"
    | "turn_counter";
  readonly excerpt: string;
}

export interface PrefixSafetyReport {
  readonly safe: boolean;
  readonly violations: ReadonlyArray<PrefixSafetyViolation>;
}

export interface BuiltBlock0Prefix {
  readonly text: string;
  readonly estimatedTokens: number;
  readonly safety: PrefixSafetyReport;
  readonly meetsOpenAiFloor: boolean;
  readonly meetsGeminiFloor: boolean;
  readonly meetsAnthropicOpusFloor: boolean;
}

export const DEFAULT_DOMAIN_PACK_MANIFEST: ReadonlyArray<DomainPackManifestEntry> = [
  {
    id: "tax-be",
    title: "Belgian Tax & VAT Corpus",
    summary: "WIB 92, WBTW, KB/WIB, deductibility & depreciation schedules",
    triggerKeywords: ["tax", "btw", "vat", "wib", "fiscaal", "deductible"],
    approxTokens: 4_800,
  },
  {
    id: "law-be",
    title: "Belgian Civil & Corporate Law",
    summary: "WVV, Burgerlijk Wetboek, notary/real-estate clauses",
    triggerKeywords: ["statute", "law", "wetboek", "wvv", "akte", "deed"],
    approxTokens: 5_200,
  },
  {
    id: "odoo-erp",
    title: "Odoo ERP & Boekhouding Rules",
    summary: "account.move schemas, journal mapping, dry-run validator & chart of accounts",
    triggerKeywords: ["odoo", "account.move", "journal", "ledger", "invoice", "yuki"],
    approxTokens: 3_600,
  },
  {
    id: "firecrawl",
    title: "Firecrawl Live Web Grounding",
    summary: "Primary-source web scraping & official gazette retrieval",
    triggerKeywords: ["firecrawl", "scrape", "official", "gazette", "docs"],
    approxTokens: 900,
  },
  {
    id: "preview-browser",
    title: "T3 Preview Browser Automation",
    summary: "Interactive preview tab snapshot, DOM verification & visual recording",
    triggerKeywords: ["browser", "preview", "ui", "css", "screenshot"],
    approxTokens: 1_200,
  },
  {
    id: "pr-tools",
    title: "Source Control & PR Lifecycle",
    summary: "GitHub/GitLab PR review, checks watch, stack linking",
    triggerKeywords: ["pr", "pull request", "review", "ci", "merge"],
    approxTokens: 1_400,
  },
];

const VOLATILE_PATTERNS: ReadonlyArray<{
  readonly kind: PrefixSafetyViolation["kind"];
  readonly pattern: RegExp;
}> = [
  {
    kind: "iso_timestamp",
    pattern: /\b20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?/g,
  },
  {
    kind: "wall_clock_time",
    pattern: /\b(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\b/g,
  },
  {
    kind: "changing_shackle_id",
    pattern: /\bShackle\s*#\d+\b/gi,
  },
  {
    kind: "turn_counter",
    pattern: /\b(?:Turn|Run)\s*#\d+\b/gi,
  },
  {
    kind: "uuid",
    pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  },
];

export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / 4);
}

export function validatePrefixCacheSafety(prefixText: string): PrefixSafetyReport {
  const violations: Array<PrefixSafetyViolation> = [];
  for (const check of VOLATILE_PATTERNS) {
    const regex = new RegExp(check.pattern.source, check.pattern.flags);
    for (const match of prefixText.matchAll(regex)) {
      violations.push({
        kind: check.kind,
        excerpt: match[0],
      });
    }
  }
  return {
    safe: violations.length === 0,
    violations,
  };
}

export function buildMinimalBlock0(input: {
  readonly coreRules: string;
  readonly coreToolsSummary: string;
  readonly packs?: ReadonlyArray<DomainPackManifestEntry>;
}): BuiltBlock0Prefix {
  const packs = input.packs ?? DEFAULT_DOMAIN_PACK_MANIFEST;
  const packManifestLines = packs.map(
    (pack) =>
      `- \`${pack.id}\` (${pack.title}, ~${pack.approxTokens} tok): ${pack.summary} [triggers: ${pack.triggerKeywords.join(", ")}]`,
  );

  const text = [
    "# Browne Core Harness (Static Prefix)",
    input.coreRules.trim(),
    "",
    "# Core Tools",
    input.coreToolsSummary.trim(),
    "",
    "# Lazy Domain Packs (Call load_pack(id) only when needed)",
    ...packManifestLines,
  ]
    .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
    .join("\n");

  const estimatedTokens = estimateTokens(text);
  const safety = validatePrefixCacheSafety(text);

  return {
    text,
    estimatedTokens,
    safety,
    meetsOpenAiFloor: estimatedTokens >= 1_024,
    meetsGeminiFloor: estimatedTokens >= 2_048,
    meetsAnthropicOpusFloor: estimatedTokens >= 4_096,
  };
}
