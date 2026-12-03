import { parseBlockActionHref } from "@t3tools/shared/blockActions";

export type MobileBlockActionStatus = "idle" | "starting" | "started";

export interface MobileBlockActionRequest {
  readonly label: string;
  readonly title: string;
  readonly prompt: string;
  readonly copyText: string;
}

const DISAMBIGUATION_HASH_PATTERN = /(?:#t3-action-\d+|-dup-\d+)$/u;

export function deriveMobileBlockActionTitle(text: string, fallback = "Background action"): string {
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const cleaned = firstLine.replace(/^#+\s*/, "").trim();
  const base = cleaned || fallback;
  if (base.length <= 60) return base;
  const end = 59;
  const last = base.charCodeAt(end - 1);
  return `${base.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end)}…`;
}

export function stripBlockActionDisambiguationHash(href: string): string {
  const trimmed = href.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (DISAMBIGUATION_HASH_PATTERN.test(parsed.hash)) {
      if (parsed.hash.startsWith("#t3-action-")) {
        parsed.hash = "";
      } else {
        parsed.hash = parsed.hash.replace(/-dup-\d+$/u, "");
      }
      return parsed.toString();
    }
  } catch {
    // Fall back to direct suffix removal for malformed fragments.
  }
  return trimmed.replace(DISAMBIGUATION_HASH_PATTERN, "");
}

export function buildMobileBlockActionRequest(input: {
  readonly href: string;
  readonly label?: string | null | undefined;
}): MobileBlockActionRequest | null {
  const parsed = parseBlockActionHref(input.href);
  if (parsed === null) return null;

  const trimmedHref = input.href.trim();
  const strippedHref = stripBlockActionDisambiguationHash(trimmedHref);
  const rawLabel = input.label?.trim() ?? "";
  const written = rawLabel === trimmedHref || rawLabel === strippedHref ? "" : rawLabel;

  const label = written || parsed.title || parsed.prompt || "Run action";
  const title = deriveMobileBlockActionTitle(parsed.title ?? label);
  const prompt =
    parsed.prompt ??
    `Carry out "${label}" based on the context above and report the outcome concisely.`;
  const copyText = parsed.prompt ?? label;

  return { label, title, prompt, copyText };
}

export function blockActionStateKey(href: string, sourceItemId?: string | null): string {
  return `${sourceItemId ?? ""}:${href}`;
}
