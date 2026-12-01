import * as Schema from "effect/Schema";

export const BindingClaimKind = Schema.Literals([
  "percentage_rate",
  "currency_amount",
  "statutory_reference",
  "erp_identifier",
]);
export type BindingClaimKind = typeof BindingClaimKind.Type;

export interface BindingClaim {
  readonly kind: BindingClaimKind;
  readonly match: string;
  readonly contextSnippet: string;
}

export interface ToolSourceEvidence {
  readonly toolName: string;
  readonly inputSummary?: string;
  readonly outputExcerpt?: string;
}

export interface ProvenanceAuditReport {
  readonly status: "not_applicable" | "verified" | "uncited_claims";
  readonly bindingClaims: ReadonlyArray<BindingClaim>;
  readonly verifiedClaims: ReadonlyArray<BindingClaim>;
  readonly uncitedClaims: ReadonlyArray<BindingClaim>;
  readonly groundableToolsUsed: ReadonlyArray<string>;
}

const GROUNDABLE_TOOL_PATTERN =
  /^(?:firecrawl|tax_|law_|erp_|odoo|read_file|search_web|web_fetch|fetch_url|run_command|execute_command|bash|sql|query)/i;

const CLAIM_EXTRACTORS: ReadonlyArray<{
  readonly kind: BindingClaimKind;
  readonly pattern: RegExp;
}> = [
  {
    kind: "percentage_rate",
    pattern: /\b\d{1,3}(?:[.,]\d{1,4})?\s*%/g,
  },
  {
    kind: "currency_amount",
    pattern: /(?:[€$£]\s?\d[\d.,]*|\b\d[\d.,]*\s?(?:EUR|USD|GBP)\b)/g,
  },
  {
    kind: "statutory_reference",
    pattern:
      /\b(?:Art(?:ikel|\.)\s*\d+(?:[./-][A-Za-z0-9]+)*|WIB\s*92|WBTW|KB\/WIB(?:\s*92)?|Circ\.?\s*\d{4}\/[A-Z0-9/-]+)/g,
  },
  {
    kind: "erp_identifier",
    pattern:
      /\b(?:account\.move(?:\.line)?|res\.partner|sale\.order(?:\.line)?|purchase\.order(?:\.line)?|stock\.move|ir\.model|product\.template)\b/g,
  },
];

function snippetAt(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 32);
  const end = Math.min(text.length, index + length + 32);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "").replace(/,/g, ".");
}

function canonicalNumberVariants(value: string): ReadonlyArray<string> {
  const normalized = normalizeToken(value);
  const digitsOnly = normalized.replace(/[^0-9.]/g, "");
  return digitsOnly.length > 0 ? [normalized, digitsOnly] : [normalized];
}

export function extractBindingClaims(text: string): ReadonlyArray<BindingClaim> {
  const seen = new Set<string>();
  const claims: Array<BindingClaim> = [];

  for (const extractor of CLAIM_EXTRACTORS) {
    const regex = new RegExp(extractor.pattern.source, extractor.pattern.flags);
    for (const match of text.matchAll(regex)) {
      const value = match[0].trim();
      if (value.length === 0) continue;
      const dedupeKey = `${extractor.kind}:${normalizeToken(value)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      claims.push({
        kind: extractor.kind,
        match: value,
        contextSnippet: snippetAt(text, match.index ?? 0, value.length),
      });
    }
  }

  return claims;
}

export function isGroundableToolName(toolName: string): boolean {
  return GROUNDABLE_TOOL_PATTERN.test(toolName.trim());
}

export function auditGroundingProvenance(input: {
  readonly assistantText: string;
  readonly toolEvidence: ReadonlyArray<ToolSourceEvidence>;
  readonly requireProvenance: boolean;
}): ProvenanceAuditReport {
  const bindingClaims = extractBindingClaims(input.assistantText);
  const groundableEvidence = input.toolEvidence.filter((item) =>
    isGroundableToolName(item.toolName),
  );
  const groundableToolsUsed = Array.from(new Set(groundableEvidence.map((item) => item.toolName)));

  if (bindingClaims.length === 0 && !input.requireProvenance) {
    return {
      status: "not_applicable",
      bindingClaims: [],
      verifiedClaims: [],
      uncitedClaims: [],
      groundableToolsUsed,
    };
  }

  if (bindingClaims.length === 0) {
    return {
      status: "verified",
      bindingClaims: [],
      verifiedClaims: [],
      uncitedClaims: [],
      groundableToolsUsed,
    };
  }

  const combinedEvidenceCorpus = normalizeToken(
    groundableEvidence
      .map((item) => `${item.inputSummary ?? ""}\n${item.outputExcerpt ?? ""}`)
      .join("\n"),
  );

  const verifiedClaims: Array<BindingClaim> = [];
  const uncitedClaims: Array<BindingClaim> = [];

  for (const claim of bindingClaims) {
    if (groundableEvidence.length === 0) {
      uncitedClaims.push(claim);
      continue;
    }
    const variants =
      claim.kind === "percentage_rate" || claim.kind === "currency_amount"
        ? canonicalNumberVariants(claim.match)
        : [normalizeToken(claim.match)];
    const matched = variants.some(
      (variant) => variant.length > 0 && combinedEvidenceCorpus.includes(variant),
    );
    if (matched) {
      verifiedClaims.push(claim);
    } else {
      uncitedClaims.push(claim);
    }
  }

  return {
    status: uncitedClaims.length === 0 ? "verified" : "uncited_claims",
    bindingClaims,
    verifiedClaims,
    uncitedClaims,
    groundableToolsUsed,
  };
}
