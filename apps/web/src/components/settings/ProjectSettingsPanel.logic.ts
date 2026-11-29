import type { ProjectIconColor, ProjectIconOverride } from "@t3tools/contracts";

import { deriveProjectIdentity } from "../../projectIdentity";
import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import type { Project } from "../../types";

export const SCRATCH_PROJECT_TITLE = "No project";
const SCRATCH_PROJECT_ICON = {
  kind: "lucide",
  name: "message-square-dashed",
  color: "gray",
} as const satisfies ProjectIconOverride;

export function scopeProjectSettingsGroup(
  group: SidebarProjectSnapshot,
  members: readonly SidebarProjectGroupMember[],
): SidebarProjectSnapshot {
  const representative =
    members.find(
      (member) => member.environmentId === group.environmentId && member.id === group.id,
    ) ?? members[0]!;
  return { ...group, ...representative, memberProjects: members };
}

export function projectGroupTitleNeedsUpdate(
  members: ReadonlyArray<Pick<Project, "title" | "hasCustomTitle">>,
  nextTitle: string,
  wasEdited: boolean,
): boolean {
  return (
    wasEdited &&
    members.some((member) => member.title !== nextTitle || member.hasCustomTitle !== true)
  );
}

export function defaultProjectIcon(project: Pick<Project, "isScratch">) {
  return { faviconPath: null, projectIcon: project.isScratch ? SCRATCH_PROJECT_ICON : null };
}

export function hasDefaultProjectIcon(
  project: Pick<Project, "isScratch" | "faviconPath" | "projectIcon">,
): boolean {
  if (project.faviconPath != null) return false;
  const icon = project.projectIcon ?? null;
  if (!project.isScratch) return icon === null;
  return (
    icon?.kind === "lucide" &&
    icon.name === SCRATCH_PROJECT_ICON.name &&
    icon.color === SCRATCH_PROJECT_ICON.color
  );
}

/** Resolve the editable color state for automatic, monogram, and Lucide project icons. */
export function resolveProjectIconColor(
  project: Pick<Project, "isScratch" | "title" | "faviconPath" | "projectIcon">,
): { readonly color: ProjectIconColor; readonly isAutomatic: boolean } | null {
  if (project.faviconPath != null || project.projectIcon?.kind === "emoji") {
    return null;
  }
  const automatic = deriveProjectIdentity(project.title);
  const icon = project.projectIcon ?? null;
  if (icon === null) {
    return { color: automatic.color, isAutomatic: true };
  }
  if (project.isScratch && icon.kind === "lucide" && icon.name === SCRATCH_PROJECT_ICON.name) {
    return { color: icon.color, isAutomatic: icon.color === SCRATCH_PROJECT_ICON.color };
  }
  if (icon.kind === "lucide") {
    return { color: icon.color, isAutomatic: icon.color === automatic.color };
  }
  return {
    color: icon.color,
    // Keep reset enabled whenever the automatic monogram text has an explicit color override.
    isAutomatic: icon.text !== automatic.monogram && icon.color === automatic.color,
  };
}

/** Build the project icon payload when selecting a palette color in settings. */
export function applyProjectIconColor(
  project: Pick<Project, "title" | "projectIcon">,
  color: ProjectIconColor,
): { readonly faviconPath: null; readonly projectIcon: ProjectIconOverride } {
  const icon = project.projectIcon ?? null;
  if (icon?.kind === "lucide") {
    return { faviconPath: null, projectIcon: { kind: "lucide", name: icon.name, color } };
  }
  if (icon?.kind === "monogram") {
    return { faviconPath: null, projectIcon: { kind: "monogram", text: icon.text, color } };
  }
  return {
    faviconPath: null,
    projectIcon: { kind: "monogram", text: deriveProjectIdentity(project.title).monogram, color },
  };
}

/** Restore automatic coloring while preserving any custom icon or non-automatic monogram text. */
export function resetProjectIconColor(
  project: Pick<Project, "isScratch" | "title" | "projectIcon">,
): { readonly faviconPath: null; readonly projectIcon: ProjectIconOverride | null } {
  const icon = project.projectIcon ?? null;
  if (
    icon === null ||
    (project.isScratch && icon.kind === "lucide" && icon.name === SCRATCH_PROJECT_ICON.name)
  ) {
    return defaultProjectIcon(project);
  }
  const automatic = deriveProjectIdentity(project.title);
  if (icon.kind === "lucide") {
    return {
      faviconPath: null,
      projectIcon: { kind: "lucide", name: icon.name, color: automatic.color },
    };
  }
  if (icon.kind === "monogram" && icon.text !== automatic.monogram) {
    return {
      faviconPath: null,
      projectIcon: { kind: "monogram", text: icon.text, color: automatic.color },
    };
  }
  return defaultProjectIcon(project);
}

/** Keep auto-derived monogram text synchronized when renaming a color-customized project. */
export function projectRenameUpdate(
  project: Pick<Project, "title" | "projectIcon">,
  title: string,
): { readonly title: string; readonly projectIcon?: ProjectIconOverride } {
  const icon = project.projectIcon;
  if (icon?.kind === "monogram") {
    const previousAutoMonogram = deriveProjectIdentity(project.title).monogram;
    const nextAutoMonogram = deriveProjectIdentity(title).monogram;
    if (icon.text === previousAutoMonogram && nextAutoMonogram !== icon.text) {
      return {
        title,
        projectIcon: { kind: "monogram", text: nextAutoMonogram, color: icon.color },
      };
    }
  }
  return { title };
}
