import type { ReactNode } from "react";

/** Settings and tags show only on the highlighted row; the pin keeps the far-right column. */
export function ProjectRowActions(props: {
  readonly tags?: ReactNode;
  readonly settings?: ReactNode;
  readonly pin?: ReactNode;
}) {
  return (
    <span className="ml-auto flex shrink-0 items-center pointer-coarse:gap-1">
      {props.tags || props.settings ? (
        <span className="flex items-center pointer-fine:invisible pointer-fine:in-data-highlighted:visible">
          {props.tags}
          {props.settings}
        </span>
      ) : null}
      {props.pin ?? <span className="size-7 sm:size-6" />}
    </span>
  );
}
