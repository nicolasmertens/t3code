import { Debouncer } from "@tanstack/react-pacer";
import {
  ProjectIconColor,
  PullRequestMergeMethod,
  type ProjectBundleStyle,
  type ProjectTagAutoRule,
  type SidebarQueueGroupMode,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";
import {
  normalizeProjectTag,
  normalizeProjectTags,
  type ProjectTagExclusion,
} from "@t3tools/client-runtime/state/project-tags";

export type { SidebarQueueGroupMode };

export const PERSISTED_STATE_KEY = "t3code:ui-state:v1";
const LEGACY_PERSISTED_STATE_KEYS = [
  "t3code:renderer-state:v8",
  "t3code:renderer-state:v7",
  "t3code:renderer-state:v6",
  "t3code:renderer-state:v5",
  "t3code:renderer-state:v4",
  "t3code:renderer-state:v3",
  "codething:renderer-state:v4",
  "codething:renderer-state:v3",
  "codething:renderer-state:v2",
  "codething:renderer-state:v1",
] as const;

export interface PersistedUiState {
  projectExpandedById?: Record<string, boolean>;
  projectOrder?: string[];
  threadLastVisitedAtById?: Record<string, string>;
  collapsedProjectCwds?: string[];
  expandedProjectCwds?: string[];
  projectOrderCwds?: string[];
  defaultAdvertisedEndpointKey?: string | null;
  sidebarProjectScopeKey?: string | null;
  sidebarProjectScopeKeys?: string[];
  sidebarProjectTagExclusion?: ProjectTagExclusion | null;
  sidebarGroupMode?: SidebarQueueGroupMode | null;
  sidebarUrgencyOrder?: boolean;
  sidebarAutoCollapseDone?: boolean;
  sidebarOldestFirst?: boolean;
  sidebarQueuePreferencesSyncedAt?: string | null;
  sidebarStatusGroupExpandedById?: Record<string, boolean>;
  sidebarShelfFolderExpandedById?: Record<string, boolean>;
  projectTagsByKey?: Record<string, string[]>;
  projectTagAutoRules?: ProjectTagAutoRule[];
  projectBundleOrder?: string[];
  projectBundleStyles?: Record<string, ProjectBundleStyle>;
  projectStandaloneOrder?: string[];
  projectBundleMemberOrders?: Record<string, string[]>;
  projectEmptyBundles?: string[];
  projectBundleExpandedByTag?: Record<string, boolean>;
  projectTagSettingsSyncedAt?: string | null;
  sidebarProjectScopeActiveOnly?: boolean;
  pullRequestMergeMethod?: string;
}

export interface UiProjectState {
  projectExpandedById: Record<string, boolean>;
  projectOrder: string[];
  sidebarProjectScopeKeys: string[];
  sidebarProjectTagExclusion: ProjectTagExclusion | null;
  sidebarGroupMode: SidebarQueueGroupMode | null;
  sidebarUrgencyOrder: boolean;
  sidebarAutoCollapseDone: boolean;
  sidebarOldestFirst: boolean;
  sidebarQueuePreferencesSyncedAt: string | null;
  sidebarStatusGroupExpandedById: Record<string, boolean>;
  sidebarShelfFolderExpandedById: Record<string, boolean>;
  projectTagsByKey: Record<string, string[]>;
  projectTagAutoRules: ProjectTagAutoRule[];
  projectBundleOrder: string[];
  projectBundleStyles: Record<string, ProjectBundleStyle>;
  projectStandaloneOrder: string[];
  projectBundleMemberOrders: Record<string, string[]>;
  projectEmptyBundles: string[];
  projectBundleExpandedByTag: Record<string, boolean>;
  projectTagSettingsSyncedAt: string | null;
  sidebarProjectScopeActiveOnly: boolean;
  sidebarThreadTagFilter: string | null;
}

export interface UiThreadState {
  threadLastVisitedAtById: Record<string, string>;
}

export interface UiEndpointState {
  defaultAdvertisedEndpointKey: string | null;
}

export interface UiPullRequestState {
  pullRequestMergeMethod: PullRequestMergeMethod;
}

export interface UiState
  extends UiProjectState, UiThreadState, UiEndpointState, UiPullRequestState {}

const initialState: UiState = {
  projectExpandedById: {},
  projectOrder: [],
  sidebarProjectScopeKeys: [],
  sidebarProjectTagExclusion: null,
  sidebarGroupMode: null,
  sidebarUrgencyOrder: true,
  sidebarAutoCollapseDone: false,
  sidebarOldestFirst: false,
  sidebarQueuePreferencesSyncedAt: null,
  sidebarStatusGroupExpandedById: {},
  sidebarShelfFolderExpandedById: {},
  projectTagsByKey: {},
  projectTagAutoRules: [],
  projectBundleOrder: [],
  projectBundleStyles: {},
  projectStandaloneOrder: [],
  projectBundleMemberOrders: {},
  projectEmptyBundles: [],
  projectBundleExpandedByTag: {},
  projectTagSettingsSyncedAt: null,
  sidebarProjectScopeActiveOnly: false,
  sidebarThreadTagFilter: null,
  threadLastVisitedAtById: {},
  defaultAdvertisedEndpointKey: null,
  pullRequestMergeMethod: "merge",
};

const LEGACY_PROJECT_CWD_PREFERENCE_PREFIX = "legacy-project-cwd:";
const LEGACY_PROJECT_EXPANSION_DEFAULT_KEY = "legacy-project-expansion-default";
let legacyKeysCleanedUp = false;

export function legacyProjectCwdPreferenceKey(cwd: string): string {
  return `${LEGACY_PROJECT_CWD_PREFERENCE_PREFIX}${normalizeProjectPathForComparison(cwd)}`;
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [
    ...new Set(
      value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0),
    ),
  ];
}

function sanitizeBooleanRecord(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object") {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, boolean] => entry[0].length > 0 && typeof entry[1] === "boolean",
    ),
  );
}

function sanitizeOptionalKey(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function sanitizeSidebarGroupMode(value: unknown): SidebarQueueGroupMode | null {
  return value === "flat" || value === "project" || value === "status" ? value : null;
}

function sanitizeProjectTagsByKey(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object") {
    return {};
  }
  const result: Record<string, string[]> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.length === 0 || !Array.isArray(entry)) continue;
    const normalized = normalizeProjectTags(
      entry.filter((tag): tag is string => typeof tag === "string"),
    );
    if (normalized.length > 0) {
      result[key] = normalized;
    }
  }
  return result;
}

function sanitizeProjectTagAutoRules(value: unknown): ProjectTagAutoRule[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const rules: ProjectTagAutoRule[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<ProjectTagAutoRule>;
    if (
      candidate.kind !== "title_prefix" &&
      candidate.kind !== "workspace_parent" &&
      candidate.kind !== "git_owner"
    ) {
      continue;
    }
    const tag = typeof candidate.tag === "string" ? normalizeProjectTag(candidate.tag) : null;
    const ruleValue = typeof candidate.value === "string" ? candidate.value.trim() : "";
    if (!tag || ruleValue.length === 0) continue;
    rules.push({ tag, kind: candidate.kind, value: ruleValue });
  }
  return rules;
}

function sanitizeProjectTagExclusion(value: unknown): ProjectTagExclusion | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const candidate = value as { mode?: unknown; tags?: unknown };
  if (candidate.mode === "untagged") {
    return { mode: "untagged" };
  }
  if (candidate.mode === "tags") {
    const tags = normalizeProjectTags(sanitizeStringArray(candidate.tags));
    return tags.length > 0 ? { mode: "tags", tags } : null;
  }
  return null;
}

function sameProjectTagExclusion(
  left: ProjectTagExclusion | null,
  right: ProjectTagExclusion | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (left.mode !== right.mode) return false;
  if (left.mode === "untagged" || right.mode === "untagged") return true;
  return (
    left.tags.length === right.tags.length &&
    left.tags.every((tag, index) => tag === right.tags[index])
  );
}

const isProjectIconColor = Schema.is(ProjectIconColor);
const isPullRequestMergeMethod = Schema.is(PullRequestMergeMethod);

function sanitizeProjectBundleStyles(value: unknown): Record<string, ProjectBundleStyle> {
  if (!value || typeof value !== "object") {
    return {};
  }
  const styles: Record<string, ProjectBundleStyle> = {};
  for (const [rawKey, entry] of Object.entries(value)) {
    const key = normalizeProjectTag(rawKey)?.toLowerCase();
    if (!key || !entry || typeof entry !== "object") continue;
    const candidate = entry as { color?: unknown; icon?: unknown };
    const color = isProjectIconColor(candidate.color) ? candidate.color : undefined;
    const icon =
      typeof candidate.icon === "string" && candidate.icon.trim().length > 0
        ? candidate.icon.trim()
        : undefined;
    if (color !== undefined || icon !== undefined) {
      styles[key] = {
        ...(color !== undefined ? { color } : {}),
        ...(icon !== undefined ? { icon } : {}),
      };
    }
  }
  return styles;
}

function sanitizeBundleMemberOrders(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object") {
    return {};
  }
  const result: Record<string, string[]> = {};
  for (const [rawKey, entry] of Object.entries(value)) {
    const key = normalizeProjectTag(rawKey)?.toLowerCase();
    if (!key || !Array.isArray(entry)) continue;
    const cleaned = sanitizeStringArray(entry);
    if (cleaned.length > 0) {
      result[key] = cleaned;
    }
  }
  return result;
}

function sanitizeTimestampRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] =>
        entry[0].length > 0 &&
        typeof entry[1] === "string" &&
        entry[1].length > 0 &&
        Number.isFinite(Date.parse(entry[1])),
    ),
  );
}

export function parsePersistedState(parsed: PersistedUiState): UiState {
  const projectExpandedById =
    parsed.projectExpandedById === undefined
      ? (() => {
          const migrated: Record<string, boolean> = {};
          const collapsedProjectCwds = sanitizeStringArray(parsed.collapsedProjectCwds);
          const expandedProjectCwds = sanitizeStringArray(parsed.expandedProjectCwds);
          for (const cwd of collapsedProjectCwds) {
            migrated[legacyProjectCwdPreferenceKey(cwd)] = false;
          }
          for (const cwd of expandedProjectCwds) {
            migrated[legacyProjectCwdPreferenceKey(cwd)] = true;
          }
          if (!Array.isArray(parsed.collapsedProjectCwds) && expandedProjectCwds.length > 0) {
            migrated[LEGACY_PROJECT_EXPANSION_DEFAULT_KEY] = false;
          }
          return migrated;
        })()
      : sanitizeBooleanRecord(parsed.projectExpandedById);
  const projectOrder =
    parsed.projectOrder === undefined
      ? sanitizeStringArray(parsed.projectOrderCwds).map(legacyProjectCwdPreferenceKey)
      : sanitizeStringArray(parsed.projectOrder);
  const sidebarProjectTagExclusion = sanitizeProjectTagExclusion(parsed.sidebarProjectTagExclusion);

  return {
    projectExpandedById,
    projectOrder,
    threadLastVisitedAtById: sanitizeTimestampRecord(parsed.threadLastVisitedAtById),
    defaultAdvertisedEndpointKey: sanitizeOptionalKey(parsed.defaultAdvertisedEndpointKey),
    sidebarProjectScopeKeys:
      sidebarProjectTagExclusion !== null
        ? []
        : sanitizeStringArray(parsed.sidebarProjectScopeKeys ?? [parsed.sidebarProjectScopeKey]),
    sidebarProjectTagExclusion,
    sidebarGroupMode: sanitizeSidebarGroupMode(parsed.sidebarGroupMode),
    sidebarUrgencyOrder:
      typeof parsed.sidebarUrgencyOrder === "boolean"
        ? parsed.sidebarUrgencyOrder
        : initialState.sidebarUrgencyOrder,
    sidebarAutoCollapseDone:
      typeof parsed.sidebarAutoCollapseDone === "boolean"
        ? parsed.sidebarAutoCollapseDone
        : initialState.sidebarAutoCollapseDone,
    sidebarOldestFirst:
      typeof parsed.sidebarOldestFirst === "boolean"
        ? parsed.sidebarOldestFirst
        : initialState.sidebarOldestFirst,
    sidebarQueuePreferencesSyncedAt: sanitizeOptionalKey(parsed.sidebarQueuePreferencesSyncedAt),
    sidebarStatusGroupExpandedById: sanitizeBooleanRecord(parsed.sidebarStatusGroupExpandedById),
    sidebarShelfFolderExpandedById: sanitizeBooleanRecord(parsed.sidebarShelfFolderExpandedById),
    projectTagsByKey: sanitizeProjectTagsByKey(parsed.projectTagsByKey),
    projectTagAutoRules: sanitizeProjectTagAutoRules(parsed.projectTagAutoRules),
    projectBundleOrder: normalizeProjectTags(sanitizeStringArray(parsed.projectBundleOrder)),
    projectBundleStyles: sanitizeProjectBundleStyles(parsed.projectBundleStyles),
    projectStandaloneOrder: sanitizeStringArray(parsed.projectStandaloneOrder),
    projectBundleMemberOrders: sanitizeBundleMemberOrders(parsed.projectBundleMemberOrders),
    projectEmptyBundles: normalizeProjectTags(sanitizeStringArray(parsed.projectEmptyBundles)),
    projectBundleExpandedByTag: sanitizeBooleanRecord(parsed.projectBundleExpandedByTag),
    projectTagSettingsSyncedAt: sanitizeOptionalKey(parsed.projectTagSettingsSyncedAt),
    sidebarProjectScopeActiveOnly:
      typeof parsed.sidebarProjectScopeActiveOnly === "boolean"
        ? parsed.sidebarProjectScopeActiveOnly
        : initialState.sidebarProjectScopeActiveOnly,
    sidebarThreadTagFilter: null,
    pullRequestMergeMethod: isPullRequestMergeMethod(parsed.pullRequestMergeMethod)
      ? parsed.pullRequestMergeMethod
      : initialState.pullRequestMergeMethod,
  };
}

function readPersistedState(): UiState {
  if (typeof window === "undefined") {
    return initialState;
  }
  try {
    const raw = window.localStorage.getItem(PERSISTED_STATE_KEY);
    if (!raw) {
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        const legacyRaw = window.localStorage.getItem(legacyKey);
        if (!legacyRaw) {
          continue;
        }
        return parsePersistedState(JSON.parse(legacyRaw) as PersistedUiState);
      }
      return initialState;
    }
    return parsePersistedState(JSON.parse(raw) as PersistedUiState);
  } catch {
    return initialState;
  }
}

export function persistState(state: UiState): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify({
        projectExpandedById: state.projectExpandedById,
        projectOrder: state.projectOrder,
        threadLastVisitedAtById: state.threadLastVisitedAtById,
        defaultAdvertisedEndpointKey: state.defaultAdvertisedEndpointKey,
        sidebarProjectScopeKeys: state.sidebarProjectScopeKeys,
        // Older clients read only this field.
        sidebarProjectScopeKey:
          state.sidebarProjectScopeKeys.length === 1
            ? (state.sidebarProjectScopeKeys[0] ?? null)
            : null,
        sidebarProjectTagExclusion: state.sidebarProjectTagExclusion,
        sidebarGroupMode: state.sidebarGroupMode,
        sidebarUrgencyOrder: state.sidebarUrgencyOrder,
        sidebarAutoCollapseDone: state.sidebarAutoCollapseDone,
        sidebarOldestFirst: state.sidebarOldestFirst,
        sidebarQueuePreferencesSyncedAt: state.sidebarQueuePreferencesSyncedAt,
        sidebarStatusGroupExpandedById: state.sidebarStatusGroupExpandedById,
        sidebarShelfFolderExpandedById: state.sidebarShelfFolderExpandedById,
        projectTagsByKey: state.projectTagsByKey,
        projectTagAutoRules: state.projectTagAutoRules,
        projectBundleOrder: state.projectBundleOrder,
        projectBundleStyles: state.projectBundleStyles,
        projectStandaloneOrder: state.projectStandaloneOrder,
        projectBundleMemberOrders: state.projectBundleMemberOrders,
        projectEmptyBundles: state.projectEmptyBundles,
        projectBundleExpandedByTag: state.projectBundleExpandedByTag,
        projectTagSettingsSyncedAt: state.projectTagSettingsSyncedAt,
        sidebarProjectScopeActiveOnly: state.sidebarProjectScopeActiveOnly,
        pullRequestMergeMethod: state.pullRequestMergeMethod,
      } satisfies PersistedUiState),
    );
    if (!legacyKeysCleanedUp) {
      legacyKeysCleanedUp = true;
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        window.localStorage.removeItem(legacyKey);
      }
    }
  } catch {}
}

const debouncedPersistState = new Debouncer(persistState, { wait: 500 });

export function markThreadVisited(state: UiState, threadId: string, visitedAt: string): UiState {
  const visitedAtMs = Date.parse(visitedAt);
  if (!Number.isFinite(visitedAtMs)) {
    return state;
  }
  const previousVisitedAt = state.threadLastVisitedAtById[threadId];
  const previousVisitedAtMs = previousVisitedAt ? Date.parse(previousVisitedAt) : NaN;
  if (
    Number.isFinite(previousVisitedAtMs) &&
    Number.isFinite(visitedAtMs) &&
    previousVisitedAtMs >= visitedAtMs
  ) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: {
      ...state.threadLastVisitedAtById,
      [threadId]: visitedAt,
    },
  };
}

export function markThreadUnread(
  state: UiState,
  threadId: string,
  latestTurnCompletedAt: string | null | undefined,
): UiState {
  if (!latestTurnCompletedAt) {
    return state;
  }
  const latestTurnCompletedAtMs = Date.parse(latestTurnCompletedAt);
  if (Number.isNaN(latestTurnCompletedAtMs)) {
    return state;
  }
  const unreadVisitedAt = new Date(latestTurnCompletedAtMs - 1).toISOString();
  if (state.threadLastVisitedAtById[threadId] === unreadVisitedAt) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: {
      ...state.threadLastVisitedAtById,
      [threadId]: unreadVisitedAt,
    },
  };
}

function setDefaultAdvertisedEndpointKey(state: UiState, key: string | null): UiState {
  const nextKey = key && key.length > 0 ? key : null;
  if (state.defaultAdvertisedEndpointKey === nextKey) {
    return state;
  }
  return {
    ...state,
    defaultAdvertisedEndpointKey: nextKey,
  };
}

function setSidebarProjectScopeKeys(state: UiState, projectKeys: readonly string[]): UiState {
  const nextKeys = sanitizeStringArray(projectKeys);
  if (
    state.sidebarProjectTagExclusion === null &&
    nextKeys.length === state.sidebarProjectScopeKeys.length &&
    nextKeys.every((key, index) => key === state.sidebarProjectScopeKeys[index])
  ) {
    return state;
  }
  return {
    ...state,
    sidebarProjectScopeKeys: nextKeys,
    sidebarProjectTagExclusion: null,
  };
}

/**
 * Sets or clears the inverse project-tag exclusion scope, clearing any active
 * positive `sidebarProjectScopeKeys` when an exclusion is activated.
 */
export function setSidebarProjectTagExclusion(
  state: UiState,
  exclusion: ProjectTagExclusion | null,
): UiState {
  const nextExclusion = sanitizeProjectTagExclusion(exclusion);
  if (
    sameProjectTagExclusion(state.sidebarProjectTagExclusion, nextExclusion) &&
    (nextExclusion === null || state.sidebarProjectScopeKeys.length === 0)
  ) {
    return state;
  }
  return {
    ...state,
    ...(nextExclusion !== null ? { sidebarProjectScopeKeys: [] } : {}),
    sidebarProjectTagExclusion: nextExclusion,
  };
}

/**
 * Toggles a single project tag in the inverse exclusion set, converting
 * `"untagged"` into an exclusion of all other known tags when un-excluding one.
 */
export function toggleSidebarExcludedProjectTag(
  state: UiState,
  tag: string,
  allKnownTags: readonly string[] = [],
): UiState {
  const normalized = normalizeProjectTag(tag);
  if (!normalized) {
    return state;
  }
  const targetLower = normalized.toLowerCase();
  const current = state.sidebarProjectTagExclusion;
  if (current?.mode === "untagged") {
    const remaining = normalizeProjectTags(allKnownTags).filter(
      (candidate) => candidate.toLowerCase() !== targetLower,
    );
    return {
      ...state,
      sidebarProjectScopeKeys: [],
      sidebarProjectTagExclusion: remaining.length > 0 ? { mode: "tags", tags: remaining } : null,
    };
  }
  if (current?.mode === "tags") {
    const alreadyExcluded = current.tags.some(
      (candidate) => candidate.toLowerCase() === targetLower,
    );
    const nextTags = alreadyExcluded
      ? current.tags.filter((candidate) => candidate.toLowerCase() !== targetLower)
      : normalizeProjectTags([...current.tags, normalized]);
    return {
      ...state,
      sidebarProjectScopeKeys: [],
      sidebarProjectTagExclusion: nextTags.length > 0 ? { mode: "tags", tags: nextTags } : null,
    };
  }
  return {
    ...state,
    sidebarProjectScopeKeys: [],
    sidebarProjectTagExclusion: { mode: "tags", tags: [normalized] },
  };
}

function setPullRequestMergeMethod(state: UiState, method: PullRequestMergeMethod): UiState {
  return state.pullRequestMergeMethod === method
    ? state
    : { ...state, pullRequestMergeMethod: method };
}

export function resolveProjectExpanded(
  projectExpandedById: Readonly<Record<string, boolean>>,
  preferenceKeys: readonly string[],
): boolean {
  for (const key of preferenceKeys) {
    const expanded = projectExpandedById[key];
    if (expanded !== undefined) {
      return expanded;
    }
  }
  return projectExpandedById[LEGACY_PROJECT_EXPANSION_DEFAULT_KEY] ?? true;
}

export function setProjectExpanded(
  state: UiState,
  projectIds: string | readonly string[],
  expanded: boolean,
): UiState {
  const ids = typeof projectIds === "string" ? [projectIds] : projectIds;
  const nextEntries = ids.filter((projectId) => state.projectExpandedById[projectId] !== expanded);
  if (nextEntries.length === 0) {
    return state;
  }
  const projectExpandedById = { ...state.projectExpandedById };
  for (const projectId of nextEntries) {
    projectExpandedById[projectId] = expanded;
  }
  return {
    ...state,
    projectExpandedById,
  };
}

export function reorderProjects(
  state: UiState,
  currentProjectOrder: readonly string[],
  draggedProjectIds: readonly string[],
  targetProjectIds: readonly string[],
): UiState {
  if (draggedProjectIds.length === 0) {
    return state;
  }
  const draggedSet = new Set(draggedProjectIds);
  const targetSet = new Set(targetProjectIds);
  if (draggedProjectIds.every((id) => targetSet.has(id))) {
    return state;
  }

  const originalTargetIndex = currentProjectOrder.findIndex((id) => targetSet.has(id));
  if (originalTargetIndex < 0) {
    return state;
  }

  const projectOrder = [...currentProjectOrder];

  const removed: string[] = [];
  let draggedBeforeTarget = 0;
  for (let i = projectOrder.length - 1; i >= 0; i--) {
    if (draggedSet.has(projectOrder[i]!)) {
      removed.unshift(projectOrder.splice(i, 1)[0]!);
      if (i < originalTargetIndex) {
        draggedBeforeTarget++;
      }
    }
  }
  if (removed.length === 0) {
    return state;
  }

  const insertIndex = originalTargetIndex - Math.max(0, draggedBeforeTarget - 1);
  projectOrder.splice(insertIndex, 0, ...removed);
  return {
    ...state,
    projectOrder,
  };
}

function setSidebarGroupMode(state: UiState, mode: SidebarQueueGroupMode | null): UiState {
  return state.sidebarGroupMode === mode ? state : { ...state, sidebarGroupMode: mode };
}

function setSidebarUrgencyOrder(state: UiState, enabled: boolean): UiState {
  return state.sidebarUrgencyOrder === enabled ? state : { ...state, sidebarUrgencyOrder: enabled };
}

function setSidebarAutoCollapseDone(state: UiState, enabled: boolean): UiState {
  return state.sidebarAutoCollapseDone === enabled
    ? state
    : { ...state, sidebarAutoCollapseDone: enabled };
}

function setSidebarOldestFirst(state: UiState, enabled: boolean): UiState {
  return state.sidebarOldestFirst === enabled ? state : { ...state, sidebarOldestFirst: enabled };
}

function setSidebarQueuePreferencesSyncedAt(state: UiState, syncedAt: string | null): UiState {
  return state.sidebarQueuePreferencesSyncedAt === syncedAt
    ? state
    : { ...state, sidebarQueuePreferencesSyncedAt: syncedAt };
}

function setStatusGroupExpanded(state: UiState, statusKey: string, expanded: boolean): UiState {
  if (state.sidebarStatusGroupExpandedById[statusKey] === expanded) {
    return state;
  }
  return {
    ...state,
    sidebarStatusGroupExpandedById: {
      ...state.sidebarStatusGroupExpandedById,
      [statusKey]: expanded,
    },
  };
}

function setStatusGroupsExpandedBatch(
  state: UiState,
  entries: ReadonlyArray<readonly [string, boolean]>,
): UiState {
  let changed = false;
  const next = { ...state.sidebarStatusGroupExpandedById };
  for (const [key, expanded] of entries) {
    if (next[key] !== expanded) {
      next[key] = expanded;
      changed = true;
    }
  }
  return changed ? { ...state, sidebarStatusGroupExpandedById: next } : state;
}

function setShelfFolderExpanded(state: UiState, folderKey: string, expanded: boolean): UiState {
  if (state.sidebarShelfFolderExpandedById[folderKey] === expanded) {
    return state;
  }
  return {
    ...state,
    sidebarShelfFolderExpandedById: {
      ...state.sidebarShelfFolderExpandedById,
      [folderKey]: expanded,
    },
  };
}

function setShelfFoldersExpandedBatch(
  state: UiState,
  entries: ReadonlyArray<readonly [string, boolean]>,
): UiState {
  let changed = false;
  const next = { ...state.sidebarShelfFolderExpandedById };
  for (const [key, expanded] of entries) {
    if (next[key] !== expanded) {
      next[key] = expanded;
      changed = true;
    }
  }
  return changed ? { ...state, sidebarShelfFolderExpandedById: next } : state;
}

function setProjectsExpandedBatch(
  state: UiState,
  entries: ReadonlyArray<readonly [readonly string[], boolean]>,
): UiState {
  let changed = false;
  const projectExpandedById = { ...state.projectExpandedById };
  for (const [ids, expanded] of entries) {
    for (const id of ids) {
      if (projectExpandedById[id] !== expanded) {
        projectExpandedById[id] = expanded;
        changed = true;
      }
    }
  }
  return changed ? { ...state, projectExpandedById } : state;
}

export function setSidebarThreadTagFilter(state: UiState, tag: string | null): UiState {
  const nextFilter = tag === null ? null : normalizeProjectTag(tag);
  return state.sidebarThreadTagFilter === nextFilter
    ? state
    : { ...state, sidebarThreadTagFilter: nextFilter };
}

export function toggleSidebarThreadTagFilter(state: UiState, tag: string): UiState {
  const normalized = normalizeProjectTag(tag);
  if (!normalized) {
    return state;
  }
  const isSameFilter =
    state.sidebarThreadTagFilter !== null &&
    state.sidebarThreadTagFilter.toLowerCase() === normalized.toLowerCase();
  return {
    ...state,
    sidebarThreadTagFilter: isSameFilter ? null : normalized,
  };
}

interface UiStateStore extends UiState {
  markThreadVisited: (threadId: string, visitedAt: string) => void;
  markThreadUnread: (threadId: string, latestTurnCompletedAt: string | null | undefined) => void;
  setDefaultAdvertisedEndpointKey: (key: string | null) => void;
  setSidebarProjectScopeKeys: (projectKeys: readonly string[]) => void;
  setSidebarProjectTagExclusion: (exclusion: ProjectTagExclusion | null) => void;
  toggleSidebarExcludedProjectTag: (tag: string, allKnownTags?: readonly string[]) => void;
  setSidebarGroupMode: (mode: SidebarQueueGroupMode | null) => void;
  setSidebarUrgencyOrder: (enabled: boolean) => void;
  setSidebarAutoCollapseDone: (enabled: boolean) => void;
  setSidebarOldestFirst: (enabled: boolean) => void;
  setSidebarQueuePreferencesSyncedAt: (syncedAt: string | null) => void;
  setStatusGroupExpanded: (statusKey: string, expanded: boolean) => void;
  setStatusGroupsExpandedBatch: (entries: ReadonlyArray<readonly [string, boolean]>) => void;
  setShelfFolderExpanded: (folderKey: string, expanded: boolean) => void;
  setShelfFoldersExpandedBatch: (entries: ReadonlyArray<readonly [string, boolean]>) => void;
  setProjectTagSettings: (input: {
    readonly tagsByProjectKey: Readonly<Record<string, readonly string[]>>;
    readonly autoRules: readonly ProjectTagAutoRule[];
    readonly bundleOrder?: readonly string[] | undefined;
    readonly bundleStyles?: Readonly<Record<string, ProjectBundleStyle>> | undefined;
    readonly projectOrder?: readonly string[] | undefined;
    readonly bundleMemberOrders?: Readonly<Record<string, readonly string[]>> | undefined;
    readonly emptyBundles?: readonly string[] | undefined;
    readonly syncedAt?: string | null | undefined;
  }) => void;
  setProjectBundleExpanded: (tag: string, expanded: boolean) => void;
  setProjectBundlesExpandedBatch: (entries: ReadonlyArray<readonly [string, boolean]>) => void;
  renameSidebarExcludedProjectTag: (oldTag: string, newTag: string) => void;
  setSidebarProjectScopeActiveOnly: (enabled: boolean) => void;
  setSidebarThreadTagFilter: (tag: string | null) => void;
  toggleSidebarThreadTagFilter: (tag: string) => void;
  setPullRequestMergeMethod: (method: PullRequestMergeMethod) => void;
  setProjectExpanded: (projectIds: string | readonly string[], expanded: boolean) => void;
  setProjectsExpandedBatch: (entries: ReadonlyArray<readonly [readonly string[], boolean]>) => void;
  reorderProjects: (
    currentProjectOrder: readonly string[],
    draggedProjectIds: readonly string[],
    targetProjectIds: readonly string[],
  ) => void;
}

export const useUiStateStore = create<UiStateStore>((set) => ({
  ...readPersistedState(),
  markThreadVisited: (threadId, visitedAt) =>
    set((state) => markThreadVisited(state, threadId, visitedAt)),
  markThreadUnread: (threadId, latestTurnCompletedAt) =>
    set((state) => markThreadUnread(state, threadId, latestTurnCompletedAt)),
  setDefaultAdvertisedEndpointKey: (key) =>
    set((state) => setDefaultAdvertisedEndpointKey(state, key)),
  setSidebarProjectScopeKeys: (projectKeys) =>
    set((state) => setSidebarProjectScopeKeys(state, projectKeys)),
  setSidebarProjectTagExclusion: (exclusion) =>
    set((state) => setSidebarProjectTagExclusion(state, exclusion)),
  toggleSidebarExcludedProjectTag: (tag, allKnownTags) =>
    set((state) => toggleSidebarExcludedProjectTag(state, tag, allKnownTags)),
  setSidebarGroupMode: (mode) => set((state) => setSidebarGroupMode(state, mode)),
  setSidebarUrgencyOrder: (enabled) => set((state) => setSidebarUrgencyOrder(state, enabled)),
  setSidebarAutoCollapseDone: (enabled) =>
    set((state) => setSidebarAutoCollapseDone(state, enabled)),
  setSidebarOldestFirst: (enabled) => set((state) => setSidebarOldestFirst(state, enabled)),
  setSidebarQueuePreferencesSyncedAt: (syncedAt) =>
    set((state) => setSidebarQueuePreferencesSyncedAt(state, syncedAt)),
  setStatusGroupExpanded: (statusKey, expanded) =>
    set((state) => setStatusGroupExpanded(state, statusKey, expanded)),
  setStatusGroupsExpandedBatch: (entries) =>
    set((state) => setStatusGroupsExpandedBatch(state, entries)),
  setShelfFolderExpanded: (folderKey, expanded) =>
    set((state) => setShelfFolderExpanded(state, folderKey, expanded)),
  setShelfFoldersExpandedBatch: (entries) =>
    set((state) => setShelfFoldersExpandedBatch(state, entries)),
  setProjectTagSettings: (input) =>
    set((state) => ({
      ...state,
      projectTagsByKey: sanitizeProjectTagsByKey(input.tagsByProjectKey),
      projectTagAutoRules: sanitizeProjectTagAutoRules(input.autoRules),
      ...(input.bundleOrder === undefined
        ? {}
        : { projectBundleOrder: normalizeProjectTags(sanitizeStringArray(input.bundleOrder)) }),
      ...(input.bundleStyles === undefined
        ? {}
        : { projectBundleStyles: sanitizeProjectBundleStyles(input.bundleStyles) }),
      ...(input.projectOrder === undefined
        ? {}
        : { projectStandaloneOrder: sanitizeStringArray(input.projectOrder) }),
      ...(input.bundleMemberOrders === undefined
        ? {}
        : { projectBundleMemberOrders: sanitizeBundleMemberOrders(input.bundleMemberOrders) }),
      ...(input.emptyBundles === undefined
        ? {}
        : { projectEmptyBundles: normalizeProjectTags(sanitizeStringArray(input.emptyBundles)) }),
      ...(input.syncedAt === undefined
        ? {}
        : { projectTagSettingsSyncedAt: sanitizeOptionalKey(input.syncedAt) }),
    })),
  setProjectBundleExpanded: (tag, expanded) =>
    set((state) => {
      const key = normalizeProjectTag(tag)?.toLowerCase();
      if (!key || state.projectBundleExpandedByTag[key] === expanded) return state;
      return {
        ...state,
        projectBundleExpandedByTag: {
          ...state.projectBundleExpandedByTag,
          [key]: expanded,
        },
      };
    }),
  setProjectBundlesExpandedBatch: (entries) =>
    set((state) => {
      let changed = false;
      const next = { ...state.projectBundleExpandedByTag };
      for (const [rawTag, expanded] of entries) {
        const key = normalizeProjectTag(rawTag)?.toLowerCase();
        if (!key || next[key] === expanded) continue;
        next[key] = expanded;
        changed = true;
      }
      return changed ? { ...state, projectBundleExpandedByTag: next } : state;
    }),
  renameSidebarExcludedProjectTag: (oldTag, newTag) =>
    set((state) => {
      const cleanOld = normalizeProjectTag(oldTag)?.toLowerCase();
      const cleanNew = normalizeProjectTag(newTag);
      if (!cleanOld || !cleanNew || state.sidebarProjectTagExclusion?.mode !== "tags") {
        return state;
      }
      if (!state.sidebarProjectTagExclusion.tags.some((t) => t.toLowerCase() === cleanOld)) {
        return state;
      }
      return {
        ...state,
        sidebarProjectTagExclusion: {
          mode: "tags",
          tags: normalizeProjectTags(
            state.sidebarProjectTagExclusion.tags.map((t) =>
              t.toLowerCase() === cleanOld ? cleanNew : t,
            ),
          ),
        },
      };
    }),
  setSidebarProjectScopeActiveOnly: (enabled) =>
    set((state) =>
      state.sidebarProjectScopeActiveOnly === enabled
        ? state
        : { ...state, sidebarProjectScopeActiveOnly: enabled },
    ),
  setSidebarThreadTagFilter: (tag) => set((state) => setSidebarThreadTagFilter(state, tag)),
  toggleSidebarThreadTagFilter: (tag) => set((state) => toggleSidebarThreadTagFilter(state, tag)),
  setPullRequestMergeMethod: (method) => set((state) => setPullRequestMergeMethod(state, method)),
  setProjectExpanded: (projectIds, expanded) =>
    set((state) => setProjectExpanded(state, projectIds, expanded)),
  setProjectsExpandedBatch: (entries) => set((state) => setProjectsExpandedBatch(state, entries)),
  reorderProjects: (currentProjectOrder, draggedProjectIds, targetProjectIds) =>
    set((state) =>
      reorderProjects(state, currentProjectOrder, draggedProjectIds, targetProjectIds),
    ),
}));

useUiStateStore.subscribe((state) => debouncedPersistState.maybeExecute(state));

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("beforeunload", () => {
    debouncedPersistState.flush();
  });
}
