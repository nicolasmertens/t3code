import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  matchComposerEnvironmentItems,
  matchComposerProjectFolderItems,
  matchComposerProjectItems,
  matchComposerThreadItems,
  type ComposerProjectCandidate,
  type ComposerThreadCandidate,
} from "./composerThreadItems.ts";

const environmentId = EnvironmentId.make("env-composer");

it("references projects by their host folder, leaving out other machines, archives and scratch", () => {
  const project: ComposerProjectCandidate = {
    id: ProjectId.make("common"),
    environmentId,
    title: "Common library",
    workspaceRoot: "/work/Shared code",
  };
  const projects = [
    project,
    { ...project, id: ProjectId.make("remote"), environmentId: EnvironmentId.make("other") },
    { ...project, id: ProjectId.make("archived"), archivedAt: "2026-10-01T00:00:00.000Z" },
    { ...project, id: ProjectId.make("scratch"), isScratch: true as const },
  ];
  const expected = [
    {
      id: "project:env-composer:common",
      type: "path",
      path: "/work/Shared code",
      label: "Common library",
      description: "/work/Shared code",
    },
  ];
  expect(matchComposerProjectFolderItems({ projects, environmentId, query: " COMMON " })).toEqual(
    expected,
  );
  expect(matchComposerProjectFolderItems({ projects, environmentId, query: "shared" })).toEqual(
    expected,
  );
  expect(matchComposerProjectFolderItems({ projects, environmentId, query: "" })).toEqual([]);
  expect(matchComposerProjectFolderItems({ projects, environmentId, query: "missing" })).toEqual(
    [],
  );
});

function shell(
  id: string,
  title: string,
  overrides: Partial<ComposerThreadCandidate> = {},
): ComposerThreadCandidate {
  return {
    environmentId,
    id: ThreadId.make(id),
    title,
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    latestUserMessageAt: null,
    opens: null,
    archivedAt: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    ...overrides,
  };
}

it("ranks thread mentions like the palette and leaves out subagent, remote-delegate, and departed threads", () => {
  const items = matchComposerThreadItems({
    shells: [
      shell("newer-mid-word", "Remodel the settings page", {
        updatedAt: "2026-10-20T00:00:00.000Z",
      }),
      shell("word", "Fix model picker"),
      shell("subagent", "Model review", {
        lineage: {
          rootThreadId: ThreadId.make("word"),
          parentThreadId: ThreadId.make("word"),
          relationshipToParent: "subagent",
        },
      }),
      shell("remote-delegate", "Model task", {
        delegatedFrom: {
          environmentId: EnvironmentId.make("env-parent"),
          threadId: ThreadId.make("parent"),
          title: "Model task",
        },
      }),
      shell("departed", "Model handoff", {
        handoff: {
          handoffId: "h-1",
          state: "departed",
          environmentId: EnvironmentId.make("env-dest"),
          label: "Dest",
          threadId: ThreadId.make("dest"),
        },
      }),
      shell("other-environment", "Model docs", { environmentId: EnvironmentId.make("env-other") }),
    ],
    environmentId,
    linkedEnvironments: new Map(),
    excludeThreadId: null,
    query: "model",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map((item) => item.thread.threadId)).toEqual(["word", "newer-mid-word"]);
});

it("also offers threads on linked machines, naming the machine, but no other machine's", () => {
  const vps = EnvironmentId.make("env-vps");
  const items = matchComposerThreadItems({
    shells: [
      shell("here", "Deploy script"),
      shell("there", "Deploy script", { environmentId: vps }),
      shell("unlinked", "Deploy notes", { environmentId: EnvironmentId.make("env-unlinked") }),
    ],
    environmentId,
    linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
    excludeThreadId: null,
    query: "deploy",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map(({ thread, label, description }) => ({ thread, label, description }))).toEqual([
    { thread: { environmentId, threadId: "here" }, label: "Deploy script", description: "Thread" },
    {
      thread: { environmentId: vps, threadId: "there" },
      label: "Deploy script",
      description: "Thread on Hetzner VPS",
    },
  ]);

  const sameIdItems = matchComposerThreadItems({
    shells: [
      shell("same", "Deploy script"),
      shell("same", "Deploy script", { environmentId: vps }),
    ],
    environmentId,
    linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
    excludeThreadId: ThreadId.make("same"),
    query: "deploy",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(sameIdItems.map(({ thread, description }) => ({ thread, description }))).toEqual([
    {
      thread: { environmentId: vps, threadId: "same" },
      description: "Thread on Hetzner VPS",
    },
  ]);
});

describe("matchComposerEnvironmentItems", () => {
  const environments = [
    { environmentId: EnvironmentId.make("env-here"), label: "Laptop", machine: "laptop" },
    { environmentId: EnvironmentId.make("env-vps"), label: "Hetzner VPS", machine: "cloud" },
    { environmentId: EnvironmentId.make("env-mini"), label: "Mac mini", machine: "mac-mini" },
  ] as const;

  it("offers the other machines matching the query, never the composer's own", () => {
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "  vps ",
      }),
    ).toEqual([
      {
        id: "environment:env-vps",
        type: "environment",
        environmentId: "env-vps",
        machine: "cloud",
        label: "Hetzner VPS",
        description: "Machine",
      },
    ]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "lap",
      }),
    ).toEqual([]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "",
      }),
    ).toEqual([]);
  });
});

describe("matchComposerProjectItems", () => {
  const project = (
    id: string,
    title: string,
    overrides: Partial<ComposerProjectCandidate> = {},
  ): ComposerProjectCandidate => ({
    id: ProjectId.make(id),
    environmentId,
    title,
    workspaceRoot: `/home/nico/dev/${id}`,
    archivedAt: null,
    pinnedAt: null,
    ...overrides,
  });

  it("matches projects by title and workspaceRoot while excluding archived, scratch, and unlinked projects", () => {
    const vps = EnvironmentId.make("env-vps");
    const scratchRoot = "/home/nico/.t3/scratch";
    const projects: ComposerProjectCandidate[] = [
      project("browne", "Browne"),
      project("godwit", "GodWit Mail", { workspaceRoot: "/home/nico/dev/code/godwit-private" }),
      project("archived", "Browne Legacy", { archivedAt: "2026-10-01T00:00:00.000Z" }),
      project("scratch-flag", "Browne Scratch", { isScratch: true }),
      project("scratch-root", "No project", { workspaceRoot: scratchRoot }),
      project("remote-browne", "Browne Remote", { environmentId: vps }),
      project("unlinked-browne", "Browne Unlinked", {
        environmentId: EnvironmentId.make("env-unlinked"),
      }),
    ];

    expect(
      matchComposerProjectItems({
        projects,
        environmentId,
        linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
        query: "browne",
        scratchWorkspaceRoot: scratchRoot,
      }).map(({ project: ref, label, description }) => ({
        projectId: ref.projectId,
        label,
        description,
      })),
    ).toEqual([
      { projectId: "browne", label: "Browne", description: "Project" },
      { projectId: "remote-browne", label: "Browne Remote", description: "Project on Hetzner VPS" },
    ]);

    expect(
      matchComposerProjectItems({
        projects,
        environmentId,
        linkedEnvironments: new Map(),
        query: "godwit-private",
        scratchWorkspaceRoot: scratchRoot,
      }).map((item) => item.project.projectId),
    ).toEqual(["godwit"]);
  });

  it("returns empty on bare query unless includeWhenEmpty is true, sorting pinned first and capping at 5", () => {
    const projects: ComposerProjectCandidate[] = [
      project("delta", "Delta"),
      project("beta", "Beta"),
      project("epsilon", "Epsilon"),
      project("alpha", "Alpha"),
      project("gamma", "Gamma"),
      project("pinned", "Zebra", { pinnedAt: "2026-10-20T00:00:00.000Z" }),
    ];

    expect(
      matchComposerProjectItems({
        projects,
        environmentId,
        linkedEnvironments: new Map(),
        query: "",
      }),
    ).toEqual([]);

    expect(
      matchComposerProjectItems({
        projects,
        environmentId,
        linkedEnvironments: new Map(),
        query: "",
        includeWhenEmpty: true,
      }).map((item) => item.project.projectId),
    ).toEqual(["pinned", "alpha", "beta", "delta", "epsilon"]);
  });

  it("excludes scratch projects resolved via scratchWorkspaceRootFor on local and linked environments", () => {
    const vps = EnvironmentId.make("env-vps");
    const projects: ComposerProjectCandidate[] = [
      project("local-scratch", "No project", { workspaceRoot: "/local/.t3/scratch" }),
      project("local-real", "Browne"),
      project("vps-scratch", "No project", {
        environmentId: vps,
        workspaceRoot: "/vps/.t3/scratch",
      }),
      project("vps-real", "Browne VPS", { environmentId: vps }),
    ];

    expect(
      matchComposerProjectItems({
        projects,
        environmentId,
        linkedEnvironments: new Map([[vps, "VPS"]]),
        query: "",
        includeWhenEmpty: true,
        scratchWorkspaceRootFor: (envId) =>
          envId === vps ? "/vps/.t3/scratch" : "/local/.t3/scratch",
      }).map((item) => item.project.projectId),
    ).toEqual(["local-real", "vps-real"]);
  });
});
