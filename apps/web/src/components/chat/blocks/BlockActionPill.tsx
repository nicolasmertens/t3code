import { useGT } from "gt-react";
import { CheckIcon, Loader2Icon, ZapIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { captureBlockCitation, resolveCompletedBlockTarget } from "./blockTargeting";
import type { BlockInlineActionInput } from "./useBlockActions";

export interface BlockActionPillProps {
  readonly label: string;
  readonly prompt?: string | undefined;
  readonly isStreaming: boolean;
  readonly onRunBlockAction?: ((action: BlockInlineActionInput) => Promise<boolean>) | undefined;
}

/**
 * Inline contextual pill button rendered from `t3-action://run` links in assistant messages.
 * Clicking silently runs the action in a background side chat and reports the outcome back.
 */
export function BlockActionPill({
  label,
  prompt,
  isStreaming,
  onRunBlockAction,
}: BlockActionPillProps) {
  const gt = useGT();
  const [status, setStatus] = useState<"idle" | "starting" | "started">("idle");
  const mountedRef = useRef(true);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- guards async completion callbacks after unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const disabled = isStreaming || !onRunBlockAction || status !== "idle";

  const handleClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (disabled || !onRunBlockAction) return;

    const viewport = event.currentTarget.closest<HTMLElement>("[data-assistant-citation-viewport]");
    const target = viewport ? resolveCompletedBlockTarget(event.currentTarget, viewport) : null;
    const captured = target && viewport ? captureBlockCitation({ target, viewport }) : null;

    setStatus("starting");
    let ok = false;
    try {
      ok = await onRunBlockAction({ label, prompt, captured });
    } catch {
      ok = false;
    }
    if (!mountedRef.current) return;
    setStatus(ok ? "started" : "idle");
  };

  const tooltipLabel =
    status === "started" ? gt("Started in background") : (prompt ?? gt("Run in background"));

  return (
    <SharedTooltipTrigger
      label={tooltipLabel}
      side="top"
      render={
        <button
          type="button"
          data-block-action-button="true"
          data-testid="block-action-pill"
          data-action-status={status}
          disabled={disabled}
          onClick={(event) => {
            void handleClick(event);
          }}
          className={cn(
            "inline-flex items-center gap-1 rounded-full border border-border/80 bg-secondary/70 px-2.5 py-0.5 align-baseline text-xs font-medium text-foreground transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            disabled
              ? "cursor-default opacity-65"
              : "cursor-pointer hover:border-primary/40 hover:bg-secondary",
          )}
        >
          {status === "starting" ? (
            <Loader2Icon
              className="size-3 shrink-0 animate-spin text-muted-foreground"
              aria-hidden="true"
            />
          ) : status === "started" ? (
            <CheckIcon className="size-3 shrink-0 text-primary" aria-hidden="true" />
          ) : (
            <ZapIcon className="size-3 shrink-0 text-primary" aria-hidden="true" />
          )}
          <span>{label}</span>
        </button>
      }
    />
  );
}
