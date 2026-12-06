import type { UsageProviderKind } from "@t3tools/contracts";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { providerColors } from "./providerColors";

export const PROVIDER_ORDER: readonly UsageProviderKind[] = [
  "codex",
  "claude",
  "grok",
  "cursor",
  "opencode",
  "antigravity",
  "pi",
  "muse",
];

export function usageProviderKind(driver: string): UsageProviderKind | null {
  if (driver === "claudeAgent") return "claude";
  return PROVIDER_ORDER.find((kind) => kind === driver) ?? null;
}

export const PROVIDER_LABEL: Record<UsageProviderKind, string> = {
  claude: "Claude Code",
  codex: "Codex",
  grok: "Grok Build",
  cursor: "Cursor",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
  muse: "Muse Code",
};

export function useProviderColors(): Record<UsageProviderKind, string> {
  return providerColors(useAppearancePreferences().themeAppearance);
}

export interface BurnDownPalette {
  readonly cardBg: string;
  readonly border: string;
  readonly muted: string;
  readonly foreground: string;
  readonly categories: {
    readonly short: { readonly stroke: string; readonly pillBg: string; readonly pillText: string };
    readonly surplus: {
      readonly stroke: string;
      readonly pillBg: string;
      readonly pillText: string;
    };
    readonly on_pace: {
      readonly stroke: string;
      readonly pillBg: string;
      readonly pillText: string;
    };
    readonly resetting: {
      readonly stroke: string;
      readonly pillBg: string;
      readonly pillText: string;
    };
    readonly idle: { readonly stroke: string; readonly pillBg: string; readonly pillText: string };
    readonly no_clock: {
      readonly stroke: string;
      readonly pillBg: string;
      readonly pillText: string;
    };
  };
}

export function useBurnDownPalette(): BurnDownPalette {
  const dark = useAppearancePreferences().themeAppearance === "dark";
  return {
    cardBg: dark ? "#18181b" : "#ffffff",
    border: dark ? "#3f3f46" : "#e4e4e7",
    muted: dark ? "#a1a1aa" : "#71717a",
    foreground: dark ? "#f4f4f5" : "#18181b",
    categories: {
      short: {
        stroke: dark ? "#f87171" : "#dc2626",
        pillBg: dark ? "rgba(239, 68, 68, 0.18)" : "rgba(220, 38, 38, 0.12)",
        pillText: dark ? "#fca5a5" : "#b91c1c",
      },
      surplus: {
        stroke: dark ? "#4ade80" : "#16a34a",
        pillBg: dark ? "rgba(34, 197, 94, 0.18)" : "rgba(22, 163, 74, 0.12)",
        pillText: dark ? "#86efac" : "#15803d",
      },
      on_pace: {
        stroke: dark ? "#60a5fa" : "#2563eb",
        pillBg: dark ? "rgba(59, 130, 246, 0.18)" : "rgba(37, 99, 235, 0.12)",
        pillText: dark ? "#93c5fd" : "#1d4ed8",
      },
      resetting: {
        stroke: dark ? "#38bdf8" : "#0284c7",
        pillBg: dark ? "rgba(14, 165, 233, 0.18)" : "rgba(2, 132, 199, 0.12)",
        pillText: dark ? "#7dd3fc" : "#0369a1",
      },
      idle: {
        stroke: dark ? "#a1a1aa" : "#71717a",
        pillBg: dark ? "rgba(161, 161, 170, 0.16)" : "rgba(113, 113, 122, 0.12)",
        pillText: dark ? "#d4d4d8" : "#52525b",
      },
      no_clock: {
        stroke: dark ? "#a1a1aa" : "#71717a",
        pillBg: dark ? "rgba(161, 161, 170, 0.16)" : "rgba(113, 113, 122, 0.12)",
        pillText: dark ? "#d4d4d8" : "#52525b",
      },
    },
  };
}

export function useUsageMixColors() {
  const { themeAppearance: scheme } = useAppearancePreferences();
  const dark = scheme === "dark";
  return {
    input: dark ? "#737373" : "#848484",
    cacheRead: dark ? "#282828" : "#c0c0c0",
    cacheWrite: dark ? "#949494" : "#6d6d6d",
    output: dark ? "#e6e6e6" : "#3c3c43",
    other: dark ? "#494949" : "#a3a3a3",
    standard: dark ? "#313131" : "#b8b8b8",
    fast: dark ? "#838383" : "#797979",
    ultrafast: dark ? "#e6e6e6" : "#3c3c43",
  };
}
