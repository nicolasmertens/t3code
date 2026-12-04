import { ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  legacyProjectCwdPreferenceKey,
  markThreadUnread,
  markThreadVisited,
  parsePersistedState,
  PERSISTED_STATE_KEY,
  type PersistedUiState,
  persistState,
  reorderProjects,
  resolveProjectExpanded,
  setProjectExpanded,
  setSidebarProjectTagExclusion,
  setSidebarThreadTagFilter,
  toggleSidebarExcludedProjectTag,
  toggleSidebarThreadTagFilter,
  type UiState,
  useUiStateStore,
} from "./uiStateStore";

function makeUiState(overrides: Partial<UiState> = {}): UiState {
  return {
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
    ...overrides,
  };
}

describe("uiStateStore pure functions", () => {
  it("stores server timestamps without moving visit state backwards", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState();
    const visited = markThreadVisited(initialState, threadId, "2026-02-25T12:30:00.700Z");

    expect(visited.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:30:00.700Z");
    expect(markThreadVisited(visited, threadId, "2026-02-25T12:30:00.000Z")).toBe(visited);
    expect(markThreadVisited(visited, threadId, "not-a-date")).toBe(visited);
  });

  it("marks a completed thread unread using the server completion timestamp", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState({
      threadLastVisitedAtById: {
        [threadId]: "2026-02-25T12:35:00.000Z",
      },
    });

    const next = markThreadUnread(initialState, threadId, "2026-02-25T12:30:00.000Z");

    expect(next.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:29:59.999Z");
    expect(markThreadUnread(next, threadId, null)).toBe(next);
  });

  it("resolves project expansion from logical, physical, and legacy preference keys", () => {
    const physicalKey = "environment:/repo/project";
    const legacyKey = legacyProjectCwdPreferenceKey("/repo/project");

    expect(resolveProjectExpanded({ logical: false, [physicalKey]: true }, ["logical"])).toBe(
      false,
    );
    expect(resolveProjectExpanded({ [physicalKey]: false }, ["new-logical", physicalKey])).toBe(
      false,
    );
    expect(resolveProjectExpanded({ [legacyKey]: false }, ["new-logical", legacyKey])).toBe(false);
    expect(resolveProjectExpanded({}, ["new-logical"])).toBe(true);
  });

  it("sets expansion for every stable key belonging to a logical project", () => {
    const initialState = makeUiState();
    const keys = ["logical", "environment-a:/repo", "environment-b:/repo"];

    const next = setProjectExpanded(initialState, keys, false);

    expect(next.projectExpandedById).toEqual({
      logical: false,
      "environment-a:/repo": false,
      "environment-b:/repo": false,
    });
    expect(setProjectExpanded(next, keys, false)).toBe(next);
  });

  it("moves grouped project members together", () => {
    const keyALocal = "env-local:proj-a";
    const keyARemote = "env-remote:proj-a";
    const keyB = "env-local:proj-b";
    const keyC = "env-local:proj-c";
    const currentOrder = [keyALocal, keyARemote, keyB, keyC];

    const next = reorderProjects(makeUiState(), currentOrder, [keyALocal, keyARemote], [keyC]);

    expect(next.projectOrder).toEqual([keyB, keyC, keyALocal, keyARemote]);
  });

  it("sets and toggles sidebarThreadTagFilter case-insensitively with tag normalization", () => {
    const initial = makeUiState();
    const filtered = setSidebarThreadTagFilter(initial, " #MRTNS ");
    expect(filtered.sidebarThreadTagFilter).toBe("MRTNS");
    expect(setSidebarThreadTagFilter(filtered, "MRTNS")).toBe(filtered);

    const toggledOff = toggleSidebarThreadTagFilter(filtered, "mrtns");
    expect(toggledOff.sidebarThreadTagFilter).toBeNull();

    const toggledOn = toggleSidebarThreadTagFilter(toggledOff, "VAT-2026");
    expect(toggledOn.sidebarThreadTagFilter).toBe("VAT-2026");

    const switched = toggleSidebarThreadTagFilter(toggledOn, "ACCOUNTING");
    expect(switched.sidebarThreadTagFilter).toBe("ACCOUNTING");

    expect(setSidebarThreadTagFilter(switched, null).sidebarThreadTagFilter).toBeNull();
    expect(setSidebarThreadTagFilter(initial, "   ").sidebarThreadTagFilter).toBeNull();
    expect(toggleSidebarThreadTagFilter(initial, "   ")).toBe(initial);
  });
});

describe("parsePersistedState", () => {
  it("hydrates raw UI-owned state without server entities", () => {
    const parsed = parsePersistedState({
      projectExpandedById: {
        logical: false,
        invalid: "no" as unknown as boolean,
      },
      projectOrder: ["physical-b", "", "physical-a", "physical-b"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
        invalid: "not-a-date",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    expect(parsed).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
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
      pullRequestMergeMethod: "merge",
    });
  });

  it("keeps a persisted fast-forward merge method", () => {
    expect(
      parsePersistedState({ pullRequestMergeMethod: "fast-forward" }).pullRequestMergeMethod,
    ).toBe("fast-forward");
  });

  it("migrates legacy CWD project preferences into local alias keys", () => {
    const parsed = parsePersistedState({
      collapsedProjectCwds: ["/repo/b"],
      expandedProjectCwds: ["/repo/a"],
      projectOrderCwds: ["/repo/b", "/repo/a"],
    });
    const projectAKey = legacyProjectCwdPreferenceKey("/repo/a");
    const projectBKey = legacyProjectCwdPreferenceKey("/repo/b");

    expect(parsed.projectOrder).toEqual([projectBKey, projectAKey]);
    expect(resolveProjectExpanded(parsed.projectExpandedById, [projectAKey])).toBe(true);
    expect(resolveProjectExpanded(parsed.projectExpandedById, [projectBKey])).toBe(false);
    expect(resolveProjectExpanded(parsed.projectExpandedById, ["unknown"])).toBe(true);
  });
});

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    clear: () => {
      store.clear();
    },
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe("uiStateStore persistence", () => {
  let localStorageStub: Storage;

  beforeEach(() => {
    localStorageStub = createLocalStorageStub();
    vi.stubGlobal("window", { localStorage: localStorageStub });
    vi.stubGlobal("localStorage", localStorageStub);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists raw UI preferences including thread visit markers", () => {
    const state = makeUiState({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    persistState(state);

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState;
    expect(persisted).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      sidebarProjectScopeKey: null,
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
      pullRequestMergeMethod: "merge",
    });
    expect(parsePersistedState(persisted)).toEqual({
      ...state,
    });
  });

  it("persists project tags, auto-rules, and Active only toggle", () => {
    const prev = useUiStateStore.getState();
    try {
      useUiStateStore.setState({
        ...prev,
        projectTagsByKey: {},
        projectTagAutoRules: [],
        projectTagSettingsSyncedAt: null,
        sidebarProjectScopeActiveOnly: false,
      });
      useUiStateStore.getState().setProjectTagSettings({
        tagsByProjectKey: { "env:mubo": ["#Mubo", "mubo", "Prio"] },
        autoRules: [{ tag: "#Mubo", kind: "title_prefix", value: "Mubo" }],
        syncedAt: "2026-11-28T15:00:00.000Z",
      });
      useUiStateStore.getState().setSidebarProjectScopeActiveOnly(true);

      persistState(useUiStateStore.getState());
      const persisted = JSON.parse(
        localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
      ) as PersistedUiState;
      expect(parsePersistedState(persisted)).toMatchObject({
        projectTagsByKey: { "env:mubo": ["Mubo", "Prio"] },
        projectTagAutoRules: [{ tag: "Mubo", kind: "title_prefix", value: "Mubo" }],
        projectTagSettingsSyncedAt: "2026-11-28T15:00:00.000Z",
        sidebarProjectScopeActiveOnly: true,
      });

      useUiStateStore.getState().setProjectTagSettings({
        tagsByProjectKey: { "env:mubo": ["Mubo"] },
        autoRules: [],
        bundleOrder: ["Mubo", "Fleet"],
        bundleStyles: { mubo: { color: "purple", icon: "box" } },
        projectOrder: ["env:other-1", "env:other-2"],
        bundleMemberOrders: { mubo: ["env:mubo"] },
        emptyBundles: ["Temp View"],
      });
      useUiStateStore.getState().setProjectBundleExpanded("Mubo", true);
      persistState(useUiStateStore.getState());
      const persisted2 = JSON.parse(
        localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
      ) as PersistedUiState;
      expect(parsePersistedState(persisted2)).toMatchObject({
        projectBundleOrder: ["Mubo", "Fleet"],
        projectBundleStyles: { mubo: { color: "purple", icon: "box" } },
        projectStandaloneOrder: ["env:other-1", "env:other-2"],
        projectBundleMemberOrders: { mubo: ["env:mubo"] },
        projectEmptyBundles: ["Temp View"],
        projectBundleExpandedByTag: { mubo: true },
      });
    } finally {
      useUiStateStore.setState(prev, true);
    }
  });

  it("restores the sidebar project scope across reloads", () => {
    const keys = ["github.com/pingdotgg/t3code", "github.com/pingdotgg/uploadthing"];
    persistState(makeUiState({ sidebarProjectScopeKeys: keys }));

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState;

    expect(parsePersistedState(persisted).sidebarProjectScopeKeys).toEqual(keys);
  });

  it("keeps a single-project scope readable by older clients", () => {
    persistState(makeUiState({ sidebarProjectScopeKeys: ["github.com/pingdotgg/t3code"] }));

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState;

    expect(persisted.sidebarProjectScopeKey).toBe("github.com/pingdotgg/t3code");
  });

  it("keeps legacy projects omitted from the expanded list collapsed across a save and reload", () => {
    const projectAKey = legacyProjectCwdPreferenceKey("/repo/a");
    const projectBKey = legacyProjectCwdPreferenceKey("/repo/b");
    const migrated = parsePersistedState({ expandedProjectCwds: ["/repo/a"] });
    expect(resolveProjectExpanded(migrated.projectExpandedById, [projectBKey])).toBe(false);

    persistState({ ...migrated, pullRequestMergeMethod: "squash" });
    const reloaded = parsePersistedState(
      JSON.parse(localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}") as PersistedUiState,
    );

    expect(resolveProjectExpanded(reloaded.projectExpandedById, [projectAKey])).toBe(true);
    expect(resolveProjectExpanded(reloaded.projectExpandedById, [projectBKey])).toBe(false);
  });

  it("restores a single-project scope saved before multi-project filtering", () => {
    expect(
      parsePersistedState({ sidebarProjectScopeKey: "github.com/pingdotgg/t3code" })
        .sidebarProjectScopeKeys,
    ).toEqual(["github.com/pingdotgg/t3code"]);
  });

  it("persists and updates shelf project folder expansion state", () => {
    const prev = useUiStateStore.getState();
    try {
      useUiStateStore.setState({ ...prev, sidebarShelfFolderExpandedById: {} });
      useUiStateStore.getState().setShelfFolderExpanded("working:proj-a", false);
      expect(useUiStateStore.getState().sidebarShelfFolderExpandedById).toEqual({
        "working:proj-a": false,
      });

      useUiStateStore.getState().setShelfFoldersExpandedBatch([
        ["working:proj-a", true],
        ["settled:proj-b", false],
      ]);
      expect(useUiStateStore.getState().sidebarShelfFolderExpandedById).toEqual({
        "working:proj-a": true,
        "settled:proj-b": false,
      });

      persistState(useUiStateStore.getState());
      const persisted = JSON.parse(
        localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
      ) as PersistedUiState;
      expect(parsePersistedState(persisted).sidebarShelfFolderExpandedById).toEqual({
        "working:proj-a": true,
        "settled:proj-b": false,
      });

      useUiStateStore.getState().setSidebarQueuePreferencesSyncedAt("2026-11-26T12:00:00.000Z");
      useUiStateStore.getState().setSidebarOldestFirst(true);
      persistState(useUiStateStore.getState());
      const syncedPersisted = JSON.parse(
        localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
      ) as PersistedUiState;
      expect(parsePersistedState(syncedPersisted).sidebarQueuePreferencesSyncedAt).toBe(
        "2026-11-26T12:00:00.000Z",
      );
      expect(parsePersistedState(syncedPersisted).sidebarOldestFirst).toBe(true);
    } finally {
      useUiStateStore.setState(prev, true);
    }
  });

  it("manages and persists sidebarProjectTagExclusion across modes and mutual exclusivity", () => {
    // Pure reducer transitions
    const scoped = makeUiState({ sidebarProjectScopeKeys: ["env:fleet"] });
    const untagged = setSidebarProjectTagExclusion(scoped, { mode: "untagged" });
    expect(untagged.sidebarProjectScopeKeys).toEqual([]);
    expect(untagged.sidebarProjectTagExclusion).toEqual({ mode: "untagged" });
    expect(setSidebarProjectTagExclusion(untagged, { mode: "untagged" })).toBe(untagged);

    // Clearing exclusion preserves sidebarProjectScopeKeys
    expect(setSidebarProjectTagExclusion(scoped, null)).toBe(scoped);
    expect(setSidebarProjectTagExclusion(untagged, null).sidebarProjectTagExclusion).toBeNull();

    // Toggling excluded tags from null -> tags -> add -> remove -> null
    const step1 = toggleSidebarExcludedProjectTag(scoped, " #Fleet ");
    expect(step1.sidebarProjectScopeKeys).toEqual([]);
    expect(step1.sidebarProjectTagExclusion).toEqual({ mode: "tags", tags: ["Fleet"] });

    const step2 = toggleSidebarExcludedProjectTag(step1, "MRTNS");
    expect(step2.sidebarProjectTagExclusion).toEqual({
      mode: "tags",
      tags: ["Fleet", "MRTNS"],
    });

    const step3 = toggleSidebarExcludedProjectTag(step2, "fleet");
    expect(step3.sidebarProjectTagExclusion).toEqual({ mode: "tags", tags: ["MRTNS"] });

    const step4 = toggleSidebarExcludedProjectTag(step3, "mrtns");
    expect(step4.sidebarProjectTagExclusion).toBeNull();
    expect(toggleSidebarExcludedProjectTag(scoped, "   ")).toBe(scoped);

    // Toggling a tag off while in untagged mode excludes all remaining known tags
    const unexcludedFromUntagged = toggleSidebarExcludedProjectTag(untagged, "step48", [
      "Fleet",
      "MRTNS",
      "Mubo",
      "Step48",
    ]);
    expect(unexcludedFromUntagged.sidebarProjectTagExclusion).toEqual({
      mode: "tags",
      tags: ["Fleet", "MRTNS", "Mubo"],
    });
    expect(
      toggleSidebarExcludedProjectTag(untagged, "OnlyTag", ["OnlyTag"]).sidebarProjectTagExclusion,
    ).toBeNull();

    // Persistence roundtrip and legacy/invalid fallback
    expect(parsePersistedState({}).sidebarProjectTagExclusion).toBeNull();
    expect(
      parsePersistedState({ sidebarProjectTagExclusion: "bogus" as unknown as null })
        .sidebarProjectTagExclusion,
    ).toBeNull();
    expect(
      parsePersistedState({ sidebarProjectTagExclusion: { mode: "tags", tags: [] } })
        .sidebarProjectTagExclusion,
    ).toBeNull();
    expect(
      parsePersistedState({
        sidebarProjectScopeKeys: ["env:fleet"],
        sidebarProjectTagExclusion: { mode: "tags", tags: ["#Fleet", "fleet", "MRTNS"] },
      }),
    ).toMatchObject({
      sidebarProjectScopeKeys: [],
      sidebarProjectTagExclusion: { mode: "tags", tags: ["Fleet", "MRTNS"] },
    });

    const prev = useUiStateStore.getState();
    try {
      useUiStateStore.setState({
        ...prev,
        sidebarProjectScopeKeys: ["env:fleet"],
        sidebarProjectTagExclusion: null,
      });
      useUiStateStore.getState().setSidebarProjectTagExclusion({ mode: "untagged" });
      expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([]);
      expect(useUiStateStore.getState().sidebarProjectTagExclusion).toEqual({ mode: "untagged" });

      persistState(useUiStateStore.getState());
      const persisted = JSON.parse(
        localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
      ) as PersistedUiState;
      expect(parsePersistedState(persisted).sidebarProjectTagExclusion).toEqual({
        mode: "untagged",
      });

      // Calling setSidebarProjectScopeKeys([]) while sidebarProjectScopeKeys is already [] must still clear exclusion
      useUiStateStore.getState().setSidebarProjectScopeKeys([]);
      expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([]);
      expect(useUiStateStore.getState().sidebarProjectTagExclusion).toBeNull();
    } finally {
      useUiStateStore.setState(prev, true);
    }
  });
});
