import { AuthSettingsWriteScope, type ProjectTagAutoRule } from "@t3tools/contracts";
import {
  addTagToProjectSettings,
  applySuggestedProjectTagBundles,
  collectProjectTagSummaries,
  normalizeProjectTags,
  removeTagFromProjectSettings,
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

export function useProjectTags() {
  const serverConfigs = useServerConfigs();
  const tagsByProjectKey = useUiStateStore((store) => store.projectTagsByKey);
  const autoRules = useUiStateStore((store) => store.projectTagAutoRules);
  const syncedAt = useUiStateStore((store) => store.projectTagSettingsSyncedAt);
  const setProjectTagSettings = useUiStateStore((store) => store.setProjectTagSettings);

  const updateServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "project tag settings",
    reportFailure: false,
  });

  const remoteUpdate = resolveRemoteProjectTagSettingsUpdate(
    [...serverConfigs.values()].map((config) => config.settings?.projectTagSettings),
    syncedAt,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies cross-device project tag settings from connected server settings
  useEffect(() => {
    if (remoteUpdate === null) return;
    const current = useUiStateStore.getState();
    setProjectTagSettings({
      tagsByProjectKey: remoteUpdate.settings.tagsByProjectKey ?? current.projectTagsByKey,
      autoRules: remoteUpdate.settings.autoRules ?? current.projectTagAutoRules,
      syncedAt: remoteUpdate.updatedAt,
    });
  }, [remoteUpdate, setProjectTagSettings]);

  const publishSettings = useStableCallback(
    (next: {
      readonly tagsByProjectKey: Record<string, string[]>;
      readonly autoRules: typeof autoRules;
    }) => {
      const updatedAt = new Date().toISOString();
      setProjectTagSettings({
        tagsByProjectKey: next.tagsByProjectKey,
        autoRules: next.autoRules,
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
                tagsByProjectKey: next.tagsByProjectKey,
                autoRules: next.autoRules,
                updatedAt,
              },
            },
          },
        });
      }
    },
  );

  const addProjectTag = useStableCallback((projectKey: string, rawTag: string) => {
    const current = useUiStateStore.getState();
    const next = addTagToProjectSettings({
      projectKey,
      tag: rawTag,
      tagsByProjectKey: current.projectTagsByKey,
      autoRules: current.projectTagAutoRules,
    });
    publishSettings(next);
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
      publishSettings(next);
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

  return {
    tagsByProjectKey,
    autoRules,
    addProjectTag,
    removeProjectTag,
    applySuggestedBundles,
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

  const scratchProjectKeys = new Set(
    projectGroups
      .filter((group) => group.isScratch)
      .flatMap((group) =>
        group.memberProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`),
      ),
  );
  const scratchThreadTags = threads.flatMap((thread) =>
    thread.archivedAt === null &&
    scratchProjectKeys.has(`${thread.environmentId}:${thread.projectId}`)
      ? (thread.tags ?? [])
      : [],
  );
  const allKnownTags = normalizeProjectTags([
    ...tagSummaries.map((summary) => summary.tag),
    ...scratchThreadTags,
  ]);
  return { allKnownTags, activeScopeTags };
}
