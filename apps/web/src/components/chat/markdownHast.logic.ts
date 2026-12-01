import type { Element as HastElement } from "hast";

export function plainHastText(node: unknown): string | null {
  if (!node || typeof node !== "object" || !("children" in node) || !Array.isArray(node.children)) {
    return null;
  }
  const parts = node.children.map((child) => {
    if (
      child &&
      typeof child === "object" &&
      "type" in child &&
      child.type === "text" &&
      "value" in child &&
      typeof child.value === "string"
    ) {
      return child.value;
    }
    return null;
  });
  return parts.every((part) => part !== null) ? parts.join("") : null;
}

export function hastPlainTextDeep(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  if ("type" in node && node.type === "text" && "value" in node && typeof node.value === "string") {
    return node.value;
  }
  if (!("children" in node) || !Array.isArray(node.children)) return "";
  return node.children.map(hastPlainTextDeep).join("");
}

export function hastHasText(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (
    "type" in node &&
    node.type === "text" &&
    "value" in node &&
    typeof node.value === "string" &&
    node.value.trim().length > 0
  ) {
    return true;
  }
  return "children" in node && Array.isArray(node.children) && node.children.some(hastHasText);
}

function solePictureImage(node: HastElement): HastElement | null {
  if (node.tagName === "img") return node;
  if (node.tagName !== "picture") return null;
  let found: HastElement | null = null;
  for (const child of node.children) {
    if (child.type === "text" && child.value.trim() === "") continue;
    if (child.type !== "element" || child.tagName !== "img" || found !== null) return null;
    found = child;
  }
  return found;
}

/**
 * Counts images when a paragraph holds only 2+ renderable images (plus whitespace/line breaks)
 * so multi-visual paragraphs can arrange cleanly into a responsive grid.
 */
export function markdownImageGridCount(
  node: HastElement,
  isGridImage: (image: HastElement) => boolean,
): number {
  let count = 0;
  for (const child of node.children) {
    if (child.type === "text" && child.value.trim() === "") continue;
    if (child.type === "element" && child.tagName === "br") continue;
    if (child.type !== "element") return 0;
    const image = solePictureImage(child);
    if (image === null || !isGridImage(image)) return 0;
    count += 1;
  }
  return count >= 2 ? count : 0;
}
