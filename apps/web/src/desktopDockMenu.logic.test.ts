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
  newBlank: "New blank thread",
  newFromClipboard: "New thread from clipboard",
  discussEmails: "Discuss emails",
  attention: { approval: "approval", input: "question", request: "guest" },
};

const projects = [
  { projectKey: "env-1:p-a", title: "MRTNS" },
  { projectKey: "env-1:p-b", title: "Browne" },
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

function rows(menu: ReturnType<typeof buildDockMenu>) {
  return menu.map((entry) => ("label" in entry ? entry.label : entry.kind));
}

describe("buildDockMenu", () => {
  it("lists only threads that need the user, then the three start actions with icons", () => {
    const menu = buildDockMenu({
      threads: [
        thread({ threadId: "t-1", title: "Volkstraat werken", activityAt: 30 }),
        thread({ threadId: "t-2", projectKey: "env-1:p-b", attention: "approval", activityAt: 10 }),
        thread({ threadId: "t-3", activityAt: 20, attention: "input" }),
      ],
      projects,
      labels,
      canStartWithoutProject: true,
    });

    expect(rows(menu)).toEqual([
      "Needs you",
      "MRTNS · Thread t-3 (question)",
      "Browne · Thread t-2 (approval)",
      "separator",
      "New blank thread",
      "New thread from clipboard",
      "Discuss emails",
    ]);
    expect(menu.slice(-3).map((entry) => (entry.kind === "action" ? entry.icon : null))).toEqual([
      "compose",
      "clipboard",
      "mail",
    ]);
  });

  it("shows just the start actions when nothing waits on the user", () => {
    const menu = buildDockMenu({
      threads: [thread({ threadId: "t-1", activityAt: 5 })],
      projects,
      labels,
      canStartWithoutProject: true,
    });
    expect(rows(menu)).toEqual(["New blank thread", "New thread from clipboard", "Discuss emails"]);
  });

  it("leaves out the start actions when no machine can start a thread without a project", () => {
    const menu = buildDockMenu({
      threads: [],
      projects: [],
      labels,
      canStartWithoutProject: false,
    });
    expect(menu).toEqual([]);
  });

  it("caps the waiting list and shortens long labels", () => {
    const menu = buildDockMenu({
      threads: Array.from({ length: 12 }, (_, index) =>
        thread({ threadId: `t-${index}`, title: "x".repeat(200), attention: "approval" }),
      ),
      projects,
      labels,
      canStartWithoutProject: false,
    });
    const threadRows = menu.filter(
      (entry) => entry.kind === "action" && entry.action.startsWith("dock:open-thread:"),
    );
    expect(threadRows).toHaveLength(6);
    for (const row of threadRows) {
      expect("label" in row && row.label.length).toBeLessThanOrEqual(60);
    }
  });
});

describe("parseDockAction", () => {
  it("round-trips thread references, including ids with colons", () => {
    const menu = buildDockMenu({
      threads: [
        thread({ threadId: "thread:with:colons", environmentId: "env/1", attention: "request" }),
      ],
      projects,
      labels,
      canStartWithoutProject: true,
    });
    const open = menu.find((entry) => entry.kind === "action" && entry.label.includes("colons"));
    expect(open?.kind === "action" ? parseDockAction(open.action) : null).toEqual({
      kind: "open-thread",
      environmentId: "env/1",
      threadId: "thread:with:colons",
    });
  });

  it("recognises the fixed actions and ignores anything else", () => {
    expect(parseDockAction(DOCK_ACTION_NEW_BLANK)).toEqual({ kind: "new-blank" });
    expect(parseDockAction(DOCK_ACTION_NEW_FROM_CLIPBOARD)).toEqual({ kind: "new-from-clipboard" });
    expect(parseDockAction(DOCK_ACTION_DISCUSS_EMAILS)).toEqual({ kind: "discuss-emails" });
    expect(parseDockAction("dock:open-thread:only-one")).toBeNull();
    expect(parseDockAction("dock:new-in-project:e:p")).toBeNull();
    expect(parseDockAction("open-settings")).toBeNull();
  });
});
