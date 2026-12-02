import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import {
  parseAssistantCitationHref,
  formatAssistantCitationHref,
} from "@t3tools/shared/assistantCitations";
import {
  captureBlockCitation,
  computeBlockOverlayPlacement,
  extractBlockCopyText,
  resolveCompletedBlockTarget,
} from "./blockTargeting";

const BLOCK_TEST_NODE = { ELEMENT_NODE: 1, TEXT_NODE: 3 };

class FakeDomNode {
  parentElement: FakeDomNode | null = null;
  childNodes: FakeDomNode[] = [];
  readonly attributes: Record<string, string> = {};

  constructor(
    readonly tagName: string,
    readonly data = "",
    attrs: Record<string, string> = {},
  ) {
    Object.assign(this.attributes, attrs);
  }

  get nodeType(): number {
    return this.tagName === "#text" ? 3 : 1;
  }

  get nodeName(): string {
    return this.tagName;
  }

  get length(): number {
    return this.data.length;
  }

  get firstChild(): FakeDomNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): FakeDomNode | null {
    return this.childNodes.at(-1) ?? null;
  }

  get previousSibling(): FakeDomNode | null {
    const siblings = this.parentElement?.childNodes;
    return siblings?.[siblings.indexOf(this) - 1] ?? null;
  }

  get nextSibling(): FakeDomNode | null {
    const siblings = this.parentElement?.childNodes;
    return siblings?.[siblings.indexOf(this) + 1] ?? null;
  }

  get previousElementSibling(): FakeDomNode | null {
    const siblings = this.parentElement?.childNodes;
    if (!siblings) return null;
    for (let i = siblings.indexOf(this) - 1; i >= 0; i -= 1) {
      const sibling = siblings[i];
      if (sibling && sibling.nodeType === 1) return sibling;
    }
    return null;
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.data;
    return this.childNodes.map((child) => child.textContent).join("");
  }

  get children(): FakeDomNode[] {
    return this.childNodes.filter((child) => child.nodeType === 1);
  }

  get className(): string {
    return this.attributes.class ?? "";
  }

  get localName(): string {
    return this.tagName.toLowerCase();
  }

  get classList() {
    const classes = () => new Set(this.className.split(/\s+/).filter(Boolean));
    return {
      contains: (name: string) => classes().has(name),
    };
  }

  get ownerDocument() {
    return {
      defaultView: {
        getComputedStyle: () => ({ userSelect: "auto" }),
      },
      createElement: (tag: string) => new FakeDomNode(tag.toUpperCase()),
      createRange: () => new FakeDomRange(),
    };
  }

  append(...children: FakeDomNode[]): this {
    for (const child of children) {
      child.parentElement = this;
      this.childNodes.push(child);
    }
    return this;
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.childNodes.indexOf(this);
    if (idx >= 0) {
      this.parentElement.childNodes.splice(idx, 1);
    }
    this.parentElement = null;
  }

  cloneNode(deep = false): FakeDomNode {
    const copy = new FakeDomNode(this.tagName, this.data, { ...this.attributes });
    if (deep) {
      for (const child of this.childNodes) {
        copy.append(child.cloneNode(true));
      }
    }
    return copy;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  hasAttribute(name: string): boolean {
    return name in this.attributes;
  }

  contains(target: FakeDomNode | null): boolean {
    let cur: FakeDomNode | null = target;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matches(selector: string): boolean {
    const parts = selector.split(",").map((part) => part.trim());
    return this.nodeType === 1 && parts.some((part) => this.matchesSelector(part));
  }

  matchesSelector(selector: string): boolean {
    if (selector.startsWith(".")) {
      const cls = selector.slice(1);
      return this.className.split(/\s+/).includes(cls);
    }
    if (selector.startsWith("[") && selector.endsWith("]")) {
      const inner = selector.slice(1, -1);
      const eqIdx = inner.indexOf("=");
      if (eqIdx === -1) return this.hasAttribute(inner);
      const attr = inner.slice(0, eqIdx);
      const val = inner.slice(eqIdx + 1).replace(/^"|"$/g, "");
      return this.getAttribute(attr) === val;
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  closest(selector: string): FakeDomNode | null {
    const parts = selector.split(",").map((part) => part.trim());
    let cur: FakeDomNode | null = this;
    while (cur !== null) {
      if (cur.nodeType === 1 && parts.some((part) => cur?.matchesSelector(part))) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  querySelector(selector: string): FakeDomNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeDomNode[] {
    const parts = selector.split(",").map((part) => part.trim());
    const hits: FakeDomNode[] = [];
    const walk = (node: FakeDomNode) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (parts.some((part) => child.matchesSelector(part))) {
            hits.push(child);
          }
          walk(child);
        }
      }
    };
    walk(this);
    return hits;
  }

  getBoundingClientRect() {
    return { left: 100, top: 100, right: 600, bottom: 140, width: 500, height: 40 };
  }
}

class FakeDomRange {
  startContainer: FakeDomNode = new FakeDomNode("#text", "");
  startOffset = 0;
  endContainer: FakeDomNode = new FakeDomNode("#text", "");
  endOffset = 0;

  get collapsed(): boolean {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }

  get commonAncestorContainer(): FakeDomNode {
    const ancestors = new Set<FakeDomNode>();
    let cur: FakeDomNode | null = this.startContainer;
    while (cur !== null) {
      ancestors.add(cur);
      cur = cur.parentElement;
    }
    cur = this.endContainer;
    while (cur !== null) {
      if (ancestors.has(cur)) return cur;
      cur = cur.parentElement;
    }
    return this.startContainer;
  }

  selectNodeContents(node: FakeDomNode): void {
    this.startContainer = node;
    this.startOffset = 0;
    this.endContainer = node;
    this.endOffset = node.childNodes.length;
  }

  setStart(node: FakeDomNode, offset: number): void {
    this.startContainer = node;
    this.startOffset = offset;
  }

  setEnd(node: FakeDomNode, offset: number): void {
    this.endContainer = node;
    this.endOffset = offset;
  }

  cloneRange(): FakeDomRange {
    const copy = new FakeDomRange();
    copy.startContainer = this.startContainer;
    copy.startOffset = this.startOffset;
    copy.endContainer = this.endContainer;
    copy.endOffset = this.endOffset;
    return copy;
  }

  private boundaryIndex(container: FakeDomNode, offset: number): number[] {
    const path: number[] = [];
    let current: FakeDomNode | null = container;
    let currentOffset = offset;
    while (current?.parentElement) {
      path.unshift(currentOffset);
      currentOffset = current.parentElement.childNodes.indexOf(current);
      current = current.parentElement;
    }
    path.unshift(currentOffset);
    return path;
  }

  private comparePoints(a: number[], b: number[]): number {
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
      const av = a[i] ?? 0;
      const bv = b[i] ?? 0;
      if (av !== bv) return av - bv;
    }
    return a.length - b.length;
  }

  private collectRangeText(): string {
    const startPoint = this.boundaryIndex(this.startContainer, this.startOffset);
    const endPoint = this.boundaryIndex(this.endContainer, this.endOffset);
    let out = "";
    const visit = (node: FakeDomNode) => {
      if (node.nodeType === 3) {
        const len = node.data.length;
        const textStart = node === this.startContainer ? this.startOffset : 0;
        const textEnd = node === this.endContainer ? this.endOffset : len;
        const nodeStart = this.boundaryIndex(node, 0);
        const nodeEnd = this.boundaryIndex(node, len);
        if (
          this.comparePoints(nodeEnd, startPoint) > 0 &&
          this.comparePoints(nodeStart, endPoint) < 0
        ) {
          const from = node === this.startContainer ? textStart : 0;
          const to = node === this.endContainer ? textEnd : len;
          out += node.data.slice(from, to);
        }
        return;
      }
      for (const child of node.childNodes) {
        visit(child);
      }
    };
    const root =
      this.startContainer.closest("[data-assistant-citation-source]") ?? this.startContainer;
    visit(root);
    return out;
  }

  toString(): string {
    return this.collectRangeText();
  }

  intersectsNode(node?: FakeDomNode): boolean {
    if (!node) return false;
    const parent = node.parentElement;
    if (!parent) return true;
    const index = parent.childNodes.indexOf(node);
    const nodeStart = this.boundaryIndex(parent, index);
    const nodeEnd = this.boundaryIndex(parent, index + 1);
    const startPoint = this.boundaryIndex(this.startContainer, this.startOffset);
    const endPoint = this.boundaryIndex(this.endContainer, this.endOffset);
    return (
      this.comparePoints(nodeStart, endPoint) < 0 && this.comparePoints(nodeEnd, startPoint) > 0
    );
  }
}

function el(tag: string, attrs: Record<string, string>, ...children: FakeDomNode[]): FakeDomNode {
  return new FakeDomNode(tag.toUpperCase(), "", attrs).append(...children);
}

function text(value: string): FakeDomNode {
  return new FakeDomNode("#text", value);
}

function buildSourceContainer(
  markdownChildren: FakeDomNode[],
  options: {
    streaming?: boolean;
    messageId?: string;
    threadId?: string;
    environmentId?: string;
  } = {},
) {
  const markdownAttrs: Record<string, string> = { class: "chat-markdown" };
  if (options.streaming) {
    markdownAttrs["data-streaming"] = "";
  }
  const markdown = el("div", markdownAttrs, ...markdownChildren);
  const source = el(
    "div",
    {
      "data-assistant-citation-source": options.messageId ?? "msg-1",
      "data-assistant-citation-environment": options.environmentId ?? "env-1",
      "data-assistant-citation-thread": options.threadId ?? "thread-1",
    },
    markdown,
  );
  const viewport = el("div", { "data-assistant-citation-viewport": "true" }, source);
  return { viewport, source, markdown };
}

describe("blockTargeting", () => {
  beforeEach(() => {
    vi.stubGlobal("Node", BLOCK_TEST_NODE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("resolves p, h2, blockquote, loose li, nested li, and codeblock pre, while disabling during streaming and outside assistant sources", () => {
    const pText = text("Intro paragraph");
    const p = el("p", {}, pText);
    const hText = text("Section Heading");
    const h2 = el("h2", {}, hText);
    const quoteText = text("Quoted insight");
    const quote = el("blockquote", {}, el("p", {}, quoteText));
    const nestedLiText = text("Nested bullet");
    const nestedLi = el("li", {}, el("p", {}, nestedLiText));
    const outerLiText = text("Outer bullet");
    const outerLi = el("li", {}, el("p", {}, outerLiText), el("ul", {}, nestedLi));
    const list = el("ul", {}, outerLi);
    const codeText = text("const answer = 42;");
    const pre = el("pre", {}, el("code", {}, codeText));
    const headerBtn = el("button", {}, text("Copy"));
    const codeBlock = el(
      "div",
      { class: "chat-markdown-codeblock" },
      el("div", { class: "chat-markdown-codeblock-header" }, el("span", {}, text("ts")), headerBtn),
      el("div", { class: "chat-markdown-shiki" }, pre),
    );
    const alertLabel = el("p", { "data-markdown-alert-label": "note" }, text("Note"));

    const { viewport } = buildSourceContainer([h2, p, quote, list, codeBlock, alertLabel]);
    const userMsg = el(
      "div",
      {},
      el("div", { class: "chat-markdown" }, el("p", {}, text("User prompt"))),
    );
    viewport.append(userMsg);

    const runId = RunId.make("run-exact-1");
    const getMeta = () => ({ streaming: false, runId });

    expect(
      resolveCompletedBlockTarget(
        hText as unknown as EventTarget,
        viewport as unknown as HTMLElement,
        getMeta,
      )?.block,
    ).toBe(h2);
    expect(
      resolveCompletedBlockTarget(
        pText as unknown as EventTarget,
        viewport as unknown as HTMLElement,
        getMeta,
      )?.block,
    ).toBe(p);
    expect(
      resolveCompletedBlockTarget(
        quoteText as unknown as EventTarget,
        viewport as unknown as HTMLElement,
        getMeta,
      )?.block,
    ).toBe(quote);
    expect(
      resolveCompletedBlockTarget(
        outerLiText as unknown as EventTarget,
        viewport as unknown as HTMLElement,
        getMeta,
      )?.block,
    ).toBe(outerLi);
    expect(
      resolveCompletedBlockTarget(
        nestedLiText as unknown as EventTarget,
        viewport as unknown as HTMLElement,
        getMeta,
      )?.block,
    ).toBe(nestedLi);

    const preTarget = resolveCompletedBlockTarget(
      codeText as unknown as EventTarget,
      viewport as unknown as HTMLElement,
      getMeta,
    );
    expect(preTarget?.block).toBe(pre);
    expect(preTarget?.anchorElement).toBe(codeBlock);
    expect(preTarget?.runId).toBe(runId);

    // Non-content headers/badges/user messages must not match
    expect(
      resolveCompletedBlockTarget(
        headerBtn as unknown as EventTarget,
        viewport as unknown as HTMLElement,
        getMeta,
      ),
    ).toBeNull();
    expect(
      resolveCompletedBlockTarget(
        alertLabel as unknown as EventTarget,
        viewport as unknown as HTMLElement,
        getMeta,
      ),
    ).toBeNull();
    expect(
      resolveCompletedBlockTarget(
        userMsg.querySelector("p") as unknown as EventTarget,
        viewport as unknown as HTMLElement,
        getMeta,
      ),
    ).toBeNull();

    // Disabled while streaming (DOM attribute or row metadata)
    expect(
      resolveCompletedBlockTarget(
        pText as unknown as EventTarget,
        viewport as unknown as HTMLElement,
        () => ({
          streaming: true,
        }),
      ),
    ).toBeNull();

    const streamingDom = buildSourceContainer([el("p", {}, text("Streaming"))], {
      streaming: true,
    });
    expect(
      resolveCompletedBlockTarget(
        streamingDom.markdown.querySelector("p") as unknown as EventTarget,
        streamingDom.viewport as unknown as HTMLElement,
      ),
    ).toBeNull();
  });

  it("extracts clean Markdown for code blocks, numbered list items, blockquotes, headings, and paragraphs", () => {
    const ulItem = el("li", {}, el("p", {}, text("Bullet item")));
    el("ul", {}, ulItem);
    const olItem = el("li", {}, el("p", {}, text("Third item")));
    el("ol", { start: "1" }, el("li", {}, text("One")), el("li", {}, text("Two")), olItem);
    const quote = el("blockquote", {}, el("p", {}, text("Keep lines\nclean")));
    const heading = el("h2", {}, text("Architecture"));
    const pre = el("pre", {}, el("code", {}, text("const x = 1;")));
    el(
      "div",
      { class: "chat-markdown-codeblock" },
      el("div", { class: "chat-markdown-codeblock-header" }, el("span", {}, text("ts"))),
      el("div", { class: "chat-markdown-shiki" }, pre),
    );

    expect(extractBlockCopyText(ulItem as unknown as HTMLElement)).toBe("- Bullet item");
    expect(extractBlockCopyText(olItem as unknown as HTMLElement)).toBe("3. Third item");
    expect(extractBlockCopyText(quote as unknown as HTMLElement)).toBe("> Keep lines\n> clean");
    expect(extractBlockCopyText(heading as unknown as HTMLElement)).toBe("## Architecture");
    expect(extractBlockCopyText(pre as unknown as HTMLElement)).toBe("const x = 1;");
  });

  it("builds valid AssistantCitation payloads and clamps long blocks without exceeding max text length", () => {
    const longPrefix = "a".repeat(ASSISTANT_CITATION_MAX_TEXT_LENGTH - 1);
    const longText = `${longPrefix}😀 tail text`;
    const longParagraph = el("p", {}, text(longText));
    const normalParagraph = el("p", {}, text("Second paragraph."));
    const { viewport } = buildSourceContainer([longParagraph, normalParagraph], {
      environmentId: "env-42",
      threadId: "thread-source",
      messageId: "msg-9",
    });

    const target = resolveCompletedBlockTarget(
      longParagraph as unknown as EventTarget,
      viewport as unknown as HTMLElement,
      () => ({ runId: RunId.make("run-77") }),
    );
    expect(target).not.toBeNull();
    const captured = captureBlockCitation({
      target: target!,
      viewport: viewport as unknown as HTMLElement,
    });
    expect(captured).not.toBeNull();
    expect(captured!.citation.text.length).toBeLessThanOrEqual(ASSISTANT_CITATION_MAX_TEXT_LENGTH);
    expect(captured!.citation.text.endsWith("\ud83d")).toBe(false);
    expect(captured!.citation.environmentId).toBe(EnvironmentId.make("env-42"));
    expect(captured!.citation.threadId).toBe(ThreadId.make("thread-source"));
    expect(captured!.citation.messageId).toBe(MessageId.make("msg-9"));
    expect(captured!.target.runId).toBe(RunId.make("run-77"));

    const roundTripped = parseAssistantCitationHref(
      formatAssistantCitationHref(captured!.citation),
    );
    expect(roundTripped).toStrictEqual(captured!.citation);
  });

  it("selects wide (1x7), medium (3+4), and under (below block) placements at exact gutter thresholds and respects right obstacles and root font scale", () => {
    const viewportRect = { left: 0, top: 0, right: 1000, bottom: 800 };

    const wide = computeBlockOverlayPlacement({
      anchorRect: { left: 100, top: 120, right: 833, bottom: 160 },
      viewportRect,
    });
    expect(wide?.layout).toBe("wide");
    expect(wide?.gutter).toBe(167);
    expect(wide?.left).toBe(841);
    expect(wide?.top).toBe(120);

    const mediumMax = computeBlockOverlayPlacement({
      anchorRect: { left: 100, top: 120, right: 834, bottom: 160 },
      viewportRect,
    });
    expect(mediumMax?.layout).toBe("medium");
    expect(mediumMax?.gutter).toBe(166);

    const mediumMin = computeBlockOverlayPlacement({
      anchorRect: { left: 100, top: 120, right: 898, bottom: 160 },
      viewportRect,
    });
    expect(mediumMin?.layout).toBe("medium");
    expect(mediumMin?.gutter).toBe(102);

    const under = computeBlockOverlayPlacement({
      anchorRect: { left: 40, top: 120, right: 899, bottom: 160 },
      viewportRect,
    });
    expect(under?.layout).toBe("under");
    expect(under?.gutter).toBe(101);
    expect(under?.left).toBe(40);
    expect(under?.top).toBe(164);

    // Inline details panel or right-side obstacle folds 1x7 into 3+4 before clipping
    const obstacleConstrained = computeBlockOverlayPlacement({
      anchorRect: { left: 40, top: 120, right: 763, bottom: 160 },
      viewportRect: { left: 0, top: 0, right: 1200, bottom: 800 },
      rightObstacleLeft: 915,
    });
    expect(obstacleConstrained?.layout).toBe("medium");
    expect(obstacleConstrained?.gutter).toBe(152);
    expect(obstacleConstrained!.left + obstacleConstrained!.width).toBeLessThanOrEqual(915);

    // Larger root font size scales thresholds proportionally
    const scaledMedium = computeBlockOverlayPlacement({
      anchorRect: { left: 100, top: 120, right: 820, bottom: 160 },
      viewportRect,
      rootFontSizePx: 20,
    });
    expect(scaledMedium?.layout).toBe("medium");

    const scaledWide = computeBlockOverlayPlacement({
      anchorRect: { left: 100, top: 120, right: 796, bottom: 160 },
      viewportRect,
      rootFontSizePx: 20,
    });
    expect(scaledWide?.layout).toBe("wide");

    // Off-screen block hides overlay
    expect(
      computeBlockOverlayPlacement({
        anchorRect: { left: 40, top: 820, right: 800, bottom: 860 },
        viewportRect,
      }),
    ).toBeNull();
  });
});
