import type { ScopedThreadRef } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { toastManager } from "../ui/toast";

export const UNDO_GRACE_WINDOW_MS = 6_000;

export interface UndoableSubmitOptions {
  readonly key: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly undoLabel: string;
  readonly sendNowLabel: string;
  readonly graceMs?: number | undefined;
  readonly onCommit: () => unknown;
  readonly onUndo?: (() => void) | undefined;
}

interface PendingEntry {
  readonly key: string;
  readonly timerId: number;
  readonly toastId: string;
  readonly onCommit: () => unknown;
  readonly onUndo: (() => void) | undefined;
  settled: boolean;
}

const pendingEntries = new Map<string, PendingEntry>();
const listeners = new Set<() => void>();
let cachedKeysSnapshot: ReadonlySet<string> = new Set();

function publishSnapshot(): void {
  cachedKeysSnapshot = new Set(pendingEntries.keys());
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ReadonlySet<string> {
  return cachedKeysSnapshot;
}

function cleanupEntry(key: string, entry: PendingEntry): void {
  if (pendingEntries.get(key) === entry) {
    pendingEntries.delete(key);
    publishSnapshot();
  }
}

export function undoPendingSubmit(key: string): boolean {
  const entry = pendingEntries.get(key);
  if (!entry || entry.settled) {
    return false;
  }
  entry.settled = true;
  window.clearTimeout(entry.timerId);
  toastManager.close(entry.toastId);
  cleanupEntry(key, entry);
  entry.onUndo?.();
  return true;
}

export function commitPendingSubmitNow(key: string): boolean {
  const entry = pendingEntries.get(key);
  if (!entry || entry.settled) {
    return false;
  }
  entry.settled = true;
  window.clearTimeout(entry.timerId);
  toastManager.close(entry.toastId);
  try {
    const result = entry.onCommit();
    void Promise.resolve(result)
      .catch(() => undefined)
      .finally(() => {
        cleanupEntry(key, entry);
      });
  } catch {
    cleanupEntry(key, entry);
  }
  return true;
}

export function scheduleUndoableSubmit(options: UndoableSubmitOptions): void {
  const existing = pendingEntries.get(options.key);
  if (existing && !existing.settled) {
    existing.settled = true;
    window.clearTimeout(existing.timerId);
    toastManager.close(existing.toastId);
    pendingEntries.delete(options.key);
  }

  const graceMs = options.graceMs ?? UNDO_GRACE_WINDOW_MS;
  const toastId = toastManager.add({
    type: "info",
    title: options.title,
    ...(options.description !== undefined ? { description: options.description } : {}),
    timeout: 0,
    data: {
      // Undo grace-window toasts stay visible across thread switches so the user can always Undo.
      threadRef: null,
      secondaryActionProps: {
        children: options.sendNowLabel,
        onClick: () => {
          commitPendingSubmitNow(options.key);
        },
      },
    },
    actionProps: {
      children: options.undoLabel,
      onClick: () => {
        undoPendingSubmit(options.key);
      },
    },
  });

  const timerId = window.setTimeout(() => {
    commitPendingSubmitNow(options.key);
  }, graceMs);

  pendingEntries.set(options.key, {
    key: options.key,
    timerId,
    toastId,
    onCommit: options.onCommit,
    onUndo: options.onUndo,
    settled: false,
  });
  publishSnapshot();
}

export function useUndoableSubmissionKeys(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function resetUndoableSubmissionsForTest(): void {
  for (const entry of pendingEntries.values()) {
    entry.settled = true;
    window.clearTimeout(entry.timerId);
    toastManager.close(entry.toastId);
  }
  pendingEntries.clear();
  publishSnapshot();
}
