import type { DockMenu, DockMenuEntry } from "@t3tools/contracts";

export const DOCK_ACTION_NEW_BLANK = "dock:new-blank";
export const DOCK_ACTION_NEW_FROM_CLIPBOARD = "dock:new-from-clipboard";
export const DOCK_ACTION_DISCUSS_EMAILS = "dock:discuss-emails";
const OPEN_THREAD_PREFIX = "dock:open-thread:";
const NEW_IN_PROJECT_PREFIX = "dock:new-in-project:";

const MAX_NEEDS_YOU = 6;
const MAX_RECENT = 5;
const MAX_PROJECTS = 12;
const MAX_LABEL = 60;

export type DockThreadAttention = "approval" | "input" | "request";

export interface DockThread {
  readonly environmentId: string;
  readonly threadId: string;
  readonly projectKey: string;
  readonly title: string;
  readonly attention: DockThreadAttention | null;
  /** Epoch millis of the last activity the user would recognize. */
  readonly activityAt: number;
}

export interface DockProject {
  readonly environmentId: string;
  readonly projectId: string;
  readonly projectKey: string;
  readonly title: string;
}

export interface DockMenuLabels {
  readonly needsYou: string;
  readonly recent: string;
  readonly newBlank: string;
  readonly newFromClipboard: string;
  readonly discussEmails: string;
  readonly newInProject: string;
  readonly attention: Record<DockThreadAttention, string>;
}

export type DockAction =
  | { readonly kind: "new-blank" }
  | { readonly kind: "new-from-clipboard" }
  | { readonly kind: "discuss-emails" }
  | { readonly kind: "open-thread"; readonly environmentId: string; readonly threadId: string }
  | { readonly kind: "new-in-project"; readonly environmentId: string; readonly projectId: string };

function truncate(text: string, max = MAX_LABEL): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= max ? collapsed : `${collapsed.slice(0, max - 1).trimEnd()}…`;
}

function encodeRef(first: string, second: string): string {
  return `${encodeURIComponent(first)}:${encodeURIComponent(second)}`;
}

function decodeRef(rest: string): readonly [string, string] | null {
  const parts = rest.split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    return [decodeURIComponent(parts[0]), decodeURIComponent(parts[1])];
  } catch {
    return null;
  }
}

export function parseDockAction(action: string): DockAction | null {
  if (action === DOCK_ACTION_NEW_BLANK) return { kind: "new-blank" };
  if (action === DOCK_ACTION_NEW_FROM_CLIPBOARD) return { kind: "new-from-clipboard" };
  if (action === DOCK_ACTION_DISCUSS_EMAILS) return { kind: "discuss-emails" };
  if (action.startsWith(OPEN_THREAD_PREFIX)) {
    const ref = decodeRef(action.slice(OPEN_THREAD_PREFIX.length));
    return ref ? { kind: "open-thread", environmentId: ref[0], threadId: ref[1] } : null;
  }
  if (action.startsWith(NEW_IN_PROJECT_PREFIX)) {
    const ref = decodeRef(action.slice(NEW_IN_PROJECT_PREFIX.length));
    return ref ? { kind: "new-in-project", environmentId: ref[0], projectId: ref[1] } : null;
  }
  return null;
}

/**
 * The dock menu: what needs the user first, then recent threads, then ways to start one.
 * Projects are ordered by their latest thread activity so the busy ones come first.
 */
export function buildDockMenu(input: {
  readonly threads: ReadonlyArray<DockThread>;
  readonly projects: ReadonlyArray<DockProject>;
  readonly labels: DockMenuLabels;
  readonly canStartWithoutProject: boolean;
}): DockMenu {
  const { labels } = input;
  const projectTitle = new Map(
    input.projects.map((project) => [project.projectKey, project.title]),
  );
  const byActivity = input.threads.toSorted((left, right) => right.activityAt - left.activityAt);
  const threadLabel = (thread: DockThread, suffix?: string) => {
    const title = thread.title.trim() || "…";
    const project = projectTitle.get(thread.projectKey);
    const base = project ? `${truncate(project, 24)} · ${title}` : title;
    return truncate(suffix ? `${base} (${suffix})` : base);
  };
  const openThread = (thread: DockThread, label: string): DockMenuEntry => ({
    kind: "action",
    label,
    action: `${OPEN_THREAD_PREFIX}${encodeRef(thread.environmentId, thread.threadId)}`,
  });

  const menu: DockMenuEntry[] = [];
  const needsYou = byActivity.filter((thread) => thread.attention !== null).slice(0, MAX_NEEDS_YOU);
  if (needsYou.length > 0) {
    menu.push({ kind: "header", label: labels.needsYou });
    for (const thread of needsYou) {
      menu.push(openThread(thread, threadLabel(thread, labels.attention[thread.attention!])));
    }
  }
  const recent = byActivity.filter((thread) => thread.attention === null).slice(0, MAX_RECENT);
  if (recent.length > 0) {
    if (menu.length > 0) menu.push({ kind: "separator" });
    menu.push({ kind: "header", label: labels.recent });
    for (const thread of recent) menu.push(openThread(thread, threadLabel(thread)));
  }

  if (menu.length > 0) menu.push({ kind: "separator" });
  if (input.canStartWithoutProject) {
    menu.push({ kind: "action", label: labels.newBlank, action: DOCK_ACTION_NEW_BLANK });
    menu.push({
      kind: "action",
      label: labels.newFromClipboard,
      action: DOCK_ACTION_NEW_FROM_CLIPBOARD,
    });
    menu.push({ kind: "action", label: labels.discussEmails, action: DOCK_ACTION_DISCUSS_EMAILS });
  }

  const lastActivity = new Map<string, number>();
  for (const thread of byActivity) {
    if (!lastActivity.has(thread.projectKey))
      lastActivity.set(thread.projectKey, thread.activityAt);
  }
  const projects = input.projects
    .toSorted(
      (left, right) =>
        (lastActivity.get(right.projectKey) ?? 0) - (lastActivity.get(left.projectKey) ?? 0) ||
        left.title.localeCompare(right.title),
    )
    .slice(0, MAX_PROJECTS);
  if (projects.length > 0) {
    menu.push({
      kind: "submenu",
      label: labels.newInProject,
      entries: projects.map((project) => ({
        label: truncate(project.title),
        action: `${NEW_IN_PROJECT_PREFIX}${encodeRef(project.environmentId, project.projectId)}`,
      })),
    });
  }
  return menu;
}
