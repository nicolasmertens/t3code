import type {
  ConditionWatchObservation,
  ConditionWatchView,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { AlertTriangleIcon, BellRingIcon, EyeIcon, PauseIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../../hooks/useSettings";
import {
  conditionWatchEnvironment,
  refreshConditionWatchQueries,
} from "../../../state/conditionWatch";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../../timestampFormat";
import { ThreadDetailsControl } from "../ThreadDetailsControl";
import { ThreadDetailsSection } from "../ThreadDetailsSection";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "../threadDetailsPanelStyles";
import { FleetStatusPill } from "./FleetSectionChrome";
import { conditionWatchSourceLabel } from "./conditionWatchLabels";

function ObservationRow(props: {
  readonly item: ConditionWatchObservation;
  readonly tone: "fired" | "held";
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const when = props.item.occurredAt
    ? formatDateTimeTimestamp(props.item.occurredAt, timestampFormat)
    : null;
  return (
    <div
      className={
        props.tone === "fired"
          ? "flex flex-col gap-0.5 rounded border border-primary/40 bg-primary/5 px-1.5 py-1"
          : "flex flex-col gap-0.5 rounded bg-muted/40 px-1.5 py-1"
      }
    >
      <div className="flex min-w-0 items-center gap-1 text-3xs text-muted-foreground">
        <span className="shrink-0 font-medium">
          {conditionWatchSourceLabel(props.item.source, gt)}
        </span>
        {when ? <span className="truncate">· {when}</span> : null}
      </div>
      <div className="line-clamp-2 text-2xs text-foreground">{props.item.excerpt}</div>
      {props.item.reason ? (
        <div className="text-3xs text-muted-foreground italic">{props.item.reason}</div>
      ) : null}
    </div>
  );
}

function statusLabel(watch: ConditionWatchView, gt: ReturnType<typeof useGT>) {
  switch (watch.status) {
    case "active":
      return gt("Watching");
    case "pending_wake":
      return gt("Match found, waking thread…");
    case "fired":
      return gt("Woke the thread");
    case "expired":
      return gt("Max wait reached");
    case "cancelled":
      return gt("Stopped", { $context: "condition watch status" });
  }
}

/** Browne: the thread's condition watch, what it held back and what woke it. */
export function ConditionWatchSection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [showAllHeld, setShowAllHeld] = useState(false);
  const query = useEnvironmentQuery(
    conditionWatchEnvironment.get({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
  );
  const cancel = useAtomCommand(conditionWatchEnvironment.cancel, {
    label: "condition-watch:cancel",
  });

  const error = query.data?.error ?? null;
  const watch = query.data?.watch ?? null;

  if (watch === null && error) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-condition-watch-heading"
        title={gt("Condition watch")}
        separated
        actions={
          <ThreadDetailsControl
            part="meta"
            size="xs"
            variant="ghost"
            onClick={() => refreshConditionWatchQueries(props.environmentId, props.threadId)}
          >
            {gt("Retry")}
          </ThreadDetailsControl>
        }
      >
        <div className="flex flex-col gap-1.5 px-2 pb-1">
          <FleetStatusPill status="degraded" label={gt("Unavailable")} />
          <div className="flex items-start gap-1.5 rounded bg-warning-surface px-1.5 py-1 text-3xs text-warning-foreground">
            <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span>{error}</span>
          </div>
        </div>
      </ThreadDetailsSection>
    );
  }

  if (watch === null) return null;

  const canCancel = watch.status === "active" || watch.status === "pending_wake";
  const failedCandidates = watch.failedCandidates ?? [];
  const held = showAllHeld ? watch.held : watch.held.slice(-3);

  return (
    <ThreadDetailsSection
      headingId="thread-details-condition-watch-heading"
      title={gt("Condition watch")}
      separated
      actions={
        canCancel ? (
          <ThreadDetailsControl
            size="icon-xs"
            variant="ghost"
            part="icon"
            aria-label={gt("Stop condition watch")}
            onClick={() =>
              void cancel({
                environmentId: props.environmentId,
                input: { threadId: props.threadId },
              }).then(() => refreshConditionWatchQueries(props.environmentId, props.threadId))
            }
          >
            <XIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
          </ThreadDetailsControl>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-1.5 px-2 pb-1">
        <div className="flex items-center gap-1.5">
          <FleetStatusPill
            status={
              watch.status === "active" || watch.status === "fired"
                ? "ok"
                : watch.status === "pending_wake"
                  ? "limited"
                  : "unknown"
            }
            label={statusLabel(watch, gt)}
          />
          <span className="truncate text-3xs text-muted-foreground">
            {watch.judge === "frontier" ? gt("Frontier judge") : gt("Standard judge")}
          </span>
        </div>
        <div className="flex items-start gap-1.5 text-2xs text-foreground">
          <EyeIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0">{watch.condition}</span>
        </div>
        {watch.status === "active" ? (
          <div className="text-3xs text-muted-foreground">
            {gt("Wakes by {time} at the latest.", {
              time: formatDateTimeTimestamp(watch.maxWaitUntil, timestampFormat),
            })}
          </div>
        ) : null}
        {watch.lastCheckedAt ? (
          <div className="text-3xs text-muted-foreground">
            {gt("Last checked {time}", {
              time: formatDateTimeTimestamp(watch.lastCheckedAt, timestampFormat),
            })}
          </div>
        ) : null}
        {watch.lastError ? (
          <div className="flex items-start gap-1.5 rounded bg-warning-surface px-1.5 py-1 text-3xs text-warning-foreground">
            <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span>{watch.lastError}</span>
          </div>
        ) : null}
        {failedCandidates.length > 0 ? (
          <div className="flex flex-col gap-1 rounded bg-warning-surface px-1.5 py-1 text-3xs text-warning-foreground">
            <div className="flex items-center gap-1 font-medium">
              <AlertTriangleIcon className="size-3 shrink-0" aria-hidden />
              <span>
                {gt(
                  "{count, plural, =1 {1 update could not be evaluated} other {{count} updates could not be evaluated}}",
                  { count: failedCandidates.length },
                )}
              </span>
            </div>
            {failedCandidates.map((candidate) => (
              <div
                key={candidate.signalId}
                className="flex flex-col gap-0.5 border-t border-border/30 pt-1"
              >
                <div className="flex items-center gap-1 font-medium">
                  <span>{conditionWatchSourceLabel(candidate.source, gt)}</span>
                  {candidate.occurredAt ? (
                    <span className="truncate opacity-80">
                      · {formatDateTimeTimestamp(candidate.occurredAt, timestampFormat)}
                    </span>
                  ) : null}
                </div>
                <div className="line-clamp-2 text-2xs text-foreground">
                  {candidate.summary || candidate.excerpt}
                </div>
                <div className="opacity-85">{candidate.error}</div>
              </div>
            ))}
          </div>
        ) : null}
        {watch.fired ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1 text-3xs font-medium text-foreground">
              <BellRingIcon className="size-3" aria-hidden />
              {gt("What woke it")}
            </div>
            <ObservationRow item={watch.fired} tone="fired" />
          </div>
        ) : null}
        {watch.held.length > 0 ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-1 text-3xs text-muted-foreground">
              <span className="flex items-center gap-1">
                <PauseIcon className="size-3" aria-hidden />
                {gt("{count, plural, =1 {1 update held} other {{count} updates held}}", {
                  count: watch.held.length,
                })}
              </span>
              {watch.held.length > 3 ? (
                <button
                  type="button"
                  className="cursor-pointer hover:text-foreground"
                  onClick={() => setShowAllHeld((open) => !open)}
                >
                  {showAllHeld ? gt("Show less") : gt("Show all")}
                </button>
              ) : null}
            </div>
            {held.map((item) => (
              <ObservationRow key={item.signalId} item={item} tone="held" />
            ))}
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
