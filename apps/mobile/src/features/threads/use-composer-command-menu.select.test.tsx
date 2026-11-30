import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { projectContextRecord } from "@t3tools/shared/composerContextReferences";

vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("../../state/queries", () => ({
  useComposerPathSearch: () => ({ entries: [], isPending: false }),
  useComposerPullRequestSearch: () => ({ entries: [], isPending: false, error: null }),
  useThreadSearch: () => undefined,
}));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: vi.fn(),
  setComposerDraftContext: vi.fn(),
  useComposerDraftSelection: () => null,
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "context-id" }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    providersValueAtom: vi.fn(),
    refreshProviders: Symbol("refreshProviders"),
  },
}));

import { getComposerDraftSnapshot, setComposerDraftContext } from "../../state/use-composer-drafts";
import { useComposerCommandMenu } from "./use-composer-command-menu";

it("/model clears only its trigger and opens the model picker", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onChangeDraftMessage = vi.fn();
  const onOpenModelPicker = vi.fn();
  let menu: ReturnType<typeof useComposerCommandMenu> | undefined;
  function Probe() {
    menu = useComposerCommandMenu({
      draftMessage: "fix this /mod",
      ownerKey: "draft",
      environmentId: null,
      projectCwd: null,
      selectedProviderStatus: null,
      hasThread: true,
      hasCompactableConversation: false,
      onChangeDraftMessage,
      onOpenModelPicker,
    });
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  const model = menu?.items.find((item) => item.id === "cmd:model");
  if (!model) throw new Error("Expected /model in the slash menu");
  await act(async () => menu?.onSelect(model));

  expect(onOpenModelPicker).toHaveBeenCalledOnce();
  expect(onChangeDraftMessage).toHaveBeenCalledWith("fix this ");
  act(() => root.unmount());
});

it("ranks matching projects ahead of threads and attaches a project chip on select", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const environmentId = EnvironmentId.make("env-1");
  const projectId = ProjectId.make("proj-godwit");
  const draftContextMock = vi.mocked(getComposerDraftSnapshot);
  const setContextMock = vi.mocked(setComposerDraftContext);
  draftContextMock.mockReturnValue({ context: undefined } as ReturnType<
    typeof getComposerDraftSnapshot
  >);
  setContextMock.mockReset();

  const onChangeDraftMessage = vi.fn();
  const threadShells: ReadonlyArray<EnvironmentThreadShell> = [
    {
      environmentId,
      id: ThreadId.make("thread-1"),
      projectId,
      title: "Godwit thread",
      branch: null,
      createdAt: "2026-11-30T10:00:00.000Z",
      updatedAt: "2026-11-30T10:00:00.000Z",
      latestUserMessageAt: null,
      opens: null,
      archivedAt: null,
      lineage: {
        rootThreadId: ThreadId.make("thread-1"),
        parentThreadId: null,
        relationshipToParent: null,
      },
    } as EnvironmentThreadShell,
  ];
  let menu: ReturnType<typeof useComposerCommandMenu> | undefined;
  function Probe() {
    menu = useComposerCommandMenu({
      draftMessage: "En nu in een nieuw @godwit",
      ownerKey: "draft",
      environmentId,
      projects: [
        {
          environmentId,
          id: projectId,
          title: "GodWit Mail",
          workspaceRoot: "/repos/godwit-mail",
          archivedAt: null,
        },
      ],
      threadShells,
      projectCwd: "/repos/other",
      selectedProviderStatus: null,
      hasThread: true,
      hasCompactableConversation: false,
      onChangeDraftMessage,
      onOpenModelPicker: vi.fn(),
    });
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  expect(menu?.items.map((item) => item.type)).toEqual(["project", "thread"]);
  const projectItem = menu?.items[0];
  if (!projectItem || projectItem.type !== "project") {
    throw new Error("Expected a project item first");
  }
  await act(async () => menu?.onSelect(projectItem));

  const expectedRecord = projectContextRecord(
    { environmentId, projectId },
    { title: "GodWit Mail", workspaceRoot: "/repos/godwit-mail" },
  );
  expect(onChangeDraftMessage).toHaveBeenCalledWith(
    `En nu in een nieuw [GodWit Mail](t3-context://v1/project/${expectedRecord.contextId}) `,
  );
  expect(setContextMock).toHaveBeenCalledWith("draft", {
    version: 1,
    records: [expectedRecord],
  });
  act(() => root.unmount());
});
