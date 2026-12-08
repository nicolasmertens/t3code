import { effectiveSnoozed, type ThreadSnoozeShell } from "./threadSettled.ts";

// Shared across hook instances so sidebar, header and menu actions invalidate each other.
const currentActions = new Map<string, symbol>();
const listeners = new Set<() => void>();
let actionSequence = 0;

/** Monotonic token captured when an undoable action starts so slower batches cannot replace newer notices. */
export function nextSequence(): number {
  actionSequence += 1;
  return actionSequence;
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify() {
  for (const listener of listeners) listener();
}

export function begin(kind: string, threadKey: string) {
  const key = JSON.stringify([kind, threadKey]);
  const token = Symbol();
  currentActions.set(key, token);
  notify();
  const isCurrent = () => currentActions.get(key) === token;
  return {
    isCurrent,
    finish: () => {
      if (isCurrent()) {
        currentActions.delete(key);
        notify();
      }
    },
  };
}

export function invalidate(kind: string, threadKey: string) {
  currentActions.delete(JSON.stringify([kind, threadKey]));
  notify();
}

export type ThreadUndoStep =
  | { readonly action: "unsettle"; readonly restoreUnsettledAt?: string | null }
  | { readonly action: "unsnooze" }
  /** `orderKey: null` restores a pin saved without a manual order; omitted pins at the top. */
  | { readonly action: "pin"; readonly orderKey?: string | null }
  | { readonly action: "reorderActive"; readonly orderKey: string }
  | { readonly action: "snooze"; readonly snoozedUntil: string };

export type ThreadUndoPlan = readonly [ThreadUndoStep, ...ThreadUndoStep[]];

export type BrowneThreadUndoStep =
  | ThreadUndoStep
  | { readonly action: "clearWaitingOn" }
  | { readonly action: "waitOn"; readonly reason?: string | null };

export type BrowneThreadUndoPlan = readonly [BrowneThreadUndoStep, ...BrowneThreadUndoStep[]];

export type ThreadUndoSource = {
  readonly pinnedAt?: string | null;
  readonly pinOrderKey?: string | null;
  readonly activeOrderKey?: string | null;
  readonly unsettledAt?: string | null;
  readonly waitingOnAt?: string | null;
  readonly waitingOnReason?: string | null;
} & Partial<ThreadSnoozeShell>;

export type ThreadUndoSnapshot = ThreadUndoSource;

export function planThreadUndo(
  action: "settle" | "snooze" | "unpin",
  thread?: ThreadUndoSource | null,
  options?: { readonly now?: string },
): ThreadUndoPlan {
  // @effect-diagnostics-next-line globalDate:off
  const now = options?.now ?? new Date().toISOString();
  const snoozedUntil =
    thread?.snoozedUntil != null &&
    effectiveSnoozed(
      {
        ...thread,
        hasPendingApprovals: thread.hasPendingApprovals ?? false,
        hasPendingUserInput: thread.hasPendingUserInput ?? false,
      },
      { now },
    )
      ? thread.snoozedUntil
      : null;
  if (action === "snooze") {
    if (snoozedUntil != null) {
      return [{ action: "snooze", snoozedUntil }];
    }
    return [{ action: "unsnooze" }];
  }
  const pin: ThreadUndoStep = {
    action: "pin",
    ...(thread != null ? { orderKey: thread.pinOrderKey ?? null } : {}),
  };
  // Pinning clears snooze on the server; restore it after restoring pin placement.
  const snooze = snoozedUntil != null ? [{ action: "snooze" as const, snoozedUntil }] : [];
  if (action === "unpin") return [pin, ...snooze];
  // Settling clears a manual active position; pinned threads are placed by their pin instead.
  const placement: ThreadUndoStep[] =
    thread?.pinnedAt != null
      ? [pin]
      : thread?.activeOrderKey != null
        ? [{ action: "reorderActive", orderKey: thread.activeOrderKey }]
        : [];
  const unsettle: ThreadUndoStep =
    thread == null
      ? { action: "unsettle" }
      : { action: "unsettle", restoreUnsettledAt: thread.unsettledAt ?? null };
  return [unsettle, ...placement, ...snooze];
}

export function planBrowneThreadUndo(
  action: "settle" | "snooze" | "unpin" | "waitOn",
  thread?: ThreadUndoSource | null,
  options?: { readonly now?: string },
): BrowneThreadUndoPlan {
  if (action === "waitOn") return [{ action: "clearWaitingOn" }];
  const basePlan = planThreadUndo(action, thread, options);
  if (action === "settle" && thread?.waitingOnAt != null) {
    return [
      ...basePlan,
      {
        action: "waitOn" as const,
        ...(thread.waitingOnReason === undefined ? {} : { reason: thread.waitingOnReason }),
      },
    ];
  }
  return basePlan;
}

/** True when a snooze restore failed because its prior wake time already elapsed. */
export function isExpiredSnoozeRestoreFailure(error: unknown, snoozedUntil: string): boolean {
  // @effect-diagnostics-next-line globalDate:off
  if (Date.parse(snoozedUntil) <= Date.now()) return true;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "cause" in error
        ? String((error as { readonly cause?: unknown }).cause)
        : String(error);
  return /is not in the future/i.test(message);
}

/**
 * True when a step cancelled a change that was still waiting to sync. The server never applied
 * it, so the rest of the plan has nothing to restore; see `restoresAfterDeviceCancel`.
 */
export function cancelledOnDevice(value: unknown): boolean {
  return typeof value === "object" && value !== null && "cancelledOnDevice" in value;
}

/**
 * Whether a step still runs after the change it undoes was cancelled on the device. Only a
 * snooze can: the cancelled settle replaced a snooze queued on the device, which went with it.
 * `current` is the thread as shown now; a snooze it still holds needs nothing.
 */
export function restoresAfterDeviceCancel(
  step: BrowneThreadUndoStep,
  current: { readonly snoozedUntil?: string | null } | null | undefined,
): boolean {
  return step.action === "snooze" && current?.snoozedUntil !== step.snoozedUntil;
}

export async function executeThreadUndo<Result, Step extends BrowneThreadUndoStep = ThreadUndoStep>(
  plan: readonly [Step, ...Step[]],
  execute: (step: Step) => Promise<Result>,
  succeeded: (result: Result) => boolean,
): Promise<Result> {
  let result = await execute(plan[0]);
  for (const step of plan.slice(1)) {
    if (!succeeded(result)) return result;
    const current: BrowneThreadUndoStep = step;
    // A snooze can expire before Undo runs, and the server rejects an expired restore.
    // @effect-diagnostics-next-line globalDate:off
    if (current.action === "snooze" && Date.parse(current.snoozedUntil) <= Date.now()) continue;
    result = await execute(step);
  }
  return result;
}
