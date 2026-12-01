import { describe, expect, it } from "vite-plus/test";
import {
  resolveChatListAnchoredEndSpace,
  resolveChatListLatestTurnStartIndex,
} from "./chatList.ts";

type TestRow =
  | { readonly id: string; readonly kind: "user" }
  | { readonly id: string; readonly kind: "assistant" }
  | { readonly id: string; readonly kind: "work" }
  | { readonly id: string; readonly kind: "meta" }
  | { readonly id: string; readonly kind: "compaction" };

const isUserRow = (row: TestRow) => row.kind === "user";

describe("resolveChatListLatestTurnStartIndex", () => {
  it("returns null for an empty list", () => {
    expect(resolveChatListLatestTurnStartIndex([], isUserRow)).toBeNull();
  });

  it("returns null when there are only assistant/work rows", () => {
    const items: TestRow[] = [
      { id: "w1", kind: "work" },
      { id: "a1", kind: "assistant" },
    ];
    expect(resolveChatListLatestTurnStartIndex(items, isUserRow)).toBeNull();
  });

  it("returns null when the last row is a user message with no response after it", () => {
    const items: TestRow[] = [
      { id: "u1", kind: "user" },
      { id: "a1", kind: "assistant" },
      { id: "u2", kind: "user" },
    ];
    expect(resolveChatListLatestTurnStartIndex(items, isUserRow)).toBeNull();
  });

  it("returns the user row for a single Q+A turn", () => {
    const items: TestRow[] = [
      { id: "u1", kind: "user" },
      { id: "a1", kind: "assistant" },
    ];
    expect(resolveChatListLatestTurnStartIndex(items, isUserRow)).toBe(0);
  });

  it("returns the latest user row in a multi-turn conversation with work and meta rows", () => {
    const items: TestRow[] = [
      { id: "u1", kind: "user" },
      { id: "w1", kind: "work" },
      { id: "a1", kind: "assistant" },
      { id: "u2", kind: "user" },
      { id: "w2", kind: "work" },
      { id: "a2", kind: "assistant" },
      { id: "m2", kind: "meta" },
    ];
    expect(resolveChatListLatestTurnStartIndex(items, isUserRow)).toBe(3);
  });

  it("walks back to the first bubble of grouped consecutive user messages", () => {
    const items: TestRow[] = [
      { id: "u1", kind: "user" },
      { id: "a1", kind: "assistant" },
      { id: "u2", kind: "user" },
      { id: "u3", kind: "user" },
      { id: "w2", kind: "work" },
      { id: "a2", kind: "assistant" },
    ];
    expect(resolveChatListLatestTurnStartIndex(items, isUserRow)).toBe(2);
  });

  it("stops walking back at an intervening non-user row such as a steer boundary", () => {
    const items: TestRow[] = [
      { id: "u1", kind: "user" },
      { id: "w1", kind: "work" },
      { id: "u2-steer", kind: "user" },
      { id: "a2", kind: "assistant" },
    ];
    expect(resolveChatListLatestTurnStartIndex(items, isUserRow)).toBe(2);
  });

  it("ignores excluded rows such as compaction dividers", () => {
    const items: TestRow[] = [
      { id: "u1", kind: "user" },
      { id: "a1", kind: "assistant" },
      { id: "c1", kind: "compaction" },
      { id: "a2", kind: "assistant" },
    ];
    expect(resolveChatListLatestTurnStartIndex(items, isUserRow)).toBe(0);
  });
});

describe("resolveChatListAnchoredEndSpace", () => {
  it("resolves the anchored user message index and default offset", () => {
    const items = [
      { id: "a0", anchor: null },
      { id: "u1", anchor: "m1" },
      { id: "a1", anchor: null },
    ];
    expect(resolveChatListAnchoredEndSpace(items, "m1", (item) => item.anchor)).toEqual({
      anchorIndex: 1,
      anchorOffset: 16,
    });
    expect(resolveChatListAnchoredEndSpace(items, null, (item) => item.anchor)).toBeUndefined();
  });
});
