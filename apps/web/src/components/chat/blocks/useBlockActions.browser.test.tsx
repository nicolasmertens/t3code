import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useEffect } from "react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { render } from "../../../../test/render";
import { formatAssistantCitationForComposer } from "~/composer-logic";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { toastManager } from "~/components/ui/toast";
import type { NewThreadHandler } from "~/hooks/useHandleNewThread";
import { useRightPanelStore } from "~/rightPanelStore";
import type { CapturedBlockCitation } from "./blockTargeting";
import {
  useBlockActions,
  type BlockHoverActions,
  type UseBlockActionsInput,
} from "./useBlockActions";

const ENV_ID = EnvironmentId.make("env-1");
const PROJECT_ID = ProjectId.make("project-fleet");
const THREAD_ID = ThreadId.make("thread-1");
const MESSAGE_ID = MessageId.make("msg-1");
const RUN_ID = RunId.make("run-1");
const THREAD_REF: ScopedThreadRef = { environmentId: ENV_ID, threadId: THREAD_ID };
const PROJECT_REF: ScopedProjectRef = { environmentId: ENV_ID, projectId: PROJECT_ID };

const fixture = vi.hoisted(() => ({
  forkThreadFromRun: vi.fn(
    async (_request: {
      readonly environmentId: EnvironmentId;
      readonly input: {
        readonly sourceThreadId: ThreadId;
        readonly targetThreadId: ThreadId;
        readonly runId: RunId;
        readonly title: string;
      };
    }) => ({ _tag: "Success" as const }),
  ),
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => fixture.forkThreadFromRun,
}));
vi.mock("~/state/threads", () => ({
  threadEnvironment: { forkFromRun: {} },
}));
vi.mock("~/state/entities", () => ({
  waitForThreadShell: vi.fn(async () => true),
}));

function makeCapturedBlock(): CapturedBlockCitation {
  const el = document.createElement("div");
  const range = document.createRange();
  return {
    target: {
      block: el,
      anchorElement: el,
      sourceElement: el,
      markdownRoot: el,
      messageId: MESSAGE_ID,
      environmentId: ENV_ID,
      sourceThreadId: THREAD_ID,
      runId: RUN_ID,
    },
    citation: {
      version: 1,
      environmentId: ENV_ID,
      threadId: THREAD_ID,
      messageId: MESSAGE_ID,
      text: "Spare iPhone 13 mini needs relink",
      start: 0,
      end: 32,
      prefix: "",
      suffix: "",
    },
    sourceAnchor: {
      source: el,
      range,
      viewport: el,
    },
    copyText: "Spare iPhone 13 mini needs relink",
  };
}

function makeInput(overrides: Partial<UseBlockActionsInput> = {}): UseBlockActionsInput {
  return {
    environmentId: ENV_ID,
    activeThreadRef: THREAD_REF,
    activeProjectRef: PROJECT_REF,
    activeThreadTitle: "Fleet phone registry",
    isServerThread: true,
    canOperateThread: true,
    embedded: false,
    runs: [],
    sideChatAvailable: true,
    sideChatDisabledReason: null,
    grokXResearchModelSelection: null,
    xResearchDisabledReason: "No Grok model",
    voiceAvailable: true,
    voiceDisabledReason: null,
    onReplyCitation: vi.fn(),
    onCreateFreshThread: vi.fn(async () => ({
      draftId: DraftId.make("draft-1"),
      threadId: ThreadId.make("thread-new-1"),
    })),
    onOpenSideChat: vi.fn(async () => true),
    onOpenVoice: vi.fn(),
    onError: vi.fn(),
    ...overrides,
  };
}

function Harness({
  hookInput,
  ready,
}: {
  readonly hookInput: UseBlockActionsInput;
  readonly ready: (actions: BlockHoverActions) => void;
}) {
  const actions = useBlockActions(hookInput);
  useEffect(() => {
    ready(actions);
  });
  return null;
}

async function mountActions(overrides: Partial<UseBlockActionsInput> = {}) {
  fixture.forkThreadFromRun.mockClear();
  useRightPanelStore.setState({ byThreadKey: {} });
  let latestActions: BlockHoverActions | null = null;
  const input = makeInput(overrides);
  const screen = await render(
    <Harness
      hookInput={input}
      ready={(actions) => {
        latestActions = actions;
      }}
    />,
  );
  if (latestActions === null) {
    await screen[Symbol.asyncDispose]();
    throw new Error("Expected useBlockActions to return actions");
  }
  return {
    screen,
    input,
    getActions: () => latestActions!,
  };
}

describe("useBlockActions", () => {
  it("creates a fresh thread in the active project and leaves the right panel untouched", async () => {
    const onCreateFreshThread = vi.fn<NewThreadHandler>(async () => ({
      draftId: DraftId.make("draft-fresh-1"),
      threadId: ThreadId.make("thread-fresh-1"),
    }));
    const { screen, getActions } = await mountActions({ onCreateFreshThread });
    await using _screen = screen;

    const captured = makeCapturedBlock();
    const ok = await getActions().onFreshThread(captured);

    expect(ok).toBe(true);
    expect(onCreateFreshThread).toHaveBeenCalledTimes(1);
    expect(onCreateFreshThread).toHaveBeenCalledWith(PROJECT_REF, {
      prompt: formatAssistantCitationForComposer(captured.citation),
    });
    expect(useRightPanelStore.getState().byThreadKey).toEqual({});
  });

  it("keeps freshThread available when embedded while keeping fork disabled in embedded panes", async () => {
    const onCreateFreshThread = vi.fn<NewThreadHandler>(async () => ({
      draftId: DraftId.make("draft-fresh-2"),
      threadId: ThreadId.make("thread-fresh-2"),
    }));
    const { screen, getActions } = await mountActions({
      embedded: true,
      onCreateFreshThread,
    });
    await using _screen = screen;

    const actions = getActions();
    expect(actions.availability.freshThread.available).toBe(true);
    expect(actions.availability.freshThread.disabledReason).toBeNull();
    expect(actions.availability.fork.available).toBe(false);
    expect(actions.availability.fork.disabledReason).toBe(
      "Open in the main view to fork this thread.",
    );

    const ok = await actions.onFreshThread(makeCapturedBlock());
    expect(ok).toBe(true);
    expect(onCreateFreshThread).toHaveBeenCalledWith(PROJECT_REF, {
      prompt: expect.any(String),
    });
  });

  it("forks from the block runId, seeds the prompt, navigates in the main view, and leaves the right panel untouched", async () => {
    const { screen, getActions } = await mountActions();
    await using _screen = screen;

    const captured = makeCapturedBlock();
    const ok = await getActions().onFork(captured);

    expect(ok).toBe(true);
    expect(fixture.forkThreadFromRun).toHaveBeenCalledTimes(1);
    const callArg = fixture.forkThreadFromRun.mock.calls[0]?.[0];
    expect(callArg).toBeDefined();
    expect(callArg?.environmentId).toBe(ENV_ID);
    expect(callArg?.input.sourceThreadId).toBe(THREAD_ID);
    expect(callArg?.input.runId).toBe(RUN_ID);
    expect(callArg?.input.title).toBe("Fleet phone registry fork");

    const targetThreadId = callArg!.input.targetThreadId;
    const targetThreadRef: ScopedThreadRef = {
      environmentId: ENV_ID,
      threadId: targetThreadId,
    };
    expect(useComposerDraftStore.getState().getComposerDraft(targetThreadRef)?.prompt).toBe(
      formatAssistantCitationForComposer(captured.citation),
    );
    await expect
      .poll(() => screen.router?.state.location.pathname)
      .toBe(`/${ENV_ID}/${targetThreadId}`);
    expect(useRightPanelStore.getState().byThreadKey).toEqual({});

    useComposerDraftStore.getState().clearDraftThread(targetThreadRef);
  });

  it("reports an error and returns false if onCreateFreshThread rejects", async () => {
    const onError = vi.fn();
    const onCreateFreshThread = vi.fn<NewThreadHandler>(async () => {
      throw new Error("Could not navigate to draft");
    });
    const { screen, getActions } = await mountActions({
      onCreateFreshThread,
      onError,
    });
    await using _screen = screen;

    const ok = await getActions().onFreshThread(makeCapturedBlock());
    expect(ok).toBe(false);
    expect(onError).toHaveBeenCalledWith("Could not navigate to draft");
  });

  it("disables freshThread with the expected reason when permissions, server state, or project are missing", async () => {
    const noAccess = await mountActions({ canOperateThread: false });
    await using _noAccessScreen = noAccess.screen;
    expect(noAccess.getActions().availability.freshThread).toEqual({
      available: false,
      disabledReason: "Agent access is required in this environment.",
    });

    const notServer = await mountActions({ isServerThread: false });
    await using _notServerScreen = notServer.screen;
    expect(notServer.getActions().availability.freshThread).toEqual({
      available: false,
      disabledReason: "Save or start the thread before branching from it.",
    });

    const noProject = await mountActions({ activeProjectRef: null });
    await using _noProjectScreen = noProject.screen;
    expect(noProject.getActions().availability.freshThread).toEqual({
      available: false,
      disabledReason: "Save or start the thread before branching from it.",
    });
  });
  it("launches background side chats with reportOutcomeToParent and without opening the right panel", async () => {
    const onOpenSideChat = vi.fn(async () => true);
    const { screen, getActions } = await mountActions({ onOpenSideChat });
    await using _screen = screen;

    const captured = makeCapturedBlock();
    const okBlock = await getActions().onRunInBackground(captured);
    expect(okBlock).toBe(true);
    expect(onOpenSideChat).toHaveBeenNthCalledWith(
      1,
      {
        text: `${formatAssistantCitationForComposer(captured.citation)}\n\nCarry out the action proposed in this block and report the outcome concisely.`,
        attachments: [],
        titleSeed: "Spare iPhone 13 mini needs relink",
      },
      {
        openPanel: false,
        reportOutcomeToParent: true,
        titleOverride: "Spare iPhone 13 mini needs relink",
      },
    );

    const okInline = await getActions().onRunInlineAction({
      label: "Send to Noel",
      prompt: "Send the status update to Noel",
      captured,
    });
    expect(okInline).toBe(true);
    expect(onOpenSideChat).toHaveBeenNthCalledWith(
      2,
      {
        text: `${formatAssistantCitationForComposer(captured.citation)}\n\nSend the status update to Noel`,
        attachments: [],
        titleSeed: "Send to Noel",
      },
      {
        openPanel: false,
        reportOutcomeToParent: true,
        titleOverride: "Send to Noel",
      },
    );

    const okPromptless = await getActions().onRunInlineAction({ label: "Yes, apply it" });
    expect(okPromptless).toBe(true);
    expect(onOpenSideChat).toHaveBeenNthCalledWith(
      3,
      {
        text: 'Carry out "Yes, apply it" based on the context above and report the outcome concisely.',
        attachments: [],
        titleSeed: "Yes, apply it",
      },
      {
        openPanel: false,
        reportOutcomeToParent: true,
        titleOverride: "Yes, apply it",
      },
    );
    expect(useRightPanelStore.getState().byThreadKey).toEqual({});
  });

  it("omits separator-only captured citations and shows confirmation toasts only on launch success", async () => {
    const toastSpy = vi.spyOn(toastManager, "add");
    onTestFinished(() => {
      toastSpy.mockRestore();
    });

    const onOpenSideChat = vi.fn(async () => true);
    const { screen, getActions } = await mountActions({ onOpenSideChat });
    await using _screen = screen;

    const baseCaptured = makeCapturedBlock();
    const separatorCaptured: CapturedBlockCitation = {
      ...baseCaptured,
      citation: {
        ...baseCaptured.citation,
        text: " | ",
      },
      copyText: " | ",
    };

    toastSpy.mockClear();
    const okSeparator = await getActions().onRunInlineAction({
      label: "Zet help@atait.com in CC en verstuur",
      prompt: "Zet help@atait.com in CC op de draft",
      captured: separatorCaptured,
    });
    expect(okSeparator).toBe(true);
    expect(onOpenSideChat).toHaveBeenNthCalledWith(
      1,
      {
        text: "Zet help@atait.com in CC op de draft",
        attachments: [],
        titleSeed: "Zet help@atait.com in CC en verstuur",
      },
      {
        openPanel: false,
        reportOutcomeToParent: true,
        titleOverride: "Zet help@atait.com in CC en verstuur",
      },
    );
    expect(toastSpy).toHaveBeenCalledTimes(1);
    expect(toastSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "info",
        title: "Started in background",
        description: "Zet help@atait.com in CC en verstuur",
      }),
    );

    toastSpy.mockClear();
    const okMeaningful = await getActions().onRunInBackground(baseCaptured);
    expect(okMeaningful).toBe(true);
    expect(onOpenSideChat).toHaveBeenNthCalledWith(
      2,
      {
        text: `${formatAssistantCitationForComposer(baseCaptured.citation)}\n\nCarry out the action proposed in this block and report the outcome concisely.`,
        attachments: [],
        titleSeed: "Spare iPhone 13 mini needs relink",
      },
      {
        openPanel: false,
        reportOutcomeToParent: true,
        titleOverride: "Spare iPhone 13 mini needs relink",
      },
    );
    expect(toastSpy).toHaveBeenCalledTimes(1);
    expect(toastSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "info",
        title: "Started in background",
        description: "Spare iPhone 13 mini needs relink",
      }),
    );

    toastSpy.mockClear();
    onOpenSideChat.mockResolvedValueOnce(false);
    const failedInline = await getActions().onRunInlineAction({
      label: "Retry task",
      prompt: "Run the retry",
      captured: baseCaptured,
    });
    expect(failedInline).toBe(false);
    expect(toastSpy).not.toHaveBeenCalled();

    toastSpy.mockClear();
    onOpenSideChat.mockResolvedValueOnce(false);
    const failedBlock = await getActions().onRunInBackground(baseCaptured);
    expect(failedBlock).toBe(false);
    expect(toastSpy).not.toHaveBeenCalled();
  });
});
