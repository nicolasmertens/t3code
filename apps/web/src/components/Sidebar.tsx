import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { m } from "../i18n/messages";
import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";
import { attachSidebarTree } from "../lib/sidebarTree";
import { type EnvironmentId, ProjectId, type ScopedProjectRef } from "@t3tools/contracts";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag as moveThreadContextDragGhost,
} from "./chat/threadContextDrag";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import {
  DndContext,
  pointerWithin,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  canSnooze,
  canWaitOn,
  effectiveSnoozed,
  effectiveWaitingOn,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  asLaunchingThread,
  createInboxReturnTracker,
  inboxThreadSortKey,
  isThreadWorking,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  resolveOlderSettledScopes,
  searchThreadList,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { activeThreadSortKey, sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import {
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type ContextMenuSource,
  type ScheduledTask,
  type ScopedThreadRef,
  type SidebarQueueGroupMode,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveRemoteSidebarQueuePreferencesUpdate } from "@t3tools/client-runtime/state/sidebar-grouping";
import {
  isShownUnderParent,
  resolveListedAncestorThreadRef,
} from "@t3tools/client-runtime/state/threads";

import { CalendarIcon, ChevronDownIcon, FolderIcon, LayersIcon, PlusIcon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { type AnyRouter, type HistoryState, useMatches, useRouter } from "@tanstack/react-router";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { isElectron } from "../env";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { SidebarFolderDrop } from "./sidebar/SidebarFolderDrop";
import {
  buildProjectGroups,
  groupIconFallbacks,
  memberIconFallbacks,
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  resolveSidebarProjectScopeKeys,
  getSidebarProjectSettingsKey,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { resolveProjectExpanded, useUiStateStore } from "../uiStateStore";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import {
  canTurnThreadIntoProject,
  readMoveThreadProjectTargets,
  useAcknowledgeThreadWoke,
  useThreadActions,
} from "../hooks/useThreadActions";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { createScratchProjectActions } from "../hooks/useScratchProject";
import { useProjectGroupUpdate, useProjectPin } from "../hooks/useProjectGroupUpdate";
import {
  projectSnapshotToTagCandidate,
  resolveScratchThreadTagOption,
  useProjectTags,
} from "../hooks/useProjectTags";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { registerSettleAndAdvance } from "../settleAndAdvance";
import { resolveThreadActionProjectRef, startNewThreadFromContext } from "../lib/chatThreadActions";
import { updateClientSettings, useClientSettings } from "../hooks/useSettings";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  readThreadShell,
  useAllEnvironmentProjectSnapshotsReady,
  useDelegatedUnderParent,
  useProjects,
  useServerConfigs,
  useQuietThreadShells,
} from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { useConnectedScheduledTasks } from "../state/scheduledTasks";
import { useConnectedTouches } from "../state/browneCoordination";
import { SidebarHumanTasksShelf } from "./sidebar/SidebarHumanTasksShelf";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../state/server";
import { environmentProjects } from "../state/projects";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { threadEnvironment } from "../state/threads";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { useAtomCommand } from "../state/use-atom-command";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { canShareWithGuestAtom } from "./chat/guestShareAvailability";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { openThreadWorkspaceDialog, readCanMoveThreadWorkspace } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { cn } from "~/lib/utils";
import { ProjectScopeKanbanPopover } from "./sidebar/ProjectScopeKanbanPopover";
import {
  collectProjectTagSummaries,
  collectUntaggedProjectKeys,
  normalizeProjectTags,
  resolveActiveProjectTag,
  resolveActiveProjectTags,
  resolveEffectiveProjectTags,
  resolveExcludedProjectKeys,
  resolveExcludedProjectTags,
  suggestProjectTagBundles,
  type ProjectTagExclusion,
} from "@t3tools/client-runtime/state/project-tags";
import {
  buildDraftActionMenuItems,
  buildThreadActionMenuItems,
  canMarkLatestRunUnread,
  isThreadTriageAction,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import {
  applySidebarThreadDrop,
  filterSidebarV2VisibleThreads,
  groupSidebarThreadsByProject,
  isThreadInSidebarProjectScope,
  sidebarFolderExpansionKeys,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
  firstValidTimestampMs,
  isScheduledThreadNeedingAttention,
  isSidebarEmptySpaceClick,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  planSidebarThreadDrop,
  reduceSidebarProjectScopeMenuState,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  resolveSidebarThreadSection,
  resolveSidebarReorderableThreadKeys,
  shouldAutoOpenInboxZeroPlaceholder,
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  shouldNavigateAfterThreadPark,
  sidebarListItemId,
  sidebarThreadKeyAtY,
  sortInboxThreadsByReturn,
  sortPinnedThreadsForSidebar,
  sortThreadsForSidebar,
  sortWorkingThreadsBySend,
  threadMatchesTagFilter,
  useSnoozeWakeClock,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  type ObservedSidebarRouteThread,
  type SidebarListItem,
  type SidebarSection,
} from "./Sidebar.logic";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictBelowSidebarLabel,
} from "./Sidebar.drag";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "./Sidebar.snooze";
import { ProjectFavicon } from "./ProjectFavicon";
import { deriveProviderEntriesByEnvironment } from "../providerInstances";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  completeSidebarRouteReveal,
  resolveSidebarRouteReveal,
  type SidebarRouteReveal,
  useActiveRowReveal,
} from "./sidebar/routeReveal";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "../shortcuts/dispatcher";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "./ui/sidebar";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { isSidebarUtilityPage } from "./sidebar/mainAppLocation";
import { onNavigationBlocked } from "../lib/navigationBlockers";
import { SidebarHeaderIconButton, SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import {
  compareScheduledTasksSoonest,
  formatCompactScheduleBadge,
} from "./scheduled/scheduledAutomations.logic";
import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftStore,
  usePromotingDraftThreadKeys,
} from "../composerDraftStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import {
  SidebarSearchResultRow,
  SortableThreadRow,
  type SidebarProviderEntry,
  type SidebarSweepAction,
} from "./sidebar/SidebarThreadRow";
import {
  draftTerminalLabel,
  SidebarDraftBlock,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "./sidebar/SidebarDraftBlock";
import {
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./sidebar/SidebarProjectFolderHeader";
import {
  SidebarStatusGroupHeader,
  sidebarStatusGroupRowId,
} from "./sidebar/SidebarStatusGroupHeader";
import { SidebarShelfProjectHeader } from "./sidebar/SidebarShelfProjectHeader";
import { SidebarGroupModeMenu, SidebarTriageFilterBar } from "./sidebar/SidebarGroupingControls";
import { SidebarPinnedStrip } from "./sidebar/SidebarPinnedStrip";
import {
  SidebarMoveThreadDialog,
  SidebarOrganizeNoProjectDialog,
} from "./sidebar/SidebarMoveToProjectPopover";
import {
  buildScratchProjectKeySet,
  countTriageBuckets,
  filterThreadsByTriage,
  groupShelfThreadsByProject,
  groupThreadsByStatus,
  isEditableKeyboardTarget,
  isScratchThread,
  isSidebarGroupDoneOnly,
  parseSidebarFolderDropProjectKey,
  partitionSnoozeableFolderThreads,
  resolveEffectiveSidebarGroupMode,
  sidebarShelfFolderRowId,
  sidebarShelfFolderStateKey,
  sortProjectFoldersByUrgency,
  type SidebarShelfKey,
  type SidebarStatusBucketKey,
  type SidebarTriageFilter,
} from "./sidebar/sidebarGrouping.logic";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isPreviewFocused } from "../lib/previewFocus";
import {
  SidebarDragBoundary,
  SidebarSectionHeader,
  SidebarSectionPlaceholder,
} from "./sidebar/SidebarListMarkers";

declare module "@tanstack/react-router" {
  interface HistoryState {
    sidebarFileDropId?: string;
  }
}

let nextFileDropNavigationId = 0;

function sameSidebarProviderEntries(
  left: ReadonlyMap<string, SidebarProviderEntry>,
  right: ReadonlyMap<string, SidebarProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [instanceId, entry] of right) {
    const other = left.get(instanceId);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.enabled !== entry.enabled ||
      other.displayName !== entry.displayName ||
      other.accentColor !== entry.accentColor ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl ||
      other.models !== entry.models
    ) {
      return false;
    }
  }
  return true;
}

// Resolve providers per environment because default instance ids collide across environments.
export const sidebarProviderEntriesAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const derived = deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
  const previous = Option.getOrNull(
    get.self<ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>>(),
  );
  const next = new Map<string, ReadonlyMap<string, SidebarProviderEntry>>();
  let changed = previous === null || previous.size !== derived.size;
  for (const [environmentId, entries] of derived) {
    const prior = previous?.get(environmentId);
    if (prior !== undefined && sameSidebarProviderEntries(prior, entries)) {
      next.set(environmentId, prior);
    } else {
      next.set(environmentId, entries);
      changed = true;
    }
  }
  return !changed && previous !== null ? previous : next;
}).pipe(Atom.withLabel("sidebar-provider-entries"));

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];
const EMPTY_DRAFT_IDS: readonly DraftId[] = [];
const EMPTY_PROJECT_TAGS: readonly string[] = Object.freeze([]);
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

const REVEAL_ROW_CLASS_NAME =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default";
const SETTLED_SHELF_EXPANDED_KEY = "t3code:sidebar:settled-expanded";
const SNOOZED_SHELF_EXPANDED_KEY = "t3code:sidebar:snoozed-expanded";
const WAITING_ON_SHELF_EXPANDED_KEY = "t3code:sidebar:waiting-on-expanded";
const SCHEDULED_SHELF_EXPANDED_KEY = "t3code:sidebar:scheduled-expanded";
const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";

const inboxReturns = createInboxReturnTracker();

type SidebarOptimisticDrop = {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "waiting-on" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly clearsWaitingOn: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
};

interface SidebarThreadPartitionInput {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly scopedThreadTags: ReadonlySet<string> | null;
  readonly excludedProjectKeys: ReadonlySet<string> | null;
  readonly excludedThreadTags: ReadonlySet<string> | null;
  readonly threadTagFilter: string | null;
  readonly effectiveTagsByProjectRefKey: ReadonlyMap<string, readonly string[]>;
  readonly scratchProjectKeys: ReadonlySet<string>;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly workingShelfEnabled: boolean;
  readonly scheduledShelfEnabled: boolean;
  readonly scheduledTaskByThreadKey: ReadonlyMap<
    string,
    { readonly task: ScheduledTask; readonly timeZone: string | undefined }
  >;
  readonly oldestFirst: boolean;
  /** Boring mode: folders list active threads by the user's latest message. */
  readonly sortActiveBySend: boolean;
  // Snooze wakes, the queued-turn grace and the Working shelf's exit grace depend
  // on the clock, so the minute tick, the precise snooze-wake tick and the inbox
  // tracker's expiry version are inputs: a new key repartitions.
  readonly clockKey: string;
}

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

function threadShellKey(thread: Pick<SidebarThreadSummary, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

const NO_DRAGGED_ORDER: readonly string[] = [];
const NO_DRAGGED_ORDERS: {
  readonly settledOrder: readonly string[];
  readonly waitingOnOrder: readonly string[];
  readonly activeOrder: readonly string[] | undefined;
} = { settledOrder: NO_DRAGGED_ORDER, waitingOnOrder: NO_DRAGGED_ORDER, activeOrder: undefined };

function sortWaitingOnThreads<
  T extends Pick<EnvironmentThreadShell, "id" | "waitingOnAt" | "updatedAt">,
>(threads: readonly T[]): T[] {
  return threads.toSorted(
    (left, right) =>
      firstValidTimestampMs(right.waitingOnAt ?? right.updatedAt) -
        firstValidTimestampMs(left.waitingOnAt ?? left.updatedAt) ||
      left.id.localeCompare(right.id),
  );
}

function resolveDraggedOrders(input: {
  readonly drag: { readonly activeKey: string; readonly occurredAt: string };
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly settledThreads: readonly EnvironmentThreadShell[];
  readonly waitingOnThreads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly workingShelfEnabled: boolean;
  readonly scheduledShelfEnabled: boolean;
  readonly scheduledTaskByThreadKey: ReadonlyMap<
    string,
    { readonly task: ScheduledTask; readonly timeZone: string | undefined }
  >;
  readonly oldestFirst: boolean;
}): typeof NO_DRAGGED_ORDERS {
  const { drag, threadByKey, settledThreads, waitingOnThreads, activeThreads, oldestFirst } = input;
  const thread = threadByKey.get(drag.activeKey);
  if (thread === undefined) return NO_DRAGGED_ORDERS;
  const others = (list: readonly EnvironmentThreadShell[]) =>
    list.filter((candidate) => threadShellKey(candidate) !== drag.activeKey);
  return {
    settledOrder: sortSettledThreads([
      ...others(settledThreads),
      applySidebarThreadDrop(thread, "settled", drag.occurredAt),
    ]).map(threadShellKey),
    waitingOnOrder: sortWaitingOnThreads([
      ...others(waitingOnThreads),
      applySidebarThreadDrop(thread, "waiting-on", drag.occurredAt),
    ]).map(threadShellKey),
    activeOrder: oldestFirst
      ? sortInboxThreadsByReturn(
          [...others(activeThreads), applySidebarThreadDrop(thread, "active", drag.occurredAt)],
          inboxReturns.returnedAt,
          { oldestFirst },
        ).map(threadShellKey)
      : undefined,
  };
}

function routeThreadOnly(
  threads: readonly EnvironmentThreadShell[],
  routeThreadKey: string | null,
): readonly EnvironmentThreadShell[] {
  if (routeThreadKey === null) return EMPTY_THREADS;
  const routeThread = threads.find((thread) => threadShellKey(thread) === routeThreadKey);
  return routeThread === undefined ? EMPTY_THREADS : [routeThread];
}

// Separate hooks cache maps independently of later Sidebar hooks and preserve dnd-kit inputs.
function useSidebarThreads(input: {
  readonly projectScopeKey: string | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly scopedThreadTags: ReadonlySet<string> | null;
  readonly excludedProjectKeys: ReadonlySet<string> | null;
  readonly excludedThreadTags: ReadonlySet<string> | null;
  readonly includedProjectKeysForSettled: ReadonlySet<string> | null;
  readonly threadTagFilter: string | null;
  readonly effectiveTagsByProjectRefKey: ReadonlyMap<string, readonly string[]>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scheduledTaskByThreadKey: ReadonlyMap<
    string,
    { readonly task: ScheduledTask; readonly timeZone: string | undefined }
  >;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  readonly departingThreadKey: string | null;
  readonly groupMode: "flat" | "project" | "status";
  readonly triageFilter: SidebarTriageFilter;
  readonly scratchProjectKeys: ReadonlySet<string>;
  readonly urgencyOrder: boolean;
  readonly autoCollapseDone: boolean;
  readonly autoCollapseOpenedKeys: ReadonlySet<string>;
  readonly oldestFirst: boolean;
  // Set in project-grouped mode: the project groups to fold active threads into, in order.
  readonly folderGroups: readonly SidebarProjectSnapshot[] | null;
  // Keeps folders with no active threads, so a project the user filtered to or pinned can start one.
  readonly keepEmptyFolders: (group: SidebarProjectSnapshot) => boolean;
}) {
  const {
    projectScopeKey,
    scopedProjectKeys,
    scopedThreadTags,
    excludedProjectKeys,
    excludedThreadTags,
    includedProjectKeysForSettled,
    threadTagFilter,
    effectiveTagsByProjectRefKey,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads,
    scheduledTaskByThreadKey,
    delegatedUnderParent,
    routeRowThreadKey,
    departingThreadKey,
    groupMode,
    triageFilter,
    scratchProjectKeys,
    urgencyOrder,
    autoCollapseDone,
    autoCollapseOpenedKeys,
    oldestFirst,
    folderGroups,
    keepEmptyFolders: keepEmpty,
  } = input;
  const shelfRouteThreadKey = routeRowThreadKey === departingThreadKey ? null : routeRowThreadKey;
  const workingShelfEnabled = useClientSettings((s) => s.sidebarWorkingShelfEnabled);
  const scheduledShelfEnabled = useClientSettings((s) => s.sidebarScheduledShelfEnabled);
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  const nowMinute = useNowMinute();
  // Minute-quantized clocks would delay second-precise snooze wakes by up to a minute.
  const snoozeWakeClock = useSnoozeWakeClock(threads);
  const [settledShelfExpanded, setSettledShelfExpanded] = useLocalStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useLocalStorage(
    SNOOZED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [waitingOnShelfExpanded, setWaitingOnShelfExpanded] = useLocalStorage(
    WAITING_ON_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [scheduledShelfExpanded, setScheduledShelfExpanded] = useLocalStorage(
    SCHEDULED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [workingShelfExpanded, setWorkingShelfExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  // Shared with the old per-project sidebar, so folders keep their open state.
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const statusGroupExpandedById = useUiStateStore((store) => store.sidebarStatusGroupExpandedById);
  const setStatusGroupExpanded = useUiStateStore((store) => store.setStatusGroupExpanded);
  const shelfFolderExpandedById = useUiStateStore((store) => store.sidebarShelfFolderExpandedById);
  const setShelfFolderExpanded = useUiStateStore((store) => store.setShelfFolderExpanded);
  const localLastVisitedAtById = useUiStateStore((store) => store.threadLastVisitedAtById);
  const [settledTail, setSettledTail] = useState({
    scopeKey: projectScopeKey,
    count: THREAD_LIST_SETTLED_INITIAL_COUNT,
  });
  if (settledTail.scopeKey !== projectScopeKey) {
    setSettledTail({ scopeKey: projectScopeKey, count: THREAD_LIST_SETTLED_INITIAL_COUNT });
  }
  const settledVisibleCount =
    settledTail.scopeKey === projectScopeKey
      ? settledTail.count
      : THREAD_LIST_SETTLED_INITIAL_COUNT;

  const partition = partitionSidebarThreads({
    threads,
    scopedProjectKeys,
    scopedThreadTags,
    excludedProjectKeys,
    excludedThreadTags,
    threadTagFilter,
    effectiveTagsByProjectRefKey,
    scratchProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    workingShelfEnabled,
    scheduledShelfEnabled,
    scheduledTaskByThreadKey,
    oldestFirst,
    sortActiveBySend: groupMode === "project",
    clockKey: `${nowMinute}:${snoozeWakeClock}:${inboxReturnsVersion}`,
  });

  const {
    pinnedThreads,
    activeThreads,
    workingThreads,
    waitingOnThreads,
    scheduledThreads,
    snoozedThreads,
    settledThreads,
  } = partition;
  const triageCounts = countTriageBuckets(
    activeThreads,
    scratchProjectKeys,
    partition.snoozeNow,
    localLastVisitedAtById,
  );
  const filteredActiveThreads =
    groupMode === "flat"
      ? activeThreads
      : filterThreadsByTriage(
          activeThreads,
          triageFilter,
          scratchProjectKeys,
          partition.snoozeNow,
          localLastVisitedAtById,
        );
  const olderSettledProjectKeys =
    scopedProjectKeys !== null
      ? scopedThreadTags !== null && scopedThreadTags.size > 0
        ? new Set([...scopedProjectKeys, ...scratchProjectKeys])
        : scopedProjectKeys
      : includedProjectKeysForSettled;
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const olderSettledShelf = useOlderSettledShelf({
    scopes: resolveOlderSettledScopes({
      environmentIds: [...serverConfigs.keys()],
      scopedProjectKeys: olderSettledProjectKeys,
    }),
    expanded: settledShelfExpanded,
    visibleCount: settledVisibleCount,
  });
  const listedSettledThreads = settledThreads.filter(olderSettledShelf.isListed);
  useOlderSettledShelfGrowth(olderSettledShelf, listedSettledThreads);
  const settledCount =
    threadTagFilter !== null || (excludedThreadTags !== null && excludedThreadTags.size > 0)
      ? settledThreads.length
      : settledThreads.length + olderSettledShelf.unloadedCount(partition.visibleThreads);
  const visibleSettledThreads = (() => {
    const visible = listedSettledThreads.slice(0, settledVisibleCount);
    if (
      shelfRouteThreadKey !== null &&
      !visible.some((thread) => threadShellKey(thread) === shelfRouteThreadKey)
    ) {
      const routeThread = settledThreads.find(
        (thread) => threadShellKey(thread) === shelfRouteThreadKey,
      );
      if (routeThread !== undefined) visible.push(routeThread);
    }
    return visible.length === settledThreads.length ? settledThreads : visible;
  })();
  const renderedSettledThreads = settledShelfExpanded
    ? visibleSettledThreads
    : routeThreadOnly(visibleSettledThreads, shelfRouteThreadKey);
  const visibleSnoozedThreads = snoozedShelfExpanded
    ? snoozedThreads
    : routeThreadOnly(snoozedThreads, shelfRouteThreadKey);
  const visibleWaitingOnThreads = waitingOnShelfExpanded
    ? waitingOnThreads
    : routeThreadOnly(waitingOnThreads, shelfRouteThreadKey);
  const visibleScheduledThreads = scheduledShelfExpanded
    ? scheduledThreads
    : routeThreadOnly(scheduledThreads, shelfRouteThreadKey);
  const visibleWorkingThreads = workingShelfExpanded
    ? workingThreads
    : routeThreadOnly(workingThreads, routeRowThreadKey);
  const buildShelfProjectFolders = (
    shelf: SidebarShelfKey,
    shelfExpanded: boolean,
    shelfThreads: readonly EnvironmentThreadShell[],
    peekRouteThreadKey: string | null,
  ) => {
    if (groupMode !== "project" || folderGroups === null || !shelfExpanded) return null;
    const { folders, ungroupedThreads } = groupShelfThreadsByProject(folderGroups, shelfThreads);
    return {
      folders: folders.map((folder) => {
        const stateKey = sidebarShelfFolderStateKey(shelf, folder.group.projectKey);
        const collapsed = shelfFolderExpandedById[stateKey] === false;
        const visibleRows = collapsed
          ? routeThreadOnly(folder.threads, peekRouteThreadKey)
          : folder.threads;
        const snoozePartition =
          shelf === "working"
            ? partitionSnoozeableFolderThreads(folder.threads, {
                now: partition.snoozeNow,
                supportsSnooze: (environmentId) => serverConfigs.has(environmentId),
                canOperate: (environmentId) =>
                  readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
              })
            : null;
        const canWake =
          shelf === "snoozed" &&
          folder.threads.some(
            (thread) =>
              serverConfigs.has(thread.environmentId) &&
              readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
          );
        return {
          group: folder.group,
          collapsed,
          totalCount: folder.threads.length,
          allThreads: folder.threads,
          threads: visibleRows,
          canSnooze: (snoozePartition?.snoozeable.length ?? 0) > 0,
          snoozeEnvironmentId:
            snoozePartition?.snoozeable[0]?.environmentId ?? folder.group.environmentId,
          canWake,
        };
      }),
      ungroupedThreads,
    };
  };
  const workingShelfFolders = buildShelfProjectFolders(
    "working",
    workingShelfExpanded,
    visibleWorkingThreads,
    routeRowThreadKey,
  );
  const snoozedShelfFolders = buildShelfProjectFolders(
    "snoozed",
    snoozedShelfExpanded,
    visibleSnoozedThreads,
    shelfRouteThreadKey,
  );
  const waitingOnShelfFolders = buildShelfProjectFolders(
    "waiting-on",
    waitingOnShelfExpanded,
    visibleWaitingOnThreads,
    shelfRouteThreadKey,
  );
  const scheduledShelfFolders = buildShelfProjectFolders(
    "scheduled",
    scheduledShelfExpanded,
    visibleScheduledThreads,
    shelfRouteThreadKey,
  );
  const settledShelfFolders = buildShelfProjectFolders(
    "settled",
    settledShelfExpanded,
    renderedSettledThreads,
    shelfRouteThreadKey,
  );
  const flattenShelfThreads = (
    shelfFolders: ReturnType<typeof buildShelfProjectFolders>,
    fallback: readonly EnvironmentThreadShell[],
  ): readonly EnvironmentThreadShell[] =>
    shelfFolders !== null
      ? [
          ...shelfFolders.folders.flatMap((folder) => folder.threads),
          ...shelfFolders.ungroupedThreads,
        ]
      : fallback;
  const shelfListedWorkingThreads = flattenShelfThreads(workingShelfFolders, visibleWorkingThreads);
  const shelfListedWaitingOnThreads = flattenShelfThreads(
    waitingOnShelfFolders,
    visibleWaitingOnThreads,
  );
  const shelfListedScheduledThreads = flattenShelfThreads(
    scheduledShelfFolders,
    visibleScheduledThreads,
  );
  const shelfListedSnoozedThreads = flattenShelfThreads(snoozedShelfFolders, visibleSnoozedThreads);
  const shelfListedSettledThreads = flattenShelfThreads(
    settledShelfFolders,
    renderedSettledThreads,
  );
  const projectFolders =
    groupMode !== "project" || folderGroups === null
      ? null
      : (() => {
          const grouped = groupSidebarThreadsByProject(
            folderGroups,
            filteredActiveThreads,
            triageFilter === "all" && threadTagFilter === null ? keepEmpty : () => false,
          );
          const ordered = urgencyOrder
            ? sortProjectFoldersByUrgency(grouped, partition.snoozeNow, localLastVisitedAtById)
            : grouped;
          return ordered.map((folder) => {
            const doneOnly = isSidebarGroupDoneOnly(
              folder.threads,
              partition.snoozeNow,
              localLastVisitedAtById,
            );
            const collapsed =
              autoCollapseDone && doneOnly
                ? !autoCollapseOpenedKeys.has(folder.group.projectKey)
                : !resolveProjectExpanded(
                    projectExpandedById,
                    sidebarFolderExpansionKeys(folder.group),
                  );
            const folderSnoozePartition = partitionSnoozeableFolderThreads(folder.threads, {
              now: partition.snoozeNow,
              supportsSnooze: (environmentId) => serverConfigs.has(environmentId),
              canOperate: (environmentId) =>
                readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
            });
            return {
              group: folder.group,
              doneOnly,
              collapsed,
              totalCount: folder.threads.length,
              allThreads: folder.threads,
              canSnooze: folderSnoozePartition.snoozeable.length > 0,
              snoozeEnvironmentId:
                folderSnoozePartition.snoozeable[0]?.environmentId ?? folder.group.environmentId,
              // A closed folder still shows the open thread, and hints at the rest.
              threads: collapsed
                ? routeThreadOnly(folder.threads, routeRowThreadKey)
                : folder.threads,
              hiddenThreads: collapsed
                ? folder.threads.filter((thread) => threadShellKey(thread) !== routeRowThreadKey)
                : EMPTY_THREADS,
            };
          });
        })();
  const statusGroups =
    groupMode !== "status"
      ? null
      : groupThreadsByStatus(
          filteredActiveThreads,
          partition.snoozeNow,
          localLastVisitedAtById,
        ).map((bucket) => {
          const doneOnly = bucket.key === "done";
          const statusRowId = sidebarStatusGroupRowId(bucket.key);
          const collapsed =
            autoCollapseDone && doneOnly
              ? !autoCollapseOpenedKeys.has(statusRowId)
              : statusGroupExpandedById[bucket.key] === false;
          const visibleRows = collapsed
            ? routeThreadOnly(bucket.threads, routeRowThreadKey)
            : bucket.threads;
          return {
            key: bucket.key,
            doneOnly,
            collapsed,
            totalCount: bucket.threads.length,
            allThreads: bucket.threads,
            threads: visibleRows,
            hiddenCount: collapsed ? Math.max(0, bucket.threads.length - visibleRows.length) : 0,
          };
        });
  const orderedThreads = [
    ...pinnedThreads,
    ...(projectFolders !== null
      ? projectFolders.flatMap((folder) => folder.threads)
      : statusGroups !== null
        ? statusGroups.flatMap((bucket) => bucket.threads)
        : filteredActiveThreads),
    ...shelfListedWorkingThreads,
    ...shelfListedWaitingOnThreads,
    ...shelfListedScheduledThreads,
    ...shelfListedSnoozedThreads,
    ...shelfListedSettledThreads,
  ];
  const sectionByThreadKey = new Map<string, SidebarSection>();
  for (const [list, section] of [
    [pinnedThreads, "pinned"],
    [activeThreads, "active"],
    [workingThreads, "working"],
    [waitingOnThreads, "waiting-on"],
    [scheduledThreads, "scheduled"],
    [snoozedThreads, "snoozed"],
    [settledThreads, "settled"],
  ] as const) {
    for (const thread of list) sectionByThreadKey.set(threadShellKey(thread), section);
  }
  return {
    ...partition,
    threads,
    workingShelfEnabled,
    scheduledShelfEnabled,
    triageCounts,
    filteredActiveThreads,
    searchableThreads: [
      ...pinnedThreads,
      ...activeThreads,
      ...workingThreads,
      ...waitingOnThreads,
      ...scheduledThreads,
      ...snoozedThreads,
      ...settledThreads,
    ],
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    hiddenSettledCount: Math.max(0, settledCount - visibleSettledThreads.length),
    showMoreSettled: () =>
      setSettledTail((current) => ({
        scopeKey: current.scopeKey,
        count: current.count + THREAD_LIST_SETTLED_PAGE_COUNT,
      })),
    settledShelfExpanded,
    toggleSettledShelf: () => setSettledShelfExpanded((value) => !value),
    snoozedShelfExpanded,
    toggleSnoozedShelf: () => setSnoozedShelfExpanded((value) => !value),
    waitingOnShelfExpanded,
    toggleWaitingOnShelf: () => setWaitingOnShelfExpanded((value) => !value),
    scheduledShelfExpanded,
    toggleScheduledShelf: () => setScheduledShelfExpanded((value) => !value),
    workingShelfExpanded,
    toggleWorkingShelf: () => setWorkingShelfExpanded((value) => !value),
    projectFolders,
    statusGroups,
    workingShelfFolders,
    waitingOnShelfFolders,
    scheduledShelfFolders,
    snoozedShelfFolders,
    settledShelfFolders,
    toggleProjectFolder: (group: SidebarProjectSnapshot) => {
      const keys = sidebarFolderExpansionKeys(group);
      setProjectExpanded(keys, !resolveProjectExpanded(projectExpandedById, keys));
    },
    toggleStatusGroup: (bucketKey: SidebarStatusBucketKey) => {
      setStatusGroupExpanded(bucketKey, statusGroupExpandedById[bucketKey] === false);
    },
    toggleShelfProjectFolder: (shelf: SidebarShelfKey, group: SidebarProjectSnapshot) => {
      const key = sidebarShelfFolderStateKey(shelf, group.projectKey);
      setShelfFolderExpanded(key, shelfFolderExpandedById[key] === false);
    },
    renderedSettledThreads,
    shelfListedSettledThreads,
    shelfListedWaitingOnThreads,
    shelfListedScheduledThreads,
    shelfListedSnoozedThreads,
    shelfListedWorkingThreads,
    orderedThreadKeys: orderedThreads.map(threadShellKey),
    threadByKey: new Map(orderedThreads.map((thread) => [threadShellKey(thread), thread] as const)),
    settledThreadKeys: new Set(settledThreads.map(threadShellKey)),
    workingThreadKeys: new Set(workingThreads.map(threadShellKey)),
    waitingOnThreadKeys: new Set(waitingOnThreads.map(threadShellKey)),
    scheduledThreadKeys: new Set(scheduledThreads.map(threadShellKey)),
    snoozedThreadKeys: new Set(snoozedThreads.map(threadShellKey)),
    sectionByThreadKey,
    pinnedKeys: pinnedThreads.map(threadShellKey),
    activeKeys: activeThreads.map(threadShellKey),
    pinnedKeysById: new Map(
      threads.map((thread) => [threadShellKey(thread), thread.pinOrderKey ?? null] as const),
    ),
    activeKeysById: new Map([
      ...threads.map((thread) => [threadShellKey(thread), thread.activeOrderKey ?? null] as const),
      ...activeThreads.map(
        (thread) =>
          [
            threadShellKey(thread),
            workingShelfEnabled
              ? inboxThreadSortKey(thread, partition.inboxReturnAt(thread))
              : activeThreadSortKey(thread),
          ] as const,
      ),
    ]),
  };
}

function partitionSidebarThreads(input: SidebarThreadPartitionInput) {
  const {
    threads,
    scopedProjectKeys,
    scopedThreadTags,
    excludedProjectKeys,
    excludedThreadTags,
    scratchProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    optimisticDrop,
    workingShelfEnabled,
    scheduledShelfEnabled,
    scheduledTaskByThreadKey,
    oldestFirst,
    sortActiveBySend,
  } = input;
  const preciseNow = new Date().toISOString();
  const visible = filterSidebarV2VisibleThreads(threads, scopedProjectKeys, delegatedUnderParent, {
    scopedThreadTags,
    excludedProjectKeys,
    excludedThreadTags,
    scratchProjectKeys,
    threadTagFilter: input.threadTagFilter,
    effectiveTagsByProjectRefKey: input.effectiveTagsByProjectRefKey,
  });
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? threads : null);
  const pinned: EnvironmentThreadShell[] = [];
  const active: EnvironmentThreadShell[] = [];
  const working: EnvironmentThreadShell[] = [];
  const inbox = (thread: EnvironmentThreadShell, manuallyMoved = false) =>
    workingShelfEnabled &&
    (manuallyMoved ? isThreadWorking(thread) : inboxObservation.isWorking(thread))
      ? working
      : active;
  const snoozed: EnvironmentThreadShell[] = [];
  const waitingOn: EnvironmentThreadShell[] = [];
  const scheduled: EnvironmentThreadShell[] = [];
  const settled: EnvironmentThreadShell[] = [];
  const draggableThreadKeys = resolveSidebarReorderableThreadKeys({
    threads: visible,
    serverConfigs,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
  });
  for (const thread of visible) {
    const serverConfig = serverConfigs.get(thread.environmentId);
    const configLoaded = serverConfig !== undefined;
    const supportsWaitingOn = serverConfig?.environment?.capabilities?.threadWaitingOn === true;
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (optimisticDrop?.key === threadKey) {
      const projected = applySidebarThreadDrop(
        thread,
        optimisticDrop.section,
        optimisticDrop.occurredAt,
        optimisticDrop.assignedKeys.get(threadKey),
      );
      (optimisticDrop.section === "pinned"
        ? pinned
        : optimisticDrop.section === "waiting-on"
          ? waitingOn
          : optimisticDrop.section === "settled"
            ? settled
            : inbox(projected, true)
      ).push(
        (() => {
          let next = optimisticDrop.clearsSnooze
            ? projected
            : { ...projected, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil };
          if (!optimisticDrop.clearsWaitingOn) {
            next = {
              ...next,
              waitingOnAt: thread.waitingOnAt ?? null,
              waitingOnReason: thread.waitingOnReason ?? null,
            };
          }
          return next;
        })(),
      );
    } else {
      const boundScheduled = scheduledTaskByThreadKey.get(threadKey);
      const isScheduledCandidate =
        scheduledShelfEnabled &&
        boundScheduled !== undefined &&
        !isScheduledThreadNeedingAttention(thread);
      const section = resolveSidebarThreadSection({
        snoozed: configLoaded && effectiveSnoozed(thread, { now: preciseNow }),
        scheduled: isScheduledCandidate,
        waitingOn: supportsWaitingOn && effectiveWaitingOn(thread),
        settled: configLoaded && thread.settledOverride === "settled",
        pinned: thread.pinnedAt != null,
      });
      (section === "snoozed"
        ? snoozed
        : section === "scheduled"
          ? scheduled
          : section === "waiting-on"
            ? waitingOn
            : section === "settled"
              ? settled
              : section === "pinned"
                ? pinned
                : inbox(thread)
      ).push(thread);
    }
  }
  // Availability gates dragging only; sorting must stay consistent across clients.
  const sortedPinned = sortPinnedThreadsForSidebar(pinned);
  const sortedActive = workingShelfEnabled
    ? sortInboxThreadsByReturn(active, inboxObservation.returnedAt, { oldestFirst })
    : oldestFirst
      ? sortActiveBySend
        ? sortWorkingThreadsBySend(active, { oldestFirst: true })
        : sortInboxThreadsByReturn(active, undefined, { oldestFirst: true })
      : sortActiveBySend
        ? sortWorkingThreadsBySend(active)
        : sortThreadsForSidebar(active);
  return {
    pinnedThreads:
      optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
        ? sortedPinned
        : orderItemsByPreferredIds({
            items: sortedPinned,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    draggableThreadKeys,
    activeThreads:
      optimisticDrop?.section !== "active" || optimisticDrop.order === null
        ? sortedActive
        : orderItemsByPreferredIds({
            items: sortedActive,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    workingThreads: sortWorkingThreadsBySend(working),
    waitingOnThreads: sortWaitingOnThreads(waitingOn),
    scheduledThreads: scheduled.toSorted((left, right) => {
      const leftTask = scheduledTaskByThreadKey.get(threadShellKey(left))?.task;
      const rightTask = scheduledTaskByThreadKey.get(threadShellKey(right))?.task;
      if (leftTask && rightTask) {
        const cmp = compareScheduledTasksSoonest(leftTask, rightTask);
        if (cmp !== 0) return cmp;
      }
      return left.id.localeCompare(right.id);
    }),
    snoozedThreads: snoozed.toSorted(
      (left, right) =>
        firstValidTimestampMs(left.snoozedUntil ?? null) -
        firstValidTimestampMs(right.snoozedUntil ?? null),
    ),
    settledThreads: sortSettledThreads(settled),
    visibleThreads: visible,
    snoozeNow: preciseNow,
    inboxReturnAt: inboxObservation.returnedAt,
  };
}

function isOptimisticDropReleased(input: {
  readonly optimisticDrop: SidebarOptimisticDrop;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly pinnedKeys: readonly string[];
  readonly activeKeys: readonly string[];
  readonly now: string;
}): boolean {
  const { optimisticDrop, threads, pinnedKeys, activeKeys, now } = input;
  const canonicalByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const thread = canonicalByKey.get(optimisticDrop.key);
  if (thread === undefined || thread.archivedAt !== null) {
    return true;
  }
  const canonicalSection = effectiveSnoozed(thread, { now })
    ? "snoozed"
    : effectiveWaitingOn(thread)
      ? "waiting-on"
      : thread.settledOverride === "settled"
        ? "settled"
        : thread.pinnedAt != null
          ? "pinned"
          : "active";
  if (
    canonicalSection !== optimisticDrop.sourceSection &&
    canonicalSection !== optimisticDrop.section
  ) {
    return true;
  }
  if (optimisticDrop.order === null) {
    // Settle/Wait-On emit unpin/unsnooze too; hold projected fields and sort times until the move completes.
    if (
      canonicalSection === optimisticDrop.section &&
      thread.pinnedAt == null &&
      (!optimisticDrop.clearsSnooze || thread.snoozedUntil == null) &&
      (!optimisticDrop.clearsWaitingOn || thread.waitingOnAt == null)
    ) {
      return true;
    }
    return false;
  }
  if (canonicalSection !== optimisticDrop.section) return false;
  if (optimisticDrop.clearsSnooze && thread.snoozedUntil != null) return false;
  if (optimisticDrop.clearsWaitingOn && thread.waitingOnAt != null) return false;
  const destinationKeys = optimisticDrop.section === "pinned" ? pinnedKeys : activeKeys;
  const canonicalDestination = destinationKeys.flatMap((key) => {
    const canonical = canonicalByKey.get(key);
    return canonical === undefined ? [] : [canonical];
  });
  const keyByThread = new Map(
    canonicalDestination.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      (optimisticDrop.section === "pinned" ? thread.pinOrderKey : thread.activeOrderKey) ?? null,
    ]),
  );
  const heldOrder = optimisticDrop.order;
  const heldKeys = new Set(heldOrder);
  const membershipChanged =
    destinationKeys.length !== heldOrder.length ||
    destinationKeys.some((key) => !heldKeys.has(key));
  const foreignKeyLanded = destinationKeys.some((threadKey) => {
    const currentKey = keyByThread.get(threadKey) ?? null;
    if (currentKey === (optimisticDrop.keysAtDrop.get(threadKey) ?? null)) return false;
    return currentKey !== optimisticDrop.assignedKeys.get(threadKey);
  });
  const allAssignmentsLanded = [...optimisticDrop.assignedKeys].every(
    ([threadKey, orderKey]) => keyByThread.get(threadKey) === orderKey,
  );
  return membershipChanged || foreignKeyLanded || allAssignmentsLanded;
}

// Build maps in a hook so the compiler can prove they are frozen and cache them.
function useSidebarLookups() {
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const serverConfigs = useServerConfigs();
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const projectGroups = useSidebarProjectGroups();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectDisplayNameByKey = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjectRefs.map(
        (project) => [`${project.environmentId}:${project.projectId}`, group.displayName] as const,
      ),
    ),
  );
  const projectGroupByScopeKey = new Map(
    projectGroups.map((project) => [project.projectKey, project] as const),
  );
  // Built from projects alone, not the sidebar's groups, which are rebuilt on every thread update
  // and would hand every row new arrays.
  const projectIconFallbacksByKey = new Map(
    buildProjectGroups({
      projects,
      settings: groupingSettings,
      preferredEnvironmentId: primaryEnvironmentId,
      groupScratchProjects: true,
    }).flatMap((group) => {
      const members = group.members.map((member) => member.project);
      return members.flatMap((member) => {
        const fallbacks = memberIconFallbacks(members, group.representative, member);
        return fallbacks.length > 0
          ? [[`${member.environmentId}:${member.id}`, fallbacks] as const]
          : [];
      });
    }),
  );
  return {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectGroupByScopeKey,
    projectIconFallbacksByKey,
  };
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  return threads.every((thread) =>
    triage
      ? threadTriagePermitted(thread.environmentId)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  if (canOperateThreads(threads, triage)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Thread action unavailable")),
    description: m(msg("This connection cannot change one or more selected threads.")),
  });
  return false;
}

const SIDEBAR_DRAG_DISTANCE = 6;

// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const SIDEBAR_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

const SIDEBAR_DRAG_LABEL_HEIGHT = 24;

const threadSearchResultId = (index: number) => `sidebar-thread-search-result-${index}`;

// Continuations that outlive a render read the open thread from the router.
function readRouteThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReveal }) {
  const gt = useGT();
  const messages = useMessages();
  const {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectGroupByScopeKey,
    projectIconFallbacksByKey,
  } = useSidebarLookups();
  const delegatedUnderParent = useDelegatedUnderParent();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    waitOnThread,
    clearWaitingOnThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    turnThreadIntoProject,
    moveThreadToProject,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread,
    archiveThread,
    deleteThread,
  } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy path`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy branch`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy thread ID`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const boringSidebarEnabled = useClientSettings((settings) => settings.boringSidebarEnabled);
  const folderRowsMultiline = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const persistedGroupMode = useUiStateStore((store) => store.sidebarGroupMode);
  const setSidebarGroupMode = useUiStateStore((store) => store.setSidebarGroupMode);
  const sidebarUrgencyOrder = useUiStateStore((store) => store.sidebarUrgencyOrder);
  const setSidebarUrgencyOrder = useUiStateStore((store) => store.setSidebarUrgencyOrder);
  const sidebarAutoCollapseDone = useUiStateStore((store) => store.sidebarAutoCollapseDone);
  const setSidebarAutoCollapseDone = useUiStateStore((store) => store.setSidebarAutoCollapseDone);
  const sidebarOldestFirst = useUiStateStore((store) => store.sidebarOldestFirst);
  const setSidebarOldestFirst = useUiStateStore((store) => store.setSidebarOldestFirst);
  const sidebarQueuePreferencesSyncedAt = useUiStateStore(
    (store) => store.sidebarQueuePreferencesSyncedAt,
  );
  const setSidebarQueuePreferencesSyncedAt = useUiStateStore(
    (store) => store.setSidebarQueuePreferencesSyncedAt,
  );
  const updateSidebarServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "sidebar queue preferences",
    reportFailure: false,
  });
  const setProjectsExpandedBatch = useUiStateStore((store) => store.setProjectsExpandedBatch);
  const setStatusGroupsExpandedBatch = useUiStateStore(
    (store) => store.setStatusGroupsExpandedBatch,
  );
  const setShelfFoldersExpandedBatch = useUiStateStore(
    (store) => store.setShelfFoldersExpandedBatch,
  );
  const groupMode = resolveEffectiveSidebarGroupMode(persistedGroupMode, boringSidebarEnabled);
  const isGroupedMode = groupMode !== "flat";
  const [rawTriageFilter, setTriageFilter] = useState<SidebarTriageFilter>("all");
  const triageFilter: SidebarTriageFilter = groupMode === "flat" ? "all" : rawTriageFilter;
  const [autoCollapseOpenedKeys, setAutoCollapseOpenedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [moveDialogThreadRef, setMoveDialogThreadRef] = useState<ScopedThreadRef | null>(null);
  const [organizeNoProjectOpen, setOrganizeNoProjectOpen] = useState(false);
  const lastGPressAtRef = useRef(0);
  const scratchProjectKeys = buildScratchProjectKeySet(projectGroups);
  const storedRowLayout = useClientSettings((settings) => settings.sidebarRowLayout);
  const newThreadContext = useHandleNewThread();
  // Row callbacks capture only the handler; the rest of the context changes with the route.
  const { handleNewThread } = newThreadContext;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const acknowledgeWoke = useAcknowledgeThreadWoke();
  // A Settings or Usage modal keeps the thread behind it current.
  const { shownTarget: routeTarget, modalOpen } = useShownThreadRouteTarget();
  // Read matches, not location, so this agrees with the params routeTarget reads.
  const routeUtilityPathname = useMatches({
    select: (matches) =>
      matches.find((match) => isSidebarUtilityPage(match.pathname))?.pathname ?? null,
  });
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const environmentMachineById = useEnvironmentMachines();
  const projectGroupsRef = useRef(projectGroups);
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setPersistedProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const persistedProjectTagExclusion = useUiStateStore((store) => store.sidebarProjectTagExclusion);
  const setPersistedProjectTagExclusion = useUiStateStore(
    (store) => store.setSidebarProjectTagExclusion,
  );
  const togglePersistedExcludedProjectTag = useUiStateStore(
    (store) => store.toggleSidebarExcludedProjectTag,
  );
  const sidebarProjectScopeActiveOnly = useUiStateStore(
    (store) => store.sidebarProjectScopeActiveOnly,
  );
  const setSidebarProjectScopeActiveOnly = useUiStateStore(
    (store) => store.setSidebarProjectScopeActiveOnly,
  );
  const sidebarThreadTagFilter = useUiStateStore((store) => store.sidebarThreadTagFilter);
  const setSidebarThreadTagFilter = useUiStateStore((store) => store.setSidebarThreadTagFilter);
  const {
    tagsByProjectKey,
    autoRules: projectTagAutoRules,
    applySuggestedBundles,
  } = useProjectTags();
  const [dismissedSuggestSignature, setDismissedSuggestSignature] = useState<string | null>(null);
  const [projectScopeMenuState, dispatchProjectScopeMenu] = useReducer(
    reduceSidebarProjectScopeMenuState,
    { open: false, query: "" },
  );
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  // Hold dropped rows until server placement is confirmed; block another pickup from replacing the hold.
  const [optimisticDrop, setOptimisticDrop] = useState<SidebarOptimisticDrop | null>(null);
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const [searchHighlightKey, setSearchHighlightKey] = useState<string | null>(null);
  const [scrollActiveSearchResult, setScrollActiveSearchResult] = useState(true);
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const { entries: connectedScheduledTasks } = useConnectedScheduledTasks(connectedEnvironmentIds);
  const { collisionsByScopedThreadKey } = useConnectedTouches(connectedEnvironmentIds);
  const scheduledTaskByThreadKey = new Map<
    string,
    { readonly task: ScheduledTask; readonly timeZone: string | undefined }
  >();
  for (const entry of connectedScheduledTasks) {
    if (!entry.task.enabled || entry.task.threadId === null) continue;
    const key = scopedThreadKey(scopeThreadRef(entry.environmentId, entry.task.threadId));
    const existing = scheduledTaskByThreadKey.get(key);
    if (!existing || compareScheduledTasksSoonest(entry.task, existing.task) < 0) {
      scheduledTaskByThreadKey.set(key, { task: entry.task, timeZone: entry.timeZone });
    }
  }
  const projectsRef = useRef(projects);
  const serverConfigsRef = useRef(serverConfigs);
  const connectedEnvironmentIdsRef = useRef(connectedEnvironmentIds);
  const primaryEnvironmentIdRef = useRef(primaryEnvironmentId);
  const queuePendingFileDrop = useSidebarPendingFileDropStore((s) => s.queuePendingFileDrop);
  const clearPendingFileDrop = useSidebarPendingFileDropStore((s) => s.clearPendingFileDrop);
  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);
  const canOperateRenamingThread = useEnvironmentScope(
    renamingThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  // Losing operate access cancels the rename without committing the title, so
  // the editor does not return and take focus when access comes back.
  if (renamingThreadRef !== null && !canOperateRenamingThread) setRenamingThreadRef(null);
  const renamingThreadKey =
    renamingThreadRef !== null && canOperateRenamingThread
      ? scopedThreadKey(renamingThreadRef)
      : null;
  const [renamingTitle, setRenamingTitle] = useState("");
  const renamingOriginalTitleRef = useRef("");
  const settlingThreadKeysRef = useRef(new Set<string>());
  const threadListRef = useRef<HTMLUListElement | null>(null);
  const searchResultsListRef = useRef<HTMLUListElement | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  const dragLabelOffsetRef = useRef(0);
  const listMotionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const [dragState, setDragState] = useState<{
    readonly activeKey: string;
    readonly activeSection: SidebarSection;
    readonly occurredAt: string;
    readonly activationY: number | null;
    readonly targetSection: SidebarSection | null;
    readonly contextDrag: boolean;
  } | null>(null);
  const dragSensorRef = useRef<SidebarPointerSensor | null>(null);
  const contextDragKeyRef = useRef<string | null>(null);
  const dragScrollRef = useRef<{
    readonly viewport: Element;
    readonly top: number;
    readonly labelHeight: number;
    outside: boolean;
  } | null>(null);
  const [actionSweep, setActionSweep] = useState<{
    action: SidebarSweepAction;
    keys: ReadonlySet<string>;
  } | null>(null);
  const snoozingThreadKeysRef = useRef(new Set<string>());
  const markingWaitingOnThreadKeysRef = useRef(new Set<string>());
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const openAddProjectCommandPalette = () => {
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "add-project" });
  };
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;

  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const scopeGroups = pickableProjectGroups(projectGroups);
  const archivedProjectKeys = new Set(
    projectGroups.filter((project) => project.archived).map((project) => project.projectKey),
  );
  const chosenProjectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  }).filter((key) => !archivedProjectKeys.has(key));
  const chosenProjectGroups = scopeGroups.filter((project) =>
    chosenProjectScopeKeys.includes(project.projectKey),
  );
  const chosenScopeProjectKeys =
    chosenProjectGroups.length === 0
      ? null
      : new Set(
          chosenProjectGroups.flatMap((project) =>
            project.memberProjectRefs.map(
              (projectRef) => `${projectRef.environmentId}:${projectRef.projectId}`,
            ),
          ),
        );
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  const threads = useQuietThreadShells(isSearchingThreads);
  const promotingDraftThreadKeys = usePromotingDraftThreadKeys();
  const draftThreadsByThreadKey = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const pendingDraftTagsByThreadKey = new Map<string, readonly string[]>();
  for (const session of Object.values(draftThreadsByThreadKey)) {
    if (!session.tags || session.tags.length === 0) continue;
    const ref = session.promotedTo ?? scopeThreadRef(session.environmentId, session.threadId);
    pendingDraftTagsByThreadKey.set(scopedThreadKey(ref), session.tags);
  }
  const listedThreads =
    promotingDraftThreadKeys.length === 0
      ? threads
      : threads.map((thread) =>
          promotingDraftThreadKeys.includes(threadShellKey(thread))
            ? asLaunchingThread(thread)
            : thread,
        );
  const listedThreadsWithPendingTags =
    pendingDraftTagsByThreadKey.size === 0
      ? listedThreads
      : listedThreads.map((thread) => {
          const pendingTags = pendingDraftTagsByThreadKey.get(threadShellKey(thread));
          if (!pendingTags) return thread;
          const mergedTags = normalizeProjectTags([...(thread.tags ?? []), ...pendingTags]);
          return mergedTags.length === (thread.tags?.length ?? 0)
            ? thread
            : { ...thread, tags: mergedTags };
        });
  const tagCandidates = scopeGroups.map(projectSnapshotToTagCandidate);
  const effectiveTagsByProjectKey = new Map(
    tagCandidates.map(
      (candidate) =>
        [
          candidate.projectKey,
          resolveEffectiveProjectTags(candidate, tagsByProjectKey, projectTagAutoRules),
        ] as const,
    ),
  );
  const effectiveTagsByProjectRefKey = new Map<string, readonly string[]>();
  for (const group of scopeGroups) {
    const groupTags = effectiveTagsByProjectKey.get(group.projectKey) ?? EMPTY_PROJECT_TAGS;
    if (groupTags.length === 0) continue;
    for (const memberRef of group.memberProjectRefs) {
      effectiveTagsByProjectRefKey.set(
        `${memberRef.environmentId}:${memberRef.projectId}`,
        groupTags,
      );
    }
  }
  const tagSummaries = collectProjectTagSummaries(
    tagCandidates,
    tagsByProjectKey,
    projectTagAutoRules,
  );
  const allKnownProjectTags = tagSummaries.map((summary) => summary.tag);
  const chosenActiveScopeTags = resolveActiveProjectTags(chosenProjectScopeKeys, tagSummaries);
  const chosenScopedThreadTags =
    chosenActiveScopeTags.length > 0
      ? new Set(chosenActiveScopeTags.map((tag) => tag.toLowerCase()))
      : null;
  const untaggedProjectKeys = collectUntaggedProjectKeys(
    tagCandidates,
    tagsByProjectKey,
    projectTagAutoRules,
  );
  const chosenExcludedProjectTags = resolveExcludedProjectTags(
    persistedProjectTagExclusion,
    tagSummaries,
  );
  const allProjectTagCandidates = projectGroups.map(projectSnapshotToTagCandidate);
  const chosenExcludedProjectGroupKeySet = resolveExcludedProjectKeys(
    allProjectTagCandidates,
    tagsByProjectKey,
    projectTagAutoRules,
    chosenExcludedProjectTags,
  );
  const chosenExcludedProjectRefKeys =
    chosenExcludedProjectGroupKeySet.size > 0
      ? new Set(
          projectGroups
            .filter((project) => chosenExcludedProjectGroupKeySet.has(project.projectKey))
            .flatMap((project) =>
              project.memberProjectRefs.map(
                (projectRef) => `${projectRef.environmentId}:${projectRef.projectId}`,
              ),
            ),
        )
      : null;
  const chosenExcludedThreadTags =
    chosenExcludedProjectTags.length > 0
      ? new Set(chosenExcludedProjectTags.map((tag) => tag.toLowerCase()))
      : null;
  const nonSettledProjectRefKeys = new Set<string>();
  for (const thread of listedThreadsWithPendingTags) {
    if (thread.archivedAt !== null) continue;
    const configLoaded = serverConfigs.has(thread.environmentId);
    if (configLoaded && thread.settledOverride === "settled") continue;
    nonSettledProjectRefKeys.add(`${thread.environmentId}:${thread.projectId}`);
  }
  const activeProjectKeySet = new Set(
    scopeGroups
      .filter((project) =>
        project.memberProjectRefs.some((ref) =>
          nonSettledProjectRefKeys.has(`${ref.environmentId}:${ref.projectId}`),
        ),
      )
      .map((project) => project.projectKey),
  );
  const hasSettledOnlyProjects = scopeGroups.some(
    (project) => !project.isScratch && !activeProjectKeySet.has(project.projectKey),
  );
  const routeRowThreadKey =
    routeThreadRef === null
      ? null
      : scopedThreadKey(resolveListedAncestorThreadRef(routeThreadRef, threads));
  // The open draft's first send names its thread in place; a finalized draft reached by
  // navigation resolves through its redirect instead, and still reveals.
  const routeKeyInPlace = routeDraftThread?.promotedTo != null;
  // An unsent draft or a utility page such as Pull Requests lists no row but is
  // still a route, so returning to the previous thread counts as a new route;
  // null is left for Settings' gap.
  const routeRevealKey =
    routeRowThreadKey ??
    (routeTarget?.kind === "draft"
      ? `draft:${routeTarget.draftId}`
      : routeUtilityPathname === null
        ? null
        : `page:${routeUtilityPathname}`);

  // History, the palette and links can open a thread the scope hides or the list
  // scrolled away; a remount starts at the top, so each mount scrolls to the open
  // thread once. Render decides the widening, so the first frame of the new route
  // already lists the row; the active row's ref callback scrolls to it.
  const { widensScope: revealWidensScope } = resolveSidebarRouteReveal({
    reveal: routeReveal,
    routeKey: routeRevealKey,
    routeKeyInPlace,
    isSearching: isSearchingThreads,
    scopedProjectKeys: chosenScopeProjectKeys,
    scopedThreadTags: chosenScopedThreadTags,
    excludedProjectKeys: chosenExcludedProjectRefKeys,
    excludedThreadTags: chosenExcludedThreadTags,
    scratchProjectKeys,
    delegatedUnderParent,
    // An unsent draft's key names no thread, so it never scans the list.
    findThread: (key) =>
      key === routeRowThreadKey
        ? listedThreadsWithPendingTags.find((candidate) => threadShellKey(candidate) === key)
        : undefined,
  });
  const projectScopeKeys = revealWidensScope ? [] : chosenProjectScopeKeys;
  const activeScopeTags = revealWidensScope ? [] : chosenActiveScopeTags;
  const scopedThreadTags = revealWidensScope ? null : chosenScopedThreadTags;
  const projectTagExclusion = revealWidensScope ? null : persistedProjectTagExclusion;
  const excludedProjectTags = revealWidensScope ? [] : chosenExcludedProjectTags;
  const isUntaggedExclusion =
    projectTagExclusion?.mode === "untagged" && excludedProjectTags.length > 0;
  const isExplicitTagsExclusion =
    projectTagExclusion?.mode === "tags" && excludedProjectTags.length > 0;
  const hasActiveProjectTagExclusion = isUntaggedExclusion || isExplicitTagsExclusion;
  const excludedProjectGroupKeySet = revealWidensScope
    ? EMPTY_STRING_SET
    : chosenExcludedProjectGroupKeySet;
  const excludedProjectRefKeys = revealWidensScope ? null : chosenExcludedProjectRefKeys;
  const excludedThreadTags = revealWidensScope ? null : chosenExcludedThreadTags;
  const projectScopeKey =
    projectScopeKeys.length > 0
      ? projectScopeKeys.join("\n")
      : isUntaggedExclusion
        ? "exclude:__untagged__"
        : isExplicitTagsExclusion
          ? `exclude:${excludedProjectTags.map((tag) => tag.toLowerCase()).join("\n")}`
          : null;
  // The widened scope outlives the reveal, so it is written back to the persisted
  // scope. Route changes arrive from history, links and the palette, and only this
  // component holds the project groups that decide a widening, so no single
  // navigation handler can make the write.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes a route reveal's widened project scope back to the persisted sidebar scope and clears selection
  useEffect(() => {
    if (!revealWidensScope) return;
    clearSelection();
    setPersistedProjectScopeKeys([]);
  }, [clearSelection, revealWidensScope, setPersistedProjectScopeKeys]);
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRevealKey, routeKeyInPlace);
  // A selection made under one scope can hold threads the next scope hides, and an explicit
  // scope choice supersedes any uncompleted route reveal (for example when the open thread is
  // hidden by a triage or tag filter).
  const setProjectScopeKeys = (keys: readonly string[]) => {
    completeSidebarRouteReveal(routeReveal);
    clearSelection();
    setPersistedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  };
  const setProjectTagExclusion = (exclusion: ProjectTagExclusion | null) => {
    completeSidebarRouteReveal(routeReveal);
    clearSelection();
    setPersistedProjectTagExclusion(exclusion);
    scrollSidebarToTop(sidebarContentRef.current);
  };
  const toggleProjectScopeKey = (key: string) => {
    const baseKeys = hasActiveProjectTagExclusion
      ? scopeGroups
          .filter((group) => !group.isScratch && !excludedProjectGroupKeySet.has(group.projectKey))
          .map((group) => group.projectKey)
      : projectScopeKeys;
    setProjectScopeKeys(
      baseKeys.includes(key)
        ? baseKeys.filter((candidate) => candidate !== key)
        : [...baseKeys, key],
    );
  };
  const toggleExcludedProjectTag = (tag: string) => {
    completeSidebarRouteReveal(routeReveal);
    clearSelection();
    togglePersistedExcludedProjectTag(tag, allKnownProjectTags);
    scrollSidebarToTop(sidebarContentRef.current);
  };
  const [showBackgroundThreads, setShowBackgroundThreads] = useState(false);
  const [departingThreadKey, setDepartingThreadKey] = useState<string | null>(null);
  if (departingThreadKey !== null && departingThreadKey !== routeThreadKey) {
    setDepartingThreadKey(null);
  }
  const departRouteThread = (threadKey: string) => setDepartingThreadKey(threadKey);
  const stayOnRouteThread = (threadKey: string) =>
    setDepartingThreadKey((current) => (current === threadKey ? null : current));
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const activeProjectTag = resolveActiveProjectTag(projectScopeKeys, tagSummaries);
  const suggestedBundles = suggestProjectTagBundles(
    tagCandidates,
    tagsByProjectKey,
    projectTagAutoRules,
  );
  const rowLayout = resolveSidebarRowLayout(storedRowLayout);
  const suggestSignature = suggestedBundles
    .map((item) => `${item.tag}:${item.projectKeys.join(",")}`)
    .join("|");
  const trimmedScopeQuery = projectScopeMenuState.query.trim();
  const showSuggestBanner =
    suggestedBundles.length > 0 &&
    dismissedSuggestSignature !== suggestSignature &&
    trimmedScopeQuery.length === 0;
  const untaggedLabel = gt`Untagged`;
  const excludedTagScopeLabel = isUntaggedExclusion
    ? untaggedLabel
    : isExplicitTagsExclusion
      ? gt`Except ${{ tags: excludedProjectTags.join(", ") }}`
      : null;
  const handleExcludeOnlyUntagged = (additive: boolean) => {
    if (
      additive &&
      activeScopeTags.length > 0 &&
      projectScopeKeys.every((key) =>
        tagSummaries.some(
          (summary) =>
            activeScopeTags.some((tag) => tag.toLowerCase() === summary.tag.toLowerCase()) &&
            summary.projectKeys.includes(key),
        ),
      )
    ) {
      const activeLower = new Set(activeScopeTags.map((tag) => tag.toLowerCase()));
      const otherTags = allKnownProjectTags.filter((tag) => !activeLower.has(tag.toLowerCase()));
      setProjectTagExclusion(otherTags.length > 0 ? { mode: "tags", tags: otherTags } : null);
      return;
    }
    setProjectTagExclusion({ mode: "untagged" });
  };
  const scopedProjectGroups = revealWidensScope ? [] : chosenProjectGroups;
  const scopedProjectRefs = scopedProjectGroups.flatMap((project) => project.memberProjectRefs);
  const scopedProjectKeys = revealWidensScope ? null : chosenScopeProjectKeys;
  const unexcludedProjectGroups = hasActiveProjectTagExclusion
    ? projectGroups.filter((project) => !excludedProjectGroupKeySet.has(project.projectKey))
    : null;
  const unexcludedProjectRefs = unexcludedProjectGroups
    ? unexcludedProjectGroups.flatMap((project) => project.memberProjectRefs)
    : null;
  const includedProjectKeysForSettled = unexcludedProjectRefs
    ? new Set(
        unexcludedProjectRefs.map(
          (projectRef) => `${projectRef.environmentId}:${projectRef.projectId}`,
        ),
      )
    : null;
  const searchEnvironmentLabels =
    environmentLabelById.size > 1
      ? Object.fromEntries(
          connectedEnvironmentIds.flatMap((environmentId) => {
            const label = environmentLabelById.get(environmentId);
            return label === undefined ? [] : [[environmentId, label]];
          }),
        )
      : undefined;
  const searchProjectRefs =
    scopedProjectGroups.length > 0
      ? scopedProjectRefs
      : hasActiveProjectTagExclusion &&
          unexcludedProjectRefs !== null &&
          unexcludedProjectRefs.length > 0
        ? unexcludedProjectRefs
        : null;
  const threadSearch = useThreadSearch(connectedEnvironmentIds, threadSearchQuery, {
    ...(searchProjectRefs === null
      ? {}
      : { projectIdsByEnvironment: groupProjectIdsByEnvironment(searchProjectRefs) }),
    ...(searchEnvironmentLabels === undefined
      ? {}
      : { environmentLabels: searchEnvironmentLabels }),
  });
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const draftTerminalLabels = useDraftTerminalLabels();
  const visibleDraftSessionCount = useComposerDraftStore((store) => {
    let count = 0;
    for (const [draftKey, session] of Object.entries(store.draftThreadsByThreadKey)) {
      if (session.promotedTo != null) {
        continue;
      }
      if (
        draftTerminalLabel(session, draftTerminalLabels) === null &&
        !composerDraftHasUserContent(store.draftsByThreadKey[draftKey])
      ) {
        continue;
      }
      const draftProjectKey = `${session.environmentId}:${session.projectId}`;
      if (
        !isThreadInSidebarProjectScope({
          projectKey: draftProjectKey,
          tags: session.tags,
          scopedProjectKeys,
          scopedThreadTags,
          excludedProjectKeys: excludedProjectRefKeys,
          excludedThreadTags,
          scratchProjectKeys,
        })
      ) {
        continue;
      }
      if (
        !threadMatchesTagFilter({
          threadTags: session.tags,
          projectTags: effectiveTagsByProjectRefKey.get(draftProjectKey),
          tagFilter: sidebarThreadTagFilter,
        })
      ) {
        continue;
      }
      count += 1;
    }
    return count;
  });

  const openProjectSettings = useStableCallback(
    (projectGroup: SidebarProjectSnapshot, projectRef?: ScopedProjectRef) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void router.navigate({
        to: "/projects/$projectKey",
        params: {
          projectKey: getSidebarProjectSettingsKey(
            projectGroup,
            projectGroupingSettings,
            projects,
            projectRef,
          ),
        },
      });
    },
  );
  const { updateProjectGroup, canOrganizeProjectGroup } = useProjectGroupUpdate();
  const operableEnvironmentIds = useEnvironmentsWithScope(
    [...new Set(projects.map((project) => project.environmentId))].map((environmentId) => ({
      environmentId,
    })),
    AuthOrchestrationOperateScope,
  );
  const canEditProjectIcon = (group: SidebarProjectSnapshot) =>
    !group.isScratch &&
    group.memberProjects.every((member) => operableEnvironmentIds.has(member.environmentId));
  const canArchiveProject = (group: SidebarProjectSnapshot) =>
    !group.isScratch && canOrganizeProjectGroup(group.memberProjects) && canEditProjectIcon(group);
  const archivedProjectGroups = projectGroups.filter((group) => group.archived);
  const { canPinProjectGroup: canPinProject, setProjectGroupPinned } = useProjectPin();
  const handleProjectSettings = useStableCallback(
    (
      event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLInputElement>,
      projectGroup: SidebarProjectSnapshot,
    ) => {
      event.preventDefault();
      event.stopPropagation();
      dispatchProjectScopeMenu({ type: "project-settings-opened" });
      openProjectSettings(projectGroup);
    },
  );
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    const [entry] = buildSidebarProjectPickerEntries({
      groups: [group],
      preferredProjectRef: resolveThreadActionProjectRef({
        ...newThreadContext,
        activeThread: newThreadContext.activeThread ?? undefined,
      }),
    });
    const target = entry?.targetProject ?? group;
    const tagOption = group.isScratch
      ? resolveScratchThreadTagOption(target, activeScopeTags)
      : undefined;
    void handleNewThread(
      scopeProjectRef(target.environmentId, target.id),
      ...(tagOption ? [tagOption] : []),
    );
  });
  const scopedProjectGroupKeySet = new Set(scopedProjectGroups.map((group) => group.projectKey));
  const projectModeFolderGroups =
    groupMode !== "project"
      ? null
      : scopedProjectGroups.length === 0
        ? // An archived project keeps a folder for its active threads, below the rest.
          [
            ...scopeGroups.filter((group) => !excludedProjectGroupKeySet.has(group.projectKey)),
            ...projectGroups.filter(
              (project) => project.archived && !excludedProjectGroupKeySet.has(project.projectKey),
            ),
          ]
        : activeScopeTags.length > 0
          ? [
              ...scopedProjectGroups,
              ...scopeGroups.filter(
                (group) => group.isScratch && !scopedProjectGroupKeySet.has(group.projectKey),
              ),
            ]
          : scopedProjectGroups;

  const {
    workingShelfEnabled,
    scheduledShelfEnabled,
    triageCounts,
    pinnedThreads,
    draggableThreadKeys,
    activeThreads,
    workingThreads,
    waitingOnThreads,
    scheduledThreads,
    snoozedThreads,
    settledThreads,
    snoozeNow,
    searchableThreads: visibleSearchableThreads,
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    hiddenSettledCount,
    showMoreSettled,
    settledShelfExpanded,
    toggleSettledShelf,
    snoozedShelfExpanded,
    toggleSnoozedShelf,
    waitingOnShelfExpanded,
    toggleWaitingOnShelf,
    scheduledShelfExpanded,
    toggleScheduledShelf,
    workingShelfExpanded,
    toggleWorkingShelf,
    projectFolders,
    statusGroups,
    workingShelfFolders,
    waitingOnShelfFolders,
    scheduledShelfFolders,
    snoozedShelfFolders,
    settledShelfFolders,
    toggleProjectFolder,
    toggleStatusGroup,
    toggleShelfProjectFolder,
    shelfListedSettledThreads,
    shelfListedWaitingOnThreads,
    shelfListedScheduledThreads,
    shelfListedSnoozedThreads,
    shelfListedWorkingThreads,
    orderedThreadKeys,
    threadByKey,
    settledThreadKeys,
    workingThreadKeys,
    waitingOnThreadKeys,
    scheduledThreadKeys,
    snoozedThreadKeys,
    sectionByThreadKey,
    pinnedKeys,
    activeKeys,
    pinnedKeysById,
    activeKeysById,
  } = useSidebarThreads({
    projectScopeKey,
    scopedProjectKeys,
    scopedThreadTags,
    excludedProjectKeys: excludedProjectRefKeys,
    excludedThreadTags,
    includedProjectKeysForSettled,
    threadTagFilter: sidebarThreadTagFilter,
    effectiveTagsByProjectRefKey,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads: listedThreadsWithPendingTags,
    scheduledTaskByThreadKey,
    delegatedUnderParent,
    routeRowThreadKey,
    departingThreadKey,
    groupMode,
    triageFilter,
    scratchProjectKeys,
    urgencyOrder: sidebarUrgencyOrder,
    autoCollapseDone: sidebarAutoCollapseDone,
    autoCollapseOpenedKeys,
    oldestFirst: sidebarOldestFirst,
    folderGroups: projectModeFolderGroups,
    keepEmptyFolders: (group) =>
      scopedProjectGroups.length > 0
        ? scopedProjectGroupKeySet.has(group.projectKey)
        : group.pinned && !group.archived && !excludedProjectGroupKeySet.has(group.projectKey),
  });

  const allBackgroundThreads = listedThreadsWithPendingTags
    .filter(
      (thread) =>
        thread.background === true &&
        thread.archivedAt === null &&
        !isShownUnderParent(
          { environmentId: thread.environmentId, threadId: thread.id },
          thread.lineage,
          delegatedUnderParent,
        ),
    )
    .toSorted(
      (a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt),
    );
  const visibleSearchableThreadKeys = new Set(visibleSearchableThreads.map(threadShellKey));
  const searchableThreads = [
    ...visibleSearchableThreads,
    ...allBackgroundThreads.filter(
      (thread) => !visibleSearchableThreadKeys.has(threadShellKey(thread)),
    ),
  ];

  const remoteQueuePreferencesUpdate = resolveRemoteSidebarQueuePreferencesUpdate(
    [...serverConfigs.values()].map((config) => config.settings?.sidebarQueuePreferences),
    sidebarQueuePreferencesSyncedAt,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies cross-device sidebar queue preferences from connected server settings
  useEffect(() => {
    if (remoteQueuePreferencesUpdate === null) return;
    const { preferences: remote, updatedAt } = remoteQueuePreferencesUpdate;
    setSidebarQueuePreferencesSyncedAt(updatedAt);
    if (remote.groupMode !== undefined) {
      setSidebarGroupMode(remote.groupMode);
    }
    if (remote.urgencyOrder !== undefined) {
      setSidebarUrgencyOrder(remote.urgencyOrder);
    }
    if (remote.autoCollapseDone !== undefined) {
      setSidebarAutoCollapseDone(remote.autoCollapseDone);
    }
    if (remote.workingShelfEnabled !== undefined) {
      void updateClientSettings({ sidebarWorkingShelfEnabled: remote.workingShelfEnabled });
    }
    if (remote.scheduledShelfEnabled !== undefined) {
      void updateClientSettings({ sidebarScheduledShelfEnabled: remote.scheduledShelfEnabled });
    }
    if (remote.oldestFirst !== undefined) {
      setSidebarOldestFirst(remote.oldestFirst);
    }
  }, [
    remoteQueuePreferencesUpdate,
    setSidebarAutoCollapseDone,
    setSidebarGroupMode,
    setSidebarOldestFirst,
    setSidebarQueuePreferencesSyncedAt,
    setSidebarUrgencyOrder,
  ]);

  const publishSidebarQueuePreferences = useStableCallback(
    (next: {
      readonly groupMode?: SidebarQueueGroupMode | null;
      readonly urgencyOrder?: boolean;
      readonly autoCollapseDone?: boolean;
      readonly workingShelfEnabled?: boolean;
      readonly scheduledShelfEnabled?: boolean;
      readonly oldestFirst?: boolean;
    }) => {
      const updatedAt = new Date().toISOString();
      setSidebarQueuePreferencesSyncedAt(updatedAt);
      const snapshot = { ...next, updatedAt };
      for (const [environmentId, config] of serverConfigs) {
        if (config.settings === undefined) continue;
        if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) continue;
        void updateSidebarServerSettings({
          environmentId,
          input: { patch: { sidebarQueuePreferences: snapshot } },
        });
      }
    },
  );

  const handleGroupModeChange = useStableCallback((nextMode: "flat" | "project" | "status") => {
    setSidebarGroupMode(nextMode);
    if (nextMode === "flat") {
      setTriageFilter("all");
    }
    publishSidebarQueuePreferences({ groupMode: nextMode });
  });
  const handleToggleProjectFolder = (group: SidebarProjectSnapshot) => {
    const folder = projectFolders?.find((entry) => entry.group.projectKey === group.projectKey);
    if (sidebarAutoCollapseDone && folder?.doneOnly) {
      const nextOpened = new Set(autoCollapseOpenedKeys);
      const willExpand = folder.collapsed;
      if (willExpand) nextOpened.add(group.projectKey);
      else nextOpened.delete(group.projectKey);
      setAutoCollapseOpenedKeys(nextOpened);
      useUiStateStore.getState().setProjectExpanded(sidebarFolderExpansionKeys(group), willExpand);
      return;
    }
    toggleProjectFolder(group);
  };
  const handleToggleStatusGroup = (bucketKey: SidebarStatusBucketKey) => {
    const bucket = statusGroups?.find((entry) => entry.key === bucketKey);
    const statusRowId = sidebarStatusGroupRowId(bucketKey);
    if (sidebarAutoCollapseDone && bucket?.doneOnly) {
      const nextOpened = new Set(autoCollapseOpenedKeys);
      const willExpand = bucket.collapsed;
      if (willExpand) nextOpened.add(statusRowId);
      else nextOpened.delete(statusRowId);
      setAutoCollapseOpenedKeys(nextOpened);
      useUiStateStore.getState().setStatusGroupExpanded(bucketKey, willExpand);
      return;
    }
    toggleStatusGroup(bucketKey);
  };
  const shelfFolderBatchEntries = (expanded: boolean) => {
    const entries: Array<readonly [string, boolean]> = [];
    for (const [shelf, shelfFolders] of [
      ["working", workingShelfFolders],
      ["waiting-on", waitingOnShelfFolders],
      ["scheduled", scheduledShelfFolders],
      ["snoozed", snoozedShelfFolders],
      ["settled", settledShelfFolders],
    ] as const) {
      if (shelfFolders === null) continue;
      for (const folder of shelfFolders.folders) {
        entries.push([sidebarShelfFolderStateKey(shelf, folder.group.projectKey), expanded]);
      }
    }
    return entries;
  };
  const handleExpandAllGroups = () => {
    if (projectFolders !== null) {
      setAutoCollapseOpenedKeys(new Set(projectFolders.map((folder) => folder.group.projectKey)));
      setProjectsExpandedBatch(
        projectFolders.map((folder) => [sidebarFolderExpansionKeys(folder.group), true] as const),
      );
      const shelfEntries = shelfFolderBatchEntries(true);
      if (shelfEntries.length > 0) setShelfFoldersExpandedBatch(shelfEntries);
      return;
    }
    if (statusGroups !== null) {
      setAutoCollapseOpenedKeys(
        new Set(statusGroups.map((bucket) => sidebarStatusGroupRowId(bucket.key))),
      );
      setStatusGroupsExpandedBatch(statusGroups.map((bucket) => [bucket.key, true] as const));
    }
  };
  const handleCollapseAllGroups = () => {
    setAutoCollapseOpenedKeys(new Set());
    if (projectFolders !== null) {
      setProjectsExpandedBatch(
        projectFolders.map((folder) => [sidebarFolderExpansionKeys(folder.group), false] as const),
      );
      const shelfEntries = shelfFolderBatchEntries(false);
      if (shelfEntries.length > 0) setShelfFoldersExpandedBatch(shelfEntries);
      return;
    }
    if (statusGroups !== null) {
      setStatusGroupsExpandedBatch(statusGroups.map((bucket) => [bucket.key, false] as const));
    }
  };
  const handleCollapseDoneGroups = () => {
    setAutoCollapseOpenedKeys(new Set());
    if (projectFolders !== null) {
      setProjectsExpandedBatch(
        projectFolders.map(
          (folder) => [sidebarFolderExpansionKeys(folder.group), !folder.doneOnly] as const,
        ),
      );
      return;
    }
    if (statusGroups !== null) {
      setStatusGroupsExpandedBatch(
        statusGroups.map((bucket) => [bucket.key, !bucket.doneOnly] as const),
      );
    }
  };
  const moveThreadSuccessToast = useStableCallback(
    (targetProjectName: string | null, fallbackTitle: string, scheduled: boolean | undefined) => {
      if (scheduled) {
        toastManager.add({
          type: "success",
          title: gt`Move scheduled`,
          description: targetProjectName
            ? gt`Moves to ${{ project: targetProjectName }} when this turn finishes`
            : gt`Moves when this turn finishes`,
        });
        return;
      }
      toastManager.add({
        type: "success",
        title: gt`Thread moved to project`,
        description: targetProjectName ?? fallbackTitle,
      });
    },
  );
  const performMoveThreadToProject = useStableCallback(
    (threadRef: ScopedThreadRef, targetProjectId: ProjectId, targetProjectName: string | null) => {
      const thread = readThreadShell(threadRef);
      if (thread && !checkThreadOperations([thread])) return;
      void (async () => {
        const result = await moveThreadToProject(threadRef, targetProjectId);
        if (result._tag === "Success") {
          moveThreadSuccessToast(targetProjectName, thread?.title ?? "", result.value?.scheduled);
        } else if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not move thread to project`,
              description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
            }),
          );
        }
      })();
    },
  );

  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // lock in place once multi-environment responses settle or the user navigates.
  const searchCandidates = isSearchingThreads
    ? filterSearchableThreads(searchableThreads)
    : searchableThreads;
  const searchProjectTitleOf = (thread: EnvironmentThreadShell) => {
    const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    return project && !project.isScratch ? project.title : null;
  };
  const searchEnvironmentLabelOf =
    environmentLabelById.size > 1
      ? (thread: EnvironmentThreadShell) => environmentLabelById.get(thread.environmentId) ?? null
      : undefined;
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          searchCandidates.map((thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            thread,
          ]),
        );
  const rankedServerMatches =
    threadByMatchKey === null
      ? []
      : rankMessageMatches(
          threadSearch.matches,
          (match) => {
            const thread = threadByMatchKey.get(threadSearchMatchKey(match));
            return thread
              ? threadSearchSubject(
                  thread,
                  searchProjectTitleOf(thread),
                  searchEnvironmentLabelOf?.(thread),
                )
              : undefined;
          },
          foldSearchQuery(threadSearchQuery),
          // oxlint-disable-next-line react/purity -- Recency ranking samples the clock when the search matches change; the compiler recomputes it only then.
          Date.now(),
          // A list filter, as on mobile: a pick would move rows unexplained.
          { picks: false },
        );
  const serverMatchByKey = new Map(
    rankedServerMatches.map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const [shownMessageOrder, setShownMessageOrder] = useState<ShownOrder | null>(null);
  const messageOrder = nextShownOrder(
    shownMessageOrder,
    threadSearch.query,
    [...serverMatchByKey.keys()],
    Number.POSITIVE_INFINITY,
    { locked: searchHighlightKey !== null || threadSearch.isSettled },
  );
  if (messageOrder !== shownMessageOrder) setShownMessageOrder(messageOrder);
  const { titleMatches: threadTitleResults, contentMatches: threadContentResults } =
    searchThreadList(searchCandidates, threadSearchQuery, new Set(messageOrder.keys), undefined, {
      projectTitleOf: searchProjectTitleOf,
      ...(searchEnvironmentLabelOf === undefined
        ? {}
        : { environmentLabelOf: searchEnvironmentLabelOf }),
      // Keep the unvirtualized sidebar search list bounded when a query matches a large project name.
      titleLimit: 50,
    });
  const threadSearchResults = [...threadTitleResults, ...threadContentResults];
  // Only rows listed for their messages show one, and open find on it.
  const threadSearchMatchByKey = new Map(
    threadContentResults.flatMap((thread) => {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const match = serverMatchByKey.get(key);
      return match ? [[key, match] as const] : [];
    }),
  );
  const threadSearchResultKeys = threadSearchResults.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );

  // The highlight follows its thread, so rows that arrive late do not move
  // it under Enter; a new query starts at the top.
  const searchHighlightIndex =
    searchHighlightKey === null ? 0 : threadSearchResultKeys.indexOf(searchHighlightKey);
  const activeSearchResultIndex = Math.max(0, searchHighlightIndex);
  if (searchHighlightIndex < 0 && !scrollActiveSearchResult) {
    setScrollActiveSearchResult(true);
  }
  const setActiveSearchResultIndex = (index: number | ((index: number) => number)) =>
    setSearchHighlightKey(
      threadSearchResultKeys[
        typeof index === "function" ? index(activeSearchResultIndex) : index
      ] ?? null,
    );
  const moveSearchHighlight = (step: 1 | -1) => {
    const count = threadSearchResults.length;
    setScrollActiveSearchResult(true);
    setActiveSearchResultIndex((activeSearchResultIndex + step + count) % count);
  };

  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  // Read changing maps/sets through refs so streamed events preserve row callbacks.
  const threadByKeyRef = useRef(threadByKey);
  const settledThreadKeysRef = useRef(settledThreadKeys);
  const workingThreadKeysRef = useRef(workingThreadKeys);
  const waitingOnThreadKeysRef = useRef(waitingOnThreadKeys);
  const scheduledThreadKeysRef = useRef(scheduledThreadKeys);
  const snoozedThreadKeysRef = useRef(snoozedThreadKeys);

  const { draftIds, routeDraftComposer } = useSidebarDrafts(
    scopedProjectKeys,
    routeDraftIdForRows,
    draftTerminalLabels,
    {
      scopedThreadTags,
      excludedProjectKeys: excludedProjectRefKeys,
      excludedThreadTags,
      scratchProjectKeys,
      threadTagFilter: sidebarThreadTagFilter,
      effectiveTagsByProjectRefKey,
    },
  );
  // Draft rows sit above the threads, so jumps and traversal reach them first.
  // Search hides them, so they drop out while it is open.
  const listedDraftIds = isSearchingThreads ? EMPTY_DRAFT_IDS : draftIds;
  const draftIdByRowKey = new Map<string, DraftId>(listedDraftIds.map((id) => [`draft:${id}`, id]));
  const orderedRowKeys = [...draftIdByRowKey.keys(), ...orderedThreadKeys];
  const routeDraftRowKey = `draft:${routeDraftIdForRows}`;
  const routeRowKey = draftIdByRowKey.has(routeDraftRowKey) ? routeDraftRowKey : routeRowThreadKey;

  const jumpLabelByKey = (() => {
    const mapping = new Map<string, string>();
    for (const [index, rowKey] of orderedRowKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      const label = shortcutLabelForCommand(keybindings, jumpCommand);
      if (label) mapping.set(rowKey, label);
    }
    return mapping;
  })();

  const navigateToThread = (threadRef: ScopedThreadRef, state?: HistoryState) => {
    if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
      clearSelection();
    }
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      ...(state ? { state } : {}),
    });
  };

  const handleThreadFileDrop = async (threadRef: ScopedThreadRef, files: File[]) => {
    const landedBefore =
      router.buildLocation({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      }).pathname === router.state.location.pathname;
    if (landedBefore) {
      queuePendingFileDrop({ threadRef, files });
      return;
    }

    // Hand files to the composer only once this drop's own history entry commits. Wait on that
    // entry, not navigate: TanStack leaves navigate pending when a blocker declines the push,
    // and settles it early when a later navigation starts.
    const navigationId = `sidebar-file-drop-${(nextFileDropNavigationId += 1)}`;
    const settled = Promise.withResolvers<void>();
    let queuedId: string | null = null;
    const unsubscribeCommit = router.history.subscribe(({ location }) => {
      if (location.state.sidebarFileDropId !== navigationId) return;
      if (queuedId === null) queuedId = queuePendingFileDrop({ threadRef, files });
      settled.resolve();
    });
    const unsubscribeBlocked = onNavigationBlocked(router.history, (state) => {
      if (state.sidebarFileDropId === navigationId) settled.resolve();
    });
    navigateToThread(threadRef, { sidebarFileDropId: navigationId }).catch(() => {
      if (queuedId !== null) clearPendingFileDrop(queuedId);
      settled.resolve();
    });
    await settled.promise;
    unsubscribeCommit();
    unsubscribeBlocked();
  };

  const navigateToDraft = (draftId: DraftId) => {
    clearSelection();
    if (isMobile) {
      setOpenMobile(false);
    }
    void router.navigate({ to: "/draft/$draftId", params: { draftId } });
  };

  const clearThreadSearch = () => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    setThreadSearchQuery("");
    setScrollActiveSearchResult(true);
    setSearchHighlightKey(null);
  };
  const selectThreadSearchResult = (thread: EnvironmentThreadShell) => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    // A row listed for a message match opens find on it, as the palette does.
    const match = threadSearchMatchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    const query = threadSearch.query;
    navigateToThread(ref);
    if (match) openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, query));
  };
  const handleThreadSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && threadSearchResults.length === 0)
      useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    if (event.key === "Escape" && isSearchingThreads) {
      event.preventDefault();
      event.stopPropagation();
      clearThreadSearch();
      return;
    }
    if (threadSearchResults.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveSearchHighlight(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveSearchHighlight(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = threadSearchResults[activeSearchResultIndex];
      if (result) selectThreadSearchResult(result);
    }
  };

  // The ref write stops the compiler memoizing this, and every row receives it.
  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setRenamingThreadRef(threadRef);
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const cancelThreadRename = () => setRenamingThreadRef(null);
  const commitThreadRename = (threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingThreadRef(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
        return;
      }
      if (trimmed === originalTitle) return;
      const result = await updateThreadMetadata({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, title: trimmed },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to rename thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const readOpensPullRequestsInRightPanel = useStableCallback(() => routeThreadRef !== null);
  const handleThreadClick = (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
    if (isSidebarNestedLinkClick(event.target)) return;
    const isMac = isMacPlatform(navigator.platform);
    const isModClick = isMac ? event.metaKey : event.ctrlKey;
    const threadKey = scopedThreadKey(threadRef);
    const openThreadKey =
      routeRowThreadKey !== null && orderedThreadKeysRef.current.includes(routeRowThreadKey)
        ? routeRowThreadKey
        : null;
    if (isModClick) {
      event.preventDefault();
      toggleThreadSelection(threadKey, openThreadKey);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      rangeSelectTo(threadKey, orderedThreadKeysRef.current, openThreadKey);
      return;
    }
    // macOS keeps counting quick clicks across rows, so only the open row's trailing click is a double-click.
    if (isTrailingDoubleClick(event.detail) && routeThreadKey === threadKey) {
      return;
    }
    navigateToThread(threadRef);
  };
  const handleThreadClickStable = useStableCallback(handleThreadClick);

  const currentRouteSection =
    routeRowThreadKey === null ? null : (sectionByThreadKey.get(routeRowThreadKey) ?? null);
  const hasLiveRouteDraft = routeTarget?.kind === "draft" && routeDraftThread !== null;
  const isDraftRoute = routeTarget?.kind === "draft";
  const isServerRoute = routeTarget?.kind === "server";
  const topInboxEmpty =
    pinnedThreads.length === 0 && activeThreads.length === 0 && visibleDraftSessionCount === 0;
  const viewingSubagentChild =
    routeThreadKey !== null && routeRowThreadKey !== null && routeThreadKey !== routeRowThreadKey;
  const hasOptimisticDrop = optimisticDrop !== null;
  const prevObservedRouteThreadRef = useRef<ObservedSidebarRouteThread | null>(null);

  const openNoProjectPlaceholder = useStableCallback(
    async (options?: {
      fallbackEnvironmentId?: EnvironmentId | null;
      fallbackProjectRef?: ScopedProjectRef | null;
      replace?: boolean;
      onlyIfOnPathname?: string;
    }): Promise<boolean> => {
      const stillOnExpectedRoute = () =>
        options?.onlyIfOnPathname === undefined ||
        router.state.location.pathname === options.onlyIfOnPathname;
      const connectedSet = new Set(connectedEnvironmentIdsRef.current);
      const scratchActions = createScratchProjectActions({
        environments: () =>
          [...serverConfigsRef.current].map(([environmentId, serverConfig]) => ({
            environmentId,
            connection: {
              phase: connectedSet.has(environmentId)
                ? ("connected" as const)
                : ("offline" as const),
            },
            serverConfig,
          })),
        primaryEnvironmentId: () => primaryEnvironmentIdRef.current,
        registry: appAtomRegistry,
        handleNewThread,
      });
      const fallbackEnvId =
        options?.fallbackEnvironmentId ??
        routeThreadRef?.environmentId ??
        routeDraftThread?.environmentId ??
        null;
      const scratchEnvId = scratchActions.scratchEnvironmentId(fallbackEnvId);
      if (scratchEnvId !== null) {
        const scratchRoot = scratchActions.scratchWorkspaceRootFor(scratchEnvId);
        const existingScratch = projectsRef.current.find(
          (project) =>
            project.environmentId === scratchEnvId &&
            project.archivedAt == null &&
            isScratchProject(project, scratchRoot),
        );
        if (existingScratch) {
          if (!stillOnExpectedRoute()) return false;
          const tagOption = resolveScratchThreadTagOption(existingScratch, activeScopeTags);
          const launchOptions =
            options?.replace || tagOption
              ? { ...(options?.replace ? { replace: true } : {}), ...tagOption }
              : undefined;
          const result = await settlePromise(() =>
            handleNewThread(
              scopeProjectRef(existingScratch.environmentId, existingScratch.id),
              launchOptions,
            ),
          );
          return result._tag === "Success" && result.value !== null;
        }
        if (readEnvironmentScope(scratchEnvId, AuthOrchestrationOperateScope)) {
          const project = await scratchActions.openScratchProject(scratchEnvId);
          if (project && stillOnExpectedRoute()) {
            const tagOption = resolveScratchThreadTagOption(project, activeScopeTags);
            const launchOptions =
              options?.replace || tagOption
                ? { ...(options?.replace ? { replace: true } : {}), ...tagOption }
                : undefined;
            const result = await settlePromise(() =>
              handleNewThread(scopeProjectRef(project.environmentId, project.id), launchOptions),
            );
            return result._tag === "Success" && result.value !== null;
          }
          if (project) return false;
        }
      }
      if (options?.fallbackProjectRef && stillOnExpectedRoute()) {
        const fallbackProjectRef = options.fallbackProjectRef;
        const result = await settlePromise(() =>
          handleNewThread(fallbackProjectRef, options?.replace ? { replace: true } : undefined),
        );
        return result._tag === "Success" && result.value !== null;
      }
      return false;
    },
  );

  // Snapshot navigation before partition mutation; background parks use a null plan.
  const planForwardNavigation = (
    threadKey: string,
    coParkingKeys?: ReadonlySet<string>,
    wrap = true,
  ): (() => void) | null => {
    if (readRouteThreadKey(router) !== threadKey) return null;
    const shell = threadByKeyRef.current.get(threadKey);
    const orderedKeys = orderedThreadKeysRef.current;
    const settledKeys = settledThreadKeysRef.current;
    const workingKeys = workingThreadKeysRef.current;
    const waitingOnKeys = waitingOnThreadKeysRef.current;
    const scheduledKeys = scheduledThreadKeysRef.current;
    const snoozedKeys = snoozedThreadKeysRef.current;
    const anchorKey = routeThreadKey === threadKey ? routeRowThreadKey : null;
    const currentIndex = orderedKeys.indexOf(anchorKey ?? threadKey);
    const nextCardRefs =
      currentIndex === -1
        ? []
        : [
            ...orderedKeys.slice(currentIndex + 1),
            ...(wrap ? orderedKeys.slice(0, currentIndex) : []),
          ].flatMap((key) => {
            const thread = threadByKeyRef.current.get(key);
            return thread &&
              !settledKeys.has(key) &&
              !workingKeys.has(key) &&
              !waitingOnKeys.has(key) &&
              !scheduledKeys.has(key) &&
              !snoozedKeys.has(key) &&
              !coParkingKeys?.has(key)
              ? [scopeThreadRef(thread.environmentId, thread.id)]
              : [];
          });
    return () => {
      // Another client can delete, settle or snooze a candidate while the park is pending.
      const now = new Date().toISOString();
      const nextRef = nextCardRefs.find((ref) => {
        const thread = readThreadShell(ref);
        return (
          thread !== null &&
          thread.settledOverride !== "settled" &&
          !effectiveWaitingOn(thread) &&
          !effectiveSnoozed(thread, { now })
        );
      });
      if (nextRef) navigateToThread(nextRef);
      else {
        void openNoProjectPlaceholder({
          fallbackEnvironmentId: shell?.environmentId ?? null,
          fallbackProjectRef: shell ? scopeProjectRef(shell.environmentId, shell.projectId) : null,
        }).then((opened) => {
          if (!opened && !shell) {
            void router.navigate({ to: "/" });
          }
        });
      }
    };
  };

  const attemptSettle = (
    threadRef: ScopedThreadRef,
    opts: { coSettlingKeys?: ReadonlySet<string> } = {},
  ) => {
    void (async () => {
      const threadKey = scopedThreadKey(threadRef);
      if (settlingThreadKeysRef.current.has(threadKey)) return;
      settlingThreadKeysRef.current.add(threadKey);
      const navigateAfterSettle = planForwardNavigation(threadKey, opts.coSettlingKeys);
      if (navigateAfterSettle) departRouteThread(threadKey);
      const result = await settleThread(threadRef);
      settlingThreadKeysRef.current.delete(threadKey);
      if (result._tag === "Failure") {
        stayOnRouteThread(threadKey);
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
            }),
          );
        }
        return;
      }
      if (
        shouldNavigateAfterThreadPark({
          threadKey,
          currentThreadKey: readRouteThreadKey(router),
          action: "settle",
          now: new Date().toISOString(),
          thread: readThreadShell(threadRef),
        })
      ) {
        navigateAfterSettle?.();
      } else {
        stayOnRouteThread(threadKey);
      }
    })();
  };
  const attemptSettleStable = useStableCallback(attemptSettle);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(attemptSettleStable), [attemptSettleStable]);
  // Send-and-next stops at the end of the list (new thread) instead of wrapping to the top.
  const planNextThreadStable = useStableCallback(
    (threadRef: ScopedThreadRef) =>
      planForwardNavigation(scopedThreadKey(threadRef), undefined, false) ?? (() => {}),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's list order in the module-level advanceToNextThread registry
  useEffect(() => registerAdvanceToNextThread(planNextThreadStable), [planNextThreadStable]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the No project placeholder when the open thread moves out of an otherwise empty inbox
  useEffect(() => {
    const previous = prevObservedRouteThreadRef.current;
    const routeKind: ObservedSidebarRouteThread["routeKind"] = isServerRoute
      ? "server"
      : isDraftRoute && (hasLiveRouteDraft || previous?.routeKind === "draft")
        ? "draft"
        : "other";
    const current: ObservedSidebarRouteThread = {
      routeKind,
      threadKey: routeRowThreadKey,
      section: currentRouteSection,
    };
    prevObservedRouteThreadRef.current = current;

    const routeRef = routeThreadKey === null ? null : parseScopedThreadKey(routeThreadKey);
    const manuallyParking =
      hasOptimisticDrop ||
      (routeRowThreadKey !== null &&
        (settlingThreadKeysRef.current.has(routeRowThreadKey) ||
          markingWaitingOnThreadKeysRef.current.has(routeRowThreadKey) ||
          snoozingThreadKeysRef.current.has(routeRowThreadKey)));
    const hasUnsentComposerContent =
      routeRef !== null &&
      composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(routeRef));
    if (
      shouldAutoOpenInboxZeroPlaceholder({
        previous,
        current,
        inboxEmpty: topInboxEmpty && !isSearchingThreads,
        modalOpen,
        viewingSubagentChild,
        hasUnsentComposerContent,
        manuallyParking,
      })
    ) {
      const expectedPathname = router.state.location.pathname;
      void openNoProjectPlaceholder({
        fallbackEnvironmentId: routeRef?.environmentId ?? null,
        onlyIfOnPathname: expectedPathname,
      });
    }
  }, [
    currentRouteSection,
    hasLiveRouteDraft,
    hasOptimisticDrop,
    isDraftRoute,
    isSearchingThreads,
    isServerRoute,
    markingWaitingOnThreadKeysRef,
    modalOpen,
    openNoProjectPlaceholder,
    prevObservedRouteThreadRef,
    routeRowThreadKey,
    routeThreadKey,
    router,
    snoozingThreadKeysRef,
    topInboxEmpty,
    viewingSubagentChild,
  ]);
  const settleThreads = (threadKeys: readonly string[]) => {
    const coSettlingKeys = new Set(threadKeys);
    for (const threadKey of threadKeys) {
      const thread = threadByKeyRef.current.get(threadKey);
      if (!thread || thread.settledOverride === "settled") continue;
      attemptSettle(scopeThreadRef(thread.environmentId, thread.id), { coSettlingKeys });
    }
  };
  const attemptUnsettle = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsettleThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to un-settle thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnsnooze = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsnoozeThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to wake thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptWaitOn = (
    threadRef: ScopedThreadRef,
    opts: { coParkingKeys?: ReadonlySet<string> } = {},
  ) => {
    void (async () => {
      const threadKey = scopedThreadKey(threadRef);
      if (markingWaitingOnThreadKeysRef.current.has(threadKey)) return;
      markingWaitingOnThreadKeysRef.current.add(threadKey);
      const navigateAfterWaitOn = planForwardNavigation(threadKey, opts.coParkingKeys);
      if (navigateAfterWaitOn) departRouteThread(threadKey);
      const result = await waitOnThread(threadRef);
      markingWaitingOnThreadKeysRef.current.delete(threadKey);
      if (result._tag === "Failure") {
        stayOnRouteThread(threadKey);
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to move thread to Waiting On`,
              description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
            }),
          );
        }
        return;
      }
      if (
        shouldNavigateAfterThreadPark({
          threadKey,
          currentThreadKey: readRouteThreadKey(router),
          action: "wait-on",
          now: new Date().toISOString(),
          thread: readThreadShell(threadRef),
        })
      ) {
        navigateAfterWaitOn?.();
      } else {
        stayOnRouteThread(threadKey);
      }
    })();
  };
  const attemptWaitOnStable = useStableCallback(attemptWaitOn);
  const attemptClearWaitingOn = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await clearWaitingOnThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to stop waiting`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptClearWaitingOnStable = useStableCallback(attemptClearWaitingOn);
  const restrictBelowPins: Modifier = (args) =>
    restrictBelowSidebarLabel(args, dragLabelOffsetRef.current);
  const dndModifiers = [
    restrictToVerticalAxis,
    restrictBelowPins,
    restrictToFirstScrollableAncestor,
  ];
  const attachListMotionRef = (node: HTMLUListElement) => {
    threadListRef.current = node;
    const motion = createSidebarListMotion(node);
    listMotionRef.current = motion;
    motion.update(false);
    const shiftGuard = createSidebarShiftGuard(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      // Search replaces this list while the Sidebar stays mounted, and a drag
      // whose rows are gone can never drop. The compiler memoizes this callback
      // with no deps (it reads only refs), so the cleanup runs only on unmount.
      dragSensorRef.current?.cancel();
      motion.dispose();
      shiftGuard.dispose();
      if (listMotionRef.current === motion) listMotionRef.current = null;
      if (shiftGuardRef.current === shiftGuard) shiftGuardRef.current = null;
      if (threadListRef.current === node) threadListRef.current = null;
    };
  };

  const attachTreeRef = (node: HTMLUListElement) => {
    const detachMotion = attachListMotionRef(node);
    const detachTree = attachSidebarTree(node);
    return () => {
      detachTree?.();
      detachMotion();
    };
  };

  // Status rows only drag out to the composer; project-grouped rows drag onto project headers or out to the composer.
  const isContextDrag =
    statusGroups !== null ||
    dragState?.contextDrag === true ||
    dragState?.activeSection === "working";
  const isFolderMoveDrag = projectFolders !== null && dragState !== null && !dragState.contextDrag;
  const dragTargetSection =
    isContextDrag || projectFolders !== null ? null : (dragState?.targetSection ?? null);
  const finishThreadDrag = (started: boolean) => {
    dragSensorRef.current = null;
    contextDragKeyRef.current = null;
    const scroll = dragScrollRef.current;
    dragScrollRef.current = null;
    endThreadContextDrag();
    if (started) {
      listMotionRef.current?.release(scroll && !scroll.outside ? scroll.labelHeight : 0);
      setDragState(null);
    }
  };
  const attachDragSensor = (sensor: SidebarPointerSensor) => {
    dragSensorRef.current = sensor;
  };
  const cancelThreadDrag = () => {
    dragSensorRef.current?.cancel();
  };
  const contextDragThreads = (): ReadonlyArray<ScopedThreadRef> => {
    const key = contextDragKeyRef.current;
    if (key === null) return [];
    const selected = useThreadSelectionStore.getState().selectedThreadKeys;
    const keys = selected.has(key) ? [...selected] : [key];
    return keys.flatMap((candidate) => {
      const ref = parseScopedThreadKey(candidate);
      return ref ? [ref] : [];
    });
  };
  const pointerOutsideThreadList = (point: { x: number; y: number }) => {
    // Search results replace the thread list, so only one of them is mounted.
    const bounds = (threadListRef.current ?? searchResultsListRef.current)?.getBoundingClientRect();
    return bounds !== undefined && (point.x < bounds.left || point.x > bounds.right);
  };
  // The path out of the list often crosses dnd-kit's edge zone, which autoscrolls the sidebar.
  const restoreDragScroll = () => {
    const scroll = dragScrollRef.current;
    if (!scroll) return;
    scroll.outside = true;
    if (scroll.viewport.scrollTop !== scroll.top) scroll.viewport.scrollTop = scroll.top;
  };
  const moveThreadContextDrag = (point: { x: number; y: number }) => {
    // Search results cannot reorder, so their context preview starts inside the list.
    const contextDrag = searchResultsListRef.current !== null || pointerOutsideThreadList(point);
    setDragState((current) =>
      current === null || current.contextDrag === contextDrag
        ? current
        : { ...current, contextDrag },
    );
    if (!contextDrag) {
      const scroll = dragScrollRef.current;
      if (scroll?.outside) {
        scroll.outside = false;
        scroll.viewport.scrollTop = scroll.top + scroll.labelHeight;
      }
      endThreadContextDrag();
      return false;
    }
    restoreDragScroll();
    const threads = contextDragThreads();
    const threadRef = parseScopedThreadKey(contextDragKeyRef.current ?? "");
    const title = (threadRef && readThreadShell(threadRef)?.title.trim()) || gt`Thread`;
    moveThreadContextDragGhost(point, { title, count: threads.length });
    return true;
  };
  const dropThreadContextDrag = (point: { x: number; y: number }) => {
    if (!pointerOutsideThreadList(point)) return false;
    restoreDragScroll();
    dropThreadContext(point, contextDragThreads());
    return true;
  };
  // useSensor memoizes options identity; fresh options rebuild DndContext and every sortable row.
  const pointerSensorOptions = {
    distance: SIDEBAR_DRAG_DISTANCE,
    onAttach: attachDragSensor,
    onFinish: finishThreadDrag,
    onMove: moveThreadContextDrag,
    onDrop: dropThreadContextDrag,
    commitReleasePosition: true,
  };
  const dndSensors = useSensors(useSensor(SidebarPointerSensor, pointerSensorOptions));
  const sectionByThreadKeyRef = useRef(sectionByThreadKey);
  const projectFoldersRef = useRef(projectFolders);
  const workingShelfFoldersRef = useRef(workingShelfFolders);
  const waitingOnShelfFoldersRef = useRef(waitingOnShelfFolders);
  const snoozedShelfFoldersRef = useRef(snoozedShelfFolders);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed list data to refs read by stable drag and sweep callbacks
  useLayoutEffect(() => {
    projectGroupsRef.current = projectGroups;
    projectsRef.current = projects;
    serverConfigsRef.current = serverConfigs;
    connectedEnvironmentIdsRef.current = connectedEnvironmentIds;
    primaryEnvironmentIdRef.current = primaryEnvironmentId;
    orderedThreadKeysRef.current = orderedThreadKeys;
    threadByKeyRef.current = threadByKey;
    settledThreadKeysRef.current = settledThreadKeys;
    workingThreadKeysRef.current = workingThreadKeys;
    waitingOnThreadKeysRef.current = waitingOnThreadKeys;
    scheduledThreadKeysRef.current = scheduledThreadKeys;
    snoozedThreadKeysRef.current = snoozedThreadKeys;
    sectionByThreadKeyRef.current = sectionByThreadKey;
    projectFoldersRef.current = projectFolders;
    workingShelfFoldersRef.current = workingShelfFolders;
    waitingOnShelfFoldersRef.current = waitingOnShelfFolders;
    snoozedShelfFoldersRef.current = snoozedShelfFolders;
  });
  const startActionSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const originKey = scopedThreadKey(threadRef);
      const originSection = sectionByThreadKeyRef.current.get(originKey);
      const canApply = (key: string) => {
        const thread = threadByKeyRef.current.get(key);
        return (
          thread !== undefined &&
          sectionByThreadKeyRef.current.get(key) === originSection &&
          serverConfigs.has(thread.environmentId)
        );
      };
      let targetKey: string | null = null;
      let sweptKeys: string[] = [];
      const sweepTo = (key: string | null) => {
        if (key === null || key === targetKey) return;
        targetKey = key;
        sweptKeys = resolveSidebarSweepKeys(orderedThreadKeysRef.current, originKey, key, canApply);
        setActionSweep({ action, keys: new Set(sweptKeys) });
      };
      dragSensorRef.current = new SidebarPointerSensor({
        active: originKey,
        event,
        options: {
          distance: SIDEBAR_DRAG_DISTANCE,
          onAttach: () => {},
          onFinish: () => {
            dragSensorRef.current = null;
            setActionSweep(null);
          },
        },
        onPending: () => {},
        onStart: () => sweepTo(originKey),
        onMove: ({ y }) =>
          sweepTo(threadListRef.current && sidebarThreadKeyAtY(threadListRef.current, y)),
        onEnd: () => {
          const keys = sweptKeys.filter(canApply);
          if (action === "settle") {
            settleThreads(keys);
            return;
          }
          for (const key of keys) {
            const ref = parseScopedThreadKey(key);
            if (ref === null) continue;
            if (action === "unsettle") attemptUnsettle(ref);
            else if (action === "clear-waiting-on") attemptClearWaitingOn(ref);
            else attemptUnsnooze(ref);
          }
        },
        onCancel: () => {},
        onAbort: () => {},
      });
    },
  );
  // Release during render when server state catches up so canonical order appears in the same frame.
  if (
    optimisticDrop !== null &&
    isOptimisticDropReleased({
      optimisticDrop,
      threads,
      pinnedKeys,
      activeKeys,
      now: snoozeNow,
    })
  ) {
    setOptimisticDrop(null);
  }
  const attemptPin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await pinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to pin thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnpin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await confirmAndUnpinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to unpin thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const handleThreadDragStart = (event: DragStartEvent) => {
    const activeKey = String(event.active.id);
    contextDragKeyRef.current = activeKey;
    const activeSection = sectionByThreadKey.get(activeKey);
    if (activeSection === undefined) return;
    listMotionRef.current?.suspend();
    const list = threadListRef.current;
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]');
    // The labels are sized in rem, and the interface font size setting changes the root size.
    const labelHeight =
      (SIDEBAR_DRAG_LABEL_HEIGHT *
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize)) /
      16;
    // dnd-kit compensates for the headers above the lifted row once, on pickup.
    dragScrollRef.current =
      viewport && projectFolders === null && activeSection !== "working"
        ? {
            viewport,
            top: viewport.scrollTop,
            labelHeight: labelHeight * (activeSection === "pinned" ? 1 : 2),
            outside: false,
          }
        : null;
    const header = list?.querySelector<HTMLElement>('[data-testid="sidebar-pinned-header"]');
    if (list && header) {
      const listRect = list.getBoundingClientRect();
      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
      dragLabelOffsetRef.current =
        header.getBoundingClientRect().top - listRect.top + labelHeight * scale;
    } else {
      dragLabelOffsetRef.current = 0;
    }
    setDragState({
      activeKey,
      activeSection,
      targetSection: activeSection,
      contextDrag: false,
      occurredAt: new Date().toISOString(),
      activationY:
        event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
    });
  };
  const hasProjectFolders = projectFolders !== null && projectFolders.length > 0;
  const hasStatusGroups = statusGroups !== null && statusGroups.length > 0;
  const hasGroupedQueueItems = hasProjectFolders || hasStatusGroups;
  const draggedThreadSupportsWaitingOnDrop =
    !isContextDrag &&
    projectFolders === null &&
    statusGroups === null &&
    dragState !== null &&
    (() => {
      const source = threadByKey.get(dragState.activeKey);
      return (
        source !== undefined &&
        serverConfigs.get(source.environmentId)?.environment?.capabilities?.threadWaitingOn ===
          true &&
        canWaitOn(source)
      );
    })();
  const showsWaitingOnShelfHeader =
    waitingOnThreads.length > 0 || draggedThreadSupportsWaitingOnDrop;
  const sidebarListItemsFresh = ((): readonly SidebarListItem[] => {
    const rowsOf = (
      list: readonly EnvironmentThreadShell[],
      section: SidebarSection,
    ): SidebarListItem[] =>
      list.map((thread) => {
        const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        return { kind: "thread", key, section };
      });
    // Project mode keeps a pinned open project or one the user filtered to, so it can start a thread.
    if (
      !hasGroupedQueueItems &&
      pinnedThreads.length +
        activeThreads.length +
        workingThreads.length +
        waitingOnThreads.length +
        scheduledThreads.length +
        snoozedThreads.length +
        settledCount ===
        0
    ) {
      return [];
    }
    const items: SidebarListItem[] = [{ kind: "marker", marker: "pinned-header" }];
    const pinnedRows = rowsOf(pinnedThreads, "pinned");
    items.push(...pinnedRows);
    items.push({ kind: "marker", marker: "pinned-divider" });
    const activeRows = rowsOf(activeThreads, "active");
    items.push({ kind: "marker", marker: "active-placeholder" });
    items.push(...activeRows);
    if (workingThreads.length > 0) {
      items.push({ kind: "marker", marker: "working-header" });
      items.push(...rowsOf(shelfListedWorkingThreads, "working"));
    }
    if (showsWaitingOnShelfHeader) {
      items.push({ kind: "marker", marker: "waiting-on-header" });
      items.push(...rowsOf(shelfListedWaitingOnThreads, "waiting-on"));
    }
    if (scheduledThreads.length > 0) {
      items.push({ kind: "marker", marker: "scheduled-header" });
      items.push(...rowsOf(shelfListedScheduledThreads, "scheduled"));
    }
    if (snoozedThreads.length > 0) {
      items.push({ kind: "marker", marker: "snoozed-header" });
      items.push(...rowsOf(shelfListedSnoozedThreads, "snoozed"));
    }
    items.push({ kind: "marker", marker: "settled-header" });
    const settledRows = rowsOf(shelfListedSettledThreads, "settled");
    items.push({ kind: "marker", marker: "settled-placeholder" });
    items.push(...settledRows);
    return items;
  })();
  // Preserve the list while streamed updates leave order unchanged to retain row memoization.
  const sidebarListItemsKey = sidebarListItemsFresh
    .map((item) => (item.kind === "thread" ? item.section + ":" + item.key : item.marker))
    .join("\n");
  const [sidebarListItemsState, setSidebarListItems] = useState(sidebarListItemsFresh);
  const [sidebarListItemsKeyState, setSidebarListItemsKeyState] = useState(sidebarListItemsKey);
  let sidebarListItems = sidebarListItemsState;
  if (sidebarListItemsKeyState !== sidebarListItemsKey) {
    setSidebarListItemsKeyState(sidebarListItemsKey);
    setSidebarListItems(sidebarListItemsFresh);
    // Update the local list too; threadByKey already omits rows moved into collapsed shelves.
    sidebarListItems = sidebarListItemsFresh;
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the dnd-kit drag sensor when the dragged row leaves the list
  useEffect(() => {
    if (
      dragState !== null &&
      !sidebarListItems.some((item) => item.kind === "thread" && item.key === dragState.activeKey)
    ) {
      cancelThreadDrag();
    }
  }, [cancelThreadDrag, dragState, sidebarListItems]);
  // Only order, section, or draft changes need layout reads and motion.
  const serializeShelfFolders = (folders: typeof workingShelfFolders) =>
    folders?.folders
      .map((folder) => `${folder.group.projectKey}:${folder.threads.length}`)
      .join("\n") ?? "";
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    groupMode,
    triageFilter,
    sidebarThreadTagFilter ?? "",
    projectFolders
      ?.map(
        (folder) => `${folder.group.projectKey}:${folder.threads.map(threadShellKey).join(",")}`,
      )
      .join("\n") ?? "",
    statusGroups?.map((bucket) => `${bucket.key}:${bucket.threads.length}`).join("\n") ?? "",
    serializeShelfFolders(workingShelfFolders),
    serializeShelfFolders(waitingOnShelfFolders),
    serializeShelfFolders(scheduledShelfFolders),
    serializeShelfFolders(snoozedShelfFolders),
    serializeShelfFolders(settledShelfFolders),
    visibleDraftSessionCount,
    routeDraftIdForRows ?? "",
    draftIds.join("\n"),
  ].join("\0");
  const listMotionAnimate = dragState === null && sidebarListItems.length + draftIds.length > 0;
  // Cache on both fields so layout-key changes trigger the effect even when animate is unchanged.
  const listMotionPass = { layoutKey: listMotionLayoutKey, animate: listMotionAnimate };
  const shelfLayoutKey = [
    workingShelfExpanded,
    waitingOnShelfExpanded,
    scheduledShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
  ].join(":");
  const previousShelfLayoutKeyRef = useRef(shelfLayoutKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records moved rows and updates list motion after each layout-affecting commit
  useLayoutEffect(() => {
    shiftGuardRef.current?.update();
    // Expanding a shelf or hiding the empty state shifts offsets even for stationary rows.
    const shelvesUnchanged = previousShelfLayoutKeyRef.current === shelfLayoutKey;
    previousShelfLayoutKeyRef.current = shelfLayoutKey;
    listMotionRef.current?.update(listMotionPass.animate && shelvesUnchanged);
  }, [listMotionPass, shelfLayoutKey]);
  const handleThreadDragOver = (event: DragOverEvent) => {
    const target = event.over
      ? resolveSidebarDropTarget(sidebarListItems, String(event.active.id), String(event.over.id))
      : null;
    setDragState((current) =>
      current === null ||
      current.activeKey !== String(event.active.id) ||
      current.targetSection === (target?.section ?? null)
        ? current
        : { ...current, targetSection: target?.section ?? null },
    );
  };
  const sortableIds = sidebarListItems.map(sidebarListItemId);
  // Keep non-drag orders constant to preserve sorting strategy and row identity during streaming.
  const {
    settledOrder: draggedSettledOrder,
    waitingOnOrder: draggedWaitingOnOrder,
    activeOrder: draggedActiveOrder,
  } = dragState === null
    ? NO_DRAGGED_ORDERS
    : resolveDraggedOrders({
        drag: dragState,
        threadByKey,
        settledThreads,
        waitingOnThreads,
        activeThreads,
        workingShelfEnabled,
        scheduledShelfEnabled,
        scheduledTaskByThreadKey,
        oldestFirst: sidebarOldestFirst,
      });
  const sidebarSortingStrategy = createSidebarSortingStrategy({
    items: sidebarListItems,
    enabled: !isGroupedMode && !isContextDrag,
    settledOrder: draggedSettledOrder,
    waitingOnOrder: draggedWaitingOnOrder,
    waitingOnExpanded: waitingOnShelfExpanded,
    waitingOnThreadCount: waitingOnThreads.length,
    scheduledThreadCount: scheduledThreads.length,
    ...(draggedActiveOrder === undefined ? {} : { activeOrder: draggedActiveOrder }),
    settledExpanded: settledShelfExpanded,
    settledVisibleCount,
    routeThreadKey: routeRowThreadKey,
    snoozedThreadCount: snoozedThreads.length,
  });
  const operableEnvironments = useEnvironmentsWithScope(
    connectedEnvironmentIds.map((environmentId) => ({ environmentId })),
    AuthOrchestrationOperateScope,
  );
  const reorderableKeys = new Set(
    [...draggableThreadKeys].filter((key) => {
      const thread = threadByKey.get(key);
      return thread && operableEnvironments.has(thread.environmentId);
    }),
  );
  const draggedThreadKey = dragState?.activeKey;
  const draggedFromSection = dragState?.activeSection;
  const dragActivationY = dragState?.activationY;
  const draggedMoveTargetKeys = (() => {
    if (!isFolderMoveDrag || draggedThreadKey === undefined) return null;
    const draggedThread = threadByKey.get(draggedThreadKey);
    if (!draggedThread) return null;
    const targets = readMoveThreadProjectTargets(
      scopeThreadRef(draggedThread.environmentId, draggedThread.id),
    );
    return new Set(targets.map((target) => `${draggedThread.environmentId}:${target.id}`));
  })();
  const dndCollisionDetection = (() => {
    if (projectFolders !== null) {
      return (args: Parameters<typeof pointerWithin>[0]) =>
        pointerWithin({
          ...args,
          droppableContainers: args.droppableContainers.filter(
            (container) => parseSidebarFolderDropProjectKey(String(container.id)) !== null,
          ),
        });
    }
    if (draggedThreadKey === undefined || draggedFromSection === undefined)
      return createSidebarCollisionDetection(() => true);
    const source = threadByKey.get(draggedThreadKey);
    if (source === undefined) return createSidebarCollisionDetection(() => false);
    return createSidebarCollisionDetection(
      (id) => {
        const target = resolveSidebarDropTarget(sidebarListItems, draggedThreadKey, id);
        if (target === null) return false;
        return (
          planSidebarThreadDrop({
            activeKey: draggedThreadKey,
            activeSection: draggedFromSection,
            activePinned: source.pinnedAt != null,
            activeSettled: source.settledOverride === "settled",
            supportsSettlement: serverConfigs.has(source.environmentId),
            supportsWaitingOn:
              serverConfigs.get(source.environmentId)?.environment?.capabilities
                ?.threadWaitingOn === true,
            activeCanWaitOn: canWaitOn(source),
            target,
            pinnedOrder: pinnedKeys,
            pinnedKeysById,
            reorderableKeys,
            activeOrder: activeKeys,
            activeKeysById,
            activeTimeOrdered: sidebarOldestFirst,
          }).kind !== "none"
        );
      },
      {
        items: sidebarListItems,
        activationY: dragActivationY ?? null,
      },
    );
  })();
  const handleThreadDragEnd = (event: DragEndEvent) => {
    if (projectFolders !== null) {
      const targetProjectKey =
        event.over === null ? null : parseSidebarFolderDropProjectKey(String(event.over.id));
      if (targetProjectKey === null) return;
      const activeKey = String(event.active.id);
      const activeThread = threadByKey.get(activeKey);
      const targetGroup = projectGroupByScopeKey.get(targetProjectKey);
      if (!activeThread || !targetGroup || targetGroup.isScratch) return;
      const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
      const moveTargets = readMoveThreadProjectTargets(threadRef);
      const matchedTarget = moveTargets.find((candidate) =>
        targetGroup.memberProjectRefs.some(
          (ref) =>
            ref.environmentId === activeThread.environmentId && ref.projectId === candidate.id,
        ),
      );
      if (!matchedTarget) return;
      performMoveThreadToProject(threadRef, matchedTarget.id, matchedTarget.name);
      return;
    }
    if (statusGroups !== null) return;
    const activeKey = String(event.active.id);
    const activeSection = sectionByThreadKey.get(activeKey);
    // dnd-kit publishes `over` in an effect, one commit behind the measured collisions.
    const overId = event.collisions?.[0]?.id ?? event.over?.id;
    const target =
      overId === undefined
        ? null
        : resolveSidebarDropTarget(sidebarListItems, activeKey, String(overId));
    const activeThread = threadByKey.get(activeKey);
    if (activeSection === undefined || target === null || activeThread === undefined) return;
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    const plan = planSidebarThreadDrop({
      activeKey,
      activeSection,
      activePinned: activeThread.pinnedAt != null,
      activeSettled: activeThread.settledOverride === "settled",
      supportsSettlement: serverConfigs.has(activeThread.environmentId),
      supportsWaitingOn:
        serverConfigs.get(activeThread.environmentId)?.environment?.capabilities
          ?.threadWaitingOn === true,
      activeCanWaitOn: canWaitOn(activeThread),
      target,
      pinnedOrder: pinnedKeys,
      pinnedKeysById,
      reorderableKeys,
      activeOrder: activeKeys,
      activeKeysById,
      activeTimeOrdered: sidebarOldestFirst,
    });
    if (plan.kind === "none") return;
    if (plan.kind === "settle" && settlingThreadKeysRef.current.has(activeKey)) return;
    if (plan.kind === "wait-on" && markingWaitingOnThreadKeysRef.current.has(activeKey)) return;
    const assignments =
      plan.kind === "pin"
        ? [
            ...(plan.orderKey === undefined ? [] : [{ id: activeKey, orderKey: plan.orderKey }]),
            ...plan.extraAssignments,
          ]
        : plan.kind === "reorder-pinned" || plan.kind === "move-active"
          ? plan.assignments
          : [];
    if (
      !checkThreadOperations(
        [activeKey, ...assignments.map(({ id }) => id)].flatMap((key) => {
          const thread = threadByKey.get(key);
          return thread ? [thread] : [];
        }),
      )
    )
      return;
    const drop: SidebarOptimisticDrop = {
      key: activeKey,
      sourceSection: activeSection,
      section: target.section,
      occurredAt: new Date().toISOString(),
      clearsSnooze:
        plan.kind === "pin" ||
        plan.kind === "settle" ||
        plan.kind === "wait-on" ||
        (plan.kind === "move-active" && plan.unsnooze),
      clearsWaitingOn:
        plan.kind === "pin" ||
        plan.kind === "settle" ||
        (plan.kind === "move-active" && plan.clearWaitingOn),
      order: plan.kind === "settle" || plan.kind === "wait-on" ? null : plan.order,
      // Stored keys, not sort keys: an unpinned row gaining its implied key is not a foreign write.
      keysAtDrop:
        target.section === "active"
          ? new Map([...threadByKey].map(([key, thread]) => [key, thread.activeOrderKey ?? null]))
          : pinnedKeysById,
      assignedKeys: new Map(assignments.map(({ id, orderKey }) => [id, orderKey])),
    };
    setOptimisticDrop(drop);
    void (async () => {
      const run = async (
        operation: Promise<AtomCommandResult<unknown, unknown>>,
        title: string,
      ) => {
        const result = await operation;
        if (result._tag === "Success") return true;
        setOptimisticDrop((current) => (current === drop ? null : current));
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title,
              description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
            }),
          );
        }
        return false;
      };
      switch (plan.kind) {
        case "settle": {
          settlingThreadKeysRef.current.add(activeKey);
          const navigateAfterSettle = planForwardNavigation(activeKey);
          if (navigateAfterSettle) departRouteThread(activeKey);
          const settled = await run(settleThread(threadRef), gt`Failed to settle thread`).finally(
            () => settlingThreadKeysRef.current.delete(activeKey),
          );
          if (
            settled &&
            shouldNavigateAfterThreadPark({
              threadKey: activeKey,
              currentThreadKey: readRouteThreadKey(router),
              action: "settle",
              now: new Date().toISOString(),
              thread: readThreadShell(threadRef),
            })
          )
            navigateAfterSettle?.();
          else stayOnRouteThread(activeKey);
          return;
        }
        case "wait-on": {
          markingWaitingOnThreadKeysRef.current.add(activeKey);
          const navigateAfterWaitOn = planForwardNavigation(activeKey);
          if (navigateAfterWaitOn) departRouteThread(activeKey);
          const waited = await run(
            waitOnThread(threadRef),
            gt`Failed to move thread to Waiting On`,
          ).finally(() => markingWaitingOnThreadKeysRef.current.delete(activeKey));
          if (
            waited &&
            shouldNavigateAfterThreadPark({
              threadKey: activeKey,
              currentThreadKey: readRouteThreadKey(router),
              action: "wait-on",
              now: new Date().toISOString(),
              thread: readThreadShell(threadRef),
            })
          )
            navigateAfterWaitOn?.();
          else stayOnRouteThread(activeKey);
          return;
        }
        case "move-active":
          if (plan.unpin && !(await run(unpinThread(threadRef), gt`Failed to unpin thread`)))
            return;
          if (
            plan.unsettle &&
            !(await run(unsettleThread(threadRef), gt`Failed to un-settle thread`))
          )
            return;
          if (plan.unsnooze && !(await run(unsnoozeThread(threadRef), gt`Failed to wake thread`)))
            return;
          if (
            plan.clearWaitingOn &&
            !(await run(clearWaitingOnThread(threadRef), gt`Failed to stop waiting`))
          )
            return;
          break;
        case "pin":
          if (
            !(await run(
              pinThread(threadRef, plan.orderKey === undefined ? {} : { orderKey: plan.orderKey }),
              gt`Failed to pin thread`,
            ))
          )
            return;
          break;
        case "reorder-pinned":
          break;
      }
      const keyWrites = plan.kind === "pin" ? plan.extraAssignments : plan.assignments;
      for (const assignment of keyWrites) {
        const thread = threadByKey.get(assignment.id);
        if (thread === undefined) continue;
        if (
          !(await run(
            (plan.kind === "move-active" ? reorderActiveThread : reorderPinnedThread)(
              scopeThreadRef(thread.environmentId, thread.id),
              assignment.orderKey,
            ),
            plan.kind === "move-active"
              ? gt`Failed to reorder active threads`
              : gt`Failed to reorder pinned threads`,
          ))
        )
          return;
      }
    })();
  };
  const performSnooze = async (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
    opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (snoozingThreadKeysRef.current.has(threadKey)) {
      return { status: "skipped" } as const;
    }
    snoozingThreadKeysRef.current.add(threadKey);
    const navigateAfterSnooze = planForwardNavigation(threadKey, opts.coSnoozingKeys);
    if (navigateAfterSnooze) departRouteThread(threadKey);
    const result = await snoozeThread(threadRef, preset.snoozedUntil);
    snoozingThreadKeysRef.current.delete(threadKey);
    if (result._tag === "Failure") {
      stayOnRouteThread(threadKey);
      return isAtomCommandInterrupted(result)
        ? ({ status: "interrupted" } as const)
        : ({ status: "failure", error: squashAtomCommandFailure(result) } as const);
    }
    if (
      shouldNavigateAfterThreadPark({
        threadKey,
        currentThreadKey: readRouteThreadKey(router),
        action: "snooze",
        now: new Date().toISOString(),
        thread: readThreadShell(threadRef),
      })
    ) {
      navigateAfterSnooze?.();
    } else {
      stayOnRouteThread(threadKey);
    }
    return { status: "success" } as const;
  };
  const attemptSnooze = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      preset: Pick<SnoozePreset, "snoozedUntil">,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      void (async () => {
        const outcome = await performSnooze(threadRef, preset, opts);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to snooze thread`,
              description: thrownErrorMessage(outcome.error, m) ?? gt`An error occurred.`,
            }),
          );
          return;
        }
      })();
    },
  );
  const readFolderThreads = (
    group: SidebarProjectSnapshot,
    shelf?: SidebarShelfKey,
  ): ReadonlyArray<EnvironmentThreadShell> => {
    const folders =
      shelf === undefined
        ? projectFoldersRef.current
        : shelf === "working"
          ? workingShelfFoldersRef.current?.folders
          : shelf === "waiting-on"
            ? waitingOnShelfFoldersRef.current?.folders
            : shelf === "snoozed"
              ? snoozedShelfFoldersRef.current?.folders
              : undefined;
    return (
      folders?.find((folder) => folder.group.projectKey === group.projectKey)?.allThreads ?? []
    );
  };
  const snoozeProjectThreads = useStableCallback(
    (
      threads: ReadonlyArray<EnvironmentThreadShell>,
      preset: Pick<SnoozePreset, "snoozedUntil">,
    ) => {
      const { snoozeable } = partitionSnoozeableFolderThreads(threads, {
        now: new Date().toISOString(),
        supportsSnooze: (environmentId) => serverConfigsRef.current.has(environmentId),
        canOperate: (environmentId) =>
          readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
      });
      if (snoozeable.length === 0) return;
      const coSnoozingKeys = new Set(snoozeable.map(threadShellKey));
      void (async () => {
        const outcomes = await Promise.all(
          snoozeable.map((thread) =>
            performSnooze(scopeThreadRef(thread.environmentId, thread.id), preset, {
              coSnoozingKeys,
            }),
          ),
        );
        const snoozedCount = outcomes.filter((outcome) => outcome.status === "success").length;
        const failures = outcomes.flatMap((outcome) =>
          outcome.status === "failure" ? [outcome.error] : [],
        );
        if (failures.length > 0) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title:
                snoozedCount > 0
                  ? gt`${plural(
                      { count: failures.length },
                      {
                        one: part`Failed to snooze ${{ count: failures.length }} thread`,
                        other: part`Failed to snooze ${{ count: failures.length }} threads`,
                      },
                    )}`
                  : snoozeable.length === 1
                    ? gt`Failed to snooze thread`
                    : gt`Failed to snooze threads`,
              description: thrownErrorMessage(failures[0], m) ?? gt`An error occurred.`,
            }),
          );
        }
      })();
    },
  );
  const wakeProjectThreads = useStableCallback((threads: ReadonlyArray<EnvironmentThreadShell>) => {
    const wakeable = threads.filter(
      (thread) =>
        serverConfigsRef.current.has(thread.environmentId) &&
        readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    );
    if (wakeable.length === 0) return;
    void (async () => {
      const outcomes = await Promise.all(
        wakeable.map((thread) => unsnoozeThread(scopeThreadRef(thread.environmentId, thread.id))),
      );
      const failures = outcomes.flatMap((result) =>
        result._tag === "Failure" && !isAtomCommandInterrupted(result)
          ? [squashAtomCommandFailure(result)]
          : [],
      );
      if (failures.length > 0) {
        const wokeCount = wakeable.length - failures.length;
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title:
              wokeCount > 0
                ? gt`${plural(
                    { count: failures.length },
                    {
                      one: part`Failed to wake ${{ count: failures.length }} thread`,
                      other: part`Failed to wake ${{ count: failures.length }} threads`,
                    },
                  )}`
                : wakeable.length === 1
                  ? gt`Failed to wake thread`
                  : gt`Failed to wake threads`,
            description: thrownErrorMessage(failures[0], m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  });
  const handleSnoozeProjectFolder = useStableCallback(
    (group: SidebarProjectSnapshot, preset: Pick<SnoozePreset, "snoozedUntil">) => {
      snoozeProjectThreads(readFolderThreads(group), preset);
    },
  );
  const handleSnoozeWorkingShelfProject = useStableCallback(
    (group: SidebarProjectSnapshot, preset: Pick<SnoozePreset, "snoozedUntil">) => {
      snoozeProjectThreads(readFolderThreads(group, "working"), preset);
    },
  );
  const handleWakeSnoozedShelfProject = useStableCallback((group: SidebarProjectSnapshot) => {
    wakeProjectThreads(readFolderThreads(group, "snoozed"));
  });
  const handleProjectFolderContextMenu = useStableCallback(
    (
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
      shelf?: SidebarShelfKey,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      const now = new Date();
      const threads = readFolderThreads(group, shelf);
      let snoozeEnvId = group.environmentId;
      let snoozePresets: ReturnType<typeof resolveSnoozePresets> = [];
      const snoozeWakeItems = (() => {
        if (!shelf || shelf === "working") {
          const partition = partitionSnoozeableFolderThreads(threads, {
            now: now.toISOString(),
            supportsSnooze: (environmentId) => serverConfigsRef.current.has(environmentId),
            canOperate: (environmentId) =>
              readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
          });
          if (partition.supportedCount === 0) return [];
          snoozeEnvId = partition.snoozeable[0]?.environmentId ?? group.environmentId;
          snoozePresets = resolveSnoozePresets(now, timestampFormat, snoozeEnvId);
          return [
            {
              id: "snooze-project" as const,
              label:
                partition.snoozeable.length > 0
                  ? gt`Snooze project (${{ count: partition.snoozeable.length }})`
                  : gt`Snooze project`,
              icon: "clock",
              disabled: partition.snoozeable.length === 0,
              children: [
                ...snoozePresets.map((preset) => ({
                  id: `snooze-project:${preset.id}`,
                  label: preset.label,
                  detail: preset.whenLabel,
                })),
                {
                  id: "snooze-project:custom",
                  label: gt`Custom…`,
                  separatorBefore: snoozePresets.length > 0,
                },
              ],
            },
          ];
        }
        if (shelf === "snoozed") {
          const supported = threads.filter((thread) =>
            serverConfigsRef.current.has(thread.environmentId),
          );
          if (supported.length === 0) return [];
          const wakeableCount = supported.filter((thread) =>
            readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
          ).length;
          return [
            {
              id: "wake-project" as const,
              label:
                wakeableCount > 0
                  ? gt`Wake project (${{ count: wakeableCount }})`
                  : gt`Wake project`,
              icon: "clock",
              disabled: wakeableCount === 0,
            },
          ];
        }
        return [];
      })();
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "new-thread", label: gt`New thread` },
              { id: "copy-path", label: gt`Copy path` },
              ...snoozeWakeItems,
              ...(canPinProject(group)
                ? [
                    group.pinned
                      ? { id: "unpin", label: gt`Unpin project`, icon: "pin-off" }
                      : { id: "pin", label: gt`Pin project`, icon: "pin" },
                  ]
                : []),
              { id: "project-settings", label: gt`Project settings`, icon: "settings" },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (clicked.value.startsWith("snooze-project:")) {
          const presetId = clicked.value.slice("snooze-project:".length);
          const preset =
            presetId === "custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(snoozePresets, presetId, timestampFormat, snoozeEnvId);
          if (preset) snoozeProjectThreads(readFolderThreads(group, shelf), preset);
          return;
        }
        switch (clicked.value) {
          case "wake-project":
            wakeProjectThreads(readFolderThreads(group, shelf));
            return;
          case "new-thread":
            startThreadInProjectFolder(group);
            return;
          case "copy-path":
            copyPathToClipboard(group.workspaceRoot, { path: group.workspaceRoot });
            return;
          case "pin":
          case "unpin":
            setProjectGroupPinned(group, clicked.value === "pin");
            return;
          case "project-settings":
            openProjectSettings(group);
            return;
        }
      })();
    },
  );
  const handleMultiSelectContextMenu = useStableCallback(
    async (position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      if (!api) return;
      const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
      const threadKeys = selectedThreadKeys.filter((threadKey) =>
        threadByKeyRef.current.has(threadKey),
      );
      if (threadKeys.length === 0) return;
      const count = threadKeys.length;
      const selectionNow = new Date();
      const selectedThreads = threadKeys.flatMap((threadKey) => {
        const thread = threadByKeyRef.current.get(threadKey);
        return thread ? [thread] : [];
      });
      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
      );
      const canWaitOnSelection =
        selectedThreads.length > 0 &&
        selectedThreads.every(
          (thread) =>
            serverConfigs.get(thread.environmentId)?.environment?.capabilities?.threadWaitingOn ===
              true &&
            canWaitOn(thread) &&
            !waitingOnThreadKeysRef.current.has(
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
            ),
        );
      const waitingOnSelectedThreads = selectedThreads.filter(
        (thread) =>
          serverConfigs.get(thread.environmentId)?.environment?.capabilities?.threadWaitingOn ===
            true &&
          waitingOnThreadKeysRef.current.has(
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
      );
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          serverConfigs.has(thread.environmentId) &&
          canSnooze(thread, { now: selectionNow.toISOString() }),
      );
      const titleRegenerationThreads = selectedThreads.filter((thread) =>
        serverConfigs.has(thread.environmentId),
      );
      const regeneratableTitleThreads = titleRegenerationThreads.filter(
        (thread) => thread.titleRegeneration == null,
      );
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem({
        supportedCount: titleRegenerationThreads.length,
        actionableCount: regeneratableTitleThreads.length,
      });
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem({
        pinnedCount: pinnedSelectedThreads.length,
      });
      // Same rule as the single-thread menu: only a settled, completed run can be marked unread.
      const markUnreadThreads = selectedThreads.filter(
        (thread) =>
          canMarkLatestRunUnread(thread.latestRun) && threadRuntimeCanArchive(thread.runtime),
      );
      // Presets sync across environments, so the first selected thread's stand for all.
      const menuOpenedAt = new Date();
      const snoozePresets = resolveSnoozePresets(
        menuOpenedAt,
        timestampFormat,
        selectedThreads[0]!.environmentId,
      );
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            ...(unpinMenuItem
              ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
              : []),
            {
              id: "settle",
              label: gt`Settle (${{ count: settlingThreads.length }})`,
              disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads, true),
            },
            ...(canWaitOnSelection
              ? [
                  {
                    id: "wait-on",
                    label: gt`Waiting On (${{ count }})`,
                    icon: "hourglass",
                    disabled: !canOperateThreads(selectedThreads),
                  },
                ]
              : waitingOnSelectedThreads.length > 0
                ? [
                    {
                      id: "clear-waiting-on",
                      label: gt`Stop waiting (${{ count: waitingOnSelectedThreads.length }})`,
                      icon: "hourglass",
                      disabled: !canOperateThreads(waitingOnSelectedThreads),
                    },
                  ]
                : []),
            ...(canSnoozeSelection
              ? [
                  {
                    id: "snooze",
                    label: gt`Snooze (${{ count }})`,
                    disabled: !canOperateThreads(selectedThreads, true),
                    children: [
                      ...snoozePresets.map((preset) => ({
                        id: `snooze:${preset.id}`,
                        label: preset.label,
                        detail: preset.whenLabel,
                        disabled: !canOperateThreads(selectedThreads, true),
                      })),
                      {
                        id: "snooze:custom",
                        label: gt`Custom…`,
                        separatorBefore: snoozePresets.length > 0,
                        disabled: !canOperateThreads(selectedThreads, true),
                      },
                    ],
                  },
                ]
              : []),
            ...(titleRegenerationMenuItem
              ? [
                  {
                    ...titleRegenerationMenuItem,
                    disabled:
                      titleRegenerationMenuItem.disabled ||
                      !canOperateThreads(regeneratableTitleThreads),
                  },
                ]
              : []),
            ...(markUnreadThreads.length > 0
              ? [
                  {
                    id: "mark-unread" as const,
                    label: gt`Mark unread (${{ count: markUnreadThreads.length }})`,
                  },
                ]
              : []),
            {
              id: "delete",
              label: gt`Delete (${{ count }})`,
              destructive: true,
              disabled: !canOperateThreads(selectedThreads),
            },
          ],
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const actionTargets =
        clicked.value === "unpin"
          ? pinnedSelectedThreads
          : clicked.value === "clear-waiting-on"
            ? waitingOnSelectedThreads
            : clicked.value === "regenerate-title"
              ? regeneratableTitleThreads
              : clicked.value === "settle"
                ? settlingThreads.flatMap((thread) => {
                    const current = threadByKeyRef.current.get(
                      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                    );
                    return current && current.settledOverride !== "settled" ? [current] : [];
                  })
                : selectedThreads;
      if (clicked.value === "settle" && actionTargets.length === 0) return;
      if (
        clicked.value !== "mark-unread" &&
        !checkThreadOperations(actionTargets, isThreadTriageAction(clicked.value))
      )
        return;
      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
              );
        if (preset) {
          const coSnoozingKeys = new Set(threadKeys);
          clearSelection();
          const outcomes = await Promise.all(
            selectedThreads.map(async (thread) => {
              const threadRef = scopeThreadRef(thread.environmentId, thread.id);
              const outcome = await performSnooze(threadRef, preset, { coSnoozingKeys });
              return { outcome, threadRef };
            }),
          );
          const snoozedThreadRefs = outcomes.flatMap(({ outcome, threadRef }) =>
            outcome.status === "success" ? [threadRef] : [],
          );
          const failures = outcomes.flatMap(({ outcome }) =>
            outcome.status === "failure" ? [outcome.error] : [],
          );

          if (failures.length > 0) {
            const firstError = failures[0];
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title:
                  snoozedThreadRefs.length > 0
                    ? gt`${plural(
                        { count: failures.length },
                        {
                          one: part`Failed to snooze ${{ count: failures.length }} thread`,
                          other: part`Failed to snooze ${{ count: failures.length }} threads`,
                        },
                      )}`
                    : gt`Failed to snooze threads`,
                description: thrownErrorMessage(firstError, m) ?? gt`An error occurred.`,
              }),
            );
          }
        }
        return;
      }
      if (clicked.value === "unpin") {
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value === "regenerate-title") {
        clearSelection();
        const toast = titleRegenerationToast(
          await Promise.all(
            regeneratableTitleThreads.map((thread) =>
              regenerateThreadTitle({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
            ),
          ),
        );
        if (toast) toastManager.add(toast);
        return;
      }
      if (clicked.value === "settle") {
        settleThreads(
          actionTargets.map((thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
        );
        clearSelection();
        return;
      }
      if (clicked.value === "wait-on") {
        const coParkingKeys = new Set(threadKeys);
        clearSelection();
        for (const thread of selectedThreads) {
          attemptWaitOn(scopeThreadRef(thread.environmentId, thread.id), { coParkingKeys });
        }
        return;
      }
      if (clicked.value === "clear-waiting-on") {
        clearSelection();
        for (const thread of waitingOnSelectedThreads) {
          attemptClearWaitingOn(scopeThreadRef(thread.environmentId, thread.id));
        }
        return;
      }
      if (clicked.value === "mark-unread") {
        for (const thread of markUnreadThreads) {
          markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt`${plural(
                { count },
                {
                  one: part`Delete ${{ count }} thread?`,
                  other: part`Delete ${{ count }} threads?`,
                },
              )}`,
              gt`This permanently clears conversation history for these threads.`,
            ].join("\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      if (
        !checkThreadOperations(
          threadKeys.flatMap((threadKey) => {
            const thread = threadByKeyRef.current.get(threadKey);
            return thread ? [thread] : [];
          }),
        )
      )
        return;
      const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
        entries: threadKeys.map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }, deletedThreadKeys) => {
          const thread = threadByKeyRef.current.get(threadKey);
          if (!thread) return null;
          return deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
            deletedThreadKeys,
          });
        },
      });
      if (firstFailure !== null) {
        const firstError = squashAtomCommandFailure(firstFailure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to delete threads`,
            description: thrownErrorMessage(firstError, m) ?? gt`An error occurred.`,
          }),
        );
      }
      removeFromSelection(
        getThreadKeysToDeselectAfterDelete(selectedThreadKeys, deletedThreadKeys, (threadKey) => {
          const threadRef = parseScopedThreadKey(threadKey);
          return threadRef !== null && readThreadShell(threadRef) !== null;
        }),
      );
    },
  );

  const handleDraftContextMenu = useStableCallback(
    (draftId: DraftId, position: { x: number; y: number }, source: ContextMenuSource) => {
      void (async () => {
        const api = readLocalApi();
        const session = useComposerDraftStore.getState().getDraftSession(draftId);
        if (!api || !session || session.promotedTo) return;
        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === session.environmentId && ref.projectId === session.projectId,
          ),
        );
        const workspacePath =
          session.worktreePath ??
          projectByKey.get(`${session.environmentId}:${session.projectId}`)?.workspaceRoot;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildDraftActionMenuItems({
              hasPath: Boolean(workspacePath),
              hasBranch: Boolean(session.branch),
              hasProject: projectGroup != null,
            }),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "project-settings":
            if (projectGroup)
              openProjectSettings(projectGroup, {
                environmentId: session.environmentId,
                projectId: session.projectId,
              });
            return;
          case "copy-path":
            if (workspacePath) copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          case "copy-branch":
            if (session.branch) copyBranchToClipboard(session.branch, { branch: session.branch });
            return;
          case "discard": {
            // The menu may outlive draft promotion; discarding then would strand the send.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
            return;
          }
        }
      })();
    },
  );

  const handleThreadContextMenu = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      source: ContextMenuSource,
      fromSearch = false,
    ) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selectionState = useThreadSelectionStore.getState();
        // Search results are not selectable rows, so they always act on their own thread.
        if (
          !fromSearch &&
          selectionState.hasSelection() &&
          selectionState.selectedThreadKeys.has(threadKey)
        ) {
          await handleMultiSelectContextMenu(position, source);
          return;
        }
        // Search results also reach threads in collapsed shelves, which are not rendered rows.
        const thread =
          threadByKeyRef.current.get(threadKey) ??
          searchableThreads.find((candidate) => threadShellKey(candidate) === threadKey);
        if (!thread) return;
        const threadWorkspacePath =
          thread.worktreePath ??
          projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.workspaceRoot ??
          null;
        const configLoaded = serverConfigs.has(thread.environmentId);
        const supportsAutoSettleOptOut =
          serverConfigs.get(thread.environmentId)?.environment?.capabilities
            ?.threadAutoSettleOptOut === true;
        const supportsWaitingOn =
          configLoaded &&
          serverConfigs.get(thread.environmentId)?.environment?.capabilities?.threadWaitingOn ===
            true;
        const isRegeneratingTitle = thread.titleRegeneration != null;
        const isSettled = settledThreadKeysRef.current.has(threadKey);
        const isWaitingOn = waitingOnThreadKeysRef.current.has(threadKey);
        const isSnoozed = snoozedThreadKeysRef.current.has(threadKey);
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
        );
        const threadProjectGroup =
          projectGroupsRef.current.find((project) =>
            project.memberProjectRefs.some(
              (projectRef) =>
                projectRef.environmentId === thread.environmentId &&
                projectRef.projectId === thread.projectId,
            ),
          ) ?? null;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildThreadActionMenuItems({
              canOperate: readEnvironmentScope(
                threadRef.environmentId,
                AuthOrchestrationOperateScope,
              ),
              canTriage: threadTriagePermitted(threadRef.environmentId),
              branch: thread.branch ?? null,
              // An archived project is not a filter choice.
              projectFilter:
                threadProjectGroup && !threadProjectGroup.archived
                  ? {
                      label: threadProjectGroup.displayName,
                      isActive: projectScopeKeys.includes(threadProjectGroup.projectKey),
                    }
                  : null,
              isPinned,
              isSettled,
              isWaitingOn,
              canWaitOnNow: canWaitOn(thread),
              autoSettleEnabled: thread.autoSettleDisabledAt == null,
              isSnoozed,
              canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
              isRegeneratingTitle,
              isRunning: !threadRuntimeCanArchive(thread.runtime),
              hasCompletedRun: canMarkLatestRunUnread(thread.latestRun),
              canShareWithGuest: appAtomRegistry.get(
                canShareWithGuestAtom(threadRef.environmentId),
              ),
              canMoveWorkspace:
                thread.lineage.relationshipToParent !== "subagent" &&
                threadCanStartHandoff(thread.handoff) &&
                readCanMoveThreadWorkspace(threadRef.environmentId),
              canContinueElsewhere:
                threadCanStartHandoff(thread.handoff) &&
                readCanMoveThreads(threadRef.environmentId),
              canTurnIntoProject: canTurnThreadIntoProject(threadRef),
              moveToProjectTargets: readMoveThreadProjectTargets(threadRef),
              canRename: !fromSearch,
              supports: {
                settlement: configLoaded,
                autoSettleOptOut: supportsAutoSettleOptOut,
                waitingOn: supportsWaitingOn,
                snooze: configLoaded,
                pinning: configLoaded,
                titleRegeneration: configLoaded,
              },
              snoozePresets,
            }),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (
          threadActionRequiresOperate(clicked.value) &&
          !checkThreadOperations([thread], isThreadTriageAction(clicked.value))
        )
          return;
        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        if (clicked.value?.startsWith("move-to-project:")) {
          const targetProjectId = ProjectId.make(clicked.value.slice("move-to-project:".length));
          const targetProjectName =
            readMoveThreadProjectTargets(threadRef).find(
              (project) => project.id === targetProjectId,
            )?.name ?? null;
          const result = await moveThreadToProject(threadRef, targetProjectId);
          if (result._tag === "Success") {
            moveThreadSuccessToast(targetProjectName, thread.title, result.value?.scheduled);
          } else if (!isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: gt`Could not move thread to project`,
                description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
              }),
            );
          }
          return;
        }
        switch (clicked.value) {
          case "filter-by-project":
            if (threadProjectGroup) {
              setProjectScopeKeys(
                projectScopeKeys.includes(threadProjectGroup.projectKey)
                  ? []
                  : [threadProjectGroup.projectKey],
              );
            }
            return;
          case "project-settings":
            if (threadProjectGroup)
              openProjectSettings(threadProjectGroup, {
                environmentId: threadRef.environmentId,
                projectId: thread.projectId,
              });
            return;
          case "new-thread-on-branch": {
            if (isMobile) setOpenMobile(false);
            const result = await settlePromise(() =>
              handleNewThread(scopeProjectRef(thread.environmentId, thread.projectId), {
                branch: thread.branch,
                worktreePath: thread.worktreePath,
                envMode: thread.worktreePath ? "worktree" : "local",
                startFromOrigin: false,
              }),
            );
            if (result._tag === "Failure") {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not create thread`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "wait-on":
            attemptWaitOn(threadRef);
            return;
          case "clear-waiting-on":
            attemptClearWaitingOn(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "pin":
            attemptPin(threadRef);
            return;
          case "unpin":
            attemptUnpin(threadRef);
            return;
          case "turn-into-project": {
            const result = await turnThreadIntoProject(threadRef);
            if (result._tag === "Success") {
              if (result.value?.scheduled) {
                toastManager.add({
                  type: "success",
                  title: gt`Project creation scheduled`,
                  description: gt`Turns into a project when this turn finishes`,
                });
              } else {
                toastManager.add({
                  type: "success",
                  title: gt`Project created`,
                  description: thread.title,
                });
              }
            } else if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not turn thread into a project`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "auto-settle:enabled":
          case "auto-settle:disabled": {
            const result = await setThreadAutoSettle(
              threadRef,
              clicked.value === "auto-settle:enabled",
            );
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to update auto-settle`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "share-guest":
            openGuestShareDialog(threadRef);
            return;
          case "move-workspace":
            openThreadWorkspaceDialog(threadRef, "project");
            return;
          case "continue-elsewhere":
            openThreadHandoffDialog(threadRef);
            return;
          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast([
              await regenerateThreadTitle({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId },
              }),
            ]);
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
          case "copy-path":
            if (!threadWorkspacePath) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Path unavailable`,
                  description: gt`This thread does not have a workspace path to copy.`,
                }),
              );
              return;
            }
            copyPathToClipboard(threadWorkspacePath, { path: threadWorkspacePath });
            return;
          case "copy-branch":
            if (thread.branch) {
              copyBranchToClipboard(thread.branch, { branch: thread.branch });
            }
            return;
          case "copy-thread":
            void copyThreadReference(
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), m),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(gt`Archive thread "${{ title: thread.title }}"?`),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            let didArchive = false;
            const result = await archiveThread(threadRef, {
              onArchived: () => {
                didArchive = true;
              },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: didArchive
                    ? gt`Thread archived, but navigation failed`
                    : gt`Failed to archive thread`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt`Delete thread "${{ title: thread.title }}"?`,
                    gt`This permanently clears conversation history for this thread.`,
                  ].join("\n"),
                  { variant: "destructive" },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to delete thread`,
                  description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          default:
            return;
        }
      })();
    },
  );
  const handleSearchResultContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) =>
      handleThreadContextMenu(threadRef, position, source, true),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts using the current thread list
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent, capture: boolean) => {
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
        return;
      }
      if (isInsideKeybindingCapture(event.target)) return;
      if (
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !isTerminalFocused() &&
        !isPreviewFocused() &&
        !isEditableKeyboardTarget(event.target)
      ) {
        const key = event.key.toLowerCase();
        if (key === "g") {
          lastGPressAtRef.current = Date.now();
          return;
        }
        if (key === "p" && Date.now() - lastGPressAtRef.current < 700) {
          lastGPressAtRef.current = 0;
          event.preventDefault();
          event.stopPropagation();
          handleGroupModeChange(groupMode === "flat" ? "project" : "flat");
          return;
        }
        if (key === "m") {
          const focusedRowKey = document.activeElement
            ?.closest("[data-sidebar-row]")
            ?.getAttribute("data-sidebar-row");
          const focusedRef =
            focusedRowKey && threadByKey.has(focusedRowKey)
              ? parseScopedThreadKey(focusedRowKey)
              : null;
          const targetRef = focusedRef ?? routeThreadRef;
          if (targetRef !== null && readMoveThreadProjectTargets(targetRef).length > 0) {
            event.preventDefault();
            event.stopPropagation();
            setMoveDialogThreadRef(targetRef);
            return;
          }
        }
      }
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        matchCommand: (candidate) =>
          capture
            ? threadTraversalDirectionFromCommand(candidate) !== null
            : threadJumpIndexFromCommand(candidate) !== null,
        readContext: () => threadShortcutContext(routeThreadRef),
      });
      const navigateToRowKey = (targetRowKey: string | null) => {
        if (!targetRowKey) return false;
        const targetDraftId = draftIdByRowKey.get(targetRowKey);
        const targetThread = threadByKey.get(targetRowKey);
        if (targetDraftId === undefined && !targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        if (targetDraftId !== undefined) navigateToDraft(targetDraftId);
        else if (targetThread)
          navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      // Traversal runs before a focused editor can consume the key. Jumps wait for the
      // bubble phase, because focused widgets (the SSH host suggestions) claim them.
      const traversalDirection = capture ? threadTraversalDirectionFromCommand(command) : null;
      const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
      if (traversalDirection === null && jumpIndex === null) return;
      if (blockConfirmationShortcut(event)) return;
      if (traversalDirection !== null) {
        navigateToRowKey(
          resolveAdjacentThreadId({
            threadIds: orderedRowKeys,
            currentThreadId: routeRowKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      if (jumpIndex === null) return;
      navigateToRowKey(orderedRowKeys[jumpIndex] ?? null);
    };
    const onCaptureKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, true);
    const onBubbleKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, false);
    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keydown", onBubbleKeyDown);
    };
  }, [
    draftIdByRowKey,
    groupMode,
    handleGroupModeChange,
    keybindings,
    navigateToDraft,
    navigateToThread,
    orderedRowKeys,
    routeRowKey,
    routeThreadRef,
    threadByKey,
  ]);

  const showJumpHints = useThreadJumpHintsVisible(keybindings, routeThreadRef);
  const draftJumpLabelById = showJumpHints
    ? new Map(
        listedDraftIds.flatMap((id) => {
          const label = jumpLabelByKey.get(`draft:${id}`);
          return label ? [[id, label] as const] : [];
        }),
      )
    : null;

  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    const scopedProjectRef = resolveScopedNewThreadProjectRef({
      shiftKey: event?.shiftKey ?? false,
      // The folder sidebar's header button always opens the picker.
      scopedProjectGroups: groupMode === "project" ? [] : scopedProjectGroups,
      viewed: newThreadContext.activeThread ?? newThreadContext.activeDraftThread,
    });
    if (scopedProjectRef) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(scopedProjectRef);
      return;
    }
    if (
      shouldCreateNewThreadInCurrentProject(
        event?.shiftKey ?? false,
        scopeGroups.length,
        projectGroups.length,
      )
    ) {
      if (isMobile) setOpenMobile(false);
      // With no current or open project, such as when every project is archived, pick one.
      void startNewThreadFromContext({
        activeDraftThread: newThreadContext.activeDraftThread,
        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
        handleNewThread,
      }).then((started) => {
        if (!started) openCommandPalette({ open: "new-thread-in" });
      });
      return;
    }
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "new-thread-in" });
  };

  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    (shouldCreateNewThreadInCurrentProject(false, scopeGroups.length, projectGroups.length)
      ? shortcutLabelForCommand(keybindings, "chat.newLocal")
      : undefined);
  const newThreadInProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newLocal");
  const handleQuickAssignProject = useStableCallback((threadRef: ScopedThreadRef) => {
    setMoveDialogThreadRef(threadRef);
  });
  const noProjectThreads = activeThreads.filter((thread) =>
    isScratchThread(thread, scratchProjectKeys),
  );
  const moveDialogThread =
    moveDialogThreadRef === null
      ? null
      : (threads.find(
          (thread) =>
            thread.environmentId === moveDialogThreadRef.environmentId &&
            thread.id === moveDialogThreadRef.threadId,
        ) ?? null);
  const hasMovableProjects = projectGroups.some((group) => !group.isScratch && !group.archived);
  const handleSidebarEmptySpaceClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (
      isSearchingThreads ||
      dragState !== null ||
      actionSweep !== null ||
      renamingThreadRef !== null
    ) {
      return;
    }
    if (!isSidebarEmptySpaceClick(event, threadListRef.current)) return;
    if (useThreadSelectionStore.getState().hasSelection()) {
      clearSelection();
      return;
    }
    if (isMobile) setOpenMobile(false);
    void openNoProjectPlaceholder();
  };
  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent
        ref={sidebarContentRef}
        className="min-h-full"
        onClick={handleSidebarEmptySpaceClick}
        fixedHeader={
          <SidebarGroup className="z-[1]">
            <SidebarThreadHeader
              hasProjects={projectGroups.length > 0}
              backgroundControl={
                allBackgroundThreads.length > 0 || showBackgroundThreads ? (
                  <SidebarHeaderIconButton
                    data-testid="sidebar-background-toggle"
                    data-active={showBackgroundThreads ? "true" : undefined}
                    aria-pressed={showBackgroundThreads}
                    label={gt`Background threads (${{
                      count: allBackgroundThreads.length,
                    }})`}
                    tooltip={
                      showBackgroundThreads
                        ? gt`Back to main sidebar`
                        : gt`Background threads (${{
                            count: allBackgroundThreads.length,
                          }})`
                    }
                    onClick={() => setShowBackgroundThreads((value) => !value)}
                  >
                    <LayersIcon className="size-4" />
                  </SidebarHeaderIconButton>
                ) : undefined
              }
              groupControl={
                <SidebarGroupModeMenu
                  mode={groupMode}
                  urgencyOrder={sidebarUrgencyOrder}
                  autoCollapseDone={sidebarAutoCollapseDone}
                  multilineRows={folderRowsMultiline}
                  workingShelfEnabled={workingShelfEnabled}
                  scheduledShelfEnabled={scheduledShelfEnabled}
                  oldestFirst={sidebarOldestFirst}
                  onModeChange={handleGroupModeChange}
                  onUrgencyOrderChange={(enabled) => {
                    setSidebarUrgencyOrder(enabled);
                    publishSidebarQueuePreferences({ urgencyOrder: enabled });
                  }}
                  onAutoCollapseDoneChange={(enabled) => {
                    setSidebarAutoCollapseDone(enabled);
                    if (enabled) setAutoCollapseOpenedKeys(new Set());
                    publishSidebarQueuePreferences({ autoCollapseDone: enabled });
                  }}
                  onMultilineRowsChange={(enabled) => {
                    void updateClientSettings({ boringSidebarMultilineRows: enabled });
                  }}
                  onWorkingShelfEnabledChange={(enabled) => {
                    void updateClientSettings({ sidebarWorkingShelfEnabled: enabled });
                    publishSidebarQueuePreferences({ workingShelfEnabled: enabled });
                  }}
                  onScheduledShelfEnabledChange={(enabled) => {
                    void updateClientSettings({ sidebarScheduledShelfEnabled: enabled });
                    publishSidebarQueuePreferences({ scheduledShelfEnabled: enabled });
                  }}
                  onOldestFirstChange={(enabled) => {
                    setSidebarOldestFirst(enabled);
                    publishSidebarQueuePreferences({ oldestFirst: enabled });
                  }}
                  onExpandAll={handleExpandAllGroups}
                  onCollapseDone={handleCollapseDoneGroups}
                  onCollapseAll={handleCollapseAllGroups}
                />
              }
              triageBar={
                !isSearchingThreads &&
                !showBackgroundThreads &&
                (isGroupedMode ||
                  sidebarThreadTagFilter !== null ||
                  hasActiveProjectTagExclusion) ? (
                  <SidebarTriageFilterBar
                    filter={triageFilter}
                    counts={triageCounts}
                    showTriageChips={isGroupedMode}
                    activeTagFilter={sidebarThreadTagFilter}
                    excludedTagScopeLabel={excludedTagScopeLabel}
                    onFilterChange={(nextFilter) => {
                      setTriageFilter(nextFilter);
                      if (nextFilter === "all" && sidebarThreadTagFilter !== null) {
                        setSidebarThreadTagFilter(null);
                      }
                    }}
                    onClearTagFilter={() => setSidebarThreadTagFilter(null)}
                    onClearExcludedTagScope={() => setProjectScopeKeys([])}
                  />
                ) : null
              }
              projectScope={
                <ProjectScopeKanbanPopover
                  open={projectScopeMenuState.open}
                  onOpenChange={(open) => dispatchProjectScopeMenu({ type: "open-changed", open })}
                  query={projectScopeMenuState.query}
                  onQueryChange={(query) =>
                    dispatchProjectScopeMenu({ type: "query-changed", query })
                  }
                  scopeGroups={scopeGroups}
                  archivedProjectGroups={archivedProjectGroups}
                  projectScopeKeys={projectScopeKeys}
                  onSetProjectScopeKeys={setProjectScopeKeys}
                  onToggleProjectScopeKey={toggleProjectScopeKey}
                  isUntaggedExclusion={isUntaggedExclusion}
                  excludedProjectTags={excludedProjectTags}
                  onToggleExcludedTag={toggleExcludedProjectTag}
                  onExcludeOnlyUntagged={handleExcludeOnlyUntagged}
                  activeOnly={sidebarProjectScopeActiveOnly}
                  hasSettledOnlyProjects={hasSettledOnlyProjects}
                  activeProjectKeySet={activeProjectKeySet}
                  onToggleActiveOnly={() =>
                    setSidebarProjectScopeActiveOnly(!sidebarProjectScopeActiveOnly)
                  }
                  tagCandidates={tagCandidates}
                  effectiveTagsByProjectKey={effectiveTagsByProjectKey}
                  tagSummaries={tagSummaries}
                  untaggedProjectKeys={untaggedProjectKeys}
                  suggestedBundles={suggestedBundles}
                  showSuggestBanner={showSuggestBanner}
                  onApplySuggestedBundles={() => applySuggestedBundles(suggestedBundles)}
                  onDismissSuggestedBundles={() => setDismissedSuggestSignature(suggestSignature)}
                  onOpenAddProject={openAddProjectCommandPalette}
                  onOpenProjectSettings={handleProjectSettings}
                  canPinProject={canPinProject}
                  setProjectGroupPinned={setProjectGroupPinned}
                  canArchiveProject={canArchiveProject}
                  canEditProjectIcon={canEditProjectIcon}
                  updateProjectGroup={updateProjectGroup}
                  showProjectEnvironments={showProjectEnvironments}
                  primaryEnvironmentId={primaryEnvironmentId}
                  environmentMachineById={environmentMachineById}
                  trigger={
                    <SidebarHeaderIconButton
                      role="combobox"
                      aria-expanded={projectScopeMenuState.open}
                      data-active={hasActiveProjectTagExclusion ? "true" : undefined}
                      label={
                        isUntaggedExclusion
                          ? gt`Projects: Untagged`
                          : isExplicitTagsExclusion
                            ? gt`Projects: Excluding ${{
                                tags: excludedProjectTags.join(", "),
                              }}`
                            : activeProjectTag
                              ? gt`Projects: ${{ projects: activeProjectTag }}`
                              : scopedProjectGroups.length > 0
                                ? gt`Projects: ${{
                                    projects: scopedProjectGroups
                                      .map((project) => project.displayName)
                                      .join(", "),
                                  }}`
                                : gt`Projects`
                      }
                    >
                      {scopedProjectGroups.length > 1 ? (
                        <span className="flex shrink-0">
                          {scopedProjectGroups.slice(0, 2).map((project, index) => (
                            <span
                              key={project.projectKey}
                              className={
                                index === 0
                                  ? "flex"
                                  : "-ml-1 flex rounded-[25%] bg-sidebar ring-2 ring-sidebar"
                              }
                            >
                              <ProjectFavicon
                                project={project}
                                fallbackProjects={groupIconFallbacks(
                                  project.memberProjects,
                                  project,
                                )}
                                className="size-3.5"
                              />
                            </span>
                          ))}
                        </span>
                      ) : scopedProjectGroups[0] ? (
                        <span className="flex shrink-0">
                          <ProjectFavicon
                            project={scopedProjectGroups[0]}
                            fallbackProjects={groupIconFallbacks(
                              scopedProjectGroups[0].memberProjects,
                              scopedProjectGroups[0],
                            )}
                            className="size-4"
                          />
                        </span>
                      ) : hasActiveProjectTagExclusion ? (
                        <span className="relative flex shrink-0">
                          <FolderIcon className="size-4 text-sidebar-foreground" />
                          <span
                            aria-hidden
                            className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-primary ring-2 ring-sidebar"
                          />
                        </span>
                      ) : (
                        <FolderIcon className="size-4" />
                      )}
                    </SidebarHeaderIconButton>
                  }
                />
              }
              onNewThread={handleNewThreadClick}
              newThreadDisabled={projects.length === 0}
              newThreadShortcutLabel={newThreadShortcutLabel}
              newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
              showNewThreadInProjectHint={
                !shouldCreateNewThreadInCurrentProject(
                  false,
                  scopeGroups.length,
                  projectGroups.length,
                )
              }
              searchInputRef={threadSearchInputRef}
              searchQuery={threadSearchQuery}
              onSearchQueryChange={(value) => {
                setThreadSearchQuery(value);
                setScrollActiveSearchResult(true);
                setSearchHighlightKey(null);
              }}
              onSearchKeyDown={handleThreadSearchKeyDown}
              isSearching={isSearchingThreads}
              searchResultCount={threadSearchResults.length}
              activeSearchResultIndex={activeSearchResultIndex}
              onClearSearch={clearThreadSearch}
            />
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          {isSearchingThreads ? (
            threadSearchResults.length > 0 ? (
              <DndContext
                sensors={dndSensors}
                autoScroll={false}
                onDragStart={(event) => {
                  contextDragKeyRef.current = String(event.active.id);
                }}
              >
                <ul
                  ref={searchResultsListRef}
                  id="sidebar-thread-search-results"
                  role="listbox"
                  aria-label={gt`Thread search results`}
                  className="flex flex-col gap-px"
                >
                  {threadSearchResults.map((thread, index) => {
                    const threadKey = scopedThreadKey(
                      scopeThreadRef(thread.environmentId, thread.id),
                    );
                    const isHighlighted = activeSearchResultIndex === index;
                    return (
                      <SidebarSearchResultRow
                        isSettled={settledThreadKeys.has(threadKey)}
                        key={threadKey}
                        thread={thread}
                        project={
                          projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                        }
                        projectIconFallbacks={projectIconFallbacksByKey.get(
                          `${thread.environmentId}:${thread.projectId}`,
                        )}
                        projectDisplayName={
                          projectDisplayNameByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          ) ?? null
                        }
                        environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                        environmentMachine={
                          environmentMachineById.get(thread.environmentId) ?? "server"
                        }
                        providerEntryByInstanceId={
                          providerEntriesByEnvironment.get(thread.environmentId) ??
                          EMPTY_PROVIDER_ENTRIES
                        }
                        isHighlighted={isHighlighted}
                        scrollIntoView={isHighlighted && scrollActiveSearchResult}
                        isRouteActive={routeRowThreadKey === threadKey}
                        resultId={threadSearchResultId(index)}
                        searchMatch={
                          threadSearchMatchByKey.get(
                            threadSearchMatchKey({
                              environmentId: thread.environmentId,
                              threadId: thread.id,
                            }),
                          ) ?? null
                        }
                        searchQuery={threadSearchQuery}
                        searchMatchQuery={threadSearch.query}
                        onHighlight={() => {
                          setScrollActiveSearchResult(false);
                          setActiveSearchResultIndex(index);
                        }}
                        onSelect={() => selectThreadSearchResult(thread)}
                        onContextMenu={handleSearchResultContextMenu}
                        onFileDropThreads={handleThreadFileDrop}
                      />
                    );
                  })}
                </ul>
              </DndContext>
            ) : (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                {threadSearch.isPending
                  ? gt`Searching thread messages…`
                  : threadSearch.failed
                    ? gt`Couldn't search thread messages`
                    : gt`No threads found`}
              </p>
            )
          ) : null}
          {!isSearchingThreads && showBackgroundThreads ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between px-2 pt-0.5">
                <span className="text-2xs font-medium uppercase tracking-wider text-sidebar-muted-foreground">
                  {gt`Background (${{ count: allBackgroundThreads.length }})`}
                </span>
                <button
                  type="button"
                  onClick={() => setShowBackgroundThreads(false)}
                  className="cursor-pointer rounded px-1.5 py-0.5 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {gt`Back`}
                </button>
              </div>
              {allBackgroundThreads.length > 0 ? (
                <DndContext
                  sensors={dndSensors}
                  autoScroll={false}
                  onDragStart={(event) => {
                    contextDragKeyRef.current = String(event.active.id);
                  }}
                >
                  <ul
                    role="list"
                    aria-label={gt`Background threads`}
                    className="flex flex-col gap-px"
                  >
                    {allBackgroundThreads.map((thread, index) => {
                      const threadKey = scopedThreadKey(
                        scopeThreadRef(thread.environmentId, thread.id),
                      );
                      return (
                        <SidebarSearchResultRow
                          key={threadKey}
                          isSettled={
                            settledThreadKeys.has(threadKey) || thread.settledOverride === "settled"
                          }
                          thread={thread}
                          project={
                            projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                          }
                          projectIconFallbacks={projectIconFallbacksByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          )}
                          projectDisplayName={
                            projectDisplayNameByKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            ) ?? null
                          }
                          environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                          environmentMachine={
                            environmentMachineById.get(thread.environmentId) ?? "server"
                          }
                          providerEntryByInstanceId={
                            providerEntriesByEnvironment.get(thread.environmentId) ??
                            EMPTY_PROVIDER_ENTRIES
                          }
                          isHighlighted={false}
                          scrollIntoView={false}
                          isRouteActive={routeRowThreadKey === threadKey}
                          resultId={`sidebar-background-thread-${index}`}
                          searchMatch={null}
                          searchQuery=""
                          onHighlight={() => {}}
                          onSelect={() => {
                            navigateToThread(scopeThreadRef(thread.environmentId, thread.id));
                          }}
                          onContextMenu={handleSearchResultContextMenu}
                          onFileDropThreads={handleThreadFileDrop}
                        />
                      );
                    })}
                  </ul>
                </DndContext>
              ) : (
                <p
                  role="status"
                  className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
                >
                  {gt`No background threads`}
                </p>
              )}
            </div>
          ) : null}
          {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
          {!isSearchingThreads &&
          !showBackgroundThreads &&
          !hasGroupedQueueItems &&
          visibleDraftSessionCount === 0 &&
          pinnedThreads.length +
            activeThreads.length +
            workingThreads.length +
            snoozedThreads.length ===
            0 &&
          (settledCount === 0 || scopedProjectGroups.length > 0 || hasActiveProjectTagExclusion) ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.length === 0 ? (
                <>
                  <span>
                    <T>No projects yet</T>
                  </span>
                  <button
                    type="button"
                    onClick={openAddProjectCommandPalette}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    <T>Add project</T>
                  </button>
                </>
              ) : sidebarThreadTagFilter !== null || triageFilter !== "all" ? (
                <>
                  <span>
                    <T>No threads match this filter</T>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setTriageFilter("all");
                      setSidebarThreadTagFilter(null);
                    }}
                    className="inline-flex cursor-pointer items-center rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all</T>
                  </button>
                </>
              ) : hasActiveProjectTagExclusion ? (
                <>
                  <span>
                    {isUntaggedExclusion
                      ? settledCount > 0
                        ? gt`No active untagged threads`
                        : gt`No untagged threads yet`
                      : settledCount > 0
                        ? gt`No active threads outside excluded tags`
                        : gt`No threads outside excluded tags yet`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProjectScopeKeys([])}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all projects</T>
                  </button>
                </>
              ) : scopedProjectGroups.length > 0 ? (
                <>
                  <span>
                    {settledCount > 0
                      ? scopedProjectGroups.length > 1
                        ? gt`No active threads in these projects`
                        : gt`No active threads in ${{ project: scopedProjectGroups[0]!.displayName }}`
                      : scopedProjectGroups.length > 1
                        ? gt`No threads in these projects yet`
                        : gt`No threads in ${{ project: scopedProjectGroups[0]!.displayName }} yet`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProjectScopeKeys([])}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all projects</T>
                  </button>
                </>
              ) : (
                <T>No threads yet</T>
              )}
            </div>
          ) : null}
          {!isSearchingThreads && !showBackgroundThreads ? (
            <DndContext
              sensors={dndSensors}
              autoScroll={isContextDrag ? false : SIDEBAR_AUTO_SCROLL}
              collisionDetection={dndCollisionDetection}
              modifiers={dndModifiers}
              onDragStart={handleThreadDragStart}
              onDragOver={handleThreadDragOver}
              onDragEnd={handleThreadDragEnd}
            >
              <SortableContext items={sortableIds} strategy={sidebarSortingStrategy}>
                <ul
                  ref={attachTreeRef}
                  // Presentation flattens VoiceOver's list interaction boundary while preserving descendant
                  // controls.
                  role="presentation"
                  className={cn(
                    "relative flex flex-col gap-px",
                    sidebarListItems.length > 0 && "flex-1",
                    actionSweep !== null && "**:pointer-events-none",
                    // Projected rows (two boundary labels, two hints) extend the scroll range; a range that
                    // shrinks as the target changes clamps scrollTop and flips the target under a still pointer.
                    dragState !== null &&
                      "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-30 after:h-px after:content-['']",
                  )}
                >
                  {(() => {
                    const renderThreadRow = (
                      thread: EnvironmentThreadShell,
                      section: SidebarSection,
                      // The tree row of the project folder or status group this row sits in.
                      groupRow?: string,
                      options?: { readonly forceCard?: boolean },
                    ) => {
                      const threadKey = scopedThreadKey(
                        scopeThreadRef(thread.environmentId, thread.id),
                      );
                      const isCard =
                        section === "active" || section === "pinned" || section === "working";
                      const rowVariant =
                        groupRow && !options?.forceCard
                          ? folderRowsMultiline
                            ? "folder-multiline"
                            : "folder"
                          : isCard
                            ? "card"
                            : "slim";
                      const canQuickAssign =
                        isGroupedMode &&
                        (section === "active" || section === "working") &&
                        hasMovableProjects &&
                        isScratchThread(thread, scratchProjectKeys) &&
                        serverConfigs.get(thread.environmentId)?.environment?.capabilities
                          ?.threadProjectMove === true;
                      const scheduledMeta =
                        section === "scheduled"
                          ? scheduledTaskByThreadKey.get(threadKey)
                          : undefined;
                      const scheduledLabel = scheduledMeta
                        ? formatCompactScheduleBadge(
                            scheduledMeta.task.schedule,
                            timestampFormat,
                            scheduledMeta.timeZone,
                            m,
                          )
                        : null;
                      const collisions = collisionsByScopedThreadKey.get(threadKey);
                      const collisionCount = collisions?.length ?? 0;
                      const collisionSummary =
                        collisionCount > 0 && collisions
                          ? gt`Touches overlap with ${collisions.map((collision) => collision.otherThreadTitle).join(", ")}`
                          : undefined;
                      return (
                        <SortableThreadRow
                          key={threadKey}
                          sortableId={threadKey}
                          contextDrag={isContextDrag}
                          sortableDisabled={
                            renamingThreadKey === threadKey ||
                            !draggableThreadKeys.has(threadKey) ||
                            optimisticDrop !== null
                          }
                          thread={thread}
                          variant={rowVariant}
                          layout={rowLayout}
                          navigationParent={
                            groupRow ??
                            (section === "working" ||
                            section === "waiting-on" ||
                            section === "scheduled" ||
                            section === "snoozed" ||
                            section === "settled"
                              ? `shelf:${section}`
                              : undefined)
                          }
                          showGroupRail={groupRow !== undefined}
                          onQuickAssignProject={
                            canQuickAssign ? handleQuickAssignProject : undefined
                          }
                          variantAction={
                            section === "snoozed"
                              ? "unsnooze"
                              : section === "waiting-on"
                                ? "clear-waiting-on"
                                : section === "settled"
                                  ? "unsettle"
                                  : "settle"
                          }
                          settlementSupported={serverConfigs.has(thread.environmentId)}
                          waitingOnSupported={
                            serverConfigs.get(thread.environmentId)?.environment?.capabilities
                              ?.threadWaitingOn === true
                          }
                          snoozeSupported={serverConfigs.has(thread.environmentId)}
                          pinningSupported={serverConfigs.has(thread.environmentId)}
                          multiplePullRequestsSupported={serverConfigs.has(thread.environmentId)}
                          isPinned={thread.pinnedAt != null}
                          collisionCount={collisionCount}
                          collisionSummary={collisionSummary}
                          dropVerb={
                            dragState?.activeKey === threadKey
                              ? resolveSidebarDropVerb(dragState.activeSection, dragTargetSection)
                              : null
                          }
                          dragOverPinned={
                            dragState?.activeKey === threadKey && dragTargetSection === "pinned"
                          }
                          sweepAction={actionSweep?.keys.has(threadKey) ? actionSweep.action : null}
                          snoozeWakeLabelText={
                            section === "snoozed" && thread.snoozedUntil != null
                              ? snoozeWakeLabel(
                                  thread.snoozedUntil,
                                  { now: new Date().toISOString() },
                                  messages,
                                )
                              : null
                          }
                          scheduledLabel={scheduledLabel}
                          scheduledIsWebhook={scheduledMeta?.task.schedule.type === "webhook"}
                          wokeAt={threadWokeAt(thread, { now: snoozeNow })}
                          isActive={routeRowThreadKey === threadKey}
                          revealRef={routeRowThreadKey === threadKey ? revealActiveRow : undefined}
                          isRouteThread={routeThreadKey === threadKey}
                          readOpensPullRequestsInRightPanel={readOpensPullRequestsInRightPanel}
                          jumpLabel={showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null}
                          environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                          environmentMachine={
                            environmentMachineById.get(thread.environmentId) ?? "server"
                          }
                          project={
                            projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                          }
                          projectIconFallbacks={projectIconFallbacksByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          )}
                          projectDisplayName={
                            projectDisplayNameByKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            ) ?? null
                          }
                          projectTags={
                            effectiveTagsByProjectRefKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            ) ?? EMPTY_PROJECT_TAGS
                          }
                          providerEntryByInstanceId={
                            providerEntriesByEnvironment.get(thread.environmentId) ??
                            EMPTY_PROVIDER_ENTRIES
                          }
                          timestampFormat={timestampFormat}
                          onThreadClick={handleThreadClickStable}
                          onThreadActivate={navigateToThread}
                          onStartRename={startThreadRename}
                          onRenameTitleChange={setRenamingTitle}
                          onCommitRename={commitThreadRename}
                          onCancelRename={cancelThreadRename}
                          isRenaming={renamingThreadKey === threadKey}
                          renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
                          onContextMenu={handleThreadContextMenu}
                          onSettle={attemptSettleStable}
                          onActionSweepStart={startActionSweep}
                          onUnsettle={attemptUnsettle}
                          onWaitOn={attemptWaitOnStable}
                          onClearWaitingOn={attemptClearWaitingOnStable}
                          onSnooze={attemptSnooze}
                          onUnsnooze={attemptUnsnooze}
                          onUnpin={attemptUnpin}
                          onAcknowledgeWoke={acknowledgeWoke}
                          onFileDropThreads={handleThreadFileDrop}
                        />
                      );
                    };
                    const from = isContextDrag ? null : (dragState?.activeSection ?? null);
                    const items: ReactNode[] = [
                      <SidebarDraftBlock
                        key="draft-sessions"
                        draftIds={draftIds}
                        routeDraftComposer={routeDraftComposer}
                        terminalLabels={draftTerminalLabels}
                        jumpLabelByDraftId={draftJumpLabelById}
                        projectByKey={projectByKey}
                        projectIconFallbacksByKey={projectIconFallbacksByKey}
                        projectDisplayNameByKey={projectDisplayNameByKey}
                        routeDraftId={routeDraftIdForRows}
                        layout={rowLayout}
                        onNavigateToDraft={navigateToDraft}
                        onDraftContextMenu={handleDraftContextMenu}
                      />,
                    ];
                    if (isGroupedMode && pinnedThreads.length > 0) {
                      items.push(
                        <SidebarPinnedStrip
                          key="pinned-strip"
                          threads={pinnedThreads}
                          routeRowThreadKey={routeRowThreadKey}
                          revealRef={
                            pinnedThreads.some(
                              (thread) =>
                                scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) ===
                                routeRowThreadKey,
                            )
                              ? revealActiveRow
                              : undefined
                          }
                          snoozeNow={snoozeNow}
                          onThreadClick={handleThreadClickStable}
                          onContextMenu={handleThreadContextMenu}
                          onUnpin={attemptUnpin}
                          canUnpin={(thread) =>
                            serverConfigs.has(thread.environmentId) && canOperateThreads([thread])
                          }
                        />,
                      );
                    }
                    const pushShelfProjectFolders = (
                      shelf: SidebarShelfKey,
                      shelfFolders: NonNullable<typeof workingShelfFolders>,
                    ) => {
                      for (const folder of shelfFolders.folders) {
                        const folderRowId = sidebarShelfFolderRowId(shelf, folder.group.projectKey);
                        items.push(
                          <SidebarShelfProjectHeader
                            key={folderRowId}
                            shelf={shelf}
                            group={folder.group}
                            collapsed={folder.collapsed}
                            totalCount={folder.totalCount}
                            timestampFormat={timestampFormat}
                            canWake={folder.canWake}
                            onWake={handleWakeSnoozedShelfProject}
                            canSnooze={folder.canSnooze}
                            snoozeEnvironmentId={folder.snoozeEnvironmentId}
                            onSnooze={handleSnoozeWorkingShelfProject}
                            onNewThread={startThreadInProjectFolder}
                            onToggle={toggleShelfProjectFolder}
                            onContextMenu={handleProjectFolderContextMenu}
                          />,
                        );
                        for (const thread of folder.threads) {
                          items.push(renderThreadRow(thread, shelf, folderRowId));
                        }
                      }
                      for (const thread of shelfFolders.ungroupedThreads) {
                        items.push(renderThreadRow(thread, shelf));
                      }
                    };
                    for (const item of sidebarListItems) {
                      if (item.kind === "thread") {
                        // Grouped modes draw pinned and active rows in their own containers below.
                        if (
                          isGroupedMode &&
                          (item.section === "active" || item.section === "pinned")
                        ) {
                          continue;
                        }
                        if (
                          (item.section === "working" && workingShelfFolders !== null) ||
                          (item.section === "waiting-on" && waitingOnShelfFolders !== null) ||
                          (item.section === "scheduled" && scheduledShelfFolders !== null) ||
                          (item.section === "snoozed" && snoozedShelfFolders !== null) ||
                          (item.section === "settled" && settledShelfFolders !== null)
                        ) {
                          continue;
                        }
                        items.push(renderThreadRow(threadByKey.get(item.key)!, item.section));
                        continue;
                      }
                      if (
                        isGroupedMode &&
                        (item.marker === "pinned-header" || item.marker === "pinned-divider")
                      ) {
                        continue;
                      }
                      if (projectFolders !== null && item.marker === "active-placeholder") {
                        if (
                          projectFolders.length === 0 &&
                          (triageFilter !== "all" || sidebarThreadTagFilter !== null)
                        ) {
                          items.push(
                            <li
                              key="triage-filter-empty"
                              className="flex list-none flex-col items-center gap-2 px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
                            >
                              <span>
                                <T>No threads match this filter</T>
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setTriageFilter("all");
                                  setSidebarThreadTagFilter(null);
                                }}
                                className="inline-flex cursor-pointer items-center rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                              >
                                <T>Show all</T>
                              </button>
                            </li>,
                          );
                        } else {
                          for (const folder of projectFolders) {
                            const canAcceptThreadDrop =
                              draggedMoveTargetKeys !== null &&
                              !folder.group.isScratch &&
                              folder.group.memberProjectRefs.some((ref) =>
                                draggedMoveTargetKeys.has(`${ref.environmentId}:${ref.projectId}`),
                              );
                            const canOrganizeFolder =
                              folder.group.isScratch &&
                              hasMovableProjects &&
                              folder.allThreads.some(
                                (thread) =>
                                  serverConfigs.get(thread.environmentId)?.environment?.capabilities
                                    ?.threadProjectMove === true,
                              );
                            items.push(
                              <SidebarProjectFolderHeader
                                key={`project-folder:${folder.group.projectKey}`}
                                group={folder.group}
                                collapsed={folder.collapsed}
                                totalCount={folder.totalCount}
                                hiddenThreads={folder.hiddenThreads}
                                snoozeNow={snoozeNow}
                                timestampFormat={timestampFormat}
                                snoozeEnvironmentId={folder.snoozeEnvironmentId}
                                canSnooze={folder.canSnooze}
                                canAcceptThreadDrop={canAcceptThreadDrop}
                                onOrganize={
                                  canOrganizeFolder
                                    ? () => setOrganizeNoProjectOpen(true)
                                    : undefined
                                }
                                onToggle={handleToggleProjectFolder}
                                onNewThread={startThreadInProjectFolder}
                                onSnooze={handleSnoozeProjectFolder}
                                onContextMenu={handleProjectFolderContextMenu}
                              />,
                            );
                            for (const thread of folder.threads) {
                              items.push(
                                renderThreadRow(
                                  thread,
                                  "active",
                                  sidebarFolderRowId(folder.group.projectKey),
                                ),
                              );
                            }
                          }
                        }
                        continue;
                      }
                      if (statusGroups !== null && item.marker === "active-placeholder") {
                        if (
                          statusGroups.length === 0 &&
                          (triageFilter !== "all" || sidebarThreadTagFilter !== null)
                        ) {
                          items.push(
                            <li
                              key="triage-filter-empty"
                              className="flex list-none flex-col items-center gap-2 px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
                            >
                              <span>
                                <T>No threads match this filter</T>
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setTriageFilter("all");
                                  setSidebarThreadTagFilter(null);
                                }}
                                className="inline-flex cursor-pointer items-center rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                              >
                                <T>Show all</T>
                              </button>
                            </li>,
                          );
                        } else {
                          for (const bucket of statusGroups) {
                            const statusRowId = sidebarStatusGroupRowId(bucket.key);
                            items.push(
                              <SidebarStatusGroupHeader
                                key={statusRowId}
                                bucketKey={bucket.key}
                                collapsed={bucket.collapsed}
                                totalCount={bucket.totalCount}
                                hiddenCount={bucket.hiddenCount}
                                onToggle={handleToggleStatusGroup}
                              />,
                            );
                            for (const thread of bucket.threads) {
                              items.push(
                                renderThreadRow(thread, "active", statusRowId, {
                                  forceCard: true,
                                }),
                              );
                            }
                          }
                        }
                        continue;
                      }
                      switch (item.marker) {
                        case "pinned-header":
                          items.push(
                            <SidebarDragBoundary
                              key="pinned-header"
                              marker="pinned-header"
                              label={gt({ context: "sidebar section" })`Pinned`}
                              visible={from !== null}
                              isDropTarget={dragTargetSection === "pinned"}
                            />,
                          );
                          break;
                        case "pinned-divider":
                          items.push(
                            <SidebarDragBoundary
                              key="pinned-divider"
                              marker="pinned-divider"
                              label={gt({ context: "sidebar section" })`Active`}
                              visible={from !== null}
                              isDropTarget={dragTargetSection === "active"}
                            />,
                          );
                          break;
                        case "active-placeholder":
                          items.push(
                            <SidebarSectionPlaceholder
                              key="active-placeholder"
                              marker="active-placeholder"
                              label={gt({ context: "sidebar section" })`Active`}
                              showHint={
                                from !== null &&
                                (activeThreads.length === 0 ||
                                  (from === "active" &&
                                    activeThreads.length === 1 &&
                                    dragTargetSection !== null &&
                                    dragTargetSection !== "active"))
                              }
                              isDropTarget={dragTargetSection === "active"}
                            />,
                          );
                          break;
                        case "working-header":
                          items.push(
                            <SidebarSectionHeader
                              key="working-shelf-header"
                              marker="working-header"
                              className="mt-auto"
                              label={gt({ context: "sidebar section" })`Working`}
                              count={workingThreads.length}
                              toggle={{
                                expanded: workingShelfExpanded,
                                onToggle: toggleWorkingShelf,
                              }}
                            />,
                          );
                          if (workingShelfFolders !== null) {
                            pushShelfProjectFolders("working", workingShelfFolders);
                          }
                          break;
                        case "waiting-on-header":
                          items.push(
                            <SidebarSectionHeader
                              key="waiting-on-shelf-header"
                              marker="waiting-on-header"
                              className={cn(workingThreads.length === 0 && "mt-auto")}
                              label={gt({ context: "sidebar section" })`Waiting On`}
                              count={waitingOnThreads.length}
                              dragging={from !== null}
                              isDropTarget={dragTargetSection === "waiting-on"}
                              toggle={{
                                expanded: waitingOnShelfExpanded,
                                onToggle: toggleWaitingOnShelf,
                              }}
                            />,
                          );
                          if (waitingOnShelfFolders !== null) {
                            pushShelfProjectFolders("waiting-on", waitingOnShelfFolders);
                          }
                          break;
                        case "scheduled-header":
                          items.push(
                            <SidebarSectionHeader
                              key="scheduled-shelf-header"
                              marker="scheduled-header"
                              className={cn(
                                workingThreads.length === 0 &&
                                  !showsWaitingOnShelfHeader &&
                                  "mt-auto",
                              )}
                              label={gt({ context: "sidebar section" })`Scheduled`}
                              count={scheduledThreads.length}
                              toggle={{
                                expanded: scheduledShelfExpanded,
                                onToggle: toggleScheduledShelf,
                              }}
                              action={
                                <Tooltip>
                                  <TooltipTrigger
                                    render={
                                      <button
                                        type="button"
                                        data-testid="sidebar-scheduled-shelf-open"
                                        aria-label={gt`Open Scheduled/Automations`}
                                        onClick={() => {
                                          if (isMobile) setOpenMobile(false);
                                          void router.navigate({ to: "/scheduled" });
                                        }}
                                        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                      />
                                    }
                                  >
                                    <CalendarIcon aria-hidden className="size-3.5" />
                                  </TooltipTrigger>
                                  <TooltipPopup side="top">
                                    <T>Scheduled/Automations</T>
                                  </TooltipPopup>
                                </Tooltip>
                              }
                            />,
                          );
                          if (scheduledShelfFolders !== null) {
                            pushShelfProjectFolders("scheduled", scheduledShelfFolders);
                          }
                          break;
                        case "snoozed-header":
                          items.push(
                            <SidebarSectionHeader
                              key="snoozed-shelf-header"
                              marker="snoozed-header"
                              className={cn(
                                workingThreads.length === 0 &&
                                  !showsWaitingOnShelfHeader &&
                                  scheduledThreads.length === 0 &&
                                  "mt-auto",
                              )}
                              label={gt({ context: "sidebar section" })`Snoozed`}
                              count={snoozedThreads.length}
                              toggle={{
                                expanded: snoozedShelfExpanded,
                                onToggle: toggleSnoozedShelf,
                              }}
                            />,
                          );
                          if (snoozedShelfFolders !== null) {
                            pushShelfProjectFolders("snoozed", snoozedShelfFolders);
                          }
                          break;
                        case "settled-header":
                          items.push(
                            <SidebarSectionHeader
                              key="settled-shelf-header"
                              marker="settled-header"
                              className={cn(
                                workingThreads.length +
                                  scheduledThreads.length +
                                  snoozedThreads.length ===
                                  0 &&
                                  !showsWaitingOnShelfHeader &&
                                  "mt-auto",
                              )}
                              label={gt({ context: "sidebar section" })`Settled`}
                              count={settledCount}
                              dragging={from !== null}
                              isDropTarget={dragTargetSection === "settled"}
                              toggle={{
                                expanded: settledShelfExpanded,
                                onToggle: toggleSettledShelf,
                              }}
                            />,
                          );
                          break;
                        case "settled-placeholder":
                          items.push(
                            <SidebarSectionPlaceholder
                              key="settled-placeholder"
                              marker="settled-placeholder"
                              label={gt({ context: "sidebar section" })`Settled`}
                              showHint={
                                from !== null &&
                                (shelfListedSettledThreads.length === 0 ||
                                  (from === "settled" &&
                                    shelfListedSettledThreads.length === 1 &&
                                    dragTargetSection !== null &&
                                    dragTargetSection !== "settled"))
                              }
                              isDropTarget={dragTargetSection === "settled"}
                            />,
                          );
                          if (settledShelfFolders !== null) {
                            pushShelfProjectFolders("settled", settledShelfFolders);
                          }
                          break;
                      }
                    }
                    return items;
                  })()}
                  {settledShelfExpanded && hiddenSettledCount > 0 ? (
                    <li className="list-none">
                      <button
                        type="button"
                        data-sidebar-row="settled:more"
                        data-sidebar-parent="shelf:settled"
                        aria-disabled={olderSettledShelf.loading}
                        onClick={() => {
                          if (olderSettledShelf.loading) return;
                          olderSettledShelf.retry();
                          // A failed page was already counted when it was first asked for.
                          if (!olderSettledShelf.failed) showMoreSettled();
                        }}
                        className={REVEAL_ROW_CLASS_NAME}
                      >
                        {/* Plus means "add", so revealing more uses a chevron. */}
                        <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
                        {olderSettledShelf.loading
                          ? gt`Loading`
                          : olderSettledShelf.failed
                            ? gt`Could not load older threads. Retry`
                            : gt`${plural(
                                {
                                  count: Math.min(
                                    hiddenSettledCount,
                                    THREAD_LIST_SETTLED_PAGE_COUNT,
                                  ),
                                },
                                {
                                  one: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                  other: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                },
                              )}`}
                      </button>
                    </li>
                  ) : null}
                </ul>
              </SortableContext>
            </DndContext>
          ) : null}
        </SidebarGroup>
      </SidebarContent>
      <SidebarHumanTasksShelf activeThreadRef={routeThreadRef} />
      <SidebarChromeFooter />
      <SidebarMoveThreadDialog
        thread={moveDialogThread}
        projectByKey={projectByKey}
        onClose={() => setMoveDialogThreadRef(null)}
        onMoveThread={performMoveThreadToProject}
      />
      <SidebarOrganizeNoProjectDialog
        open={organizeNoProjectOpen}
        threads={noProjectThreads}
        projectByKey={projectByKey}
        onClose={() => setOrganizeNoProjectOpen(false)}
        onMoveThread={performMoveThreadToProject}
      />
    </SidebarFolderDrop>
  );
}
