import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, SourceControlProviderKind, ThreadId } from "@t3tools/contracts";
import { planProjectRemoval } from "@t3tools/client-runtime/state/projects";

import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { deriveProjectIdentity } from "../../projectIdentity";
import type { Project } from "../../types";
import {
  applyProjectIconColor,
  projectRenameUpdate,
  resetProjectIconColor,
  resolveProjectIconColor,
  scopeProjectSettingsGroup,
} from "./ProjectSettingsPanel.logic";

const localEnvironmentId = EnvironmentId.make("local");
const remoteEnvironmentId = EnvironmentId.make("remote");
const customIcon = { kind: "lucide", name: "cloud", color: "red" } as const;

function makeProject(environmentId: EnvironmentId, overrides: Partial<Project> = {}): Project {
  return {
    environmentId,
    id: ProjectId.make(`${environmentId}-project`),
    title: "repo",
    workspaceRoot: `/${environmentId}/repo`,
    repositoryIdentity: {
      canonicalKey: "github.com/owner/repo",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/owner/repo.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "owner",
      name: "repo",
      displayName: "owner/repo",
    },
    defaultModelSelection: null,
    faviconPath: null,
    projectIcon: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function projectGroup(projects: Project[]) {
  return buildSidebarProjectSnapshots({
    projects,
    settings: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
    primaryEnvironmentId: localEnvironmentId,
    resolveEnvironmentLabel: (id) => id,
  })[0]!;
}

describe("scopeProjectSettingsGroup", () => {
  it.each([[remoteEnvironmentId, "local-project"]])(
    "uses the complete selected checkout identity for %s/%s",
    (environmentId, id) => {
      const local = makeProject(localEnvironmentId, { projectIcon: customIcon });
      const selected = makeProject(environmentId, {
        id: ProjectId.make(id),
        title: "Selected checkout",
        workspaceRoot: "/selected/repo",
        faviconPath: "selected.svg",
        projectIcon: null,
      });
      const group = projectGroup([local, selected]);
      const members = group.memberProjects.filter(
        (member) => member.environmentId === selected.environmentId && member.id === selected.id,
      );
      const scoped = scopeProjectSettingsGroup(group, members);

      expect(scoped).toMatchObject(selected);
      expect(scoped.memberProjects).toBe(members);
      expect(scoped.memberProjects).toMatchObject([selected]);
      expect(group).toMatchObject(local);
    },
  );
});

describe("project removal confirmation", () => {
  const local = {
    id: ProjectId.make("shared-id"),
    environmentId: EnvironmentId.make("local"),
    title: "Repo",
    workspaceRoot: "/work/repo",
    environmentLabel: "Local",
  };
  const remote = {
    ...local,
    environmentId: EnvironmentId.make("remote"),
    environmentLabel: "Remote",
  };

  const parentId = ThreadId.make("parent");
  const listed = { rootThreadId: parentId, parentThreadId: null, relationshipToParent: null };
  const child = { rootThreadId: parentId, parentThreadId: parentId };

  it("limits a checkout's thread count to its listed threads in that environment and project", () => {
    const plan = planProjectRemoval({
      members: [local],
      groupMemberCount: 2,
      hasOtherMembers: false,
      displayName: "Repo",
      threads: [
        { environmentId: local.environmentId, projectId: local.id, lineage: listed },
        {
          environmentId: local.environmentId,
          projectId: local.id,
          lineage: { ...child, relationshipToParent: "subagent" },
        },
        {
          environmentId: local.environmentId,
          projectId: local.id,
          lineage: { ...child, relationshipToParent: "fork", sideChat: true },
        },
        { environmentId: remote.environmentId, projectId: remote.id, lineage: listed },
      ],
    });
    expect(plan.projectThreads).toHaveLength(3);
    expect(plan.confirmationMessage).toBe(
      'Remove checkout "Repo" and delete its 1 thread?\nPath: /work/repo\nEnvironment: Local\nThose threads and any archived threads are deleted from T3 Code. Provider sessions are kept.\nOther entries in this grouped project are unaffected.\nThis action cannot be undone.',
    );
  });
});

describe("project icon color helpers", () => {
  const autoIdentity = deriveProjectIdentity("Shared repo");
  const differentColor = autoIdentity.color === "emerald" ? "blue" : "emerald";

  it("resolves editable color state across automatic, override, scratch, emoji, and file icons", () => {
    expect(
      resolveProjectIconColor({
        title: "Shared repo",
        faviconPath: null,
        projectIcon: null,
      }),
    ).toEqual({ color: autoIdentity.color, isAutomatic: true });

    expect(
      resolveProjectIconColor({
        title: "Shared repo",
        faviconPath: null,
        projectIcon: { kind: "monogram", text: autoIdentity.monogram, color: autoIdentity.color },
      }),
    ).toEqual({ color: autoIdentity.color, isAutomatic: false });

    expect(
      resolveProjectIconColor({
        title: "Shared repo",
        faviconPath: null,
        projectIcon: { kind: "monogram", text: "Q7", color: autoIdentity.color },
      }),
    ).toEqual({ color: autoIdentity.color, isAutomatic: true });

    expect(
      resolveProjectIconColor({
        title: "Shared repo",
        faviconPath: null,
        projectIcon: { kind: "monogram", text: "Q7", color: differentColor },
      }),
    ).toEqual({ color: differentColor, isAutomatic: false });

    expect(
      resolveProjectIconColor({
        title: "Shared repo",
        faviconPath: null,
        projectIcon: { kind: "lucide", name: "cloud", color: autoIdentity.color },
      }),
    ).toEqual({ color: autoIdentity.color, isAutomatic: true });

    expect(
      resolveProjectIconColor({
        title: "Shared repo",
        faviconPath: null,
        projectIcon: { kind: "lucide", name: "cloud", color: differentColor },
      }),
    ).toEqual({ color: differentColor, isAutomatic: false });

    expect(
      resolveProjectIconColor({
        isScratch: true,
        title: "No project",
        faviconPath: null,
        projectIcon: { kind: "lucide", name: "message-square-dashed", color: "gray" },
      }),
    ).toEqual({ color: "gray", isAutomatic: true });

    expect(
      resolveProjectIconColor({
        isScratch: true,
        title: "No project",
        faviconPath: null,
        projectIcon: { kind: "lucide", name: "message-square-dashed", color: "blue" },
      }),
    ).toEqual({ color: "blue", isAutomatic: false });

    expect(
      resolveProjectIconColor({
        title: "Shared repo",
        faviconPath: null,
        projectIcon: { kind: "emoji", emoji: "🚀" },
      }),
    ).toBeNull();

    expect(
      resolveProjectIconColor({
        title: "Shared repo",
        faviconPath: "assets/icon.svg",
        projectIcon: null,
      }),
    ).toBeNull();
  });

  it("applies colors while preserving custom monograms and Lucide icons", () => {
    expect(applyProjectIconColor({ title: "Shared repo", projectIcon: null }, "emerald")).toEqual({
      faviconPath: null,
      projectIcon: { kind: "monogram", text: "SR", color: "emerald" },
    });

    expect(
      applyProjectIconColor(
        { title: "Shared repo", projectIcon: { kind: "monogram", text: "Q7", color: "blue" } },
        "emerald",
      ),
    ).toEqual({
      faviconPath: null,
      projectIcon: { kind: "monogram", text: "Q7", color: "emerald" },
    });

    expect(
      applyProjectIconColor(
        { title: "Shared repo", projectIcon: { kind: "lucide", name: "cloud", color: "red" } },
        "emerald",
      ),
    ).toEqual({
      faviconPath: null,
      projectIcon: { kind: "lucide", name: "cloud", color: "emerald" },
    });
  });

  it("resets automatic monogram colors back to null while preserving custom icons", () => {
    expect(
      resetProjectIconColor({
        title: "Shared repo",
        projectIcon: { kind: "monogram", text: "SR", color: differentColor },
      }),
    ).toEqual({ faviconPath: null, projectIcon: null });

    expect(
      resetProjectIconColor({
        title: "Shared repo",
        projectIcon: { kind: "monogram", text: "Q7", color: differentColor },
      }),
    ).toEqual({
      faviconPath: null,
      projectIcon: { kind: "monogram", text: "Q7", color: autoIdentity.color },
    });

    expect(
      resetProjectIconColor({
        title: "Shared repo",
        projectIcon: { kind: "lucide", name: "cloud", color: differentColor },
      }),
    ).toEqual({
      faviconPath: null,
      projectIcon: { kind: "lucide", name: "cloud", color: autoIdentity.color },
    });

    expect(
      resetProjectIconColor({
        isScratch: true,
        title: "No project",
        projectIcon: { kind: "lucide", name: "message-square-dashed", color: "blue" },
      }),
    ).toEqual({
      faviconPath: null,
      projectIcon: { kind: "lucide", name: "message-square-dashed", color: "gray" },
    });
  });

  it("keeps auto-derived monogram letters synchronized on rename", () => {
    expect(
      projectRenameUpdate(
        {
          title: "Shared repo",
          projectIcon: { kind: "monogram", text: "SR", color: "emerald" },
        },
        "Alpha Beta",
      ),
    ).toEqual({
      title: "Alpha Beta",
      projectIcon: { kind: "monogram", text: "AB", color: "emerald" },
    });

    expect(
      projectRenameUpdate(
        {
          title: "Shared repo",
          projectIcon: { kind: "monogram", text: "SR", color: "emerald" },
        },
        "Star Runner",
      ),
    ).toEqual({ title: "Star Runner" });

    expect(
      projectRenameUpdate(
        {
          title: "Shared repo",
          projectIcon: { kind: "monogram", text: "Q7", color: "emerald" },
        },
        "Alpha Beta",
      ),
    ).toEqual({ title: "Alpha Beta" });

    expect(
      projectRenameUpdate({ title: "Shared repo", projectIcon: customIcon }, "Alpha Beta"),
    ).toEqual({ title: "Alpha Beta" });

    expect(projectRenameUpdate({ title: "Shared repo", projectIcon: null }, "Alpha Beta")).toEqual({
      title: "Alpha Beta",
    });
  });
});
