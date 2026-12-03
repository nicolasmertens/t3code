import { T, useGT, useMessages } from "gt-react";
import { searchMatchHintLabel } from "@t3tools/shared/paletteSearchCopy";
import {
  findSearchTokenRanges,
  splitSearchText,
  type SearchMatchHint,
  type SearchRange,
} from "@t3tools/shared/paletteSearch";

/** `text` with each range highlighted in semibold foreground. */
export function HighlightedSearchText(props: {
  text: string;
  ranges: ReadonlyArray<SearchRange>;
  highlightMark?: boolean;
}) {
  if (props.ranges.length === 0) return props.text;
  const markClassName = props.highlightMark
    ? "search-match-highlight font-semibold"
    : "bg-transparent font-semibold text-foreground";
  return splitSearchText(props.text, props.ranges).map((part) =>
    part.highlighted ? (
      <mark className={markClassName} key={part.start}>
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}

/** Why a row matched when its title does not show it: the field and its match. */
export function SearchMatchHintLine(props: { hint: SearchMatchHint }) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <span className="truncate text-xs text-muted-foreground/85">
      <span className="text-muted-foreground/70">
        {gt("{label}:", { label: searchMatchHintLabel(props.hint.field, messages) })}
      </span>{" "}
      <HighlightedSearchText text={props.hint.text} ranges={props.hint.ranges} />
    </span>
  );
}

export function ThreadSearchMatchExcerpt(props: {
  match: {
    readonly source: "user" | "assistant";
    readonly snippet: string;
    readonly query: string;
    readonly hits?: number;
  };
  multiline?: boolean;
  highlightMark?: boolean;
}) {
  const isUser = props.match.source === "user";
  const hits = props.match.hits;
  return (
    <span
      className={
        props.multiline
          ? "line-clamp-2 break-words text-xs leading-snug text-muted-foreground/90"
          : "truncate text-xs text-muted-foreground/85"
      }
    >
      <span className={isUser ? "text-info-foreground" : "text-success-foreground"}>
        {isUser ? <T>You:</T> : <T>Agent:</T>}
      </span>
      {hits != null && hits > 1 ? (
        <span className="ml-1 text-3xs text-muted-foreground/75 tabular-nums">({hits})</span>
      ) : null}{" "}
      <HighlightedSearchText
        text={props.match.snippet}
        ranges={findSearchTokenRanges(props.match.snippet, props.match.query)}
        {...(props.highlightMark !== undefined ? { highlightMark: props.highlightMark } : {})}
      />
    </span>
  );
}
