import { describe, expect, it } from "vite-plus/test";

import {
  buildDesktopShareDraft,
  DESKTOP_SHARE_MAX_FILES,
  DESKTOP_SHARE_MAX_PROMPT_CHARS,
  parseDesktopShareLink,
} from "./shareLinks.ts";

describe("parseDesktopShareLink", () => {
  it("parses browne and t3code share links with URL, text, title, files, and source", () => {
    const parsed = parseDesktopShareLink(
      "browne://share?url=https%3A%2F%2Fx.com%2Fuser%2Fstatus%2F123%3Fs%3D12&title=Post%20Title&text=Selected%20snippet&file=%2FUsers%2Fnico%2Fa.png&file=%2FUsers%2Fnico%2Fb.pdf&source=macos-share-extension",
    );
    expect(parsed).toEqual({
      url: "https://x.com/user/status/123?s=12",
      text: "Selected snippet",
      title: "Post Title",
      filePaths: ["/Users/nico/a.png", "/Users/nico/b.pdf"],
      source: "macos-share-extension",
    });

    expect(parseDesktopShareLink("browne-dev://share/?text=Hello%20Browne")).toEqual({
      url: null,
      text: "Hello Browne",
      title: null,
      filePaths: [],
      source: null,
    });

    expect(parseDesktopShareLink("t3code://share?file=%2Ftmp%2Fnotes.txt")).toEqual({
      url: null,
      text: null,
      title: null,
      filePaths: ["/tmp/notes.txt"],
      source: null,
    });
  });

  it("ignores invalid url schemes, relative file paths, duplicates, and enforces file limit", () => {
    const fileParams = Array.from(
      { length: DESKTOP_SHARE_MAX_FILES + 4 },
      (_, index) => `file=${encodeURIComponent(`/tmp/file-${index}.png`)}`,
    );
    const parsed = parseDesktopShareLink(
      `browne://share?url=javascript%3Aalert(1)&file=relative/path.txt&file=%2Ftmp%2Ffile-0.png&${fileParams.join("&")}`,
    );
    expect(parsed?.url).toBeNull();
    expect(parsed?.filePaths).toHaveLength(DESKTOP_SHARE_MAX_FILES);
    expect(parsed?.filePaths[0]).toBe("/tmp/file-0.png");
    expect(parsed?.filePaths[DESKTOP_SHARE_MAX_FILES - 1]).toBe(
      `/tmp/file-${DESKTOP_SHARE_MAX_FILES - 1}.png`,
    );
  });

  it("rejects unrelated schemes, hosts, paths, or empty payloads", () => {
    expect(parseDesktopShareLink("https://x.com/share?url=https://example.com")).toBeNull();
    expect(parseDesktopShareLink("browne://new?prompt=hi")).toBeNull();
    expect(parseDesktopShareLink("browne://share/extra?url=https://example.com")).toBeNull();
    expect(parseDesktopShareLink("browne://share?source=macos-share-extension")).toBeNull();
    expect(parseDesktopShareLink("browne://share?url=ftp%3A%2F%2Fexample.com")).toBeNull();
    expect(parseDesktopShareLink("not a url")).toBeNull();
  });
});

describe("buildDesktopShareDraft", () => {
  it("cleans X tracking params, tags research+x, and prefills research prompt on bare X URLs", () => {
    const draft = buildDesktopShareDraft({
      url: "https://twitter.com/dhh/status/2128637767387361531?s=12&a=7jAu5h612ZAnLwKls98",
      text: null,
      title: "DHH on X: Some post",
      filePaths: [],
      source: "macos-share-extension",
    });

    expect(draft).toEqual({
      prompt:
        "https://x.com/dhh/status/2128637767387361531\n\nResearch this and check if it is for us to use.",
      tags: ["research", "x"],
      filePaths: [],
    });
  });

  it("supports custom localized research instruction for bare X URLs", () => {
    const draft = buildDesktopShareDraft(
      {
        url: "https://x.com/user/status/123?t=abc",
        text: "https://x.com/user/status/123?t=abc",
        title: null,
        filePaths: [],
        source: null,
      },
      { xResearchPrompt: "Custom research prompt." },
    );

    expect(draft).toEqual({
      prompt: "https://x.com/user/status/123\n\nCustom research prompt.",
      tags: ["research", "x"],
      filePaths: [],
    });
  });

  it("keeps user prose alongside X URLs and tags research+x without overriding prose", () => {
    const draft = buildDesktopShareDraft({
      url: "https://x.com/user/status/123?s=12",
      text: "Compare this approach against our setup.",
      title: "Post",
      filePaths: [],
      source: null,
    });

    expect(draft).toEqual({
      prompt: "Compare this approach against our setup.\n\nhttps://x.com/user/status/123",
      tags: ["research", "x"],
      filePaths: [],
    });
  });

  it("cleans tracking params on non-X URLs without adding research/x tags or page title clutter", () => {
    const draft = buildDesktopShareDraft({
      url: "https://example.com/article?utm_source=x&id=42&fbclid=abc",
      text: "Example Article Title",
      title: "Example Article Title",
      filePaths: [],
      source: null,
    });

    expect(draft).toEqual({
      prompt: "https://example.com/article?id=42",
      tags: [],
      filePaths: [],
    });
  });

  it("avoids duplicating URL when text already contains the cleaned URL", () => {
    const draft = buildDesktopShareDraft({
      url: "https://example.com/post?utm_medium=social",
      text: "Read https://example.com/post?utm_medium=social for details.",
      title: null,
      filePaths: [],
      source: null,
    });

    expect(draft).toEqual({
      prompt: "Read https://example.com/post for details.",
      tags: [],
      filePaths: [],
    });
  });

  it("handles title-only, text-only, and file-only shares and strips hidden characters", () => {
    expect(
      buildDesktopShareDraft({
        url: null,
        text: null,
        title: "Just a\u200B title",
        filePaths: [],
        source: null,
      }),
    ).toEqual({
      prompt: "Just a title",
      tags: [],
      filePaths: [],
    });

    expect(
      buildDesktopShareDraft({
        url: null,
        text: null,
        title: null,
        filePaths: ["/Users/nico/Downloads/spec.pdf"],
        source: null,
      }),
    ).toEqual({
      prompt: "",
      tags: [],
      filePaths: ["/Users/nico/Downloads/spec.pdf"],
    });
  });

  it("clamps overly long prompts to DESKTOP_SHARE_MAX_PROMPT_CHARS", () => {
    const draft = buildDesktopShareDraft({
      url: null,
      text: "a".repeat(DESKTOP_SHARE_MAX_PROMPT_CHARS + 500),
      title: null,
      filePaths: [],
      source: null,
    });

    expect(draft.prompt.length).toBe(DESKTOP_SHARE_MAX_PROMPT_CHARS);
  });
});
