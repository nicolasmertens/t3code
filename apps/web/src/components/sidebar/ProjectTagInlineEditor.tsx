import { normalizeProjectTag } from "@t3tools/client-runtime/state/project-tags";
import { useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";

export function ProjectTagInlineEditor(props: {
  readonly projectName: string;
  readonly tags: readonly string[];
  readonly suggestedExistingTags: readonly string[];
  readonly onAddTag: (rawTag: string) => void;
  readonly onRemoveTag: (tag: string) => void;
  readonly compact?: boolean;
  readonly onDone?: () => void;
  readonly autoFocus?: boolean;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const currentLower = new Set(props.tags.map((tag) => tag.toLowerCase()));
  const normalizedDraft = normalizeProjectTag(draft);
  const draftLower = (normalizedDraft ?? "").toLowerCase();
  const quickAssignTags = props.suggestedExistingTags
    .filter(
      (tag) =>
        !currentLower.has(tag.toLowerCase()) &&
        (draftLower.length === 0 || tag.toLowerCase().includes(draftLower)),
    )
    .slice(0, 8);

  const commitDraft = () => {
    if (!normalizedDraft) return;
    props.onAddTag(normalizedDraft);
    setDraft("");
  };

  return (
    <div
      className={
        props.compact
          ? "flex flex-col gap-2 border-b border-border/70 px-3 py-2.5"
          : "flex flex-col gap-2"
      }
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      {props.compact ? (
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {gt("Tags for {project}", { project: props.projectName })}
          </span>
          {props.onDone ? (
            <Button
              size="micro"
              variant="ghost-muted"
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                props.onDone?.();
              }}
            >
              {gt("Done")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {props.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {props.tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-secondary px-1.5 py-0.5 text-xs text-secondary-foreground"
            >
              <span className="truncate">{tag}</span>
              <button
                type="button"
                aria-label={gt("Remove tag {tag}", { tag })}
                className="inline-flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onRemoveTag(tag);
                }}
              >
                <XIcon className="size-2.5" aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <span className="text-xs text-muted-foreground">{gt("No tags yet.")}</span>
      )}

      {quickAssignTags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {quickAssignTags.map((tag) => (
            <button
              key={tag}
              type="button"
              className="inline-flex cursor-pointer items-center gap-0.5 rounded-md border border-dashed border-border bg-background/60 px-1.5 py-0.5 text-2xs text-muted-foreground hover:border-ring hover:text-foreground"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                props.onAddTag(tag);
                setDraft("");
              }}
            >
              <PlusIcon className="size-2.5" aria-hidden />
              <span>{tag}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="flex items-center gap-1.5">
        <Input
          size="compact"
          nativeInput
          autoFocus={props.autoFocus}
          className={props.compact ? "min-w-0 flex-1" : "min-w-0 flex-1 sm:max-w-52"}
          value={draft}
          placeholder={gt("Add tag...")}
          aria-label={gt("Add tag")}
          onPointerDown={(event) => event.stopPropagation()}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              commitDraft();
              return;
            }
            if (event.key === "Escape" && props.onDone) {
              event.preventDefault();
              props.onDone();
            }
          }}
        />
        <Button
          size="compact"
          variant="outline"
          type="button"
          disabled={!normalizedDraft}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            commitDraft();
          }}
        >
          {gt("Add")}
        </Button>
      </div>
    </div>
  );
}
