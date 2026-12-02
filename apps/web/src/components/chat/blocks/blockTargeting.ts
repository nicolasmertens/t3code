import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  EnvironmentId,
  MessageId,
  ThreadId,
  type AssistantCitation,
  type RunId,
} from "@t3tools/contracts";
import {
  captureAssistantTextSelection,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { serializeRenderedMarkdownFragment } from "~/markdown-clipboard";

const BLOCK_HOVER_BASE_FONT_SIZE_PX = 16;
const BLOCK_HOVER_GUTTER_GAP_PX = 8;
const BLOCK_HOVER_RIGHT_CLEARANCE_PX = 8;
const BLOCK_HOVER_UNDER_GAP_PX = 4;

interface BlockOverlayMetrics {
  readonly wideWidth: number;
  readonly wideHeight: number;
  readonly mediumWidth: number;
  readonly mediumHeight: number;
  readonly wideGutterMin: number;
  readonly mediumGutterMin: number;
}

function resolveOverlayMetrics(rootFontSizePx?: number): BlockOverlayMetrics {
  const scale =
    typeof rootFontSizePx === "number" && Number.isFinite(rootFontSizePx) && rootFontSizePx > 0
      ? rootFontSizePx / BLOCK_HOVER_BASE_FONT_SIZE_PX
      : 1;
  const wideWidth = Math.ceil(168 * scale + 3);
  const wideHeight = Math.ceil(24 * scale + 2);
  const mediumWidth = Math.ceil(84 * scale + 2);
  const mediumHeight = Math.ceil(44 * scale + 2);
  const gutterAllowance = BLOCK_HOVER_GUTTER_GAP_PX + BLOCK_HOVER_RIGHT_CLEARANCE_PX;
  return {
    wideWidth,
    wideHeight,
    mediumWidth,
    mediumHeight,
    wideGutterMin: wideWidth + gutterAllowance,
    mediumGutterMin: mediumWidth + gutterAllowance,
  };
}

const LEAF_BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6"]);
const CONTAINER_BLOCK_TAGS = new Set(["LI", "BLOCKQUOTE"]);

export interface BlockMessageMeta {
  readonly streaming?: boolean;
  readonly runId?: RunId | null;
  readonly sourceThreadId?: ThreadId | null;
}

export type ResolveBlockMessageMeta = (messageId: MessageId) => BlockMessageMeta | undefined;

export interface ResolvedBlockTarget {
  readonly block: HTMLElement;
  readonly anchorElement: HTMLElement;
  readonly sourceElement: HTMLElement;
  readonly markdownRoot: HTMLElement;
  readonly messageId: MessageId;
  readonly environmentId: EnvironmentId;
  readonly sourceThreadId: ThreadId;
  readonly runId: RunId | null;
}

export interface CapturedBlockCitation {
  readonly target: ResolvedBlockTarget;
  readonly citation: AssistantCitation;
  readonly sourceAnchor: AssistantCitationSourceAnchor;
  readonly copyText: string;
}

export type BlockOverlayLayout = "wide" | "medium" | "under";

export interface BlockRectLike {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface BlockOverlayGeometryInput {
  readonly anchorRect: BlockRectLike;
  readonly viewportRect: BlockRectLike;
  readonly visibleRect?: BlockRectLike;
  readonly scrollClientRight?: number;
  readonly rightObstacleLeft?: number | null;
  readonly rootFontSizePx?: number;
}

export interface BlockOverlayPlacement {
  readonly layout: BlockOverlayLayout;
  readonly gutter: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly anchorLeft: number;
  readonly anchorTop: number;
  readonly anchorRight: number;
  readonly anchorBottom: number;
}

function asElement(target: EventTarget | null): Element | null {
  if (target === null || typeof target !== "object") return null;
  const candidate = target as { nodeType?: unknown; parentElement?: unknown };
  if (candidate.nodeType === 1) {
    return target as Element;
  }
  if (
    candidate.nodeType === 3 &&
    candidate.parentElement &&
    typeof candidate.parentElement === "object"
  ) {
    return candidate.parentElement as Element;
  }
  return null;
}

function isHTMLElementLike(node: Element | null): node is HTMLElement {
  return (
    node !== null &&
    typeof (node as HTMLElement).tagName === "string" &&
    typeof (node as HTMLElement).getBoundingClientRect === "function"
  );
}

/**
 * Resolves a completed assistant Markdown block (`li`, `p`, `blockquote`, `pre`, `h1`-`h6`)
 * inside `[data-assistant-citation-source]` from an event target inside `viewport`.
 * Returns `null` while the message is streaming, outside assistant citation sources,
 * or inside non-content chrome (e.g. code block headers or alert badges).
 */
export function resolveCompletedBlockTarget(
  eventTarget: EventTarget | null,
  viewport: HTMLElement | null,
  getMessageMeta?: ResolveBlockMessageMeta,
): ResolvedBlockTarget | null {
  if (!viewport) return null;
  const startElement = asElement(eventTarget);
  if (!startElement || !viewport.contains(startElement)) return null;

  if (
    startElement.closest(".chat-markdown-codeblock-header") !== null ||
    startElement.closest("[data-markdown-alert-label]") !== null
  ) {
    return null;
  }

  const markdownRoot = startElement.closest<HTMLElement>(".chat-markdown");
  if (!markdownRoot || !viewport.contains(markdownRoot)) return null;

  if (
    markdownRoot.hasAttribute("data-streaming") ||
    startElement.closest("[data-streaming]") !== null
  ) {
    return null;
  }

  const sourceElement = markdownRoot.closest<HTMLElement>("[data-assistant-citation-source]");
  if (!sourceElement || !viewport.contains(sourceElement)) return null;

  const rawMessageId = sourceElement.getAttribute("data-assistant-citation-source");
  if (!rawMessageId) return null;
  const messageId = MessageId.make(rawMessageId);

  const meta = getMessageMeta?.(messageId);
  if (meta?.streaming === true) return null;

  const rawEnvironmentId = sourceElement.getAttribute("data-assistant-citation-environment");
  if (!rawEnvironmentId) return null;

  const rawThreadId = sourceElement.getAttribute("data-assistant-citation-thread");
  const sourceThreadId = meta?.sourceThreadId ?? (rawThreadId ? ThreadId.make(rawThreadId) : null);
  if (!sourceThreadId) return null;

  let innermostPre: HTMLElement | null = null;
  let innermostContainer: HTMLElement | null = null;
  let innermostLeaf: HTMLElement | null = null;

  let current: Element | null = startElement;
  while (current !== null && current !== markdownRoot) {
    if (isHTMLElementLike(current)) {
      const tag = current.tagName.toUpperCase();
      if (tag === "PRE") {
        if (!innermostPre) innermostPre = current;
      } else if (CONTAINER_BLOCK_TAGS.has(tag)) {
        if (!innermostContainer) innermostContainer = current;
      } else if (LEAF_BLOCK_TAGS.has(tag)) {
        if (!innermostLeaf) innermostLeaf = current;
      }
    }
    current = current.parentElement;
  }

  let block = innermostPre ?? innermostContainer ?? innermostLeaf;
  if (!block) {
    const codeWrapper = startElement.closest<HTMLElement>(".chat-markdown-codeblock");
    if (codeWrapper && markdownRoot.contains(codeWrapper)) {
      block = codeWrapper.querySelector<HTMLElement>("pre");
    }
  }
  if (!block) return null;

  if ((block.textContent ?? "").trim().length === 0) {
    return null;
  }

  const anchorElement =
    block.tagName.toUpperCase() === "PRE"
      ? (block.closest<HTMLElement>(".chat-markdown-codeblock") ?? block)
      : block;

  return {
    block,
    anchorElement,
    sourceElement,
    markdownRoot,
    messageId,
    environmentId: EnvironmentId.make(rawEnvironmentId),
    sourceThreadId,
    runId: meta?.runId ?? null,
  };
}

function listItemOrdinal(item: HTMLElement, list: HTMLElement): number {
  const startAttr = list.getAttribute("start");
  const start =
    startAttr !== null && /^-?\d+$/.test(startAttr) ? Number.parseInt(startAttr, 10) : 1;
  let offset = 0;
  let sibling = item.previousElementSibling;
  while (sibling !== null) {
    if (sibling.tagName.toUpperCase() === "LI") {
      offset += 1;
    }
    sibling = sibling.previousElementSibling;
  }
  return start + offset;
}

function stripLeadingWhitespaceMarkers(root: Element): void {
  if (typeof (root as { querySelectorAll?: unknown }).querySelectorAll !== "function") return;
  const markers = root.querySelectorAll("[data-leading-whitespace], [data-block-action-button]");
  for (const marker of markers) {
    marker.remove();
  }
}

/**
 * Extracts clean Markdown / plain text for clipboard copy from a resolved Markdown block,
 * preserving fenced code blocks, list markers, blockquotes, headings, and paragraphs.
 */
export function extractBlockCopyText(block: HTMLElement): string {
  const doc = block.ownerDocument;
  const wrapper = doc.createElement("div");
  const tag = block.tagName.toUpperCase();

  if (tag === "LI") {
    const clonedItem = block.cloneNode(true);
    if (isHTMLElementLike(clonedItem as Element)) {
      stripLeadingWhitespaceMarkers(clonedItem as Element);
    }
    const parentList = block.parentElement;
    const parentTag = parentList?.tagName.toUpperCase();
    if (parentList && (parentTag === "UL" || parentTag === "OL")) {
      const listClone = parentList.cloneNode(false) as HTMLElement;
      if (parentTag === "OL") {
        listClone.setAttribute("start", String(listItemOrdinal(block, parentList)));
      }
      listClone.append(clonedItem);
      wrapper.append(listClone);
    } else {
      wrapper.append(clonedItem);
    }
  } else {
    const cloned = block.cloneNode(true);
    if (isHTMLElementLike(cloned as Element)) {
      stripLeadingWhitespaceMarkers(cloned as Element);
    }
    wrapper.append(cloned);
  }

  const serialized = serializeRenderedMarkdownFragment(wrapper).trim();
  if (serialized.length > 0) {
    return serialized;
  }
  return (block.textContent ?? "").trim();
}

function clampTextLengthWithoutSplittingSurrogate(text: string, offset: number): number {
  if (offset <= 0) return 0;
  if (offset >= text.length) return text.length;
  const prev = text.charCodeAt(offset - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) {
    return offset - 1;
  }
  return offset;
}

const CITATION_EXCLUDED_ELEMENT_SELECTOR =
  "button, input, textarea, select, [role=button], [contenteditable], [hidden], [aria-hidden=true], script, style, template, noscript, svg";

function isExcludedCitationElement(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  return typeof el.matches === "function" && el.matches(CITATION_EXCLUDED_ELEMENT_SELECTOR);
}

function collectTextNodes(root: Node): Text[] {
  const result: Text[] = [];
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || isExcludedCitationElement(current)) continue;
    if (current.nodeType === 3) {
      result.push(current as Text);
      continue;
    }
    const children = current.childNodes;
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i];
      if (child) stack.push(child);
    }
  }
  return result;
}

function selectBlockCitationContents(block: HTMLElement, range: Range): boolean {
  const textNodes = collectTextNodes(block).filter((node) => node.data.length > 0);
  const first = textNodes[0];
  const last = textNodes.at(-1);
  if (!first || !last) {
    return false;
  }
  range.setStart(first, 0);
  range.setEnd(last, last.data.length);
  return true;
}

function clampRangeEndpoint(block: HTMLElement, range: Range, maxCodeUnits: number): void {
  const textNodes = collectTextNodes(block);
  let remaining = Math.max(1, maxCodeUnits);
  let lastValidText: Text | null = null;

  for (const textNode of textNodes) {
    const len = textNode.data.length;
    if (len > 0) {
      lastValidText = textNode;
      if (remaining <= len) {
        const safeOffset = clampTextLengthWithoutSplittingSurrogate(textNode.data, remaining);
        range.setEnd(textNode, Math.max(0, safeOffset));
        return;
      }
      remaining -= len;
    }
  }

  if (lastValidText) {
    range.setEnd(lastValidText, lastValidText.data.length);
  }
}

function makeRangeSelectionAdapter(range: Range): Selection {
  return {
    isCollapsed: range.collapsed,
    rangeCount: 1,
    getRangeAt(index: number) {
      if (index !== 0) {
        throw new RangeError("Selection range index out of bounds");
      }
      return range;
    },
  } as unknown as Selection;
}

/**
 * Builds a DOM `Range` covering `target.block`, feeds `captureAssistantTextSelection`
 * to compute anchored citation offsets within the serialized message, and clamps oversized
 * blocks to `ASSISTANT_CITATION_MAX_TEXT_LENGTH` without splitting surrogate pairs.
 */
export function captureBlockCitation(params: {
  readonly target: ResolvedBlockTarget;
  readonly viewport: HTMLElement;
}): CapturedBlockCitation | null {
  const { target, viewport } = params;
  const doc = target.block.ownerDocument;
  const range = doc.createRange();
  if (!selectBlockCitationContents(target.block, range)) {
    return null;
  }

  const selectionAdapter = makeRangeSelectionAdapter(range);
  let captured = captureAssistantTextSelection(viewport, selectionAdapter);
  if (!captured) {
    return null;
  }

  if (captured.selector.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
    let budget = ASSISTANT_CITATION_MAX_TEXT_LENGTH;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (!selectBlockCitationContents(target.block, range)) {
        return null;
      }
      clampRangeEndpoint(target.block, range, budget);
      captured = captureAssistantTextSelection(viewport, selectionAdapter);
      if (!captured) return null;
      if (captured.selector.text.length <= ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
        break;
      }
      budget = Math.max(
        1,
        budget - (captured.selector.text.length - ASSISTANT_CITATION_MAX_TEXT_LENGTH),
      );
    }
    if (!captured || captured.selector.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
      return null;
    }
  }

  const citation: AssistantCitation = {
    version: 1,
    environmentId: target.environmentId,
    threadId: target.sourceThreadId,
    messageId: target.messageId,
    text: captured.selector.text,
    start: captured.selector.start,
    end: captured.selector.end,
    prefix: captured.selector.prefix,
    suffix: captured.selector.suffix,
  };

  return {
    target,
    citation,
    sourceAnchor: {
      source: captured.source,
      range: captured.range,
      viewport,
    },
    copyText: extractBlockCopyText(target.block),
  };
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Computes wide (1×7 right gutter), medium (3+4 right gutter), or under (below block)
 * placement inside the visible viewport, respecting right-side canvas obstacles and root font scale.
 */
export function computeBlockOverlayPlacement(
  input: BlockOverlayGeometryInput,
): BlockOverlayPlacement | null {
  const {
    anchorRect,
    viewportRect,
    visibleRect,
    scrollClientRight,
    rightObstacleLeft,
    rootFontSizePx,
  } = input;
  const metrics = resolveOverlayMetrics(rootFontSizePx);
  const visible = visibleRect ?? viewportRect;
  const visTop = Math.max(viewportRect.top, visible.top);
  const visBottom = Math.min(viewportRect.bottom, visible.bottom);
  const visLeft = Math.max(viewportRect.left, visible.left);

  if (anchorRect.bottom <= visTop + 4 || anchorRect.top >= visBottom - 4) {
    return null;
  }

  let rightBound = Math.min(
    viewportRect.right,
    visible.right,
    scrollClientRight ?? viewportRect.right,
  );
  if (
    typeof rightObstacleLeft === "number" &&
    Number.isFinite(rightObstacleLeft) &&
    rightObstacleLeft > visLeft
  ) {
    rightBound = Math.min(rightBound, rightObstacleLeft);
  }
  const gutter = Math.max(0, rightBound - anchorRect.right);

  let layout: BlockOverlayLayout;
  let width: number;
  let height: number;
  let absLeft: number;
  let absTop: number;

  if (gutter >= metrics.wideGutterMin) {
    layout = "wide";
    width = metrics.wideWidth;
    height = metrics.wideHeight;
    absLeft = anchorRect.right + BLOCK_HOVER_GUTTER_GAP_PX;
    absTop = clampNumber(anchorRect.top, visTop + 4, Math.max(visTop + 4, visBottom - height - 4));
  } else if (gutter >= metrics.mediumGutterMin) {
    layout = "medium";
    width = metrics.mediumWidth;
    height = metrics.mediumHeight;
    absLeft = anchorRect.right + BLOCK_HOVER_GUTTER_GAP_PX;
    absTop = clampNumber(anchorRect.top, visTop + 4, Math.max(visTop + 4, visBottom - height - 4));
  } else {
    layout = "under";
    width = metrics.wideWidth;
    height = metrics.wideHeight;
    absLeft = clampNumber(
      anchorRect.left,
      visLeft + 8,
      Math.max(visLeft + 8, rightBound - width - 8),
    );
    absTop = Math.min(
      anchorRect.bottom + BLOCK_HOVER_UNDER_GAP_PX,
      Math.max(visTop + 4, visBottom - height - 4),
    );
  }

  return {
    layout,
    gutter,
    left: absLeft - viewportRect.left,
    top: absTop - viewportRect.top,
    width,
    height,
    anchorLeft: anchorRect.left - viewportRect.left,
    anchorTop: anchorRect.top - viewportRect.top,
    anchorRight: anchorRect.right - viewportRect.left,
    anchorBottom: anchorRect.bottom - viewportRect.top,
  };
}
