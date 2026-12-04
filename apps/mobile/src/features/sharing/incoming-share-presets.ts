import type { BringResearchInput } from "@t3tools/contracts";
import { extractPrimaryUrl } from "@t3tools/shared/researchUrl";

export function buildIncomingShareResearchPayload(draftText: string): BringResearchInput {
  const trimmed = draftText.trim();
  const primaryUrl = extractPrimaryUrl({ text: trimmed });
  return {
    ...(primaryUrl !== null ? { url: primaryUrl } : {}),
    text: trimmed,
    source: "mobile-share-preset",
  };
}

export function applyIncomingShareSummarizePreset(draftText: string, instruction: string): string {
  const normalizedInstruction = instruction.trim();
  const trimmedDraft = draftText.trim();
  if (!normalizedInstruction) {
    return draftText;
  }
  if (!trimmedDraft) {
    return normalizedInstruction;
  }
  if (
    trimmedDraft === normalizedInstruction ||
    trimmedDraft.startsWith(`${normalizedInstruction}\n`) ||
    trimmedDraft.startsWith(`${normalizedInstruction} `)
  ) {
    return draftText;
  }
  return `${normalizedInstruction}\n\n${trimmedDraft}`;
}
