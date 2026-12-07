import { normalizeProjectTags } from "@t3tools/client-runtime/state/project-tags";
import type { BringResearchInput } from "@t3tools/contracts";
import { cleanUrlsInText, extractPrimaryUrl, isXUrl } from "@t3tools/shared/researchUrl";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

export const INCOMING_X_SHARE_TAGS = ["research", "x"] as const;

export function defaultXShareResearchPrompt(resolve: MessageResolver = m): string {
  return resolve(msg("Research this and check if it is for us to use."));
}

export function applyIncomingXShareDefaults(input: {
  readonly text: string;
  readonly resolve?: MessageResolver;
}): {
  readonly text: string;
  readonly tags?: ReadonlyArray<string>;
} {
  const trimmed = input.text.trim();
  const primaryUrl = extractPrimaryUrl({ text: trimmed });
  if (primaryUrl === null || !isXUrl(primaryUrl)) {
    return { text: input.text };
  }
  if (cleanUrlsInText(trimmed) === primaryUrl) {
    return {
      text: `${primaryUrl}\n\n${defaultXShareResearchPrompt(input.resolve)}`,
      tags: INCOMING_X_SHARE_TAGS,
    };
  }
  return {
    text: input.text,
    tags: INCOMING_X_SHARE_TAGS,
  };
}

export function stripIncomingSharePrefillPrompt(draftText: string, prefillPrompt: string): string {
  const normalizedPrefill = prefillPrompt.trim();
  if (!normalizedPrefill) {
    return draftText;
  }
  const trimmedEnd = draftText.trimEnd();
  if (trimmedEnd === normalizedPrefill) {
    return "";
  }
  for (const separator of ["\n\n", "\n"]) {
    const suffix = `${separator}${normalizedPrefill}`;
    if (trimmedEnd.endsWith(suffix)) {
      return trimmedEnd.slice(0, trimmedEnd.length - suffix.length).trimEnd();
    }
  }
  return draftText;
}

export function buildIncomingShareResearchPayload(
  draftText: string,
  options?: {
    readonly tags?: ReadonlyArray<string>;
    readonly prefillPrompt?: string;
  },
): BringResearchInput {
  const stripped =
    options?.prefillPrompt !== undefined
      ? stripIncomingSharePrefillPrompt(draftText, options.prefillPrompt)
      : draftText;
  const trimmed = stripped.trim();
  const payloadText = trimmed.length > 0 ? trimmed : draftText.trim();
  const primaryUrl = extractPrimaryUrl({ text: payloadText });
  const tags = options?.tags ? normalizeProjectTags(options.tags) : [];
  return {
    ...(primaryUrl !== null ? { url: primaryUrl } : {}),
    text: payloadText,
    ...(tags.length > 0 ? { tags } : {}),
    source: "mobile-share-preset",
  };
}

export function applyIncomingShareSummarizePreset(
  draftText: string,
  instruction: string,
  prefillPrompt?: string,
): string {
  const baseText =
    prefillPrompt !== undefined
      ? stripIncomingSharePrefillPrompt(draftText, prefillPrompt)
      : draftText;
  const normalizedInstruction = instruction.trim();
  const trimmedDraft = baseText.trim();
  if (!normalizedInstruction) {
    return baseText;
  }
  if (!trimmedDraft) {
    return normalizedInstruction;
  }
  if (
    trimmedDraft === normalizedInstruction ||
    trimmedDraft.startsWith(`${normalizedInstruction}\n`) ||
    trimmedDraft.startsWith(`${normalizedInstruction} `)
  ) {
    return baseText;
  }
  return `${normalizedInstruction}\n\n${trimmedDraft}`;
}
