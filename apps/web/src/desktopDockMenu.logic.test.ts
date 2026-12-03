import { describe, expect, it } from "vite-plus/test";

import {
  buildDockMenu,
  DOCK_ACTION_DISCUSS_EMAILS,
  DOCK_ACTION_NEW_BLANK,
  DOCK_ACTION_NEW_FROM_CLIPBOARD,
  type DockMenuLabels,
  type DockThread,
  parseDockAction,
} from "./desktopDockMenu.logic";

const labels: DockMenuLabels = {
  needsYou: "Needs you",
  recent: "Recent",
  newBlank: "New blank thread",
  newFromClipboard: "New thread from clipboard",
  discussEmails: "Discuss emails",
  newInProject: "New thread in",
  attention: { approval: "approval", input: "question", request: "guest" },
};

const projects = [
  { environmentId: "env-1", projectId: "p-a", projectKey: "env-1:p-a", title: "MRTNS" },
  { environmentId: "env-1", projectId: "p-b", projectKey: "env-1:p-b", title: "Browne" },
  { environmentId: "env-2", projectId: "p-c", projectKey: "env-2:p-c", title: "Archive work" },
];

function thread(overrides: Partial<DockThread> & Pick<DockThread, "threadId">): DockThread {
  return {
    environmentId: "env-1",
    projectKey: "env-1:p-a",
    title: `Thread ${overrides.threadId}`,
    attention: null,
    activityAt: 0,
    ...overrides,
  };
}

describe("buildDockMenu", () => {
  it("puts threads that need the user first, then recent threads, then the start actions", () => {
    const menu = buildDockMenu({
      threads: [
        thread({ threadId: "t-1", title: "Volkstraat werken", activityAt: 30 }),
        thread({ threadId: "t-2", projectKey: "env-1:p-b", attention: "approval", activityAt: 10 }),
        thread({ threadId: "t-3", activityAt: 20, attention: "input" }),
        thread({ threadId: "t-4", projectKey: "env-1:p-b", activityAt: 40 }),
      ],
      projects,
      labels,
      canStartWithoutProject: true,
    });

    expect(menu.map((entry) => ("label" in entry ? entry.label : entry.kind))).toEqual([
      "Needs you",
      "MRTNS · Thread t-3 (question)",
      "Browne · Thread t-2 (approval)",
      "separator",
      "Recent",
      "Browne · Thread t-4",
      "MRTNS · Volkstraat werken",
      "separator",
      "New blank thread",
      "New thread from clipboard",
      "Discuss emails",
      "New thread in",
    ]);
    const submenu = menu.at(-1);
    expect(submenu?.kind === "submenu" ? submenu.entries.map((entry) => entry.label) : []).toEqual([
      "Browne",
      "MRTNS",
      "Archive work",
    ]);
  });

  it("leaves out the no-project actions when no machine can start one", () => {
    const menu = buildDockMenu({
      threads: [],
      projects: [],
      labels,
      canStartWithoutProject: false,
    });
    expect(menu).toEqual([]);
  });

  it("caps the lists and shortens long labels", () => {
    const menu = buildDockMenu({
      threads: Array.from({ length: 12 }, (_, index) =>
        thread({ threadId: `t-${index}`, title: "x".repeat(200), activityAt: index }),
      ),
      projects,
      labels,
      canStartWithoutProject: true,
    });
    const threadRows = menu.filter(
      (entry) => entry.kind === "action" && entry.action.startsWith("dock:open-thread:"),
    );
    expect(threadRows).toHaveLength(5);
    for (const row of threadRows) {
      expect("label" in row && row.label.length).toBeLessThanOrEqual(60);
    }
  });
});

describe("parseDockAction", () => {
  it("round-trips thread and project references, including ids with colons", () => {
    const menu = buildDockMenu({
      threads: [thread({ threadId: "thread:with:colons", environmentId: "env/1" })],
      projects: [projects[0]!],
      labels,
      canStartWithoutProject: true,
    });
    const open = menu.find((entry) => entry.kind === "action" && entry.label.includes("colons"));
    expect(open?.kind === "action" ? parseDockAction(open.action) : null).toEqual({
      kind: "open-thread",
      environmentId: "env/1",
      threadId: "thread:with:colons",
    });
    const submenu = menu.find((entry) => entry.kind === "submenu");
    expect(
      submenu?.kind === "submenu" ? parseDockAction(submenu.entries[0]!.action) : null,
    ).toEqual({ kind: "new-in-project", environmentId: "env-1", projectId: "p-a" });
  });

  it("recognises the fixed actions and ignores anything else", () => {
    expect(parseDockAction(DOCK_ACTION_NEW_BLANK)).toEqual({ kind: "new-blank" });
    expect(parseDockAction(DOCK_ACTION_NEW_FROM_CLIPBOARD)).toEqual({ kind: "new-from-clipboard" });
    expect(parseDockAction(DOCK_ACTION_DISCUSS_EMAILS)).toEqual({ kind: "discuss-emails" });
    expect(parseDockAction("dock:open-thread:only-one")).toBeNull();
    expect(parseDockAction("open-settings")).toBeNull();
  });
});
