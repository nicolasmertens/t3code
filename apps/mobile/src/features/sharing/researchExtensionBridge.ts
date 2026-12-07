import type { EnvironmentId } from "@t3tools/contracts";
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

import type { DirectPushTarget } from "../agent-awareness/directPushClient";

export interface ResearchExtensionTarget {
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly httpBaseUrl: string;
  readonly bearerToken: string;
}

interface NativeResearchExtensionControls {
  syncResearchExtensionTargets?: (targets: ReadonlyArray<Record<string, string>>) => boolean;
  clearResearchExtensionTargets?: () => boolean;
}

let lastSyncedKey: string | null = null;

function normalizeBaseUrl(httpBaseUrl: string): string {
  return httpBaseUrl.trim().replace(/\/+$/, "");
}

export function selectResearchExtensionTargets(
  targets: ReadonlyArray<DirectPushTarget>,
  labelsById: ReadonlyMap<EnvironmentId, string>,
): ReadonlyArray<ResearchExtensionTarget> {
  const out: ResearchExtensionTarget[] = [];
  for (const target of targets) {
    const httpBaseUrl = normalizeBaseUrl(target.httpBaseUrl);
    if (!httpBaseUrl) {
      continue;
    }
    const bearerToken =
      target.httpAuthorization?._tag === "Bearer"
        ? target.httpAuthorization.token.trim()
        : (target.bearerToken?.trim() ?? "");
    if (!bearerToken) {
      continue;
    }
    const label = labelsById.get(target.environmentId)?.trim() || String(target.environmentId);
    out.push({
      environmentId: String(target.environmentId),
      environmentLabel: label,
      httpBaseUrl,
      bearerToken,
    });
  }
  return out;
}

export function syncResearchExtensionTargets(
  targets: ReadonlyArray<ResearchExtensionTarget>,
): boolean {
  if (Platform.OS !== "ios") {
    return false;
  }
  const serialized = JSON.stringify(targets);
  if (serialized === lastSyncedKey) {
    return true;
  }
  try {
    const native = requireOptionalNativeModule<NativeResearchExtensionControls>("T3NativeControls");
    if (!native) {
      return false;
    }
    const ok =
      targets.length === 0
        ? (native.clearResearchExtensionTargets?.() ?? false)
        : (native.syncResearchExtensionTargets?.(
            targets.map((target) => ({
              environmentId: target.environmentId,
              environmentLabel: target.environmentLabel,
              httpBaseUrl: target.httpBaseUrl,
              bearerToken: target.bearerToken,
            })),
          ) ?? false);
    if (ok) {
      lastSyncedKey = serialized;
    }
    return ok;
  } catch {
    return false;
  }
}

export function __resetResearchExtensionBridgeForTest(): void {
  lastSyncedKey = null;
}
