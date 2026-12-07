// @effect-diagnostics nodeBuiltinImport:off globalDate:off - atomic state store and periodic scheduler use node:fs/promises and Date.now().
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DirectApnsService from "../push/DirectApnsService.ts";
import { forkParked } from "../serverActivation.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import {
  createEmptyQuotaWarningStore,
  evaluateQuotaWarnings,
  type QuotaWarningEvent,
  type QuotaWarningStoreFile,
  type RecordedQuotaAlert,
  type StoredCooldownWarningState,
  type StoredWindowWarningState,
} from "./quotaWarningEngine.ts";
import { defaultQuotaWarningIo, type QuotaWarningIo } from "./quotaWarningIo.ts";

const TICK_INTERVAL = Duration.minutes(5);
const DEFAULT_ROUTER_POLL_MIN_INTERVAL_MS = 60_000;
const STORE_FILE_NAME = "quota-warnings.json";

export interface QuotaWarningStatusSnapshot {
  readonly enabled: boolean;
  readonly charlieEnabled: boolean;
  readonly apnsConfigured: boolean;
  readonly bootstrapped: boolean;
  readonly trackedAccounts: number;
  readonly trackedWindows: number;
  readonly lastEvaluatedAt: string | null;
  readonly windows: Record<string, StoredWindowWarningState>;
  readonly routerCooldowns: Record<string, StoredCooldownWarningState>;
  readonly recentAlerts: ReadonlyArray<RecordedQuotaAlert>;
}

export interface QuotaWarningServiceShape {
  readonly getStatus: Effect.Effect<QuotaWarningStatusSnapshot>;
  readonly evaluateNow: Effect.Effect<ReadonlyArray<QuotaWarningEvent>>;
}

export interface QuotaWarningServiceOptions {
  readonly io?: QuotaWarningIo;
  readonly enabled?: boolean;
  readonly charlieEnabled?: boolean;
  readonly now?: () => number;
  readonly tickInterval?: Duration.Input;
  readonly routerPollMinIntervalMs?: number;
  readonly seedOnFirstRun?: boolean;
  readonly backgroundLoops?: boolean;
}

class QuotaWarningIoError extends Schema.TaggedError<
  QuotaWarningIoError,
  { readonly brand: unique symbol }
>()("QuotaWarningIoError", {
  detail: Schema.String,
}) {}

async function readStore(filePath: string): Promise<QuotaWarningStoreFile> {
  try {
    const raw = await NodeFSP.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<QuotaWarningStoreFile>;
    if (
      parsed.version === 1 &&
      typeof parsed.bootstrapped === "boolean" &&
      parsed.windows &&
      typeof parsed.windows === "object" &&
      parsed.routerCooldowns &&
      typeof parsed.routerCooldowns === "object"
    ) {
      return {
        version: 1,
        bootstrapped: parsed.bootstrapped,
        windows: parsed.windows,
        routerCooldowns: parsed.routerCooldowns,
        recentAlerts: Array.isArray(parsed.recentAlerts) ? parsed.recentAlerts : [],
      };
    }
  } catch {
    // Missing or unreadable store falls back to an empty initial state.
  }
  return createEmptyQuotaWarningStore();
}

async function writeStore(filePath: string, store: QuotaWarningStoreFile): Promise<void> {
  const tmp = `${filePath}.${process.pid}.tmp`;
  await NodeFSP.writeFile(tmp, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await NodeFSP.chmod(tmp, 0o600);
  await NodeFSP.rename(tmp, filePath);
}

function resolveEnabled(
  options: QuotaWarningServiceOptions,
  apnsConfigured: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (options.enabled !== undefined) return options.enabled;
  const raw = env.T3CODE_QUOTA_WARNINGS_ENABLED?.trim().toLowerCase();
  if (raw === "0" || raw === "false") return false;
  if (env.VITEST) return false;
  if (raw === "1" || raw === "true") return true;
  return apnsConfigured;
}

function resolveCharlieEnabled(
  options: QuotaWarningServiceOptions,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (options.charlieEnabled !== undefined) return options.charlieEnabled;
  const raw = env.T3CODE_QUOTA_WARNINGS_CHARLIE_ENABLED?.trim().toLowerCase();
  return raw !== "0" && raw !== "false";
}

export class QuotaWarningService extends Context.Service<
  QuotaWarningService,
  QuotaWarningServiceShape
>()("t3/browne/QuotaWarningService") {}

export const make = Effect.fn("QuotaWarningService.make")(function* (
  options: QuotaWarningServiceOptions = {},
) {
  const config = yield* ServerConfig.ServerConfig;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const sources = yield* UsageLimitSources.UsageLimitSources;
  const directApns = yield* DirectApnsService.DirectApnsService;
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;

  const io = options.io ?? defaultQuotaWarningIo;
  const now = options.now ?? (() => Date.now());
  const enabled = resolveEnabled(options, directApns.isConfigured);
  const charlieEnabled = resolveCharlieEnabled(options);
  const routerPollMinIntervalMs =
    options.routerPollMinIntervalMs ?? DEFAULT_ROUTER_POLL_MIN_INTERVAL_MS;
  const storePath = NodePath.join(config.stateDir, STORE_FILE_NAME);

  let store: QuotaWarningStoreFile = yield* Effect.promise(() => readStore(storePath));
  let trackedAccounts = 0;
  let trackedWindows = 0;
  let lastEvaluatedAtMs: number | null = null;
  let lastRouterPollMs = 0;

  const evalLock = Semaphore.makeUnsafe(1);

  const deliverAlert = Effect.fn("QuotaWarningService.deliverAlert")(function* (
    alert: QuotaWarningEvent,
    environmentId: EnvironmentId,
  ) {
    if (alert.channels.apns && directApns.isConfigured) {
      yield* directApns
        .sendSystemAlert({
          environmentId,
          title: alert.title,
          body: alert.body,
          collapseKey: alert.collapseKey,
          category: `quota_${alert.kind}`,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("quota-warnings.apns-send-failed", {
              key: alert.key,
              kind: alert.kind,
              cause,
            }),
          ),
        );
    }
    if (alert.channels.charlie && charlieEnabled) {
      const sent = yield* Effect.tryPromise({
        try: () => io.sendCharlieWhatsApp(alert.charlieBody),
        catch: (cause) => new QuotaWarningIoError({ detail: String(cause) }),
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("quota-warnings.charlie-send-failed", {
            key: alert.key,
            kind: alert.kind,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );
      if (!sent) {
        yield* Effect.logWarning("quota-warnings.charlie-send-rejected", {
          key: alert.key,
          kind: alert.kind,
        });
      }
    }
  });

  const runEvaluation = (forceRouterPoll: boolean) =>
    evalLock.withPermit(
      Effect.gen(function* () {
        if (!enabled) {
          return [] as ReadonlyArray<QuotaWarningEvent>;
        }
        const nowMs = now();
        const shouldPollRouter =
          forceRouterPoll ||
          lastRouterPollMs === 0 ||
          nowMs - lastRouterPollMs >= routerPollMinIntervalMs;
        const [providerSnapshots, sourceSnapshots, routerHealth, environmentId] = yield* Effect.all(
          [
            providers.getProviders,
            sources.current,
            shouldPollRouter
              ? Effect.tryPromise({
                  try: () => io.fetchRouterHealth(),
                  catch: (cause) => new QuotaWarningIoError({ detail: String(cause) }),
                }).pipe(Effect.orElseSucceed(() => null))
              : Effect.succeed(null),
            environment.getEnvironmentId,
          ],
        );
        if (shouldPollRouter) {
          lastRouterPollMs = nowMs;
        }

        const result = evaluateQuotaWarnings(
          store,
          {
            providers: providerSnapshots,
            sources: sourceSnapshots,
            routerHealth,
            nowMs,
          },
          options.seedOnFirstRun !== undefined ? { seedOnFirstRun: options.seedOnFirstRun } : {},
        );
        store = result.nextState;
        trackedAccounts = result.trackedAccounts;
        trackedWindows = result.trackedWindows;
        lastEvaluatedAtMs = nowMs;

        // Persist before delivering alerts so failed/restarted runs never double-alert.
        yield* Effect.tryPromise({
          try: () => writeStore(storePath, store),
          catch: (cause) => new QuotaWarningIoError({ detail: String(cause) }),
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("quota-warnings.persist-failed", { storePath, cause }),
          ),
        );

        for (const alert of result.alerts) {
          yield* deliverAlert(alert, environmentId);
        }

        return result.alerts;
      }),
    );

  if (enabled && options.backgroundLoops !== false) {
    const tickInterval = options.tickInterval ?? TICK_INTERVAL;
    yield* forkParked(
      runEvaluation(true).pipe(
        Effect.catchCause((cause) => Effect.logWarning("quota-warnings.tick-failed", { cause })),
        Effect.repeat(Schedule.spaced(tickInterval)),
      ),
    );
    yield* forkParked(
      Stream.merge(
        Stream.map(providers.streamChanges, () => undefined),
        Stream.map(sources.streamChanges, () => undefined),
      ).pipe(
        Stream.debounce(Duration.millis(500)),
        Stream.runForEach(() =>
          runEvaluation(false).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("quota-warnings.stream-failed", { cause }),
            ),
            Effect.asVoid,
          ),
        ),
      ),
    );
  }

  return QuotaWarningService.of({
    getStatus: Effect.sync(() => ({
      enabled,
      charlieEnabled,
      apnsConfigured: directApns.isConfigured,
      bootstrapped: store.bootstrapped,
      trackedAccounts,
      trackedWindows,
      lastEvaluatedAt:
        lastEvaluatedAtMs !== null
          ? DateTime.formatIso(DateTime.makeUnsafe(lastEvaluatedAtMs))
          : null,
      windows: store.windows,
      routerCooldowns: store.routerCooldowns,
      recentAlerts: store.recentAlerts,
    })),
    evaluateNow: runEvaluation(true),
  });
});

export const layer = Layer.effect(QuotaWarningService, make());
