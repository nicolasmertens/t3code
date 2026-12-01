import { useGT } from "gt-react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

import { cn } from "~/lib/utils";

export interface AngledThreadTagStackProps {
  readonly tags: readonly string[];
  readonly variant?: "sidebar" | "header" | undefined;
  readonly activeFilterTag?: string | null | undefined;
  readonly onTagClick?:
    | ((tag: string, event: ReactMouseEvent<HTMLButtonElement>) => void)
    | undefined;
  readonly onRemoveTag?: ((tag: string) => void) | undefined;
  readonly className?: string | undefined;
}

const stopPointerPropagation = (event: ReactPointerEvent<HTMLElement>) => {
  event.stopPropagation();
};

export function AngledThreadTagStack(props: AngledThreadTagStackProps) {
  const gt = useGT();
  const variant = props.variant ?? "sidebar";
  const isHeader = variant === "header";
  if (props.tags.length === 0) {
    return null;
  }

  const activeLower = props.activeFilterTag?.trim().toLowerCase() || null;
  const canRemove = isHeader && props.onRemoveTag !== undefined;

  return (
    <span
      data-angled-tag-stack={variant}
      className={cn("angled-tag-stack", isHeader && "is-header", props.className)}
    >
      {props.tags.map((tag) => {
        const isActiveFilter = activeLower !== null && tag.toLowerCase() === activeLower;
        if (canRemove) {
          return (
            <span
              key={tag}
              data-angled-tag={tag}
              data-active-filter={isActiveFilter ? "true" : undefined}
              className={cn("angled-tag-pill is-editable", isActiveFilter && "is-active-filter")}
            >
              <button
                type="button"
                data-angled-tag-button={tag}
                aria-pressed={isActiveFilter}
                onPointerDown={stopPointerPropagation}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onTagClick?.(tag, event);
                }}
                className="angled-tag-pill-main"
              >
                <span className="angled-tag-pill-label">{tag}</span>
              </button>
              <button
                type="button"
                aria-label={gt("Remove tag {tag}", { tag })}
                onPointerDown={stopPointerPropagation}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onRemoveTag?.(tag);
                }}
                className="angled-tag-pill-remove"
              >
                <span aria-hidden>×</span>
              </button>
            </span>
          );
        }

        return (
          <button
            key={tag}
            type="button"
            data-angled-tag={tag}
            data-angled-tag-button={tag}
            data-active-filter={isActiveFilter ? "true" : undefined}
            aria-pressed={isActiveFilter}
            onPointerDown={stopPointerPropagation}
            onClick={(event) => {
              event.stopPropagation();
              props.onTagClick?.(tag, event);
            }}
            className={cn("angled-tag-pill", isActiveFilter && "is-active-filter")}
          >
            <span className="angled-tag-pill-label">{tag}</span>
          </button>
        );
      })}
    </span>
  );
}
