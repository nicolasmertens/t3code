import { describe, expect, it } from "vite-plus/test";

import {
  cleanSharedUrl,
  cleanUrlsInText,
  extractPrimaryUrl,
  extractXStatusInfo,
  isXUrl,
  normalizeResearchDedupBase,
} from "./researchUrl.ts";

describe("researchUrl", () => {
  it("strips X tracking query parameters and normalizes legacy hosts to x.com", () => {
    expect(
      cleanSharedUrl(
        "https://x.com/boringlocalseo/status/2128637767387361531?a=7jAu5h612ZAnLwKls98&s=12",
      ),
    ).toBe("https://x.com/boringlocalseo/status/2128637767387361531");

    expect(
      cleanSharedUrl("https://mobile.twitter.com/indexsy/status/2128637405578113494/?s=20&t=abc"),
    ).toBe("https://x.com/indexsy/status/2128637405578113494");

    expect(
      cleanSharedUrl("https://fxtwitter.com/i/web/status/2128637767387361531/?utm_source=ios"),
    ).toBe("https://x.com/i/web/status/2128637767387361531");
  });

  it("identifies X URLs and extracts status info across host variants", () => {
    expect(isXUrl("https://x.com/boringlocalseo/status/2128637767387361531")).toBe(true);
    expect(isXUrl("https://twitter.com/indexsy/status/2128637405578113494")).toBe(true);
    expect(isXUrl("https://vxtwitter.com/user/status/123")).toBe(true);
    expect(isXUrl("https://example.com/x.com")).toBe(false);

    expect(
      extractXStatusInfo("https://x.com/boringlocalseo/status/2128637767387361531?s=12"),
    ).toEqual({
      handle: "boringlocalseo",
      statusId: "2128637767387361531",
    });
    expect(extractXStatusInfo("https://x.com/i/web/status/2128637767387361531")).toEqual({
      handle: null,
      statusId: "2128637767387361531",
    });
    expect(extractXStatusInfo("https://x.com/i/status/2128637767387361531")).toEqual({
      handle: null,
      statusId: "2128637767387361531",
    });
  });

  it("preserves YouTube playback params while stripping tracking params", () => {
    expect(
      cleanSharedUrl(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL123&index=2&si=track&feature=share&pp=yg",
      ),
    ).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL123&index=2");

    expect(cleanSharedUrl("https://youtu.be/dQw4w9WgXcQ?si=share123&t=15")).toBe(
      "https://youtu.be/dQw4w9WgXcQ?t=15",
    );
  });

  it("strips Reddit tracking params and leaves valid query params intact", () => {
    expect(
      cleanSharedUrl(
        "https://www.reddit.com/r/LocalLLaMA/comments/abc123/post/?rdt=12345&share_id=xyz&utm_medium=android_app",
      ),
    ).toBe("https://www.reddit.com/r/LocalLLaMA/comments/abc123/post/");
  });

  it("cleans URLs inside mixed prose without eating trailing punctuation", () => {
    expect(
      cleanUrlsInText(
        "Check out https://x.com/a/status/1?s=20, and also (https://example.com/guide?utm_source=x&ref=1)!",
      ),
    ).toBe("Check out https://x.com/a/status/1, and also (https://example.com/guide?ref=1)!");
  });

  it("extracts primary URLs from url or text payloads", () => {
    expect(
      extractPrimaryUrl({
        url: "https://twitter.com/boringlocalseo/status/123?s=12",
        text: "ignored https://example.com",
      }),
    ).toBe("https://x.com/boringlocalseo/status/123");

    expect(
      extractPrimaryUrl({
        text: "Look at this post: https://x.com/boringlocalseo/status/123?a=1&s=12.",
      }),
    ).toBe("https://x.com/boringlocalseo/status/123");

    expect(extractPrimaryUrl({ text: "Plain research note without links" })).toBeNull();
  });

  it("produces matching dedup bases across X host variants, URL param orderings, and text", () => {
    const a = normalizeResearchDedupBase({
      canonicalUrl: "https://twitter.com/boringlocalseo/status/2128637767387361531?s=12",
      text: "",
    });
    const b = normalizeResearchDedupBase({
      canonicalUrl: "https://x.com/i/web/status/2128637767387361531?a=7jAu",
      text: "",
    });
    expect(a).toEqual({ kind: "x-status", value: "2128637767387361531" });
    expect(b).toEqual(a);

    const urlA = normalizeResearchDedupBase({
      canonicalUrl: "https://www.Example.com:443/docs/guide/?b=2&a=1#section",
      text: "",
    });
    const urlB = normalizeResearchDedupBase({
      canonicalUrl: "https://example.com/docs/guide?a=1&b=2",
      text: "",
    });
    expect(urlA).toEqual({ kind: "url", value: "https://example.com/docs/guide?a=1&b=2" });
    expect(urlB).toEqual(urlA);

    expect(
      normalizeResearchDedupBase({
        canonicalUrl: null,
        text: "  Hello   Research\n\tWorld  ",
      }),
    ).toEqual({ kind: "text", value: "hello research world" });
  });
});
