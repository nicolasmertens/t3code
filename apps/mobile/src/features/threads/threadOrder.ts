import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as ThreadOrder from "@t3tools/client-runtime/state/thread-order";
import { effectiveSnoozed, effectiveWaitingOn } from "@t3tools/client-runtime/state/thread-settled";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";

export {
  applyPendingThreadOrder,
  computeThreadMoveAvailability,
  createPendingThreadOrder,
  createThreadMovePlanner,
  reconcilePendingThreadOrder,
  threadOrderAfterMove,
  type OrderRow,
  type PendingThreadOrder,
  type ThreadMoveAvailability,
  type ThreadMoveDestination,
} from "@t3tools/client-runtime/state/thread-order";

export type ThreadDragSection = "pinned" | "active" | "waiting-on" | "snoozed" | "settled";

export function threadDropLifecycle(
  thread: EnvironmentThreadShell,
  section: "pinned" | "active",
  now: string,
) {
  if (section === "pinned") {
    return { pin: true, unpin: false, unsettle: false, unsnooze: false, clearWaitingOn: false };
  }
  return {
    pin: false,
    unpin: thread.pinnedAt != null,
    unsettle: thread.settledOverride === "settled",
    unsnooze: effectiveSnoozed(thread, { now }),
    clearWaitingOn: effectiveWaitingOn(thread),
  };
}

export function threadDragAction(
  source: ThreadDragSection,
  destination: ThreadDragSection,
  resolve = m,
) {
  if (destination === "waiting-on") return null;
  if (source === "waiting-on") {
    if (destination === "settled") return resolve(msg({ context: "verb, thread action" })`Settle`);
    if (destination === "pinned") return resolve(msg({ context: "verb, thread action" })`Pin`);
    if (destination === "snoozed") return null;
    return resolve(msg({ context: "verb, thread action" })`Stop waiting`);
  }
  return ThreadOrder.threadDragAction(source, destination, resolve);
}
