import { useNavigate } from "@tanstack/react-router";
import { msg, useGT } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AssistantCitation,
  EnvironmentId,
  ModelSelection,
  OrchestrationV2Run,
  RunId,
  ScopedProjectRef,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useRef } from "react";
import { formatAssistantCitationForComposer } from "~/composer-logic";
import { useComposerDraftStore } from "~/composerDraftStore";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import type { NewThreadHandler } from "~/hooks/useHandleNewThread";
import { useStableCallback } from "~/hooks/useStableCallback";
import { m } from "~/i18n/messages";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { newThreadId } from "~/lib/utils";
import { waitForThreadShell } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import type { SideChatMessage, SideChatOpenOptions } from "../useSideChat";
import type { CapturedBlockCitation } from "./blockTargeting";
export interface BlockInlineActionInput {
  readonly label: string;
  readonly prompt?: string | undefined;
  readonly captured?: CapturedBlockCitation | null | undefined;
}

export interface BlockHoverActionState {
  readonly available: boolean;
  readonly disabledReason?: string | null;
}

export interface BlockHoverActionAvailability {
  readonly copy: BlockHoverActionState;
  readonly fork: BlockHoverActionState & { readonly fallbackRunAvailable?: boolean };
  readonly reply: BlockHoverActionState;
  readonly runInBackground: BlockHoverActionState;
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
  readonly onRunInBackground: (captured: CapturedBlockCitation) => Promise<boolean>;
  readonly onRunInlineAction: (action: BlockInlineActionInput) => Promise<boolean>;
  readonly onFreshThread: (captured: CapturedBlockCitation) => Promise<boolean>;
  readonly onSideChat: (captured: CapturedBlockCitation) => Promise<boolean>;
  readonly onXResearch: (captured: CapturedBlockCitation) => Promise<boolean>;
  readonly onVoice: () => void;
}

export interface UseBlockActionsInput {
  readonly environmentId: EnvironmentId;
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeThreadTitle: string | null;
  readonly isServerThread: boolean;
  readonly canOperateThread: boolean;
  readonly embedded: boolean;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly sideChatAvailable: boolean;
  readonly sideChatDisabledReason: string | null;
  readonly grokXResearchModelSelection: ModelSelection | null;
  readonly xResearchDisabledReason: string | null;
  readonly voiceAvailable: boolean;
  readonly voiceDisabledReason: string | null;
  readonly onReplyCitation:
    | ((citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean | void)
    | undefined;
  readonly onCreateFreshThread: NewThreadHandler;
  readonly onOpenSideChat: (
    message?: SideChatMessage,
    options?: SideChatOpenOptions,
  ) => Promise<boolean>;
  readonly onOpenVoice: () => void;
  readonly onError: (message: string) => void;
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

function deriveActionTitle(text: string, fallback = "Background action"): string {
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const cleaned = firstLine.replace(/^#+\s*/, "").trim();
  const base = cleaned || fallback;
  if (base.length <= 60) return base;
  const end = 59;
  const last = base.charCodeAt(end - 1);
  return `${base.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end)}…`;
}

function hasMeaningfulCitationText(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

export function useBlockActions(input: UseBlockActionsInput): BlockHoverActions {
  const {
    environmentId,
    activeThreadRef,
    activeProjectRef,
    activeThreadTitle,
    isServerThread,
    canOperateThread,
    embedded,
    runs,
    sideChatAvailable,
    sideChatDisabledReason,
    grokXResearchModelSelection,
    xResearchDisabledReason,
    voiceAvailable,
    voiceDisabledReason,
    onReplyCitation,
    onCreateFreshThread,
    onOpenSideChat,
    onOpenVoice,
    onError,
  } = input;

  const gt = useGT();
  const navigate = useNavigate();
  const forkThreadFromRun = useAtomCommand(threadEnvironment.forkFromRun, {
    reportFailure: false,
  });

  const pendingForkRef = useRef(false);
  const pendingFreshRef = useRef(false);

  const canForkThread = !embedded && activeThreadRef !== null && isServerThread && canOperateThread;

  const canCreateFreshThread = activeProjectRef !== null && isServerThread && canOperateThread;

  const forkBaseDisabledReason = embedded
    ? gt("Open in the main view to fork this thread.")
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
    if (!canForkThread || !activeThreadRef || pendingForkRef.current) {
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
    const navResult = await settlePromise(() =>
      navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(targetThreadRef),
      }),
    );
    if (navResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(navResult)) {
        const error = squashAtomCommandFailure(navResult);
        onError(thrownErrorMessage(error, m) ?? m(msg("Could not fork thread.")));
      }
      return false;
    }
    return true;
  });

  const onFreshThread = useStableCallback(async (captured: CapturedBlockCitation) => {
    if (!canCreateFreshThread || activeProjectRef === null || pendingFreshRef.current) {
      return false;
    }
    pendingFreshRef.current = true;
    const result = await settlePromise(() =>
      onCreateFreshThread(activeProjectRef, {
        prompt: formatAssistantCitationForComposer(captured.citation),
      }),
    ).finally(() => {
      pendingFreshRef.current = false;
    });

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        onError(thrownErrorMessage(error, m) ?? m(msg("Could not create a fresh thread.")));
      }
      return false;
    }
    return result.value !== null;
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

  const onRunInBackground = useStableCallback(async (captured: CapturedBlockCitation) => {
    if (!sideChatAvailable || sideChatDisabledReason !== null) {
      return false;
    }
    const titleSeed = deriveActionTitle(captured.copyText);
    const citationText = formatAssistantCitationForComposer(captured.citation);
    const text = `${citationText}\n\nCarry out the action proposed in this block and report the outcome concisely.`;
    const started = await onOpenSideChat(
      { text, attachments: [], titleSeed },
      { openPanel: false, reportOutcomeToParent: true, titleOverride: titleSeed },
    );
    if (started) {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: gt("Started in background"),
          description: titleSeed,
        }),
      );
    }
    return started;
  });

  const onRunInlineAction = useStableCallback(async (action: BlockInlineActionInput) => {
    if (!sideChatAvailable || sideChatDisabledReason !== null) {
      return false;
    }
    const label = action.label.trim() || "Background action";
    const titleOverride = deriveActionTitle(label);
    const trimmedPrompt = action.prompt?.trim();
    const instruction =
      trimmedPrompt ||
      `Carry out "${label}" based on the context above and report the outcome concisely.`;
    const text =
      action.captured && hasMeaningfulCitationText(action.captured.citation.text)
        ? `${formatAssistantCitationForComposer(action.captured.citation)}\n\n${instruction}`
        : instruction;
    const started = await onOpenSideChat(
      { text, attachments: [], titleSeed: titleOverride },
      { openPanel: false, reportOutcomeToParent: true, titleOverride },
    );
    if (started) {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: gt("Started in background"),
          description: titleOverride,
        }),
      );
    }
    return started;
  });

  const fallbackForkRunAvailable = resolveLatestStableForkRunId(runs) !== null;
  const freshDisabledReason = !canOperateThread
    ? gt("Agent access is required in this environment.")
    : !isServerThread || activeProjectRef === null
      ? gt("Save or start the thread before branching from it.")
      : null;

  const availability: BlockHoverActionAvailability = {
    copy: { available: true },
    fork: {
      available: canForkThread,
      fallbackRunAvailable: fallbackForkRunAvailable,
      disabledReason:
        forkBaseDisabledReason ??
        (!fallbackForkRunAvailable ? gt("No completed turn is available to fork yet.") : null),
    },
    reply: {
      available: onReplyCitation !== undefined,
    },
    runInBackground: {
      available: sideChatAvailable && sideChatDisabledReason === null,
      disabledReason: sideChatDisabledReason,
    },
    freshThread: {
      available: canCreateFreshThread,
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
    onRunInBackground,
    onRunInlineAction,
    onFreshThread,
    onSideChat,
    onXResearch,
    onVoice,
  };
}
