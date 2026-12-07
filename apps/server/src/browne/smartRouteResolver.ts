import {
  resolveSmartRoute,
  type SmartRouteCandidate,
  type SmartRouteIntent,
  type SmartRouteResult,
} from "@browne/core/smartRouter";
import {
  isProviderAvailable,
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ModelSelection,
  type ProjectId,
  type ServerProvider,
  type ServerSettings,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { resolveSmartRouteModelQuota } from "@t3tools/shared/usageLimits";

import type { RouterLatencyEntry } from "./routerLatency.ts";

export interface ResolvedServerSmartRoute {
  readonly selection: ModelSelection;
  readonly route: SmartRouteResult;
}

export function resolveServerSmartRouteModelSelection(input: {
  readonly intent: SmartRouteIntent;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: ServerSettings;
  readonly projectId: ProjectId;
  readonly usageLimitSources: UsageLimitSourceSnapshots;
  readonly latencyModels: ReadonlyArray<RouterLatencyEntry>;
  readonly nowMs: number;
}): ResolvedServerSmartRoute | null {
  const latencyMap = new Map<string, RouterLatencyEntry>();
  for (const entry of input.latencyModels) {
    latencyMap.set(`${entry.providerInstanceId}::${entry.model}`, entry);
  }

  const healthyCandidates: SmartRouteCandidate[] = [];
  for (const provider of input.providers) {
    if (
      !provider.enabled ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      !isProviderAvailable(provider) ||
      !resolveProjectProviderInstanceEnabled(input.settings, input.projectId, provider.instanceId)
    ) {
      continue;
    }
    const displayName = provider.displayName?.trim() || String(provider.driver);
    for (const model of provider.models) {
      const quota = resolveSmartRouteModelQuota({
        provider,
        model: model.slug,
        providers: input.providers,
        sources: input.usageLimitSources,
        now: input.nowMs,
      });
      if (quota.exhausted) continue;

      const lat = latencyMap.get(`${provider.instanceId}::${model.slug}`);
      healthyCandidates.push({
        instanceId: provider.instanceId,
        driverKind: provider.driver,
        displayName,
        model: model.slug,
        modelName: model.name,
        remainingPct: quota.remainingPct,
        resetsAtMs: quota.resetsAtMs,
        remainingCreditsUsd: null,
        rollingMedianSecPerItem: lat?.medianSecPerItem ?? null,
        rollingMedianTurnSec: lat?.medianTurnSec ?? null,
      });
    }
  }

  const route = resolveSmartRoute({
    intent: input.intent,
    candidates: healthyCandidates,
    nowMs: input.nowMs,
  });
  if (!route) return null;

  return {
    selection: {
      instanceId: ProviderInstanceId.make(route.instanceId),
      model: route.model,
    },
    route,
  };
}
