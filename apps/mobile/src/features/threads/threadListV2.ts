import { msg } from "gt-react-native";
import {
  canSnooze,
  effectiveSnoozed,
  effectiveWaitingOn,
  hasQueuedTurnStart,
  pickSnoozePreset,
  QUEUED_TURN_START_GRACE_MS,
  resolveSnoozePresets,
  snoozeWakeLabel,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenRunFailure,
  type SnoozePreset,
} from "@t3tools/client-runtime/state/thread-settled";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  buildScratchProjectKeySet,
  computeSidebarGroupRollupWith,
  countTriageBucketsWith,
  deriveSidebarThreadTriage,
  filterThreadsByTriageWith,
  groupShelfThreadsByProject,
  groupThreadsByStatusWith,
  isSidebarGroupDoneOnlyWith,
  sidebarShelfFolderStateKey,
  sortProjectFoldersByUrgencyWith,
  type SidebarGroupRollup,
  type SidebarShelfKey,
  type SidebarStatusBucketKey,
  type SidebarThreadTriage,
  type SidebarTriageFilter,
} from "@t3tools/client-runtime/state/sidebar-grouping";
import { resolveThreadProviderStack } from "@t3tools/client-runtime/state/models";
import {
  threadSearchMatchKey,
  threadSearchSubject,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery, rankSearchItems, scoreThreadSearch } from "@t3tools/shared/paletteSearch";
import {
  createInboxReturnTracker,
  isThreadWorking,
  sortInboxThreadsByReturn,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  sortActiveThreadsByOrderKey,
  resolveSettledThreadTimestamp,
  resolveThreadActivityTimestamp,
  sortPinnedThreadsByOrderKey,
  sortSettledThreads,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  isListedThreadLineage,
  type EnvironmentId,
  type ProjectId,
  type ScopedProjectRef,
  type SidebarQueueGroupMode,
} from "@t3tools/contracts";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import type { MenuAction } from "@react-native-menu/menu";

import type { ThreadListProvider } from "../../state/thread-list-environments";
import type { ThreadMoveAvailability } from "./threadOrder";

import { relativeTime } from "../../lib/time";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { m, type MessageResolver } from "../../i18n/messages";

import {
  applyPendingThreadOrder,
  reconcilePendingThreadOrder,
  type PendingThreadOrder,
} from "./threadOrder";

export const threadListInboxReturns = createInboxReturnTracker();

export function resolveThreadListV2ProviderDrivers(
  thread: Pick<EnvironmentThreadShell, "providerInstanceHistory" | "modelSelection" | "runtime">,
  providers: ReadonlyArray<ThreadListProvider> | undefined,
): ReadonlyArray<string> {
  if (providers === undefined) return [];
  const stack = resolveThreadProviderStack(thread);
  const drivers = stack.flatMap((instanceId) => {
    const driver = providers.find((provider) => provider.instanceId === instanceId)?.driver;
    return driver === undefined ? [] : [driver];
  });
  const currentDriver = providers.find(
    (provider) => provider.instanceId === stack[stack.length - 1],
  )?.driver;
  return currentDriver === undefined ? [] : drivers;
}

export type ThreadListV2Status =
  | "approval"
  | "input"
  | "request"
  | "working"
  | "waiting"
  | "failed"
  | "limited"
  | "ready";
export type ThreadListV2SwipeAction =
  | "archive"
  | "settle"
  | "unsettle"
  | "snooze"
  | "unsnooze"
  | "clear-waiting-on";

/**
 * Presets for a row's snooze menu, read at the list's minute instead of the
 * clock: the compiler keys a row's memo on its inputs, so a clock read inside
 * it would keep the times from the row's first render.
 */
export function resolveThreadListV2SnoozePresets(
  input: {
    readonly secondary: "snooze" | null;
    readonly now: string;
    readonly presets: ReadonlyArray<SnoozePresetSetting> | undefined;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<SnoozePreset> {
  return input.secondary === "snooze"
    ? resolveSnoozePresets(new Date(input.now), presetOptions(input.presets), resolve)
    : [];
}

function presetOptions(presets: ReadonlyArray<SnoozePresetSetting> | undefined) {
  return presets ? { presets } : {};
}

export function resolveThreadListV2SnoozeMenuSelection(input: {
  readonly event: string;
  readonly displayedPresets: ReadonlyArray<SnoozePreset>;
  readonly now: Date;
  readonly presets: ReadonlyArray<SnoozePresetSetting> | undefined;
}):
  | { readonly _tag: "selected"; readonly preset: SnoozePreset }
  | { readonly _tag: "expired" }
  | { readonly _tag: "not-snooze" } {
  if (!input.event.startsWith("snooze:")) return { _tag: "not-snooze" };
  const preset = pickSnoozePreset({
    shown: input.displayedPresets,
    id: input.event.slice("snooze:".length),
    now: input.now,
    ...presetOptions(input.presets),
    resolve: m,
  });
  return preset ? { _tag: "selected", preset } : { _tag: "expired" };
}

export function resolveThreadListV2SwipeActions(input: {
  readonly variant: "card" | "slim";
  readonly settlementSupported: boolean;
  readonly snoozeSupported: boolean;
  readonly snoozable: boolean;
  readonly snoozed?: boolean;
  readonly waitingOn?: boolean;
}): {
  readonly primary: Exclude<ThreadListV2SwipeAction, "snooze">;
  readonly secondary: "snooze" | null;
} {
  if (input.snoozed === true) {
    return { primary: "unsnooze", secondary: null };
  }
  if (input.waitingOn === true) {
    return { primary: "clear-waiting-on", secondary: null };
  }
  const primary = input.settlementSupported
    ? input.variant === "slim"
      ? "unsettle"
      : "settle"
    : "archive";
  return {
    primary,
    secondary: input.snoozeSupported && input.snoozable ? "snooze" : null,
  };
}

// Nested keeps iOS menus short: UIKit scrolls a taller menu, and that scroll
// cancels press-drag-release selection.
export function layoutThreadListV2RowMenuActions(
  input: {
    readonly nested: boolean;
    readonly direct: readonly MenuAction[];
    readonly reorder: readonly MenuAction[];
    readonly pin: readonly MenuAction[];
    readonly secondary: readonly MenuAction[];
  },
  resolve: MessageResolver = m,
): MenuAction[] {
  if (!input.nested) {
    return [...input.direct, ...input.reorder, ...input.pin, ...input.secondary];
  }
  return [
    ...input.direct,
    ...input.pin,
    {
      id: "more",
      title: resolve(msg("More", { $context: "menu that holds more thread actions" })),
      image: "ellipsis.circle",
      subactions: [
        ...(input.reorder.length > 1
          ? [
              {
                id: "arrange-menu",
                title: resolve(msg("Arrange", { $context: "submenu for reordering threads" })),
                image: "arrow.up.arrow.down",
                subactions: [...input.reorder],
              },
            ]
          : input.reorder),
        ...input.secondary,
      ],
    },
  ];
}

export function resolveThreadListV2SnoozeGateExpiryMs(
  thread: Pick<
    EnvironmentThreadShell,
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingSubagentRequest"
    | "latestRun"
    | "latestUserMessageAt"
    | "runtime"
  >,
  options: { readonly now: string },
): number | null {
  if (thread.hasPendingApprovals) return null;
  if (thread.pendingSubagentRequest != null) return null;
  if (!hasQueuedTurnStart(thread, options)) return null;
  const messageAtMs = Date.parse(thread.latestUserMessageAt ?? "");
  if (Number.isNaN(messageAtMs)) return null;
  return messageAtMs + QUEUED_TURN_START_GRACE_MS;
}

/** The earliest `snoozedUntil` strictly after `nowMs`, in epoch ms. */
export function nextSnoozeWakeAfter(
  threads: ReadonlyArray<{ readonly snoozedUntil?: string | null }>,
  nowMs: number,
): number | null {
  let next: number | null = null;
  for (const thread of threads) {
    if (thread.snoozedUntil == null) continue;
    const wakeAtMs = Date.parse(thread.snoozedUntil);
    if (wakeAtMs > nowMs && (next === null || wakeAtMs < next)) next = wakeAtMs;
  }
  return next;
}

// Outside search, the clock only changes list membership/order at snooze deadlines.
export function threadListV2LayoutTime(input: {
  readonly threads: ReadonlyArray<{ readonly snoozedUntil?: string | null }>;
  readonly now: string;
  readonly searchQuery: string;
}) {
  if (input.searchQuery !== "") return input.now;
  const nowMs = Date.parse(input.now);
  if (!Number.isFinite(nowMs)) return input.now;
  let previousWakeAt: number | undefined;
  let nextWakeAt: number | undefined;
  for (const thread of input.threads) {
    if (thread.snoozedUntil == null) continue;
    const wakeAt = Date.parse(thread.snoozedUntil);
    if (!Number.isFinite(wakeAt)) continue;
    if (wakeAt <= nowMs) previousWakeAt = Math.max(previousWakeAt ?? wakeAt, wakeAt);
    else nextWakeAt = Math.min(nextWakeAt ?? wakeAt, wakeAt);
  }
  return new Date(previousWakeAt ?? (nextWakeAt === undefined ? 0 : nextWakeAt - 1)).toISOString();
}

export const THREAD_LIST_V2_SETTLED_INITIAL_COUNT = 10;
export const THREAD_LIST_V2_SETTLED_PAGE_COUNT = 25;

export function threadHasUnseenCompletion(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "lastVisitedAt">,
): boolean {
  const completedAt = thread.latestRun?.completedAt;
  if (!completedAt) return false;
  const status = thread.latestRun?.status;
  if (status === "interrupted" || status === "cancelled") return false;
  const completedAtMs = Date.parse(completedAt);
  if (Number.isNaN(completedAtMs)) return false;
  if (!thread.lastVisitedAt) return false;
  const lastVisitedAtMs = Date.parse(thread.lastVisitedAt);
  if (Number.isNaN(lastVisitedAtMs)) return true;
  return completedAtMs > lastVisitedAtMs;
}

export function resolveThreadListV2WokeAt(
  thread: EnvironmentThreadShell,
  options: { readonly now: string },
): string | null {
  // Older servers cannot persist an acknowledgement.
  if (thread.lastVisitedAt === undefined || thread.settledOverride === "settled") return null;
  const wokeAt = threadWokeAt(thread, options);
  const wokeAtMs = Date.parse(wokeAt ?? "");
  const lastVisitedAtMs = Date.parse(thread.lastVisitedAt ?? "");
  return !Number.isNaN(wokeAtMs) && (Number.isNaN(lastVisitedAtMs) || lastVisitedAtMs < wokeAtMs)
    ? wokeAt
    : null;
}

export function resolveThreadListV2Status(
  thread: Pick<
    EnvironmentThreadShell,
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingSubagentRequest"
    | "pendingGuestMessageCount"
    | "runtime"
    | "blockedOnThreadWait"
  >,
): ThreadListV2Status {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return "approval";
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return "input";
  }
  // A guest is waiting on the owner; the agent's own requests come first.
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return "request";
  }
  if (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true) {
    return "waiting";
  }
  if (
    thread.runtime !== null &&
    ["preparing", "queued", "starting", "running", "waiting"].includes(thread.runtime.status)
  ) {
    return "working";
  }
  if (thread.runtime?.status === "idle") {
    return "waiting";
  }
  if (thread.runtime?.status === "failed") {
    return thread.runtime.lastErrorClass === "usage_limit" ? "limited" : "failed";
  }
  return "ready";
}

export function threadListV2RowAccessibilityLabel(
  input: {
    readonly title: string;
    readonly variant: "card" | "slim";
    readonly woke: boolean;
    readonly statusLabel: string | undefined;
    readonly timeLabel: string;
    readonly snoozeWakeLabel: string | undefined;
    readonly providerNameLabel: string | null;
    readonly hasQueuedMessages: boolean;
    readonly regeneratingTitle: boolean;
  },
  resolve: MessageResolver = m,
): string {
  // Mirrors the row's meta line: a card shows Woke, else its status, else the time.
  const meta =
    input.variant === "slim"
      ? (input.snoozeWakeLabel ?? input.timeLabel)
      : input.woke
        ? resolve(msg("Woke", { $context: "thread came back from snooze" }))
        : (input.statusLabel ?? input.timeLabel);
  return [
    input.title,
    meta,
    input.providerNameLabel,
    input.hasQueuedMessages ? resolve(msg("messages queued to send")) : null,
    input.regeneratingTitle ? resolve(msg("regenerating title")) : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
}

/** Row status: a failure the user has already opened settles to ready, like Done. */
export function resolveThreadListV2RowStatus(
  thread: Parameters<typeof resolveThreadListV2Status>[0] &
    Pick<EnvironmentThreadShell, "latestRun" | "lastVisitedAt">,
): ThreadListV2Status {
  const status = resolveThreadListV2Status(thread);
  // A runtime failure without a failed run has nothing to date it, so it stays.
  if (status !== "failed" || thread.latestRun?.status !== "failed") return status;
  return hasUnseenRunFailure(thread) ? status : "ready";
}

export function classifyThreadListV2Triage(
  thread: EnvironmentThreadShell,
  now: string,
  wokeAt?: string | null,
): SidebarThreadTriage {
  const resolvedWokeAt = wokeAt !== undefined ? wokeAt : resolveThreadListV2WokeAt(thread, { now });
  return deriveSidebarThreadTriage({
    status: resolveThreadListV2RowStatus(thread),
    isWoke: resolvedWokeAt !== null,
    hasUnseenCompletion: threadHasUnseenCompletion(thread),
  });
}

function parseTimestampMs(isoDate: string): number {
  const parsed = Date.parse(isoDate);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function sortThreadsForListV2<
  T extends {
    readonly id: string;
    readonly createdAt: string;
    readonly unsettledAt?: string | null | undefined;
    readonly activeOrderKey?: string | null | undefined;
    readonly environmentId?: string | undefined;
  },
>(threads: readonly T[]): T[] {
  return sortActiveThreadsByOrderKey(threads);
}

export function getThreadListV2OrderedSection(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly section: "pinned" | "active";
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly now: string;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly waitingOnEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
}): EnvironmentThreadShell[] {
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const threads = input.threads.filter((thread) => {
    if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) return false;
    if (
      (input.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
      thread.settledOverride === "settled" &&
      queuedThreadKeys?.has(`${thread.environmentId}:${thread.id}`) !== true
    ) {
      return false;
    }
    if (
      (input.snoozeEnvironmentIds?.has(thread.environmentId) ?? true) &&
      effectiveSnoozed(thread, { now: input.now })
    ) {
      return false;
    }
    if (
      (input.waitingOnEnvironmentIds?.has(thread.environmentId) ?? true) &&
      effectiveWaitingOn(thread)
    ) {
      return false;
    }
    return (thread.pinnedAt != null) === (input.section === "pinned");
  });
  const ordered =
    input.section === "pinned"
      ? sortPinnedThreadsByOrderKey(threads)
      : sortActiveThreadsByOrderKey(threads);
  const pending =
    input.pendingOrder?.section === input.section
      ? reconcilePendingThreadOrder(input.pendingOrder, ordered)
      : null;
  return applyPendingThreadOrder(ordered, input.section, pending);
}

export interface ThreadListV2Item {
  readonly thread: EnvironmentThreadShell;
  readonly variant: "card" | "slim";
  readonly snoozed: boolean;
  readonly waitingOn?: boolean;
  readonly pinned: boolean;
  readonly wokeAt: string | null;
  readonly isLast: boolean;
}

export interface ThreadListV2Layout {
  readonly items: ThreadListV2Item[];
  readonly hiddenSettledCount: number;
  /** The settled rows the shelf may list, before its visible limit. */
  readonly listedSettledThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly workingCount: number;
  readonly workingShelfHeaderIndex: number | null;
  readonly waitingOnCount: number;
  readonly waitingOnShelfHeaderIndex: number | null;
  readonly snoozedCount: number;
  readonly snoozedShelfHeaderIndex: number | null;
  readonly settledCount: number;
  readonly settledShelfHeaderIndex: number | null;
  /** Arm a timeout here to repartition at snooze expiry rather than the next minute tick. */
  readonly nextSnoozeWakeAt: string | null;
  /** Threads listed only because their messages match the search. */
  readonly contentOnlyThreadKeys: ReadonlySet<string>;
}

export interface ThreadListV2ProjectFolderScope {
  readonly key: string;
  readonly title: string;
  readonly representative: EnvironmentProject;
  readonly projectRefs: ReadonlyArray<ScopedProjectRef>;
  readonly isScratch: boolean;
  readonly pinned: boolean;
  readonly archived: boolean;
}

export interface ThreadListV2ThreadListItem {
  readonly type: "v2-thread";
  readonly key: string;
  readonly item: ThreadListV2Item;
  readonly snoozeWakeLabelText: string | undefined;
  readonly timeLabel: string;
  readonly snoozePresetMinute: string | undefined;
  readonly showTrailingDivider: boolean;
  /** Include queued state in item equality; outbox writes do not update thread shells. */
  readonly hasQueuedMessages: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly hideProjectIcon?: boolean;
  readonly compactRow?: boolean;
  readonly indentedInFolder?: boolean;
}

export interface ThreadListV2PinnedStripListItem {
  readonly type: "v2-pinned-strip";
  readonly key: "v2:pinned-strip";
  readonly entries: ReadonlyArray<ThreadListV2ThreadListItem>;
  readonly count: number;
}

export interface ThreadListV2ProjectFolderListItem {
  readonly type: "v2-project-folder";
  readonly key: string;
  readonly projectKey: string;
  readonly title: string;
  readonly representative: EnvironmentProject;
  readonly isScratch: boolean;
  readonly collapsed: boolean;
  readonly doneOnly: boolean;
  readonly totalCount: number;
  readonly rollup: SidebarGroupRollup;
  readonly canOrganize: boolean;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
}

export interface ThreadListV2StatusGroupListItem {
  readonly type: "v2-status-group";
  readonly key: string;
  readonly bucketKey: SidebarStatusBucketKey;
  readonly collapsed: boolean;
  readonly doneOnly: boolean;
  readonly totalCount: number;
  readonly rollup: SidebarGroupRollup;
}

export interface ThreadListV2ShelfProjectFolderListItem {
  readonly type: "v2-shelf-project-folder";
  readonly key: string;
  readonly shelf: SidebarShelfKey;
  readonly projectKey: string;
  readonly stateKey: string;
  readonly title: string;
  readonly representative: EnvironmentProject;
  readonly isScratch: boolean;
  readonly collapsed: boolean;
  readonly totalCount: number;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
}

export interface ThreadListV2TriageEmptyListItem {
  readonly type: "v2-triage-empty";
  readonly key: "v2:triage-empty";
  readonly filter: Exclude<SidebarTriageFilter, "all">;
}

export interface ThreadListV2PendingListItem {
  readonly type: "v2-pending";
  readonly key: string;
  readonly pendingTask: PendingNewTask;
  readonly showPendingDivider: boolean;
  readonly showTrailingDivider: boolean;
}

export interface ThreadListV2WorkingShelfListItem {
  readonly type: "v2-working-shelf";
  readonly key: "v2-working-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface ThreadListV2WaitingOnShelfListItem {
  readonly type: "v2-waiting-on-shelf";
  readonly key: "v2-waiting-on-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface ThreadListV2SnoozedShelfListItem {
  readonly type: "v2-snoozed-shelf";
  readonly key: "v2-snoozed-shelf";
  readonly count: number;
  readonly expanded: boolean;
  /** Include disabled state in item equality; recycled cells ignore render-closure updates. */
  readonly disabled: boolean;
}

export interface ThreadListV2SettledShelfListItem {
  readonly type: "v2-settled-shelf";
  readonly key: "v2-settled-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export type ThreadListV2ListItem =
  | ThreadListV2ThreadListItem
  | ThreadListV2PinnedStripListItem
  | ThreadListV2ProjectFolderListItem
  | ThreadListV2StatusGroupListItem
  | ThreadListV2ShelfProjectFolderListItem
  | ThreadListV2TriageEmptyListItem
  | ThreadListV2PendingListItem
  | ThreadListV2WorkingShelfListItem
  | ThreadListV2WaitingOnShelfListItem
  | ThreadListV2SnoozedShelfListItem
  | ThreadListV2SettledShelfListItem;

export function isThreadListV2ListItem(value: {
  readonly type: string;
}): value is ThreadListV2ListItem {
  return (
    value.type === "v2-thread" ||
    value.type === "v2-pinned-strip" ||
    value.type === "v2-project-folder" ||
    value.type === "v2-status-group" ||
    value.type === "v2-shelf-project-folder" ||
    value.type === "v2-triage-empty" ||
    value.type === "v2-pending" ||
    value.type === "v2-working-shelf" ||
    value.type === "v2-waiting-on-shelf" ||
    value.type === "v2-snoozed-shelf" ||
    value.type === "v2-settled-shelf"
  );
}

function threadsEqual(
  left: ReadonlyArray<EnvironmentThreadShell>,
  right: ReadonlyArray<EnvironmentThreadShell>,
): boolean {
  return left.length === right.length && left.every((thread, index) => thread === right[index]);
}

function rollupsEqual(left: SidebarGroupRollup, right: SidebarGroupRollup): boolean {
  return (
    left.attention === right.attention &&
    left.failed === right.failed &&
    left.working === right.working &&
    left.done === right.done
  );
}

/** Compare rebuilt items by content so minute ticks and partition runs do not re-render every mounted row. */
export function threadListV2ListItemsAreEqual(
  previous: ThreadListV2ListItem,
  item: ThreadListV2ListItem,
): boolean {
  switch (item.type) {
    case "v2-thread":
      return (
        previous.type === "v2-thread" &&
        previous.key === item.key &&
        previous.item.thread === item.item.thread &&
        previous.item.variant === item.item.variant &&
        previous.item.snoozed === item.item.snoozed &&
        Boolean(previous.item.waitingOn) === Boolean(item.item.waitingOn) &&
        previous.item.pinned === item.item.pinned &&
        previous.item.wokeAt === item.item.wokeAt &&
        previous.snoozeWakeLabelText === item.snoozeWakeLabelText &&
        previous.timeLabel === item.timeLabel &&
        previous.snoozePresetMinute === item.snoozePresetMinute &&
        previous.showTrailingDivider === item.showTrailingDivider &&
        previous.hasQueuedMessages === item.hasQueuedMessages &&
        previous.canMoveUp === item.canMoveUp &&
        previous.canMoveDown === item.canMoveDown &&
        Boolean(previous.hideProjectIcon) === Boolean(item.hideProjectIcon) &&
        Boolean(previous.compactRow) === Boolean(item.compactRow) &&
        Boolean(previous.indentedInFolder) === Boolean(item.indentedInFolder)
      );
    case "v2-pinned-strip":
      return (
        previous.type === "v2-pinned-strip" &&
        previous.count === item.count &&
        previous.entries.length === item.entries.length &&
        item.entries.every((entry, index) => {
          const prevEntry = previous.entries[index];
          return prevEntry !== undefined && threadListV2ListItemsAreEqual(prevEntry, entry);
        })
      );
    case "v2-project-folder":
      return (
        previous.type === "v2-project-folder" &&
        previous.key === item.key &&
        previous.projectKey === item.projectKey &&
        previous.title === item.title &&
        previous.representative === item.representative &&
        previous.isScratch === item.isScratch &&
        previous.collapsed === item.collapsed &&
        previous.doneOnly === item.doneOnly &&
        previous.totalCount === item.totalCount &&
        previous.canOrganize === item.canOrganize &&
        rollupsEqual(previous.rollup, item.rollup) &&
        threadsEqual(previous.threads, item.threads)
      );
    case "v2-status-group":
      return (
        previous.type === "v2-status-group" &&
        previous.key === item.key &&
        previous.bucketKey === item.bucketKey &&
        previous.collapsed === item.collapsed &&
        previous.doneOnly === item.doneOnly &&
        previous.totalCount === item.totalCount &&
        rollupsEqual(previous.rollup, item.rollup)
      );
    case "v2-shelf-project-folder":
      return (
        previous.type === "v2-shelf-project-folder" &&
        previous.key === item.key &&
        previous.shelf === item.shelf &&
        previous.projectKey === item.projectKey &&
        previous.stateKey === item.stateKey &&
        previous.title === item.title &&
        previous.representative === item.representative &&
        previous.isScratch === item.isScratch &&
        previous.collapsed === item.collapsed &&
        previous.totalCount === item.totalCount &&
        threadsEqual(previous.threads, item.threads)
      );
    case "v2-triage-empty":
      return previous.type === "v2-triage-empty" && previous.filter === item.filter;
    case "v2-pending":
      return (
        previous.type === "v2-pending" &&
        previous.key === item.key &&
        previous.pendingTask === item.pendingTask &&
        previous.showPendingDivider === item.showPendingDivider &&
        previous.showTrailingDivider === item.showTrailingDivider
      );
    case "v2-working-shelf":
      return (
        previous.type === "v2-working-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "v2-waiting-on-shelf":
      return (
        previous.type === "v2-waiting-on-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "v2-snoozed-shelf":
      return (
        previous.type === "v2-snoozed-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "v2-settled-shelf":
      return (
        previous.type === "v2-settled-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
  }
}

function resolveThreadListV2ItemTimeLabel(
  item: ThreadListV2Item,
  showSnoozeWakeLabel: boolean,
  resolve: MessageResolver,
): string {
  const { thread, variant, snoozed, waitingOn } = item;
  if (showSnoozeWakeLabel) return "";
  if (
    variant === "card" &&
    (resolveThreadListV2RowStatus(thread) !== "ready" ||
      item.wokeAt !== null ||
      threadHasUnseenCompletion(thread))
  )
    return "";
  const waitingOnTimestamp = variant === "slim" && waitingOn ? (thread.waitingOnAt ?? null) : null;
  const settledTimestamp =
    variant === "slim" && !snoozed && !waitingOn ? resolveSettledThreadTimestamp(thread) : null;
  return relativeTime(
    waitingOnTimestamp ??
      settledTimestamp ??
      resolveThreadActivityTimestamp(thread) ??
      thread.createdAt,
    undefined,
    resolve,
  );
}

export interface ThreadListV2GroupingSummary {
  readonly triageCounts: {
    readonly all: number;
    readonly attention: number;
    readonly done: number;
    readonly noProject: number;
  };
  readonly projectFolderSummary: ReadonlyArray<{
    readonly projectKey: string;
    readonly doneOnly: boolean;
  }>;
  readonly statusGroupSummary: ReadonlyArray<{
    readonly bucketKey: SidebarStatusBucketKey;
    readonly doneOnly: boolean;
  }>;
  readonly shelfFolderKeys: ReadonlyArray<string>;
  readonly noProjectActiveThreads: ReadonlyArray<EnvironmentThreadShell>;
}

export interface BuildThreadListV2ListItemsInput {
  readonly items: ReadonlyArray<ThreadListV2Item>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly workingCount?: number;
  readonly workingShelfExpanded?: boolean;
  readonly workingShelfHeaderIndex?: number | null;
  readonly waitingOnCount?: number;
  readonly waitingOnShelfExpanded?: boolean;
  readonly waitingOnShelfHeaderIndex?: number | null;
  readonly snoozedCount?: number;
  readonly snoozedShelfExpanded?: boolean;
  readonly snoozedShelfHeaderIndex?: number | null;
  readonly settledCount?: number;
  readonly settledShelfExpanded?: boolean;
  readonly settledShelfHeaderIndex?: number | null;
  readonly snoozeLabelNow?: string;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  readonly moveAvailability?: ReadonlyMap<string, ThreadMoveAvailability>;
  readonly shelfPreferencesLoading?: boolean;
  readonly groupMode?: SidebarQueueGroupMode;
  readonly urgencyOrder?: boolean;
  readonly autoCollapseDone?: boolean;
  readonly multilineRows?: boolean;
  readonly triageFilter?: SidebarTriageFilter;
  readonly projectScopes?: ReadonlyArray<ThreadListV2ProjectFolderScope>;
  readonly collapsedProjectGroups?: ReadonlySet<string>;
  readonly collapsedStatusGroups?: ReadonlySet<string>;
  readonly collapsedShelfProjectGroups?: ReadonlySet<string>;
  readonly autoCollapseOpenedKeys?: ReadonlySet<string>;
  readonly canOrganizeNoProject?: boolean;
  readonly searchActive?: boolean;
  readonly resolve?: MessageResolver;
}

type ShelfEntryWrapper = {
  readonly entry: ThreadListV2ThreadListItem;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
};

function appendShelfProjectEntries(input: {
  readonly shelf: SidebarShelfKey;
  readonly shelfEntries: ReadonlyArray<ThreadListV2ThreadListItem>;
  readonly shelfExpanded: boolean;
  readonly groupMode: SidebarQueueGroupMode;
  readonly projectScopes: ReadonlyArray<ThreadListV2ProjectFolderScope>;
  readonly collapsedShelfProjectGroups: ReadonlySet<string>;
  readonly compactRow: boolean;
  readonly searchActive: boolean;
  readonly result: ThreadListV2ListItem[];
  readonly shelfFolderKeys: string[];
}) {
  if (input.shelfEntries.length === 0) return;
  if (
    !input.shelfExpanded ||
    input.searchActive ||
    input.groupMode !== "project" ||
    input.projectScopes.length === 0
  ) {
    for (const entry of input.shelfEntries) {
      input.result.push(input.compactRow ? { ...entry, compactRow: true } : entry);
    }
    return;
  }
  const adaptedScopes = input.projectScopes.map((scope) => ({
    ...scope,
    memberProjectRefs: scope.projectRefs,
  }));
  const wrappedEntries: ShelfEntryWrapper[] = input.shelfEntries.map((entry) => ({
    entry,
    environmentId: entry.item.thread.environmentId,
    projectId: entry.item.thread.projectId,
  }));
  const grouped = groupShelfThreadsByProject(adaptedScopes, wrappedEntries, (scope) => scope.key);
  for (const folder of grouped.folders) {
    const stateKey = sidebarShelfFolderStateKey(input.shelf, folder.group.key);
    input.shelfFolderKeys.push(stateKey);
    const collapsed = input.collapsedShelfProjectGroups.has(stateKey);
    input.result.push({
      type: "v2-shelf-project-folder",
      key: `v2-shelf-project:${stateKey}`,
      shelf: input.shelf,
      projectKey: folder.group.key,
      stateKey,
      title: folder.group.title,
      representative: folder.group.representative,
      isScratch: folder.group.isScratch,
      collapsed,
      totalCount: folder.threads.length,
      threads: folder.threads.map((wrapped) => wrapped.entry.item.thread),
    });
    if (!collapsed) {
      for (const wrapped of folder.threads) {
        input.result.push({
          ...wrapped.entry,
          hideProjectIcon: true,
          compactRow: input.compactRow,
          indentedInFolder: true,
        });
      }
    }
  }
  for (const wrapped of grouped.ungroupedThreads) {
    input.result.push({
      ...wrapped.entry,
      hideProjectIcon: false,
      compactRow: input.compactRow,
      indentedInFolder: false,
    });
  }
}

export function buildThreadListV2ListState(input: BuildThreadListV2ListItemsInput): {
  readonly items: ThreadListV2ListItem[];
  readonly summary: ThreadListV2GroupingSummary;
} {
  const resolve = input.resolve ?? m;
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const compactRow = input.multilineRows === false;
  const groupMode: SidebarQueueGroupMode = input.groupMode ?? "flat";
  const searchActive = input.searchActive === true;
  const classifyNow = input.snoozeLabelNow ?? "";

  const threadItems: ThreadListV2ThreadListItem[] = input.items.map((item) => {
    const snoozeWakeLabelText =
      item.snoozed && item.thread.snoozedUntil != null && input.snoozeLabelNow !== undefined
        ? snoozeWakeLabel(item.thread.snoozedUntil, { now: input.snoozeLabelNow }, resolve)
        : undefined;
    // Put the clock on items so recycler equality limits ticks to rows displaying snooze preset times.
    const snoozePresetMinute =
      !item.snoozed &&
      !item.waitingOn &&
      input.snoozeLabelNow !== undefined &&
      (input.snoozeEnvironmentIds?.has(item.thread.environmentId) ?? true) &&
      canSnooze(item.thread, { now: input.snoozeLabelNow })
        ? input.snoozeLabelNow
        : undefined;
    const move =
      item.variant === "card"
        ? input.moveAvailability?.get(`${item.thread.environmentId}:${item.thread.id}`)
        : undefined;
    return {
      type: "v2-thread",
      key: `v2-thread:${item.thread.environmentId}:${item.thread.id}`,
      item,
      snoozeWakeLabelText,
      timeLabel: resolveThreadListV2ItemTimeLabel(item, snoozeWakeLabelText !== undefined, resolve),
      snoozePresetMinute,
      showTrailingDivider: false,
      hasQueuedMessages:
        queuedThreadKeys?.has(`${item.thread.environmentId}:${item.thread.id}`) === true,
      canMoveUp: move?.canMoveUp === true,
      canMoveDown: move?.canMoveDown === true,
      ...(compactRow ? { compactRow: true } : {}),
    };
  });
  const pendingItems = input.pendingTasks.map((pendingTask, index): ThreadListV2ListItem => ({
    type: "v2-pending",
    key: `v2-${pendingTask.key}`,
    pendingTask,
    showPendingDivider: index === 0,
    showTrailingDivider: false,
  }));

  const workingCount = input.workingCount ?? 0;
  const workingShelfHeaderIndex = input.workingShelfHeaderIndex ?? null;
  const waitingOnCount = input.waitingOnCount ?? 0;
  const waitingOnShelfHeaderIndex = input.waitingOnShelfHeaderIndex ?? null;
  const snoozedCount = input.snoozedCount ?? 0;
  const snoozedShelfHeaderIndex = input.snoozedShelfHeaderIndex ?? null;
  const settledCount = input.settledCount ?? 0;
  const settledShelfHeaderIndex = input.settledShelfHeaderIndex ?? null;
  const snoozedEnd = settledShelfHeaderIndex ?? threadItems.length;
  const waitingOnEnd = snoozedShelfHeaderIndex ?? snoozedEnd;
  const workingEnd = waitingOnShelfHeaderIndex ?? waitingOnEnd;
  const activeEnd = workingShelfHeaderIndex ?? workingEnd;

  const projectScopes = input.projectScopes ?? [];
  const scratchProjectKeys = buildScratchProjectKeySet(
    projectScopes.map((scope) => ({
      isScratch: scope.isScratch,
      memberProjectRefs: scope.projectRefs,
    })),
  );
  const preShelfEntries = threadItems.slice(0, activeEnd);
  const pinnedEntries = preShelfEntries.filter((entry) => entry.item.pinned);
  const activeEntries = preShelfEntries.filter((entry) => !entry.item.pinned);

  const classifyEntry = (entry: ThreadListV2ThreadListItem) =>
    classifyThreadListV2Triage(entry.item.thread, classifyNow, entry.item.wokeAt);

  const activeTriageSubjects = activeEntries.map((entry) => ({
    entry,
    environmentId: entry.item.thread.environmentId,
    projectId: entry.item.thread.projectId,
  }));
  const triageCounts = countTriageBucketsWith(activeTriageSubjects, scratchProjectKeys, (subject) =>
    classifyEntry(subject.entry),
  );
  const noProjectActiveThreads = preShelfEntries
    .filter((entry) =>
      scratchProjectKeys.has(`${entry.item.thread.environmentId}:${entry.item.thread.projectId}`),
    )
    .map((entry) => entry.item.thread);

  const result: ThreadListV2ListItem[] = [...pendingItems];
  const projectFolderSummary: Array<{ readonly projectKey: string; readonly doneOnly: boolean }> =
    [];
  const statusGroupSummary: Array<{
    readonly bucketKey: SidebarStatusBucketKey;
    readonly doneOnly: boolean;
  }> = [];
  const shelfFolderKeys: string[] = [];

  if (searchActive || groupMode === "flat") {
    result.push(...preShelfEntries);
  } else {
    if (pinnedEntries.length > 0) {
      result.push({
        type: "v2-pinned-strip",
        key: "v2:pinned-strip",
        entries: pinnedEntries,
        count: pinnedEntries.length,
      });
    }
    const triageFilter = input.triageFilter ?? "all";
    const filteredActive = filterThreadsByTriageWith(
      activeTriageSubjects,
      triageFilter,
      scratchProjectKeys,
      (subject) => classifyEntry(subject.entry),
    ).map((subject) => subject.entry);

    const autoCollapseDone = input.autoCollapseDone === true;
    const autoCollapseOpenedKeys = input.autoCollapseOpenedKeys ?? new Set<string>();
    const collapsedProjectGroups = input.collapsedProjectGroups ?? new Set<string>();
    const collapsedStatusGroups = input.collapsedStatusGroups ?? new Set<string>();

    if (
      triageFilter !== "all" &&
      filteredActive.length === 0 &&
      (activeEntries.length > 0 ||
        pinnedEntries.length > 0 ||
        workingCount > 0 ||
        snoozedCount > 0 ||
        settledCount > 0)
    ) {
      result.push({
        type: "v2-triage-empty",
        key: "v2:triage-empty",
        filter: triageFilter,
      });
    } else if (groupMode === "project") {
      const scopeByProjectKey = new Map<string, ThreadListV2ProjectFolderScope>();
      const entriesByScopeKey = new Map<string, ThreadListV2ThreadListItem[]>();
      for (const scope of projectScopes) {
        for (const ref of scope.projectRefs) {
          scopeByProjectKey.set(`${ref.environmentId}:${ref.projectId}`, scope);
        }
      }
      const ungroupedEntries: ThreadListV2ThreadListItem[] = [];
      for (const entry of filteredActive) {
        const key = `${entry.item.thread.environmentId}:${entry.item.thread.projectId}`;
        const scope = scopeByProjectKey.get(key);
        if (scope === undefined) {
          ungroupedEntries.push(entry);
          continue;
        }
        const bucket = entriesByScopeKey.get(scope.key);
        if (bucket === undefined) entriesByScopeKey.set(scope.key, [entry]);
        else bucket.push(entry);
      }
      const baseFolders = projectScopes.flatMap((scope) => {
        const threads = entriesByScopeKey.get(scope.key);
        return threads && threads.length > 0 ? [{ scope, threads }] : [];
      });
      const orderedFolders =
        input.urgencyOrder !== false
          ? sortProjectFoldersByUrgencyWith(
              baseFolders,
              classifyEntry,
              (folder) => folder.scope.isScratch,
            )
          : baseFolders;
      for (const folder of orderedFolders) {
        const rollup = computeSidebarGroupRollupWith(folder.threads, classifyEntry);
        const doneOnly = isSidebarGroupDoneOnlyWith(folder.threads, classifyEntry);
        projectFolderSummary.push({ projectKey: folder.scope.key, doneOnly });
        const autoCollapsed =
          autoCollapseDone && doneOnly && !autoCollapseOpenedKeys.has(folder.scope.key);
        const collapsed = autoCollapsed || collapsedProjectGroups.has(folder.scope.key);
        result.push({
          type: "v2-project-folder",
          key: `v2-project-folder:${folder.scope.key}`,
          projectKey: folder.scope.key,
          title: folder.scope.title,
          representative: folder.scope.representative,
          isScratch: folder.scope.isScratch,
          collapsed,
          doneOnly,
          totalCount: folder.threads.length,
          rollup,
          threads: folder.threads.map((entry) => entry.item.thread),
          canOrganize:
            folder.scope.isScratch &&
            input.canOrganizeNoProject === true &&
            folder.threads.length > 0,
        });
        if (!collapsed) {
          for (const entry of folder.threads) {
            result.push({
              ...entry,
              hideProjectIcon: true,
              compactRow,
              indentedInFolder: true,
            });
          }
        }
      }
      for (const entry of ungroupedEntries) {
        result.push({
          ...entry,
          hideProjectIcon: false,
          compactRow,
          indentedInFolder: false,
        });
      }
    } else {
      const buckets = groupThreadsByStatusWith(filteredActive, classifyEntry);
      for (const bucket of buckets) {
        const rollup = computeSidebarGroupRollupWith(bucket.threads, classifyEntry);
        const doneOnly =
          bucket.key === "done" || isSidebarGroupDoneOnlyWith(bucket.threads, classifyEntry);
        statusGroupSummary.push({ bucketKey: bucket.key, doneOnly });
        const autoCollapsed =
          autoCollapseDone && doneOnly && !autoCollapseOpenedKeys.has(bucket.key);
        const collapsed = autoCollapsed || collapsedStatusGroups.has(bucket.key);
        result.push({
          type: "v2-status-group",
          key: `v2-status-group:${bucket.key}`,
          bucketKey: bucket.key,
          collapsed,
          doneOnly,
          totalCount: bucket.threads.length,
          rollup,
        });
        if (!collapsed) {
          for (const entry of bucket.threads) {
            result.push({
              ...entry,
              hideProjectIcon: false,
              compactRow,
              indentedInFolder: true,
            });
          }
        }
      }
    }
  }

  const shelfDisabled = input.shelfPreferencesLoading === true;
  const collapsedShelfProjectGroups = input.collapsedShelfProjectGroups ?? new Set<string>();
  if (workingShelfHeaderIndex !== null && workingCount > 0) {
    result.push({
      type: "v2-working-shelf",
      key: "v2-working-shelf",
      count: workingCount,
      expanded: input.workingShelfExpanded === true,
      disabled: shelfDisabled,
    });
    appendShelfProjectEntries({
      shelf: "working",
      shelfEntries: threadItems.slice(workingShelfHeaderIndex, workingEnd),
      shelfExpanded: input.workingShelfExpanded === true,
      groupMode,
      projectScopes,
      collapsedShelfProjectGroups,
      compactRow,
      searchActive,
      result,
      shelfFolderKeys,
    });
  }
  if (waitingOnShelfHeaderIndex !== null && waitingOnCount > 0) {
    result.push({
      type: "v2-waiting-on-shelf",
      key: "v2-waiting-on-shelf",
      count: waitingOnCount,
      expanded: input.waitingOnShelfExpanded === true,
      disabled: shelfDisabled,
    });
    appendShelfProjectEntries({
      shelf: "waiting-on",
      shelfEntries: threadItems.slice(waitingOnShelfHeaderIndex, waitingOnEnd),
      shelfExpanded: input.waitingOnShelfExpanded === true,
      groupMode,
      projectScopes,
      collapsedShelfProjectGroups,
      compactRow,
      searchActive,
      result,
      shelfFolderKeys,
    });
  }
  if (snoozedShelfHeaderIndex !== null && snoozedCount > 0) {
    result.push({
      type: "v2-snoozed-shelf",
      key: "v2-snoozed-shelf",
      count: snoozedCount,
      expanded: input.snoozedShelfExpanded === true,
      disabled: shelfDisabled,
    });
    appendShelfProjectEntries({
      shelf: "snoozed",
      shelfEntries: threadItems.slice(snoozedShelfHeaderIndex, snoozedEnd),
      shelfExpanded: input.snoozedShelfExpanded === true,
      groupMode,
      projectScopes,
      collapsedShelfProjectGroups,
      compactRow,
      searchActive,
      result,
      shelfFolderKeys,
    });
  }
  if (settledShelfHeaderIndex !== null && settledCount > 0) {
    result.push({
      type: "v2-settled-shelf",
      key: "v2-settled-shelf",
      count: settledCount,
      expanded: input.settledShelfExpanded !== false,
      disabled: shelfDisabled,
    });
    appendShelfProjectEntries({
      shelf: "settled",
      shelfEntries: threadItems.slice(settledShelfHeaderIndex),
      shelfExpanded: input.settledShelfExpanded !== false,
      groupMode,
      projectScopes,
      collapsedShelfProjectGroups,
      compactRow,
      searchActive,
      result,
      shelfFolderKeys,
    });
  }
  const items = result.map((entry, index) => {
    if (entry.type !== "v2-thread" && entry.type !== "v2-pending") return entry;
    const next = result[index + 1];
    const showTrailingDivider =
      next?.type === "v2-thread" || (next?.type === "v2-pending" && !next.showPendingDivider);
    return showTrailingDivider === entry.showTrailingDivider
      ? entry
      : { ...entry, showTrailingDivider };
  });
  return {
    items,
    summary: {
      triageCounts,
      projectFolderSummary,
      statusGroupSummary,
      shelfFolderKeys,
      noProjectActiveThreads,
    },
  };
}

export function buildThreadListV2ListItems(
  input: BuildThreadListV2ListItemsInput,
): ThreadListV2ListItem[] {
  return buildThreadListV2ListState(input).items;
}

// Immutable shells and field-only sorting make element-identical inputs produce identical output.
let lastSettledInput: ReadonlyArray<EnvironmentThreadShell> = [];
let lastSettledOutput: ReadonlyArray<EnvironmentThreadShell> = [];

function sortSettledThreadsReusingLast(
  settled: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  if (settled.length === lastSettledInput.length) {
    let same = true;
    for (let index = 0; index < settled.length; index += 1) {
      if (settled[index] !== lastSettledInput[index]) {
        same = false;
        break;
      }
    }
    if (same) return lastSettledOutput;
  }
  lastSettledInput = settled;
  lastSettledOutput = sortSettledThreads(settled);
  return lastSettledOutput;
}

export function buildThreadListV2Items(input: {
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs?: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> | null;
  readonly searchQuery: string;
  readonly matchedThreadKeys?: ReadonlySet<string>;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly waitingOnEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly settledLimit?: number;
  readonly now: string;
  readonly workingShelfEnabled?: boolean;
  readonly oldestFirst?: boolean;
  readonly workingShelfExpanded?: boolean;
  readonly isWorking?: (thread: EnvironmentThreadShell) => boolean;
  readonly inboxReturnAt?: (thread: EnvironmentThreadShell) => number | undefined;
  readonly waitingOnShelfExpanded?: boolean;
  readonly snoozedShelfExpanded?: boolean;
  readonly settledShelfExpanded?: boolean;
  readonly selectedThreadKey?: string | null;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  /** Whether the shelf may list a settled row yet; older settled rows load in pages. */
  readonly isListedSettled?: (thread: EnvironmentThreadShell) => boolean;
  /** Settled threads in scope that are not local (older settled threads not loaded). */
  readonly unloadedSettledCount?: number;
}): ThreadListV2Layout {
  const now = input.now;
  const pending =
    input.pendingOrder == null
      ? null
      : reconcilePendingThreadOrder(
          input.pendingOrder,
          getThreadListV2OrderedSection({
            ...input,
            section: input.pendingOrder.section,
            pendingOrder: null,
          }),
        );
  const query = foldSearchQuery(input.searchQuery);
  const nowMs = Date.parse(now);
  const projectKeys = input.projectRefs
    ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
    : null;

  const workingShelfEnabled = input.workingShelfEnabled === true;
  const oldestFirst = input.oldestFirst === true;
  const pinned: EnvironmentThreadShell[] = [];
  const active: EnvironmentThreadShell[] = [];
  const working: EnvironmentThreadShell[] = [];
  const waitingOn: EnvironmentThreadShell[] = [];
  const settled: EnvironmentThreadShell[] = [];
  const snoozed: EnvironmentThreadShell[] = [];
  let nextSnoozeWakeAt: string | null = null;
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const listedThreads = input.threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      isListedThreadLineage(thread.lineage) &&
      (input.environmentId === null || thread.environmentId === input.environmentId) &&
      (projectKeys === null || projectKeys.has(`${thread.environmentId}:${thread.projectId}`)),
  );
  // The same matches as the command palette, typo fallback included. Only
  // listed threads are ranked: a hidden exact match must not turn typos off.
  const rankedMatches =
    query.length > 0
      ? rankSearchItems(listedThreads, (thread, options) =>
          scoreThreadSearch(query, threadSearchSubject(thread, null), nowMs, {
            ...options,
            picks: false,
          }),
        ).map(({ item }) => item)
      : null;
  const matchingThreads = rankedMatches === null ? null : new Set(rankedMatches);
  // Threads listed only because their messages match; only their rows show
  // the message and open at it.
  const contentOnlyThreadKeys = new Set<string>();
  for (const thread of listedThreads) {
    if (matchingThreads !== null && !matchingThreads.has(thread)) {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      if (input.matchedThreadKeys?.has(key) !== true) continue;
      contentOnlyThreadKeys.add(key);
    }
    const supportsSettlement = input.settlementEnvironmentIds?.has(thread.environmentId) ?? true;
    const supportsSnooze = input.snoozeEnvironmentIds?.has(thread.environmentId) ?? true;
    const supportsWaitingOn = input.waitingOnEnvironmentIds?.has(thread.environmentId) ?? true;
    if (supportsSnooze && effectiveSnoozed(thread, { now })) {
      snoozed.push(thread);
      if (
        thread.snoozedUntil != null &&
        (nextSnoozeWakeAt === null ||
          parseTimestampMs(thread.snoozedUntil) < parseTimestampMs(nextSnoozeWakeAt))
      ) {
        nextSnoozeWakeAt = thread.snoozedUntil;
      }
      continue;
    }
    const hasQueuedMessages =
      queuedThreadKeys?.has(`${thread.environmentId}:${thread.id}`) === true;
    if (supportsWaitingOn && effectiveWaitingOn(thread) && !hasQueuedMessages) {
      waitingOn.push(thread);
    } else if (supportsSettlement && thread.settledOverride === "settled" && !hasQueuedMessages) {
      settled.push(thread);
    } else if (thread.pinnedAt != null) {
      pinned.push(thread);
    } else if (workingShelfEnabled && (input.isWorking ?? isThreadWorking)(thread)) {
      working.push(thread);
    } else {
      active.push(thread);
    }
  }

  if (rankedMatches !== null) {
    // Searching lists every match by rank across shelves, as the palette and
    // the web sidebar do, then threads listed for their messages in the
    // server's order. Each row keeps its shelf's look.
    const slim = new Set([...waitingOn, ...snoozed, ...settled]);
    const snoozedThreads = new Set(snoozed);
    const waitingOnThreads = new Set(waitingOn);
    const pinnedThreads = new Set(pinned);
    const threadByKey = new Map(
      listedThreads.map((thread) => [
        threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
        thread,
      ]),
    );
    const contentOnly = [...(input.matchedThreadKeys ?? [])].flatMap((key) => {
      const thread = contentOnlyThreadKeys.has(key) ? threadByKey.get(key) : undefined;
      return thread ? [thread] : [];
    });
    const results = [...rankedMatches, ...contentOnly];
    return {
      items: results.map((thread, index) => ({
        thread,
        variant: slim.has(thread) ? "slim" : "card",
        snoozed: snoozedThreads.has(thread),
        waitingOn: waitingOnThreads.has(thread),
        pinned: pinnedThreads.has(thread),
        wokeAt: slim.has(thread) ? null : resolveThreadListV2WokeAt(thread, { now }),
        isLast: index === results.length - 1,
      })),
      hiddenSettledCount: 0,
      listedSettledThreads: [],
      workingCount: 0,
      workingShelfHeaderIndex: null,
      waitingOnCount: 0,
      waitingOnShelfHeaderIndex: null,
      snoozedCount: 0,
      snoozedShelfHeaderIndex: null,
      settledCount: 0,
      settledShelfHeaderIndex: null,
      nextSnoozeWakeAt,
      contentOnlyThreadKeys,
    };
  }

  const orderedActive =
    workingShelfEnabled || oldestFirst
      ? sortInboxThreadsByReturn(active, input.inboxReturnAt, { oldestFirst })
      : applyPendingThreadOrder(sortThreadsForListV2(active), "active", pending);
  const orderedWorking = sortWorkingThreadsBySend(working);
  const orderedWaitingOn = [...waitingOn].sort(
    (left, right) =>
      parseTimestampMs(right.waitingOnAt ?? right.updatedAt) -
      parseTimestampMs(left.waitingOnAt ?? left.updatedAt),
  );
  const orderedSnoozed = [...snoozed].sort(
    (left, right) =>
      parseTimestampMs(left.snoozedUntil ?? "") - parseTimestampMs(right.snoozedUntil ?? ""),
  );
  const selectedThreadKey = input.selectedThreadKey ?? null;
  const visibleWorking =
    input.workingShelfExpanded === true
      ? orderedWorking
      : orderedWorking.filter(
          (thread) => `${thread.environmentId}:${thread.id}` === selectedThreadKey,
        );
  const visibleWaitingOn =
    input.waitingOnShelfExpanded === true
      ? orderedWaitingOn
      : orderedWaitingOn.filter(
          (thread) => `${thread.environmentId}:${thread.id}` === selectedThreadKey,
        );
  const visibleSnoozed =
    input.snoozedShelfExpanded === true
      ? orderedSnoozed
      : orderedSnoozed.filter(
          (thread) => `${thread.environmentId}:${thread.id}` === selectedThreadKey,
        );
  const orderedSettled = sortSettledThreadsReusingLast(settled);
  const listedSettled =
    input.isListedSettled === undefined
      ? orderedSettled
      : orderedSettled.filter(input.isListedSettled);
  const settledTotal = orderedSettled.length + (input.unloadedSettledCount ?? 0);
  const settledLimit = input.settledLimit ?? Number.POSITIVE_INFINITY;
  const limitedSettled =
    listedSettled.length > settledLimit ? listedSettled.slice(0, settledLimit) : listedSettled;
  const selectedSettled =
    selectedThreadKey === null ||
    limitedSettled.some((thread) => `${thread.environmentId}:${thread.id}` === selectedThreadKey)
      ? undefined
      : orderedSettled.find(
          (thread) => `${thread.environmentId}:${thread.id}` === selectedThreadKey,
        );
  const pagedSettled =
    selectedSettled === undefined ? limitedSettled : [...limitedSettled, selectedSettled];
  const visibleSettled =
    input.settledShelfExpanded !== false
      ? pagedSettled
      : pagedSettled.filter(
          (thread) => `${thread.environmentId}:${thread.id}` === selectedThreadKey,
        );

  const items: ThreadListV2Item[] = [];
  for (const thread of applyPendingThreadOrder(
    sortPinnedThreadsByOrderKey(pinned),
    "pinned",
    pending,
  )) {
    items.push({
      thread,
      variant: "card",
      snoozed: false,
      pinned: true,
      wokeAt: resolveThreadListV2WokeAt(thread, { now }),
      isLast: false,
    });
  }
  for (const thread of orderedActive) {
    items.push({
      thread,
      variant: "card",
      snoozed: false,
      pinned: false,
      wokeAt: resolveThreadListV2WokeAt(thread, { now }),
      isLast: false,
    });
  }
  const workingShelfHeaderIndex = orderedWorking.length > 0 ? items.length : null;
  for (const thread of visibleWorking) {
    items.push({
      thread,
      variant: "card",
      snoozed: false,
      pinned: false,
      wokeAt: resolveThreadListV2WokeAt(thread, { now }),
      isLast: false,
    });
  }
  const waitingOnShelfHeaderIndex = orderedWaitingOn.length > 0 ? items.length : null;
  for (const thread of visibleWaitingOn) {
    items.push({
      thread,
      variant: "slim",
      snoozed: false,
      waitingOn: true,
      pinned: false,
      wokeAt: null,
      isLast: false,
    });
  }
  const snoozedShelfHeaderIndex = orderedSnoozed.length > 0 ? items.length : null;
  for (const thread of visibleSnoozed) {
    items.push({
      thread,
      variant: "slim",
      snoozed: true,
      pinned: false,
      wokeAt: null,
      isLast: false,
    });
  }
  const settledShelfHeaderIndex = settledTotal > 0 ? items.length : null;
  for (const thread of visibleSettled) {
    items.push({
      thread,
      variant: "slim",
      snoozed: false,
      pinned: false,
      wokeAt: null,
      isLast: false,
    });
  }
  const last = items.at(-1);
  if (last) {
    items[items.length - 1] = { ...last, isLast: true };
  }
  return {
    items,
    hiddenSettledCount: Math.max(0, settledTotal - pagedSettled.length),
    listedSettledThreads: listedSettled,
    workingCount: orderedWorking.length,
    workingShelfHeaderIndex,
    waitingOnCount: orderedWaitingOn.length,
    waitingOnShelfHeaderIndex,
    snoozedCount: orderedSnoozed.length,
    snoozedShelfHeaderIndex,
    settledCount: settledTotal,
    settledShelfHeaderIndex,
    nextSnoozeWakeAt,
    contentOnlyThreadKeys,
  };
}
