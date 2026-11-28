import { AuthSettingsWriteScope } from "@t3tools/contracts";
import {
  addTagToProjectSettings,
  applySuggestedProjectTagBundles,
  removeTagFromProjectSettings,
  resolveRemoteProjectTagSettingsUpdate,
  type ProjectTagBundleSuggestion,
  type ProjectTagCandidate,
} from "@t3tools/client-runtime/state/project-tags";
import { useEffect } from "react";

import { useServerConfigs } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { type SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useUiStateStore } from "../uiStateStore";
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
