// @effect-diagnostics nodeBuiltinImport:off globalDate:off - tests persistence across restarts with explicit epoch-ms clock.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DirectApnsService from "../push/DirectApnsService.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import type { ExternalRouterHealthRecord } from "./quotaWarningEngine.ts";
import type { QuotaWarningIo } from "./quotaWarningIo.ts";
import * as QuotaWarningService from "./QuotaWarningService.ts";

const ENV_ID = EnvironmentId.make("env-quota-test");
const BASE_MS = Date.parse("2026-12-06T18:00:00.000Z"); // 1:00 PM ET
const RESETS_AT_4H = new Date(BASE_MS + 4 * 60 * 60_000).toISOString();

function makeAgyProvider(input: {
  readonly instanceId: string;
  readonly displayName: string;
  readonly usedPercent: number;
  readonly resetsAt: string;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make("antigravity"),
    displayName: input.displayName,
    enabled: true,
    installed: true,
    version: "1.5.25",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: new Date(BASE_MS).toISOString(),
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: new Date(BASE_MS).toISOString(),
      windows: [
        {
          id: "claude",
          kind: "session",
          label: "Claude / GPT",
          usedPercent: input.usedPercent,
          resetsAt: input.resetsAt,
          windowDurationMins: 5 * 60,
        },
      ],
    },
  };
}

function makeHarnessLayer(input: {
  readonly baseDir: string;
  readonly providersRef: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly sourcesRef: Ref.Ref<ReadonlyArray<UsageLimitSourceSnapshot>>;
  readonly routerHealthBox: {
    current: Readonly<Record<string, ExternalRouterHealthRecord>> | null;
  };
  readonly apnsAlerts: Array<{
    readonly title: string;
    readonly body: string;
    readonly collapseKey: string;
  }>;
  readonly charlieAlerts: Array<string>;
  readonly nowMs: () => number;
  readonly backgroundLoops?: boolean;
  readonly providerStream?: Stream.Stream<ReadonlyArray<ServerProvider>>;
  readonly onSend?: () => void;
}) {
  const providerLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
    getProviders: Ref.get(input.providersRef),
    refresh: () => Ref.get(input.providersRef),
    refreshInstance: () => Ref.get(input.providersRef),
    reloadSecretsAndRefresh: () => Ref.get(input.providersRef),
    applySecretAndRefresh: () => Ref.get(input.providersRef),
    refreshAfterUpdate: () => Ref.get(input.providersRef),
    refreshWorkspaceSnapshot: () => Ref.get(input.providersRef),
    invalidateModelCaches: () => Effect.void,
    refreshModelCatalog: Effect.void,
    getProviderMaintenanceCapabilitiesForInstance: (_instanceId, provider) =>
      Effect.succeed(
        makeManualOnlyProviderMaintenanceCapabilities({ provider, packageName: null }),
      ),
    setProviderMaintenanceActionState: () => Ref.get(input.providersRef),
    streamChanges: input.providerStream ?? Stream.empty,
  });

  const sourcesLayer = Layer.succeed(UsageLimitSources.UsageLimitSources, {
    current: Ref.get(input.sourcesRef),
    streamChanges: Stream.empty,
    refresh: Effect.void,
    consumeResetCredit: () =>
      Effect.die(new Error("consumeResetCredit not used in QuotaWarningService test")),
  });

  const directApnsLayer = Layer.succeed(DirectApnsService.DirectApnsService, {
    isConfigured: true,
    registerDevice: () => Effect.succeed({ ok: true as const }),
    unregisterDevice: () => Effect.succeed({ ok: true as const }),
    registerLiveActivity: () => Effect.succeed({ ok: true as const }),
    getSnapshot: () => Effect.succeed({ aggregate: null }),
    publishThreadState: () => Effect.void,
    dismissThreadNotifications: () => Effect.void,
    sendSystemAlert: (alert) =>
      Effect.sync(() => {
        input.apnsAlerts.push({
          title: alert.title,
          body: alert.body,
          collapseKey: alert.collapseKey,
        });
        return { sent: 1, failed: 0 };
      }),
  });

  const identityLayer = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(ENV_ID),
  });

  const io: QuotaWarningIo = {
    fetchRouterHealth: async () => input.routerHealthBox.current,
    sendCharlieWhatsApp: async (text) => {
      input.charlieAlerts.push(text);
      input.onSend?.();
      return true;
    },
  };

  return QuotaWarningService.make({
    io,
    enabled: true,
    charlieEnabled: true,
    now: input.nowMs,
    tickInterval: Duration.hours(24),
    routerPollMinIntervalMs: 0,
    backgroundLoops: input.backgroundLoops ?? false,
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), input.baseDir).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
        providerLayer,
        sourcesLayer,
        directApnsLayer,
        identityLayer,
      ),
    ),
  );
}

describe("QuotaWarningService", () => {
  it.effect(
    "boots without alert storm, fires once across APNs and Charlie WA, deduplicates across restart, and coordinates macmini cooldowns",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "quota-warn-svc-" });
        const resetsAt = RESETS_AT_4H;

        const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>([
          makeAgyProvider({
            instanceId: "antigravity",
            displayName: "Antigravity",
            usedPercent: 80, // already <25% left at boot -> seeded silently
            resetsAt,
          }),
          makeAgyProvider({
            instanceId: "antigravity_max_antigravity",
            displayName: "Max Antigravity",
            usedPercent: 10,
            resetsAt,
          }),
        ]);
        const sourcesRef = yield* Ref.make<ReadonlyArray<UsageLimitSourceSnapshot>>([]);
        const routerHealthBox: {
          current: Readonly<Record<string, ExternalRouterHealthRecord>> | null;
        } = {
          current: {
            anthropic: { provider: "anthropic", state: "healthy", until: 0 },
          },
        };
        const apnsAlerts: Array<{ title: string; body: string; collapseKey: string }> = [];
        const charlieAlerts: Array<string> = [];
        let clockMs = BASE_MS;

        const runOnce = () =>
          makeHarnessLayer({
            baseDir,
            providersRef,
            sourcesRef,
            routerHealthBox,
            apnsAlerts,
            charlieAlerts,
            nowMs: () => clockMs,
          });

        const service1 = yield* runOnce();
        // Wait briefly for initial parked/scoped evaluation OR call evaluateNow directly.
        const initialAlerts = yield* service1.evaluateNow;
        assert.equal(initialAlerts.length, 0);
        assert.equal(apnsAlerts.length, 0);
        assert.equal(charlieAlerts.length, 0);

        const st1 = yield* service1.getStatus;
        assert.isTrue(st1.bootstrapped);
        assert.equal(st1.trackedAccounts, 2);

        // Drop Antigravity to 91% used (9% left) -> fires low_10 once to BOTH APNs and Charlie WA.
        clockMs += 60_000;
        yield* Ref.set(providersRef, [
          makeAgyProvider({
            instanceId: "antigravity",
            displayName: "Antigravity",
            usedPercent: 91,
            resetsAt,
          }),
          makeAgyProvider({
            instanceId: "antigravity_max_antigravity",
            displayName: "Max Antigravity",
            usedPercent: 10,
            resetsAt,
          }),
        ]);
        const dropAlerts = yield* service1.evaluateNow;
        assert.equal(dropAlerts.length, 1);
        assert.equal(apnsAlerts.length, 1);
        assert.equal(charlieAlerts.length, 1);
        assert.include(charlieAlerts[0] ?? "", "[Quota]");
        assert.include(apnsAlerts[0]?.body ?? "", "Max Antigravity has 90% left.");

        // Restart service against the same stateDir: persisted store prevents duplicate alerts.
        const statePath = NodePath.join(baseDir, "userdata", "quota-warnings.json");
        const exists = yield* Effect.promise(() =>
          NodeFSP.access(statePath)
            .then(() => true)
            .catch(() => false),
        );
        assert.isTrue(exists);

        const service2 = yield* runOnce();
        clockMs += 60_000;
        const afterRestart = yield* service2.evaluateNow;
        assert.equal(afterRestart.length, 0);
        assert.equal(apnsAlerts.length, 1);
        assert.equal(charlieAlerts.length, 1);

        // macmini enters cooldown with cooldown_alerted_until set -> APNs fires, Charlie WA is skipped (macmini sent it).
        clockMs += 60_000;
        const untilSec = Math.floor((clockMs + 3_600_000) / 1_000);
        routerHealthBox.current = {
          anthropic: {
            provider: "anthropic",
            state: "cooldown",
            until: untilSec,
            reason: "weekly limit",
            cooldown_alerted_until: untilSec,
          },
        };
        const cdEnter = yield* service2.evaluateNow;
        assert.equal(cdEnter.length, 1);
        assert.equal(cdEnter[0]?.kind, "cooldown_entered");
        assert.equal(apnsAlerts.length, 2);
        assert.equal(charlieAlerts.length, 1);

        // Transient SSH outage (null) does NOT emit cooldown_exited.
        clockMs += 60_000;
        routerHealthBox.current = null;
        const sshErr = yield* service2.evaluateNow;
        assert.equal(sshErr.length, 0);
        assert.equal(apnsAlerts.length, 2);

        // macmini recovers -> APNs fires cooldown_exited once (macmini handles Charlie WA).
        clockMs += 3_700_000;
        routerHealthBox.current = {
          anthropic: { provider: "anthropic", state: "healthy", until: 0 },
        };
        const cdExit = yield* service2.evaluateNow;
        assert.equal(cdExit.length, 1);
        assert.equal(cdExit[0]?.kind, "cooldown_exited");
        assert.equal(apnsAlerts.length, 3);
        assert.equal(charlieAlerts.length, 1);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("reacts to ProviderRegistry streamChanges when background loops are active", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "quota-warn-stream-" });
      const streamQueue = yield* Queue.unbounded<ReadonlyArray<ServerProvider>>();
      let resolveNotified: (() => void) | null = null;
      const notified = new Promise<void>((resolve) => {
        resolveNotified = resolve;
      });
      const initialProviders: ReadonlyArray<ServerProvider> = [
        makeAgyProvider({
          instanceId: "antigravity",
          displayName: "Antigravity",
          usedPercent: 10,
          resetsAt: RESETS_AT_4H,
        }),
      ];
      const providersRef = yield* Ref.make(initialProviders);
      const sourcesRef = yield* Ref.make<ReadonlyArray<UsageLimitSourceSnapshot>>([]);
      const routerHealthBox: {
        current: Readonly<Record<string, ExternalRouterHealthRecord>> | null;
      } = { current: {} };
      const apnsAlerts: Array<{ title: string; body: string; collapseKey: string }> = [];
      const charlieAlerts: Array<string> = [];

      const service = yield* makeHarnessLayer({
        baseDir,
        providersRef,
        sourcesRef,
        routerHealthBox,
        apnsAlerts,
        charlieAlerts,
        nowMs: () => BASE_MS,
        backgroundLoops: true,
        providerStream: Stream.fromQueue(streamQueue),
        onSend: () => {
          resolveNotified?.();
        },
      });

      // Seed initial state synchronously so the background loop cannot race bootstrap.
      yield* service.evaluateNow;
      assert.equal(apnsAlerts.length, 0);

      const nextProviders: ReadonlyArray<ServerProvider> = [
        makeAgyProvider({
          instanceId: "antigravity",
          displayName: "Antigravity",
          usedPercent: 92,
          resetsAt: RESETS_AT_4H,
        }),
      ];
      yield* Ref.set(providersRef, nextProviders);
      yield* Queue.offer(streamQueue, nextProviders);
      yield* Effect.promise(() => notified);

      assert.equal(apnsAlerts.length, 1);
      assert.equal(charlieAlerts.length, 1);
      assert.include(apnsAlerts[0]?.title ?? "", "Quota 8% left");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
