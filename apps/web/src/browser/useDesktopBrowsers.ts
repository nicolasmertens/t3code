import type { DesktopBrowserApp } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { readLocalApi } from "~/localApi";

const BROWSERS_CACHE_TTL_MS = 30_000;

interface BrowsersSnapshot {
  readonly expiresAt: number;
  readonly browsers: ReadonlyArray<DesktopBrowserApp>;
}

const EMPTY_SNAPSHOT: BrowsersSnapshot = {
  expiresAt: 0,
  browsers: [],
};

let snapshot: BrowsersSnapshot = EMPTY_SNAPSHOT;
let inflightLoad: Promise<ReadonlyArray<DesktopBrowserApp>> | undefined;
const listeners = new Set<() => void>();

function emitChange(): void {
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

function getSnapshot(): BrowsersSnapshot {
  return snapshot;
}

export function resetDesktopBrowsersCacheForTests(): void {
  snapshot = EMPTY_SNAPSHOT;
  inflightLoad = undefined;
  emitChange();
}

async function ensureDesktopBrowsersLoaded(): Promise<ReadonlyArray<DesktopBrowserApp>> {
  const now = Date.now();
  if (now < snapshot.expiresAt) {
    return snapshot.browsers;
  }
  if (inflightLoad !== undefined) {
    return inflightLoad;
  }
  const listBrowsers = readLocalApi()?.shell.listBrowsers;
  if (!listBrowsers) {
    return [];
  }
  inflightLoad = listBrowsers()
    .then((browsers) => {
      snapshot = {
        expiresAt: Date.now() + BROWSERS_CACHE_TTL_MS,
        browsers,
      };
      emitChange();
      return browsers;
    })
    .catch(() => [] as ReadonlyArray<DesktopBrowserApp>)
    .finally(() => {
      inflightLoad = undefined;
    });
  return inflightLoad;
}

export function useDesktopBrowsers(): {
  readonly browsers: ReadonlyArray<DesktopBrowserApp>;
  readonly loadBrowsers: () => Promise<ReadonlyArray<DesktopBrowserApp>>;
} {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    browsers: current.browsers,
    loadBrowsers: ensureDesktopBrowsersLoaded,
  };
}
