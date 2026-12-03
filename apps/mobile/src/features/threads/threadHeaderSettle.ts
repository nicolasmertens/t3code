import {
  StackActions,
  type NavigationAction,
  type NavigationState,
} from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isListedThreadLineage } from "@t3tools/contracts";
import { Platform } from "react-native";

import { resetAndroidWorkspace } from "../../lib/android-workspace-navigation";
import type { RootStackNavigation, RootStackResetAction } from "../../lib/root-stack-reset";

export interface ThreadHeaderSettleNavigation {
  readonly dispatch: (action: NavigationAction | RootStackResetAction) => void;
  readonly getParent: () => RootStackNavigation | undefined;
  readonly getState: () => NavigationState | undefined;
  readonly goBack: () => void;
  readonly navigate: (name: "Home") => void;
}

/**
 * Whether the thread screen header should show the one-tap Settle button.
 * Only active, persisted, top-level listed threads (not side chats or subagents) can be settled.
 */
export function canShowThreadHeaderSettle(input: {
  readonly serverConfigLoaded: boolean;
  readonly isCreating: boolean;
  readonly thread: Pick<
    EnvironmentThreadShell,
    "archivedAt" | "deletedAt" | "settledOverride" | "lineage"
  >;
}): boolean {
  return (
    input.serverConfigLoaded &&
    !input.isCreating &&
    input.thread.archivedAt === null &&
    input.thread.deletedAt === null &&
    input.thread.settledOverride !== "settled" &&
    isListedThreadLineage(input.thread.lineage)
  );
}

/** Returns to the Home thread list (or empty split-view detail) after settling a thread. */
export function returnToHomeAfterSettle(
  navigation: ThreadHeaderSettleNavigation,
  platformOS: string = Platform.OS,
): void {
  const state = navigation.getState();
  if (platformOS === "android") {
    if (state && state.index === 1 && state.routes[0]?.name === "Home") {
      navigation.goBack();
      return;
    }
    resetAndroidWorkspace(navigation);
    return;
  }

  if (state && state.index > 0 && state.routes[0]?.name === "Home") {
    navigation.dispatch(StackActions.popToTop());
    return;
  }
  if (state && state.routes.some((route) => route.name === "Home")) {
    navigation.navigate("Home");
    return;
  }
  navigation.dispatch(StackActions.replace("Home"));
}
