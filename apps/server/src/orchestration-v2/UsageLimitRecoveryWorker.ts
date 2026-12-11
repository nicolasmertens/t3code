import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveAutoFallbackModelSelection } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;
const MAX_AUTO_FAILOVER_AGE_MS = 30 * 60 * 1000;
const MAX_CONSECUTIVE_AUTO_FAILOVERS = 2;
const MAX_TRACKED_FAILOVER_ENTRIES = 500;

interface FailoverChainState {
  readonly count: number;
  readonly lastFailedAtMs: number;
  readonly triedInstanceIds: ReadonlySet<string>;
}

function rememberBoundedSet(set: Set<string>, key: string): void {
  if (set.has(key)) return;
  set.add(key);
  if (set.size > MAX_TRACKED_FAILOVER_ENTRIES) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_TRACKED_FAILOVER_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const attemptedFailoverRuns = new Set<string>();
  const failoverChains = new Map<ThreadId, FailoverChainState>();
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const autoFailoverEnabled = preferences.autoFailoverLimitedThreads === true;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      ...(autoFailoverEnabled ? { autoFailover: true } : {}),
    });
    const providers =
      autoFailoverEnabled && Option.isSome(providerRegistry)
        ? yield* providerRegistry.value.getProviders
        : null;
    let acted = false;
    for (const thread of candidates) {
      if (
        autoFailoverEnabled &&
        providers !== null &&
        providers.length > 0 &&
        thread.latestRunId !== null &&
        thread.archivedAt === null &&
        thread.settledOverride !== "settled" &&
        thread.pendingRuntimeRequest === null
      ) {
        const failedAtMs = DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);
        const runKey = `${thread.id}:${thread.latestRunId}`;
        if (nowMs - failedAtMs <= MAX_AUTO_FAILOVER_AGE_MS && !attemptedFailoverRuns.has(runKey)) {
          const previousChain = failoverChains.get(thread.id);
          const activeChain =
            previousChain && nowMs - previousChain.lastFailedAtMs <= MAX_AUTO_FAILOVER_AGE_MS
              ? previousChain
              : undefined;
          if ((activeChain?.count ?? 0) < MAX_CONSECUTIVE_AUTO_FAILOVERS) {
            const projectFallback =
              resolveProjectSettings(preferences, thread.projectId).settings
                .fallbackModelSelection ??
              preferences.fallbackModelSelection ??
              null;
            const alternative = resolveAutoFallbackModelSelection({
              exhaustedSelection: thread.modelSelection,
              fallbackSelection: projectFallback,
              providers,
              settings: preferences,
              projectId: thread.projectId,
              now: nowMs,
              excludeInstanceIds: new Set([
                thread.modelSelection.instanceId,
                ...(activeChain?.triedInstanceIds ?? []),
              ]),
            });
            rememberBoundedSet(attemptedFailoverRuns, runKey);
            if (alternative !== null) {
              const nextAttempt = (activeChain?.count ?? 0) + 1;
              setBoundedMap(failoverChains, thread.id, {
                count: nextAttempt,
                lastFailedAtMs: failedAtMs,
                triedInstanceIds: new Set([
                  ...(activeChain?.triedInstanceIds ?? []),
                  thread.modelSelection.instanceId,
                ]),
              });
              acted = true;
              const failoverCommand: OrchestrationV2Command = {
                type: "message.dispatch",
                commandId: CommandId.make(`limit-failover:${thread.id}:${thread.latestRunId}`),
                messageId: MessageId.make(`limit-failover:${thread.id}:${thread.latestRunId}`),
                threadId: thread.id,
                manualContinuationOfRunId: thread.latestRunId,
                modelSelection: alternative.selection,
                text: "",
                attachments: [],
                dispatchMode: { type: "start_immediately" },
                createdBy: "agent",
                creationSource: "server",
              };
              yield* Effect.logInfo("orchestration-v2.limit-recovery.auto-failover", {
                threadId: thread.id,
                runId: thread.latestRunId,
                from: thread.modelSelection,
                to: alternative.selection,
                reason: alternative.reason,
                attempt: nextAttempt,
              });
              yield* threads.dispatch(failoverCommand).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("orchestration-v2.limit-recovery.failover-dispatch-failed", {
                    threadId: thread.id,
                    cause,
                  }),
                ),
              );
              continue;
            }
          }
        }
      }
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
