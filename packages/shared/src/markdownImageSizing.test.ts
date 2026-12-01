import { describe, expect, it } from "vite-plus/test";

import {
  MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_REM,
  MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_VH,
  MARKDOWN_IMAGE_FALLBACK_MAX_WIDTH_REM,
  markdownImageGridColumns,
  resolveMarkdownImageBounds,
} from "./markdownImageSizing.ts";

describe("resolveMarkdownImageBounds", () => {
  it("gives wide landscape renders full comfortable-column width", () => {
    expect(resolveMarkdownImageBounds(1600, 1000)).toEqual({
      maxWidthRem: 46,
      maxHeightRem: 36,
      maxHeightVh: 60,
      cropTall: false,
    });
  });

  it("sizes moderate 4:3 landscape visuals cleanly without dominating the screen", () => {
    expect(resolveMarkdownImageBounds(1200, 896)).toEqual({
      maxWidthRem: 40,
      maxHeightRem: 34,
      maxHeightVh: 58,
      cropTall: false,
    });
  });

  it("caps square and near-square visuals at 34rem", () => {
    expect(resolveMarkdownImageBounds(1024, 1024)).toEqual({
      maxWidthRem: 34,
      maxHeightRem: 34,
      maxHeightVh: 58,
      cropTall: false,
    });
  });

  it("keeps standard portrait phone screenshots (~9:19.5) uncropped", () => {
    expect(resolveMarkdownImageBounds(1170, 2532)).toEqual({
      maxWidthRem: 32,
      maxHeightRem: 38,
      maxHeightVh: 64,
      cropTall: false,
    });
  });

  it("flags genuinely ultra-tall full-page captures for top-crop framing", () => {
    expect(resolveMarkdownImageBounds(1200, 4000)).toEqual({
      maxWidthRem: 28,
      maxHeightRem: 36,
      maxHeightVh: 62,
      cropTall: true,
    });
  });

  it("keeps narrow tall strips under 320px wide uncropped", () => {
    expect(resolveMarkdownImageBounds(100, 400)).toEqual({
      maxWidthRem: 32,
      maxHeightRem: 38,
      maxHeightVh: 64,
      cropTall: false,
    });
  });

  it("falls back safely for invalid or zero dimensions", () => {
    const fallback = {
      maxWidthRem: MARKDOWN_IMAGE_FALLBACK_MAX_WIDTH_REM,
      maxHeightRem: MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_REM,
      maxHeightVh: MARKDOWN_IMAGE_FALLBACK_MAX_HEIGHT_VH,
      cropTall: false,
    };
    expect(resolveMarkdownImageBounds(0, 100)).toEqual(fallback);
    expect(resolveMarkdownImageBounds(100, -1)).toEqual(fallback);
    expect(resolveMarkdownImageBounds(Number.NaN, 100)).toEqual(fallback);
  });
});

describe("markdownImageGridColumns", () => {
  it("uses 2 columns for 2 or 4 items and 3 columns for 3 or 5+ items", () => {
    expect(markdownImageGridColumns(2)).toBe(2);
    expect(markdownImageGridColumns(3)).toBe(3);
    expect(markdownImageGridColumns(4)).toBe(2);
    expect(markdownImageGridColumns(5)).toBe(3);
    expect(markdownImageGridColumns(6)).toBe(3);
  });
});
