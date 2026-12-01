import { describe, expect, it } from "vite-plus/test";

import { resolveChatMarkdownImageLayout } from "./ChatMarkdownMedia";

describe("resolveChatMarkdownImageLayout", () => {
  it("gives wide landscape renders up to 46rem width while keeping aspect ratio", () => {
    expect(resolveChatMarkdownImageLayout(1600, 1000)).toEqual({
      cropTall: false,
      style: {
        width: 1600,
        height: "auto",
        aspectRatio: "1600 / 1000",
        maxWidth: "min(100%, 46rem, 96vh)",
        maxHeight: "min(36rem, 60vh)",
      },
    });
  });

  it("sizes moderate 4:3 landscape visuals up to 40rem", () => {
    expect(resolveChatMarkdownImageLayout(1200, 896)).toEqual({
      cropTall: false,
      style: {
        width: 1200,
        height: "auto",
        aspectRatio: "1200 / 896",
        maxWidth: "min(100%, 40rem, 77.68vh)",
        maxHeight: "min(34rem, 58vh)",
      },
    });
  });

  it("keeps standard portrait phone screenshots (~9:19.5) uncropped", () => {
    expect(resolveChatMarkdownImageLayout(1170, 2532)).toEqual({
      cropTall: false,
      style: {
        width: 1170,
        height: "auto",
        aspectRatio: "1170 / 2532",
        maxWidth: "min(100%, 17.56rem, 29.57vh)",
        maxHeight: "min(38rem, 64vh)",
      },
    });
  });

  it("crops genuinely ultra-tall captures instead of making skinny postage stamps", () => {
    expect(resolveChatMarkdownImageLayout(1200, 4000)).toEqual({
      cropTall: true,
      style: {
        width: "min(100%, 28rem, 1200px)",
        height: "min(62vh, 36rem, 4000px)",
      },
    });
  });

  it("caps grid images at grid height bounds and crops ultra-tall captures inside cells", () => {
    expect(resolveChatMarkdownImageLayout(1600, 1000, { inGrid: true })).toEqual({
      cropTall: false,
      style: {
        width: 1600,
        height: "auto",
        aspectRatio: "1600 / 1000",
        maxWidth: "min(100%, 41.6rem, 70.4vh)",
        maxHeight: "min(44vh, 26rem)",
      },
    });
    expect(resolveChatMarkdownImageLayout(1200, 4000, { inGrid: true })).toEqual({
      cropTall: true,
      style: {
        width: "min(100%, 1200px)",
        height: "min(44vh, 26rem, 4000px)",
      },
    });
  });

  it("preserves compact caps when maxHeightRem is passed explicitly", () => {
    expect(resolveChatMarkdownImageLayout(1600, 1000, { maxHeightRem: 10 })).toEqual({
      cropTall: false,
      style: {
        width: 1600,
        height: "auto",
        aspectRatio: "1600 / 1000",
        maxWidth: "min(100%, 30rem, 16rem)",
        maxHeight: "10rem",
      },
    });
    expect(resolveChatMarkdownImageLayout(1200, 4000, { maxHeightRem: 16 })).toEqual({
      cropTall: false,
      style: {
        width: 1200,
        height: "auto",
        aspectRatio: "1200 / 4000",
        maxWidth: "min(100%, 30rem, 4.8rem)",
        maxHeight: "16rem",
      },
    });
  });

  it("keeps inline non-standalone icons sized conservatively without cropping", () => {
    expect(resolveChatMarkdownImageLayout("14px", "7px", { standalone: false })).toEqual({
      cropTall: false,
      style: {
        width: 14,
        height: "auto",
        aspectRatio: "14 / 7",
        maxWidth: "min(100%, 30rem, 60rem)",
      },
    });
  });
});
