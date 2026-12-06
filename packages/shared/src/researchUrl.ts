import { parseUrl } from "./url.ts";

const X_HOSTNAMES = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
  "fxtwitter.com",
  "vxtwitter.com",
]);

const YOUTUBE_HOSTNAMES = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);

const REDDIT_HOSTNAMES = new Set([
  "reddit.com",
  "www.reddit.com",
  "old.reddit.com",
  "m.reddit.com",
  "redd.it",
]);

const GLOBAL_TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
  "mc_cid",
  "mc_eid",
  "mkt_tok",
  "igshid",
  "igsh",
  "si",
  "trk",
  "trkinfo",
  "trackingid",
  "lipi",
  "midtoken",
  "midsig",
  "ref_src",
  "ref_url",
  "share_id",
  "rdt",
  "twclid",
  "yclid",
  "_hsenc",
  "_hsmi",
  "hsctatracking",
  "spm",
  "pp",
  "ab_channel",
]);

const X_TRACKING_PARAMS = new Set([
  "s",
  "t",
  "a",
  "src",
  "cxt",
  "cn",
  "reflog",
  "mx",
  "ref",
  "feature",
]);

const YOUTUBE_PRESERVED_PARAMS = new Set(["v", "t", "list", "index"]);

const YOUTUBE_TRACKING_PARAMS = new Set(["si", "pp", "feature", "ab_channel"]);

const REDDIT_TRACKING_PARAMS = new Set(["rdt", "share_id", "ref", "ref_source", "correlation_id"]);

const URL_TOKEN_PATTERN = /https?:\/\/[^\s<>()]+/gi;
const TRAILING_PUNCTUATION_PATTERN = /[.,;:!?)"'\]]+$/;

function isHttpProtocol(protocol: string): boolean {
  return protocol === "http:" || protocol === "https:";
}

function splitTrailingUrlPunctuation(token: string): {
  readonly urlPart: string;
  readonly trailing: string;
} {
  const match = TRAILING_PUNCTUATION_PATTERN.exec(token);
  if (!match) {
    return { urlPart: token, trailing: "" };
  }
  const trailing = match[0];
  return {
    urlPart: token.slice(0, token.length - trailing.length),
    trailing,
  };
}

export function isXUrl(rawUrl: string): boolean {
  const parsed = parseUrl(rawUrl.trim());
  if (!parsed || !isHttpProtocol(parsed.protocol)) {
    return false;
  }
  return X_HOSTNAMES.has(parsed.hostname.toLowerCase());
}

export function extractXStatusInfo(rawUrl: string): {
  readonly handle: string | null;
  readonly statusId: string;
} | null {
  const parsed = parseUrl(rawUrl.trim());
  if (!parsed || !isHttpProtocol(parsed.protocol)) {
    return null;
  }
  if (!X_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    return null;
  }
  const trimmedPath = parsed.pathname.replace(/\/+$/, "");
  const webStatusMatch = /^\/i\/web\/status\/(\d+)$/i.exec(trimmedPath);
  if (webStatusMatch?.[1]) {
    return { handle: null, statusId: webStatusMatch[1] };
  }
  const directStatusMatch = /^\/([^/]+)\/status\/(\d+)$/i.exec(trimmedPath);
  if (!directStatusMatch?.[1] || !directStatusMatch[2]) {
    return null;
  }
  const handle = directStatusMatch[1].toLowerCase() === "i" ? null : directStatusMatch[1];
  return { handle, statusId: directStatusMatch[2] };
}

function shouldDeleteSearchParam(
  hostname: string,
  keyLower: string,
  isX: boolean,
  isYouTube: boolean,
  isReddit: boolean,
): boolean {
  if (isYouTube && YOUTUBE_PRESERVED_PARAMS.has(keyLower)) {
    return false;
  }
  if (keyLower.startsWith("utm_") || GLOBAL_TRACKING_PARAMS.has(keyLower)) {
    return true;
  }
  if (isX && X_TRACKING_PARAMS.has(keyLower)) {
    return true;
  }
  if (isYouTube && YOUTUBE_TRACKING_PARAMS.has(keyLower)) {
    return true;
  }
  if (isReddit && REDDIT_TRACKING_PARAMS.has(keyLower)) {
    return true;
  }
  return false;
}

export function cleanSharedUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return trimmed;
  }
  const parsed = parseUrl(trimmed);
  if (!parsed || !isHttpProtocol(parsed.protocol)) {
    return trimmed;
  }

  const hostLower = parsed.hostname.toLowerCase();
  const isX = X_HOSTNAMES.has(hostLower);
  const isYouTube = YOUTUBE_HOSTNAMES.has(hostLower);
  const isReddit = REDDIT_HOSTNAMES.has(hostLower);

  if (isX) {
    parsed.hostname = "x.com";
    if (/^\/(?:i\/web\/status|[^/]+\/status)\/\d+\/+$/i.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "");
    }
  }

  const keysToDelete: string[] = [];
  for (const [key] of parsed.searchParams.entries()) {
    if (shouldDeleteSearchParam(hostLower, key.toLowerCase(), isX, isYouTube, isReddit)) {
      keysToDelete.push(key);
    }
  }
  for (const key of keysToDelete) {
    parsed.searchParams.delete(key);
  }
  parsed.search = parsed.searchParams.toString();

  return parsed.toString();
}

export function cleanUrlsInText(text: string): string {
  return text.replace(URL_TOKEN_PATTERN, (match) => {
    const { urlPart, trailing } = splitTrailingUrlPunctuation(match);
    if (!urlPart) {
      return match;
    }
    const parsed = parseUrl(urlPart);
    if (!parsed || !isHttpProtocol(parsed.protocol)) {
      return match;
    }
    return `${cleanSharedUrl(urlPart)}${trailing}`;
  });
}

export function extractPrimaryUrl(input: {
  readonly url?: string | undefined;
  readonly text?: string | undefined;
}): string | null {
  const direct = input.url?.trim() ?? "";
  if (direct) {
    const parsedDirect = parseUrl(direct);
    if (parsedDirect && isHttpProtocol(parsedDirect.protocol)) {
      return cleanSharedUrl(direct);
    }
  }

  const text = input.text?.trim() ?? "";
  if (!text) {
    return null;
  }

  URL_TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_TOKEN_PATTERN.exec(text)) !== null) {
    const { urlPart } = splitTrailingUrlPunctuation(match[0]);
    if (!urlPart) {
      continue;
    }
    const parsed = parseUrl(urlPart);
    if (parsed && isHttpProtocol(parsed.protocol)) {
      return cleanSharedUrl(urlPart);
    }
  }
  return null;
}

export function normalizeResearchDedupBase(input: {
  readonly canonicalUrl: string | null;
  readonly text: string;
}): { readonly kind: "x-status" | "url" | "text"; readonly value: string } {
  if (input.canonicalUrl !== null) {
    const cleaned = cleanSharedUrl(input.canonicalUrl);
    const xStatus = extractXStatusInfo(cleaned);
    if (xStatus) {
      return { kind: "x-status", value: xStatus.statusId };
    }
    const parsed = parseUrl(cleaned);
    if (parsed && isHttpProtocol(parsed.protocol)) {
      const protocol = parsed.protocol.toLowerCase();
      const host = parsed.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, "");
      const port =
        (protocol === "http:" && parsed.port === "80") ||
        (protocol === "https:" && parsed.port === "443") ||
        parsed.port === ""
          ? ""
          : `:${parsed.port}`;
      const pathname = parsed.pathname === "/" ? "/" : parsed.pathname.replace(/\/+$/, "") || "/";
      const sortedParams = [...parsed.searchParams.entries()].sort(([k1, v1], [k2, v2]) =>
        k1 === k2 ? v1.localeCompare(v2) : k1.localeCompare(k2),
      );
      const searchParams = new URLSearchParams();
      for (const [k, v] of sortedParams) {
        searchParams.append(k, v);
      }
      const query = searchParams.toString();
      const hash = parsed.hash.startsWith("#/") ? parsed.hash : "";
      const normalized = `${protocol}//${host}${port}${pathname}${query ? `?${query}` : ""}${hash}`;
      return { kind: "url", value: normalized };
    }
  }

  return {
    kind: "text",
    value: input.text.replaceAll(/\s+/g, " ").trim().toLowerCase(),
  };
}
