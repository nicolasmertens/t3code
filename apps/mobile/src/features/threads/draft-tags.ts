import { normalizeProjectTag } from "@t3tools/client-runtime/state/project-tags";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { ThreadTag, type ServerConfig } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeThreadTag = Schema.decodeUnknownOption(ThreadTag);

export interface KnownMobileTagEntry {
  readonly tag: string;
  readonly threadCount: number;
  readonly fromProjects: boolean;
}

export function canonicalizeMobileTag(
  rawTag: string,
  knownTags: ReadonlyArray<string>,
): string | null {
  const normalized = normalizeProjectTag(rawTag);
  if (!normalized) return null;
  const decoded = decodeThreadTag(normalized);
  if (Option.isNone(decoded)) return null;
  const match = knownTags.find(
    (candidate) => candidate.toLowerCase() === decoded.value.toLowerCase(),
  );
  return match ?? decoded.value;
}

export function collectKnownMobileTags(input: {
  readonly serverConfigs: Iterable<Pick<ServerConfig, "settings">>;
  readonly threads: ReadonlyArray<Pick<EnvironmentThreadShell, "archivedAt" | "tags">>;
  readonly selectedTags?: ReadonlyArray<string>;
}): ReadonlyArray<KnownMobileTagEntry> {
  const byLower = new Map<string, { tag: string; threadCount: number; fromProjects: boolean }>();

  const registerProjectTag = (raw: string) => {
    const normalized = canonicalizeMobileTag(raw, []);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    const existing = byLower.get(key);
    if (existing) {
      existing.fromProjects = true;
      return;
    }
    byLower.set(key, { tag: normalized, threadCount: 0, fromProjects: true });
  };

  for (const config of input.serverConfigs) {
    const tagSettings = config.settings.projectTagSettings;
    for (const tags of Object.values(tagSettings.tagsByProjectKey ?? {})) {
      for (const raw of tags) {
        registerProjectTag(raw);
      }
    }
    for (const rule of tagSettings.autoRules ?? []) {
      registerProjectTag(rule.tag);
    }
    for (const raw of tagSettings.emptyBundles ?? []) {
      registerProjectTag(raw);
    }
    for (const raw of tagSettings.bundleOrder ?? []) {
      registerProjectTag(raw);
    }
  }

  for (const thread of input.threads) {
    if (thread.archivedAt !== null) continue;
    const seenInThread = new Set<string>();
    for (const raw of thread.tags ?? []) {
      const normalized = canonicalizeMobileTag(raw, []);
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (seenInThread.has(key)) continue;
      seenInThread.add(key);
      const existing = byLower.get(key);
      if (existing) {
        existing.threadCount += 1;
      } else {
        byLower.set(key, { tag: normalized, threadCount: 1, fromProjects: false });
      }
    }
  }

  for (const raw of input.selectedTags ?? []) {
    const normalized = canonicalizeMobileTag(raw, []);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (!byLower.has(key)) {
      byLower.set(key, { tag: normalized, threadCount: 0, fromProjects: false });
    }
  }

  return [...byLower.values()].sort(
    (left, right) =>
      right.threadCount - left.threadCount ||
      Number(right.fromProjects) - Number(left.fromProjects) ||
      left.tag.localeCompare(right.tag, undefined, { sensitivity: "base" }),
  );
}

export function toggleMobileTag(
  currentTags: ReadonlyArray<string>,
  rawTag: string,
  knownTags: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const canonical = canonicalizeMobileTag(rawTag, knownTags);
  if (!canonical) return currentTags;
  const targetLower = canonical.toLowerCase();
  if (currentTags.some((candidate) => candidate.toLowerCase() === targetLower)) {
    return currentTags.filter((candidate) => candidate.toLowerCase() !== targetLower);
  }
  return [...currentTags, canonical];
}

export function filterKnownMobileTags(
  entries: ReadonlyArray<KnownMobileTagEntry>,
  query: string,
): ReadonlyArray<KnownMobileTagEntry> {
  const trimmed = query.trim().toLowerCase().replace(/^#+/, "");
  if (!trimmed) return entries;
  return entries.filter((entry) => entry.tag.toLowerCase().includes(trimmed));
}

export function creatableMobileTag(
  query: string,
  entries: ReadonlyArray<KnownMobileTagEntry>,
  selectedTags: ReadonlyArray<string>,
): string | null {
  const knownNames = entries.map((entry) => entry.tag);
  const candidate = canonicalizeMobileTag(query, knownNames);
  if (!candidate) return null;
  const candidateLower = candidate.toLowerCase();
  if (entries.some((entry) => entry.tag.toLowerCase() === candidateLower)) {
    return null;
  }
  if (selectedTags.some((tag) => tag.toLowerCase() === candidateLower)) {
    return null;
  }
  return candidate;
}
