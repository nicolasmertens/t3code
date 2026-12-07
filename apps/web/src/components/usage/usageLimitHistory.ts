import type { LimitBurnSample } from "@t3tools/shared/usageLimits";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";

const STORAGE_KEY = "t3code:usage-limit-history:v1";
const MAX_SAMPLES_PER_CYCLE = 24;
const MAX_CYCLES = 64;
const EXPIRED_GRACE_MS = 60_000;
const MIN_DELTA = 1.0;

const BurnSampleSchema = Schema.Struct({
  elapsedPct: Schema.Number,
  remainingPct: Schema.Number,
});

const HistoryEntrySchema = Schema.Struct({
  resetsAtMs: Schema.Number,
  samples: Schema.Array(BurnSampleSchema),
});

const HistoryMapSchema = Schema.Record(Schema.String, HistoryEntrySchema);
type HistoryMap = Record<
  string,
  { readonly resetsAtMs: number; readonly samples: ReadonlyArray<LimitBurnSample> }
>;

export interface BurnDownSampleInput {
  readonly cycleKey: string;
  readonly resetsAtMs: number;
  readonly elapsedPct: number;
  readonly remainingPct: number;
}

let cachedRaw: string | null | undefined;
let cachedMap: HistoryMap = {};

function readRawStorage(): string | null {
  try {
    return typeof window !== "undefined" ? window.localStorage.getItem(STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

function readHistoryMap(): HistoryMap {
  const raw = readRawStorage();
  if (raw === null) {
    cachedRaw = null;
    cachedMap = {};
    return cachedMap;
  }
  if (raw === cachedRaw) {
    return cachedMap;
  }
  try {
    const parsed = getLocalStorageItem(STORAGE_KEY, HistoryMapSchema) ?? {};
    cachedRaw = raw;
    cachedMap = parsed;
    return parsed;
  } catch {
    cachedRaw = raw;
    cachedMap = {};
    return cachedMap;
  }
}

export function burnDownCycleKey(driver: string, windowId: string, resetsAtMs: number): string {
  return `${driver}:${windowId}:${Math.round(resetsAtMs / 60_000)}`;
}

export function readBurnDownHistory(
  cycleKey: string,
  resetsAtMs: number | null,
): readonly LimitBurnSample[] {
  if (resetsAtMs === null) return [];
  const entry = readHistoryMap()[cycleKey];
  if (!entry) return [];
  return entry.samples;
}

export function recordBurnDownSamples(
  entries: ReadonlyArray<BurnDownSampleInput>,
  now: number,
): void {
  if (entries.length === 0 || typeof window === "undefined") return;
  const current = readHistoryMap();
  const next: Record<
    string,
    { readonly resetsAtMs: number; readonly samples: readonly LimitBurnSample[] }
  > = {};

  for (const [key, entry] of Object.entries(current)) {
    if (entry.resetsAtMs >= now - EXPIRED_GRACE_MS) {
      next[key] = entry;
    }
  }

  let changed = Object.keys(next).length !== Object.keys(current).length;

  for (const input of entries) {
    if (!Number.isFinite(input.elapsedPct) || !Number.isFinite(input.remainingPct)) continue;
    if (input.elapsedPct <= 0.5 || input.elapsedPct >= 99.9) continue;

    const existing = next[input.cycleKey];
    const samples = existing?.samples ?? [];
    const last = samples[samples.length - 1];
    const deltaElapsed = last
      ? Math.abs(input.elapsedPct - last.elapsedPct)
      : Number.POSITIVE_INFINITY;
    const deltaRemaining = last
      ? Math.abs(input.remainingPct - last.remainingPct)
      : Number.POSITIVE_INFINITY;

    if (deltaElapsed < MIN_DELTA && deltaRemaining < MIN_DELTA) {
      continue;
    }

    const updated = [
      ...samples,
      {
        elapsedPct: Math.round(input.elapsedPct * 10) / 10,
        remainingPct: Math.round(input.remainingPct * 10) / 10,
      },
    ];
    const trimmed =
      updated.length > MAX_SAMPLES_PER_CYCLE
        ? updated.slice(updated.length - MAX_SAMPLES_PER_CYCLE)
        : updated;

    next[input.cycleKey] = {
      resetsAtMs: input.resetsAtMs,
      samples: trimmed,
    };
    changed = true;
  }

  if (!changed) return;

  const keys = Object.keys(next);
  if (keys.length > MAX_CYCLES) {
    const sortedKeys = keys.toSorted(
      (left, right) => (next[right]?.resetsAtMs ?? 0) - (next[left]?.resetsAtMs ?? 0),
    );
    for (const staleKey of sortedKeys.slice(MAX_CYCLES)) {
      delete next[staleKey];
    }
  }

  try {
    setLocalStorageItem(STORAGE_KEY, next, HistoryMapSchema);
    cachedRaw = readRawStorage();
    cachedMap = next;
  } catch (error) {
    console.error("Could not persist usage limit history.", error);
  }
}
