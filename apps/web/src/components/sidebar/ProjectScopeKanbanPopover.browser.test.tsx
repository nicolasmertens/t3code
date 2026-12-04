import appCss from "../../index.css?inline";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  collectProjectTagSummaries,
  collectUntaggedProjectKeys,
  resolveEffectiveProjectTags,
} from "@t3tools/client-runtime/state/project-tags";
import { EnvironmentId, ProjectId, type ProjectIconOverride } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import type { ProjectGroupUpdate } from "../../hooks/useProjectGroupUpdate";
import { projectSnapshotToTagCandidate, useProjectTags } from "../../hooks/useProjectTags";
import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { TooltipProvider } from "../ui/tooltip";
import { ProjectScopeKanbanPopover } from "./ProjectScopeKanbanPopover";

function makeSnapshot(input: {
  readonly id: string;
  readonly title: string;
  readonly pinned?: boolean;
  readonly archived?: boolean;
}): SidebarProjectSnapshot {
  const environmentId = EnvironmentId.make("local");
  const projectId = ProjectId.make(input.id);
  const member: SidebarProjectGroupMember = {
    id: projectId,
    environmentId,
    title: input.title,
    workspaceRoot: `/projects/${input.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    physicalProjectKey: `local:${input.id}`,
    environmentLabel: null,
    ...(input.pinned ? { pinnedAt: "2026-01-01T00:00:00.000Z" } : {}),
    ...(input.archived ? { archivedAt: "2026-01-01T00:00:00.000Z" } : {}),
  };
  return {
    ...member,
    projectKey: `local:${input.id}`,
    displayName: input.title,
    groupedProjectCount: 1,
    environmentPresence: "local-only",
    allRemoteMembersAreDesktopLocal: false,
    allRemoteMembersAreWsl: false,
    memberProjects: [member],
    memberProjectRefs: [scopeProjectRef(environmentId, projectId)],
    remoteEnvironmentLabels: [],
    pinned: input.pinned === true,
    archived: input.archived === true,
  };
}

function attachAppCss(stack: DisposableStack) {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
}

function KanbanTestHarness(props: {
  readonly initialGroups: readonly SidebarProjectSnapshot[];
  readonly onUpdateGroupSpy?: (
    members: readonly Pick<
      SidebarProjectGroupMember,
      "environmentId" | "id" | "environmentLabel"
    >[],
    input: ProjectGroupUpdate,
  ) => void;
  readonly onPinSpy?: (group: SidebarProjectSnapshot, pinned: boolean) => void;
}) {
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  const [projectScopeKeys, setProjectScopeKeys] = useState<string[]>([]);
  const [groups, setGroups] = useState<readonly SidebarProjectSnapshot[]>(props.initialGroups);
  const { tagsByProjectKey, autoRules } = useProjectTags();

  const scopeGroups = groups.filter((group) => !group.archived);
  const archivedGroups = groups.filter((group) => group.archived);
  const tagCandidates = scopeGroups.map(projectSnapshotToTagCandidate);
  const effectiveTagsByProjectKey = new Map(
    tagCandidates.map((candidate) => [
      candidate.projectKey,
      resolveEffectiveProjectTags(candidate, tagsByProjectKey, autoRules),
    ]),
  );
  const tagSummaries = collectProjectTagSummaries(tagCandidates, tagsByProjectKey, autoRules);
  const untaggedProjectKeys = collectUntaggedProjectKeys(
    tagCandidates,
    tagsByProjectKey,
    autoRules,
  );

  return (
    <TooltipProvider>
      <ProjectScopeKanbanPopover
        open={open}
        onOpenChange={setOpen}
        query={query}
        onQueryChange={setQuery}
        scopeGroups={scopeGroups}
        archivedProjectGroups={archivedGroups}
        projectScopeKeys={projectScopeKeys}
        onSetProjectScopeKeys={(keys) => setProjectScopeKeys([...keys])}
        onToggleProjectScopeKey={(key) =>
          setProjectScopeKeys((current) =>
            current.includes(key) ? current.filter((c) => c !== key) : [...current, key],
          )
        }
        isUntaggedExclusion={false}
        excludedProjectTags={[]}
        onToggleExcludedTag={vi.fn()}
        onExcludeOnlyUntagged={vi.fn()}
        activeOnly={false}
        hasSettledOnlyProjects={false}
        activeProjectKeySet={new Set(scopeGroups.map((g) => g.projectKey))}
        onToggleActiveOnly={vi.fn()}
        tagCandidates={tagCandidates}
        effectiveTagsByProjectKey={effectiveTagsByProjectKey}
        tagSummaries={tagSummaries}
        untaggedProjectKeys={untaggedProjectKeys}
        suggestedBundles={[]}
        showSuggestBanner={false}
        onApplySuggestedBundles={vi.fn()}
        onDismissSuggestedBundles={vi.fn()}
        onOpenAddProject={vi.fn()}
        onOpenProjectSettings={vi.fn()}
        canPinProject={() => true}
        setProjectGroupPinned={(group, pinned) => {
          props.onPinSpy?.(group, pinned);
          setGroups((current) =>
            current.map((entry) =>
              entry.projectKey === group.projectKey ? { ...entry, pinned } : entry,
            ),
          );
        }}
        canArchiveProject={() => true}
        canEditProjectIcon={() => true}
        updateProjectGroup={async (members, input) => {
          const resolved =
            typeof input === "function" ? (members[0] ? input(members[0]) : {}) : input;
          props.onUpdateGroupSpy?.(members, resolved);
          const memberIds = new Set(members.map((m) => m.id));
          setGroups((current) =>
            current.map((entry) =>
              memberIds.has(entry.id)
                ? {
                    ...entry,
                    ...(resolved.archived !== undefined ? { archived: resolved.archived } : {}),
                    ...(resolved.pinned !== undefined ? { pinned: resolved.pinned } : {}),
                    ...(resolved.projectIcon !== undefined
                      ? { projectIcon: resolved.projectIcon as ProjectIconOverride | null }
                      : {}),
                  }
                : entry,
            ),
          );
          return AsyncResult.success(undefined);
        }}
        showProjectEnvironments={false}
        primaryEnvironmentId={EnvironmentId.make("local")}
        environmentMachineById={new Map()}
        trigger={
          <button
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-label="Projects"
            data-scope-keys={projectScopeKeys.join(",")}
          >
            Projects
          </button>
        }
      />
    </TooltipProvider>
  );
}

function seedKanbanStore(
  stack: DisposableStack,
  overrides?: Partial<ReturnType<typeof useUiStateStore.getState>>,
) {
  const prevUiState = useUiStateStore.getState();
  stack.defer(() => useUiStateStore.setState(prevUiState, true));
  useUiStateStore.setState({
    ...prevUiState,
    projectTagsByKey: {
      "local:fleet-core": ["Fleet"],
      "local:step48-web": ["Step48"],
    },
    projectTagAutoRules: [],
    projectBundleOrder: ["Fleet", "Step48"],
    projectBundleStyles: {},
    projectStandaloneOrder: ["local:alpha", "local:beta"],
    projectBundleMemberOrders: {},
    projectEmptyBundles: [],
    projectBundleExpandedByTag: { fleet: false, step48: true },
    ...overrides,
  });
}

function defaultGroups(): SidebarProjectSnapshot[] {
  return [
    makeSnapshot({ id: "alpha", title: "Alpha" }),
    makeSnapshot({ id: "beta", title: "Beta" }),
    makeSnapshot({ id: "fleet-core", title: "Fleet Core", pinned: true }),
    makeSnapshot({ id: "step48-web", title: "Step48 Web" }),
  ];
}

async function startPointerDrag(source: HTMLElement) {
  const srcRect = source.getBoundingClientRect();
  const startX = srcRect.left + srcRect.width / 2;
  const startY = srcRect.top + srcRect.height / 2;

  await act(async () => {
    source.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: startX,
        clientY: startY,
      }),
    );
  });
  await act(async () => {
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        cancelable: true,
        clientX: startX + 12,
        clientY: startY + 12,
      }),
    );
  });
  return { startX, startY };
}

async function movePointerDrag(destX: number, destY: number) {
  await act(async () => {
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        cancelable: true,
        clientX: destX,
        clientY: destY,
      }),
    );
  });
}

async function endPointerDrag(destX: number, destY: number) {
  await act(async () => {
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: destX,
        clientY: destY,
      }),
    );
  });
}

async function cancelPointerDrag(destX: number, destY: number) {
  await act(async () => {
    window.dispatchEvent(
      new PointerEvent("pointercancel", {
        bubbles: true,
        cancelable: true,
        clientX: destX,
        clientY: destY,
      }),
    );
  });
}

async function pointerDrag(source: HTMLElement, destX: number, destY: number) {
  await startPointerDrag(source);
  await movePointerDrag(destX, destY);
  await endPointerDrag(destX, destY);
}

describe("ProjectScopeKanbanPopover", () => {
  it("keeps bundled projects out of Other projects and supports 1-click unpin from Pinned strip", async () => {
    using stack = new DisposableStack();
    attachAppCss(stack);
    seedKanbanStore(stack);
    const onPinSpy = vi.fn();

    await using _screen = await render(
      <KanbanTestHarness initialGroups={defaultGroups()} onPinSpy={onPinSpy} />,
    );

    const otherCol = document.querySelector<HTMLElement>('[data-other-col="true"]')!;
    await expect.element(otherCol).toBeVisible();
    expect(otherCol.textContent).toContain("Alpha");
    expect(otherCol.textContent).toContain("Beta");
    expect(otherCol.textContent).not.toContain("Fleet Core");
    expect(otherCol.textContent).not.toContain("Step48 Web");

    // Fleet bundle is collapsed, yet Fleet Core can still be unpinned directly from Pinned strip.
    await userEvent.click(page.getByRole("button", { name: "Unpin Fleet Core" }));

    expect(onPinSpy).toHaveBeenCalledWith(
      expect.objectContaining({ projectKey: "local:fleet-core" }),
      false,
    );
    await expect
      .element(page.getByTestId("kanban-undo-message"))
      .toHaveTextContent("Unpinned Fleet Core");

    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    expect(onPinSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectKey: "local:fleet-core" }),
      true,
    );
  });

  it("drags a bundled project by its inner label onto blank space below Other projects, renders portaled drag ghost, and supports Undo", async () => {
    using stack = new DisposableStack();
    attachAppCss(stack);
    seedKanbanStore(stack);

    await using _screen = await render(<KanbanTestHarness initialGroups={defaultGroups()} />);

    const sourceCard = document.querySelector<HTMLElement>(
      '[data-bundle-member-key="local:step48-web"]',
    )!;
    const sourceLabel = Array.from(sourceCard.querySelectorAll<HTMLElement>("button span")).find(
      (el) => el.textContent === "Step48 Web",
    )!;
    const dropZone = document.querySelector<HTMLElement>('[data-other-drop-zone="true"]')!;
    await expect.element(sourceLabel).toBeVisible();
    await expect.element(dropZone).toBeVisible();

    const dropRect = dropZone.getBoundingClientRect();
    const destX = dropRect.left + dropRect.width / 2;
    const destY = dropRect.top + dropRect.height / 2;

    await startPointerDrag(sourceLabel);
    await movePointerDrag(destX, destY);

    const ghost = document.querySelector<HTMLElement>('[data-testid="kanban-drag-ghost"]');
    expect(ghost).not.toBeNull();
    expect(ghost?.parentElement).toBe(document.body);
    expect(ghost?.textContent).toContain("Step48 Web");
    expect(getComputedStyle(ghost!).zIndex).toBe("200");

    await endPointerDrag(destX, destY);

    expect(document.querySelector('[data-testid="kanban-drag-ghost"]')).toBeNull();
    expect(useUiStateStore.getState().projectTagsByKey["local:step48-web"]).toBeUndefined();
    const otherCol = document.querySelector<HTMLElement>('[data-other-col="true"]')!;
    expect(otherCol.textContent).toContain("Step48 Web");

    await expect
      .element(page.getByTestId("kanban-undo-message"))
      .toHaveTextContent("Moved Step48 Web to Other projects");

    await userEvent.click(page.getByRole("button", { name: "Undo" }));
    expect(useUiStateStore.getState().projectTagsByKey["local:step48-web"]).toEqual(["Step48"]);
  });

  it("merges two standalone projects on middle drop from inner text into a new bundle and opens inline rename", async () => {
    using stack = new DisposableStack();
    attachAppCss(stack);
    seedKanbanStore(stack);

    await using _screen = await render(<KanbanTestHarness initialGroups={defaultGroups()} />);

    const alphaCard = document.querySelector<HTMLElement>('[data-other-card-key="local:alpha"]')!;
    const alphaLabel = Array.from(alphaCard.querySelectorAll<HTMLElement>("button span")).find(
      (el) => el.textContent === "Alpha",
    )!;
    const betaCard = document.querySelector<HTMLElement>('[data-other-card-key="local:beta"]')!;
    await expect.element(alphaLabel).toBeVisible();

    const betaRect = betaCard.getBoundingClientRect();
    await pointerDrag(
      alphaLabel,
      betaRect.left + betaRect.width / 2,
      betaRect.top + betaRect.height * 0.5,
    );

    expect(useUiStateStore.getState().projectTagsByKey["local:alpha"]).toEqual(["New Bundle"]);
    expect(useUiStateStore.getState().projectTagsByKey["local:beta"]).toEqual(["New Bundle"]);

    const renameInput = page.getByRole("textbox", { name: "Rename bundle New Bundle" });
    await expect.element(renameInput).toBeVisible();
    await userEvent.fill(renameInput, "Sprint");
    await userEvent.keyboard("{Enter}");

    expect(useUiStateStore.getState().projectTagsByKey["local:alpha"]).toEqual(["Sprint"]);
    expect(useUiStateStore.getState().projectTagsByKey["local:beta"]).toEqual(["Sprint"]);
  });

  it("supports double-click bundle rename and bundle style marker customization", async () => {
    using stack = new DisposableStack();
    attachAppCss(stack);
    seedKanbanStore(stack);

    await using _screen = await render(<KanbanTestHarness initialGroups={defaultGroups()} />);

    await userEvent.dblClick(page.getByText("Fleet", { exact: true }));
    const renameInput = page.getByRole("textbox", { name: "Rename bundle Fleet" });
    await expect.element(renameInput).toBeVisible();
    await userEvent.fill(renameInput, "Platform");
    await userEvent.keyboard("{Enter}");

    expect(useUiStateStore.getState().projectTagsByKey["local:fleet-core"]).toEqual(["Platform"]);

    await userEvent.click(page.getByRole("button", { name: "Style bundle Platform" }));
    await expect.element(page.getByTestId("bundle-style-popover")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Set bundle color rose" }));
    await userEvent.click(page.getByRole("button", { name: "Use Rocket marker" }));

    expect(useUiStateStore.getState().projectBundleStyles.platform).toEqual({
      color: "rose",
      icon: "rocket",
    });
  });

  it("shares a project across multiple bundles and removes only from the targeted bundle", async () => {
    using stack = new DisposableStack();
    attachAppCss(stack);
    seedKanbanStore(stack, { projectBundleExpandedByTag: { fleet: true, step48: true } });

    await using _screen = await render(<KanbanTestHarness initialGroups={defaultGroups()} />);

    await userEvent.click(
      page.getByRole("button", { name: "Edit icon and bundles for Step48 Web" }),
    );
    const editor = page.getByTestId("project-style-bundles-popover");
    await expect.element(editor).toBeVisible();

    await userEvent.click(editor.getByRole("button", { name: "Fleet", exact: true }));
    expect(useUiStateStore.getState().projectTagsByKey["local:step48-web"]).toEqual([
      "Step48",
      "Fleet",
    ]);

    const step48Bundle = document.querySelector<HTMLElement>('[data-bundle-tag="Step48"]')!;
    expect(step48Bundle.textContent).toContain("+Fleet");

    await userEvent.click(page.getByRole("button", { name: "Remove Step48 Web from Step48" }));
    expect(useUiStateStore.getState().projectTagsByKey["local:step48-web"]).toEqual(["Fleet"]);
  });

  it("archives a project with 1 click and restores it from the collapsible Archived drawer", async () => {
    using stack = new DisposableStack();
    attachAppCss(stack);
    seedKanbanStore(stack);
    const onUpdateGroupSpy = vi.fn();

    await using _screen = await render(
      <KanbanTestHarness initialGroups={defaultGroups()} onUpdateGroupSpy={onUpdateGroupSpy} />,
    );

    await userEvent.click(page.getByRole("button", { name: "Archive Alpha" }));
    expect(onUpdateGroupSpy).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: "alpha" })]),
      { archived: true },
    );

    const archivedToggle = page.getByRole("button", { name: /Archived\s*\(1\)/ });
    await expect.element(archivedToggle).toBeVisible();
    await userEvent.click(archivedToggle);

    await expect.element(page.getByText("Alpha")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Unarchive" }));
    expect(onUpdateGroupSpy).toHaveBeenLastCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: "alpha" })]),
      { archived: false },
    );
  });

  it("expands and collapses bundles immediately on single chevron or title click without collapsing the first bundle", async () => {
    using stack = new DisposableStack();
    attachAppCss(stack);
    seedKanbanStore(stack, { projectBundleExpandedByTag: {} });

    await using _screen = await render(<KanbanTestHarness initialGroups={defaultGroups()} />);

    // Initially only the first bundle (Fleet) is open; Step48 is collapsed.
    expect(document.querySelector('[data-bundle-member-key="local:fleet-core"]')).not.toBeNull();
    expect(document.querySelector('[data-bundle-member-key="local:step48-web"]')).toBeNull();

    // Expanding Step48 shows Step48 Web immediately and keeps Fleet open.
    await userEvent.click(page.getByRole("button", { name: "Expand bundle Step48" }));
    expect(document.querySelector('[data-bundle-member-key="local:step48-web"]')).not.toBeNull();
    expect(document.querySelector('[data-bundle-member-key="local:fleet-core"]')).not.toBeNull();

    // Single chevron click collapses Fleet immediately.
    await userEvent.click(page.getByRole("button", { name: "Collapse bundle Fleet" }));
    expect(document.querySelector('[data-bundle-member-key="local:fleet-core"]')).toBeNull();

    // Single title click expands Fleet immediately (0ms, no 210ms timer).
    await userEvent.click(page.getByText("Fleet", { exact: true }));
    expect(document.querySelector('[data-bundle-member-key="local:fleet-core"]')).not.toBeNull();
  });

  it("suppresses click selection after drag, cancels cleanly on pointercancel, and selects on plain click", async () => {
    using stack = new DisposableStack();
    attachAppCss(stack);
    seedKanbanStore(stack);

    await using _screen = await render(<KanbanTestHarness initialGroups={defaultGroups()} />);

    const alphaCard = document.querySelector<HTMLElement>('[data-other-card-key="local:alpha"]')!;
    const alphaButton = alphaCard.querySelector<HTMLElement>("button:not([data-no-drag='true'])")!;
    const alphaRect = alphaButton.getBoundingClientRect();
    const startX = alphaRect.left + alphaRect.width / 2;
    const startY = alphaRect.top + alphaRect.height / 2;

    // Drag past threshold, return over the same card, release pointerup + click: must NOT select/close.
    await startPointerDrag(alphaButton);
    await movePointerDrag(startX + 18, startY);
    await endPointerDrag(startX, startY);
    await act(async () => {
      alphaButton.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });

    const trigger = document.querySelector<HTMLElement>(
      '[role="combobox"][aria-label="Projects"]',
    )!;
    expect(trigger.dataset.scopeKeys).toBe("");
    expect(document.querySelector('[data-kanban-root="true"]')).not.toBeNull();

    // Active drag interrupted by pointercancel must not move the project or leave ghost open.
    const step48Card = document.querySelector<HTMLElement>(
      '[data-bundle-member-key="local:step48-web"]',
    )!;
    const step48Button = step48Card.querySelector<HTMLElement>(
      "button:not([data-no-drag='true'])",
    )!;
    const dropZone = document.querySelector<HTMLElement>('[data-other-drop-zone="true"]')!;
    const dropRect = dropZone.getBoundingClientRect();
    await startPointerDrag(step48Button);
    await movePointerDrag(dropRect.left + dropRect.width / 2, dropRect.top + dropRect.height / 2);
    expect(document.querySelector('[data-testid="kanban-drag-ghost"]')).not.toBeNull();
    await cancelPointerDrag(dropRect.left + dropRect.width / 2, dropRect.top + dropRect.height / 2);
    expect(document.querySelector('[data-testid="kanban-drag-ghost"]')).toBeNull();
    expect(useUiStateStore.getState().projectTagsByKey["local:step48-web"]).toEqual(["Step48"]);

    // The synthetic click above already consumed suppressNextRowClickRef, so a plain click selects & closes.
    await userEvent.click(alphaButton);
    expect(trigger.dataset.scopeKeys).toBe("local:alpha");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("reorders bundles via the bundle grip handle", async () => {
    using stack = new DisposableStack();
    attachAppCss(stack);
    seedKanbanStore(stack);

    await using _screen = await render(<KanbanTestHarness initialGroups={defaultGroups()} />);

    const fleetGrip = document.querySelector<HTMLElement>(
      'button[aria-label="Reorder bundle Fleet"]',
    )!;
    const step48Bundle = document.querySelector<HTMLElement>('[data-bundle-tag="Step48"]')!;
    const step48Rect = step48Bundle.getBoundingClientRect();

    await pointerDrag(fleetGrip, step48Rect.left + step48Rect.width / 2, step48Rect.bottom - 4);

    expect(useUiStateStore.getState().projectBundleOrder).toEqual(["Step48", "Fleet"]);
  });
});
