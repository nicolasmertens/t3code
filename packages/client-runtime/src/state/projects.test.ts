import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, type OrchestrationV2AppThreadLineage } from "@t3tools/contracts";

import type { EnvironmentProject } from "./models.ts";
import {
  inferProjectTitleFromPath,
  resolveProjectPathForDispatch,
  selectMoveTargetProjects,
} from "./projects.ts";

function makeProject(input: {
  id: string;
  title: string;
  environmentId?: string;
  pinnedAt?: string | null;
  archivedAt?: string | null;
  workspaceRoot?: string;
  isScratch?: true;
}): EnvironmentProject {
  return {
    id: ProjectId.make(input.id),
    title: input.title,
    environmentId: EnvironmentId.make(input.environmentId ?? "env-1"),
    pinnedAt: input.pinnedAt ?? null,
    archivedAt: input.archivedAt ?? null,
    workspaceRoot: input.workspaceRoot ?? `/projects/${input.id}`,
    ...(input.isScratch ? { isScratch: true as const } : {}),
  } as unknown as EnvironmentProject;
}

const ROOT_LINEAGE: OrchestrationV2AppThreadLineage = {
  parentThreadId: null,
  relationshipToParent: null,
  rootThreadId: "thread-1" as never,
};

describe("resolveProjectPathForDispatch", () => {
  it("collapses dot segments in a typed absolute path so the project is not named ..", () => {
    const path = resolveProjectPathForDispatch("/home/me/code/app/..", null, "Linux");
    expect(path).toBe("/home/me/code");
    expect(inferProjectTitleFromPath(path)).toBe("code");
    expect(resolveProjectPathForDispatch("/home/me/./code/../app/", "/workspace", "Linux")).toBe(
      "/home/me/app",
    );
    expect(resolveProjectPathForDispatch("C:\\Users\\me\\app\\..", null, "Win32")).toBe(
      "C:\\Users\\me",
    );
    expect(resolveProjectPathForDispatch("//server/share/app/..", null, "win32")).toBe(
      "//server/share",
    );
    expect(inferProjectTitleFromPath("//server/share")).toBe("share");
    expect(resolveProjectPathForDispatch("///home/me/../other", null, "Linux")).toBe("/home/other");
  });
});

describe("selectMoveTargetProjects", () => {
  const thread = {
    environmentId: EnvironmentId.make("env-1"),
    projectId: ProjectId.make("current"),
    lineage: ROOT_LINEAGE,
    delegatedFrom: null,
  };

  it("filters same-environment active non-scratch projects and sorts pinned first", () => {
    const projects: EnvironmentProject[] = [
      makeProject({ id: "zulu", title: "Zulu" }),
      makeProject({ id: "alpha", title: "Alpha" }),
      makeProject({ id: "pin-b", title: "Pin Beta", pinnedAt: "2026-01-02T00:00:00Z" }),
      makeProject({ id: "pin-a", title: "Pin Alpha", pinnedAt: "2026-01-01T00:00:00Z" }),
      makeProject({
        id: "current",
        title: "Current Project",
        pinnedAt: "2026-01-03T00:00:00Z",
      }),
      makeProject({ id: "archived", title: "Archived", archivedAt: "2026-01-01T00:00:00Z" }),
      makeProject({ id: "scratch-flag", title: "No project", isScratch: true }),
      makeProject({ id: "scratch-root", title: "No project", workspaceRoot: "/scratch" }),
      makeProject({ id: "other-env", title: "Other Env", environmentId: "env-2" }),
    ];

    expect(
      selectMoveTargetProjects({
        thread,
        projects,
        scratchWorkspaceRoot: "/scratch",
        supported: true,
      }),
    ).toEqual([
      { id: ProjectId.make("pin-a"), name: "Pin Alpha" },
      { id: ProjectId.make("pin-b"), name: "Pin Beta" },
      { id: ProjectId.make("alpha"), name: "Alpha" },
      { id: ProjectId.make("zulu"), name: "Zulu" },
    ]);
  });

  it("returns empty when unsupported, unlisted, or delegated", () => {
    const projects = [makeProject({ id: "target", title: "Target" })];
    expect(
      selectMoveTargetProjects({
        thread,
        projects,
        scratchWorkspaceRoot: "/scratch",
        supported: false,
      }),
    ).toEqual([]);
    expect(
      selectMoveTargetProjects({
        thread: {
          ...thread,
          lineage: {
            parentThreadId: "parent" as never,
            relationshipToParent: "subagent",
            rootThreadId: "parent" as never,
          },
        },
        projects,
        scratchWorkspaceRoot: "/scratch",
        supported: true,
      }),
    ).toEqual([]);
    expect(
      selectMoveTargetProjects({
        thread: {
          ...thread,
          delegatedFrom: { environmentId: EnvironmentId.make("env-0") } as never,
        },
        projects,
        scratchWorkspaceRoot: "/scratch",
        supported: true,
      }),
    ).toEqual([]);
  });
});
