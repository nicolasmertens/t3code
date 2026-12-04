import type {
  EnvironmentId,
  EnvironmentMachineKind,
  ProjectBundleStyle,
  ProjectIconColor,
  ProjectIconOverride,
} from "@t3tools/contracts";
import {
  collectProjectTagSummaries,
  collectUntaggedProjectKeys,
  projectMatchesScopeSearchQuery,
  resolveEffectiveProjectTags,
  sortTagSummariesWithEmptyBundles,
  type ProjectTagBundleSuggestion,
  type ProjectTagCandidate,
  type ProjectTagSummary,
} from "@t3tools/client-runtime/state/project-tags";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FilterIcon,
  FolderIcon,
  FolderPlusIcon,
  GripVerticalIcon,
  LayersIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  SettingsIcon,
  TagIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "~/lib/utils";
import type { useProjectGroupUpdate } from "../../hooks/useProjectGroupUpdate";
import { useProjectKanbanBoardState, useProjectTags } from "../../hooks/useProjectTags";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  BundleStyleMarker,
  BundleStylePopover,
  computePopoverCoords,
  ProjectStyleAndBundlesPopover,
} from "./ProjectScopeKanbanEditors";

const DEFAULT_BUNDLE_COLOR_PALETTE: readonly ProjectIconColor[] = [
  "blue",
  "emerald",
  "violet",
  "amber",
  "rose",
  "cyan",
  "orange",
  "indigo",
];

function defaultBundleColor(tag: string): ProjectIconColor {
  let hash = 0;
  for (let i = 0; i < tag.length; i += 1) {
    hash = (hash * 31 + tag.charCodeAt(i)) >>> 0;
  }
  return DEFAULT_BUNDLE_COLOR_PALETTE[hash % DEFAULT_BUNDLE_COLOR_PALETTE.length] ?? "blue";
}

function orderGroupsByKey<T extends { readonly projectKey: string }>(
  items: readonly T[],
  preferredOrder: readonly string[],
): T[] {
  if (preferredOrder.length === 0) return [...items];
  const indexByKey = new Map(preferredOrder.map((key, index) => [key, index] as const));
  return [...items].sort((left, right) => {
    const li = indexByKey.get(left.projectKey);
    const ri = indexByKey.get(right.projectKey);
    if (li !== undefined && ri !== undefined) return li - ri;
    if (li !== undefined) return -1;
    if (ri !== undefined) return 1;
    return 0;
  });
}

type DragMeta =
  | {
      readonly kind: "project";
      readonly projectKey: string;
      readonly displayName: string;
      readonly group: SidebarProjectSnapshot;
      readonly sourceTag: string | null;
    }
  | {
      readonly kind: "bundle";
      readonly tag: string;
    };

type ActiveDragSession = DragMeta & {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  clientX: number;
  clientY: number;
  active: boolean;
};

type DropTarget =
  | { readonly kind: "into-other" }
  | {
      readonly kind: "reorder-standalone";
      readonly targetKey: string;
      readonly position: "before" | "after";
      readonly fromBundle: boolean;
    }
  | { readonly kind: "merge-standalone"; readonly targetKey: string }
  | { readonly kind: "into-bundle"; readonly targetTag: string }
  | {
      readonly kind: "reorder-member";
      readonly targetTag: string;
      readonly targetKey: string;
      readonly position: "before" | "after";
    }
  | { readonly kind: "new-bundle" }
  | {
      readonly kind: "reorder-bundle";
      readonly targetTag: string;
      readonly position: "before" | "after";
    };

type EditorState =
  | {
      readonly kind: "project";
      readonly projectKey: string;
      readonly coords: { readonly left: number; readonly top: number };
    }
  | {
      readonly kind: "bundle";
      readonly tag: string;
      readonly coords: { readonly left: number; readonly top: number };
    };

interface UndoBannerState {
  readonly message: string;
  readonly undo: () => void | Promise<void>;
}

const DRAG_ACTIVATION_DISTANCE_PX = 5;
const HOVER_EXPAND_DELAY_MS = 360;
const AUTO_SCROLL_EDGE_PX = 36;
const AUTO_SCROLL_MAX_STEP_PX = 10;

function toDragMeta(session: ActiveDragSession): DragMeta {
  if (session.kind === "project") {
    return {
      kind: "project",
      projectKey: session.projectKey,
      displayName: session.displayName,
      group: session.group,
      sourceTag: session.sourceTag,
    };
  }
  return { kind: "bundle", tag: session.tag };
}

function sameDropTarget(left: DropTarget | null, right: DropTarget | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (left.kind !== right.kind) return false;
  switch (left.kind) {
    case "into-other":
    case "new-bundle":
      return true;
    case "merge-standalone":
      return right.kind === "merge-standalone" && left.targetKey === right.targetKey;
    case "into-bundle":
      return (
        right.kind === "into-bundle" &&
        left.targetTag.toLowerCase() === right.targetTag.toLowerCase()
      );
    case "reorder-standalone":
      return (
        right.kind === "reorder-standalone" &&
        left.targetKey === right.targetKey &&
        left.position === right.position &&
        left.fromBundle === right.fromBundle
      );
    case "reorder-member":
      return (
        right.kind === "reorder-member" &&
        left.targetTag.toLowerCase() === right.targetTag.toLowerCase() &&
        left.targetKey === right.targetKey &&
        left.position === right.position
      );
    case "reorder-bundle":
      return (
        right.kind === "reorder-bundle" &&
        left.targetTag.toLowerCase() === right.targetTag.toLowerCase() &&
        left.position === right.position
      );
  }
}

function pointInRect(x: number, y: number, rect: DOMRect): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function findNearestGapTarget(
  clientY: number,
  elements: readonly HTMLElement[],
  getKey: (el: HTMLElement) => string | null,
): { readonly key: string; readonly position: "before" | "after" } | null {
  let best: { key: string; position: "before" | "after"; dist: number } | null = null;
  for (const el of elements) {
    const key = getKey(el);
    if (!key) continue;
    const rect = el.getBoundingClientRect();
    if (clientY <= rect.top) {
      const dist = rect.top - clientY;
      if (!best || dist < best.dist) {
        best = { key, position: "before", dist };
      }
    } else if (clientY >= rect.bottom) {
      const dist = clientY - rect.bottom;
      if (!best || dist < best.dist) {
        best = { key, position: "after", dist };
      }
    }
  }
  return best ? { key: best.key, position: best.position } : null;
}

function hitTestDrag(
  clientX: number,
  clientY: number,
  drag: ActiveDragSession,
  root: HTMLElement | null,
  scrollContainer: HTMLElement | null,
): DropTarget | null {
  if (!root || !drag.active) return null;

  // Clip hit-testing to the visible scroll viewport so scrolled-out items cannot accept drops.
  if (scrollContainer && !pointInRect(clientX, clientY, scrollContainer.getBoundingClientRect())) {
    return null;
  }

  if (drag.kind === "bundle") {
    const bundleEls = Array.from(root.querySelectorAll<HTMLElement>("[data-bundle-tag]"));
    for (const el of bundleEls) {
      const targetTag = el.dataset.bundleTag;
      if (!targetTag) continue;
      const rect = el.getBoundingClientRect();
      if (pointInRect(clientX, clientY, rect)) {
        if (targetTag.toLowerCase() === drag.tag.toLowerCase()) {
          return null;
        }
        const position = clientY < rect.top + rect.height / 2 ? "before" : "after";
        return { kind: "reorder-bundle", targetTag, position };
      }
    }
    const bundlesListEl = root.querySelector<HTMLElement>("[data-bundles-list='true']");
    if (bundlesListEl && pointInRect(clientX, clientY, bundlesListEl.getBoundingClientRect())) {
      const nearest = findNearestGapTarget(clientY, bundleEls, (el) => {
        const targetTag = el.dataset.bundleTag;
        return targetTag && targetTag.toLowerCase() !== drag.tag.toLowerCase() ? targetTag : null;
      });
      if (nearest) {
        return { kind: "reorder-bundle", targetTag: nearest.key, position: nearest.position };
      }
    }
    return null;
  }

  const newBundleEl = root.querySelector<HTMLElement>("[data-new-bundle-zone='true']");
  if (newBundleEl && pointInRect(clientX, clientY, newBundleEl.getBoundingClientRect())) {
    return { kind: "new-bundle" };
  }

  const otherColEl = root.querySelector<HTMLElement>("[data-other-col='true']");
  const otherCardEls = Array.from(root.querySelectorAll<HTMLElement>("[data-other-card-key]"));

  // Prioritize Left column whenever pulling a bundled project out into Other projects.
  if (drag.sourceTag !== null && otherColEl) {
    const colRect = otherColEl.getBoundingClientRect();
    if (pointInRect(clientX, clientY, colRect)) {
      for (const cardEl of otherCardEls) {
        const targetKey = cardEl.dataset.otherCardKey;
        if (!targetKey) continue;
        const rect = cardEl.getBoundingClientRect();
        if (pointInRect(clientX, clientY, rect)) {
          if (targetKey === drag.projectKey) return { kind: "into-other" };
          const ratio = (clientY - rect.top) / Math.max(1, rect.height);
          if (ratio < 0.3) {
            return {
              kind: "reorder-standalone",
              targetKey,
              position: "before",
              fromBundle: true,
            };
          }
          if (ratio > 0.7) {
            return {
              kind: "reorder-standalone",
              targetKey,
              position: "after",
              fromBundle: true,
            };
          }
        }
      }
      const otherListEl = otherColEl.querySelector<HTMLElement>("[data-other-list='true']");
      if (otherListEl && pointInRect(clientX, clientY, otherListEl.getBoundingClientRect())) {
        const nearest = findNearestGapTarget(clientY, otherCardEls, (el) => {
          const key = el.dataset.otherCardKey;
          return key && key !== drag.projectKey ? key : null;
        });
        if (nearest) {
          return {
            kind: "reorder-standalone",
            targetKey: nearest.key,
            position: nearest.position,
            fromBundle: true,
          };
        }
      }
      return { kind: "into-other" };
    }
  }

  if (drag.sourceTag === null) {
    for (const cardEl of otherCardEls) {
      const targetKey = cardEl.dataset.otherCardKey;
      if (!targetKey) continue;
      const rect = cardEl.getBoundingClientRect();
      if (pointInRect(clientX, clientY, rect)) {
        if (targetKey === drag.projectKey) return null;
        const ratio = (clientY - rect.top) / Math.max(1, rect.height);
        if (ratio < 0.28) {
          return {
            kind: "reorder-standalone",
            targetKey,
            position: "before",
            fromBundle: false,
          };
        }
        if (ratio > 0.72) {
          return {
            kind: "reorder-standalone",
            targetKey,
            position: "after",
            fromBundle: false,
          };
        }
        return { kind: "merge-standalone", targetKey };
      }
    }
    const otherListEl = root.querySelector<HTMLElement>("[data-other-list='true']");
    if (otherListEl && pointInRect(clientX, clientY, otherListEl.getBoundingClientRect())) {
      const nearest = findNearestGapTarget(clientY, otherCardEls, (el) => {
        const key = el.dataset.otherCardKey;
        return key && key !== drag.projectKey ? key : null;
      });
      if (nearest) {
        return {
          kind: "reorder-standalone",
          targetKey: nearest.key,
          position: nearest.position,
          fromBundle: false,
        };
      }
    }
  }

  const bundleEls = Array.from(root.querySelectorAll<HTMLElement>("[data-bundle-tag]"));
  for (const bundleEl of bundleEls) {
    const targetTag = bundleEl.dataset.bundleTag;
    if (!targetTag) continue;
    if (!pointInRect(clientX, clientY, bundleEl.getBoundingClientRect())) continue;

    const memberEls = Array.from(
      bundleEl.querySelectorAll<HTMLElement>("[data-bundle-member-key]"),
    );
    for (const memberEl of memberEls) {
      const targetKey = memberEl.dataset.bundleMemberKey;
      if (!targetKey) continue;
      const rect = memberEl.getBoundingClientRect();
      if (pointInRect(clientX, clientY, rect)) {
        if (
          targetKey === drag.projectKey &&
          drag.sourceTag?.toLowerCase() === targetTag.toLowerCase()
        ) {
          return null;
        }
        const position = clientY < rect.top + rect.height / 2 ? "before" : "after";
        return { kind: "reorder-member", targetTag, targetKey, position };
      }
    }

    const membersListEl = bundleEl.querySelector<HTMLElement>("[data-bundle-members='true']");
    if (membersListEl && pointInRect(clientX, clientY, membersListEl.getBoundingClientRect())) {
      const nearest = findNearestGapTarget(clientY, memberEls, (el) => {
        const key = el.dataset.bundleMemberKey;
        if (!key) return null;
        if (key === drag.projectKey && drag.sourceTag?.toLowerCase() === targetTag.toLowerCase()) {
          return null;
        }
        return key;
      });
      if (nearest) {
        return {
          kind: "reorder-member",
          targetTag,
          targetKey: nearest.key,
          position: nearest.position,
        };
      }
    }

    if (drag.sourceTag?.toLowerCase() === targetTag.toLowerCase()) {
      return null;
    }
    return { kind: "into-bundle", targetTag };
  }

  return null;
}

export interface ProjectScopeKanbanPopoverProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly trigger: ReactElement;
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly archivedProjectGroups: readonly SidebarProjectSnapshot[];
  readonly projectScopeKeys: readonly string[];
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
  readonly onToggleProjectScopeKey: (key: string) => void;
  readonly isUntaggedExclusion: boolean;
  readonly excludedProjectTags: readonly string[];
  readonly onToggleExcludedTag: (tag: string) => void;
  readonly onExcludeOnlyUntagged: (shiftKey: boolean) => void;
  readonly activeOnly: boolean;
  readonly hasSettledOnlyProjects: boolean;
  readonly activeProjectKeySet: ReadonlySet<string>;
  readonly onToggleActiveOnly: () => void;
  readonly tagCandidates: readonly ProjectTagCandidate[];
  readonly effectiveTagsByProjectKey: ReadonlyMap<string, readonly string[]>;
  readonly tagSummaries: readonly ProjectTagSummary[];
  readonly untaggedProjectKeys: readonly string[];
  readonly suggestedBundles: readonly ProjectTagBundleSuggestion[];
  readonly showSuggestBanner: boolean;
  readonly onApplySuggestedBundles: () => void;
  readonly onDismissSuggestedBundles: () => void;
  readonly onOpenAddProject: () => void;
  readonly onOpenProjectSettings: (
    event: ReactMouseEvent<HTMLElement>,
    projectGroup: SidebarProjectSnapshot,
  ) => void;
  readonly canPinProject: (group: SidebarProjectSnapshot) => boolean;
  readonly setProjectGroupPinned: (group: SidebarProjectSnapshot, pinned: boolean) => void;
  readonly canArchiveProject: (group: SidebarProjectSnapshot) => boolean;
  readonly canEditProjectIcon: (group: SidebarProjectSnapshot) => boolean;
  readonly updateProjectGroup: ReturnType<typeof useProjectGroupUpdate>["updateProjectGroup"];
  readonly showProjectEnvironments: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
}

export function ProjectScopeKanbanPopover(props: ProjectScopeKanbanPopoverProps) {
  return (
    <Popover open={props.open} onOpenChange={props.onOpenChange}>
      <PopoverTrigger render={props.trigger} />
      <PopoverPopup
        align="start"
        padding="none"
        className="w-[min(44rem,var(--available-width))] max-w-[calc(100vw-1.5rem)] overflow-visible"
      >
        <ProjectScopeKanbanContent {...props} />
      </PopoverPopup>
    </Popover>
  );
}

function ProjectScopeKanbanContent(props: ProjectScopeKanbanPopoverProps) {
  const gt = useGT();
  const {
    tagsByProjectKey,
    autoRules,
    captureSnapshot,
    applyTagSettingsSnapshot,
    addProjectTag,
    removeProjectTag,
    removeProjectFromAllTags,
    moveProjectBetweenBundles,
    mergeProjectsIntoNewBundle,
    createEmptyBundle,
    deleteEmptyBundle,
    renameProjectBundle,
    setBundleStyle,
    reorderBundles,
    reorderBundleMembers,
    reorderStandaloneProjects,
  } = useProjectTags({ syncRemote: false });

  const {
    bundleOrder,
    bundleStyles,
    standaloneOrder,
    bundleMemberOrders,
    emptyBundles,
    bundleExpandedByTag,
    setBundleExpanded,
    setBundlesExpandedBatch,
  } = useProjectKanbanBoardState();

  const kanbanRootRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const dragGhostRef = useRef<HTMLDivElement | null>(null);
  const preDoubleClickToggleRef = useRef<{
    tag: string;
    wasExpanded: boolean;
    timer: number;
  } | null>(null);
  const collapsedHoverTimerRef = useRef<{ tag: string; timer: number } | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const suppressRowClickTimerRef = useRef<number | null>(null);
  const suppressNextRowClickRef = useRef(false);
  const activeDragRef = useRef<ActiveDragSession | null>(null);
  const dropTargetRef = useRef<DropTarget | null>(null);
  const altHeldRef = useRef(false);
  const latestPointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const autoScrollRafRef = useRef<number | null>(null);
  const savedBodyStyleRef = useRef<{ userSelect: string; cursor: string } | null>(null);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [renamingTag, setRenamingTag] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [undoBanner, setUndoBanner] = useState<UndoBannerState | null>(null);
  const [dragSessionActive, setDragSessionActive] = useState(false);
  const [activeDragVisual, setActiveDragVisual] = useState<DragMeta | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [altHeld, setAltHeld] = useState(false);

  const clearPreDoubleClickToggle = useStableCallback(() => {
    if (preDoubleClickToggleRef.current !== null) {
      window.clearTimeout(preDoubleClickToggleRef.current.timer);
      preDoubleClickToggleRef.current = null;
    }
  });

  const clearHoverExpandTimer = useStableCallback(() => {
    if (collapsedHoverTimerRef.current !== null) {
      window.clearTimeout(collapsedHoverTimerRef.current.timer);
      collapsedHoverTimerRef.current = null;
    }
  });

  const stopAutoScroll = useStableCallback(() => {
    if (autoScrollRafRef.current !== null) {
      window.cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  });

  const restoreBodyDragStyles = useStableCallback(() => {
    const saved = savedBodyStyleRef.current;
    if (!saved) return;
    document.body.style.userSelect = saved.userSelect;
    document.body.style.cursor = saved.cursor;
    savedBodyStyleRef.current = null;
  });

  const closePopover = () => {
    setEditor(null);
    setRenamingTag(null);
    clearPreDoubleClickToggle();
    props.onOpenChange(false);
  };

  const showUndo = (message: string, undo: () => void | Promise<void>) => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
    }
    setUndoBanner({ message, undo });
    undoTimerRef.current = window.setTimeout(() => {
      undoTimerRef.current = null;
      setUndoBanner(null);
    }, 6000);
  };

  // Suppress macOS Force Click Look Up / Dictionary popups over draggable cards and headers.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers Force Click prevention and clears timers/styles on unmount
  useEffect(() => {
    const rootEl = kanbanRootRef.current;
    const handleForceWillBegin = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea")) return;
      event.preventDefault();
    };
    rootEl?.addEventListener("webkitmouseforcewillbegin", handleForceWillBegin);
    return () => {
      rootEl?.removeEventListener("webkitmouseforcewillbegin", handleForceWillBegin);
      stopAutoScroll();
      clearHoverExpandTimer();
      clearPreDoubleClickToggle();
      restoreBodyDragStyles();
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
      if (suppressRowClickTimerRef.current !== null) {
        window.clearTimeout(suppressRowClickTimerRef.current);
      }
    };
  }, [clearHoverExpandTimer, clearPreDoubleClickToggle, restoreBodyDragStyles, stopAutoScroll]);

  const trimmedQuery = props.query.trim();
  const isSearching = trimmedQuery.length > 0;
  const queryLower = trimmedQuery.toLowerCase();

  // Keep bundle tags and project memberships live with local settings changes inside the open popover.
  const candidateByKey = new Map(
    props.tagCandidates.map((candidate) => [candidate.projectKey, candidate] as const),
  );
  const liveEffectiveTagsByProjectKey = new Map<string, readonly string[]>(
    props.scopeGroups.map((group) => {
      const candidate = candidateByKey.get(group.projectKey);
      if (!candidate) {
        return [group.projectKey, props.effectiveTagsByProjectKey.get(group.projectKey) ?? []];
      }
      return [
        group.projectKey,
        resolveEffectiveProjectTags(candidate, tagsByProjectKey, autoRules),
      ];
    }),
  );
  const effectiveSummaries = collectProjectTagSummaries(
    props.tagCandidates,
    tagsByProjectKey,
    autoRules,
  );
  const liveUntaggedProjectKeys = collectUntaggedProjectKeys(
    props.tagCandidates,
    tagsByProjectKey,
    autoRules,
  );
  const sortedAllBundles = sortTagSummariesWithEmptyBundles(
    effectiveSummaries,
    bundleOrder,
    emptyBundles,
    bundleMemberOrders,
  );

  const scopeGroupByKey = new Map(
    props.scopeGroups.map((group) => [group.projectKey, group] as const),
  );

  const projectMatchesVisibleFilters = (group: SidebarProjectSnapshot) => {
    const tags = liveEffectiveTagsByProjectKey.get(group.projectKey) ?? [];
    if (
      isSearching &&
      !projectMatchesScopeSearchQuery(
        group.displayName,
        tags,
        trimmedQuery,
        (text, candidateQuery) => text.toLowerCase().includes(candidateQuery.toLowerCase()),
      )
    ) {
      return false;
    }
    if (
      props.activeOnly &&
      !isSearching &&
      !group.isScratch &&
      !props.activeProjectKeySet.has(group.projectKey) &&
      !props.projectScopeKeys.includes(group.projectKey)
    ) {
      return false;
    }
    return true;
  };

  const standaloneGroupsAll = (() => {
    const raw = props.scopeGroups.filter((group) => {
      if (group.isScratch) return true;
      const tags = liveEffectiveTagsByProjectKey.get(group.projectKey) ?? [];
      return tags.length === 0;
    });
    return orderGroupsByKey(raw, standaloneOrder);
  })();

  const visibleStandaloneGroups = standaloneGroupsAll.filter(projectMatchesVisibleFilters);
  const standaloneOrderKeys = standaloneGroupsAll.map((group) => group.projectKey);

  const visibleBundles = sortedAllBundles
    .map((summary) => {
      const orderedMembers = summary.projectKeys
        .map((key) => scopeGroupByKey.get(key))
        .filter((group): group is SidebarProjectSnapshot => group !== undefined);
      const filteredMembers = isSearching
        ? summary.tag.toLowerCase().includes(queryLower)
          ? orderedMembers
          : orderedMembers.filter(projectMatchesVisibleFilters)
        : orderedMembers.filter(projectMatchesVisibleFilters);
      return {
        summary,
        orderedMembers,
        filteredMembers,
        matchesQuery:
          !isSearching ||
          summary.tag.toLowerCase().includes(queryLower) ||
          filteredMembers.length > 0,
      };
    })
    .filter((entry) => {
      if (!entry.matchesQuery) return false;
      if (
        props.activeOnly &&
        !isSearching &&
        entry.summary.count > 0 &&
        entry.filteredMembers.length === 0
      ) {
        return false;
      }
      return true;
    });

  const pinnedGroups = props.scopeGroups.filter(
    (group) => group.pinned && projectMatchesVisibleFilters(group),
  );

  // Plain render-time helper so expanding/collapsing updates on the exact same commit.
  const hasAnyExplicitExpansion = Object.keys(bundleExpandedByTag).length > 0;
  const getBundleExpanded = (tag: string, index: number): boolean => {
    if (isSearching || renamingTag?.toLowerCase() === tag.toLowerCase()) return true;
    const stored = bundleExpandedByTag[tag.toLowerCase()];
    if (stored !== undefined) return stored;
    const summary = sortedAllBundles.find((item) => item.tag.toLowerCase() === tag.toLowerCase());
    if (summary?.projectKeys.some((key) => props.projectScopeKeys.includes(key))) return true;
    return !hasAnyExplicitExpansion && index === 0;
  };

  const toggleBundleExpanded = (tag: string, currentlyExpanded: boolean) => {
    const firstVisibleTag = visibleBundles[0]?.summary.tag;
    if (
      !hasAnyExplicitExpansion &&
      firstVisibleTag &&
      firstVisibleTag.toLowerCase() !== tag.toLowerCase() &&
      bundleExpandedByTag[firstVisibleTag.toLowerCase()] === undefined
    ) {
      setBundlesExpandedBatch([
        [firstVisibleTag, true],
        [tag, !currentlyExpanded],
      ]);
      return;
    }
    setBundleExpanded(tag, !currentlyExpanded);
  };

  const commitInlineRename = (oldTag: string) => {
    const next = renameDraft.trim();
    setRenamingTag(null);
    if (!next || next === oldTag) return;
    const snapshot = captureSnapshot();
    renameProjectBundle(oldTag, next);
    showUndo(gt('Renamed bundle "{oldTag}" to "{newTag}"', { oldTag, newTag: next }), () =>
      applyTagSettingsSnapshot(snapshot),
    );
  };

  const startInlineRename = (tag: string) => {
    setRenamingTag(tag);
    setRenameDraft(tag);
  };

  const handleCreateEmptyBundle = () => {
    const snapshot = captureSnapshot();
    const newTag = createEmptyBundle(
      sortedAllBundles.map((s) => s.tag),
      sortedAllBundles.map((s) => s.tag),
    );
    startInlineRename(newTag);
    showUndo(gt('Created bundle "{tag}"', { tag: newTag }), () =>
      applyTagSettingsSnapshot(snapshot),
    );
  };

  const handleSetPinned = (group: SidebarProjectSnapshot, pinned: boolean) => {
    props.setProjectGroupPinned(group, pinned);
    showUndo(
      pinned
        ? gt("Pinned {project}", { project: group.displayName })
        : gt("Unpinned {project}", { project: group.displayName }),
      () => {
        props.setProjectGroupPinned(group, !pinned);
      },
    );
  };

  const handleArchiveToggle = (group: SidebarProjectSnapshot, archived: boolean) => {
    void props.updateProjectGroup(
      group.memberProjects,
      { archived },
      archived ? gt("Failed to archive project") : gt("Failed to unarchive project"),
    );
    showUndo(
      archived
        ? gt("Archived {project}", { project: group.displayName })
        : gt("Unarchived {project}", { project: group.displayName }),
      () => {
        void props.updateProjectGroup(
          group.memberProjects,
          { archived: !archived },
          archived ? gt("Failed to unarchive project") : gt("Failed to archive project"),
        );
      },
    );
  };

  const executeDrop = useStableCallback(
    (drag: ActiveDragSession, target: DropTarget | null, copyRequested: boolean) => {
      if (!target || !drag.active) return;
      const snapshot = captureSnapshot();

      if (drag.kind === "bundle" && target.kind === "reorder-bundle") {
        reorderBundles(
          sortedAllBundles.map((s) => s.tag),
          drag.tag,
          target.targetTag,
          target.position,
        );
        showUndo(gt('Reordered bundle "{tag}"', { tag: drag.tag }), () =>
          applyTagSettingsSnapshot(snapshot),
        );
        return;
      }

      if (drag.kind !== "project") return;

      if (target.kind === "into-other") {
        removeProjectFromAllTags(drag.projectKey, props.tagCandidates);
        showUndo(gt("Moved {project} to Other projects", { project: drag.displayName }), () =>
          applyTagSettingsSnapshot(snapshot),
        );
        return;
      }

      if (target.kind === "reorder-standalone") {
        if (target.fromBundle) {
          removeProjectFromAllTags(drag.projectKey, props.tagCandidates, {
            currentStandaloneOrder: standaloneOrderKeys,
            targetProjectKey: target.targetKey,
            position: target.position,
          });
          showUndo(gt("Moved {project} to Other projects", { project: drag.displayName }), () =>
            applyTagSettingsSnapshot(snapshot),
          );
        } else {
          reorderStandaloneProjects(
            standaloneOrderKeys,
            drag.projectKey,
            target.targetKey,
            target.position,
          );
          showUndo(gt("Reordered {project}", { project: drag.displayName }), () =>
            applyTagSettingsSnapshot(snapshot),
          );
        }
        return;
      }

      if (target.kind === "merge-standalone") {
        const newTag = mergeProjectsIntoNewBundle({
          draggedProjectKey: drag.projectKey,
          targetProjectKey: target.targetKey,
          currentBundleOrder: sortedAllBundles.map((s) => s.tag),
          existingTags: sortedAllBundles.map((s) => s.tag),
        });
        startInlineRename(newTag);
        showUndo(gt('Created bundle "{tag}"', { tag: newTag }), () =>
          applyTagSettingsSnapshot(snapshot),
        );
        return;
      }

      if (target.kind === "new-bundle") {
        const newTag = createEmptyBundle(
          sortedAllBundles.map((s) => s.tag),
          sortedAllBundles.map((s) => s.tag),
        );
        moveProjectBetweenBundles({
          projectKey: drag.projectKey,
          sourceTag: drag.sourceTag,
          targetTag: newTag,
          copy: copyRequested,
          projects: props.tagCandidates,
        });
        startInlineRename(newTag);
        showUndo(gt('Created bundle "{tag}"', { tag: newTag }), () =>
          applyTagSettingsSnapshot(snapshot),
        );
        return;
      }

      if (target.kind === "into-bundle") {
        moveProjectBetweenBundles({
          projectKey: drag.projectKey,
          sourceTag: drag.sourceTag,
          targetTag: target.targetTag,
          copy: copyRequested,
          projects: props.tagCandidates,
        });
        showUndo(
          copyRequested && drag.sourceTag
            ? gt('Shared {project} with "{tag}"', {
                project: drag.displayName,
                tag: target.targetTag,
              })
            : gt('Moved {project} to "{tag}"', {
                project: drag.displayName,
                tag: target.targetTag,
              }),
          () => applyTagSettingsSnapshot(snapshot),
        );
        return;
      }

      if (target.kind === "reorder-member") {
        const targetBundle = visibleBundles.find(
          (entry) => entry.summary.tag.toLowerCase() === target.targetTag.toLowerCase(),
        );
        const currentMemberKeys = targetBundle?.orderedMembers.map((m) => m.projectKey) ?? [];
        if (drag.sourceTag?.toLowerCase() === target.targetTag.toLowerCase() && !copyRequested) {
          reorderBundleMembers(
            target.targetTag,
            currentMemberKeys,
            drag.projectKey,
            target.targetKey,
            target.position,
          );
          showUndo(gt("Reordered {project}", { project: drag.displayName }), () =>
            applyTagSettingsSnapshot(snapshot),
          );
        } else {
          moveProjectBetweenBundles({
            projectKey: drag.projectKey,
            sourceTag: drag.sourceTag,
            targetTag: target.targetTag,
            copy: copyRequested,
            insertRelativeTo: {
              targetProjectKey: target.targetKey,
              position: target.position,
            },
            currentTargetMemberKeys: currentMemberKeys,
            projects: props.tagCandidates,
          });
          showUndo(
            copyRequested && drag.sourceTag
              ? gt('Shared {project} with "{tag}"', {
                  project: drag.displayName,
                  tag: target.targetTag,
                })
              : gt('Moved {project} to "{tag}"', {
                  project: drag.displayName,
                  tag: target.targetTag,
                }),
            () => applyTagSettingsSnapshot(snapshot),
          );
        }
      }
    },
  );

  const isBundleExpandedForEvent = useStableCallback(getBundleExpanded);
  const getVisibleBundleIndex = useStableCallback((tag: string) =>
    visibleBundles.findIndex((entry) => entry.summary.tag.toLowerCase() === tag.toLowerCase()),
  );
  const setBundleExpandedForEvent = useStableCallback(setBundleExpanded);

  // Position the portaled drag ghost synchronously at the initial active pointer position.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sets initial ghost transform once without storing cursor coords in React state
  useLayoutEffect(() => {
    const el = dragGhostRef.current;
    if (!el || !activeDragVisual) return;
    el.style.transform = `translate3d(${latestPointerRef.current.x + 14}px, ${latestPointerRef.current.y + 14}px, 0)`;
  }, [activeDragVisual]);

  // Subscribe once per drag gesture; mutable refs prevent per-pixel listener teardown and fast-drag races.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches window drag/cancel/keyboard listeners for the active gesture
  useEffect(() => {
    if (!dragSessionActive) return;

    const updateHitAndHover = (clientX: number, clientY: number, drag: ActiveDragSession) => {
      const hit = hitTestDrag(
        clientX,
        clientY,
        drag,
        kanbanRootRef.current,
        scrollContainerRef.current,
      );
      if (!sameDropTarget(dropTargetRef.current, hit)) {
        dropTargetRef.current = hit;
        setDropTarget(hit);
      }

      if (
        drag.kind === "project" &&
        hit &&
        (hit.kind === "into-bundle" || hit.kind === "reorder-member")
      ) {
        const targetTag = hit.targetTag;
        const bundleIndex = getVisibleBundleIndex(targetTag);
        const collapsed = bundleIndex >= 0 && !isBundleExpandedForEvent(targetTag, bundleIndex);
        if (collapsed) {
          if (collapsedHoverTimerRef.current?.tag.toLowerCase() !== targetTag.toLowerCase()) {
            clearHoverExpandTimer();
            const timer = window.setTimeout(() => {
              setBundleExpandedForEvent(targetTag, true);
              collapsedHoverTimerRef.current = null;
            }, HOVER_EXPAND_DELAY_MS);
            collapsedHoverTimerRef.current = { tag: targetTag, timer };
          }
        } else {
          clearHoverExpandTimer();
        }
      } else {
        clearHoverExpandTimer();
      }
    };

    const runAutoScrollFrame = () => {
      autoScrollRafRef.current = null;
      const current = activeDragRef.current;
      const scroller = scrollContainerRef.current;
      if (!current?.active || !scroller) return;

      const rect = scroller.getBoundingClientRect();
      const { x, y } = latestPointerRef.current;
      if (x < rect.left || x > rect.right) return;

      let deltaY = 0;
      if (y >= rect.top && y < rect.top + AUTO_SCROLL_EDGE_PX) {
        const intensity = 1 - (y - rect.top) / AUTO_SCROLL_EDGE_PX;
        deltaY = -Math.max(1, Math.round(intensity * AUTO_SCROLL_MAX_STEP_PX));
      } else if (y <= rect.bottom && y > rect.bottom - AUTO_SCROLL_EDGE_PX) {
        const intensity = 1 - (rect.bottom - y) / AUTO_SCROLL_EDGE_PX;
        deltaY = Math.max(1, Math.round(intensity * AUTO_SCROLL_MAX_STEP_PX));
      }

      if (deltaY === 0) return;
      const prevScrollTop = scroller.scrollTop;
      scroller.scrollTop += deltaY;
      if (scroller.scrollTop !== prevScrollTop) {
        updateHitAndHover(x, y, current);
      }
      autoScrollRafRef.current = window.requestAnimationFrame(runAutoScrollFrame);
    };

    const scheduleAutoScrollIfNeeded = (x: number, y: number) => {
      const scroller = scrollContainerRef.current;
      if (!scroller) {
        stopAutoScroll();
        return;
      }
      const rect = scroller.getBoundingClientRect();
      const inEdge =
        x >= rect.left &&
        x <= rect.right &&
        ((y >= rect.top && y < rect.top + AUTO_SCROLL_EDGE_PX) ||
          (y <= rect.bottom && y > rect.bottom - AUTO_SCROLL_EDGE_PX));
      if (!inEdge) {
        stopAutoScroll();
        return;
      }
      if (autoScrollRafRef.current === null) {
        autoScrollRafRef.current = window.requestAnimationFrame(runAutoScrollFrame);
      }
    };

    const teardownDrag = () => {
      stopAutoScroll();
      clearHoverExpandTimer();
      restoreBodyDragStyles();
      activeDragRef.current = null;
      dropTargetRef.current = null;
      altHeldRef.current = false;
      setActiveDragVisual(null);
      setDropTarget(null);
      setAltHeld(false);
      setDragSessionActive(false);
    };

    const handlePointerMove = (event: PointerEvent) => {
      const current = activeDragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;

      latestPointerRef.current = { x: event.clientX, y: event.clientY };
      const dx = event.clientX - current.startX;
      const dy = event.clientY - current.startY;
      const movedEnough = current.active || Math.hypot(dx, dy) >= DRAG_ACTIVATION_DISTANCE_PX;

      current.clientX = event.clientX;
      current.clientY = event.clientY;
      if (!movedEnough) return;

      if (!current.active) {
        current.active = true;
        window.getSelection()?.removeAllRanges();
        if (!savedBodyStyleRef.current) {
          savedBodyStyleRef.current = {
            userSelect: document.body.style.userSelect,
            cursor: document.body.style.cursor,
          };
          document.body.style.userSelect = "none";
          document.body.style.cursor = "grabbing";
        }
        setActiveDragVisual(toDragMeta(current));
      }

      event.preventDefault();

      if (dragGhostRef.current) {
        dragGhostRef.current.style.transform = `translate3d(${event.clientX + 14}px, ${event.clientY + 14}px, 0)`;
      }

      if (altHeldRef.current !== event.altKey) {
        altHeldRef.current = event.altKey;
        setAltHeld(event.altKey);
      }

      updateHitAndHover(event.clientX, event.clientY, current);
      scheduleAutoScrollIfNeeded(event.clientX, event.clientY);
    };

    const handlePointerUp = (event: PointerEvent) => {
      const current = activeDragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;

      if (current.active) {
        suppressNextRowClickRef.current = true;
        if (suppressRowClickTimerRef.current !== null) {
          window.clearTimeout(suppressRowClickTimerRef.current);
        }
        suppressRowClickTimerRef.current = window.setTimeout(() => {
          suppressRowClickTimerRef.current = null;
          suppressNextRowClickRef.current = false;
        }, 120);
        const finalHit = hitTestDrag(
          event.clientX,
          event.clientY,
          current,
          kanbanRootRef.current,
          scrollContainerRef.current,
        );
        executeDrop(current, finalHit, event.altKey);
      }
      teardownDrag();
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const current = activeDragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      teardownDrag();
    };

    const handleWindowBlur = () => {
      teardownDrag();
    };

    const handleKeyChange = (event: KeyboardEvent) => {
      const current = activeDragRef.current;
      if (current?.active && altHeldRef.current !== event.altKey) {
        altHeldRef.current = event.altKey;
        setAltHeld(event.altKey);
      }
      if (event.key === "Escape") {
        if (current?.active) {
          event.preventDefault();
          event.stopPropagation();
        }
        teardownDrag();
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("keydown", handleKeyChange, true);
    window.addEventListener("keyup", handleKeyChange);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("keydown", handleKeyChange, true);
      window.removeEventListener("keyup", handleKeyChange);
      stopAutoScroll();
      restoreBodyDragStyles();
    };
  }, [
    clearHoverExpandTimer,
    dragSessionActive,
    executeDrop,
    getVisibleBundleIndex,
    isBundleExpandedForEvent,
    restoreBodyDragStyles,
    setBundleExpandedForEvent,
    stopAutoScroll,
  ]);

  const beginDragSession = (session: ActiveDragSession) => {
    activeDragRef.current = session;
    latestPointerRef.current = { x: session.clientX, y: session.clientY };
    setDragSessionActive(true);
  };

  const startProjectPointerDrag = (
    event: ReactPointerEvent<HTMLElement>,
    group: SidebarProjectSnapshot,
    sourceTag: string | null,
  ) => {
    if (event.button !== 0 || group.isScratch) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, [data-no-drag='true']")) return;
    altHeldRef.current = event.altKey;
    setAltHeld(event.altKey);
    beginDragSession({
      kind: "project",
      projectKey: group.projectKey,
      displayName: group.displayName,
      group,
      sourceTag,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      active: false,
    });
  };

  const startBundlePointerDrag = (event: ReactPointerEvent<HTMLElement>, tag: string) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    altHeldRef.current = false;
    setAltHeld(false);
    beginDragSession({
      kind: "bundle",
      tag,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      active: false,
    });
  };

  const openProjectEditor = (anchorEl: HTMLElement, projectKey: string) => {
    const rootEl = kanbanRootRef.current;
    if (!rootEl) return;
    const coords = computePopoverCoords(
      anchorEl.getBoundingClientRect(),
      rootEl.getBoundingClientRect(),
      288,
      360,
    );
    setEditor((current) =>
      current?.kind === "project" && current.projectKey === projectKey
        ? null
        : { kind: "project", projectKey, coords },
    );
  };

  const openBundleStyleEditor = (anchorEl: HTMLElement, tag: string) => {
    const rootEl = kanbanRootRef.current;
    if (!rootEl) return;
    const coords = computePopoverCoords(
      anchorEl.getBoundingClientRect(),
      rootEl.getBoundingClientRect(),
      256,
      260,
    );
    setEditor((current) =>
      current?.kind === "bundle" && current.tag.toLowerCase() === tag.toLowerCase()
        ? null
        : { kind: "bundle", tag, coords },
    );
  };

  const handleSelectProject = (
    event: ReactMouseEvent<HTMLElement>,
    group: SidebarProjectSnapshot,
  ) => {
    if (suppressNextRowClickRef.current) return;
    if (event.ctrlKey || event.metaKey) {
      props.onOpenProjectSettings(event, group);
      return;
    }
    if (event.shiftKey) {
      props.onToggleProjectScopeKey(group.projectKey);
      return;
    }
    props.onSetProjectScopeKeys([group.projectKey]);
    closePopover();
  };

  const isAllProjectsSelected =
    props.projectScopeKeys.length === 0 &&
    !props.isUntaggedExclusion &&
    props.excludedProjectTags.length === 0;

  const isOtherColDropHighlighted =
    activeDragVisual?.kind === "project" &&
    activeDragVisual.sourceTag !== null &&
    (dropTarget?.kind === "into-other" ||
      (dropTarget?.kind === "reorder-standalone" && dropTarget.fromBundle));

  const editingProjectGroup =
    editor?.kind === "project" ? (scopeGroupByKey.get(editor.projectKey) ?? null) : null;

  const renderProjectCard = (input: {
    readonly group: SidebarProjectSnapshot;
    readonly sourceTag: string | null;
  }) => {
    const { group, sourceTag } = input;
    const tags = liveEffectiveTagsByProjectKey.get(group.projectKey) ?? [];
    const otherTags =
      sourceTag !== null ? tags.filter((tag) => tag.toLowerCase() !== sourceTag.toLowerCase()) : [];
    const isSelected = props.isUntaggedExclusion
      ? !group.isScratch && tags.length === 0
      : props.excludedProjectTags.length > 0
        ? !group.isScratch &&
          !tags.some((tag) =>
            props.excludedProjectTags.some((ex) => ex.toLowerCase() === tag.toLowerCase()),
          )
        : props.projectScopeKeys.includes(group.projectKey);

    const isMergeTarget =
      dropTarget?.kind === "merge-standalone" &&
      sourceTag === null &&
      dropTarget.targetKey === group.projectKey;
    const standaloneInsert =
      dropTarget?.kind === "reorder-standalone" &&
      sourceTag === null &&
      dropTarget.targetKey === group.projectKey
        ? dropTarget.position
        : null;
    const memberInsert =
      dropTarget?.kind === "reorder-member" &&
      sourceTag !== null &&
      dropTarget.targetTag.toLowerCase() === sourceTag.toLowerCase() &&
      dropTarget.targetKey === group.projectKey
        ? dropTarget.position
        : null;
    const insertSide = standaloneInsert ?? memberInsert;

    return (
      <div
        key={`${sourceTag ?? "other"}:${group.projectKey}`}
        data-proj-card="true"
        data-other-card-key={sourceTag === null && !group.isScratch ? group.projectKey : undefined}
        data-bundle-member-key={sourceTag !== null ? group.projectKey : undefined}
        draggable={false}
        onDragStart={(event) => event.preventDefault()}
        onPointerDown={(event) => startProjectPointerDrag(event, group, sourceTag)}
        className={cn(
          "group/pcard relative flex select-none items-center gap-1.5 rounded-md border px-2 py-1.5 text-left transition-colors",
          !group.isScratch && "cursor-grab active:cursor-grabbing",
          isSelected
            ? "border-primary/50 bg-accent/80 text-accent-foreground"
            : "border-border/60 bg-background/80 hover:border-border hover:bg-accent/50",
          isMergeTarget && "border-primary bg-primary/10 ring-2 ring-primary/40",
          activeDragVisual?.kind === "project" &&
            activeDragVisual.projectKey === group.projectKey &&
            activeDragVisual.sourceTag === sourceTag &&
            "opacity-45",
        )}
      >
        {insertSide === "before" ? (
          <div className="pointer-events-none absolute inset-x-1 -top-1 h-0.5 rounded-full bg-primary" />
        ) : null}
        {insertSide === "after" ? (
          <div className="pointer-events-none absolute inset-x-1 -bottom-1 h-0.5 rounded-full bg-primary" />
        ) : null}

        {!group.isScratch ? (
          <GripVerticalIcon
            aria-hidden="true"
            className="size-3 shrink-0 text-muted-foreground/35 transition-colors group-hover/pcard:text-muted-foreground/80"
          />
        ) : null}

        {group.isScratch ? (
          <span className="inline-flex size-5 shrink-0 items-center justify-center">
            <ProjectFavicon project={group} className="size-4" />
          </span>
        ) : (
          <button
            type="button"
            data-no-drag="true"
            aria-label={gt("Edit icon and bundles for {project}", { project: group.displayName })}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/10"
            onClick={(event) => {
              event.stopPropagation();
              openProjectEditor(event.currentTarget, group.projectKey);
            }}
          >
            <ProjectFavicon project={group} className="size-4" />
          </button>
        )}

        <button
          type="button"
          draggable={false}
          onDragStart={(event) => event.preventDefault()}
          className={cn(
            "flex min-w-0 flex-1 select-none items-center gap-1.5 text-left",
            group.isScratch ? "cursor-pointer" : "cursor-grab active:cursor-grabbing",
          )}
          onClick={(event) => handleSelectProject(event, group)}
          onContextMenu={(event) => {
            event.preventDefault();
            props.onOpenProjectSettings(event, group);
          }}
        >
          <span className="truncate text-xs font-medium text-foreground">{group.displayName}</span>
          {props.showProjectEnvironments && !group.isScratch ? (
            <ProjectEnvironmentBadge
              group={group}
              primaryEnvironmentId={props.primaryEnvironmentId}
              machineByEnvironmentId={props.environmentMachineById}
            />
          ) : null}
          {otherTags.length > 0 ? (
            <span className="flex shrink-0 items-center gap-1">
              {otherTags.slice(0, 2).map((otherTag) => (
                <span
                  key={otherTag}
                  className="rounded border border-border/70 bg-secondary px-1 py-0 text-3xs font-medium text-muted-foreground"
                >
                  +{otherTag}
                </span>
              ))}
              {otherTags.length > 2 ? (
                <span className="text-3xs text-muted-foreground">+{otherTags.length - 2}</span>
              ) : null}
            </span>
          ) : null}
          {isMergeTarget ? (
            <span className="ml-auto shrink-0 rounded bg-primary px-1.5 py-0.5 text-3xs font-medium text-primary-foreground">
              {gt("Drop to bundle")}
            </span>
          ) : null}
        </button>

        {!isMergeTarget ? (
          <div
            data-no-drag="true"
            className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity pointer-coarse:opacity-100 group-hover/pcard:opacity-100 focus-within:opacity-100"
          >
            {sourceTag !== null ? (
              <button
                type="button"
                aria-label={gt("Remove {project} from {tag}", {
                  project: group.displayName,
                  tag: sourceTag,
                })}
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                onClick={(event) => {
                  event.stopPropagation();
                  const snapshot = captureSnapshot();
                  removeProjectTag(group.projectKey, sourceTag, props.tagCandidates);
                  showUndo(
                    gt('Removed {project} from "{tag}"', {
                      project: group.displayName,
                      tag: sourceTag,
                    }),
                    () => applyTagSettingsSnapshot(snapshot),
                  );
                }}
              >
                <XIcon className="size-3.5" />
              </button>
            ) : null}

            {props.canPinProject(group) ? (
              <button
                type="button"
                aria-label={
                  group.pinned
                    ? gt("Unpin {project}", { project: group.displayName })
                    : gt("Pin {project}", { project: group.displayName })
                }
                className={cn(
                  "inline-flex size-6 cursor-pointer items-center justify-center rounded hover:bg-foreground/10",
                  group.pinned ? "text-primary" : "text-muted-foreground hover:text-foreground",
                )}
                onClick={(event) => {
                  event.stopPropagation();
                  handleSetPinned(group, !group.pinned);
                }}
              >
                {group.pinned ? (
                  <PinOffIcon className="size-3.5" />
                ) : (
                  <PinIcon className="size-3.5" />
                )}
              </button>
            ) : null}

            {!group.isScratch && props.canArchiveProject(group) ? (
              <button
                type="button"
                aria-label={gt("Archive {project}", { project: group.displayName })}
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                onClick={(event) => {
                  event.stopPropagation();
                  handleArchiveToggle(group, true);
                }}
              >
                <ArchiveIcon className="size-3.5" />
              </button>
            ) : null}

            <button
              type="button"
              aria-label={gt("Project settings for {project}", { project: group.displayName })}
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
              onClick={(event) => props.onOpenProjectSettings(event, group)}
            >
              <SettingsIcon className="size-3.5" />
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <div
        ref={kanbanRootRef}
        data-kanban-root="true"
        onClickCapture={(event) => {
          if (!suppressNextRowClickRef.current) return;
          const target = event.target as HTMLElement | null;
          if (
            !target?.closest("[data-proj-card='true']") ||
            target.closest("[data-no-drag='true']")
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          suppressNextRowClickRef.current = false;
        }}
        className={cn(
          "relative flex max-h-[min(80vh,43rem)] flex-col overflow-hidden rounded-[inherit]",
          activeDragVisual !== null && "cursor-grabbing select-none",
        )}
      >
        {/* Top header: search + Active only + Add project */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border/70 px-3 py-2.5">
          <div className="flex h-8 min-w-44 flex-1 items-center gap-1.5 rounded-md border border-input bg-background px-2.5">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <Input
                autoFocus
                unstyled
                size="sm"
                value={props.query}
                placeholder={gt("Search projects...")}
                aria-label={gt("Search projects")}
                onChange={(event) => props.onQueryChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    if (editor !== null) {
                      event.preventDefault();
                      event.stopPropagation();
                      setEditor(null);
                      return;
                    }
                    if (renamingTag !== null) {
                      event.preventDefault();
                      event.stopPropagation();
                      setRenamingTag(null);
                      return;
                    }
                    if (props.query.length > 0) {
                      event.preventDefault();
                      event.stopPropagation();
                      props.onQueryChange("");
                    }
                  }
                }}
              />
            </div>
            {props.query.length > 0 ? (
              <button
                type="button"
                aria-label={gt("Clear search")}
                className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() => props.onQueryChange("")}
              >
                <XIcon className="size-3" />
              </button>
            ) : null}
          </div>

          {props.hasSettledOnlyProjects || props.activeOnly ? (
            <button
              type="button"
              aria-pressed={props.activeOnly}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center rounded-md border px-2 text-2xs font-medium transition-colors",
                props.activeOnly
                  ? "border-primary bg-primary/12 text-foreground"
                  : "border-border bg-secondary/70 text-muted-foreground hover:border-ring hover:text-foreground",
              )}
              onClick={props.onToggleActiveOnly}
            >
              {gt("Active only")}
            </button>
          ) : null}

          <Button
            size="xs"
            variant="outline"
            type="button"
            onClick={() => {
              closePopover();
              props.onOpenAddProject();
            }}
          >
            <FolderPlusIcon />
            <span>{gt("Add project")}</span>
          </Button>
        </div>

        {/* Suggested bundle detection banner */}
        {props.showSuggestBanner ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-primary/5 px-3 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-1.5 text-foreground">
              <TagIcon className="size-3.5 shrink-0 text-primary" />
              <span className="truncate">
                {gt("Suggested bundles: {bundles}", {
                  bundles: props.suggestedBundles.map((bundle) => bundle.tag).join(", "),
                })}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                size="xs"
                variant="default"
                type="button"
                onClick={props.onApplySuggestedBundles}
              >
                {gt("Apply")}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                type="button"
                onClick={props.onDismissSuggestedBundles}
              >
                {gt("Dismiss")}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Quick strip: All projects + Pinned quick-jump chips */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border/70 px-3 py-2">
          <button
            type="button"
            aria-pressed={isAllProjectsSelected}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors",
              isAllProjectsSelected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-secondary/70 text-foreground hover:border-ring",
            )}
            onClick={() => {
              props.onSetProjectScopeKeys([]);
              closePopover();
            }}
          >
            <FolderIcon className="size-3.5" />
            <span>{gt("All projects")}</span>
            <span className="opacity-75">({props.scopeGroups.length})</span>
          </button>

          {pinnedGroups.length > 0 ? (
            <>
              <span className="mx-1 h-4 w-px bg-border/80" aria-hidden />
              <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                {gt("Pinned")}
              </span>
              {pinnedGroups.map((group) => (
                <div
                  key={`pin:${group.projectKey}`}
                  className="inline-flex h-7 items-center rounded-md border border-border/80 bg-secondary/60 text-xs transition-colors hover:border-border"
                >
                  <button
                    type="button"
                    className="flex h-full cursor-pointer items-center gap-1.5 ps-2 pe-1 text-foreground"
                    onClick={(event) => handleSelectProject(event, group)}
                  >
                    <ProjectFavicon project={group} className="size-3.5 shrink-0" />
                    <span className="max-w-32 truncate font-medium">{group.displayName}</span>
                  </button>
                  {props.canPinProject(group) ? (
                    <button
                      type="button"
                      aria-label={gt("Unpin {project}", { project: group.displayName })}
                      className="inline-flex h-full cursor-pointer items-center justify-center pe-1.5 text-muted-foreground hover:text-foreground"
                      onClick={(event) => {
                        event.stopPropagation();
                        handleSetPinned(group, false);
                      }}
                    >
                      <XIcon className="size-3" />
                    </button>
                  ) : null}
                </div>
              ))}
            </>
          ) : null}
        </div>

        {/* 2-Column Kanban Workspace */}
        <div
          ref={scrollContainerRef}
          data-kanban-scroll="true"
          className="min-h-0 flex-1 overflow-y-auto p-3"
        >
          <div className="grid min-h-full grid-cols-1 items-stretch gap-3 md:grid-cols-[minmax(0,0.92fr)_minmax(0,1.25fr)]">
            {/* Left Column: Standalone Other projects */}
            <div
              data-other-col="true"
              className={cn(
                "flex min-h-full flex-col rounded-lg border p-2.5 transition-colors",
                isOtherColDropHighlighted
                  ? "border-primary bg-primary/8 ring-2 ring-primary/30"
                  : "border-border/70 bg-secondary/20",
              )}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-foreground">
                    {gt("Other projects")}
                  </span>
                  <span className="text-2xs text-muted-foreground">
                    ({visibleStandaloneGroups.length})
                  </span>
                </div>

                {liveUntaggedProjectKeys.length > 0 || props.isUntaggedExclusion ? (
                  <button
                    type="button"
                    data-testid="project-scope-untagged-pill"
                    aria-pressed={props.isUntaggedExclusion}
                    className={cn(
                      "inline-flex cursor-pointer items-center rounded-md border px-2 py-0.5 text-2xs font-medium transition-colors",
                      props.isUntaggedExclusion
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-background text-secondary-foreground hover:border-ring",
                    )}
                    onClick={(event) => {
                      const isAdditive = event.shiftKey || event.metaKey || event.ctrlKey;
                      props.onExcludeOnlyUntagged(isAdditive);
                      if (!isAdditive) {
                        closePopover();
                      }
                    }}
                  >
                    <span>{gt("Untagged")}</span>
                    <span>({liveUntaggedProjectKeys.length})</span>
                  </button>
                ) : null}
              </div>

              <div data-other-list="true" className="flex flex-col gap-1.5">
                {visibleStandaloneGroups.map((group) =>
                  renderProjectCard({ group, sourceTag: null }),
                )}
              </div>

              <div
                data-other-drop-zone="true"
                className={cn(
                  "mt-2 flex flex-1 min-h-24 items-center justify-center rounded-md border border-dashed px-3 py-3 text-center text-2xs transition-colors",
                  isOtherColDropHighlighted
                    ? "border-primary bg-primary/10 font-medium text-primary"
                    : "border-border/50 text-muted-foreground/80",
                )}
              >
                {isOtherColDropHighlighted
                  ? gt("Drop to move out to Other projects")
                  : visibleStandaloneGroups.length === 0
                    ? gt("All active projects are bundled")
                    : gt("Drag onto a project to bundle, or drop bundled here")}
              </div>
            </div>

            {/* Right Column: Reorderable Collapsible Bundles */}
            <div className="flex min-h-full flex-col gap-2 rounded-lg border border-border/70 bg-secondary/20 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <LayersIcon className="size-3.5 text-muted-foreground" />
                  <span className="text-xs font-semibold text-foreground">{gt("Bundles")}</span>
                  <span className="text-2xs text-muted-foreground">({visibleBundles.length})</span>
                </div>
                <span className="text-2xs text-muted-foreground">{gt("Hold Alt to share")}</span>
              </div>

              <div data-bundles-list="true" className="flex flex-col gap-2">
                {visibleBundles.map((entry, index) => {
                  const { summary, filteredMembers } = entry;
                  const expanded = getBundleExpanded(summary.tag, index);
                  const style: ProjectBundleStyle | undefined =
                    bundleStyles[summary.tag.toLowerCase()];
                  const fallbackColor = defaultBundleColor(summary.tag);
                  const isDropTarget =
                    dropTarget !== null &&
                    (dropTarget.kind === "into-bundle" || dropTarget.kind === "reorder-member") &&
                    dropTarget.targetTag.toLowerCase() === summary.tag.toLowerCase();
                  const bundleReorderPos =
                    dropTarget?.kind === "reorder-bundle" &&
                    dropTarget.targetTag.toLowerCase() === summary.tag.toLowerCase()
                      ? dropTarget.position
                      : null;
                  const isExplicitlyExcluded = props.excludedProjectTags.some(
                    (excludedTag) => excludedTag.toLowerCase() === summary.tag.toLowerCase(),
                  );
                  const isScopeActive =
                    !props.isUntaggedExclusion &&
                    !isExplicitlyExcluded &&
                    summary.projectKeys.length > 0 &&
                    summary.projectKeys.every((key) => props.projectScopeKeys.includes(key));
                  const isRenamingThis = renamingTag?.toLowerCase() === summary.tag.toLowerCase();

                  return (
                    <div
                      key={summary.tag}
                      data-bundle-tag={summary.tag}
                      className={cn(
                        "relative rounded-lg border bg-background/90 transition-colors",
                        isDropTarget
                          ? altHeld
                            ? "border-success ring-2 ring-success/30"
                            : "border-primary ring-2 ring-primary/30"
                          : "border-border/70",
                        activeDragVisual?.kind === "bundle" &&
                          activeDragVisual.tag.toLowerCase() === summary.tag.toLowerCase() &&
                          "opacity-45",
                      )}
                    >
                      {bundleReorderPos === "before" ? (
                        <div className="pointer-events-none absolute inset-x-2 -top-1.5 h-0.5 rounded-full bg-primary" />
                      ) : null}
                      {bundleReorderPos === "after" ? (
                        <div className="pointer-events-none absolute inset-x-2 -bottom-1.5 h-0.5 rounded-full bg-primary" />
                      ) : null}

                      <div className="flex select-none items-center gap-1.5 px-2 py-1.5">
                        <button
                          type="button"
                          draggable={false}
                          onDragStart={(event) => event.preventDefault()}
                          aria-label={gt("Reorder bundle {tag}", { tag: summary.tag })}
                          className="inline-flex size-5 shrink-0 cursor-grab select-none items-center justify-center rounded text-muted-foreground/70 hover:bg-accent hover:text-foreground active:cursor-grabbing"
                          onPointerDown={(event) => startBundlePointerDrag(event, summary.tag)}
                        >
                          <GripVerticalIcon className="size-3.5" />
                        </button>

                        <button
                          type="button"
                          data-no-drag="true"
                          aria-label={
                            expanded
                              ? gt("Collapse bundle {tag}", { tag: summary.tag })
                              : gt("Expand bundle {tag}", { tag: summary.tag })
                          }
                          aria-expanded={expanded}
                          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleBundleExpanded(summary.tag, expanded);
                          }}
                        >
                          {expanded ? (
                            <ChevronDownIcon className="size-3.5" />
                          ) : (
                            <ChevronRightIcon className="size-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          data-no-drag="true"
                          aria-label={gt("Style bundle {tag}", { tag: summary.tag })}
                          className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-accent"
                          onClick={(event) => {
                            event.stopPropagation();
                            openBundleStyleEditor(event.currentTarget, summary.tag);
                          }}
                        >
                          <BundleStyleMarker style={style} fallbackColor={fallbackColor} />
                        </button>

                        {isRenamingThis ? (
                          <div className="min-w-0 flex-1">
                            <Input
                              autoFocus
                              size="sm"
                              value={renameDraft}
                              aria-label={gt("Rename bundle {tag}", { tag: summary.tag })}
                              onFocus={(event) => event.currentTarget.select()}
                              onChange={(event) => setRenameDraft(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  commitInlineRename(summary.tag);
                                } else if (event.key === "Escape") {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  setRenamingTag(null);
                                }
                              }}
                              onBlur={() => commitInlineRename(summary.tag)}
                            />
                          </div>
                        ) : (
                          <span
                            className="min-w-0 flex-1 cursor-pointer select-none truncate text-xs font-semibold text-foreground"
                            onClick={(event) => {
                              event.stopPropagation();
                              if (event.detail >= 2) return;
                              clearPreDoubleClickToggle();
                              const timer = window.setTimeout(() => {
                                preDoubleClickToggleRef.current = null;
                              }, 450);
                              preDoubleClickToggleRef.current = {
                                tag: summary.tag,
                                wasExpanded: expanded,
                                timer,
                              };
                              toggleBundleExpanded(summary.tag, expanded);
                            }}
                            onDoubleClick={(event) => {
                              event.stopPropagation();
                              const pending = preDoubleClickToggleRef.current;
                              clearPreDoubleClickToggle();
                              if (
                                pending &&
                                pending.tag.toLowerCase() === summary.tag.toLowerCase()
                              ) {
                                setBundleExpanded(summary.tag, pending.wasExpanded);
                              }
                              startInlineRename(summary.tag);
                            }}
                          >
                            {summary.tag}
                          </span>
                        )}

                        {!expanded && filteredMembers.length > 0 ? (
                          <span
                            aria-hidden
                            className="flex shrink-0 cursor-pointer items-center -space-x-1 rounded px-0.5 py-0.5 hover:bg-accent"
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleBundleExpanded(summary.tag, expanded);
                            }}
                          >
                            {filteredMembers.slice(0, 3).map((member) => (
                              <span
                                key={member.projectKey}
                                className="inline-flex size-4 items-center justify-center rounded-sm bg-background ring-1 ring-border"
                              >
                                <ProjectFavicon project={member} className="size-3" />
                              </span>
                            ))}
                            {filteredMembers.length > 3 ? (
                              <span className="ps-1.5 text-3xs text-muted-foreground">
                                +{filteredMembers.length - 3}
                              </span>
                            ) : null}
                          </span>
                        ) : null}

                        <button
                          type="button"
                          data-no-drag="true"
                          data-project-tag-pill={summary.tag}
                          data-excluded={isExplicitlyExcluded ? "true" : undefined}
                          aria-label={`${summary.tag} (${summary.count})`}
                          aria-pressed={isScopeActive}
                          className={cn(
                            "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded border px-1.5 text-2xs font-medium transition-colors",
                            isExplicitlyExcluded
                              ? "border-destructive/60 bg-destructive/10 text-destructive line-through"
                              : isScopeActive
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-border bg-secondary text-secondary-foreground hover:border-primary/60 hover:bg-primary/10 hover:text-foreground",
                          )}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (event.altKey) {
                              props.onToggleExcludedTag(summary.tag);
                              return;
                            }
                            if (event.shiftKey || event.metaKey || event.ctrlKey) {
                              if (props.isUntaggedExclusion || isExplicitlyExcluded) {
                                props.onToggleExcludedTag(summary.tag);
                                return;
                              }
                              const nextKeys = isScopeActive
                                ? props.projectScopeKeys.filter(
                                    (key) => !summary.projectKeys.includes(key),
                                  )
                                : [
                                    ...props.projectScopeKeys,
                                    ...summary.projectKeys.filter(
                                      (key) => !props.projectScopeKeys.includes(key),
                                    ),
                                  ];
                              props.onSetProjectScopeKeys(nextKeys);
                              return;
                            }
                            if (summary.projectKeys.length === 0) return;
                            props.onSetProjectScopeKeys(summary.projectKeys);
                            closePopover();
                          }}
                          onContextMenu={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            props.onToggleExcludedTag(summary.tag);
                          }}
                        >
                          {summary.count > 0 ? (
                            <FilterIcon
                              className="size-2.5 shrink-0 opacity-75"
                              aria-hidden="true"
                            />
                          ) : null}
                          <span>
                            {summary.count === 0
                              ? gt("Empty")
                              : gt("All {count}", { count: summary.count })}
                          </span>
                        </button>
                      </div>

                      {expanded ? (
                        <div
                          data-bundle-members="true"
                          className="flex flex-col gap-1.5 border-t border-border/50 px-2 py-2"
                        >
                          {filteredMembers.length > 0 ? (
                            filteredMembers.map((member) =>
                              renderProjectCard({ group: member, sourceTag: summary.tag }),
                            )
                          ) : (
                            <div className="flex items-center justify-between gap-2 rounded-md border border-dashed border-border/60 px-2.5 py-2 text-2xs text-muted-foreground">
                              <span>{gt("Empty bundle - drag projects here")}</span>
                              <Button
                                size="micro"
                                variant="ghost-muted"
                                type="button"
                                onClick={() => {
                                  const snapshot = captureSnapshot();
                                  deleteEmptyBundle(summary.tag);
                                  showUndo(gt('Removed bundle "{tag}"', { tag: summary.tag }), () =>
                                    applyTagSettingsSnapshot(snapshot),
                                  );
                                }}
                              >
                                {gt("Remove")}
                              </Button>
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {/* New bundle button & drop target */}
              <button
                type="button"
                data-new-bundle-zone="true"
                className={cn(
                  "mt-auto flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dashed px-3 py-2 text-xs font-medium transition-colors",
                  dropTarget?.kind === "new-bundle"
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border/70 text-muted-foreground hover:border-ring hover:text-foreground",
                )}
                onClick={handleCreateEmptyBundle}
              >
                <PlusIcon className="size-3.5" />
                <span>
                  {dropTarget?.kind === "new-bundle"
                    ? gt("Drop to create new bundle")
                    : gt("New bundle")}
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Collapsible Archived Drawer */}
        {props.archivedProjectGroups.length > 0 ? (
          <div className="border-t border-border/70 bg-secondary/25">
            <button
              type="button"
              aria-expanded={archivedOpen}
              className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground"
              onClick={() => setArchivedOpen((prev) => !prev)}
            >
              <span className="flex items-center gap-1.5">
                <ArchiveIcon className="size-3.5" />
                <span>
                  {gt("Archived ({count})", { count: props.archivedProjectGroups.length })}
                </span>
              </span>
              {archivedOpen ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronRightIcon className="size-3.5" />
              )}
            </button>

            {archivedOpen ? (
              <div className="flex max-h-36 flex-col gap-1 overflow-y-auto px-3 pb-2.5">
                {props.archivedProjectGroups.map((group) => (
                  <div
                    key={`arch:${group.projectKey}`}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background/70 px-2.5 py-1.5"
                  >
                    <div className="flex min-w-0 items-center gap-2 opacity-75">
                      <ProjectFavicon project={group} className="size-4 shrink-0" />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-foreground">
                          {group.displayName}
                        </div>
                        <div className="truncate text-2xs text-muted-foreground">
                          {gt("Threads & files kept - hidden from pickers")}
                        </div>
                      </div>
                    </div>
                    {props.canArchiveProject(group) ? (
                      <Button
                        size="xs"
                        variant="outline"
                        type="button"
                        className="shrink-0"
                        onClick={() => handleArchiveToggle(group, false)}
                      >
                        <ArchiveRestoreIcon />
                        <span>{gt("Unarchive")}</span>
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Footer Undo / Action Toast */}
        {undoBanner ? (
          <div
            data-testid="kanban-undo-banner"
            className="flex items-center justify-between gap-2 border-t border-border/70 bg-secondary/45 px-3 py-1.5 text-xs"
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate text-foreground">
              <CheckIcon className="size-3.5 shrink-0 text-primary" />
              <span data-testid="kanban-undo-message" className="truncate">
                {undoBanner.message}
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                size="xs"
                variant="outline"
                type="button"
                onClick={() => {
                  const runUndo = undoBanner.undo;
                  setUndoBanner(null);
                  void runUndo();
                }}
              >
                <RotateCcwIcon />
                <span>{gt("Undo")}</span>
              </Button>
              <button
                type="button"
                aria-label={gt("Dismiss notice")}
                className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                onClick={() => setUndoBanner(null)}
              >
                <XIcon className="size-3" />
              </button>
            </div>
          </div>
        ) : null}

        {/* Floating inline editor */}
        {editor?.kind === "bundle" ? (
          <BundleStylePopover
            tag={editor.tag}
            style={bundleStyles[editor.tag.toLowerCase()]}
            fallbackColor={defaultBundleColor(editor.tag)}
            coords={editor.coords}
            onChangeStyle={(nextStyle) => {
              const snapshot = captureSnapshot();
              setBundleStyle(editor.tag, nextStyle);
              showUndo(gt('Updated style for "{tag}"', { tag: editor.tag }), () =>
                applyTagSettingsSnapshot(snapshot),
              );
            }}
            onClose={() => setEditor(null)}
          />
        ) : null}

        {editingProjectGroup && editor?.kind === "project" ? (
          <ProjectStyleAndBundlesPopover
            group={editingProjectGroup}
            currentTags={liveEffectiveTagsByProjectKey.get(editingProjectGroup.projectKey) ?? []}
            allKnownTags={sortedAllBundles.map((s) => s.tag)}
            canEditIcon={props.canEditProjectIcon(editingProjectGroup)}
            coords={editor.coords}
            onSelectIcon={(projectIcon: ProjectIconOverride | null) => {
              void props.updateProjectGroup(
                editingProjectGroup.memberProjects,
                { projectIcon },
                gt("Failed to update project icon"),
              );
            }}
            onAddTag={(rawTag) => {
              const snapshot = captureSnapshot();
              addProjectTag(editingProjectGroup.projectKey, rawTag);
              showUndo(
                gt('Added {project} to "{tag}"', {
                  project: editingProjectGroup.displayName,
                  tag: rawTag,
                }),
                () => applyTagSettingsSnapshot(snapshot),
              );
            }}
            onRemoveTag={(tag) => {
              const snapshot = captureSnapshot();
              removeProjectTag(editingProjectGroup.projectKey, tag, props.tagCandidates);
              showUndo(
                gt('Removed {project} from "{tag}"', {
                  project: editingProjectGroup.displayName,
                  tag: tag,
                }),
                () => applyTagSettingsSnapshot(snapshot),
              );
            }}
            onClose={() => setEditor(null)}
          />
        ) : null}
      </div>

      {activeDragVisual
        ? createPortal(
            <div
              ref={dragGhostRef}
              aria-hidden="true"
              data-testid="kanban-drag-ghost"
              className="pointer-events-none fixed top-0 left-0 z-200 flex items-center gap-2 rounded-md border border-primary/60 bg-popover px-2.5 py-1.5 text-xs font-medium text-popover-foreground shadow-xl"
            >
              {activeDragVisual.kind === "project" ? (
                <>
                  <ProjectFavicon project={activeDragVisual.group} className="size-4 shrink-0" />
                  <span>{activeDragVisual.displayName}</span>
                  {altHeld ? (
                    <span className="rounded bg-success/15 px-1.5 py-0.5 text-3xs font-semibold text-success">
                      + {gt("Share")}
                    </span>
                  ) : null}
                </>
              ) : (
                <span>{activeDragVisual.tag}</span>
              )}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
