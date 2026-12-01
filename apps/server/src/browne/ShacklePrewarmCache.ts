export interface PrewarmedShackleEntry {
  readonly threadId: string;
  readonly providerThreadId: string;
  readonly coveredToOrdinal: number;
  readonly summaryText: string;
  readonly refinedAtMs: number;
}

const MAX_PREWARM_ENTRIES = 64;
const prewarmCache = new Map<string, PrewarmedShackleEntry>();
const inFlightPrewarms = new Set<string>();

function cacheKey(threadId: string, providerThreadId: string): string {
  return `${threadId}::${providerThreadId}`;
}

export function isPrewarmInFlight(threadId: string, providerThreadId: string): boolean {
  return inFlightPrewarms.has(cacheKey(threadId, providerThreadId));
}

export function markPrewarmInFlight(threadId: string, providerThreadId: string): void {
  inFlightPrewarms.add(cacheKey(threadId, providerThreadId));
}

export function clearPrewarmInFlight(threadId: string, providerThreadId: string): void {
  inFlightPrewarms.delete(cacheKey(threadId, providerThreadId));
}

export function setPrewarmedShackleConclusion(entry: PrewarmedShackleEntry): void {
  const key = cacheKey(entry.threadId, entry.providerThreadId);
  if (prewarmCache.has(key)) {
    prewarmCache.delete(key);
  }
  prewarmCache.set(key, entry);
  while (prewarmCache.size > MAX_PREWARM_ENTRIES) {
    const oldest = prewarmCache.keys().next().value;
    if (oldest === undefined) break;
    prewarmCache.delete(oldest);
  }
}

export function takePrewarmedShackleConclusion(
  threadId: string,
  providerThreadId: string,
  minCoveredOrdinal: number,
): PrewarmedShackleEntry | null {
  const key = cacheKey(threadId, providerThreadId);
  const entry = prewarmCache.get(key);
  if (!entry) return null;
  prewarmCache.delete(key);
  return entry.coveredToOrdinal >= minCoveredOrdinal ? entry : null;
}
