import type {
  OrchestrationV2ConditionWatchWake,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BellRingIcon, CheckIcon, Loader2Icon } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { InlineButton } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useClientSettings } from "../../../hooks/useSettings";
import { formatDateTimeTimestamp } from "../../../timestampFormat";
import { conditionWatchSourceLabel } from "../fleet/conditionWatchLabels";
import { WorkLogDetails, WorkLogRow } from "../WorkLog";
import type { TimelineRowSharedState } from "../timelineRowContext";

export interface ConditionWatchWakeRowProps {
  readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "system_notice" }> & {
    readonly conditionWatchWake: OrchestrationV2ConditionWatchWake;
  };
  readonly canOperateThread: boolean;
  readonly onSendAppMessage: TimelineRowSharedState["onSendAppMessage"];
}

function buildConditionWatchFollowUpPrompt(wake: OrchestrationV2ConditionWatchWake): string {
  return [
    `Continue with this new ${wake.source} update detected for condition watch "${wake.condition}":`,
    wake.summary ? `Subject: ${wake.summary}` : "",
    wake.reason ? `Why it matched: ${wake.reason}` : "",
    wake.excerpt ? `Excerpt:\n> ${wake.excerpt.replaceAll("\n", "\n> ")}` : "",
    wake.eta ? `Expected next timing: ${wake.eta}` : "",
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}

/**
 * Displays the triggering fleet signal notice when a Browne condition watch wakes a snoozed thread.
 */
export function ConditionWatchWakeRow({
  item,
  canOperateThread,
  onSendAppMessage,
}: ConditionWatchWakeRowProps) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [expanded, setExpanded] = useState(true);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const wake = item.conditionWatchWake;
  const sourceLabel = conditionWatchSourceLabel(wake.source, gt);
  const occurredLabel = wake.occurredAt
    ? formatDateTimeTimestamp(wake.occurredAt, timestampFormat)
    : null;
  const preview = wake.reason || wake.summary || wake.excerpt;
  const canContinue = canOperateThread && onSendAppMessage !== undefined;

  const handleContinue = () => {
    if (!canContinue || sending || sent) return;
    setSending(true);
    setSendError(null);
    void onSendAppMessage(buildConditionWatchFollowUpPrompt(wake))
      .then(() => {
        setSent(true);
      })
      .catch((cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause);
        setSendError(message);
        toastManager.add({
          type: "error",
          title: gt("Could not send update"),
          description: message,
        });
      })
      .finally(() => {
        setSending(false);
      });
  };

  return (
    <WorkLogRow
      data-testid="condition-watch-wake-row"
      data-v2-item-type={item.type}
      onClick={() => setExpanded((prev) => !prev)}
      toggle={{
        role: "button",
        tabIndex: 0,
        "aria-label": `${sourceLabel}: ${preview}`,
        "aria-expanded": expanded,
        onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
          if (
            event.target === event.currentTarget &&
            (event.key === "Enter" || event.key === " ")
          ) {
            event.preventDefault();
            setExpanded((prev) => !prev);
          }
        },
      }}
      icon={<BellRingIcon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
      label={
        <div className="min-w-0 flex-1 overflow-hidden">
          <p className="flex min-w-0 w-full items-baseline gap-1.5 text-sm leading-relaxed">
            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-2xs font-medium text-primary">
              {gt("External update")}
            </span>
            <span className="shrink-0 font-medium text-foreground/85">{sourceLabel}</span>
            {occurredLabel ? (
              <span className="shrink-0 text-xs text-muted-foreground">· {occurredLabel}</span>
            ) : null}
            {preview ? (
              <span className="min-w-0 truncate text-muted-foreground">· {preview}</span>
            ) : null}
          </p>
        </div>
      }
      trailing={
        canContinue ? (
          <InlineButton
            disabled={sending || sent}
            onClick={(event) => {
              event.stopPropagation();
              handleContinue();
            }}
          >
            {sending ? (
              <Loader2Icon className="size-3 animate-spin" aria-hidden="true" />
            ) : sent ? (
              <CheckIcon className="size-3" aria-hidden="true" />
            ) : null}
            {sent ? gt("Sent") : gt("Continue with this update")}
          </InlineButton>
        ) : undefined
      }
    >
      {expanded ? (
        <WorkLogDetails kind="text">
          <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            <div>{gt("Watching: {condition}", { condition: wake.condition })}</div>
            {wake.summary || wake.excerpt || wake.reason ? (
              <div className="flex flex-col gap-1 rounded border border-primary/25 bg-primary/5 px-2.5 py-1.5 text-foreground">
                {wake.summary ? <div className="font-medium">{wake.summary}</div> : null}
                {wake.excerpt ? (
                  <div className="whitespace-pre-wrap text-xs text-foreground/90">
                    {wake.excerpt}
                  </div>
                ) : null}
                {wake.reason && wake.reason !== wake.excerpt ? (
                  <div className="text-3xs text-muted-foreground italic">{wake.reason}</div>
                ) : null}
              </div>
            ) : null}
            {wake.eta ? <div>{gt("Next timing: {eta}", { eta: wake.eta })}</div> : null}
            {wake.heldCount > 0 ? (
              <div>
                {gt(
                  "{count, plural, =1 {1 earlier update held} other {{count} earlier updates held}}",
                  { count: wake.heldCount },
                )}
              </div>
            ) : null}
            {sendError ? <div className="text-destructive">{sendError}</div> : null}
          </div>
        </WorkLogDetails>
      ) : null}
    </WorkLogRow>
  );
}
