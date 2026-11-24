import * as Schema from "effect/Schema";
import {
  type DomainClass,
  type ModelFamily,
  type ResolvedDomainPolicy,
  inferModelFamily,
  isDisallowedUncensoredVariant,
  isFrontierModel,
} from "./policy.ts";
import type { ProvenanceAuditReport } from "./provenance.ts";

export interface CrossCheckCandidate {
  readonly providerInstanceId: string;
  readonly model: string;
  readonly label?: string;
  readonly isFrontier?: boolean;
}

export interface DecorrelatedReviewerSelection {
  readonly reviewer: CrossCheckCandidate;
  readonly authorFamily: ModelFamily;
  readonly reviewerFamily: ModelFamily;
}

export const CrossCheckVerdict = Schema.Struct({
  verdict: Schema.Literals(["sound", "caveats", "flawed"]),
  summary: Schema.String,
  whatsGood: Schema.Array(Schema.String),
  risksAndErrors: Schema.Array(Schema.String),
  reasoningBlindSpots: Schema.Array(Schema.String),
  uncitedBindingClaims: Schema.Array(Schema.String),
  recommendedAction: Schema.Literals(["accept", "fix_in_thread", "escalate_frontier"]),
});
export type CrossCheckVerdict = typeof CrossCheckVerdict.Type;

const decodeCrossCheckVerdict = Schema.decodeUnknownSync(CrossCheckVerdict);

const DEFAULT_FAMILY_PRIORITY: Record<ModelFamily, ReadonlyArray<ModelFamily>> = {
  deepseek: ["google", "anthropic", "openai", "xai"],
  google: ["anthropic", "openai", "deepseek", "xai"],
  anthropic: ["google", "openai", "deepseek", "xai"],
  openai: ["anthropic", "google", "deepseek", "xai"],
  xai: ["google", "anthropic", "openai", "deepseek"],
  unknown: ["google", "anthropic", "openai", "xai"],
};

const SENSITIVE_PATH_PATTERN =
  /(?:^|\/)(?:auth|oauth|migration|migrations|finance|odoo|yuki|billing|tax|ledger|security|payments?)(?:\/|\.|$)/i;
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;

export function selectDecorrelatedReviewer(input: {
  readonly authorProviderInstanceId: string;
  readonly authorModel: string;
  readonly candidates: ReadonlyArray<CrossCheckCandidate>;
  readonly preferredFamilies?: ReadonlyArray<ModelFamily>;
}): DecorrelatedReviewerSelection | null {
  const authorFamily = inferModelFamily(input.authorProviderInstanceId, input.authorModel);
  const priority = input.preferredFamilies ?? DEFAULT_FAMILY_PRIORITY[authorFamily];

  const eligible = input.candidates
    .filter((candidate) => !isDisallowedUncensoredVariant(candidate.model))
    .map((candidate) => ({
      candidate,
      family: inferModelFamily(candidate.providerInstanceId, candidate.model),
      frontier:
        candidate.isFrontier ?? isFrontierModel(candidate.providerInstanceId, candidate.model),
    }))
    .filter((entry) => entry.family !== "unknown" && entry.family !== authorFamily);

  if (eligible.length === 0) {
    return null;
  }

  eligible.sort((left, right) => {
    if (left.frontier !== right.frontier) {
      return left.frontier ? -1 : 1;
    }
    const leftRank = priority.indexOf(left.family);
    const rightRank = priority.indexOf(right.family);
    const normalizedLeft = leftRank === -1 ? priority.length : leftRank;
    const normalizedRight = rightRank === -1 ? priority.length : rightRank;
    return normalizedLeft - normalizedRight;
  });

  const best = eligible[0]!;
  return {
    reviewer: best.candidate,
    authorFamily,
    reviewerFamily: best.family,
  };
}

function truncateSection(label: string, content: string, maxChars: number): string {
  const trimmed = content.trim();
  if (trimmed.length === 0 || maxChars <= 0) return "";
  if (trimmed.length <= maxChars) {
    return `## ${label}\n${trimmed}`;
  }
  const sliceLen = Math.max(0, maxChars - 32);
  return `## ${label}\n${trimmed.slice(0, sliceLen)}\n...[truncated]`;
}

export function buildCrossCheckPrompt(input: {
  readonly userPrompt: string;
  readonly assistantResponse: string;
  readonly gitDiff?: string;
  readonly commandOutputs?: ReadonlyArray<string>;
  readonly provenanceReport?: ProvenanceAuditReport;
  readonly domain?: DomainClass;
  readonly maxChars?: number;
}): string {
  const totalBudget = input.maxChars ?? 16_000;
  const header = [
    "You are Browne CrossCheck, an independent decorrelated reviewer.",
    "Audit the candidate response and diff strictly against the user request and evidence.",
    "Actively check for cheap/flash failure modes: fabricated tax/legal/API figures, silently weakened tests, skipped error paths, and arithmetic or net-vs-gross errors.",
    input.domain !== undefined && input.domain !== "general"
      ? `Domain risk class: ${input.domain.toUpperCase()} (apply strict scrutiny).`
      : "",
    "",
    "Respond with ONLY valid JSON matching:",
    '{ "verdict": "sound" | "caveats" | "flawed", "summary": string, "whatsGood": string[], "risksAndErrors": string[], "reasoningBlindSpots": string[], "uncitedBindingClaims": string[], "recommendedAction": "accept" | "fix_in_thread" | "escalate_frontier" }',
  ]
    .filter((line) => line.length > 0)
    .join("\n");

  const remaining = Math.max(1_000, totalBudget - header.length - 120);
  const promptBudget = Math.floor(remaining * 0.25);
  const responseBudget = Math.floor(remaining * 0.35);
  const diffBudget = Math.floor(remaining * 0.25);
  const evidenceBudget = Math.max(400, remaining - promptBudget - responseBudget - diffBudget);

  const provenanceBlock =
    input.provenanceReport !== undefined && input.provenanceReport.uncitedClaims.length > 0
      ? `Uncited binding claims detected deterministically (${input.provenanceReport.uncitedClaims.length}):\n${input.provenanceReport.uncitedClaims
          .map((claim) => `- [${claim.kind}] ${claim.match} (${claim.contextSnippet})`)
          .join("\n")}`
      : "";

  const commandBlock =
    input.commandOutputs !== undefined && input.commandOutputs.length > 0
      ? input.commandOutputs.join("\n---\n")
      : "";

  const sections = [
    header,
    truncateSection("User Prompt", input.userPrompt, promptBudget),
    truncateSection("Candidate Response", input.assistantResponse, responseBudget),
    truncateSection("Git Diff", input.gitDiff ?? "", diffBudget),
    truncateSection(
      "Verification & Grounding Evidence",
      [provenanceBlock, commandBlock].filter((part) => part.length > 0).join("\n\n"),
      evidenceBudget,
    ),
  ].filter((section) => section.length > 0);

  return sections.join("\n\n");
}

function extractJsonCandidate(rawText: string): string | null {
  const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  const firstBrace = rawText.indexOf("{");
  const lastBrace = rawText.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return rawText.slice(firstBrace, lastBrace + 1).trim();
  }
  return null;
}

export function parseCrossCheckVerdict(rawText: string): CrossCheckVerdict {
  const candidate = extractJsonCandidate(rawText);
  if (candidate !== null) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      return decodeCrossCheckVerdict(parsed);
    } catch {
      // Fall through to structured fallback below.
    }
  }

  const cleanSummary = rawText.replace(/\s+/g, " ").trim().slice(0, 400);
  return {
    verdict: "caveats",
    summary:
      cleanSummary.length > 0
        ? `Reviewer output was unstructured: ${cleanSummary}`
        : "Reviewer returned empty unstructured output.",
    whatsGood: [],
    risksAndErrors: ["Critic response did not parse as structured CrossCheckVerdict JSON."],
    reasoningBlindSpots: [],
    uncitedBindingClaims: [],
    recommendedAction: "fix_in_thread",
  };
}

export function shouldAutoCrossCheck(input: {
  readonly domainPolicy: ResolvedDomainPolicy;
  readonly isCheapLane: boolean;
  readonly effort?: string;
  readonly touchedFiles?: ReadonlyArray<string>;
  readonly provenanceReport?: ProvenanceAuditReport;
  readonly maxFilesThreshold?: number;
}): { readonly trigger: boolean; readonly reasons: ReadonlyArray<string> } {
  const reasons: Array<string> = [];
  const files = input.touchedFiles ?? [];
  const maxFiles = input.maxFilesThreshold ?? 3;

  if (input.domainPolicy.autoCrossCheck) {
    reasons.push(
      `Domain policy requires CrossCheck (${input.domainPolicy.matchedDomains.join(", ")})`,
    );
  }

  if (input.provenanceReport?.status === "uncited_claims") {
    reasons.push(
      `Uncited binding claims detected (${input.provenanceReport.uncitedClaims.length})`,
    );
  }

  const isLowCompute = input.isCheapLane || input.effort === "low";
  if (isLowCompute) {
    if (files.some((file) => TEST_FILE_PATTERN.test(file))) {
      reasons.push("Low-compute lane modified test files");
    }
    if (files.length > maxFiles) {
      reasons.push(`Low-compute lane modified ${files.length} files (>${maxFiles})`);
    }
    if (files.some((file) => SENSITIVE_PATH_PATTERN.test(file))) {
      reasons.push("Low-compute lane touched sensitive path");
    }
  }

  return {
    trigger: reasons.length > 0,
    reasons,
  };
}
