import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

const unusedCloseCleanupThreadKeys = new Set<string>();

/** Marks a thread opened in the right panel so closing its unused tab attempts `deleteThread({ onlyIfUnused: true })`. */
export function markThreadForUnusedCloseCleanup(ref: ScopedThreadRef): void {
  unusedCloseCleanupThreadKeys.add(scopedThreadKey(ref));
}

/** Returns and clears whether `ref` should be deleted with `onlyIfUnused: true` when its right panel tab closes. */
export function consumeUnusedThreadCloseCleanup(ref: ScopedThreadRef): boolean {
  const key = scopedThreadKey(ref);
  if (!unusedCloseCleanupThreadKeys.has(key)) {
    return false;
  }
  unusedCloseCleanupThreadKeys.delete(key);
  return true;
}

/** Clears an unused close cleanup marker (for example if creation failed before opening). */
export function clearUnusedThreadCloseCleanup(ref: ScopedThreadRef): void {
  unusedCloseCleanupThreadKeys.delete(scopedThreadKey(ref));
}
