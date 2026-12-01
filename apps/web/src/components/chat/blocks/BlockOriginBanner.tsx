import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AssistantCitation, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import {
  assistantCitationLabel,
  collectAssistantCitations,
} from "@t3tools/shared/assistantCitations";
import { useGT } from "gt-react";
import { CornerUpLeftIcon } from "lucide-react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { assistantCitationNavigation } from "~/lib/assistantCitationNavigation";
import { useQuietThreadShell } from "~/state/entities";
import type { ChatMessage } from "~/types";

export interface BlockOriginBannerProps {
  readonly threadRef: ScopedThreadRef | null;
  readonly messages: ReadonlyArray<Pick<ChatMessage, "id" | "role" | "text">>;
}

/**
 * Returns the first citation in the thread's first user message or initial composer draft
 * whose `threadId` points to a different source thread than `threadId`.
 */
function findCrossThreadOriginCitation(params: {
  readonly threadId: ThreadId;
  readonly draftPrompt: string;
  readonly messages: ReadonlyArray<Pick<ChatMessage, "role" | "text">>;
}): AssistantCitation | null {
  const firstUserMessage = params.messages.find((message) => message.role === "user");
  if (firstUserMessage) {
    for (const match of collectAssistantCitations(firstUserMessage.text)) {
      if (match.citation.threadId !== params.threadId) {
        return match.citation;
      }
    }
  }
  for (const match of collectAssistantCitations(params.draftPrompt)) {
    if (match.citation.threadId !== params.threadId) {
      return match.citation;
    }
  }
  return null;
}

/**
 * Compact clickable backlink banner rendered at the top of a thread when its initial draft
 * or first user message cites a different source thread. Clicking navigates to the origin
 * thread and jumps to the cited excerpt.
 */
export function BlockOriginBanner({ threadRef, messages }: BlockOriginBannerProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const draftPrompt = useComposerDraftStore((store) =>
    threadRef ? (store.getComposerDraft(threadRef)?.prompt ?? "") : "",
  );

  const originCitation = threadRef
    ? findCrossThreadOriginCitation({
        threadId: threadRef.threadId,
        draftPrompt,
        messages,
      })
    : null;

  const sourceThread = useQuietThreadShell(
    originCitation ? scopeThreadRef(originCitation.environmentId, originCitation.threadId) : null,
  );

  if (!originCitation) {
    return null;
  }

  const originTitle = sourceThread?.title?.trim() || gt("Origin thread");
  const excerptPreview = assistantCitationLabel(originCitation);

  return (
    <div
      data-testid="block-origin-banner"
      className="flex shrink-0 items-center border-b border-border/60 bg-muted/30 px-3 py-1"
    >
      <button
        type="button"
        onClick={() => {
          void navigate(assistantCitationNavigation(originCitation, sourceThread));
        }}
        className="flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-left text-2xs text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <CornerUpLeftIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="shrink-0 font-medium text-foreground/85">{gt("From")}</span>
        <span className="shrink-0 max-w-64 truncate font-medium text-foreground">
          {originTitle}
        </span>
        <span aria-hidden="true" className="shrink-0 text-border">
          ·
        </span>
        <span className="min-w-0 truncate text-muted-foreground">{excerptPreview}</span>
      </button>
    </div>
  );
}
