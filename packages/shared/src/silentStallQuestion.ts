const TAIL_WINDOW_CHARS = 600;
const DEFAULT_SNIPPET_MAX_LENGTH = 140;
const MIN_TAIL_SENTENCE_CHARS = 40;

export interface SilentStallQuestionMatch {
  readonly phrase: string;
  readonly snippet: string;
}

const WAITING_PATTERNS: ReadonlyArray<RegExp> = [
  // English patterns (adapted from brijr/bodo waiting.ts)
  /(?<!\b(?:not|never|no longer)\s+)\bawaiting (?:your|the human|merge|review|approval|a review|sign-?off|an? (?:ok|okay|answer|decision)|ok|okay)\b/i,
  /(?:^|[.!:;\u2014\u2013-]\s*|\b(?:I'?m|I am|we'?re|we are|still|now|just)\s+)waiting (?:on|for) (?:you|your|the human|approval|review|sign-?off)\b/i,
  /(?<!\b(?:not|never|isn'?t|is not|aren'?t|are not)\s+)\bready for (?:your )?(?:review|approval|a look|merge|sign-?off)\b/i,
  /\b(?:merge|ship|deploy|push) (?:ok|okay|approval)\b/i,
  /\bok(?:ay)? to (?:merge|ship|deploy|push|proceed)\b/i,
  /\byour call\b/i,
  /\b(?:want|would you like) me to\b/i,
  /\b(?:should|shall) I\b/i,
  /\blet me know\b/i,
  /(?<!\b(?:nothing|no|not|never|none|doesn'?t|does not|don'?t|do not|won'?t|will not)\s+)\bneeds? your (?:approval|ok|okay|review|sign-?off|input|decision)\b/i,
  // Dutch patterns
  /(?<!\b(?:niet|nooit)\s+)\bwacht(?:en|end)? op (?:jouw|je) (?:akkoord|review|goedkeuring|antwoord|beslissing|input|bevestiging)\b/i,
  /(?<!\b(?:niet|nooit)\s+)\bklaar voor (?:jouw|je) (?:review|akkoord|goedkeuring|bevestiging)\b/i,
  /\b(?:wil je dat ik|zal ik)\b/i,
  /\blaat (?:het )?(?:me |maar )?weten\b/i,
];

const TRAILING_QUESTION_RE = /\?[\s"')\]}\p{Extended_Pictographic}]*$/u;

function cleanProseForDetection(text: string): string {
  // 1. Drop fenced code blocks so code/logs never trigger false question matches.
  let cleaned = text.replace(/```[\s\S]*?```/g, " ");
  // 2. Strip t3-action:// pills so encoded action prompts never leak into snippets.
  cleaned = cleaned.replace(/\[[^\]]*\]\(<?t3-action:\/\/[^)]+\)/gi, "");
  // 3. Unwrap standard markdown links to their readable label.
  cleaned = cleaned.replace(
    /\[([^\]]+)\]\((?:(?:https?|file|t3-thread):\/\/|mailto:)[^)]+\)/gi,
    "$1",
  );
  // 4. Strip markdown emphasis/code delimiters while keeping SNAKE_CASE underscores intact.
  cleaned = cleaned.replace(/[`*~]/g, "").replace(/(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, "");
  // 5. Trim list/quote/table/heading prefixes and drop separator-only lines.
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^(?:[-*>|#]+\s+)+/, "")
        .trim(),
    )
    .filter((line) => line.length > 0 && !/^[-*|•·\s]+$/.test(line));
  return lines.join("\n").trim();
}

function truncateHeadAtWordBoundary(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const budget = maxLength - 3;
  if (budget <= 0) return text.slice(0, maxLength);
  const slice = text.slice(0, budget);
  const lastSpace = slice.lastIndexOf(" ");
  const trimmed = lastSpace > Math.floor(budget * 0.4) ? slice.slice(0, lastSpace) : slice;
  return `${trimmed.trimEnd()}...`;
}

function truncateTailAtWordBoundary(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const budget = maxLength - 3;
  if (budget <= 0) return text.slice(-maxLength);
  const rawTail = text.slice(-budget);
  const cutInsideWord =
    !/\s/.test(text[text.length - budget - 1] ?? " ") && !/\s/.test(rawTail[0] ?? " ");
  if (cutInsideWord) {
    const firstSpace = rawTail.indexOf(" ");
    if (firstSpace > 0 && firstSpace < rawTail.length - 1) {
      return `...${rawTail.slice(firstSpace + 1).trimStart()}`;
    }
  }
  return `...${rawTail.trimStart()}`;
}

/**
 * Extracts a concise, single-line closing question/prompt snippet (up to `maxLength` chars)
 * from an assistant message.
 */
export function extractSilentStallSnippet(
  text: string,
  maxLength = DEFAULT_SNIPPET_MAX_LENGTH,
): string {
  const cleaned = cleanProseForDetection(text);
  const flat = cleaned.replace(/\s+/g, " ").trim();
  if (flat.length === 0) return "";
  if (flat.length <= maxLength) return flat;

  const tail = flat.length > TAIL_WINDOW_CHARS ? flat.slice(-TAIL_WINDOW_CHARS) : flat;
  const sentences = tail.split(/(?<=[.!?…:])\s+/).filter((sentence) => sentence.length > 0);
  let out = sentences.pop() ?? tail;
  let prependedShortTail = false;

  while (sentences.length > 0 && out.length + 1 + sentences.at(-1)!.length <= maxLength) {
    out = `${sentences.pop()} ${out}`;
  }

  while (sentences.length > 0 && out.length < MIN_TAIL_SENTENCE_CHARS) {
    out = `${sentences.pop()} ${out}`;
    prependedShortTail = true;
  }

  if (out.length <= maxLength) return out;
  return prependedShortTail
    ? truncateTailAtWordBoundary(out, maxLength)
    : truncateHeadAtWordBoundary(out, maxLength);
}

/**
 * Detects when an assistant message ends with a question or waiting prompt for the user
 * without having used a blocking interactive tool.
 */
export function detectSilentStallQuestion(text: string): SilentStallQuestionMatch | null {
  const cleaned = cleanProseForDetection(text);
  if (cleaned.length === 0) return null;
  const tail = cleaned.length > TAIL_WINDOW_CHARS ? cleaned.slice(-TAIL_WINDOW_CHARS) : cleaned;

  let phrase: string | null = null;
  for (const pattern of WAITING_PATTERNS) {
    const match = tail.match(pattern);
    if (match) {
      phrase = match[0];
      break;
    }
  }
  if (phrase === null && TRAILING_QUESTION_RE.test(tail)) {
    phrase = "?";
  }
  if (phrase === null) return null;

  const snippet = extractSilentStallSnippet(tail);
  if (snippet.length === 0) return null;
  return { phrase, snippet };
}
