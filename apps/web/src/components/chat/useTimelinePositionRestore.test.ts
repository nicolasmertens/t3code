import type { LegendListRef } from "@legendapp/list/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import type { TimelineNavigation, TimelineViewport } from "./timelineViewport";
import {
  measuredEndOffset,
  settleListScroll,
  startTimelinePositionRestore,
} from "./useTimelinePositionRestore";

function createFakeViewport() {
  const listeners = new Set<(navigation: TimelineNavigation) => void>();
  const navigations: TimelineNavigation[] = [];
  const scrollNode = { scrollTop: 0 } as unknown as HTMLElement;
  let holds = 0;
  const viewport: TimelineViewport = {
    scrollNode,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    navigate: ({ releasesFollow }) => {
      const navigation: TimelineNavigation = { source: "command", releasesFollow };
      navigations.push(navigation);
      for (const listener of listeners) listener(navigation);
    },
    holdProgrammaticScroll: () => {
      holds += 1;
      return () => {
        holds -= 1;
      };
    },
    followReleased: () => {},
    onFollowReleased: () => () => {},
  };
  return {
    viewport,
    navigations,
    emitWheel: () => {
      for (const listener of listeners) listener({ source: "wheel", direction: "up" });
    },
    getHolds: () => holds,
  };
}

function createFakeList(input: {
  readonly rowTops: Record<string, number>;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly rowIds: readonly string[];
}) {
  const element = {
    scrollTop: 0,
    scrollHeight: input.scrollHeight,
    clientHeight: input.clientHeight,
    getBoundingClientRect: () => ({ top: 0 }),
  };
  const rows = input.rowIds.map((id) => ({ id }) as unknown as MessagesTimelineRow);
  const scrollToIndexCalls: Array<{
    index: number;
    viewOffset?: number;
    viewPosition?: number;
  }> = [];
  const list = {
    getState: () => ({
      data: rows,
      indexByKey: (key: string) => {
        const index = input.rowIds.indexOf(key);
        return index >= 0 ? index : undefined;
      },
      elementAtIndex: (index: number) => {
        const id = input.rowIds[index];
        if (!id || !(id in input.rowTops)) return undefined;
        return {
          getBoundingClientRect: () => ({ top: input.rowTops[id]! - element.scrollTop }),
        } as unknown as HTMLElement;
      },
    }),
    getScrollableNode: () => element as unknown as HTMLElement,
    scrollToIndex: async (params: {
      index: number;
      viewOffset?: number;
      viewPosition?: number;
    }) => {
      scrollToIndexCalls.push(params);
      const id = input.rowIds[params.index];
      if (id && id in input.rowTops) {
        const end = element.scrollHeight - element.clientHeight;
        element.scrollTop = Math.max(
          0,
          Math.min(input.rowTops[id]! - (params.viewOffset ?? 0), end),
        );
      }
    },
    scrollToOffset: async ({ offset }: { offset: number }) => {
      element.scrollTop = offset;
    },
    scrollToEnd: async () => {
      element.scrollTop = element.scrollHeight - element.clientHeight;
    },
  };
  return {
    list: list as unknown as LegendListRef,
    element,
    scrollToIndexCalls,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("settleListScroll", () => {
  it("hands off when a streaming reply keeps moving the end", async () => {
    vi.useFakeTimers();
    // The node test environment has no animation frames; fake ones run on the fake clock.
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    // Every correction lands, then the reply grows before the next frame.
    const element = { scrollTop: 0, scrollHeight: 5_000, clientHeight: 800 };
    const list = {
      getScrollableNode: () => element as unknown as HTMLElement,
      scrollToOffset: async ({ offset }: { offset: number }) => {
        element.scrollTop = offset;
        element.scrollHeight += 40;
      },
    };

    let settled = false;
    void settleListScroll(list, measuredEndOffset, () => false).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(5_000);

    expect(settled).toBe(true);
  });
});

describe("startTimelinePositionRestore", () => {
  const setupAnimationFrames = () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
  };

  it("lands at the latest turn top, releases follow, and notifies when the answer overflows", async () => {
    setupAnimationFrames();
    const { list, element, scrollToIndexCalls } = createFakeList({
      rowIds: ["u1", "a1", "u2", "a2"],
      rowTops: { u1: 0, a1: 80, u2: 600, a2: 680 },
      scrollHeight: 2_000,
      clientHeight: 600,
    });
    const { viewport, navigations, getHolds } = createFakeViewport();
    const onLandedAboveEnd = vi.fn();
    const onPositioned = vi.fn();

    startTimelinePositionRestore({
      list,
      viewport,
      listIdentityKey: "env:thread-1",
      listOpenedOn: "env:other",
      rememberedPosition: undefined,
      initialTurnTarget: { rowId: "u2", index: 2, viewOffset: 24 },
      citationPending: false,
      releaseForFind: false,
      onLandedAboveEnd,
      onPositioned,
    });

    await vi.advanceTimersByTimeAsync(100);

    expect(scrollToIndexCalls).toEqual([
      { index: 2, animated: false, viewPosition: 0, viewOffset: 24 },
    ]);
    expect(element.scrollTop).toBe(576);
    expect(navigations).toEqual([{ source: "command", releasesFollow: true }]);
    expect(onLandedAboveEnd).toHaveBeenCalledTimes(1);
    expect(onPositioned).toHaveBeenCalledWith("env:thread-1");
    expect(getHolds()).toBe(0);
  });

  it("clamps to the bottom and keeps follow armed when the latest turn fits in the viewport", async () => {
    setupAnimationFrames();
    const { list, element } = createFakeList({
      rowIds: ["u1", "a1", "u2", "a2"],
      rowTops: { u1: 0, a1: 80, u2: 850, a2: 920 },
      scrollHeight: 1_000,
      clientHeight: 600,
    });
    const { viewport, navigations } = createFakeViewport();
    const onLandedAboveEnd = vi.fn();
    const onPositioned = vi.fn();

    startTimelinePositionRestore({
      list,
      viewport,
      listIdentityKey: "env:thread-short",
      listOpenedOn: "env:other",
      rememberedPosition: undefined,
      initialTurnTarget: { rowId: "u2", index: 2, viewOffset: 24 },
      citationPending: false,
      releaseForFind: false,
      onLandedAboveEnd,
      onPositioned,
    });

    await vi.advanceTimersByTimeAsync(100);

    expect(element.scrollTop).toBe(400);
    expect(navigations).toEqual([]);
    expect(onLandedAboveEnd).not.toHaveBeenCalled();
    expect(onPositioned).toHaveBeenCalledWith("env:thread-short");
  });

  it("prefers a saved non-end reading position over initialTurnTarget", async () => {
    setupAnimationFrames();
    const { list, element, scrollToIndexCalls } = createFakeList({
      rowIds: ["u1", "a1", "u2", "a2"],
      rowTops: { u1: 0, a1: 120, u2: 1_200, a2: 1_280 },
      scrollHeight: 2_200,
      clientHeight: 600,
    });
    const { viewport, navigations } = createFakeViewport();
    const onLandedAboveEnd = vi.fn();
    const onPositioned = vi.fn();

    startTimelinePositionRestore({
      list,
      viewport,
      listIdentityKey: "env:thread-saved",
      listOpenedOn: "env:other",
      rememberedPosition: {
        rowId: "a1",
        offsetWithinRow: 30,
        scrollOffset: 150,
        atEnd: false,
      },
      initialTurnTarget: { rowId: "u2", index: 2, viewOffset: 24 },
      citationPending: false,
      releaseForFind: false,
      onLandedAboveEnd,
      onPositioned,
    });

    await vi.advanceTimersByTimeAsync(100);

    expect(scrollToIndexCalls).toEqual([
      { index: 1, animated: false, viewPosition: 0, viewOffset: -30 },
    ]);
    expect(element.scrollTop).toBe(150);
    expect(navigations).toEqual([{ source: "command", releasesFollow: true }]);
    expect(onLandedAboveEnd).not.toHaveBeenCalled();
    expect(onPositioned).toHaveBeenCalledWith("env:thread-saved");
  });

  it("releases follow only once when find is open on a long turn", async () => {
    setupAnimationFrames();
    const { list } = createFakeList({
      rowIds: ["u1", "a1"],
      rowTops: { u1: 0, a1: 80 },
      scrollHeight: 2_000,
      clientHeight: 600,
    });
    const { viewport, navigations } = createFakeViewport();
    const onLandedAboveEnd = vi.fn();
    const onPositioned = vi.fn();

    startTimelinePositionRestore({
      list,
      viewport,
      listIdentityKey: "env:thread-find",
      listOpenedOn: "env:thread-find",
      alreadyOpenedAtTarget: false,
      rememberedPosition: undefined,
      initialTurnTarget: { rowId: "u1", index: 0, viewOffset: 24 },
      citationPending: false,
      releaseForFind: true,
      onLandedAboveEnd,
      onPositioned,
    });

    await vi.advanceTimersByTimeAsync(100);

    expect(navigations).toEqual([{ source: "command", releasesFollow: true }]);
    expect(onLandedAboveEnd).toHaveBeenCalledTimes(1);
    expect(onPositioned).toHaveBeenCalledWith("env:thread-find");
  });

  it("cancels settling when the user scrolls mid-restore", async () => {
    setupAnimationFrames();
    const { list, element } = createFakeList({
      rowIds: ["u1", "a1"],
      rowTops: { u1: 300, a1: 380 },
      scrollHeight: 2_000,
      clientHeight: 600,
    });
    const { viewport, emitWheel, getHolds } = createFakeViewport();
    const onLandedAboveEnd = vi.fn();
    const onPositioned = vi.fn();

    startTimelinePositionRestore({
      list,
      viewport,
      listIdentityKey: "env:thread-cancel",
      listOpenedOn: "env:other",
      rememberedPosition: undefined,
      initialTurnTarget: { rowId: "u1", index: 0, viewOffset: 24 },
      citationPending: false,
      releaseForFind: false,
      onLandedAboveEnd,
      onPositioned,
    });

    viewport.scrollNode.scrollTop = 123;
    emitWheel();
    await vi.advanceTimersByTimeAsync(100);

    expect(element.scrollTop).toBe(123);
    expect(onLandedAboveEnd).not.toHaveBeenCalled();
    expect(onPositioned).toHaveBeenCalledTimes(1);
    expect(getHolds()).toBe(0);
  });

  it("skips scrollToIndex and settleListScroll when alreadyOpenedAtTarget is true", async () => {
    setupAnimationFrames();
    const { list, element, scrollToIndexCalls } = createFakeList({
      rowIds: ["u1", "a1", "u2", "a2"],
      rowTops: { u1: 0, a1: 80, u2: 600, a2: 680 },
      scrollHeight: 2_000,
      clientHeight: 600,
    });
    element.scrollTop = 123;
    const { viewport, navigations, getHolds } = createFakeViewport();
    const onLandedAboveEnd = vi.fn();
    const onPositioned = vi.fn();

    startTimelinePositionRestore({
      list,
      viewport,
      listIdentityKey: "env:thread-opened",
      listOpenedOn: "env:thread-opened",
      alreadyOpenedAtTarget: true,
      rememberedPosition: undefined,
      initialTurnTarget: { rowId: "u2", index: 2, viewOffset: 24 },
      citationPending: false,
      releaseForFind: false,
      onLandedAboveEnd,
      onPositioned,
    });

    await vi.advanceTimersByTimeAsync(100);

    expect(scrollToIndexCalls).toEqual([]);
    expect(element.scrollTop).toBe(123);
    expect(navigations).toEqual([]);
    expect(onLandedAboveEnd).not.toHaveBeenCalled();
    expect(onPositioned).toHaveBeenCalledWith("env:thread-opened");
    expect(getHolds()).toBe(0);
  });
});
