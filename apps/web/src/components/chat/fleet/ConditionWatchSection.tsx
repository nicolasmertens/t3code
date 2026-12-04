import type {
  ConditionWatchObservation,
  ConditionWatchView,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { AlertTriangleIcon, BellRingIcon, BotIcon, EyeIcon, PauseIcon, XIcon } from "lucide-react";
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

const SOURCE_LABELS: Record<string, string> = {
  email: "Email",
  whatsapp: "WhatsApp",
  imessage: "iMessage",
  call: "Call",
  "call-digest": "Call",
  recording: "Recording",
  calendar_event: "Calendar",
  "apple-note": "Note",
  contact: "Contact",
  "x-bookmark": "X",
  bank_tx: "Bank",
};

function ObservationRow(props: {
  readonly item: ConditionWatchObservation;
  readonly tone: "fired" | "held";
}) {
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
          {SOURCE_LABELS[props.item.source] ?? props.item.source}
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
  const watch = query.data?.watch ?? null;
  if (watch === null) return null;

  const held = showAllHeld ? watch.held : watch.held.slice(-3);
  return (
    <ThreadDetailsSection
      headingId="thread-details-condition-watch-heading"
      title={gt("Condition watch")}
      separated
      actions={
        watch.status === "active" ? (
          <ThreadDetailsControl
            size="icon-xs"
            variant="ghost"
            part="icon"
            aria-label={gt("Stop condition watch")}
            onClick={() =>
              void cancel({
                environmentId: props.environmentId,
                input: { threadId: props.threadId },
              }).then(() => {
                void query.refresh();
                refreshConditionWatchQueries(props.environmentId, props.threadId);
              })
            }
          >
            <XIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
          </ThreadDetailsControl>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-1.5 px-2 pb-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <FleetStatusPill
            status={watch.status === "active" || watch.status === "fired" ? "ok" : "unknown"}
            label={statusLabel(watch, gt)}
          />
          {watch.action === "run_agent" ? (
            <span className="inline-flex items-center gap-1 rounded border border-border bg-muted/40 px-1.5 py-0.5 text-3xs font-medium text-foreground">
              <BotIcon className="size-2.5" aria-hidden />
              {gt("Autopilot")}
            </span>
          ) : null}
          <span className="truncate text-3xs text-muted-foreground">
            {watch.judge === "frontier"
              ? gt("Judged by a frontier model (finance)")
              : gt("Judged by Sonnet")}
          </span>
        </div>
        <div className="flex items-start gap-1.5 text-2xs text-foreground">
          <EyeIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0">{watch.condition}</span>
        </div>
        {watch.action === "run_agent" ? (
          <div className="flex flex-col gap-1 rounded bg-muted/35 px-1.5 py-1 text-3xs text-muted-foreground">
            {watch.onMatchPrompt ? (
              <div>
                <span className="font-medium text-foreground">{gt("When matched")}: </span>
                <span className="line-clamp-2">{watch.onMatchPrompt}</span>
              </div>
            ) : null}
            {watch.onTimeoutPrompt ? (
              <div>
                <span className="font-medium text-foreground">{gt("If expired")}: </span>
                <span className="line-clamp-2">{watch.onTimeoutPrompt}</span>
              </div>
            ) : null}
            <div>
              {watch.wakeOnCompletion ? gt("Wakes you when done") : gt("Settles quietly when done")}
            </div>
          </div>
        ) : null}
        {watch.status === "active" ? (
          <div className="text-3xs text-muted-foreground">
            {gt("Wakes by {time} at the latest.", {
              time: formatDateTimeTimestamp(watch.maxWaitUntil, timestampFormat),
            })}
          </div>
        ) : null}
        {watch.lastError ? (
          <div className="flex items-start gap-1.5 rounded bg-warning-surface px-1.5 py-1 text-3xs text-warning-foreground">
            <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span>{watch.lastError}</span>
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
