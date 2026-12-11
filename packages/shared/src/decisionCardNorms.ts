const RECOMMENDED_PREFIX_REGEX = /^\s*(?:\(recommended\)|\[recommended\])\s*(?:[-:]\s*)?/i;
const RECOMMENDED_SUFFIX_REGEX = /\s*(?:\(recommended\)|\[recommended\])\s*$/i;
const RAW_UUID_REGEX = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const RAW_THREAD_REF_REGEX = /\bthread:[a-z0-9_-]{8,}\b/i;
const MAX_HEADLINE_CHARS = 240;

export interface ParsedDecisionOption {
  readonly isRecommended: boolean;
  readonly displayLabel: string;
}

/**
 * Extracts recommendation intent from either an explicit boolean flag or a
 * `(Recommended)` / `[Recommended]` marker in the option label.
 */
export function parseRecommendedOption(option: {
  readonly label: string;
  readonly description?: string | undefined;
  readonly recommended?: boolean | undefined;
}): ParsedDecisionOption {
  let stripped = option.label;
  let tagFound = false;

  if (RECOMMENDED_PREFIX_REGEX.test(stripped)) {
    stripped = stripped.replace(RECOMMENDED_PREFIX_REGEX, "");
    tagFound = true;
  }
  if (RECOMMENDED_SUFFIX_REGEX.test(stripped)) {
    stripped = stripped.replace(RECOMMENDED_SUFFIX_REGEX, "");
    tagFound = true;
  }

  const trimmed = stripped.trim();
  return {
    isRecommended: option.recommended === true || tagFound,
    displayLabel: trimmed.length > 0 ? trimmed : option.label.trim() || option.label,
  };
}

/**
 * Evaluates decision questions against 2-second mobile decision-card norms and
 * returns actionable hints when a card would be noisy or ambiguous on a phone.
 */
export function evaluateDecisionCardNorms(
  questions: ReadonlyArray<{
    readonly header?: string | undefined;
    readonly question: string;
    readonly options: ReadonlyArray<{
      readonly label: string;
      readonly description?: string | undefined;
      readonly recommended?: boolean | undefined;
    }>;
  }>,
): string[] {
  const hints: string[] = [];
  const seen = new Set<string>();
  const addHint = (hint: string) => {
    if (seen.has(hint)) return;
    seen.add(hint);
    hints.push(hint);
  };

  for (const question of questions) {
    const headline = question.question.trim();
    if (headline.length > MAX_HEADLINE_CHARS) {
      addHint(
        "Lead with a short plain-English headline under 240 characters for fast mobile scanning.",
      );
    }
    if (RAW_UUID_REGEX.test(headline) || RAW_THREAD_REF_REGEX.test(headline)) {
      addHint(
        "Avoid raw UUIDs or thread IDs in the question headline; describe the choice in plain English.",
      );
    }
    if (
      question.options.length >= 2 &&
      !question.options.some((option) => parseRecommendedOption(option).isRecommended)
    ) {
      addHint(
        "Mark one choice as recommended (via `recommended: true` or `(Recommended)`) when offering multiple options.",
      );
    }
  }

  return hints;
}
