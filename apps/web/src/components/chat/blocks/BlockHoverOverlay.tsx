import type { MessageId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  AudioLinesIcon,
  CheckIcon,
  CopyIcon,
  GitForkIcon,
  MessagesSquareIcon,
  ReplyIcon,
  SearchIcon,
  SquarePenIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  LAUNCHER_SHORTCUT_BLOCKING_LAYERS,
  surfaceShortcutTargetsTypingContext,
} from "~/components/RightPanelTabs";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useChatCanvas } from "../ChatCanvasContext";
import {
  type BlockOverlayPlacement,
  captureBlockCitation,
  computeBlockOverlayPlacement,
  resolveCompletedBlockTarget,
  type ResolveBlockMessageMeta,
  type ResolvedBlockTarget,
} from "./blockTargeting";
import type { BlockHoverActions } from "./useBlockActions";

const COPY_SUCCESS_RESET_MS = 1200;

interface HoveredBlockState {
  readonly target: ResolvedBlockTarget;
  readonly placement: BlockOverlayPlacement;
}

export interface BlockHoverOverlayProps {
  readonly viewport: HTMLElement | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly actions: BlockHoverActions | undefined;
  readonly getMessageMeta?: ResolveBlockMessageMeta;
}

function hasNonCollapsedSelectionInViewport(viewport: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return false;
  }
  const anchorNode = selection.anchorNode;
  const focusNode = selection.focusNode;
  return (
    (anchorNode !== null && viewport.contains(anchorNode)) ||
    (focusNode !== null && viewport.contains(focusNode))
  );
}

function resolveRightObstacleLeft(
  viewport: HTMLElement,
  anchorRect: DOMRect,
  visibleTop: number,
  visibleBottom: number,
): number | null {
  const canvasRoot = viewport.closest<HTMLElement>("[data-chat-canvas]");
  if (!canvasRoot) return null;

  let nearestLeft: number | null = null;
  const detailsPanel = canvasRoot.querySelector<HTMLElement>(
    '[data-thread-details-panel="inline"]',
  );
  if (detailsPanel) {
    const detailsRect = detailsPanel.getBoundingClientRect();
    if (detailsRect.width > 0) {
      nearestLeft = detailsRect.left;
    }
  }

  const miniPlayer = canvasRoot.querySelector<HTMLElement>("[data-preview-mini-player]");
  if (miniPlayer) {
    const miniRect = miniPlayer.getBoundingClientRect();
    const bandTop = Math.max(visibleTop, anchorRect.top - 8);
    const bandBottom = Math.min(visibleBottom, anchorRect.top + 56);
    if (
      miniRect.width > 0 &&
      miniRect.height > 0 &&
      miniRect.left >= anchorRect.right - 8 &&
      bandBottom > bandTop &&
      miniRect.bottom > bandTop &&
      miniRect.top < bandBottom
    ) {
      nearestLeft = nearestLeft === null ? miniRect.left : Math.min(nearestLeft, miniRect.left);
    }
  }

  return nearestLeft;
}

function measureOverlayPlacement(
  viewport: HTMLElement,
  target: ResolvedBlockTarget,
): BlockOverlayPlacement | null {
  if (!viewport.contains(target.block) || !viewport.contains(target.anchorElement)) {
    return null;
  }
  if (target.markdownRoot.hasAttribute("data-streaming")) {
    return null;
  }
  const viewportRect = viewport.getBoundingClientRect();
  const scrollNode = viewport.querySelector<HTMLElement>(".messages-timeline-scroll");
  const scrollRect = scrollNode?.getBoundingClientRect() ?? null;
  const visibleRect =
    scrollNode && scrollRect
      ? {
          left: scrollRect.left,
          top: scrollRect.top,
          right: scrollRect.left + scrollNode.clientWidth,
          bottom: scrollRect.top + scrollNode.clientHeight,
        }
      : viewportRect;

  const anchorRect = target.anchorElement.getBoundingClientRect();
  const visTop = Math.max(viewportRect.top, visibleRect.top);
  const visBottom = Math.min(viewportRect.bottom, visibleRect.bottom);
  const rightObstacleLeft = resolveRightObstacleLeft(viewport, anchorRect, visTop, visBottom);
  const rawRootFontSize = Number.parseFloat(
    window.getComputedStyle(viewport.ownerDocument.documentElement).fontSize,
  );
  const rootFontSizePx =
    Number.isFinite(rawRootFontSize) && rawRootFontSize > 0 ? rawRootFontSize : 16;

  return computeBlockOverlayPlacement({
    anchorRect,
    viewportRect,
    visibleRect,
    scrollClientRight: visibleRect.right,
    rightObstacleLeft,
    rootFontSizePx,
  });
}

function isPointInOverlayOrBridge(
  clientX: number,
  clientY: number,
  viewport: HTMLElement,
  placement: BlockOverlayPlacement,
): boolean {
  const viewportRect = viewport.getBoundingClientRect();
  const aLeft = viewportRect.left + placement.anchorLeft;
  const aTop = viewportRect.top + placement.anchorTop;
  const aRight = viewportRect.left + placement.anchorRight;
  const aBottom = viewportRect.top + placement.anchorBottom;
  const dLeft = viewportRect.left + placement.left;
  const dTop = viewportRect.top + placement.top;
  const dRight = dLeft + placement.width;
  const dBottom = dTop + placement.height;

  if (
    clientX >= dLeft - 4 &&
    clientX <= dRight + 4 &&
    clientY >= dTop - 4 &&
    clientY <= dBottom + 4
  ) {
    return true;
  }
  if (placement.layout === "under") {
    return (
      clientY >= aBottom - 4 &&
      clientY <= dBottom + 8 &&
      clientX >= Math.min(aLeft, dLeft) - 8 &&
      clientX <= Math.max(aRight, dRight) + 8
    );
  }
  return (
    clientX >= aRight - 4 &&
    clientX <= dRight + 8 &&
    clientY >= Math.min(aTop, dTop) - 8 &&
    clientY <= Math.max(aBottom, dBottom) + 8
  );
}

interface OverlayIconButtonProps {
  readonly testId: string;
  readonly label: string;
  readonly available: boolean;
  readonly tooltipSide: "top" | "bottom";
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}

function OverlayIconButton({
  testId,
  label,
  available,
  tooltipSide,
  onClick,
  children,
}: OverlayIconButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-testid={testId}
            aria-label={label}
            aria-disabled={available ? undefined : "true"}
            onClick={(event) => {
              event.stopPropagation();
              if (!available) return;
              onClick();
            }}
            className={cn(
              "inline-flex size-5 items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground transition-colors focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              available
                ? "cursor-pointer hover:bg-accent hover:text-foreground"
                : "cursor-not-allowed opacity-40",
            )}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side={tooltipSide}>{label}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * Calm, event-delegated block action dock rendered next to completed assistant Markdown blocks.
 * Layout adapts smoothly from 1×8 (right gutter >= 187px at 16px root) to 4+4 (102-186px) to 1×8 below (< 102px).
 */
export function BlockHoverOverlay({
  viewport,
  threadRef,
  actions,
  getMessageMeta,
}: BlockHoverOverlayProps) {
  const gt = useGT();
  const canvas = useChatCanvas();
  const [hovered, setHovered] = useState<HoveredBlockState | null>(null);
  const [copiedBlock, setCopiedBlock] = useState<HTMLElement | null>(null);
  const [startedBlock, setStartedBlock] = useState<HTMLElement | null>(null);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const hoveredRef = useRef<HoveredBlockState | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const startTimerRef = useRef<number | null>(null);
  const remeasureActiveRef = useRef<(() => void) | null>(null);
  const readMessageMeta = useStableCallback((messageId: MessageId) => getMessageMeta?.(messageId));
  const canvasLayoutKey = canvas
    ? `${canvas.container.width}:${canvas.layout.chat.insetEnd}:${canvas.detailsCardPlacement?.x ?? "none"}:${canvas.detailsCardPlacement?.width ?? 0}:${canvas.layout.frame?.x ?? "none"}:${canvas.layout.frame?.y ?? "none"}`
    : "";

  const clearHover = useStableCallback(() => {
    if (hoveredRef.current === null) return;
    hoveredRef.current = null;
    setHovered(null);
  });

  const triggerBlockFeedback = useStableCallback(
    (
      timerRef: React.RefObject<number | null>,
      setBlock: React.Dispatch<React.SetStateAction<HTMLElement | null>>,
      block: HTMLElement,
    ) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      setBlock(block);
      timerRef.current = window.setTimeout(() => {
        setBlock((prev) => (prev === block ? null : prev));
        timerRef.current = null;
      }, COPY_SUCCESS_RESET_MS);
    },
  );

  const handleAction = useStableCallback(
    (
      kind:
        | "copy"
        | "fork"
        | "reply"
        | "runInBackground"
        | "fresh"
        | "sideChat"
        | "xResearch"
        | "voice",
    ) => {
      const current = hoveredRef.current;
      if (!current || !viewport || !actions) return;

      if (kind === "voice") {
        if (actions.availability.voice.available) {
          actions.onVoice();
        }
        return;
      }

      const captured = captureBlockCitation({
        target: current.target,
        viewport,
      });
      if (!captured) return;

      switch (kind) {
        case "copy": {
          void actions.onCopy(captured).then((ok) => {
            if (!ok) return;
            triggerBlockFeedback(copyTimerRef, setCopiedBlock, captured.target.block);
          });
          return;
        }
        case "fork":
          void actions.onFork(captured);
          return;
        case "reply":
          actions.onReply(captured);
          return;
        case "runInBackground": {
          void actions.onRunInBackground(captured).then((ok) => {
            if (!ok) return;
            triggerBlockFeedback(startTimerRef, setStartedBlock, captured.target.block);
          });
          return;
        }
        case "fresh":
          void actions.onFreshThread(captured);
          return;
        case "sideChat":
          void actions.onSideChat(captured);
          return;
        case "xResearch":
          void actions.onXResearch(captured);
          return;
      }
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to viewport hover, scroll, selectionchange, resize, and block shortcuts
  useEffect(() => {
    if (!viewport || !threadRef || !actions) {
      clearHover();
      return;
    }

    let stopAnchorResize: (() => void) | null = null;
    let observedAnchor: HTMLElement | null = null;

    const syncAnchorObserver = (nextAnchor: HTMLElement | null) => {
      if (observedAnchor === nextAnchor) return;
      stopAnchorResize?.();
      stopAnchorResize = null;
      observedAnchor = nextAnchor;
      if (nextAnchor) {
        stopAnchorResize = observeResize(nextAnchor, () => {
          remeasureActive();
        });
      }
    };

    const commitHovered = (nextTarget: ResolvedBlockTarget, placement: BlockOverlayPlacement) => {
      const prev = hoveredRef.current;
      if (
        prev &&
        prev.target.block === nextTarget.block &&
        prev.placement.layout === placement.layout &&
        prev.placement.left === placement.left &&
        prev.placement.top === placement.top &&
        prev.placement.width === placement.width &&
        prev.placement.height === placement.height &&
        prev.placement.anchorRight === placement.anchorRight &&
        prev.placement.anchorBottom === placement.anchorBottom
      ) {
        return;
      }
      const nextState: HoveredBlockState = { target: nextTarget, placement };
      hoveredRef.current = nextState;
      setHovered(nextState);
      syncAnchorObserver(nextTarget.anchorElement);
    };

    const dropHover = () => {
      syncAnchorObserver(null);
      clearHover();
    };

    const remeasureActive = () => {
      const current = hoveredRef.current;
      if (!current) return;
      const meta = readMessageMeta(current.target.messageId);
      if (meta?.streaming === true || hasNonCollapsedSelectionInViewport(viewport)) {
        dropHover();
        return;
      }
      const placement = measureOverlayPlacement(viewport, current.target);
      if (!placement) {
        dropHover();
        return;
      }
      commitHovered(current.target, placement);
    };
    remeasureActiveRef.current = remeasureActive;

    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      if (hasNonCollapsedSelectionInViewport(viewport)) {
        dropHover();
        return;
      }

      const eventNode = event.target as Node | null;
      if (eventNode && overlayRef.current?.contains(eventNode)) {
        return;
      }

      const resolved = resolveCompletedBlockTarget(event.target, viewport, readMessageMeta);
      if (resolved) {
        const placement = measureOverlayPlacement(viewport, resolved);
        if (!placement) {
          dropHover();
          return;
        }
        commitHovered(resolved, placement);
        return;
      }

      const current = hoveredRef.current;
      if (
        current &&
        isPointInOverlayOrBridge(event.clientX, event.clientY, viewport, current.placement)
      ) {
        return;
      }
      dropHover();
    };

    const handlePointerLeave = (event: PointerEvent) => {
      const related = event.relatedTarget as Node | null;
      if (related && (viewport.contains(related) || overlayRef.current?.contains(related))) {
        return;
      }
      dropHover();
    };

    const handleSelectionChange = () => {
      if (hasNonCollapsedSelectionInViewport(viewport)) {
        dropHover();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const current = hoveredRef.current;
      if (!current) return;
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (document.querySelector(LAUNCHER_SHORTCUT_BLOCKING_LAYERS)) return;
      const eventTarget = event.composedPath()[0] ?? event.target;
      if (eventTarget instanceof Element && surfaceShortcutTargetsTypingContext(eventTarget)) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "s" && actions.availability.sideChat.available) {
        event.preventDefault();
        handleAction("sideChat");
      } else if (key === "x" && actions.availability.xResearch.available) {
        event.preventDefault();
        handleAction("xResearch");
      } else if (key === "v" && actions.availability.voice.available) {
        event.preventDefault();
        handleAction("voice");
      }
    };

    const canvasRoot = viewport.closest<HTMLElement>("[data-chat-canvas]");
    const scrollNode = viewport.querySelector<HTMLElement>(".messages-timeline-scroll");
    const stopViewportResize = observeResize(viewport, remeasureActive);
    const stopScrollResize =
      scrollNode && scrollNode !== viewport ? observeResize(scrollNode, remeasureActive) : null;
    const stopCanvasResize =
      canvasRoot && canvasRoot !== viewport ? observeResize(canvasRoot, remeasureActive) : null;

    viewport.addEventListener("pointermove", handlePointerMove);
    viewport.addEventListener("pointerleave", handlePointerLeave);
    viewport.addEventListener("scroll", remeasureActive, { capture: true, passive: true });
    document.addEventListener("selectionchange", handleSelectionChange);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      remeasureActiveRef.current = null;
      stopAnchorResize?.();
      stopViewportResize();
      stopScrollResize?.();
      stopCanvasResize?.();
      viewport.removeEventListener("pointermove", handlePointerMove);
      viewport.removeEventListener("pointerleave", handlePointerLeave);
      viewport.removeEventListener("scroll", remeasureActive, { capture: true });
      document.removeEventListener("selectionchange", handleSelectionChange);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [viewport, threadRef, actions, clearHover, handleAction, readMessageMeta]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remeasures active block placement when inline details panel or preview frame layout changes
  useEffect(() => {
    remeasureActiveRef.current?.();
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- layout key changes without necessarily resizing the viewport
    canvasLayoutKey,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the temporary feedback morph timers on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (startTimerRef.current !== null) {
        window.clearTimeout(startTimerRef.current);
        startTimerRef.current = null;
      }
    };
  }, []);

  if (!viewport || !threadRef || !actions || !hovered) {
    return null;
  }

  const { target, placement } = hovered;
  const isCopied = copiedBlock === target.block;
  const isStarted = startedBlock === target.block;
  const { availability } = actions;

  const forkAvailable =
    availability.fork.available &&
    (target.runId !== null || availability.fork.fallbackRunAvailable !== false);
  const forkLabel = forkAvailable
    ? gt("Fork from turn")
    : (availability.fork.disabledReason ?? gt("Fork from turn"));
  const runInBackgroundLabel = isStarted
    ? gt("Started in background")
    : availability.runInBackground.available
      ? gt("Run in background")
      : (availability.runInBackground.disabledReason ?? gt("Run in background"));
  const freshLabel = availability.freshThread.available
    ? gt("Fresh thread")
    : (availability.freshThread.disabledReason ?? gt("Fresh thread"));
  const sideChatLabel = availability.sideChat.available
    ? gt("Side chat (S)")
    : (availability.sideChat.disabledReason ?? gt("Side chat (S)"));
  const xResearchLabel = availability.xResearch.available
    ? gt("X research (X)")
    : (availability.xResearch.disabledReason ?? gt("X research (X)"));
  const voiceLabel = availability.voice.available
    ? gt("Voice (V)")
    : (availability.voice.disabledReason ?? gt("Voice (V)"));

  const singleRowSide: "top" | "bottom" = placement.layout === "under" ? "bottom" : "top";
  const group1Side: "top" | "bottom" = placement.layout === "medium" ? "top" : singleRowSide;
  const group2Side: "top" | "bottom" = placement.layout === "medium" ? "bottom" : singleRowSide;

  const group1Buttons = (
    <>
      <OverlayIconButton
        testId="block-action-copy"
        label={isCopied ? gt("Copied") : gt("Copy block")}
        available={availability.copy.available}
        tooltipSide={group1Side}
        onClick={() => handleAction("copy")}
      >
        {isCopied ? (
          <CheckIcon className="size-3 text-primary" aria-hidden="true" />
        ) : (
          <CopyIcon className="size-3" aria-hidden="true" />
        )}
      </OverlayIconButton>
      <OverlayIconButton
        testId="block-action-fork"
        label={forkLabel}
        available={forkAvailable}
        tooltipSide={group1Side}
        onClick={() => handleAction("fork")}
      >
        <GitForkIcon className="size-3" aria-hidden="true" />
      </OverlayIconButton>
      <OverlayIconButton
        testId="block-action-reply"
        label={gt("Reply")}
        available={availability.reply.available}
        tooltipSide={group1Side}
        onClick={() => handleAction("reply")}
      >
        <ReplyIcon className="size-3" aria-hidden="true" />
      </OverlayIconButton>
      <OverlayIconButton
        testId="block-action-run-background"
        label={runInBackgroundLabel}
        available={availability.runInBackground.available}
        tooltipSide={group1Side}
        onClick={() => handleAction("runInBackground")}
      >
        {isStarted ? (
          <CheckIcon className="size-3 text-primary" aria-hidden="true" />
        ) : (
          <ZapIcon className="size-3" aria-hidden="true" />
        )}
      </OverlayIconButton>
    </>
  );

  const group2Buttons = (
    <>
      <OverlayIconButton
        testId="block-action-fresh-thread"
        label={freshLabel}
        available={availability.freshThread.available}
        tooltipSide={group2Side}
        onClick={() => handleAction("fresh")}
      >
        <SquarePenIcon className="size-3" aria-hidden="true" />
      </OverlayIconButton>
      <OverlayIconButton
        testId="block-action-side-chat"
        label={sideChatLabel}
        available={availability.sideChat.available}
        tooltipSide={group2Side}
        onClick={() => handleAction("sideChat")}
      >
        <MessagesSquareIcon className="size-3" aria-hidden="true" />
      </OverlayIconButton>
      <OverlayIconButton
        testId="block-action-x-research"
        label={xResearchLabel}
        available={availability.xResearch.available}
        tooltipSide={group2Side}
        onClick={() => handleAction("xResearch")}
      >
        <SearchIcon className="size-3" aria-hidden="true" />
      </OverlayIconButton>
      <OverlayIconButton
        testId="block-action-voice"
        label={voiceLabel}
        available={availability.voice.available}
        tooltipSide={group2Side}
        onClick={() => handleAction("voice")}
      >
        <AudioLinesIcon className="size-3" aria-hidden="true" />
      </OverlayIconButton>
    </>
  );

  return (
    <TooltipProvider delay={150}>
      <div
        ref={overlayRef}
        role="toolbar"
        aria-label={gt("Block actions")}
        data-testid="block-hover-overlay"
        data-layout={placement.layout}
        data-block-tag={target.block.tagName.toLowerCase()}
        onPointerDown={(event) => {
          event.stopPropagation();
        }}
        className={cn(
          "pointer-events-auto absolute z-20 rounded-md border border-border/80 bg-popover/95 p-0.5 shadow-sm backdrop-blur-xs",
          placement.layout === "medium" ? "flex flex-col items-start" : "flex items-center",
        )}
        style={{
          left: placement.left,
          top: placement.top,
        }}
      >
        {placement.layout === "medium" ? (
          <>
            <div className="flex items-center">{group1Buttons}</div>
            <div className="flex items-center">{group2Buttons}</div>
          </>
        ) : (
          <>
            {group1Buttons}
            <span aria-hidden="true" className="mx-0.5 h-3 w-px shrink-0 bg-border/80" />
            {group2Buttons}
          </>
        )}
      </div>
    </TooltipProvider>
  );
}
