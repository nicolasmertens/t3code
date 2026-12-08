import { describe, expect, it } from "vite-plus/test";

import {
  MARKDOWN_IMAGE_MAX_WIDTH,
  resolveMarkdownImageDisplaySize,
  resolveSvgImageSize,
} from "./markdownImageSize";

describe("resolveMarkdownImageDisplaySize", () => {
  it("exposes the updated 704px fallback max width", () => {
    expect(MARKDOWN_IMAGE_MAX_WIDTH).toBe(704);
  });

  it("fills iPhone width proportionally for landscape and 4:3 visuals", () => {
    expect(
      resolveMarkdownImageDisplaySize({
        sourceWidth: 1600,
        sourceHeight: 1000,
        availableWidth: 345,
      }),
    ).toEqual({
      width: 345,
      height: 215.625,
    });

    const moderate = resolveMarkdownImageDisplaySize({
      sourceWidth: 1200,
      sourceHeight: 896,
      availableWidth: 345,
    });
    expect(moderate?.width).toBe(345);
    expect(moderate?.height).toBeCloseTo(257.6, 5);
    expect(moderate?.cropTall).toBeUndefined();
  });

  it("scales up to wide iPad bounds for landscape renders without exceeding column bounds", () => {
    expect(
      resolveMarkdownImageDisplaySize({
        sourceWidth: 1600,
        sourceHeight: 1000,
        availableWidth: 720,
      }),
    ).toEqual({
      width: 720,
      height: 450,
    });

    const moderate = resolveMarkdownImageDisplaySize({
      sourceWidth: 1200,
      sourceHeight: 896,
      availableWidth: 720,
    });
    expect(moderate?.width).toBe(640);
    expect(moderate?.height).toBeCloseTo(477.866667, 5);
    expect(moderate?.cropTall).toBeUndefined();
  });

  it("caps square visuals cleanly on iPad and fits iPhone width", () => {
    expect(
      resolveMarkdownImageDisplaySize({
        sourceWidth: 1024,
        sourceHeight: 1024,
        availableWidth: 345,
      }),
    ).toEqual({
      width: 345,
      height: 345,
    });

    expect(
      resolveMarkdownImageDisplaySize({
        sourceWidth: 1024,
        sourceHeight: 1024,
        availableWidth: 720,
      }),
    ).toEqual({
      width: 544,
      height: 544,
    });
  });

  it("keeps standard portrait phone screenshots (~9:19.5) uncropped", () => {
    const phone = resolveMarkdownImageDisplaySize({
      sourceWidth: 1170,
      sourceHeight: 2532,
      availableWidth: 345,
    });
    expect(phone?.width).toBeCloseTo((1170 * 500.25) / 2532, 4);
    expect(phone?.height).toBeCloseTo(500.25, 4);
    expect(phone?.cropTall).toBeUndefined();

    const ipad = resolveMarkdownImageDisplaySize({
      sourceWidth: 1170,
      sourceHeight: 2532,
      availableWidth: 720,
    });
    expect(ipad?.width).toBeCloseTo((1170 * 608) / 2532, 4);
    expect(ipad?.height).toBe(608);
    expect(ipad?.cropTall).toBeUndefined();
  });

  it("flags genuinely ultra-tall captures for top-crop framing", () => {
    expect(
      resolveMarkdownImageDisplaySize({
        sourceWidth: 1200,
        sourceHeight: 4000,
        availableWidth: 345,
      }),
    ).toEqual({
      width: 345,
      height: 500.25,
      cropTall: true,
    });

    expect(
      resolveMarkdownImageDisplaySize({
        sourceWidth: 1200,
        sourceHeight: 4000,
        availableWidth: 720,
      }),
    ).toEqual({
      width: 448,
      height: 576,
      cropTall: true,
    });
  });

  it("never upscales small icons", () => {
    expect(
      resolveMarkdownImageDisplaySize({
        sourceWidth: 48,
        sourceHeight: 48,
        availableWidth: 345,
      }),
    ).toEqual({
      width: 48,
      height: 48,
    });
  });

  it("returns null for non-positive or non-finite inputs", () => {
    expect(
      resolveMarkdownImageDisplaySize({
        sourceWidth: 0,
        sourceHeight: 100,
        availableWidth: 345,
      }),
    ).toBeNull();
    expect(
      resolveMarkdownImageDisplaySize({
        sourceWidth: 100,
        sourceHeight: 100,
        availableWidth: Number.NaN,
      }),
    ).toBeNull();
  });
});

describe("resolveSvgImageSize", () => {
  it("derives the missing SVG dimension from the viewBox aspect ratio", () => {
    expect(resolveSvgImageSize({ width: "48", viewBox: "0 0 24 24" })).toEqual({
      width: 48,
      height: 48,
    });
    expect(resolveSvgImageSize({ height: "100", viewBox: "0 0 200 50" })).toEqual({
      width: 400,
      height: 100,
    });
  });
});
