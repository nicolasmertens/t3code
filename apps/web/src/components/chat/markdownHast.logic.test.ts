import type { Element as HastElement } from "hast";
import { describe, expect, it } from "vite-plus/test";

import { markdownImageGridCount } from "./markdownHast.logic";

const el = (
  tagName: string,
  properties: HastElement["properties"] = {},
  children: HastElement["children"] = [],
): HastElement => ({
  type: "element",
  tagName,
  properties,
  children,
});

describe("markdownImageGridCount", () => {
  const allowAll = () => true;

  it("counts 2+ renderable images separated by whitespace or <br>", () => {
    const paragraph = el("p", {}, [
      el("img", { src: "/a.png" }),
      el("br"),
      { type: "text", value: "\n" },
      el("img", { src: "/b.png" }),
      { type: "text", value: "  " },
      el("picture", {}, [
        { type: "text", value: "\n  " },
        el("img", { src: "/c.png" }),
        { type: "text", value: "\n" },
      ]),
    ]);
    expect(markdownImageGridCount(paragraph, allowAll)).toBe(3);
  });

  it("returns 0 for a single image or paragraphs with prose", () => {
    expect(markdownImageGridCount(el("p", {}, [el("img", { src: "/a.png" })]), allowAll)).toBe(0);
    expect(
      markdownImageGridCount(
        el("p", {}, [
          el("img", { src: "/a.png" }),
          { type: "text", value: "Caption" },
          el("img", { src: "/b.png" }),
        ]),
        allowAll,
      ),
    ).toBe(0);
  });

  it("returns 0 for linked badge rows wrapped in <a>", () => {
    const badgeRow = el("p", {}, [
      el("a", { href: "https://ci.example" }, [el("img", { src: "/ci.svg" })]),
      { type: "text", value: " " },
      el("a", { href: "https://cov.example" }, [el("img", { src: "/cov.svg" })]),
    ]);
    expect(markdownImageGridCount(badgeRow, allowAll)).toBe(0);
  });

  it("returns 0 when any image fails the predicate", () => {
    const paragraph = el("p", {}, [
      el("img", { src: "/a.png" }),
      el("img", { src: "/icon.png", width: "16" }),
    ]);
    expect(markdownImageGridCount(paragraph, (image) => image.properties.width === undefined)).toBe(
      0,
    );
  });
});
