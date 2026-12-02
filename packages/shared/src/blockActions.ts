export const BLOCK_ACTION_PROTOCOL = "t3-action";
const BLOCK_ACTION_URL_PROTOCOL = `${BLOCK_ACTION_PROTOCOL}:`;
const BLOCK_ACTION_MAX_PROMPT_CHARS = 2_000;
const BLOCK_ACTION_MAX_TITLE_CHARS = 80;

export interface ParsedBlockAction {
  readonly kind: "run";
  readonly prompt: string | null;
  readonly title: string | null;
}

function clampOptionalParam(raw: string | null, maxLength: number): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= maxLength) return trimmed;
  const code = trimmed.charCodeAt(maxLength - 1);
  const safeEnd = code >= 0xd800 && code <= 0xdbff ? maxLength - 1 : maxLength;
  return trimmed.slice(0, safeEnd).trimEnd() || null;
}

/**
 * Parses `t3-action://run` / `t3-action://sidechat` (or `t3-action://v1/run` / `v1/sidechat`)
 * inline action links emitted inside assistant Markdown.
 */
export function parseBlockActionHref(href: string): ParsedBlockAction | null {
  const trimmed = href.trim();
  if (!/^t3-action:\/\//iu.test(trimmed)) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol.toLowerCase() !== BLOCK_ACTION_URL_PROTOCOL) return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname.replace(/\/+$/u, "").toLowerCase();
  const isDirectTarget = (host === "run" || host === "sidechat") && path === "";
  const isVersionedTarget = host === "v1" && (path === "/run" || path === "/sidechat");
  if (!isDirectTarget && !isVersionedTarget) {
    return null;
  }

  return {
    kind: "run",
    prompt: clampOptionalParam(url.searchParams.get("prompt"), BLOCK_ACTION_MAX_PROMPT_CHARS),
    title: clampOptionalParam(url.searchParams.get("title"), BLOCK_ACTION_MAX_TITLE_CHARS),
  };
}

/** Formats a canonical `t3-action://run` link for tests, prompts, and inline pills. */
export function formatBlockActionHref(input?: {
  readonly prompt?: string;
  readonly title?: string;
}): string {
  const params = new URLSearchParams();
  const prompt = input?.prompt?.trim();
  const title = input?.title?.trim();
  if (prompt) params.set("prompt", prompt);
  if (title) params.set("title", title);
  const query = params.toString();
  return query ? `t3-action://run?${query}` : "t3-action://run";
}
