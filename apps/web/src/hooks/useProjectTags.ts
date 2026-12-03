import {
  AuthSettingsWriteScope,
  type ProjectBundleStyle,
  type ProjectTagAutoRule,
} from "@t3tools/contracts";
import {
  addTagToProjectSettings,
  applySuggestedProjectTagBundles,
  collectProjectTagSummaries,
  createBundlePlaceholderName,
  mergeProjectsIntoNewBundle as mergeProjectsIntoNewBundleState,
  moveProjectTag,
  normalizeProjectTag,
  normalizeProjectTags,
  removeProjectFromAllTags as removeProjectFromAllTagsState,
  removeTagFromProjectSettings,
  renameTagInProjectSettings,
  reorderStringList,
  resolveActiveProjectTags,
  resolveRemoteProjectTagSettingsUpdate,
  type ProjectTagBundleSuggestion,
  type ProjectTagCandidate,
} from "@t3tools/client-runtime/state/project-tags";
import {
  deriveLogicalProjectKeyFromSettings,
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { useEffect } from "react";

import { useComposerDraftStore } from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { m } from "../i18n/messages";
import { type EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useQuietThreadShells, useServerConfigs, readProjects } from "../state/entities";
import { readPrimaryEnvironmentId } from "../state/environments";
import { environmentSummaries } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import {
  buildSidebarProjectSnapshots,
  resolveSidebarProjectScopeKeys,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { useUiStateStore } from "../uiStateStore";
import { getClientSettings, useClientSettings } from "./useSettings";
import { useSidebarProjectGroups } from "./useSidebarProjectGroups";
import { useStableCallback } from "./useStableCallback";

export function projectSnapshotToTagCandidate(
  group: Pick<
    SidebarProjectSnapshot,
    "projectKey" | "displayName" | "workspaceRoot" | "isScratch" | "archived" | "memberProjects"
  >,
): ProjectTagCandidate {
  const repositoryOwner =
    group.memberProjects.find((member) => member.repositoryIdentity?.owner)?.repositoryIdentity
      ?.owner ?? null;
  const trackedFolderPaths = group.memberProjects.flatMap(
    (member) => member.trackedFolders?.map((folder) => folder.path) ?? [],
  );
  return {
    projectKey: group.projectKey,
    displayName: group.displayName,
    workspaceRoot: group.workspaceRoot,
    repositoryOwner,
    trackedFolderPaths,
    isScratch: group.isScratch,
    archived: group.archived,
  };
}

export interface ProjectTagSettingsSnapshot {
  readonly tagsByProjectKey: Record<string, string[]>;
  readonly autoRules: ProjectTagAutoRule[];
  readonly bundleOrder: string[];
  readonly bundleStyles: Record<string, ProjectBundleStyle>;
  readonly projectOrder: string[];
  readonly bundleMemberOrders: Record<string, string[]>;
  readonly emptyBundles: string[];
}

interface UseProjectTagsOptions {
  readonly syncRemote?: boolean;
}

export function useProjectKanbanBoardState() {
  const bundleOrder = useUiStateStore((store) => store.projectBundleOrder);
  const bundleStyles = useUiStateStore((store) => store.projectBundleStyles);
  const standaloneOrder = useUiStateStore((store) => store.projectStandaloneOrder);
  const bundleMemberOrders = useUiStateStore((store) => store.projectBundleMemberOrders);
  const emptyBundles = useUiStateStore((store) => store.projectEmptyBundles);
  const bundleExpandedByTag = useUiStateStore((store) => store.projectBundleExpandedByTag);
  const setBundleExpanded = useUiStateStore((store) => store.setProjectBundleExpanded);
  const setBundlesExpandedBatch = useUiStateStore((store) => store.setProjectBundlesExpandedBatch);
  return {
    bundleOrder,
    bundleStyles,
    standaloneOrder,
    bundleMemberOrders,
    emptyBundles,
    bundleExpandedByTag,
    setBundleExpanded,
    setBundlesExpandedBatch,
  };
}

export function useProjectTags(options?: UseProjectTagsOptions) {
  const shouldSyncRemote = options?.syncRemote !== false;
  const serverConfigs = useServerConfigs();
  const tagsByProjectKey = useUiStateStore((store) => store.projectTagsByKey);
  const autoRules = useUiStateStore((store) => store.projectTagAutoRules);
  const syncedAt = useUiStateStore((store) => store.projectTagSettingsSyncedAt);
  const setProjectTagSettings = useUiStateStore((store) => store.setProjectTagSettings);
  const setProjectBundleExpanded = useUiStateStore((store) => store.setProjectBundleExpanded);
  const renameSidebarExcludedProjectTag = useUiStateStore(
    (store) => store.renameSidebarExcludedProjectTag,
  );

  const updateServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "project tag settings",
    reportFailure: false,
  });

  const remoteUpdate = shouldSyncRemote
    ? resolveRemoteProjectTagSettingsUpdate(
        [...serverConfigs.values()].map((config) => config.settings?.projectTagSettings),
        syncedAt,
      )
    : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies cross-device project tag settings from connected server settings
  useEffect(() => {
    if (remoteUpdate === null) return;
    const current = useUiStateStore.getState();
    setProjectTagSettings({
      tagsByProjectKey: remoteUpdate.settings.tagsByProjectKey ?? current.projectTagsByKey,
      autoRules: remoteUpdate.settings.autoRules ?? current.projectTagAutoRules,
      bundleOrder: remoteUpdate.settings.bundleOrder ?? current.projectBundleOrder,
      bundleStyles: remoteUpdate.settings.bundleStyles ?? current.projectBundleStyles,
      projectOrder: remoteUpdate.settings.projectOrder ?? current.projectStandaloneOrder,
      bundleMemberOrders:
        remoteUpdate.settings.bundleMemberOrders ?? current.projectBundleMemberOrders,
      emptyBundles: remoteUpdate.settings.emptyBundles ?? current.projectEmptyBundles,
      syncedAt: remoteUpdate.updatedAt,
    });
  }, [remoteUpdate, setProjectTagSettings]);

  const publishSettings = useStableCallback((next: Partial<ProjectTagSettingsSnapshot>) => {
    const current = useUiStateStore.getState();
    const resolved: ProjectTagSettingsSnapshot = {
      tagsByProjectKey: next.tagsByProjectKey ?? current.projectTagsByKey,
      autoRules: next.autoRules ?? current.projectTagAutoRules,
      bundleOrder: next.bundleOrder ?? current.projectBundleOrder,
      bundleStyles: next.bundleStyles ?? current.projectBundleStyles,
      projectOrder: next.projectOrder ?? current.projectStandaloneOrder,
      bundleMemberOrders: next.bundleMemberOrders ?? current.projectBundleMemberOrders,
      emptyBundles: next.emptyBundles ?? current.projectEmptyBundles,
    };
    const updatedAt = new Date().toISOString();
    setProjectTagSettings({
      ...resolved,
      syncedAt: updatedAt,
    });
    for (const [environmentId, config] of serverConfigs) {
      if (config.settings === undefined) continue;
      if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
      void updateServerSettings({
        environmentId,
        input: {
          patch: {
            projectTagSettings: {
              ...resolved,
              updatedAt,
            },
          },
        },
      });
    }
  });

  const captureSnapshot = useStableCallback((): ProjectTagSettingsSnapshot => {
    const current = useUiStateStore.getState();
    return {
      tagsByProjectKey: structuredClone(current.projectTagsByKey),
      autoRules: structuredClone(current.projectTagAutoRules),
      bundleOrder: [...current.projectBundleOrder],
      bundleStyles: structuredClone(current.projectBundleStyles),
      projectOrder: [...current.projectStandaloneOrder],
      bundleMemberOrders: structuredClone(current.projectBundleMemberOrders),
      emptyBundles: [...current.projectEmptyBundles],
    };
  });

  const applyTagSettingsSnapshot = useStableCallback((snapshot: ProjectTagSettingsSnapshot) => {
    publishSettings(snapshot);
  });

  const addProjectTag = useStableCallback((projectKey: string, rawTag: string) => {
    const current = useUiStateStore.getState();
    const next = addTagToProjectSettings({
      projectKey,
      tag: rawTag,
      tagsByProjectKey: current.projectTagsByKey,
      autoRules: current.projectTagAutoRules,
    });
    const clean = normalizeProjectTag(rawTag);
    const nextEmpty = clean
      ? current.projectEmptyBundles.filter((t) => t.toLowerCase() !== clean.toLowerCase())
      : current.projectEmptyBundles;
    publishSettings({ ...next, emptyBundles: nextEmpty });
  });

  const removeProjectTag = useStableCallback(
    (projectKey: string, tag: string, projects: readonly ProjectTagCandidate[]) => {
      const current = useUiStateStore.getState();
      const next = removeTagFromProjectSettings({
        projectKey,
        tag,
        projects,
        tagsByProjectKey: current.projectTagsByKey,
        autoRules: current.projectTagAutoRules,
      });
      const tagLower = normalizeProjectTag(tag)?.toLowerCase();
      const nextMemberOrders = { ...current.projectBundleMemberOrders };
      if (tagLower && nextMemberOrders[tagLower]) {
        nextMemberOrders[tagLower] = nextMemberOrders[tagLower].filter((k) => k !== projectKey);
      }
      publishSettings({ ...next, bundleMemberOrders: nextMemberOrders });
    },
  );

  const removeProjectFromAllTags = useStableCallback(
    (
      projectKey: string,
      projects: readonly ProjectTagCandidate[],
      insertRelativeTo?: {
        readonly currentStandaloneOrder: readonly string[];
        readonly targetProjectKey: string;
        readonly position: "before" | "after";
      },
    ) => {
      const current = useUiStateStore.getState();
      const next = removeProjectFromAllTagsState({
        projectKey,
        projects,
        tagsByProjectKey: current.projectTagsByKey,
        autoRules: current.projectTagAutoRules,
      });
      const nextMemberOrders: Record<string, string[]> = {};
      for (const [key, order] of Object.entries(current.projectBundleMemberOrders)) {
        nextMemberOrders[key] = order.filter((id) => id !== projectKey);
      }
      const nextStandaloneOrder = insertRelativeTo
        ? reorderStringList(
            insertRelativeTo.currentStandaloneOrder.includes(projectKey)
              ? insertRelativeTo.currentStandaloneOrder
              : [...insertRelativeTo.currentStandaloneOrder, projectKey],
            projectKey,
            insertRelativeTo.targetProjectKey,
            insertRelativeTo.position,
          )
        : current.projectStandaloneOrder;
      publishSettings({
        ...next,
        bundleMemberOrders: nextMemberOrders,
        projectOrder: nextStandaloneOrder,
      });
    },
  );

  const applySuggestedBundles = useStableCallback(
    (suggestions: readonly ProjectTagBundleSuggestion[]) => {
      const current = useUiStateStore.getState();
      const next = applySuggestedProjectTagBundles({
        suggestions,
        tagsByProjectKey: current.projectTagsByKey,
        autoRules: current.projectTagAutoRules,
      });
      publishSettings(next);
    },
  );

  const moveProjectBetweenBundles = useStableCallback(
    (input: {
      readonly projectKey: string;
      readonly sourceTag: string | null;
      readonly targetTag: string;
      readonly copy?: boolean;
      readonly insertRelativeTo?: {
        readonly targetProjectKey: string;
        readonly position: "before" | "after";
      };
      readonly currentTargetMemberKeys?: readonly string[];
      readonly projects: readonly ProjectTagCandidate[];
    }) => {
      const current = useUiStateStore.getState();
      const next = moveProjectTag({
        ...input,
        tagsByProjectKey: current.projectTagsByKey,
        autoRules: current.projectTagAutoRules,
        bundleMemberOrders: current.projectBundleMemberOrders,
        emptyBundles: current.projectEmptyBundles,
      });
      publishSettings(next);
      setProjectBundleExpanded(input.targetTag, true);
    },
  );

  const mergeProjectsIntoNewBundle = useStableCallback(
    (input: {
      readonly draggedProjectKey: string;
      readonly targetProjectKey: string;
      readonly currentBundleOrder: readonly string[];
      readonly existingTags: readonly string[];
    }): string => {
      const current = useUiStateStore.getState();
      const next = mergeProjectsIntoNewBundleState({
        ...input,
        tagsByProjectKey: current.projectTagsByKey,
        autoRules: current.projectTagAutoRules,
        bundleMemberOrders: current.projectBundleMemberOrders,
        emptyBundles: current.projectEmptyBundles,
        resolve: m,
      });
      publishSettings({
        tagsByProjectKey: next.tagsByProjectKey,
        autoRules: next.autoRules,
        bundleOrder: next.bundleOrder,
        bundleMemberOrders: next.bundleMemberOrders,
        emptyBundles: next.emptyBundles,
      });
      setProjectBundleExpanded(next.newTag, true);
      return next.newTag;
    },
  );

  const createEmptyBundle = useStableCallback(
    (existingTags: readonly string[], currentBundleOrder: readonly string[]): string => {
      const current = useUiStateStore.getState();
      const newTag = createBundlePlaceholderName(
        [...existingTags, ...current.projectEmptyBundles],
        m,
      );
      const nextEmpty = normalizeProjectTags([...current.projectEmptyBundles, newTag]);
      const nextOrder = normalizeProjectTags([...currentBundleOrder, newTag]);
      publishSettings({
        bundleOrder: nextOrder,
        emptyBundles: nextEmpty,
      });
      setProjectBundleExpanded(newTag, true);
      return newTag;
    },
  );

  const deleteEmptyBundle = useStableCallback((tag: string) => {
    const cleanLower = normalizeProjectTag(tag)?.toLowerCase();
    if (!cleanLower) return;
    const current = useUiStateStore.getState();
    publishSettings({
      bundleOrder: current.projectBundleOrder.filter((t) => t.toLowerCase() !== cleanLower),
      emptyBundles: current.projectEmptyBundles.filter((t) => t.toLowerCase() !== cleanLower),
    });
  });

  const renameProjectBundle = useStableCallback((oldTag: string, newTag: string) => {
    const current = useUiStateStore.getState();
    const next = renameTagInProjectSettings({
      oldTag,
      newTag,
      tagsByProjectKey: current.projectTagsByKey,
      autoRules: current.projectTagAutoRules,
      bundleOrder: current.projectBundleOrder,
      bundleStyles: current.projectBundleStyles,
      bundleMemberOrders: current.projectBundleMemberOrders,
      emptyBundles: current.projectEmptyBundles,
    });
    publishSettings(next);
    const oldLower = normalizeProjectTag(oldTag)?.toLowerCase();
    const cleanNew = normalizeProjectTag(newTag);
    if (oldLower && cleanNew) {
      const wasExpanded = current.projectBundleExpandedByTag[oldLower];
      if (wasExpanded !== undefined) {
        setProjectBundleExpanded(cleanNew, wasExpanded);
      }
      renameSidebarExcludedProjectTag(oldTag, cleanNew);
    }
  });

  const setBundleStyle = useStableCallback((tag: string, style: ProjectBundleStyle) => {
    const key = normalizeProjectTag(tag)?.toLowerCase();
    if (!key) return;
    const current = useUiStateStore.getState();
    publishSettings({
      bundleStyles: {
        ...current.projectBundleStyles,
        [key]: style,
      },
    });
  });

  const reorderBundles = useStableCallback(
    (
      currentOrder: readonly string[],
      draggedTag: string,
      targetTag: string,
      position: "before" | "after",
    ) => {
      publishSettings({
        bundleOrder: reorderStringList(currentOrder, draggedTag, targetTag, position),
      });
    },
  );

  const reorderBundleMembers = useStableCallback(
    (
      tag: string,
      currentOrder: readonly string[],
      draggedProjectKey: string,
      targetProjectKey: string,
      position: "before" | "after",
    ) => {
      const key = normalizeProjectTag(tag)?.toLowerCase();
      if (!key) return;
      const current = useUiStateStore.getState();
      publishSettings({
        bundleMemberOrders: {
          ...current.projectBundleMemberOrders,
          [key]: reorderStringList(currentOrder, draggedProjectKey, targetProjectKey, position),
        },
      });
    },
  );

  const reorderStandaloneProjects = useStableCallback(
    (
      currentOrder: readonly string[],
      draggedProjectKey: string,
      targetProjectKey: string,
      position: "before" | "after",
    ) => {
      publishSettings({
        projectOrder: reorderStringList(
          currentOrder,
          draggedProjectKey,
          targetProjectKey,
          position,
        ),
      });
    },
  );

  return {
    tagsByProjectKey,
    autoRules,
    captureSnapshot,
    applyTagSettingsSnapshot,
    addProjectTag,
    removeProjectTag,
    removeProjectFromAllTags,
    applySuggestedBundles,
    moveProjectBetweenBundles,
    mergeProjectsIntoNewBundle,
    createEmptyBundle,
    deleteEmptyBundle,
    renameProjectBundle,
    setBundleStyle,
    reorderBundles,
    reorderBundleMembers,
    reorderStandaloneProjects,
  };
}

/** Resolves active sidebar tag names for the given pickable project groups and scope keys. */
function resolveActiveTagsForProjectGroups(input: {
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly sidebarProjectScopeKeys: readonly string[];
  readonly tagsByProjectKey: Readonly<Record<string, readonly string[]>>;
  readonly autoRules: readonly ProjectTagAutoRule[];
}): string[] {
  if (input.sidebarProjectScopeKeys.length === 0) return [];
  const tagCandidates = input.scopeGroups.map(projectSnapshotToTagCandidate);
  const tagSummaries = collectProjectTagSummaries(
    tagCandidates,
    input.tagsByProjectKey,
    input.autoRules,
  );
  return resolveActiveProjectTags(input.sidebarProjectScopeKeys, tagSummaries);
}

/** Reads the currently active sidebar project tag filter(s) imperatively. */
export function readActiveSidebarProjectTags(): string[] {
  const uiState = useUiStateStore.getState();
  if (uiState.sidebarProjectScopeKeys.length === 0) return [];
  const projects = readProjects();
  const groupingSettings = selectProjectGroupingSettings(getClientSettings());
  const primaryEnvironmentId = readPrimaryEnvironmentId();
  const identities = appAtomRegistry.get(environmentSummaries.identitiesAtom);
  const labels = new Map(
    identities.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectGroups = buildSidebarProjectSnapshots({
    projects,
    groupScratchProjects: true,
    settings: groupingSettings,
    primaryEnvironmentId,
    resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
  });
  const scopeGroups = pickableProjectGroups(projectGroups);
  const archivedProjectKeys = new Set(
    projectGroups.filter((project) => project.archived).map((project) => project.projectKey),
  );
  const chosenProjectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: projectGroups,
    keys: uiState.sidebarProjectScopeKeys,
    settings: groupingSettings,
    canClearMissingScope: false,
  }).filter((key) => !archivedProjectKeys.has(key));
  return resolveActiveTagsForProjectGroups({
    scopeGroups,
    sidebarProjectScopeKeys: chosenProjectScopeKeys,
    tagsByProjectKey: uiState.projectTagsByKey,
    autoRules: uiState.projectTagAutoRules,
  });
}

/**
 * Returns `{ tags }` for `handleNewThread` only when tags must be seeded or
 * when an untagged launch needs to clear leftover tags on a cached empty draft.
 */
export function resolveScratchThreadTagOption(
  project: Pick<
    EnvironmentProject,
    "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity"
  >,
  activeTags: readonly string[],
): { readonly tags: readonly string[] } | undefined {
  if (activeTags.length > 0) {
    return { tags: activeTags };
  }
  const logicalKey = deriveLogicalProjectKeyFromSettings(
    project,
    selectProjectGroupingSettings(getClientSettings()),
  );
  const session = useComposerDraftStore.getState().getDraftSessionByLogicalProjectKey(logicalKey);
  if (session?.tags && session.tags.length > 0) {
    return { tags: [] };
  }
  return undefined;
}

/** Returns all known project/scratch-thread tags and the active sidebar tag scope. */
export function useKnownThreadAndProjectTags(): {
  readonly allKnownTags: string[];
  readonly activeScopeTags: string[];
} {
  const projectGroups = useSidebarProjectGroups();
  const threads = useQuietThreadShells();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const sidebarProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const tagsByProjectKey = useUiStateStore((store) => store.projectTagsByKey);
  const autoRules = useUiStateStore((store) => store.projectTagAutoRules);

  const scopeGroups = pickableProjectGroups(projectGroups);
  const archivedProjectKeys = new Set(
    projectGroups.filter((project) => project.archived).map((project) => project.projectKey),
  );
  const chosenProjectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: projectGroups,
    keys: sidebarProjectScopeKeys,
    settings: groupingSettings,
    canClearMissingScope: false,
  }).filter((key) => !archivedProjectKeys.has(key));

  const tagCandidates = scopeGroups.map(projectSnapshotToTagCandidate);
  const tagSummaries = collectProjectTagSummaries(tagCandidates, tagsByProjectKey, autoRules);
  const activeScopeTags = resolveActiveProjectTags(chosenProjectScopeKeys, tagSummaries);

  const threadTags = threads.flatMap((thread) =>
    thread.archivedAt === null ? (thread.tags ?? []) : [],
  );
  const allKnownTags = normalizeProjectTags([
    ...tagSummaries.map((summary) => summary.tag),
    ...threadTags,
  ]);
  return { allKnownTags, activeScopeTags };
}
