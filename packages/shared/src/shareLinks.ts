import { sanitizeLinkedPrompt } from "./promptLinks.ts";
import { cleanSharedUrl, cleanUrlsInText, extractPrimaryUrl, isXUrl } from "./researchUrl.ts";
import { parseUrl } from "./url.ts";

export const DESKTOP_SHARE_MAX_FILES = 10;
export const DESKTOP_SHARE_MAX_PROMPT_CHARS = 24_000;
const DESKTOP_SHARE_X_TAGS = ["research", "x"] as const;
const DESKTOP_SHARE_DEFAULT_X_RESEARCH_PROMPT = "Research this and check if it is for us to use.";

const SHARE_APP_SCHEME = /^(?:t3code|browne)(?:-[a-z]+)?:$/i;

export interface DesktopSharePayload {
  readonly url: string | null;
  readonly text: string | null;
  readonly title: string | null;
  readonly filePaths: readonly string[];
  readonly source: string | null;
}

export interface DesktopShareDraft {
  readonly prompt: string;
  readonly tags: readonly string[];
  readonly filePaths: readonly string[];
}

function optionalTrimmedParam(params: URLSearchParams, name: string): string | null {
  const value = params.get(name)?.trim() ?? "";
  return value.length > 0 ? value : null;
}

function parseHttpUrl(value: string | null): string | null {
  if (value === null) return null;
  const parsed = parseUrl(value);
  if (!parsed) return null;
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? value : null;
}

function isAbsoluteShareFilePath(value: string): boolean {
  if (value.length === 0 || value.includes("\0")) return false;
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
}

function parseShareFilePaths(params: URLSearchParams): readonly string[] {
  const seen = new Set<string>();
  const filePaths: string[] = [];
  for (const raw of params.getAll("file")) {
    const trimmed = raw.trim();
    if (!isAbsoluteShareFilePath(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    filePaths.push(trimmed);
    if (filePaths.length >= DESKTOP_SHARE_MAX_FILES) break;
  }
  return filePaths;
}

export function parseDesktopShareLink(value: string): DesktopSharePayload | null {
  const parsed = parseUrl(value);
  if (!parsed || !SHARE_APP_SCHEME.test(parsed.protocol)) return null;
  if (parsed.host.toLowerCase() !== "share") return null;
  if (parsed.pathname !== "" && parsed.pathname !== "/") return null;

  const url = parseHttpUrl(optionalTrimmedParam(parsed.searchParams, "url"));
  const text = optionalTrimmedParam(parsed.searchParams, "text");
  const title = optionalTrimmedParam(parsed.searchParams, "title");
  const filePaths = parseShareFilePaths(parsed.searchParams);
  const source = optionalTrimmedParam(parsed.searchParams, "source");

  if (url === null && text === null && title === null && filePaths.length === 0) {
    return null;
  }

  return {
    url,
    text,
    title,
    filePaths,
    source,
  };
}

function clampPrompt(value: string): string {
  if (value.length <= DESKTOP_SHARE_MAX_PROMPT_CHARS) return value;
  return value.slice(0, DESKTOP_SHARE_MAX_PROMPT_CHARS);
}

export function buildDesktopShareDraft(
  payload: DesktopSharePayload,
  options?: { readonly xResearchPrompt?: string },
): DesktopShareDraft {
  const cleanUrl = payload.url !== null ? cleanSharedUrl(payload.url) : null;
  const sanitizedText = payload.text !== null ? sanitizeLinkedPrompt(payload.text).text : "";
  const cleanedText = sanitizedText.length > 0 ? cleanUrlsInText(sanitizedText).trim() : "";
  const sanitizedTitle = payload.title !== null ? sanitizeLinkedPrompt(payload.title).text : "";

  let basePrompt = "";
  const textMatchesTitle =
    cleanUrl !== null && sanitizedTitle.length > 0 && cleanedText === sanitizedTitle;

  if (cleanedText.length > 0 && !textMatchesTitle) {
    if (cleanUrl !== null) {
      basePrompt =
        cleanedText === cleanUrl || cleanedText.includes(cleanUrl)
          ? cleanedText
          : `${cleanedText}\n\n${cleanUrl}`;
    } else {
      basePrompt = cleanedText;
    }
  } else if (cleanUrl !== null) {
    basePrompt = cleanUrl;
  } else if (sanitizedTitle.length > 0) {
    basePrompt = sanitizedTitle;
  }

  const primaryUrl = extractPrimaryUrl({
    ...(cleanUrl !== null ? { url: cleanUrl } : {}),
    ...(basePrompt.length > 0 ? { text: basePrompt } : {}),
  });

  if (primaryUrl !== null && isXUrl(primaryUrl)) {
    const trimmedPrompt = basePrompt.trim();
    const isBareXUrl = trimmedPrompt.length === 0 || cleanUrlsInText(trimmedPrompt) === primaryUrl;
    const researchInstruction =
      options?.xResearchPrompt?.trim() || DESKTOP_SHARE_DEFAULT_X_RESEARCH_PROMPT;
    const prompt = isBareXUrl ? `${primaryUrl}\n\n${researchInstruction}` : basePrompt;
    return {
      prompt: clampPrompt(prompt),
      tags: [...DESKTOP_SHARE_X_TAGS],
      filePaths: payload.filePaths,
    };
  }

  return {
    prompt: clampPrompt(basePrompt),
    tags: [],
    filePaths: payload.filePaths,
  };
}
