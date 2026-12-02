import type {
  ProjectTagAutoRule,
  ProjectTagAutoRuleKind,
  ProjectTagSettings,
} from "@t3tools/contracts";

import { normalizeProjectPathForComparison } from "./projects.ts";

const MAX_PROJECT_TAG_LENGTH = 32;

const GENERIC_WORKSPACE_PARENT_NAMES = new Set([
  "projects",
  "project",
  "code",
  "dev",
  "src",
  "repos",
  "repositories",
  "work",
  "workspace",
  "workspaces",
  "scratch",
  "home",
  "users",
  "t3",
  ".t3",
  "desktop",
  "documents",
  "ventures",
]);

export interface ProjectTagCandidate {
  readonly projectKey: string;
  readonly displayName: string;
  readonly workspaceRoot?: string | undefined;
  readonly repositoryOwner?: string | null | undefined;
  readonly trackedFolderPaths?: readonly string[] | undefined;
  readonly isScratch?: boolean | undefined;
  readonly archived?: boolean | undefined;
}

export interface ProjectTagSummary {
  readonly tag: string;
  readonly projectKeys: readonly string[];
  readonly count: number;
}

export interface ProjectTagBundleSuggestion {
  readonly tag: string;
  readonly projectKeys: readonly string[];
  readonly rule: ProjectTagAutoRule;
  readonly source: ProjectTagAutoRuleKind;
}

export function normalizeProjectTag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_PROJECT_TAG_LENGTH)
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function normalizeProjectTags(tags: readonly string[]): string[] {
  const seenLower = new Set<string>();
  const normalized: string[] = [];
  for (const raw of tags) {
    const tag = normalizeProjectTag(raw);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seenLower.has(key)) continue;
    seenLower.add(key);
    normalized.push(tag);
  }
  return normalized;
}

function normalizePathSlashes(pathValue: string): string {
  const normalized = normalizeProjectPathForComparison(pathValue).replaceAll("\\", "/");
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

function isWithinDirectoryPrefix(candidatePath: string, parentPath: string): boolean {
  const candidate = normalizePathSlashes(candidatePath);
  const parent = normalizePathSlashes(parentPath);
  if (!candidate || !parent) return false;
  return candidate === parent || candidate.startsWith(`${parent}/`);
}

function matchesProjectTagAutoRule(
  project: ProjectTagCandidate,
  rule: ProjectTagAutoRule,
): boolean {
  if (project.isScratch) return false;

  switch (rule.kind) {
    case "title_prefix": {
      const prefix = rule.value.trim().toLowerCase();
      if (prefix.length === 0) return false;
      const title = project.displayName.trim().toLowerCase();
      return (
        title === prefix ||
        title.startsWith(`${prefix} -`) ||
        title.startsWith(`${prefix}:`) ||
        title.startsWith(`${prefix} /`) ||
        title.startsWith(`${prefix}-`) ||
        title.startsWith(`${prefix} `)
      );
    }
    case "workspace_parent": {
      const candidates = [
        ...(project.workspaceRoot ? [project.workspaceRoot] : []),
        ...(project.trackedFolderPaths ?? []),
      ];
      return candidates.some((candidate) => isWithinDirectoryPrefix(candidate, rule.value));
    }
    case "git_owner": {
      const owner = project.repositoryOwner?.trim().toLowerCase();
      const target = rule.value.trim().toLowerCase();
      return Boolean(owner && target && owner === target);
    }
  }
}

export function resolveEffectiveProjectTags(
  project: ProjectTagCandidate,
  tagsByProjectKey: Readonly<Record<string, readonly string[]>>,
  autoRules: readonly ProjectTagAutoRule[],
): string[] {
  const explicit = tagsByProjectKey[project.projectKey] ?? [];
  const ruleTags = autoRules
    .filter((rule) => matchesProjectTagAutoRule(project, rule))
    .map((rule) => rule.tag);
  return normalizeProjectTags([...explicit, ...ruleTags]);
}

export function addTagToProjectSettings(input: {
  readonly projectKey: string;
  readonly tag: string;
  readonly tagsByProjectKey: Readonly<Record<string, readonly string[]>>;
  readonly autoRules: readonly ProjectTagAutoRule[];
}): {
  readonly tagsByProjectKey: Record<string, string[]>;
  readonly autoRules: ProjectTagAutoRule[];
} {
  const normalized = normalizeProjectTag(input.tag);
  const nextTagsByProjectKey = cloneTagsRecord(input.tagsByProjectKey);
  const nextAutoRules = [...input.autoRules];
  if (!normalized) {
    return { tagsByProjectKey: nextTagsByProjectKey, autoRules: nextAutoRules };
  }
  nextTagsByProjectKey[input.projectKey] = normalizeProjectTags([
    ...(nextTagsByProjectKey[input.projectKey] ?? []),
    normalized,
  ]);
  return { tagsByProjectKey: nextTagsByProjectKey, autoRules: nextAutoRules };
}

export function removeTagFromProjectSettings(input: {
  readonly projectKey: string;
  readonly tag: string;
  readonly projects: readonly ProjectTagCandidate[];
  readonly tagsByProjectKey: Readonly<Record<string, readonly string[]>>;
  readonly autoRules: readonly ProjectTagAutoRule[];
}): {
  readonly tagsByProjectKey: Record<string, string[]>;
  readonly autoRules: ProjectTagAutoRule[];
} {
  const targetLower = normalizeProjectTag(input.tag)?.toLowerCase();
  const nextTagsByProjectKey = cloneTagsRecord(input.tagsByProjectKey);
  if (!targetLower) {
    return { tagsByProjectKey: nextTagsByProjectKey, autoRules: [...input.autoRules] };
  }

  const remainingForTarget = (nextTagsByProjectKey[input.projectKey] ?? []).filter(
    (candidate) => normalizeProjectTag(candidate)?.toLowerCase() !== targetLower,
  );
  if (remainingForTarget.length > 0) {
    nextTagsByProjectKey[input.projectKey] = remainingForTarget;
  } else {
    delete nextTagsByProjectKey[input.projectKey];
  }

  const targetProject = input.projects.find(
    (candidate) => candidate.projectKey === input.projectKey,
  );
  const removedRules: ProjectTagAutoRule[] = [];
  const nextAutoRules: ProjectTagAutoRule[] = [];

  for (const rule of input.autoRules) {
    const ruleTagLower = normalizeProjectTag(rule.tag)?.toLowerCase();
    if (
      ruleTagLower === targetLower &&
      targetProject &&
      matchesProjectTagAutoRule(targetProject, rule)
    ) {
      removedRules.push(rule);
    } else {
      nextAutoRules.push(rule);
    }
  }

  if (removedRules.length > 0) {
    for (const candidate of input.projects) {
      if (candidate.projectKey === input.projectKey) continue;
      const matched = removedRules.find((rule) => matchesProjectTagAutoRule(candidate, rule));
      if (!matched) continue;
      nextTagsByProjectKey[candidate.projectKey] = normalizeProjectTags([
        ...(nextTagsByProjectKey[candidate.projectKey] ?? []),
        matched.tag,
      ]);
    }
  }

  return { tagsByProjectKey: nextTagsByProjectKey, autoRules: nextAutoRules };
}

function extractTitlePrefix(displayName: string): string | null {
  const trimmed = displayName.trim();
  const match = /^(.+?)(?:\s+-\s+|:\s+|\s+\/\s+)/.exec(trimmed);
  const rawPrefix = match?.[1]?.trim() ?? "";
  const normalized = normalizeProjectTag(rawPrefix);
  if (!normalized || normalized.length < 2) return null;
  return normalized;
}

function getWorkspaceParentInfo(
  workspaceRoot: string,
): { readonly parentPath: string; readonly parentBase: string } | null {
  const normalized = normalizePathSlashes(workspaceRoot);
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash <= 0) return null;
  const parentPath = normalized.slice(0, lastSlash);
  const parentSlash = parentPath.lastIndexOf("/");
  const parentBase = parentPath.slice(parentSlash + 1);
  if (!parentBase) return null;
  return { parentPath, parentBase };
}

export function suggestProjectTagBundles(
  projects: readonly ProjectTagCandidate[],
  tagsByProjectKey: Readonly<Record<string, readonly string[]>>,
  autoRules: readonly ProjectTagAutoRule[],
): ProjectTagBundleSuggestion[] {
  const eligible = projects.filter((project) => !project.isScratch && !project.archived);
  const rawProposals: ProjectTagBundleSuggestion[] = [];

  // 1. Title prefix clustering (e.g., "Mubo - Figurines" + "Mubo - Games" + "Mubo")
  const prefixClusters = new Map<string, { displayPrefix: string; projectKeys: Set<string> }>();
  for (const project of eligible) {
    const prefix = extractTitlePrefix(project.displayName);
    if (!prefix) continue;
    const key = prefix.toLowerCase();
    const entry = prefixClusters.get(key) ?? {
      displayPrefix: prefix,
      projectKeys: new Set<string>(),
    };
    entry.projectKeys.add(project.projectKey);
    prefixClusters.set(key, entry);
  }
  for (const project of eligible) {
    const exactKey = normalizeProjectTag(project.displayName)?.toLowerCase();
    if (!exactKey) continue;
    const cluster = prefixClusters.get(exactKey);
    if (cluster) {
      cluster.projectKeys.add(project.projectKey);
    }
  }
  for (const cluster of prefixClusters.values()) {
    if (cluster.projectKeys.size < 2) continue;
    rawProposals.push({
      tag: cluster.displayPrefix,
      projectKeys: [...cluster.projectKeys],
      rule: {
        tag: cluster.displayPrefix,
        kind: "title_prefix",
        value: cluster.displayPrefix,
      },
      source: "title_prefix",
    });
  }

  // 2. Workspace parent folder clustering (ignoring generic container dirs)
  const parentClusters = new Map<
    string,
    { parentPath: string; displayTag: string; projectKeys: Set<string> }
  >();
  for (const project of eligible) {
    if (!project.workspaceRoot) continue;
    const parent = getWorkspaceParentInfo(project.workspaceRoot);
    if (!parent) continue;
    const tag = normalizeProjectTag(parent.parentBase);
    if (!tag || tag.length < 2 || GENERIC_WORKSPACE_PARENT_NAMES.has(tag.toLowerCase())) {
      continue;
    }
    const clusterKey = parent.parentPath.toLowerCase();
    const entry = parentClusters.get(clusterKey) ?? {
      parentPath: parent.parentPath,
      displayTag: tag,
      projectKeys: new Set<string>(),
    };
    entry.projectKeys.add(project.projectKey);
    parentClusters.set(clusterKey, entry);
  }
  for (const cluster of parentClusters.values()) {
    if (cluster.projectKeys.size < 2) continue;
    rawProposals.push({
      tag: cluster.displayTag,
      projectKeys: [...cluster.projectKeys],
      rule: {
        tag: cluster.displayTag,
        kind: "workspace_parent",
        value: cluster.parentPath,
      },
      source: "workspace_parent",
    });
  }

  // 3. Git remote owner clustering
  const ownerClusters = new Map<string, { displayOwner: string; projectKeys: Set<string> }>();
  for (const project of eligible) {
    const rawOwner = project.repositoryOwner?.trim();
    if (!rawOwner) continue;
    const tag = normalizeProjectTag(rawOwner);
    if (!tag || tag.length < 2) continue;
    const ownerKey = rawOwner.toLowerCase();
    const entry = ownerClusters.get(ownerKey) ?? {
      displayOwner: tag,
      projectKeys: new Set<string>(),
    };
    entry.projectKeys.add(project.projectKey);
    ownerClusters.set(ownerKey, entry);
  }
  for (const cluster of ownerClusters.values()) {
    if (cluster.projectKeys.size < 2) continue;
    rawProposals.push({
      tag: cluster.displayOwner,
      projectKeys: [...cluster.projectKeys],
      rule: {
        tag: cluster.displayOwner,
        kind: "git_owner",
        value: cluster.displayOwner,
      },
      source: "git_owner",
    });
  }

  const effectiveByKey = new Map(
    eligible.map((project) => [
      project.projectKey,
      new Set(
        resolveEffectiveProjectTags(project, tagsByProjectKey, autoRules).map((tag) =>
          tag.toLowerCase(),
        ),
      ),
    ]),
  );
  const existingRuleKeys = new Set(
    autoRules.map((rule) => `${rule.kind}:${rule.value.trim().toLowerCase()}`),
  );

  const seenProjectSets = new Set<string>();
  for (const rule of autoRules) {
    const matchedKeys = eligible
      .filter((project) => matchesProjectTagAutoRule(project, rule))
      .map((project) => project.projectKey)
      .sort();
    if (matchedKeys.length >= 2) {
      seenProjectSets.add(matchedKeys.join("\0"));
    }
  }
  const seenTags = new Set<string>();
  const suggestions: ProjectTagBundleSuggestion[] = [];

  for (const proposal of rawProposals) {
    const tagLower = proposal.tag.toLowerCase();
    if (seenTags.has(tagLower)) continue;
    const sortedKeys = [...proposal.projectKeys].sort();
    const setKey = sortedKeys.join("\0");
    if (seenProjectSets.has(setKey)) continue;

    const ruleKey = `${proposal.rule.kind}:${proposal.rule.value.trim().toLowerCase()}`;
    if (existingRuleKeys.has(ruleKey)) continue;

    const allAlreadyTagged = proposal.projectKeys.every(
      (projectKey) => effectiveByKey.get(projectKey)?.has(tagLower) ?? false,
    );
    if (allAlreadyTagged) continue;

    seenTags.add(tagLower);
    seenProjectSets.add(setKey);
    suggestions.push(proposal);
  }

  return suggestions.sort(
    (left, right) =>
      right.projectKeys.length - left.projectKeys.length || left.tag.localeCompare(right.tag),
  );
}

export function applySuggestedProjectTagBundles(input: {
  readonly suggestions: readonly ProjectTagBundleSuggestion[];
  readonly tagsByProjectKey: Readonly<Record<string, readonly string[]>>;
  readonly autoRules: readonly ProjectTagAutoRule[];
}): {
  readonly tagsByProjectKey: Record<string, string[]>;
  readonly autoRules: ProjectTagAutoRule[];
} {
  const nextTagsByProjectKey = cloneTagsRecord(input.tagsByProjectKey);
  const nextAutoRules = [...input.autoRules];
  const seenRuleKeys = new Set(
    nextAutoRules.map(
      (rule) => `${rule.tag.toLowerCase()}\0${rule.kind}\0${rule.value.trim().toLowerCase()}`,
    ),
  );

  for (const suggestion of input.suggestions) {
    const tag = normalizeProjectTag(suggestion.tag);
    if (!tag) continue;
    for (const projectKey of suggestion.projectKeys) {
      nextTagsByProjectKey[projectKey] = normalizeProjectTags([
        ...(nextTagsByProjectKey[projectKey] ?? []),
        tag,
      ]);
    }
    const ruleKey = `${tag.toLowerCase()}\0${suggestion.rule.kind}\0${suggestion.rule.value.trim().toLowerCase()}`;
    if (!seenRuleKeys.has(ruleKey)) {
      seenRuleKeys.add(ruleKey);
      nextAutoRules.push({
        tag,
        kind: suggestion.rule.kind,
        value: suggestion.rule.value,
      });
    }
  }

  return { tagsByProjectKey: nextTagsByProjectKey, autoRules: nextAutoRules };
}

export function collectProjectTagSummaries(
  projects: readonly ProjectTagCandidate[],
  tagsByProjectKey: Readonly<Record<string, readonly string[]>>,
  autoRules: readonly ProjectTagAutoRule[],
): ProjectTagSummary[] {
  const byTagLower = new Map<string, { tag: string; projectKeys: string[] }>();

  for (const project of projects) {
    const tags = resolveEffectiveProjectTags(project, tagsByProjectKey, autoRules);
    for (const tag of tags) {
      const key = tag.toLowerCase();
      const entry = byTagLower.get(key) ?? { tag, projectKeys: [] };
      if (!entry.projectKeys.includes(project.projectKey)) {
        entry.projectKeys.push(project.projectKey);
      }
      byTagLower.set(key, entry);
    }
  }

  return [...byTagLower.values()]
    .map((entry) => ({
      tag: entry.tag,
      projectKeys: entry.projectKeys,
      count: entry.projectKeys.length,
    }))
    .sort((left, right) => right.count - left.count || left.tag.localeCompare(right.tag));
}

export function resolveActiveProjectTag(
  projectScopeKeys: readonly string[],
  tagSummaries: readonly ProjectTagSummary[],
): string | null {
  if (projectScopeKeys.length === 0) return null;
  const scopeSet = new Set(projectScopeKeys);
  const matched = tagSummaries.find(
    (summary) =>
      summary.projectKeys.length === scopeSet.size &&
      summary.projectKeys.every((projectKey) => scopeSet.has(projectKey)),
  );
  return matched?.tag ?? null;
}

/**
 * Resolves the active sidebar project tag(s) for the current project scope.
 * Returns the exact bundle tag if one matches, or all tags whose entire project
 * set is included in `projectScopeKeys` (e.g. Shift-clicked combined tags).
 */
export function resolveActiveProjectTags(
  projectScopeKeys: readonly string[],
  tagSummaries: readonly ProjectTagSummary[],
): string[] {
  if (projectScopeKeys.length === 0) return [];
  const exact = resolveActiveProjectTag(projectScopeKeys, tagSummaries);
  if (exact !== null) return [exact];
  const scopeSet = new Set(projectScopeKeys);
  const matched = tagSummaries.filter(
    (summary) =>
      summary.projectKeys.length > 0 &&
      summary.projectKeys.every((projectKey) => scopeSet.has(projectKey)),
  );
  const topLevel = matched.filter(
    (summary) =>
      !matched.some(
        (other) =>
          other !== summary &&
          other.projectKeys.length > summary.projectKeys.length &&
          summary.projectKeys.every((key) => other.projectKeys.includes(key)),
      ),
  );
  return normalizeProjectTags(topLevel.map((summary) => summary.tag));
}

/**
 * Checks whether any tag on a thread matches an entry in `activeTagsLower`
 * (case-insensitively after normalization).
 */
export function threadMatchesAnyProjectTag(
  threadTags: readonly string[] | undefined,
  activeTagsLower: ReadonlySet<string> | null | undefined,
): boolean {
  if (!threadTags || threadTags.length === 0 || !activeTagsLower || activeTagsLower.size === 0) {
    return false;
  }
  return threadTags.some((raw) => {
    const normalized = normalizeProjectTag(raw);
    return normalized !== null && activeTagsLower.has(normalized.toLowerCase());
  });
}

/**
 * Inverse project-tag filter state for excluding either all project-tagged
 * projects/threads ("untagged") or a chosen subset of tags ("tags").
 */
export type ProjectTagExclusion =
  | { readonly mode: "untagged" }
  | { readonly mode: "tags"; readonly tags: readonly string[] };

/**
 * Returns keys of active non-scratch projects that carry no effective tags.
 */
export function collectUntaggedProjectKeys(
  projects: readonly ProjectTagCandidate[],
  tagsByProjectKey: Readonly<Record<string, readonly string[]>>,
  autoRules: readonly ProjectTagAutoRule[],
): string[] {
  const keys: string[] = [];
  for (const project of projects) {
    if (project.isScratch || project.archived) continue;
    if (resolveEffectiveProjectTags(project, tagsByProjectKey, autoRules).length === 0) {
      keys.push(project.projectKey);
    }
  }
  return keys;
}

/**
 * Resolves the effective excluded tag names using canonical casing from `tagSummaries`.
 */
export function resolveExcludedProjectTags(
  exclusion: ProjectTagExclusion | null,
  tagSummaries: readonly ProjectTagSummary[],
): string[] {
  if (exclusion === null) return [];
  if (exclusion.mode === "untagged") {
    return tagSummaries.map((summary) => summary.tag);
  }
  const canonicalByLower = new Map(
    tagSummaries.map((summary) => [summary.tag.toLowerCase(), summary.tag] as const),
  );
  return normalizeProjectTags(exclusion.tags).map(
    (tag) => canonicalByLower.get(tag.toLowerCase()) ?? tag,
  );
}

/**
 * Returns the set of non-scratch project keys carrying at least one excluded tag.
 */
export function resolveExcludedProjectKeys(
  projects: readonly ProjectTagCandidate[],
  tagsByProjectKey: Readonly<Record<string, readonly string[]>>,
  autoRules: readonly ProjectTagAutoRule[],
  excludedTags: readonly string[],
): Set<string> {
  const excludedLower = new Set(normalizeProjectTags(excludedTags).map((tag) => tag.toLowerCase()));
  const excludedKeys = new Set<string>();
  if (excludedLower.size === 0) return excludedKeys;
  for (const project of projects) {
    if (project.isScratch) continue;
    const effective = resolveEffectiveProjectTags(project, tagsByProjectKey, autoRules);
    if (effective.some((tag) => excludedLower.has(tag.toLowerCase()))) {
      excludedKeys.add(project.projectKey);
    }
  }
  return excludedKeys;
}

export function projectMatchesScopeSearchQuery(
  label: string,
  tags: readonly string[],
  query: string,
  containsFn: (text: string, query: string) => boolean,
): boolean {
  const trimmed = query.trim();
  if (trimmed.length === 0) return true;
  if (containsFn(label, trimmed)) return true;
  const stripped = trimmed.replace(/^#+/, "");
  return tags.some(
    (tag) => containsFn(tag, trimmed) || (stripped.length > 0 && containsFn(tag, stripped)),
  );
}

export function resolveRemoteProjectTagSettingsUpdate(
  candidates: Iterable<ProjectTagSettings | null | undefined>,
  localSyncedAt: string | null | undefined,
): {
  readonly settings: ProjectTagSettings;
  readonly updatedAt: string;
} | null {
  let latest: ProjectTagSettings | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const candidate of candidates) {
    if (!candidate?.updatedAt) continue;
    const ms = Date.parse(candidate.updatedAt);
    if (!Number.isFinite(ms)) continue;
    if (
      latest === null ||
      ms > latestMs ||
      (ms === latestMs && candidate.updatedAt > (latest.updatedAt ?? ""))
    ) {
      latest = candidate;
      latestMs = ms;
    }
  }
  if (latest === null || latest.updatedAt === undefined) return null;
  const localMs = localSyncedAt ? Date.parse(localSyncedAt) : Number.NaN;
  if (Number.isFinite(localMs) && latestMs <= localMs) {
    return null;
  }
  return { settings: latest, updatedAt: latest.updatedAt };
}

function cloneTagsRecord(
  source: Readonly<Record<string, readonly string[]>>,
): Record<string, string[]> {
  const copy: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(source)) {
    const normalized = normalizeProjectTags(value);
    if (normalized.length > 0) {
      copy[key] = normalized;
    }
  }
  return copy;
}
