import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ProjectId,
  type ServerConfig as T3ServerConfig,
} from "@t3tools/contracts";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

type ButtonProps = { label: string; disabled?: boolean; onPress: () => void };

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
  Pressable: ({ children, disabled, onPress }: ButtonProps & { children: ReactNode }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, disabled, onPress }: ButtonProps) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { updateMetadata: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

import { UsageLimitRecoveryCard } from "./UsageLimitRecoveryCard";

const DAY_MS = 24 * 60 * 60 * 1000;

function failedThread(
  resetAt: string | null,
  lastErrorCode?: string,
  lastErrorClass = "usage_limit",
): EnvironmentThreadShell {
  return {
    id: "thread-1",
    updatedAt: new Date(0).toISOString(),
    snoozedUntil: null,
    latestRun: { runId: "run-1", completedAt: new Date(0).toISOString() },
    limitRecovery: null,
    runtime: { status: "failed", lastErrorClass, lastErrorCode, usageLimitResetAt: resetAt },
  } as unknown as EnvironmentThreadShell;
}

describe("UsageLimitRecoveryCard", () => {
  // Older servers report ChatGPT sharing limits as provider errors and may store a reset.
  it.each([
    [CHATGPT_USAGE_LIMIT_CODE, "usage_limit", null, ["Manage usage"]],
    [CHATGPT_WORKSPACE_USAGE_LIMIT_CODE, "usage_limit", null, ["Copy request for admin"]],
    [
      CHATGPT_USAGE_LIMIT_CODE,
      "usage_limit",
      new Date(DAY_MS).toISOString(),
      ["Manage usage", "Resume at reset", "Snooze until reset"],
    ],
  ])("shows one ChatGPT notice for %s (%s, reset %s)", (code, errorClass, resetAt, actions) => {
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers({ now: 0 });
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={failedThread(resetAt, code, errorClass)}
          environmentId={"env-1" as EnvironmentId}
        />,
      ),
    );
    expect(container.textContent).toContain("ChatGPT usage limit reached");
    expect(container.textContent).not.toContain("did not report a reset time");
    expect([...container.querySelectorAll("button")].map((button) => button.textContent)).toEqual(
      actions,
    );
  });

  it("offers one-tap switch to healthy sibling and Choose another model even without resetAt", async () => {
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers({ now: 0 });
    const onSwitch = vi.fn(async () => undefined);
    const onChoose = vi.fn();
    const thread = {
      ...failedThread(null),
      projectId: "project-1" as ProjectId,
      modelSelection: {
        instanceId: "antigravity_max_antigravity",
        model: "gemini-pro-orchestrator-neon",
      },
    } as unknown as EnvironmentThreadShell;
    const serverConfig = {
      providers: [
        {
          driver: "antigravity",
          instanceId: "antigravity_max_antigravity",
          displayName: "Max Antigravity",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [
            {
              slug: "gemini-pro-orchestrator-neon",
              name: "Orchestrator (Neon)",
              isCustom: false,
              capabilities: null,
            },
          ],
          usageLimits: {
            checkedAt: "1970-01-01T00:00:00.000Z",
            windows: [{ id: "gemini-weekly", kind: "weekly", label: "Gemini", usedPercent: 100 }],
          },
        },
        {
          driver: "antigravity",
          instanceId: "antigravity",
          displayName: "Antigravity",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [
            {
              slug: "gemini-pro-orchestrator-neon",
              name: "Orchestrator (Neon)",
              isCustom: false,
              capabilities: null,
            },
          ],
          usageLimits: {
            checkedAt: "1970-01-01T00:00:00.000Z",
            windows: [{ id: "gemini-weekly", kind: "weekly", label: "Gemini", usedPercent: 40 }],
          },
        },
      ],
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          ...DEFAULT_SERVER_SETTINGS.providerInstances,
          antigravity_max_antigravity: { driver: "antigravity", enabled: true },
          antigravity: { driver: "antigravity", enabled: true },
        },
      },
    } as unknown as T3ServerConfig;

    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={thread}
          environmentId={"env-1" as EnvironmentId}
          serverConfig={serverConfig}
          onSwitchModelAndContinue={onSwitch}
          onChooseModel={onChoose}
        />,
      ),
    );
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Switch to Antigravity · Orchestrator (Neon)",
      "Choose another model...",
    ]);
    await act(async () => {
      buttons[0]?.click();
    });
    expect(onSwitch).toHaveBeenCalledWith({
      instanceId: "antigravity",
      model: "gemini-pro-orchestrator-neon",
    });
    act(() => {
      buttons[1]?.click();
    });
    expect(onChoose).toHaveBeenCalledTimes(1);
  });
});
