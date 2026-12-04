import type { FleetProviderEntry, FleetProvidersResult } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { FleetProvidersView } from "./FleetProvidersPage";

const NOW = Date.parse("2026-12-02T22:00:00.000Z");

function hourly(down: ReadonlyArray<number> = []): FleetProviderEntry["hourly"] {
  return Array.from({ length: 24 }, (_, index) => ({
    hourStart: new Date(NOW - (23 - index) * 3_600_000).toISOString(),
    okRatio: down.includes(index) ? 0 : index < 3 ? null : 1,
    latencyMs: 200,
  }));
}

function entry(overrides: Partial<FleetProviderEntry> & Pick<FleetProviderEntry, "id" | "name">) {
  return {
    group: "models",
    kind: "api",
    role: "",
    target: null,
    status: "up",
    detail: null,
    lastCheckedAt: new Date(NOW).toISOString(),
    uptime24h: 1,
    uptime7d: 1,
    latencyP50Ms: 200,
    ttftP50Ms: null,
    tokensPerSecondP50: null,
    lastProbeAt: null,
    hourly: hourly(),
    passive: null,
    ...overrides,
  } satisfies FleetProviderEntry;
}

const DATA: FleetProvidersResult = {
  generatedAt: new Date(NOW).toISOString(),
  healthIntervalSeconds: 300,
  probeIntervalSeconds: 3600,
  entries: [
    entry({
      id: "anthropic",
      name: "Anthropic (Claude Max)",
      kind: "subscription",
      role: "Interactive default, finance frontier",
      target: "claude-opus-5-5",
      latencyP50Ms: 240,
      passive: {
        turns24h: 41,
        failed24h: 1,
        medianTurnSeconds: 38,
        effectiveTokensPerSecond: 61.2,
        lastTurnAt: new Date(NOW).toISOString(),
      },
    }),
    entry({
      id: "refuseless",
      name: "Refuseless",
      role: "Primary bulk DS1017 (workerbees)",
      target: "deepseek-v4.1-flash-fast",
      latencyP50Ms: 155,
      ttftP50Ms: 897,
      tokensPerSecondP50: 204,
    }),
    entry({
      id: "together",
      name: "Together",
      role: "DS1017 failover, OpenCode workbench",
      target: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
      status: "degraded",
      detail: "Test call failed: HTTP 500",
      uptime24h: 0.958,
      latencyP50Ms: 418,
      ttftP50Ms: 710,
      tokensPerSecondP50: 429.5,
      hourly: hourly([20]),
    }),
    entry({
      id: "fireworks",
      name: "Fireworks",
      role: "Candidate ultra-fast DS1017 (unrouted)",
      status: "no_key",
      detail: "No API key on this server",
      uptime24h: null,
      latencyP50Ms: null,
      hourly: hourly().map((bucket) => ({ ...bucket, okRatio: null })),
    }),
    entry({
      id: "deepinfra",
      name: "DeepInfra (Nemotron Transcribe)",
      group: "voice",
      role: "Meeting recording transcription",
      latencyP50Ms: 665,
    }),
    entry({
      id: "runpod",
      name: "RunPod",
      group: "gpu",
      kind: "endpoint",
      role: "GPU reserve",
      status: "down",
      detail: "Timed out",
      uptime24h: 0.5,
      latencyP50Ms: 151,
      hourly: hourly([12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]),
    }),
    entry({
      id: "host:agents",
      name: "agents",
      group: "servers",
      kind: "host",
      role: "agent exec",
      target: "100.96.0.18:22",
      latencyP50Ms: 22,
    }),
  ],
};

describe("FleetProvidersView", () => {
  it("shows counts, grouped rows and subscription turn data", async () => {
    const onRefresh = vi.fn();
    await page.viewport(1200, 1000);
    const container = document.createElement("div");
    container.style.cssText = "width: 1100px; height: 900px; display: flex;";
    await using screen = await render(
      <FleetProvidersView
        data={DATA}
        error={null}
        pending={false}
        canRefresh
        onRefresh={onRefresh}
      />,
      { container, router: false },
    );

    await expect.element(screen.getByText("4 up")).toBeVisible();
    await expect.element(screen.getByText("1 degraded")).toBeVisible();
    await expect.element(screen.getByText("1 down")).toBeVisible();
    await expect
      .element(screen.getByText("41 Browne turns today, median 38 s, 1 failed"))
      .toBeVisible();
    await expect.element(screen.getByText("~61.2")).toBeVisible();
    await expect.element(screen.getByText("430")).toBeVisible();
    await expect.element(screen.getByText("No key")).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Servers" })).toBeInTheDocument();

    if (import.meta.env.VITE_FLEET_PROVIDERS_SCREENSHOT) {
      await page.screenshot({
        path: "__screenshots__/fleet-providers-desktop.png",
        element: container,
      });
    }

    await screen.getByRole("button", { name: "Check now" }).click();
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("stacks rows at phone width", async () => {
    await page.viewport(414, 1500);
    const container = document.createElement("div");
    container.style.cssText = "width: 390px; height: 1400px; display: flex;";
    await using screen = await render(
      <FleetProvidersView
        data={DATA}
        error={null}
        pending={false}
        canRefresh
        onRefresh={() => {}}
      />,
      { container, router: false },
    );
    await expect.element(screen.getByText("Refuseless")).toBeVisible();
    if (import.meta.env.VITE_FLEET_PROVIDERS_SCREENSHOT) {
      await page.screenshot({
        path: "__screenshots__/fleet-providers-phone.png",
        element: container,
      });
    }
  });

  it("shows the loading note before data arrives", async () => {
    await using screen = await render(
      <FleetProvidersView data={null} error={null} pending canRefresh onRefresh={() => {}} />,
      { router: false },
    );
    await expect.element(screen.getByText("Loading fleet providers...")).toBeVisible();
  });
});
