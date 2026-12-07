import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  createChatCanvasStore,
  resolveChatCanvasModel,
  type ChatCanvasMeasurements,
} from "./canvasStore";

const threadRef = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
};
const measurements = (width: number, height = 900): ChatCanvasMeasurements => ({
  width,
  height,
  padding: 48,
  maxChatWidth: 768,
  maxHtmlPreviewWidth: 768,
  minChatWidth: 640,
  detailsCardWidth: 280,
  composerHeight: 180,
  timelineGutter: 0,
  findBar: null,
});

describe("chat canvas model", () => {
  it("shows the details card inline only where the canvas fits it beside the chat", () => {
    const resolve = (width: number, narrowestWidth = width) =>
      resolveChatCanvasModel({
        measurements: { ...measurements(width), narrowestWidth },
        detailsCardMeasurement: null,
        threadRef,
        preview: null,
        detailsCardInlineOpen: true,
      }).detailsCardMode;
    expect(resolve(1400)).toBe("inline");
    expect(resolve(900)).toBe("popover");
    expect(resolve(1400, 900)).toBe("popover");
  });

  it("keeps state identity when a measurement repeats", () => {
    const store = createChatCanvasStore();
    store.getState().setMeasurements(measurements(1400), false);
    const before = store.getState();
    store.getState().setMeasurements(measurements(1400), false);
    store.getState().measureDetailsCard({ threadRef, width: 280, fullContentHeight: 300 });
    const measured = store.getState();
    store.getState().measureDetailsCard({ threadRef, width: 280, fullContentHeight: 300 });
    expect(measured.measurements).toBe(before.measurements);
    expect(store.getState()).toBe(measured);
    store.getState().setMeasurements({ ...measurements(1400), narrowestWidth: 900 }, false);
    expect(store.getState().measurements.narrowestWidth).toBe(900);
    expect(store.getState()).not.toBe(measured);
  });

  it("centers the chat left of an inline details card even before the card height is measured", () => {
    const inlineOpen = resolveChatCanvasModel({
      measurements: { ...measurements(1400), maxChatWidth: 736 },
      detailsCardMeasurement: null,
      threadRef,
      preview: null,
      detailsCardInlineOpen: true,
    });
    expect(inlineOpen.preferredDetailsCard?.x).toBe(1108);
    expect(inlineOpen.layout.chat).toEqual({ left: 186, width: 736, insetStart: 0, insetEnd: 292 });

    const inlineClosed = resolveChatCanvasModel({
      measurements: { ...measurements(1400), maxChatWidth: 736 },
      detailsCardMeasurement: null,
      threadRef,
      preview: null,
      detailsCardInlineOpen: false,
    });
    expect(inlineClosed.layout.chat).toEqual({ left: 332, width: 736, insetStart: 0, insetEnd: 0 });
  });
});
