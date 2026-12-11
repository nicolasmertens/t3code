const MAX_TOUCH_LENGTH = 200;
const MAX_TOUCHES = 32;

const PR_REF_REGEX = /^(?:pr(?:\s+#?|#)|#)(\d+)$/i;
const PR_URL_REGEX = /^https?:\/\/[^/]+\/.+?\/(?:pull|merge_requests)\/(\d+)(?:[/?#].*)?$/i;

/**
 * Normalizes a claimed PR reference, file path, directory, or glob pattern so
 * overlapping claims compare cleanly across threads and worktrees.
 */
export function normalizeTouch(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const prMatch = PR_REF_REGEX.exec(trimmed) ?? PR_URL_REGEX.exec(trimmed);
  if (prMatch?.[1]) {
    return `#${prMatch[1]}`;
  }

  let normalized = trimmed.replaceAll("\\", "/").replace(/\/{2,}/g, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  normalized = normalized.replace(/^\/+/, "").replace(/\/+$/, "");
  if (normalized.length === 0) return null;

  return normalized.slice(0, MAX_TOUCH_LENGTH).replace(/\/+$/, "") || null;
}

/**
 * Normalizes, deduplicates (preserving insertion order), and caps a touch list.
 */
export function normalizeTouches(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const normalized = normalizeTouch(item);
    if (normalized === null || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= MAX_TOUCHES) break;
  }
  return out;
}

function stripDirectoryGlobSuffix(path: string): string {
  if (path.endsWith("/**")) return path.slice(0, -3);
  if (path.endsWith("/*")) return path.slice(0, -2);
  return path;
}

function escapeRegExpChar(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

function globToRegExp(pattern: string): RegExp {
  let out = "^";
  let i = 0;
  while (i < pattern.length) {
    if (pattern.startsWith("**/", i)) {
      out += "(?:.*/)?";
      i += 3;
    } else if (pattern.startsWith("**", i)) {
      out += ".*";
      i += 2;
    } else if (pattern[i] === "*") {
      out += "[^/]*";
      i += 1;
    } else if (pattern[i] === "?") {
      out += "[^/]";
      i += 1;
    } else {
      out += escapeRegExpChar(pattern[i]!);
      i += 1;
    }
  }
  out += "$";
  return new RegExp(out);
}

function matchesGlob(pattern: string, target: string): boolean {
  if (!/[*?]/.test(pattern)) return false;
  return globToRegExp(pattern).test(target);
}

/**
 * Returns true when two normalized touches collide (same PR, same path, directory
 * subtree containment, or glob match in either direction).
 */
export function touchesOverlap(rawA: string, rawB: string): boolean {
  const a = normalizeTouch(rawA);
  const b = normalizeTouch(rawB);
  if (a === null || b === null) return false;
  if (a === b) return true;
  if (a.startsWith("#") || b.startsWith("#")) return false;

  const dirA = stripDirectoryGlobSuffix(a);
  const dirB = stripDirectoryGlobSuffix(b);
  if (dirA.length > 0 && b.startsWith(`${dirA}/`)) return true;
  if (dirB.length > 0 && a.startsWith(`${dirB}/`)) return true;

  return matchesGlob(a, b) || matchesGlob(b, a);
}

/**
 * Returns unique entries from `theirs` that overlap any entry in `mine`.
 */
export function findSharedTouches(mine: readonly string[], theirs: readonly string[]): string[] {
  const normalizedMine = normalizeTouches(mine);
  const normalizedTheirs = normalizeTouches(theirs);
  if (normalizedMine.length === 0 || normalizedTheirs.length === 0) return [];

  const shared: string[] = [];
  for (const candidate of normalizedTheirs) {
    if (normalizedMine.some((entry) => touchesOverlap(entry, candidate))) {
      shared.push(candidate);
    }
  }
  return shared;
}
