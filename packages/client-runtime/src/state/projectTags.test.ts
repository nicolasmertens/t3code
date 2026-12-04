import { describe, expect, it } from "vite-plus/test";

import {
  addTagToProjectSettings,
  applySuggestedProjectTagBundles,
  collectProjectTagSummaries,
  collectUntaggedProjectKeys,
  createBundlePlaceholderName,
  mergeProjectsIntoNewBundle,
  moveProjectTag,
  normalizeProjectTag,
  normalizeProjectTags,
  projectMatchesScopeSearchQuery,
  removeProjectFromAllTags,
  removeTagFromProjectSettings,
  renameTagInProjectSettings,
  reorderStringList,
  resolveActiveProjectTag,
  resolveActiveProjectTags,
  resolveEffectiveProjectTags,
  resolveExcludedProjectKeys,
  resolveExcludedProjectTags,
  resolveRemoteProjectTagSettingsUpdate,
  sortTagSummariesWithEmptyBundles,
  suggestProjectTagBundles,
  threadMatchesAnyProjectTag,
  type ProjectTagCandidate,
} from "./projectTags.ts";

const sampleProjects: ProjectTagCandidate[] = [
  {
    projectKey: "mubo",
    displayName: "Mubo",
    workspaceRoot: "/home/nico/.t3/projects/mubo",
  },
  {
    projectKey: "mubo-figurines",
    displayName: "Mubo - Figurines",
    workspaceRoot: "/home/nico/.t3/projects/mubo-figurines",
  },
  {
    projectKey: "mubo-games",
    displayName: "Mubo - Games",
    workspaceRoot: "/home/nico/.t3/projects/mubo-games",
  },
  {
    projectKey: "mrtns-bbb532",
    displayName: "MRTNS - BBB532",
    workspaceRoot: "/home/nico/.t3/projects/mrtns-bbb532",
  },
  {
    projectKey: "mrtns-gs21",
    displayName: "MRTNS - GS21(Prio Watermeters)",
    workspaceRoot: "/home/nico/.t3/scratch/mrtns-gs21",
  },
  {
    projectKey: "mrtns-volkstraat",
    displayName: "MRTNS - Volkstraat winkels",
    workspaceRoot: "/home/nico/.t3/projects/mrtns-volkstraat",
  },
  {
    projectKey: "humble-tools",
    displayName: "Humble Tools",
    workspaceRoot: "/home/nico/ventures/humble/humble-tools",
    repositoryOwner: "humble-org",
  },
  {
    projectKey: "humble-search",
    displayName: "Humble Search",
    workspaceRoot: "/home/nico/ventures/humble/humble-search",
    repositoryOwner: "humble-org",
  },
  {
    projectKey: "no-project",
    displayName: "No project",
    workspaceRoot: "/home/nico/.t3/scratch",
    isScratch: true,
  },
];

describe("normalizeProjectTag & normalizeProjectTags", () => {
  it("strips leading hashes, collapses spaces, caps at 32 chars, and deduplicates case-insensitively", () => {
    expect(normalizeProjectTag("  ##Prio   Tasks  ")).toBe("Prio Tasks");
    expect(normalizeProjectTag("   #  ")).toBeNull();
    expect(normalizeProjectTag("x".repeat(40))).toBe("x".repeat(32));
    expect(normalizeProjectTags(["#Mubo", "mubo", " Prio ", "prio", ""])).toEqual(["Mubo", "Prio"]);
  });
});

describe("suggestProjectTagBundles & auto-rules", () => {
  it("suggests prefix bundles (including exact root title like Mubo) and non-generic parent folder bundles", () => {
    const suggestions = suggestProjectTagBundles(sampleProjects, {}, []);

    expect(suggestions.map((item) => ({ tag: item.tag, source: item.source }))).toEqual([
      { tag: "MRTNS", source: "title_prefix" },
      { tag: "Mubo", source: "title_prefix" },
      { tag: "humble", source: "workspace_parent" },
    ]);
    expect(suggestions.find((item) => item.tag === "Mubo")?.projectKeys).toEqual([
      "mubo-figurines",
      "mubo-games",
      "mubo",
    ]);
    // Generic parent folder "projects" must not become a bundle suggestion.
    expect(suggestions.some((item) => item.tag.toLowerCase() === "projects")).toBe(false);
    // Scratch project is excluded from suggestions.
    expect(suggestions.some((item) => item.projectKeys.includes("no-project"))).toBe(false);
  });

  it("applies suggestions and automatically tags newly created matching projects", () => {
    const suggestions = suggestProjectTagBundles(sampleProjects, {}, []);
    const applied = applySuggestedProjectTagBundles({
      suggestions,
      tagsByProjectKey: { "mrtns-gs21": ["Prio"] },
      autoRules: [],
    });

    const newMuboProject: ProjectTagCandidate = {
      projectKey: "mubo-packaging",
      displayName: "Mubo - Packaging",
      workspaceRoot: "/home/nico/.t3/projects/mubo-packaging",
    };

    expect(
      resolveEffectiveProjectTags(newMuboProject, applied.tagsByProjectKey, applied.autoRules),
    ).toEqual(["Mubo"]);
    expect(
      resolveEffectiveProjectTags(
        sampleProjects.find((p) => p.projectKey === "mrtns-gs21")!,
        applied.tagsByProjectKey,
        applied.autoRules,
      ),
    ).toEqual(["Prio", "MRTNS"]);

    // Once applied, those bundles are no longer suggested again.
    expect(
      suggestProjectTagBundles(
        [...sampleProjects, newMuboProject],
        applied.tagsByProjectKey,
        applied.autoRules,
      ),
    ).toEqual([]);
  });

  it("suggests git_owner when repos share an owner across different parent folders", () => {
    const gitProjects: ProjectTagCandidate[] = [
      {
        projectKey: "p1",
        displayName: "Alpha",
        workspaceRoot: "/home/nico/dev/a/alpha",
        repositoryOwner: "acme-labs",
      },
      {
        projectKey: "p2",
        displayName: "Beta",
        workspaceRoot: "/home/nico/dev/b/beta",
        repositoryOwner: "acme-labs",
      },
    ];
    const suggestions = suggestProjectTagBundles(gitProjects, {}, []);
    expect(suggestions).toEqual([
      {
        tag: "acme-labs",
        projectKeys: ["p1", "p2"],
        rule: { tag: "acme-labs", kind: "git_owner", value: "acme-labs" },
        source: "git_owner",
      },
    ]);
  });
});

describe("addTagToProjectSettings & removeTagFromProjectSettings", () => {
  it("removes an auto-rule tag from one project while preserving it on sibling projects", () => {
    const initial = applySuggestedProjectTagBundles({
      suggestions: suggestProjectTagBundles(sampleProjects, {}, []),
      tagsByProjectKey: {},
      autoRules: [],
    });

    const updated = removeTagFromProjectSettings({
      projectKey: "mubo-games",
      tag: "Mubo",
      projects: sampleProjects,
      tagsByProjectKey: initial.tagsByProjectKey,
      autoRules: initial.autoRules,
    });

    expect(
      resolveEffectiveProjectTags(
        sampleProjects.find((p) => p.projectKey === "mubo-games")!,
        updated.tagsByProjectKey,
        updated.autoRules,
      ),
    ).toEqual([]);
    expect(
      resolveEffectiveProjectTags(
        sampleProjects.find((p) => p.projectKey === "mubo")!,
        updated.tagsByProjectKey,
        updated.autoRules,
      ),
    ).toEqual(["Mubo"]);
    expect(
      resolveEffectiveProjectTags(
        sampleProjects.find((p) => p.projectKey === "mubo-figurines")!,
        updated.tagsByProjectKey,
        updated.autoRules,
      ),
    ).toEqual(["Mubo"]);
  });

  it("adds explicit tags without clobbering existing tags", () => {
    const added = addTagToProjectSettings({
      projectKey: "mrtns-gs21",
      tag: "#Prio",
      tagsByProjectKey: { "mrtns-gs21": ["MRTNS"] },
      autoRules: [],
    });
    expect(added.tagsByProjectKey["mrtns-gs21"]).toEqual(["MRTNS", "Prio"]);
  });
});

describe("collectProjectTagSummaries, resolveActiveProjectTag, search & remote sync", () => {
  it("collects tag summaries, resolves active tag, and matches #tag queries", () => {
    const applied = applySuggestedProjectTagBundles({
      suggestions: suggestProjectTagBundles(sampleProjects, {}, []),
      tagsByProjectKey: { "mrtns-gs21": ["Prio"] },
      autoRules: [],
    });
    const summaries = collectProjectTagSummaries(
      sampleProjects,
      applied.tagsByProjectKey,
      applied.autoRules,
    );

    expect(summaries.map((s) => `${s.tag}:${s.count}`)).toEqual([
      "MRTNS:3",
      "Mubo:3",
      "humble:2",
      "Prio:1",
    ]);
    expect(resolveActiveProjectTag(["mubo", "mubo-figurines", "mubo-games"], summaries)).toBe(
      "Mubo",
    );
    expect(resolveActiveProjectTag(["mubo"], summaries)).toBeNull();
    expect(resolveActiveProjectTag([], summaries)).toBeNull();

    expect(resolveActiveProjectTags(["mubo", "mubo-figurines", "mubo-games"], summaries)).toEqual([
      "Mubo",
    ]);
    expect(
      resolveActiveProjectTags(
        ["mubo", "mubo-figurines", "mubo-games", "mrtns-volkstraat", "mrtns-bbb532", "mrtns-gs21"],
        summaries,
      ),
    ).toEqual(["MRTNS", "Mubo"]);
    expect(resolveActiveProjectTags(["mrtns-gs21"], summaries)).toEqual(["Prio"]);
    expect(resolveActiveProjectTags(["mubo"], summaries)).toEqual([]);
    expect(resolveActiveProjectTags([], summaries)).toEqual([]);

    expect(threadMatchesAnyProjectTag(["MRTNS"], new Set(["mrtns"]))).toBe(true);
    expect(threadMatchesAnyProjectTag(["#mrtns", "Urgent"], new Set(["mrtns"]))).toBe(true);
    expect(threadMatchesAnyProjectTag(["Mubo"], new Set(["mrtns"]))).toBe(false);
    expect(threadMatchesAnyProjectTag(undefined, new Set(["mrtns"]))).toBe(false);
    expect(threadMatchesAnyProjectTag(["MRTNS"], new Set())).toBe(false);

    const contains = (text: string, q: string) => text.toLowerCase().includes(q.toLowerCase());
    expect(
      projectMatchesScopeSearchQuery(
        "MRTNS - GS21(Prio Watermeters)",
        ["MRTNS", "Prio"],
        "#prio",
        contains,
      ),
    ).toBe(true);
    expect(projectMatchesScopeSearchQuery("Mubo", ["Mubo"], "mrtns", contains)).toBe(false);
  });

  it("picks strictly newer remote projectTagSettings updates", () => {
    expect(
      resolveRemoteProjectTagSettingsUpdate(
        [
          { updatedAt: "2026-11-28T15:00:00.000Z", tagsByProjectKey: { a: ["Mubo"] } },
          { updatedAt: "2026-11-28T15:05:00.000Z", tagsByProjectKey: { b: ["MRTNS"] } },
        ],
        "2026-11-28T15:05:00.000Z",
      ),
    ).toBeNull();

    expect(
      resolveRemoteProjectTagSettingsUpdate(
        [{ updatedAt: "2026-11-28T15:06:00.000Z", tagsByProjectKey: { b: ["MRTNS"] } }],
        "2026-11-28T15:05:00.000Z",
      ),
    ).toEqual({
      settings: { updatedAt: "2026-11-28T15:06:00.000Z", tagsByProjectKey: { b: ["MRTNS"] } },
      updatedAt: "2026-11-28T15:06:00.000Z",
    });
  });
});

describe("inverse tag exclusion helpers", () => {
  it("collectUntaggedProjectKeys skips scratch, archived, explicit-tagged, and auto-rule-tagged projects", () => {
    const projects: ProjectTagCandidate[] = [
      ...sampleProjects,
      {
        projectKey: "standalone-notes",
        displayName: "Standalone Notes",
        workspaceRoot: "/home/nico/.t3/projects/standalone-notes",
      },
      {
        projectKey: "archived-untagged",
        displayName: "Archived Untagged",
        workspaceRoot: "/home/nico/.t3/projects/archived-untagged",
        archived: true,
      },
    ];
    const applied = applySuggestedProjectTagBundles({
      suggestions: suggestProjectTagBundles(projects, {}, []),
      tagsByProjectKey: {},
      autoRules: [],
    });

    expect(
      collectUntaggedProjectKeys(
        projects,
        { ...applied.tagsByProjectKey, "standalone-notes": [] },
        applied.autoRules,
      ),
    ).toEqual(["standalone-notes"]);
  });

  it("resolveExcludedProjectTags handles null, untagged, canonical casing, deduplication, and unknown tags", () => {
    const applied = applySuggestedProjectTagBundles({
      suggestions: suggestProjectTagBundles(sampleProjects, {}, []),
      tagsByProjectKey: { "mrtns-gs21": ["Prio"] },
      autoRules: [],
    });
    const summaries = collectProjectTagSummaries(
      sampleProjects,
      applied.tagsByProjectKey,
      applied.autoRules,
    );

    expect(resolveExcludedProjectTags(null, summaries)).toEqual([]);
    expect(resolveExcludedProjectTags({ mode: "untagged" }, summaries)).toEqual([
      "MRTNS",
      "Mubo",
      "humble",
      "Prio",
    ]);
    expect(resolveExcludedProjectTags({ mode: "untagged" }, [])).toEqual([]);
    expect(
      resolveExcludedProjectTags(
        { mode: "tags", tags: ["mrtns", "#PRIO", "MRTNS", "CustomTag"] },
        summaries,
      ),
    ).toEqual(["MRTNS", "Prio", "CustomTag"]);
  });

  it("resolveExcludedProjectKeys excludes explicit, auto-rule, and multi-tag projects while leaving scratch projects out", () => {
    const applied = applySuggestedProjectTagBundles({
      suggestions: suggestProjectTagBundles(sampleProjects, {}, []),
      tagsByProjectKey: { "mrtns-gs21": ["Prio"] },
      autoRules: [],
    });

    const excludedMrtns = resolveExcludedProjectKeys(
      sampleProjects,
      applied.tagsByProjectKey,
      applied.autoRules,
      ["mrtns"],
    );
    expect([...excludedMrtns].sort()).toEqual(["mrtns-bbb532", "mrtns-gs21", "mrtns-volkstraat"]);

    const excludedPrio = resolveExcludedProjectKeys(
      sampleProjects,
      applied.tagsByProjectKey,
      applied.autoRules,
      ["prio"],
    );
    expect([...excludedPrio]).toEqual(["mrtns-gs21"]);

    const withUntaggedRule = resolveExcludedProjectKeys(
      [
        ...sampleProjects,
        {
          projectKey: "mubo-new",
          displayName: "Mubo - New",
          workspaceRoot: "/home/nico/.t3/projects/mubo-new",
        },
      ],
      applied.tagsByProjectKey,
      applied.autoRules,
      ["MUBO"],
    );
    expect(withUntaggedRule.has("mubo-new")).toBe(true);
    expect(withUntaggedRule.has("no-project")).toBe(false);
    expect(
      resolveExcludedProjectKeys(sampleProjects, applied.tagsByProjectKey, applied.autoRules, []),
    ).toEqual(new Set());
  });
});

describe("kanban bundle layout & multi-bundle helpers", () => {
  it("reorders string lists before and after targets cleanly", () => {
    expect(reorderStringList(["a", "b", "c"], "c", "a", "before")).toEqual(["c", "a", "b"]);
    expect(reorderStringList(["a", "b", "c"], "a", "b", "after")).toEqual(["b", "a", "c"]);
    expect(reorderStringList(["a", "b"], "b", "b", "before")).toEqual(["a", "b"]);
  });

  it("generates unique placeholder bundle names", () => {
    expect(createBundlePlaceholderName(["Step48", "Fleet"])).toBe("New Bundle");
    expect(createBundlePlaceholderName(["new bundle", "New Bundle 2"])).toBe("New Bundle 3");
  });

  it("renames tags across projects, rules, bundleOrder, styles, memberOrders, and emptyBundles", () => {
    const renamed = renameTagInProjectSettings({
      oldTag: "Mubo",
      newTag: "Toys",
      tagsByProjectKey: {
        mubo: ["Mubo", "Prio"],
        "mubo-games": ["Mubo"],
      },
      autoRules: [{ tag: "Mubo", kind: "title_prefix", value: "Mubo" }],
      bundleOrder: ["Mubo", "Fleet"],
      bundleStyles: { mubo: { color: "purple", icon: "box" } },
      bundleMemberOrders: { mubo: ["mubo-games", "mubo"] },
      emptyBundles: ["Mubo"],
    });
    expect(renamed.tagsByProjectKey.mubo).toEqual(["Toys", "Prio"]);
    expect(renamed.autoRules).toEqual([{ tag: "Toys", kind: "title_prefix", value: "Mubo" }]);
    expect(renamed.bundleOrder).toEqual(["Toys", "Fleet"]);
    expect(renamed.bundleStyles).toEqual({ toys: { color: "purple", icon: "box" } });
    expect(renamed.bundleMemberOrders).toEqual({ toys: ["mubo-games", "mubo"] });
    expect(renamed.emptyBundles).toEqual(["Toys"]);
  });

  it("removes a project from all tags without stripping sibling projects via auto-rules", () => {
    const applied = applySuggestedProjectTagBundles({
      suggestions: suggestProjectTagBundles(sampleProjects, {}, []),
      tagsByProjectKey: { "mrtns-gs21": ["Prio"] },
      autoRules: [],
    });
    const cleared = removeProjectFromAllTags({
      projectKey: "mrtns-gs21",
      projects: sampleProjects,
      tagsByProjectKey: applied.tagsByProjectKey,
      autoRules: applied.autoRules,
    });
    expect(
      resolveEffectiveProjectTags(
        sampleProjects.find((p) => p.projectKey === "mrtns-gs21")!,
        cleared.tagsByProjectKey,
        cleared.autoRules,
      ),
    ).toEqual([]);
    expect(
      resolveEffectiveProjectTags(
        sampleProjects.find((p) => p.projectKey === "mrtns-bbb532")!,
        cleared.tagsByProjectKey,
        cleared.autoRules,
      ),
    ).toEqual(["MRTNS"]);
  });

  it("supports move vs copy (multi-bundle), merge into new bundle, and ordered empty bundles", () => {
    const moved = moveProjectTag({
      projectKey: "mubo-games",
      sourceTag: "Mubo",
      targetTag: "Fleet",
      copy: false,
      projects: sampleProjects,
      tagsByProjectKey: { "mubo-games": ["Mubo"] },
      autoRules: [],
      bundleMemberOrders: { mubo: ["mubo", "mubo-games"], fleet: ["t3-code"] },
      emptyBundles: ["Fleet"],
    });
    expect(moved.tagsByProjectKey["mubo-games"]).toEqual(["Fleet"]);
    expect(moved.bundleMemberOrders.mubo).toEqual(["mubo"]);
    expect(moved.bundleMemberOrders.fleet).toEqual(["t3-code", "mubo-games"]);
    expect(moved.emptyBundles).toEqual([]);

    const copied = moveProjectTag({
      projectKey: "mubo-games",
      sourceTag: "Fleet",
      targetTag: "Mubo",
      copy: true,
      projects: sampleProjects,
      tagsByProjectKey: moved.tagsByProjectKey,
      autoRules: [],
      bundleMemberOrders: moved.bundleMemberOrders,
      emptyBundles: [],
    });
    expect(copied.tagsByProjectKey["mubo-games"]).toEqual(["Fleet", "Mubo"]);

    const merged = mergeProjectsIntoNewBundle({
      draggedProjectKey: "humble-tools",
      targetProjectKey: "humble-search",
      currentBundleOrder: ["Fleet", "Mubo"],
      existingTags: ["Fleet", "Mubo"],
      tagsByProjectKey: copied.tagsByProjectKey,
      autoRules: [],
    });
    expect(merged.newTag).toBe("New Bundle");
    expect(merged.bundleOrder).toEqual(["New Bundle", "Fleet", "Mubo"]);
    expect(merged.bundleMemberOrders["new bundle"]).toEqual(["humble-search", "humble-tools"]);

    const summaries = sortTagSummariesWithEmptyBundles(
      [{ tag: "Fleet", projectKeys: ["a", "b"], count: 2 }],
      ["Empty View", "Fleet"],
      ["Empty View"],
      { fleet: ["b", "a"] },
    );
    expect(summaries).toEqual([
      { tag: "Empty View", projectKeys: [], count: 0 },
      { tag: "Fleet", projectKeys: ["b", "a"], count: 2 },
    ]);
  });
});
