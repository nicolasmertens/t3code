import {
  resolveSmartRoute,
  summarizeSmartPools,
  type SmartRouteCandidate,
  type SmartRouteIntent,
  type SmartRouteResult,
} from "@browne/core/smartRouter";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { collectProviderUsageLimits } from "@t3tools/shared/usageLimits";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, Var } from "gt-react";
import { FlameIcon, LayersIcon, ShieldOffIcon, ZapIcon } from "lucide-react";
import { memo, useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  useBrowneExperimentalEnabled,
  useSetBrowneExperimental,
} from "../../hooks/useBrowneExperimentalModes";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import type { ModelEsque } from "./providerIconUtils";

interface RouterLatencyEntry {
  readonly providerInstanceId: string;
  readonly model: string;
  readonly sampleCount: number;
  readonly medianTurnSec: number;
  readonly medianSecPerItem: number | null;
}

interface RouterLatencyResponse {
  readonly updatedAt: string;
  readonly models: ReadonlyArray<RouterLatencyEntry>;
}

function formatEta(sec: number): string {
  if (sec >= 90) return `~${Math.round(sec / 60)}m`;
  return `~${Math.max(1, Math.round(sec))}s`;
}

export const BrowneSmartDial = memo(function BrowneSmartDial(props: {
  readonly environmentId: EnvironmentId | null;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeModel: string;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly onSelect: (instanceId: ProviderInstanceId, model: string) => void;
  readonly onRegularMode?: () => void;
}) {
  const gt = useGT();
  const httpBaseUrl = useEnvironmentHttpBaseUrl(props.environmentId);
  const serverConfig = useAtomValue(
    props.environmentId !== null
      ? serverEnvironment.configValueAtom(props.environmentId)
      : serverEnvironment.configValueAtom("__none__" as EnvironmentId),
  );

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [latencyMap, setLatencyMap] = useState<ReadonlyMap<string, RouterLatencyEntry>>(
    () => new Map(),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches rolling server-side model latency when the docked picker mounts
  useEffect(() => {
    if (!httpBaseUrl || props.environmentId === null) return;
    let cancelled = false;
    const url = `${httpBaseUrl.replace(/\/+$/, "")}/api/browne/router/latency`;

    const load = async () => {
      try {
        const res = await fetch(url, { credentials: "include" });
        if (!res.ok) return;
        const data = (await res.json()) as RouterLatencyResponse;
        if (cancelled || !Array.isArray(data.models)) return;
        const next = new Map<string, RouterLatencyEntry>();
        for (const entry of data.models) {
          next.set(`${entry.providerInstanceId}::${entry.model}`, entry);
        }
        setLatencyMap(next);
        setNowMs(Date.now());
      } catch {
        // Degrade gracefully when offline or endpoint unavailable.
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [httpBaseUrl, props.environmentId]);

  const intentMeta: ReadonlyArray<{
    readonly id: SmartRouteIntent;
    readonly label: string;
    readonly icon: typeof ZapIcon;
  }> = [
    { id: "fast", label: gt("Fast"), icon: ZapIcon },
    { id: "daily", label: gt("Daily"), icon: FlameIcon },
    { id: "deep", label: gt("Deep"), icon: LayersIcon },
    { id: "unfiltered", label: gt("Unfiltered"), icon: ShieldOffIcon },
  ];

  const providers = serverConfig?.providers ?? [];
  const sources = serverConfig?.usageLimitSources ?? [];

  const candidates: SmartRouteCandidate[] = [];
  for (const entry of props.instanceEntries) {
    if (!entry.enabled) continue;
    const models = props.modelOptionsByInstance.get(entry.instanceId) ?? [];
    for (const m of models) {
      if (m.isUnavailable) continue;

      let remainingPct: number | null = null;
      let resetsAtMs: number | null = null;
      // Usage limits carry no credit balance yet, so the API-credit pool stays unknown.
      const remainingCreditsUsd: number | null = null;

      if (providers.length > 0) {
        const report = collectProviderUsageLimits(
          entry.instanceId,
          providers,
          sources,
          nowMs,
          m.slug,
        );
        if (report && report.accounts.length > 0) {
          // Usage windows report percent used; the tightest window decides what is left.
          const windows = report.accounts.flatMap((a) => a.limits.windows);
          if (windows.length > 0) {
            const tightest = windows.reduce((best, cur) =>
              cur.usedPercent > best.usedPercent ? cur : best,
            );
            remainingPct = Math.max(0, 100 - tightest.usedPercent);
            resetsAtMs = tightest.resetsAt ? Date.parse(tightest.resetsAt) : null;
            if (resetsAtMs !== null && !Number.isFinite(resetsAtMs)) resetsAtMs = null;
          }
        }
      }

      const lat = latencyMap.get(`${entry.instanceId}::${m.slug}`);
      candidates.push({
        instanceId: entry.instanceId,
        driverKind: entry.driverKind,
        displayName: entry.displayName,
        model: m.slug,
        modelName: m.name,
        remainingPct,
        resetsAtMs,
        remainingCreditsUsd,
        rollingMedianSecPerItem: lat?.medianSecPerItem ?? null,
        rollingMedianTurnSec: lat?.medianTurnSec ?? null,
      });
    }
  }

  const routes = new Map<SmartRouteIntent, SmartRouteResult | null>();
  let activeIntent: SmartRouteIntent | null = null;
  for (const meta of intentMeta) {
    const r = resolveSmartRoute({ intent: meta.id, candidates, nowMs });
    routes.set(meta.id, r);
    if (
      r !== null &&
      r.instanceId === props.activeInstanceId &&
      r.model === props.activeModel &&
      activeIntent === null
    ) {
      activeIntent = meta.id;
    }
  }

  const poolSummary = summarizeSmartPools(candidates);
  const anyRoute = [...routes.values()].some((r) => r !== null);
  if (!anyRoute) return null;

  const activeRoute = activeIntent ? (routes.get(activeIntent) ?? null) : null;

  return (
    <div
      data-browne-smart-dial="true"
      className="border-b border-border/70 bg-muted/30 px-2.5 py-2 space-y-1.5"
    >
      <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="font-medium text-foreground/85">
            <T>Smart Dial</T>
          </span>
          {props.onRegularMode ? (
            <button
              type="button"
              data-browne-smart-dial-regular="true"
              onClick={props.onRegularMode}
              className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
            >
              <T>Regular mode</T>
            </button>
          ) : null}
        </span>
        <div className="flex items-center gap-2 font-mono tabular-nums">
          {poolSummary.geminiCombinedPct !== null ? (
            <span>
              <T>
                Gemini <Var>{poolSummary.geminiCombinedPct}</Var>%
              </T>
            </span>
          ) : null}
          {poolSummary.claudeCombinedPct !== null ? (
            <span>
              <T>
                Claude <Var>{poolSummary.claudeCombinedPct}</Var>%
              </T>
            </span>
          ) : null}
          {poolSummary.apiCreditsUsd !== null ? (
            <span>
              <T>
                API $<Var>{poolSummary.apiCreditsUsd.toFixed(0)}</Var>
              </T>
            </span>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-4 gap-1.5">
        {intentMeta.map((meta) => {
          const route = routes.get(meta.id) ?? null;
          const Icon = meta.icon;
          const isActive = activeIntent === meta.id;
          return (
            <button
              key={meta.id}
              type="button"
              disabled={route === null}
              aria-label={
                route
                  ? `${meta.label}: ${route.modelName} (${route.displayName})`
                  : `${meta.label}: ${gt("Unavailable")}`
              }
              onClick={() => {
                if (!route) return;
                props.onSelect(route.instanceId as ProviderInstanceId, route.model);
              }}
              className={cn(
                "flex flex-col items-start rounded-md border px-2 py-1 text-left transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed",
                isActive
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border/70 bg-background/70 text-foreground hover:border-muted-foreground/60",
              )}
            >
              <span className="flex w-full items-center justify-between gap-1 text-xs font-medium">
                <span className="flex items-center gap-1">
                  <Icon className="size-3 shrink-0" aria-hidden="true" />
                  <span>{meta.label}</span>
                </span>
                {route ? (
                  <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                    {formatEta(route.estimatedEtaSec)}
                  </span>
                ) : null}
              </span>
              <span className="w-full truncate text-2xs text-muted-foreground">
                {route ? route.modelName : gt("Unavailable")}
              </span>
            </button>
          );
        })}
      </div>

      {activeRoute ? (
        <div className="truncate text-2xs text-muted-foreground">
          <T>
            Routed to{" "}
            <span className="font-medium text-foreground">
              <Var>{activeRoute.modelName}</Var>
            </span>{" "}
            via <Var>{activeRoute.displayName}</Var> (<Var>{activeRoute.reason}</Var>)
          </T>
        </div>
      ) : null}
    </div>
  );
});

/**
 * Model picker slot for the experimental Smart Dial with a one-click way back: "Regular mode"
 * in the dial header turns it off, and a small "Smart Dial (experimental)" link turns it on again.
 * The switch is the server's Labs setting, so it follows you across devices.
 */
export const BrowneSmartDialSwitch = memo(function BrowneSmartDialSwitch(
  props: Parameters<typeof BrowneSmartDial>[0],
) {
  const enabled = useBrowneExperimentalEnabled(props.environmentId, "browneSmartDialEnabled");
  const setExperimental = useSetBrowneExperimental();
  const environmentId = props.environmentId;
  if (environmentId === null) return null;
  if (enabled) {
    return (
      <BrowneSmartDial
        {...props}
        onRegularMode={() => setExperimental(environmentId, "browneSmartDialEnabled", false)}
      />
    );
  }
  return (
    <div className="flex justify-end border-b border-border/70 px-2.5 py-1 text-2xs text-muted-foreground">
      <button
        type="button"
        data-browne-smart-dial-experimental="true"
        onClick={() => setExperimental(environmentId, "browneSmartDialEnabled", true)}
        className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
      >
        <T>Smart Dial (experimental)</T>
      </button>
    </div>
  );
});
