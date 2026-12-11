import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ServerProvider,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number | null) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    projectId: ProjectId.make("project:limited"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("antigravity_max_antigravity"),
      model: "gemini-pro-orchestrator-neon",
    },
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt:
      resetAgoMs === null ? null : DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });
});

const makeAntigravityProvider = (input: {
  readonly instanceId: string;
  readonly displayName: string;
  readonly usedPercent: number;
}): ServerProvider => ({
  driver: ProviderDriverKind.make("antigravity"),
  instanceId: ProviderInstanceId.make(input.instanceId),
  displayName: input.displayName,
  enabled: true,
  installed: true,
  version: "1.5.22",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
  slashCommands: [],
  skills: [],
  models: [
    {
      slug: "gemini-pro-orchestrator-neon",
      name: "Orchestrator (Neon)",
      isCustom: false,
      capabilities: null,
    },
  ],
  usageLimits: {
    checkedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
    windows: [
      {
        id: "gemini-weekly",
        kind: "weekly",
        label: "Gemini Models · Weekly",
        usedPercent: input.usedPercent,
        resetsAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs + HOUR_MS)),
      },
    ],
  },
});

describe("UsageLimitRecoveryWorker auto-failover", () => {
  it.effect(
    "auto-switches a recently failed thread (even without resetAt) to a healthy sibling",
    () =>
      Effect.gen(function* () {
        const dispatches = yield* Queue.unbounded<ModelSelection>();
        const candidate = failedThread(1_000, null);
        const settingsValue = {
          ...DEFAULT_SERVER_SETTINGS,
          autoFailoverLimitedThreads: true,
          autoResumeLimitedThreads: false,
          snoozeLimitedThreads: false,
          providerInstances: {
            ...DEFAULT_SERVER_SETTINGS.providerInstances,
            antigravity: { driver: ProviderDriverKind.make("antigravity"), enabled: true },
            antigravity_max_antigravity: {
              driver: ProviderDriverKind.make("antigravity"),
              enabled: true,
            },
          },
        };
        const providers = [
          makeAntigravityProvider({
            instanceId: "antigravity_max_antigravity",
            displayName: "Max Antigravity",
            usedPercent: 100,
          }),
          makeAntigravityProvider({
            instanceId: "antigravity",
            displayName: "Antigravity",
            usedPercent: 40,
          }),
        ];
        const layer = UsageLimitRecoveryWorker.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Scheduler.layer,
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getLimitRecoveryCandidates: () => Effect.succeed([candidate]),
                getLimitRecoveryWakeAt: () => Effect.succeed(null),
              }),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                dispatch: (command) =>
                  command.type === "message.dispatch" && command.modelSelection !== undefined
                    ? Queue.offer(dispatches, command.modelSelection).pipe(Effect.as({} as never))
                    : Effect.succeed({} as never),
              }),
              Layer.mock(Orchestrator.OrchestratorV2)({
                streamDomainEvents: Stream.empty,
              }),
              Layer.mock(ServerSettings.ServerSettingsService)({
                getSettings: Effect.succeed(settingsValue),
                streamChanges: Stream.never,
              }),
              Layer.mock(ProviderRegistry.ProviderRegistry)({
                getProviders: Effect.succeed(providers),
              }),
            ),
          ),
        );
        yield* TestClock.setTime(nowMs);
        yield* Effect.gen(function* () {
          const dispatched = yield* Queue.take(dispatches);
          assert.deepEqual(dispatched, {
            instanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-pro-orchestrator-neon",
          });
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("caps consecutive auto-failovers at 2 and skips previously tried instances", () =>
    Effect.gen(function* () {
      const dispatches = yield* Queue.unbounded<{
        readonly instanceId: ProviderInstanceId;
        readonly runId: RunId | undefined;
      }>();
      const events = yield* Queue.unbounded<never>();
      let currentCandidate = {
        ...failedThread(1_000, -HOUR_MS),
        latestRunId: RunId.make("run:1"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("antigravity_max_antigravity"),
          model: "gemini-pro-orchestrator-neon",
        },
      };
      const settingsValue = {
        ...DEFAULT_SERVER_SETTINGS,
        autoFailoverLimitedThreads: true,
        autoResumeLimitedThreads: false,
        snoozeLimitedThreads: false,
        providerInstances: {
          ...DEFAULT_SERVER_SETTINGS.providerInstances,
          antigravity_max_antigravity: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: true,
          },
          antigravity: { driver: ProviderDriverKind.make("antigravity"), enabled: true },
          antigravity_backup: { driver: ProviderDriverKind.make("antigravity"), enabled: true },
          antigravity_extra: { driver: ProviderDriverKind.make("antigravity"), enabled: true },
        },
      };
      const providers = [
        makeAntigravityProvider({
          instanceId: "antigravity_max_antigravity",
          displayName: "Max",
          usedPercent: 100,
        }),
        makeAntigravityProvider({
          instanceId: "antigravity",
          displayName: "Primary",
          usedPercent: 20,
        }),
        makeAntigravityProvider({
          instanceId: "antigravity_backup",
          displayName: "Backup",
          usedPercent: 30,
        }),
        makeAntigravityProvider({
          instanceId: "antigravity_extra",
          displayName: "Extra",
          usedPercent: 10,
        }),
      ];
      const layer = UsageLimitRecoveryWorker.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getLimitRecoveryCandidates: () => Effect.succeed([currentCandidate]),
              getLimitRecoveryWakeAt: () => Effect.succeed(null),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: (command) =>
                command.type === "message.dispatch" && command.modelSelection !== undefined
                  ? Queue.offer(dispatches, {
                      instanceId: command.modelSelection.instanceId,
                      runId: command.manualContinuationOfRunId,
                    }).pipe(Effect.as({} as never))
                  : Effect.succeed({} as never),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              streamDomainEvents: Stream.fromQueue(events),
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed(settingsValue),
              streamChanges: Stream.never,
            }),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed(providers),
            }),
          ),
        ),
      );
      yield* TestClock.setTime(nowMs);
      yield* Effect.gen(function* () {
        const first = yield* Queue.take(dispatches);
        assert.equal(first.runId, RunId.make("run:1"));
        assert.equal(first.instanceId, ProviderInstanceId.make("antigravity_extra"));

        currentCandidate = {
          ...currentCandidate,
          latestRunId: RunId.make("run:2"),
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity_extra"),
            model: "gemini-pro-orchestrator-neon",
          },
        };
        yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
        yield* TestClock.adjust("5 seconds");
        const second = yield* Queue.take(dispatches);
        assert.equal(second.runId, RunId.make("run:2"));
        assert.equal(second.instanceId, ProviderInstanceId.make("antigravity"));

        // 3rd consecutive failure on same chain stops auto-failover.
        currentCandidate = {
          ...currentCandidate,
          latestRunId: RunId.make("run:3"),
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-pro-orchestrator-neon",
          },
        };
        yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
        yield* TestClock.adjust("10 seconds");
        assert.equal(yield* Queue.size(dispatches), 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("falls through to arming reset when autoFailoverLimitedThreads is false", () =>
    Effect.gen(function* () {
      const armed = yield* Queue.unbounded<RunId>();
      const candidate = failedThread(1_000, -HOUR_MS);
      const settingsValue = {
        ...DEFAULT_SERVER_SETTINGS,
        autoFailoverLimitedThreads: false,
        autoResumeLimitedThreads: true,
        snoozeLimitedThreads: false,
      };
      const layer = UsageLimitRecoveryWorker.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getLimitRecoveryCandidates: () => Effect.succeed([candidate]),
              getLimitRecoveryWakeAt: () => Effect.succeed(null),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({}),
            Layer.mock(Orchestrator.OrchestratorV2)({
              streamDomainEvents: Stream.empty,
              autoArmLimitRecovery: (input) =>
                Queue.offer(armed, input.limitRecovery.runId).pipe(Effect.as({} as never)),
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed(settingsValue),
              streamChanges: Stream.never,
            }),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed([
                makeAntigravityProvider({
                  instanceId: "antigravity",
                  displayName: "Primary",
                  usedPercent: 10,
                }),
              ]),
            }),
          ),
        ),
      );
      yield* TestClock.setTime(nowMs);
      yield* Effect.gen(function* () {
        assert.equal(yield* Queue.take(armed), RunId.make("run:limited"));
      }).pipe(Effect.provide(layer));
    }),
  );
});
