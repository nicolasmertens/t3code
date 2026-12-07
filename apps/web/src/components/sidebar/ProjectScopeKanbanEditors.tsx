import type { ProjectBundleStyle, ProjectIconColor, ProjectIconOverride } from "@t3tools/contracts";
import { normalizeProjectTag } from "@t3tools/client-runtime/state/project-tags";
import { msg, useGT, useMessages } from "gt-react";
import {
  BoxIcon,
  BriefcaseIcon,
  CheckIcon,
  FolderIcon,
  HomeIcon,
  LayersIcon,
  PlusIcon,
  RocketIcon,
  StarIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { createElement, useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { deriveProjectIdentity } from "../../projectIdentity";
import { projectIconColorOption } from "../../projectIconColors";
import {
  filterProjectIconNames,
  firstEmoji,
  isValidProjectMonogram,
  PROJECT_EMOJIS,
  PROJECT_ICON_COLORS,
  projectIconColorClassName,
} from "../../projectIconOptions";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { ProjectMonogram } from "../ProjectMonogram";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

export interface BundleMarkerOption {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
}

const BUNDLE_MARKER_ICONS: ReadonlyArray<BundleMarkerOption> = [
  { id: "folder", label: msg("Folder"), icon: FolderIcon },
  { id: "layers", label: msg("Layers"), icon: LayersIcon },
  { id: "rocket", label: msg("Rocket"), icon: RocketIcon },
  { id: "briefcase", label: msg("Briefcase"), icon: BriefcaseIcon },
  { id: "home", label: msg("Home"), icon: HomeIcon },
  { id: "star", label: msg("Star"), icon: StarIcon },
  { id: "box", label: msg("Box"), icon: BoxIcon },
];

const BUNDLE_MARKER_ICON_BY_ID = new Map<string, LucideIcon>(
  BUNDLE_MARKER_ICONS.map((entry) => [entry.id, entry.icon]),
);

function resolveBundleMarkerIcon(iconId: string | undefined): LucideIcon | null {
  if (!iconId) return null;
  return BUNDLE_MARKER_ICON_BY_ID.get(iconId) ?? null;
}

export function BundleStyleMarker({
  style,
  fallbackColor = "blue",
  className,
}: {
  readonly style?: ProjectBundleStyle | undefined;
  readonly fallbackColor?: ProjectIconColor;
  readonly className?: string;
}) {
  const color = style?.color ?? fallbackColor;
  const IconComponent = resolveBundleMarkerIcon(style?.icon);
  if (IconComponent) {
    return createElement(IconComponent, {
      className: cn("size-3.5 shrink-0", projectIconColorClassName(color), className),
      "aria-hidden": true,
    });
  }
  const colorMeta = projectIconColorOption(color);
  return (
    <span
      className={cn(
        "inline-block size-2.5 shrink-0 rounded-full",
        colorMeta.swatchClassName,
        className,
      )}
      aria-hidden
    />
  );
}

type LucideLoaderModule = typeof import("../../lib/lucideIconByName");

export function computePopoverCoords(
  anchorRect: { left: number; bottom: number; right: number; top: number },
  containerRect: { left: number; top: number; width: number; height: number },
  editorWidth: number,
  editorMaxHeight: number,
): { left: number; top: number } {
  const rawLeft = anchorRect.left - containerRect.left;
  const maxLeft = Math.max(8, containerRect.width - editorWidth - 8);
  const left = Math.min(Math.max(8, rawLeft), maxLeft);
  const rawBelowTop = anchorRect.bottom - containerRect.top + 6;
  const fitsBelow = rawBelowTop + editorMaxHeight <= containerRect.height - 8;
  const rawAboveTop = anchorRect.top - containerRect.top - editorMaxHeight - 6;
  const top = fitsBelow
    ? rawBelowTop
    : Math.max(8, Math.min(rawAboveTop, containerRect.height - editorMaxHeight - 8));
  return { left, top };
}

export function BundleStylePopover({
  tag,
  style,
  fallbackColor,
  coords,
  onChangeStyle,
  onClose,
}: {
  readonly tag: string;
  readonly style?: ProjectBundleStyle | undefined;
  readonly fallbackColor: ProjectIconColor;
  readonly coords: { readonly left: number; readonly top: number };
  readonly onChangeStyle: (style: ProjectBundleStyle) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const activeColor = style?.color ?? fallbackColor;
  const activeIcon = style?.icon;

  return (
    <div
      data-no-drag="true"
      data-testid="bundle-style-popover"
      style={{ left: coords.left, top: coords.top }}
      className="absolute z-40 w-64 rounded-lg border border-border bg-popover p-2.5 text-popover-foreground shadow-lg"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="truncate text-xs font-semibold text-foreground">
          {gt`Style: ${{ tag }}`}
        </span>
        <button
          type="button"
          aria-label={gt`Close style editor`}
          className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={onClose}
        >
          <XIcon className="size-3.5" />
        </button>
      </div>

      <div className="mb-1 text-2xs font-medium text-muted-foreground">{gt`Color`}</div>
      <div className="mb-2.5 grid grid-cols-6 gap-1.5">
        {PROJECT_ICON_COLORS.map((option) => {
          const isSelected = activeColor === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-label={gt`Set bundle color ${{ color: option.value }}`}
              aria-pressed={isSelected}
              className={cn(
                "flex h-6 items-center justify-center rounded-md border transition-colors",
                isSelected ? "border-foreground bg-accent" : "border-border/70 hover:border-border",
              )}
              onClick={() =>
                onChangeStyle({
                  color: option.value,
                  ...(activeIcon ? { icon: activeIcon } : {}),
                })
              }
            >
              <span className={cn("size-3 rounded-full", option.swatchClassName)} />
            </button>
          );
        })}
      </div>

      <div className="mb-1 text-2xs font-medium text-muted-foreground">{gt`Marker`}</div>
      <div className="grid grid-cols-4 gap-1">
        <button
          type="button"
          aria-label={gt`Use color dot marker`}
          aria-pressed={!activeIcon}
          className={cn(
            "flex h-7 items-center justify-center gap-1 rounded-md border text-2xs font-medium",
            !activeIcon
              ? "border-primary bg-primary/10 text-foreground"
              : "border-border/70 text-muted-foreground hover:border-border hover:text-foreground",
          )}
          onClick={() => onChangeStyle({ color: activeColor })}
        >
          <span
            className={cn(
              "size-2.5 rounded-full",
              projectIconColorOption(activeColor).swatchClassName,
            )}
          />
          <span>{gt`Dot`}</span>
        </button>
        {BUNDLE_MARKER_ICONS.map((entry) => {
          const isSelected = activeIcon === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              aria-label={gt`Use ${{ marker: m(entry.label) }} marker`}
              aria-pressed={isSelected}
              className={cn(
                "flex h-7 items-center justify-center rounded-md border",
                isSelected
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border/70 text-muted-foreground hover:border-border hover:text-foreground",
              )}
              onClick={() => onChangeStyle({ color: activeColor, icon: entry.id })}
            >
              <entry.icon className={cn("size-3.5", projectIconColorClassName(activeColor))} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

const loadLucideIconByName = () => import("../../lib/lucideIconByName");

export function ProjectStyleAndBundlesPopover({
  group,
  currentTags,
  allKnownTags,
  canEditIcon,
  coords,
  onSelectIcon,
  onAddTag,
  onRemoveTag,
  onClose,
}: {
  readonly group: SidebarProjectSnapshot;
  readonly currentTags: readonly string[];
  readonly allKnownTags: readonly string[];
  readonly canEditIcon: boolean;
  readonly coords: { readonly left: number; readonly top: number };
  readonly onSelectIcon: (icon: ProjectIconOverride | null) => void;
  readonly onAddTag: (tag: string) => void;
  readonly onRemoveTag: (tag: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const automatic = deriveProjectIdentity(group.displayName);
  const currentIcon = group.projectIcon ?? null;
  const [tab, setTab] = useState<ProjectIconOverride["kind"]>(currentIcon?.kind ?? "monogram");
  const [color, setColor] = useState<ProjectIconColor>(
    currentIcon && currentIcon.kind !== "emoji" ? currentIcon.color : automatic.color,
  );
  const [letters, setLetters] = useState(
    currentIcon?.kind === "monogram" ? currentIcon.text : automatic.monogram,
  );
  const [selectedIconName, setSelectedIconName] = useState(
    currentIcon?.kind === "lucide" ? currentIcon.name : "folder-code",
  );
  const [iconQuery, setIconQuery] = useState("");
  const [customEmoji, setCustomEmoji] = useState("");
  const [newBundleDraft, setNewBundleDraft] = useState("");
  const [lucideMod, setLucideMod] = useState<LucideLoaderModule | null>(null);
  const lucideLoadingRef = useRef(false);

  // Lazy-load the full Lucide catalog only when switching to the Icon tab.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads optional icon catalog on demand when user picks Icon tab
  useEffect(() => {
    if (tab !== "lucide" || lucideMod !== null || lucideLoadingRef.current) return;
    lucideLoadingRef.current = true;
    void loadLucideIconByName().then((mod) => {
      setLucideMod(mod);
    });
  }, [tab, lucideMod]);

  const currentTagLowerSet = new Set(currentTags.map((tag) => tag.toLowerCase()));
  const normalizedBundleDraft = normalizeProjectTag(newBundleDraft);
  const monogram = letters.normalize("NFKC").trim().toUpperCase();
  const validMonogram = isValidProjectMonogram(monogram);

  const availableIconNames = lucideMod
    ? iconQuery.trim()
      ? lucideMod.lucideIconNames
          .filter((name) => name.includes(iconQuery.trim().toLowerCase()))
          .slice(0, 32)
      : filterProjectIconNames("").slice(0, 32)
    : filterProjectIconNames(iconQuery).slice(0, 32);

  const commitNewBundle = () => {
    if (!normalizedBundleDraft) return;
    onAddTag(normalizedBundleDraft);
    setNewBundleDraft("");
  };

  return (
    <div
      data-no-drag="true"
      data-testid="project-style-bundles-popover"
      style={{ left: coords.left, top: coords.top }}
      className="absolute z-40 flex max-h-[370px] w-72 flex-col overflow-y-auto rounded-lg border border-border bg-popover p-2.5 text-popover-foreground shadow-lg"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="truncate text-xs font-semibold text-foreground">{group.displayName}</span>
        <button
          type="button"
          aria-label={gt`Close project editor`}
          className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={onClose}
        >
          <XIcon className="size-3.5" />
        </button>
      </div>

      {!group.isScratch ? (
        <div className="mb-2.5">
          <div className="mb-1 text-2xs font-medium text-muted-foreground">{gt`Bundles`}</div>
          <div className="flex flex-wrap gap-1">
            {allKnownTags.map((tag) => {
              const isMember = currentTagLowerSet.has(tag.toLowerCase());
              return (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={isMember}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs font-medium transition-colors",
                    isMember
                      ? "border-primary bg-primary/12 text-foreground"
                      : "border-border/70 bg-secondary/60 text-muted-foreground hover:border-border hover:text-foreground",
                  )}
                  onClick={() => {
                    if (isMember) onRemoveTag(tag);
                    else onAddTag(tag);
                  }}
                >
                  {isMember ? <CheckIcon className="size-2.5 text-primary" /> : null}
                  <span>{tag}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-1.5 flex items-center gap-1">
            <Input
              size="sm"
              value={newBundleDraft}
              placeholder={gt`Add to new bundle...`}
              aria-label={gt`Add project to new bundle`}
              className="h-7"
              onChange={(event) => setNewBundleDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.stopPropagation();
                  commitNewBundle();
                } else if (event.key === "Escape") {
                  event.stopPropagation();
                  onClose();
                }
              }}
            />
            <Button
              size="xs"
              variant="outline"
              type="button"
              disabled={!normalizedBundleDraft}
              aria-label={gt`Add bundle tag`}
              onClick={commitNewBundle}
            >
              <PlusIcon className="size-3.5" />
            </Button>
          </div>
        </div>
      ) : null}

      {canEditIcon && !group.isScratch ? (
        <div className="border-t border-border/70 pt-2">
          <div className="mb-1.5 flex items-center justify-between gap-1">
            <div className="inline-flex rounded-md border border-border bg-secondary/50 p-0.5">
              {(
                [
                  { id: "monogram", label: gt`Letters` },
                  { id: "lucide", label: gt`Icon` },
                  { id: "emoji", label: gt`Emoji` },
                ] as const
              ).map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={cn(
                    "rounded px-2 py-0.5 text-2xs font-medium transition-colors",
                    tab === entry.id
                      ? "bg-background text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => setTab(entry.id)}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            {currentIcon !== null ? (
              <button
                type="button"
                className="text-2xs text-muted-foreground hover:text-foreground"
                onClick={() => onSelectIcon(null)}
              >
                {gt`Reset`}
              </button>
            ) : null}
          </div>

          {tab !== "emoji" ? (
            <div className="mb-2 flex flex-wrap gap-1">
              {PROJECT_ICON_COLORS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-label={gt`Set icon color ${{ color: option.value }}`}
                  className={cn(
                    "flex size-5 items-center justify-center rounded border",
                    color === option.value ? "border-foreground bg-accent" : "border-transparent",
                  )}
                  onClick={() => {
                    setColor(option.value);
                    if (tab === "monogram" && validMonogram) {
                      onSelectIcon({ kind: "monogram", text: monogram, color: option.value });
                    } else if (tab === "lucide") {
                      onSelectIcon({
                        kind: "lucide",
                        name: selectedIconName,
                        color: option.value,
                      });
                    }
                  }}
                >
                  <span className={cn("size-3 rounded-full", option.swatchClassName)} />
                </button>
              ))}
            </div>
          ) : null}

          {tab === "monogram" ? (
            <div className="flex items-center gap-2">
              <ProjectMonogram text={validMonogram ? monogram : automatic.monogram} color={color} />
              <Input
                size="sm"
                maxLength={2}
                value={letters}
                aria-label={gt`Monogram letters`}
                className="h-7 flex-1"
                onChange={(event) => {
                  const next = event.target.value;
                  setLetters(next);
                  const clean = next.normalize("NFKC").trim().toUpperCase();
                  if (isValidProjectMonogram(clean)) {
                    onSelectIcon({ kind: "monogram", text: clean, color });
                  }
                }}
              />
            </div>
          ) : null}

          {tab === "lucide" ? (
            <div className="flex flex-col gap-1.5">
              <Input
                size="sm"
                value={iconQuery}
                placeholder={gt`Filter icons...`}
                aria-label={gt`Filter project icons`}
                className="h-7"
                onChange={(event) => setIconQuery(event.target.value)}
              />
              {lucideMod ? (
                <div className="grid max-h-28 grid-cols-6 gap-1 overflow-y-auto pr-0.5">
                  {availableIconNames.map((name) => {
                    const iconComponent = lucideMod.lucideIconByName(name);
                    if (!iconComponent) return null;
                    const isSelected = selectedIconName === name && currentIcon?.kind === "lucide";
                    return (
                      <button
                        key={name}
                        type="button"
                        aria-label={name}
                        className={cn(
                          "flex h-7 items-center justify-center rounded border",
                          isSelected
                            ? "border-primary bg-primary/10"
                            : "border-border/60 hover:border-border hover:bg-accent/50",
                        )}
                        onClick={() => {
                          setSelectedIconName(name);
                          onSelectIcon({ kind: "lucide", name, color });
                        }}
                      >
                        {createElement(iconComponent, {
                          className: cn("size-4", projectIconColorClassName(color)),
                        })}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="py-2 text-center text-2xs text-muted-foreground">
                  {gt`Loading icons...`}
                </div>
              )}
            </div>
          ) : null}

          {tab === "emoji" ? (
            <div className="flex flex-col gap-1.5">
              <div className="grid max-h-28 grid-cols-6 gap-1 overflow-y-auto">
                {PROJECT_EMOJIS.slice(0, 24).map((entry) => (
                  <button
                    key={entry.emoji}
                    type="button"
                    aria-label={gt`Use emoji ${{ emoji: m(entry.label) }}`}
                    className={cn(
                      "flex h-7 items-center justify-center rounded border text-sm",
                      currentIcon?.kind === "emoji" && currentIcon.emoji === entry.emoji
                        ? "border-primary bg-primary/10"
                        : "border-border/60 hover:border-border",
                    )}
                    onClick={() => onSelectIcon({ kind: "emoji", emoji: entry.emoji })}
                  >
                    {entry.emoji}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <Input
                  size="sm"
                  value={customEmoji}
                  placeholder={gt`Paste emoji...`}
                  aria-label={gt`Custom emoji`}
                  className="h-7 flex-1"
                  onChange={(event) => setCustomEmoji(event.target.value)}
                />
                <Button
                  size="xs"
                  variant="outline"
                  type="button"
                  disabled={!firstEmoji(customEmoji)}
                  onClick={() => {
                    const emoji = firstEmoji(customEmoji);
                    if (emoji) {
                      onSelectIcon({ kind: "emoji", emoji });
                      setCustomEmoji("");
                    }
                  }}
                >
                  {gt`Use`}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
