import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";

import { useServerConfigs } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useStableCallback } from "./useStableCallback";

/** Browne experimental switches (Labs). Each one has a regular-mode fallback when off. */
export type BrowneExperimentalSetting =
  | "browneSmartDialEnabled"
  | "browneAutoShacklesEnabled"
  | "browneFleetProvidersEnabled";

/** True when that server has the switch on. Unknown or older servers count as off. */
export function useBrowneExperimentalEnabled(
  environmentId: EnvironmentId | null,
  setting: BrowneExperimentalSetting,
): boolean {
  const configs = useServerConfigs();
  if (environmentId === null) return false;
  return configs.get(environmentId)?.settings?.[setting] === true;
}

/** True when any connected server has the switch on. */
export function useAnyBrowneExperimentalEnabled(setting: BrowneExperimentalSetting): boolean {
  const configs = useServerConfigs();
  for (const config of configs.values()) {
    if (config.settings?.[setting] === true) return true;
  }
  return false;
}

/** Flips a switch on one server, when this client may write its settings. */
export function useSetBrowneExperimental(): (
  environmentId: EnvironmentId,
  setting: BrowneExperimentalSetting,
  enabled: boolean,
) => void {
  const updateServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "Browne experimental mode",
  });
  return useStableCallback(
    (environmentId: EnvironmentId, setting: BrowneExperimentalSetting, enabled: boolean) => {
      if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return;
      void updateServerSettings({
        environmentId,
        input: { patch: { [setting]: enabled } },
      });
    },
  );
}
