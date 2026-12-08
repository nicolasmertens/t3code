import { msg, T, useGT, useMessages } from "gt-react";
import {
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  FilterXIcon,
  FolderKanbanIcon,
  LayersIcon,
  ListIcon,
  Minimize2Icon,
  TagIcon,
  XIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import type { SidebarQueueGroupMode } from "../../uiStateStore";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "../ui/menu";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import type { SidebarTriageFilter } from "./sidebarGrouping.logic";

const GROUP_MODE_LABELS: Record<SidebarQueueGroupMode, string> = {
  project: msg("By project", { $context: "sidebar queue grouping mode" }),
  status: msg("By status", { $context: "sidebar queue grouping mode" }),
  flat: msg("Flat", { $context: "sidebar queue grouping mode" }),
};

export function SidebarGroupModeMenu(props: {
  mode: SidebarQueueGroupMode;
  urgencyOrder: boolean;
  autoCollapseDone: boolean;
  multilineRows: boolean;
  workingShelfEnabled: boolean;
  scheduledShelfEnabled: boolean;
  oldestFirst: boolean;
  onModeChange: (mode: SidebarQueueGroupMode) => void;
  onUrgencyOrderChange: (enabled: boolean) => void;
  onAutoCollapseDoneChange: (enabled: boolean) => void;
  onMultilineRowsChange: (enabled: boolean) => void;
  onWorkingShelfEnabledChange: (enabled: boolean) => void;
  onScheduledShelfEnabledChange: (enabled: boolean) => void;
  onOldestFirstChange: (enabled: boolean) => void;
  onExpandAll: () => void;
  onCollapseDone: () => void;
  onCollapseAll: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const isGrouped = props.mode !== "flat";
  const isActive = isGrouped || props.oldestFirst;
  const ModeIcon =
    props.mode === "project" ? FolderKanbanIcon : props.mode === "status" ? LayersIcon : ListIcon;
  const oldestFirstSwitch = (
    <MenuCheckboxItem
      variant="switch"
      checked={props.oldestFirst}
      onCheckedChange={(checked) => props.onOldestFirstChange(Boolean(checked))}
    >
      {gt("Oldest first")}
    </MenuCheckboxItem>
  );
  const workingShelfSwitch = (
    <MenuCheckboxItem
      variant="switch"
      checked={props.workingShelfEnabled}
      onCheckedChange={(checked) => props.onWorkingShelfEnabledChange(Boolean(checked))}
    >
      <T>Working section</T>
    </MenuCheckboxItem>
  );
  const scheduledShelfSwitch = (
    <MenuCheckboxItem
      variant="switch"
      checked={props.scheduledShelfEnabled}
      onCheckedChange={(checked) => props.onScheduledShelfEnabledChange(Boolean(checked))}
    >
      <T>Scheduled section</T>
    </MenuCheckboxItem>
  );

  return (
    <Menu>
      <MenuTrigger
        render={
          <SidebarHeaderIconButton
            data-testid="sidebar-group-mode-trigger"
            data-active={isActive ? "true" : undefined}
            label={gt("Group queue: {mode}", { mode: m(GROUP_MODE_LABELS[props.mode]) })}
            tooltip={
              <span className="flex flex-col gap-0.5">
                <span>{gt("Group queue: {mode}", { mode: m(GROUP_MODE_LABELS[props.mode]) })}</span>
                {props.oldestFirst ? <span>{gt("Oldest first")}</span> : null}
                <span className="text-muted-foreground">
                  {gt("Press {shortcut} to toggle", { shortcut: "g p" })}
                </span>
              </span>
            }
          />
        }
      >
        <ModeIcon className={cn("size-4", isActive && "text-sidebar-foreground")} />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuGroup>
          <MenuGroupLabel>
            <T>Group queue</T>
          </MenuGroupLabel>
          <MenuRadioGroup
            value={props.mode}
            onValueChange={(value) => {
              if (value === "project" || value === "status" || value === "flat") {
                props.onModeChange(value);
              }
            }}
          >
            <MenuRadioItem value="project">
              <span className="flex items-center gap-2 pe-2">
                <FolderKanbanIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <span>{m(GROUP_MODE_LABELS.project)}</span>
                <MenuShortcut>g p</MenuShortcut>
              </span>
              <MenuRadioItemIndicator />
            </MenuRadioItem>
            <MenuRadioItem value="status">
              <span className="flex items-center gap-2 pe-2">
                <LayersIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <span>{m(GROUP_MODE_LABELS.status)}</span>
              </span>
              <MenuRadioItemIndicator />
            </MenuRadioItem>
            <MenuRadioItem value="flat">
              <span className="flex items-center gap-2 pe-2">
                <ListIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <span>{m(GROUP_MODE_LABELS.flat)}</span>
              </span>
              <MenuRadioItemIndicator />
            </MenuRadioItem>
          </MenuRadioGroup>
        </MenuGroup>
        {isGrouped ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuItem onClick={props.onExpandAll}>
                <ChevronsUpDownIcon aria-hidden />
                <span>
                  <T>Expand all groups</T>
                </span>
              </MenuItem>
              <MenuItem onClick={props.onCollapseDone}>
                <Minimize2Icon aria-hidden />
                <span>
                  <T>Collapse Done groups</T>
                </span>
              </MenuItem>
              <MenuItem onClick={props.onCollapseAll}>
                <ChevronsDownUpIcon aria-hidden />
                <span>
                  <T>Collapse all groups</T>
                </span>
              </MenuItem>
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              {props.mode === "project" ? (
                <MenuCheckboxItem
                  variant="switch"
                  checked={props.urgencyOrder}
                  onCheckedChange={(checked) => props.onUrgencyOrderChange(Boolean(checked))}
                >
                  <T>Urgency order</T>
                </MenuCheckboxItem>
              ) : null}
              <MenuCheckboxItem
                variant="switch"
                checked={props.autoCollapseDone}
                onCheckedChange={(checked) => props.onAutoCollapseDoneChange(Boolean(checked))}
              >
                <T>Auto-collapse Done</T>
              </MenuCheckboxItem>
              {oldestFirstSwitch}
              {props.mode === "project" ? (
                <MenuCheckboxItem
                  variant="switch"
                  checked={props.multilineRows}
                  onCheckedChange={(checked) => props.onMultilineRowsChange(Boolean(checked))}
                >
                  <T>Two-line rows</T>
                </MenuCheckboxItem>
              ) : null}
              {workingShelfSwitch}
              {scheduledShelfSwitch}
            </MenuGroup>
          </>
        ) : (
          <>
            <MenuSeparator />
            <MenuGroup>
              {oldestFirstSwitch}
              {workingShelfSwitch}
              {scheduledShelfSwitch}
            </MenuGroup>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

export function SidebarTriageFilterBar(props: {
  filter: SidebarTriageFilter;
  counts: {
    readonly all: number;
    readonly attention: number;
    readonly done: number;
    readonly noProject: number;
  };
  showTriageChips?: boolean | undefined;
  activeTagFilter?: string | null | undefined;
  excludedTagScopeLabel?: string | null | undefined;
  onFilterChange: (filter: SidebarTriageFilter) => void;
  onClearTagFilter?: (() => void) | undefined;
  onClearExcludedTagScope?: (() => void) | undefined;
}) {
  const gt = useGT();
  const showTriageChips = props.showTriageChips ?? true;
  const activeTagFilter = props.activeTagFilter?.trim() || null;
  const excludedTagScopeLabel = props.excludedTagScopeLabel?.trim() || null;
  const chips: Array<{
    readonly id: SidebarTriageFilter;
    readonly label: string;
    readonly count: number;
    readonly tone?: "warning" | "success";
  }> = [
    {
      id: "all",
      label: gt("All", { $context: "sidebar triage filter chip" }),
      count: props.counts.all,
    },
    ...(showTriageChips && (props.counts.attention > 0 || props.filter === "attention")
      ? [
          {
            id: "attention" as const,
            label: gt("Attention", { $context: "sidebar triage filter chip" }),
            count: props.counts.attention,
            tone: "warning" as const,
          },
        ]
      : []),
    ...(showTriageChips && (props.counts.done > 0 || props.filter === "done")
      ? [
          {
            id: "done" as const,
            label: gt("Done", { $context: "sidebar triage filter chip" }),
            count: props.counts.done,
            tone: "success" as const,
          },
        ]
      : []),
    ...(showTriageChips && (props.counts.noProject > 0 || props.filter === "no-project")
      ? [
          {
            id: "no-project" as const,
            label: gt("No project", { $context: "sidebar triage filter chip" }),
            count: props.counts.noProject,
          },
        ]
      : []),
  ];

  // If only "All" would show (no attention, done, no-project items, tag filter, or excluded tags), keep the header quiet.
  const showTriageRow = chips.length > 1 || activeTagFilter !== null;
  if (!showTriageRow && excludedTagScopeLabel === null) return null;

  return (
    <div
      data-testid="sidebar-triage-filters"
      role="group"
      aria-label={gt("Filter queue")}
      className="mt-1.5 flex flex-wrap items-center gap-1"
    >
      {showTriageRow
        ? chips.map((chip) => {
            const active =
              chip.id === "all"
                ? props.filter === "all" && activeTagFilter === null
                : props.filter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                data-testid={`sidebar-triage-chip-${chip.id}`}
                aria-pressed={active}
                onClick={() => {
                  if (chip.id === "all") {
                    props.onFilterChange("all");
                    props.onClearTagFilter?.();
                    return;
                  }
                  props.onFilterChange(active ? "all" : chip.id);
                }}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  active
                    ? "border-sidebar-foreground bg-sidebar-foreground text-sidebar"
                    : "border-sidebar-border/80 bg-transparent text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                {!active && chip.tone === "warning" ? (
                  <span className="size-1.5 rounded-full bg-warning" aria-hidden />
                ) : !active && chip.tone === "success" ? (
                  <span className="size-1.5 rounded-full bg-success" aria-hidden />
                ) : null}
                <span>{chip.label}</span>
                <span className={cn("text-3xs tabular-nums", active ? "opacity-80" : "opacity-70")}>
                  {chip.count}
                </span>
              </button>
            );
          })
        : null}
      {activeTagFilter !== null ? (
        <button
          type="button"
          data-testid="sidebar-triage-chip-tag"
          aria-pressed
          aria-label={gt("Clear tag filter {tag}", { tag: activeTagFilter })}
          onClick={() => props.onClearTagFilter?.()}
          className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full border border-sidebar-foreground bg-sidebar-foreground px-2 py-0.5 text-2xs font-medium text-sidebar transition-colors outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <TagIcon className="size-2.5 shrink-0" aria-hidden />
          <span className="max-w-28 truncate">{activeTagFilter}</span>
          <XIcon className="size-2.5 shrink-0 opacity-75" aria-hidden />
        </button>
      ) : null}
      {excludedTagScopeLabel !== null ? (
        <button
          type="button"
          data-testid="sidebar-triage-chip-excluded-tags"
          aria-pressed
          aria-label={gt("Clear excluded tag filter: {label}", { label: excludedTagScopeLabel })}
          onClick={() => props.onClearExcludedTagScope?.()}
          className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full border border-sidebar-foreground bg-sidebar-foreground px-2 py-0.5 text-2xs font-medium text-sidebar transition-colors outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <FilterXIcon className="size-2.5 shrink-0" aria-hidden />
          <span className="max-w-36 truncate">{excludedTagScopeLabel}</span>
          <XIcon className="size-2.5 shrink-0 opacity-75" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
