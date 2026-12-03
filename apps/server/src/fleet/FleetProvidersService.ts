// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalDateInEffect:off - Samples are plain epoch-ms records.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { FleetProvidersInput, FleetProvidersResult } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import {
  type CatalogEntry,
  hostCatalogEntries,
  parseManifestHosts,
  type PassiveTurn,
  type Sample,
  STATIC_CATALOG,
  summarizeEntry,
} from "./fleetProviderCatalog.ts";
import { runHealth, runProbe } from "./fleetProviderProbes.ts";

/**
 * Fleet providers health. Hybrid (Nick, 2026-12-02): free checks for everything every 5 minutes,
 * one small streamed test call per hour for paid APIs, real Browne turns for subscriptions, which
 * are never test-called. Samples live in a JSONL file in the state dir.
 */

const HEALTH_INTERVAL = Duration.minutes(5);
const PROBE_INTERVAL = Duration.hours(1);
const REFRESH_COOLDOWN_MS = 30_000;
const RETENTION_MS = 8 * 24 * 3_600_000;
const FLEET_MANIFEST_PATH =
  "/home/nico/.t3/projects/fleet-architecture/registry/fleet-manifest.yaml";

async function readSamples(filePath: string, since: number): Promise<Sample[]> {
  try {
    const raw = await NodeFSP.readFile(filePath, "utf8");
    return raw.split("\n").flatMap((line) => {
      if (!line.trim()) return [];
      try {
        const sample = JSON.parse(line) as Sample;
        return sample.t >= since ? [sample] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

interface TurnRow {
  readonly provider: string;
  readonly status: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly outputTokens: number | null;
}

export interface FleetProvidersServiceShape {
  readonly getProviders: (input: FleetProvidersInput) => Effect.Effect<FleetProvidersResult>;
}

export class FleetProvidersService extends Context.Service<
  FleetProvidersService,
  FleetProvidersServiceShape
>()("t3/fleet/FleetProvidersService") {
  static readonly layer = Layer.effect(
    FleetProvidersService,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const sql = yield* SqlClient.SqlClient;
      const dir = NodePath.join(config.stateDir, "fleet-providers");
      const samplesPath = NodePath.join(dir, "samples.jsonl");

      let samples: Sample[] = yield* Effect.promise(() =>
        readSamples(samplesPath, Date.now() - RETENTION_MS),
      );
      let lastHealthRoundAt = 0;
      let lastCompactAt = Date.now();

      const catalog = async (): Promise<CatalogEntry[]> => {
        const manifest = await NodeFSP.readFile(FLEET_MANIFEST_PATH, "utf8").catch(() => "");
        return [...STATIC_CATALOG, ...hostCatalogEntries(parseManifestHosts(manifest))];
      };

      const record = async (fresh: ReadonlyArray<Sample>) => {
        if (fresh.length === 0) return;
        const now = Date.now();
        samples = [...samples.filter((sample) => sample.t >= now - RETENTION_MS), ...fresh];
        await NodeFSP.mkdir(dir, { recursive: true });
        if (now - lastCompactAt > 24 * 3_600_000) {
          // Rewrite once a day so the file never holds more than the retention window.
          const tmp = `${samplesPath}.tmp`;
          await NodeFSP.writeFile(
            tmp,
            samples.map((sample) => JSON.stringify(sample)).join("\n") + "\n",
          );
          await NodeFSP.rename(tmp, samplesPath);
          lastCompactAt = now;
        } else {
          await NodeFSP.appendFile(
            samplesPath,
            fresh.map((sample) => JSON.stringify(sample)).join("\n") + "\n",
          );
        }
      };

      const serverSettings = yield* ServerSettings.ServerSettingsService;
      // Labs switch (Browne experimental): off skips health checks and paid test calls entirely.
      const enabled = serverSettings.getSettings.pipe(
        Effect.map((current) => current.browneFleetProvidersEnabled),
        Effect.orElseSucceed(() => false),
      );
      const whenEnabled = <A>(round: Effect.Effect<A>) =>
        enabled.pipe(Effect.flatMap((on) => (on ? Effect.asVoid(round) : Effect.void)));

      const healthRound = Effect.promise(async () => {
        lastHealthRoundAt = Date.now();
        const entries = await catalog();
        await record(await Promise.all(entries.map(runHealth)));
      });

      const probeRound = Effect.promise(async () => {
        const entries = await catalog();
        // Sequential: test calls are cheap but should not burst every provider at once.
        const fresh: Sample[] = [];
        for (const entry of entries) {
          const sample = await runProbe(entry);
          if (sample) fresh.push(sample);
        }
        await record(fresh);
      });

      const readTurns = () =>
        sql<TurnRow>`
        SELECT a.provider AS provider,
               t.status AS status,
               t.started_at AS startedAt,
               t.completed_at AS completedAt,
               json_extract(t.payload_json, '$.turnTokenUsage.outputTokens') AS outputTokens
        FROM orchestration_v2_projection_provider_turns t
        JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id = t.run_attempt_id
        WHERE t.started_at >= ${new Date(Date.now() - 24 * 3_600_000).toISOString()}
      `.pipe(
          NodeSqliteClient.readOnly,
          Effect.map((rows) =>
            rows.flatMap((row): PassiveTurn[] => {
              const startedAt = row.startedAt ? Date.parse(row.startedAt) : Number.NaN;
              if (!Number.isFinite(startedAt)) return [];
              const completedAt = row.completedAt ? Date.parse(row.completedAt) : Number.NaN;
              return [
                {
                  provider: row.provider,
                  status: row.status,
                  startedAt,
                  completedAt: Number.isFinite(completedAt) ? completedAt : null,
                  outputTokens: typeof row.outputTokens === "number" ? row.outputTokens : null,
                },
              ];
            }),
          ),
          Effect.catch((cause) =>
            Effect.logWarning("fleet-providers.passive-read-failed", { cause }).pipe(
              Effect.as([] as PassiveTurn[]),
            ),
          ),
        );

      const logged = <A>(label: string, effect: Effect.Effect<A>) =>
        effect.pipe(
          Effect.catchCause((cause) => Effect.logWarning(label, { cause })),
          Effect.asVoid,
        );

      yield* forkParked(
        logged("fleet-providers.health-failed", whenEnabled(healthRound)).pipe(
          Effect.repeat(Schedule.spaced(HEALTH_INTERVAL)),
        ),
      );
      yield* forkParked(
        Effect.sleep(Duration.minutes(1)).pipe(
          Effect.andThen(
            logged("fleet-providers.probe-failed", whenEnabled(probeRound)).pipe(
              Effect.repeat(Schedule.spaced(PROBE_INTERVAL)),
            ),
          ),
        ),
      );

      const getProviders = Effect.fn("FleetProvidersService.getProviders")(function* (
        input: FleetProvidersInput,
      ) {
        if (input.refresh && Date.now() - lastHealthRoundAt > REFRESH_COOLDOWN_MS) {
          yield* logged("fleet-providers.refresh-failed", whenEnabled(healthRound));
        }
        const entries = yield* Effect.promise(catalog);
        const turns = yield* readTurns();
        const now = Date.now();
        return {
          generatedAt: new Date(now).toISOString(),
          healthIntervalSeconds: Duration.toSeconds(HEALTH_INTERVAL),
          probeIntervalSeconds: Duration.toSeconds(PROBE_INTERVAL),
          entries: entries.map((entry) => summarizeEntry({ entry, samples, turns, now })),
        } satisfies FleetProvidersResult;
      });

      return { getProviders } satisfies FleetProvidersServiceShape;
    }),
  );
}
