import { describe, expect, it } from "vite-plus/test";
import {
  resolveThreadFeedOpeningTurnIndex,
  resolveThreadFeedOpeningViewOffset,
  resolveThreadFeedReflowAnchor,
  resolveThreadFeedSubmissionAnchor,
} from "./thread-feed-scroll-position";

describe("resolveThreadFeedSubmissionAnchor", () => {
  it("anchors the first user message in a thread", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: null,
        submittedMessageId: "first-message",
        hasStartedTurn: false,
        hasUserMessage: false,
        deliveryDeferred: false,
        queuedMessageCount: 0,
      }),
    ).toBe("first-message");
  });

  // regression: #7897 stop pushing follow-up messages to the top
  it("does not anchor a thread that has already started a turn", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: null,
        submittedMessageId: "second-message",
        hasStartedTurn: true,
        hasUserMessage: false,
        deliveryDeferred: false,
        queuedMessageCount: 0,
      }),
    ).toBeNull();
  });
});

describe("resolveThreadFeedOpeningTurnIndex", () => {
  type Row = {
    readonly id: string;
    readonly role: "user" | "assistant" | "compaction";
  };
  const isUserRow = (row: Row) => row.role === "user";
  const idleOptions = {
    isWorking: false,
    hasPendingAnchor: false,
    hasJumpTarget: false,
    hasQueuedMessages: false,
  };

  it("returns the first bubble of the latest user turn on an idle completed feed", () => {
    const rows: Row[] = [
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
      { id: "u2a", role: "user" },
      { id: "u2b", role: "user" },
      { id: "a2", role: "assistant" },
    ];
    expect(resolveThreadFeedOpeningTurnIndex(rows, isUserRow, idleOptions)).toBe(2);
  });

  it("returns null when the thread is working, anchored, jumping, or has queued messages", () => {
    const rows: Row[] = [
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
    ];
    expect(
      resolveThreadFeedOpeningTurnIndex(rows, isUserRow, { ...idleOptions, isWorking: true }),
    ).toBeNull();
    expect(
      resolveThreadFeedOpeningTurnIndex(rows, isUserRow, {
        ...idleOptions,
        hasPendingAnchor: true,
      }),
    ).toBeNull();
    expect(
      resolveThreadFeedOpeningTurnIndex(rows, isUserRow, { ...idleOptions, hasJumpTarget: true }),
    ).toBeNull();
    expect(
      resolveThreadFeedOpeningTurnIndex(rows, isUserRow, {
        ...idleOptions,
        hasQueuedMessages: true,
      }),
    ).toBeNull();
  });

  it("ignores compaction command rows and user-only feeds", () => {
    const compacted: Row[] = [
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
      { id: "c1", role: "compaction" },
      { id: "a2", role: "assistant" },
    ];
    expect(resolveThreadFeedOpeningTurnIndex(compacted, isUserRow, idleOptions)).toBe(0);

    const userOnly: Row[] = [
      { id: "u1", role: "user" },
      { id: "u2", role: "user" },
    ];
    expect(resolveThreadFeedOpeningTurnIndex(userOnly, isUserRow, idleOptions)).toBeNull();
  });
});

describe("resolveThreadFeedOpeningViewOffset", () => {
  it("avoids double-counting top bar inset on iOS native automatic insets", () => {
    expect(
      resolveThreadFeedOpeningViewOffset({
        usesNativeAutomaticInsets: true,
        topContentInset: 0,
        anchorOffset: 16,
      }),
    ).toBe(16);
  });

  it("clears the in-tree header spacer on Android and JS split columns", () => {
    expect(
      resolveThreadFeedOpeningViewOffset({
        usesNativeAutomaticInsets: false,
        topContentInset: 92,
        anchorOffset: 16,
      }),
    ).toBe(108);
  });
});

describe("resolveThreadFeedReflowAnchor", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const positions = [0, 100, 2100];
  const sizes = [100, 2000, 50];
  const state = {
    start: 0,
    end: 2,
    positionAtIndex: (index: number) => positions[index]!,
    sizeAtIndex: (index: number) => sizes[index]!,
  };

  // regression: #45206 width changes anchor the passage under the reading line, not a row's top
  it("anchors the reading line's place inside a long row whose top is off screen", () => {
    expect(resolveThreadFeedReflowAnchor(rows, state, 1600)).toEqual({
      key: "b",
      ratio: 0.75,
      size: 2000,
    });
  });

  it("finds no anchor when the reading line is past the visible rows", () => {
    expect(resolveThreadFeedReflowAnchor(rows, state, 2150)).toBeUndefined();
  });
});
