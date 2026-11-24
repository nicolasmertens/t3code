import * as Schema from "effect/Schema";

export const ModelFamily = Schema.Literals([
  "anthropic",
  "google",
  "openai",
  "deepseek",
  "xai",
  "unknown",
]);
export type ModelFamily = typeof ModelFamily.Type;

export const EffortLevel = Schema.Literals(["low", "medium", "high", "xhigh"]);
export type EffortLevel = typeof EffortLevel.Type;

export const DomainClass = Schema.Literals([
  "finance",
  "tax",
  "legal",
  "sealed",
  "persona",
  "security",
  "general",
]);
export type DomainClass = typeof DomainClass.Type;

export interface BrowneDomainPolicyRule {
  readonly domain: DomainClass;
  readonly frontierOnly: boolean;
  readonly allowedFamilies: ReadonlyArray<ModelFamily> | null;
  readonly minEffort: EffortLevel;
  readonly autoDowngradeAllowed: boolean;
  readonly requireProvenance: boolean;
  readonly autoCrossCheck: boolean;
}

export interface ResolvedDomainPolicy extends BrowneDomainPolicyRule {
  readonly matchedDomains: ReadonlyArray<DomainClass>;
  readonly reasons: ReadonlyArray<string>;
}

export interface DomainPolicyInput {
  readonly projectTitle?: string;
  readonly workspaceRoot?: string;
  readonly promptText?: string;
  readonly touchedPaths?: ReadonlyArray<string>;
  readonly explicitDomain?: DomainClass;
}

export interface FailoverLaneTarget {
  readonly providerInstanceId: string;
  readonly model: string;
  readonly label: string;
}

const EFFORT_RANK: Record<EffortLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
  xhigh: 3,
};

export const DEFAULT_BROWNE_POLICY: Record<DomainClass, BrowneDomainPolicyRule> = {
  finance: {
    domain: "finance",
    frontierOnly: true,
    allowedFamilies: ["anthropic", "google", "openai"],
    minEffort: "high",
    autoDowngradeAllowed: false,
    requireProvenance: true,
    autoCrossCheck: true,
  },
  tax: {
    domain: "tax",
    frontierOnly: true,
    allowedFamilies: ["anthropic", "google", "openai"],
    minEffort: "high",
    autoDowngradeAllowed: false,
    requireProvenance: true,
    autoCrossCheck: true,
  },
  legal: {
    domain: "legal",
    frontierOnly: true,
    allowedFamilies: ["anthropic", "google", "openai"],
    minEffort: "high",
    autoDowngradeAllowed: false,
    requireProvenance: true,
    autoCrossCheck: true,
  },
  sealed: {
    domain: "sealed",
    frontierOnly: true,
    allowedFamilies: ["anthropic"],
    minEffort: "high",
    autoDowngradeAllowed: false,
    requireProvenance: false,
    autoCrossCheck: false,
  },
  persona: {
    domain: "persona",
    frontierOnly: true,
    allowedFamilies: ["anthropic"],
    minEffort: "high",
    autoDowngradeAllowed: false,
    requireProvenance: false,
    autoCrossCheck: false,
  },
  security: {
    domain: "security",
    frontierOnly: false,
    allowedFamilies: null,
    minEffort: "high",
    autoDowngradeAllowed: false,
    requireProvenance: false,
    autoCrossCheck: true,
  },
  general: {
    domain: "general",
    frontierOnly: false,
    allowedFamilies: null,
    minEffort: "low",
    autoDowngradeAllowed: true,
    requireProvenance: false,
    autoCrossCheck: false,
  },
};

export const DS1017_FAILOVER_CHAIN: ReadonlyArray<FailoverLaneTarget> = [
  {
    providerInstanceId: "opencode_refuseless",
    model: "refuseless/deepseek-v4.1-flash-fast",
    label: "Refuseless DS1017",
  },
  {
    providerInstanceId: "opencode_together",
    model: "together/deepseek-ai/DeepSeek-V4.1-Flash-1017",
    label: "Together DS1017",
  },
];

const DOMAIN_DETECTORS: ReadonlyArray<{
  readonly domain: DomainClass;
  readonly pattern: RegExp;
  readonly reason: string;
}> = [
  {
    domain: "sealed",
    pattern: /\b(?:sealed|screen-observer|no-consent)\b/i,
    reason: "Matched sealed/private-capture guard",
  },
  {
    domain: "persona",
    pattern: /\b(?:persona|customer-facing-draft|client-voice)\b/i,
    reason: "Matched persona-sensitive messaging guard",
  },
  {
    domain: "finance",
    pattern:
      /\b(?:odoo|yuki|boekhoud|ledger|reconcil|invoice|account\.move|mrtns-books|cash.?flow|controller|cfo|balance.?sheet|journal.?entr)/i,
    reason: "Matched finance/accounting guard",
  },
  {
    domain: "tax",
    pattern: /\b(?:vat|btw|wib\s*92|wbtw|kb\/wib|tax|fiscaal|fiscale|deductib|btw-aangifte)\b/i,
    reason: "Matched tax compliance guard",
  },
  {
    domain: "legal",
    pattern: /\b(?:statute|wetboek|deed|akte|contract|notar|gdpr|compliance|art\.\s*\d+)\b/i,
    reason: "Matched legal/statutory guard",
  },
  {
    domain: "security",
    pattern: /\b(?:auth|oauth|jwt|secret|credential|migration|rbac|permission|crypto|tls)\b/i,
    reason: "Matched security/auth/migration guard",
  },
];

export function inferModelFamily(providerInstanceId: string, model: string): ModelFamily {
  const normalizedModel = model.trim().toLowerCase();
  const normalizedProvider = providerInstanceId.trim().toLowerCase();

  if (normalizedModel.includes("claude") || normalizedProvider.includes("claude")) {
    return "anthropic";
  }
  if (
    normalizedModel.includes("deepseek") ||
    normalizedModel.includes("ds1017") ||
    normalizedProvider.includes("refuseless")
  ) {
    return "deepseek";
  }
  if (normalizedModel.includes("grok") || normalizedProvider.includes("grok")) {
    return "xai";
  }
  if (
    normalizedModel.includes("gpt") ||
    normalizedModel.includes("codex") ||
    normalizedModel.includes("astra") ||
    /(?:^|\/)o[134](?:-|$)/.test(normalizedModel) ||
    normalizedProvider === "codex"
  ) {
    return "openai";
  }
  if (
    normalizedModel.includes("gemini") ||
    normalizedModel.includes("orchestrator") ||
    normalizedProvider.includes("antigravity") ||
    normalizedProvider.includes("vertex")
  ) {
    return "google";
  }
  return "unknown";
}

export function isDisallowedUncensoredVariant(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  return normalized.includes("abliterat") || normalized.includes("uncensored");
}

export function isCheapLaneModel(providerInstanceId: string, model: string): boolean {
  const normalized = `${providerInstanceId}:${model}`.toLowerCase();
  return (
    normalized.includes("ds1017") ||
    normalized.includes("flash") ||
    normalized.includes("hydrogen") ||
    normalized.includes("haiku") ||
    normalized.includes("minimax") ||
    normalized.includes("mimo")
  );
}

export function isFrontierModel(providerInstanceId: string, model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (
    isDisallowedUncensoredVariant(normalized) ||
    isCheapLaneModel(providerInstanceId, normalized)
  ) {
    return false;
  }
  return (
    normalized.includes("orchestrator-neon") ||
    normalized.includes("opus") ||
    normalized.includes("gemini-4-neon") ||
    normalized.includes("gemini-4-carbon") ||
    normalized.includes("gemini-4-argon") ||
    normalized.includes("astra") ||
    normalized.includes("gpt-5") ||
    normalized.includes("gpt-6") ||
    normalized.includes("grok-4.7")
  );
}

function maxEffort(a: EffortLevel, b: EffortLevel): EffortLevel {
  return EFFORT_RANK[a] >= EFFORT_RANK[b] ? a : b;
}

function intersectFamilies(
  a: ReadonlyArray<ModelFamily> | null,
  b: ReadonlyArray<ModelFamily> | null,
): ReadonlyArray<ModelFamily> | null {
  if (a === null) return b;
  if (b === null) return a;
  const setB = new Set(b);
  return a.filter((family) => setB.has(family));
}

export function resolveDomainPolicy(input: DomainPolicyInput): ResolvedDomainPolicy {
  const haystack = [
    input.projectTitle ?? "",
    input.workspaceRoot ?? "",
    input.promptText ?? "",
    ...(input.touchedPaths ?? []),
  ]
    .filter((part) => part.length > 0)
    .join("\n");

  const matched = new Set<DomainClass>();
  const reasons: Array<string> = [];

  if (input.explicitDomain !== undefined && input.explicitDomain !== "general") {
    matched.add(input.explicitDomain);
    reasons.push(`Explicit domain: ${input.explicitDomain}`);
  }

  for (const detector of DOMAIN_DETECTORS) {
    if (detector.pattern.test(haystack)) {
      matched.add(detector.domain);
      reasons.push(detector.reason);
    }
  }

  if (matched.size === 0) {
    return {
      ...DEFAULT_BROWNE_POLICY.general,
      matchedDomains: ["general"],
      reasons: ["No protected domain matched; general policy applies"],
    };
  }

  const orderedDomains = Array.from(matched);
  let merged: BrowneDomainPolicyRule = { ...DEFAULT_BROWNE_POLICY[orderedDomains[0]!] };

  for (const domain of orderedDomains.slice(1)) {
    const next = DEFAULT_BROWNE_POLICY[domain];
    merged = {
      domain: merged.frontierOnly ? merged.domain : next.domain,
      frontierOnly: merged.frontierOnly || next.frontierOnly,
      allowedFamilies: intersectFamilies(merged.allowedFamilies, next.allowedFamilies),
      minEffort: maxEffort(merged.minEffort, next.minEffort),
      autoDowngradeAllowed: merged.autoDowngradeAllowed && next.autoDowngradeAllowed,
      requireProvenance: merged.requireProvenance || next.requireProvenance,
      autoCrossCheck: merged.autoCrossCheck || next.autoCrossCheck,
    };
  }

  return {
    ...merged,
    matchedDomains: orderedDomains,
    reasons,
  };
}
