import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  normalizeProjectTag,
  normalizeProjectTags,
} from "@t3tools/client-runtime/state/project-tags";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, type ThreadId, ThreadTag } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { PlusIcon, TagIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useKnownThreadAndProjectTags } from "~/hooks/useProjectTags";
import { m } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { useUiStateStore } from "~/uiStateStore";
import { AngledThreadTagStack } from "../sidebar/AngledThreadTagStack";
import { ProjectTagInlineEditor } from "../sidebar/ProjectTagInlineEditor";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

interface ScratchThreadTagsControlProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly draftId: DraftId | null;
  readonly isServerThread: boolean;
  readonly tags: readonly string[];
  readonly canEdit: boolean;
  readonly variant: "hero" | "header";
  readonly targetLabel?: string;
  readonly showEmptyTrigger?: boolean;
}

const decodeThreadTag = Schema.decodeUnknownOption(ThreadTag);

/** Displays and edits project-like tags directly next to "No project" in hero & header. */
export function ScratchThreadTagsControl(props: ScratchThreadTagsControlProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { allKnownTags } = useKnownThreadAndProjectTags();
  const setThreadTag = useOrchestrationCommand(threadEnvironment.setTag, {
    reportFailure: false,
  });
  const isHeader = props.variant === "header";
  const activeTagFilter = useUiStateStore((state) =>
    isHeader && props.tags.length > 0 ? state.sidebarThreadTagFilter : null,
  );

  const handleAddTag = (rawTag: string) => {
    const normalized = normalizeProjectTag(rawTag);
    if (!normalized || !props.canEdit) return;
    const canonical =
      allKnownTags.find((candidate) => candidate.toLowerCase() === normalized.toLowerCase()) ??
      normalized;
    if (props.tags.some((tag) => tag.toLowerCase() === canonical.toLowerCase())) {
      return;
    }
    if (!props.isServerThread && props.draftId !== null) {
      useComposerDraftStore.getState().setDraftThreadContext(props.draftId, {
        tags: normalizeProjectTags([...props.tags, canonical]),
      });
      return;
    }
    if (!props.isServerThread || props.threadId === null) return;
    const threadId = props.threadId;
    const encodedTag = decodeThreadTag(canonical);
    if (Option.isNone(encodedTag)) return;
    void setThreadTag({
      environmentId: props.environmentId,
      input: { threadId, tag: encodedTag.value, tagged: true },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Tags"),
            description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
          }),
        );
      }
    });
  };

  const handleRemoveTag = (tag: string) => {
    if (!props.canEdit) return;
    const targetLower = tag.toLowerCase();
    if (!props.isServerThread && props.draftId !== null) {
      useComposerDraftStore.getState().setDraftThreadContext(props.draftId, {
        tags: props.tags.filter((candidate) => candidate.toLowerCase() !== targetLower),
      });
      return;
    }
    if (!props.isServerThread || props.threadId === null) return;
    const threadId = props.threadId;
    const matchingTags = props.tags
      .filter((candidate) => candidate.toLowerCase() === targetLower)
      .flatMap((storedTag) => {
        const decoded = decodeThreadTag(storedTag);
        return Option.isSome(decoded) ? [decoded.value] : [];
      });
    if (matchingTags.length === 0) return;
    void Promise.all(
      matchingTags.map((storedTag) =>
        setThreadTag({
          environmentId: props.environmentId,
          input: { threadId, tag: storedTag, tagged: false },
        }),
      ),
    ).then((results) => {
      const failure = results.find(
        (result) => result._tag === "Failure" && !isAtomCommandInterrupted(result),
      );
      if (failure && failure._tag === "Failure") {
        const error = squashAtomCommandFailure(failure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Tags"),
            description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
          }),
        );
      }
    });
  };

  const showTrigger = props.canEdit && (props.tags.length > 0 || props.showEmptyTrigger !== false);
  if (props.tags.length === 0 && !showTrigger) {
    return null;
  }

  const targetLabel = props.targetLabel ?? gt("No project");
  const pillClassName =
    "inline-flex max-w-full items-center gap-1 rounded-md border border-border/80 bg-secondary/80 px-2 py-0.5 text-xs font-medium text-secondary-foreground";
  const triggerAriaLabel =
    props.tags.length > 0 ? gt("Edit tags for {project}", { project: targetLabel }) : gt("Add tag");

  return (
    <span
      data-scratch-thread-tags={props.variant}
      className={cn(
        "pointer-events-auto inline-flex items-center gap-1",
        isHeader
          ? "min-w-0 max-w-full shrink-0 flex-nowrap gap-1.5 overflow-visible [-webkit-app-region:no-drag]"
          : "flex-wrap",
      )}
    >
      {isHeader ? (
        <AngledThreadTagStack
          tags={props.tags}
          variant="header"
          activeFilterTag={activeTagFilter}
          onTagClick={(tag) => useUiStateStore.getState().toggleSidebarThreadTagFilter(tag)}
          onRemoveTag={props.canEdit ? handleRemoveTag : undefined}
        />
      ) : (
        props.tags.map((tag) => (
          <span key={tag} className={pillClassName}>
            <TagIcon className="size-2.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="max-w-32 truncate">{tag}</span>
            {props.canEdit ? (
              <button
                type="button"
                aria-label={gt("Remove tag {tag}", { tag })}
                onClick={(event) => {
                  event.stopPropagation();
                  handleRemoveTag(tag);
                }}
                className="inline-flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <XIcon className="size-2.5" aria-hidden />
              </button>
            ) : null}
          </span>
        ))
      )}
      {showTrigger ? (
        <Popover open={open} onOpenChange={setOpen}>
          <Tooltip disabled={open}>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      data-scratch-tag-trigger={props.variant}
                      aria-label={triggerAriaLabel}
                      onClick={(event) => event.stopPropagation()}
                      className={cn(
                        "inline-flex cursor-pointer items-center transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        isHeader
                          ? "h-5 shrink-0 gap-0.5 rounded border border-dashed border-border/50 bg-transparent px-1.5 text-2xs font-normal leading-none text-muted-foreground/60 hover:border-border hover:bg-secondary/50 hover:text-foreground [-webkit-app-region:no-drag]"
                          : cn(
                              "h-5 gap-1 rounded-md border border-dashed border-border/80 bg-background/60 text-2xs text-muted-foreground hover:border-ring hover:text-foreground",
                              props.tags.length > 0 ? "px-1.5" : "px-2",
                            ),
                      )}
                    />
                  }
                />
              }
            >
              {isHeader ? (
                <>
                  <PlusIcon className="size-2.5 shrink-0" aria-hidden />
                  <span>{gt("tag")}</span>
                </>
              ) : props.tags.length > 0 ? (
                <PlusIcon className="size-3" aria-hidden />
              ) : (
                <>
                  <TagIcon className="size-3" aria-hidden />
                  <span>{gt("Add tag")}</span>
                </>
              )}
            </TooltipTrigger>
            <TooltipPopup side={isHeader ? "bottom" : "top"}>{triggerAriaLabel}</TooltipPopup>
          </Tooltip>
          <PopoverPopup
            align={isHeader ? "start" : "center"}
            side="bottom"
            padding="none"
            className="w-64 overflow-hidden"
          >
            <div className="[&>div]:border-b-0">
              <ProjectTagInlineEditor
                compact
                autoFocus
                projectName={targetLabel}
                tags={props.tags}
                suggestedExistingTags={allKnownTags}
                onAddTag={handleAddTag}
                onRemoveTag={handleRemoveTag}
                onDone={() => setOpen(false)}
              />
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
    </span>
  );
}
