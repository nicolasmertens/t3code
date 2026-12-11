import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const { addMock, closeMock } = vi.hoisted(() => ({
  addMock: vi.fn(),
  closeMock: vi.fn(),
}));

vi.mock("../ui/toast", () => ({
  toastManager: {
    add: addMock,
    close: closeMock,
  },
}));

import {
  UNDO_GRACE_WINDOW_MS,
  commitPendingSubmitNow,
  resetUndoableSubmissionsForTest,
  scheduleUndoableSubmit,
  undoPendingSubmit,
  useUndoableSubmissionKeys,
} from "./useUndoableDecisionSubmit";

function installMockWindowTimers() {
  const callbacks: Array<() => void> = [];
  const setTimeoutMock = vi.fn((fn: TimerHandler) => {
    if (typeof fn === "function") {
      callbacks.push(() => fn());
    }
    return callbacks.length;
  });
  const clearTimeoutMock = vi.fn();
  vi.stubGlobal("window", {
    setTimeout: setTimeoutMock,
    clearTimeout: clearTimeoutMock,
  });
  return { callbacks, setTimeoutMock, clearTimeoutMock };
}

describe("useUndoableDecisionSubmit", () => {
  afterEach(() => {
    resetUndoableSubmissionsForTest();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("commits automatically after the 6s grace window", async () => {
    const { callbacks, setTimeoutMock } = installMockWindowTimers();
    addMock.mockReturnValue("toast-1");
    const onCommit = vi.fn().mockResolvedValue(undefined);
    const onUndo = vi.fn();

    scheduleUndoableSubmit({
      key: "item-1",
      title: "Sending answer in 6s",
      description: "Option A",
      undoLabel: "Undo",
      sendNowLabel: "Send now",
      onCommit,
      onUndo,
    });

    expect(addMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Sending answer in 6s",
        description: "Option A",
        timeout: 0,
      }),
    );
    expect(setTimeoutMock).toHaveBeenCalledWith(expect.any(Function), UNDO_GRACE_WINDOW_MS);
    expect(onCommit).not.toHaveBeenCalled();

    callbacks[0]?.();
    await Promise.resolve();

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onUndo).not.toHaveBeenCalled();
    expect(closeMock).toHaveBeenCalledWith("toast-1");
  });

  it("cancels commit and invokes onUndo when undone inside the grace window", () => {
    const { clearTimeoutMock } = installMockWindowTimers();
    addMock.mockReturnValue("toast-2");
    const onCommit = vi.fn();
    const onUndo = vi.fn();

    scheduleUndoableSubmit({
      key: "item-2",
      title: "Completing task in 6s",
      undoLabel: "Undo",
      sendNowLabel: "Send now",
      onCommit,
      onUndo,
    });

    expect(undoPendingSubmit("item-2")).toBe(true);
    expect(undoPendingSubmit("item-2")).toBe(false);
    expect(clearTimeoutMock).toHaveBeenCalledWith(1);
    expect(closeMock).toHaveBeenCalledWith("toast-2");
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits immediately on Send now without double-firing", async () => {
    const { callbacks, clearTimeoutMock } = installMockWindowTimers();
    addMock.mockReturnValue("toast-3");
    const onCommit = vi.fn().mockResolvedValue(undefined);

    scheduleUndoableSubmit({
      key: "item-3",
      title: "Sending answer in 6s",
      undoLabel: "Undo",
      sendNowLabel: "Send now",
      onCommit,
    });

    expect(commitPendingSubmitNow("item-3")).toBe(true);
    expect(commitPendingSubmitNow("item-3")).toBe(false);
    callbacks[0]?.();
    await Promise.resolve();

    expect(clearTimeoutMock).toHaveBeenCalledWith(1);
    expect(closeMock).toHaveBeenCalledWith("toast-3");
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(typeof useUndoableSubmissionKeys).toBe("function");
  });
});
