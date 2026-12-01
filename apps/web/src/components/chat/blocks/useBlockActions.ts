import { msg, useGT } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AssistantCitation,
  EnvironmentId,
  ModelSelection,
  OrchestrationV2Run,
  RunId,
  RuntimeMode,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useRef } from "react";
import { formatAssistantCitationForComposer } from "~/composer-logic";
import { useComposerDraftStore } from "~/composerDraftStore";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useStableCallback } from "~/hooks/useStableCallback";
import { m } from "~/i18n/messages";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { newThreadId } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { waitForThreadShell } from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import type { SideChatMessage, SideChatOpenOptions } from "../useSideChat";
import type { CapturedBlockCitation } from "./blockTargeting";
import {
  clearUnusedThreadCloseCleanup,
  markThreadForUnusedCloseCleanup,
} from "./unusedThreadCleanup";

const FRESH_THREAD_TITLE_MAX_CHARS = 48;

export interface BlockHoverActionState {
  readonly available: boolean;
  readonly disabledReason?: string | null;
}

export interface BlockHoverActionAvailability {
  readonly copy: BlockHoverActionState;
  readonly fork: BlockHoverActionState & { readonly fallbackRunAvailable?: boolean };
  readonly reply: BlockHoverActionState;
  readonly freshThread: BlockHoverActionState;
  readonly sideChat: BlockHoverActionState;
  readonly xResearch: BlockHoverActionState;
  readonly voice: BlockHoverActionState;
}

export interface BlockHoverActions {
  readonly availability: BlockHoverActionAvailability;
  readonly onCopy: (captured: CapturedBlockCitation) => Promise<boolean>;
  readonly onFork: (captured: CapturedBlockCitation) => Promise<boolean>;
  readonly onReply: (captured: CapturedBlockCitation) => void;
  readonly onFreshThread: (captured: CapturedBlockCitation) => Promise<boolean>;
  readonly onSideChat: (captured: CapturedBlockCitation) => Promise<boolean>;
  readonly onXResearch: (captured: CapturedBlockCitation) => Promise<boolean>;
  readonly onVoice: () => void;
}

export interface UseBlockActionsInput {
  readonly environmentId: EnvironmentId;
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly activeThreadTitle: string | null;
  readonly isServerThread: boolean;
  readonly canOperateThread: boolean;
  readonly embedded: boolean;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly fallbackModelSelection: ModelSelection | undefined;
  readonly readSettings: () => {
    readonly runtimeMode: RuntimeMode;
    readonly modelSelection: ModelSelection | undefined;
  };
  readonly scratchAvailable: boolean;
  readonly sideChatAvailable: boolean;
  readonly sideChatDisabledReason: string | null;
  readonly grokXResearchModelSelection: ModelSelection | null;
  readonly xResearchDisabledReason: string | null;
  readonly voiceAvailable: boolean;
  readonly voiceDisabledReason: string | null;
  readonly onReplyCitation:
    | ((citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean | void)
    | undefined;
  readonly onOpenSideChat: (
    message?: SideChatMessage,
    options?: SideChatOpenOptions,
  ) => Promise<boolean>;
  readonly onOpenVoice: () => void;
  readonly onError: (message: string) => void;
}

function clampStringWithoutSplittingSurrogate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  const code = value.charCodeAt(maxLength - 1);
  const safeEnd = code >= 0xd800 && code <= 0xdbff ? maxLength - 1 : maxLength;
  return `${value.slice(0, safeEnd).trimEnd()}…`;
}

function deriveFreshThreadTitle(citedText: string): string {
  const firstLine = citedText
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-\d.)\s]+/, "").trim())
    .find((line) => line.length > 0);
  if (!firstLine) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- stored on the server as the thread title, shared by every viewer
    return "New thread";
  }
  const normalized = firstLine.replace(/\s+/g, " ");
  return clampStringWithoutSplittingSurrogate(normalized, FRESH_THREAD_TITLE_MAX_CHARS);
}

/** Resolves the most recent stable run ID to fork from when a block's exact runId is unavailable. */
function resolveLatestStableForkRunId(runs: ReadonlyArray<OrchestrationV2Run>): RunId | null {
  let latestCompleted: OrchestrationV2Run | null = null;
  let latestInterrupted: OrchestrationV2Run | null = null;
  for (const run of runs) {
    if (run.status === "completed") {
      if (latestCompleted === null || run.ordinal >= latestCompleted.ordinal) {
        latestCompleted = run;
      }
    } else if (run.status === "interrupted") {
      if (latestInterrupted === null || run.ordinal >= latestInterrupted.ordinal) {
        latestInterrupted = run;
      }
    }
  }
  return latestCompleted?.id ?? latestInterrupted?.id ?? null;
}

export function useBlockActions(input: UseBlockActionsInput): BlockHoverActions {
  const {
    environmentId,
    activeThreadRef,
    activeThreadTitle,
    isServerThread,
    canOperateThread,
    embedded,
    runs,
    fallbackModelSelection,
    readSettings,
    scratchAvailable,
    sideChatAvailable,
    sideChatDisabledReason,
    grokXResearchModelSelection,
    xResearchDisabledReason,
    voiceAvailable,
    voiceDisabledReason,
    onReplyCitation,
    onOpenSideChat,
    onOpenVoice,
    onError,
  } = input;

  const gt = useGT();
  const forkThreadFromRun = useAtomCommand(threadEnvironment.forkFromRun, {
    reportFailure: false,
  });
  const createThread = useAtomCommand(threadEnvironment.create, {
    reportFailure: false,
  });
  const openScratchProject = useAtomCommand(projectEnvironment.openScratch, {
    reportFailure: false,
  });

  const pendingForkRef = useRef(false);
  const pendingFreshRef = useRef(false);

  const canOpenRightPanelThread =
    !embedded && activeThreadRef !== null && isServerThread && canOperateThread;

  const rightPanelDisabledReason = embedded
    ? gt("Open in the main view to start threads in the side panel.")
    : !canOperateThread
      ? gt("Agent access is required in this environment.")
      : !isServerThread
        ? gt("Save or start the thread before branching from it.")
        : null;

  const onCopy = useStableCallback(async (captured: CapturedBlockCitation) => {
    const copied = await writeTextToClipboard(captured.copyText);
    if (!copied) {
      onError(m(msg("Could not copy block to clipboard.")));
    }
    return copied;
  });

  const onReply = useStableCallback((captured: CapturedBlockCitation) => {
    onReplyCitation?.(captured.citation, captured.sourceAnchor);
  });

  const onFork = useStableCallback(async (captured: CapturedBlockCitation) => {
    if (!canOpenRightPanelThread || !activeThreadRef || pendingForkRef.current) {
      return false;
    }
    const runId = captured.target.runId ?? resolveLatestStableForkRunId(runs);
    if (runId === null) {
      onError(m(msg("Could not find a completed run to fork from.")));
      return false;
    }
    pendingForkRef.current = true;
    const targetThreadId = newThreadId();
    const targetThreadRef = scopeThreadRef(environmentId, targetThreadId);
    const result = await forkThreadFromRun({
      environmentId,
      input: {
        sourceThreadId: captured.target.sourceThreadId,
        targetThreadId,
        runId,
        title: `${activeThreadTitle?.trim() || "Thread"} fork`,
      },
    }).finally(() => {
      pendingForkRef.current = false;
    });

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        onError(thrownErrorMessage(error, m) ?? m(msg("Could not fork thread.")));
      }
      return false;
    }

    const ready = await waitForThreadShell(targetThreadRef);
    if (!ready) {
      onError(
        m(
          msg(
            "The fork was created, but its thread data did not reach this client. Reconnect and try opening it from the sidebar.",
          ),
        ),
      );
      return false;
    }

    useComposerDraftStore
      .getState()
      .setPrompt(targetThreadRef, formatAssistantCitationForComposer(captured.citation));
    useRightPanelStore.getState().openThread(activeThreadRef, targetThreadId);
    return true;
  });

  const onFreshThread = useStableCallback(async (captured: CapturedBlockCitation) => {
    if (
      !canOpenRightPanelThread ||
      !activeThreadRef ||
      !scratchAvailable ||
      pendingFreshRef.current
    ) {
      return false;
    }
    const settings = readSettings();
    const modelSelection = settings.modelSelection ?? fallbackModelSelection;
    if (modelSelection === undefined) {
      onError(m(msg("Select a model before starting a fresh thread.")));
      return false;
    }

    pendingFreshRef.current = true;
    const scratchResult = await openScratchProject({ environmentId, input: {} });
    if (scratchResult._tag === "Failure") {
      pendingFreshRef.current = false;
      if (!isAtomCommandInterrupted(scratchResult)) {
        const error = squashAtomCommandFailure(scratchResult);
        onError(thrownErrorMessage(error, m) ?? m(msg("Could not start without a project.")));
      }
      return false;
    }

    const targetThreadId = newThreadId();
    const targetThreadRef = scopeThreadRef(environmentId, targetThreadId);
    markThreadForUnusedCloseCleanup(targetThreadRef);

    const createResult = await createThread({
      environmentId,
      input: {
        threadId: targetThreadId,
        projectId: scratchResult.value.id,
        title: deriveFreshThreadTitle(captured.citation.text),
        modelSelection,
        runtimeMode: settings.runtimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      },
    }).finally(() => {
      pendingFreshRef.current = false;
    });

    if (createResult._tag === "Failure") {
      clearUnusedThreadCloseCleanup(targetThreadRef);
      if (!isAtomCommandInterrupted(createResult)) {
        const error = squashAtomCommandFailure(createResult);
        onError(thrownErrorMessage(error, m) ?? m(msg("Could not create a fresh thread.")));
      }
      return false;
    }

    const ready = await waitForThreadShell(targetThreadRef);
    if (!ready) {
      clearUnusedThreadCloseCleanup(targetThreadRef);
      onError(m(msg("The fresh thread was created, but its data did not reach this client.")));
      return false;
    }

    const draftStore = useComposerDraftStore.getState();
    draftStore.setModelSelection(targetThreadRef, modelSelection);
    draftStore.setRuntimeMode(targetThreadRef, settings.runtimeMode);
    draftStore.setPrompt(targetThreadRef, formatAssistantCitationForComposer(captured.citation));
    useRightPanelStore.getState().openThread(activeThreadRef, targetThreadId);
    return true;
  });

  const onSideChat = useStableCallback((captured: CapturedBlockCitation) =>
    onOpenSideChat(undefined, {
      initialDraftPrompt: formatAssistantCitationForComposer(captured.citation),
    }),
  );

  const onXResearch = useStableCallback((captured: CapturedBlockCitation) =>
    onOpenSideChat(undefined, {
      ...(grokXResearchModelSelection === null
        ? {}
        : { modelSelectionOverride: grokXResearchModelSelection }),
      titleOverride: "X Research",
      initialDraftPrompt: formatAssistantCitationForComposer(captured.citation),
    }),
  );

  const onVoice = useStableCallback(() => {
    onOpenVoice();
  });

  const fallbackForkRunAvailable = resolveLatestStableForkRunId(runs) !== null;
  const freshDisabledReason =
    rightPanelDisabledReason ??
    (!scratchAvailable ? gt("Starting threads without a project is unavailable here.") : null);

  const availability: BlockHoverActionAvailability = {
    copy: { available: true },
    fork: {
      available: canOpenRightPanelThread,
      fallbackRunAvailable: fallbackForkRunAvailable,
      disabledReason:
        rightPanelDisabledReason ??
        (!fallbackForkRunAvailable ? gt("No completed turn is available to fork yet.") : null),
    },
    reply: {
      available: onReplyCitation !== undefined,
    },
    freshThread: {
      available: canOpenRightPanelThread && scratchAvailable,
      disabledReason: freshDisabledReason,
    },
    sideChat: {
      available: sideChatAvailable && sideChatDisabledReason === null,
      disabledReason: sideChatDisabledReason,
    },
    xResearch: {
      available:
        sideChatAvailable &&
        grokXResearchModelSelection !== null &&
        xResearchDisabledReason === null,
      disabledReason: xResearchDisabledReason,
    },
    voice: {
      available: voiceAvailable && voiceDisabledReason === null,
      disabledReason: voiceDisabledReason,
    },
  };

  return {
    availability,
    onCopy,
    onFork,
    onReply,
    onFreshThread,
    onSideChat,
    onXResearch,
    onVoice,
  };
}
