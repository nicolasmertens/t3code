import { describe, expect, it } from "vite-plus/test";
import {
  resolveThreadFeedOpeningTurnIndex,
  resolveThreadFeedOpeningViewOffset,
  resolveThreadFeedSubmissionAnchor,
  resolveThreadWorkGroupInitialScroll,
} from "./thread-feed-scroll-position";

describe("tool-group scroll restoration", () => {
  const position = {
    rowId: "read-output",
    offsetWithinRow: 80,
    scrollOffset: 600,
  };

  it("restores the visible row and its detail offset rather than stale absolute pixels", () => {
    const before = [{ id: "first" }, { id: "read-output" }, { id: "last" }];
    const after = [{ id: "older" }, ...before];
    expect(resolveThreadWorkGroupInitialScroll(before, position)).toEqual({
      index: 1,
      viewOffset: -80,
    });
    expect(resolveThreadWorkGroupInitialScroll(after, position)).toEqual({
      index: 2,
      viewOffset: -80,
    });
  });
});

describe("resolveThreadFeedSubmissionAnchor", () => {
  it("keeps an offline first message at the end", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: null,
        submittedMessageId: "offline-first",
        hasStartedTurn: false,
        hasUserMessage: false,
        queuedMessageCount: 0,
        deliveryDeferred: true,
      }),
    ).toBeNull();
  });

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

  it("preserves the first-message anchor when another message is queued", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: "first-message",
        submittedMessageId: "second-message",
        hasStartedTurn: false,
        hasUserMessage: false,
        deliveryDeferred: false,
        queuedMessageCount: 1,
      }),
    ).toBe("first-message");
  });

  it("keeps the first message's anchor, not the follow-up's, after a user message appears", () => {
    const followUp = {
      submittedMessageId: "second-message",
      hasStartedTurn: true,
      hasUserMessage: true,
      deliveryDeferred: false,
      queuedMessageCount: 0,
    };
    expect(
      resolveThreadFeedSubmissionAnchor({ ...followUp, currentAnchorMessageId: "first-message" }),
    ).toBe("first-message");
    expect(
      resolveThreadFeedSubmissionAnchor({ ...followUp, currentAnchorMessageId: null }),
    ).toBeNull();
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
