import type { OrchestrationV2SideChatOutcome, OrchestrationV2TurnItem } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { AlertCircleIcon, AlertTriangleIcon, CheckCircle2Icon, Loader2Icon } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { InlineButton } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { WorkLogDetails, WorkLogRow } from "../WorkLog";
import type { TimelineRowSharedState } from "../timelineRowContext";

export interface SideChatOutcomeRowProps {
  readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "system_notice" }> & {
    readonly sideChatOutcome: OrchestrationV2SideChatOutcome;
  };
  readonly onOpenThread: TimelineRowSharedState["onOpenThread"];
}

function summarizeOutcomeMessage(message: string): string {
  const firstLine = message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine ?? message.trim();
}

function SideChatStatusIcon({
  status,
}: {
  readonly status: OrchestrationV2SideChatOutcome["status"];
}) {
  switch (status) {
    case "running":
      return (
        <Loader2Icon
          className="size-3.5 shrink-0 animate-spin text-muted-foreground"
          aria-hidden="true"
        />
      );
    case "completed":
      return <CheckCircle2Icon className="size-3.5 shrink-0 text-success" aria-hidden="true" />;
    case "failed":
      return <AlertCircleIcon className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />;
    case "interrupted":
    case "cancelled":
      return <AlertTriangleIcon className="size-3.5 shrink-0 text-warning" aria-hidden="true" />;
  }
}

/**
 * Displays live and terminal outcomes for background side chats launched from the parent thread.
 */
export function SideChatOutcomeRow({ item, onOpenThread }: SideChatOutcomeRowProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const outcome = item.sideChatOutcome;
  const isRunning = outcome.status === "running";
  const hasDetails = !isRunning && item.message.trim().length > 0;
  const preview = isRunning ? gt("Running in background…") : summarizeOutcomeMessage(item.message);

  const toggleProps = hasDetails
    ? {
        role: "button" as const,
        tabIndex: 0 as const,
        "aria-label": preview ? `${outcome.actionLabel}: ${preview}` : outcome.actionLabel,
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
      }
    : undefined;

  return (
    <WorkLogRow
      data-testid="side-chat-outcome-row"
      data-side-chat-status={outcome.status}
      data-v2-item-type={item.type}
      onClick={hasDetails ? () => setExpanded((prev) => !prev) : undefined}
      toggle={toggleProps}
      icon={<SideChatStatusIcon status={outcome.status} />}
      label={
        <div className="min-w-0 flex-1 overflow-hidden">
          <p className="flex min-w-0 w-full items-baseline gap-1.5 text-sm leading-relaxed">
            <span
              className={cn(
                "shrink-0 font-medium",
                outcome.status === "failed"
                  ? "text-destructive"
                  : outcome.status === "interrupted" || outcome.status === "cancelled"
                    ? "text-warning"
                    : "text-foreground/85",
              )}
            >
              {outcome.actionLabel}
            </span>
            {preview ? (
              <span className="min-w-0 truncate text-muted-foreground">· {preview}</span>
            ) : null}
          </p>
        </div>
      }
      trailing={
        <InlineButton
          onClick={(event) => {
            event.stopPropagation();
            onOpenThread(outcome.sideChatThreadId, undefined, "primary");
          }}
        >
          {gt("Open side chat")}
        </InlineButton>
      }
    >
      {expanded && hasDetails ? (
        <WorkLogDetails kind="text">
          <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
            {item.message}
          </p>
        </WorkLogDetails>
      ) : null}
    </WorkLogRow>
  );
}
