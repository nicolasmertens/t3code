import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";
const now = Date.parse(checkedAt);

function isoFromElapsed(windowDurationMins: number, elapsedPct: number): string {
  return DateTime.formatIso(
    DateTime.makeUnsafe(now + ((100 - elapsedPct) / 100) * windowDurationMins * 60_000),
  );
}

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("UsageLimitsPooled ChatGPT usage card", () => {
  it("names the managed connections it covers", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
      .toBeVisible();
    await expect
      .element(screen.getByText("View usage in ChatGPT with your connected account."))
      .toBeVisible();
  });
});

describe("UsageLimitsPooled burn-down dashboard", () => {
  const sampleProviders = (): readonly ServerProvider[] => [
    {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude Code",
      enabled: true,
      installed: true,
      version: "2.1.0",
      status: "ready",
      auth: { status: "authenticated", email: "nico@example.com", label: "Max" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt,
        resetCredits: { availableCount: 2 },
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 100,
            windowDurationMins: 300,
            resetsAt: isoFromElapsed(300, 99.7),
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 99,
            windowDurationMins: 7 * 24 * 60,
            resetsAt: isoFromElapsed(7 * 24 * 60, 68.5),
          },
        ],
      },
    },
    {
      instanceId: ProviderInstanceId.make("grok"),
      driver: ProviderDriverKind.make("grok"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 63,
            windowDurationMins: 7 * 24 * 60,
            resetsAt: isoFromElapsed(7 * 24 * 60, 91.9),
          },
        ],
      },
    },
    {
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5-hour",
            usedPercent: 2,
            windowDurationMins: 300,
            resetsAt: isoFromElapsed(300, 2.3),
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude & GPT · 5-hour",
            usedPercent: 0,
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude & GPT · Weekly",
            usedPercent: 0,
          },
        ],
      },
    },
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "unauthenticated" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt,
        windows: [],
        unavailable: { reason: "probeFailed", message: "Run codex login and try again." },
      },
    },
    {
      instanceId: ProviderInstanceId.make("cursor"),
      driver: ProviderDriverKind.make("cursor"),
      displayName: "Cursor",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "unauthenticated" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt,
        windows: [],
        unavailable: { reason: "probeFailed", message: "Cursor sign-in expired." },
      },
    },
  ];

  it("renders urgency-ordered burn-down cards, folds idle quotas, updates inspector, expands notices, and opens account popover", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: { providers: sampleProviders() },
        },
      ],
    ]);

    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={now} />,
    );

    // Cards render with short quota first and expected verdicts.
    const cards = page.getByRole("article");
    await expect.element(cards.nth(0).getByText("Claude · Weekly")).toBeVisible();
    await expect.element(cards.nth(0).getByText("Short ~2d 3h")).toBeVisible();
    await expect.element(screen.getByText("~31% spare").first()).toBeVisible();
    await expect.element(screen.getByText("Back in <1m").first()).toBeVisible();
    await expect.element(screen.getByText("On pace").first()).toBeVisible();

    // SVG charts render for each visible active window.
    await expect
      .element(screen.getByRole("img", { name: /Claude · Weekly: 1% left/ }))
      .toBeVisible();

    // Inspector defaults to the highest-urgency card and updates on clicking another card.
    const inspector = screen.getByRole("region", { name: "Selected quota forecast" });
    await expect.element(inspector.getByText("Burned 99% in 68.5% of 7d window")).toBeVisible();
    await userEvent.click(screen.getByText("Grok · Weekly").first());
    await expect.element(inspector.getByText("Burned 63% in 91.9% of 7d window")).toBeVisible();
    await expect.element(inspector.getByText("0.69x")).toBeVisible();

    // Idle quotas start folded into the summary strip and expand/collapse on toggle.
    await expect.element(screen.getByText("Ready (100% left):")).toBeVisible();
    await expect.element(screen.getByText("Timer not started")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show idle (2)" }));
    await expect.element(screen.getByText("Timer not started").first()).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Hide idle (2)" }));
    await expect.element(screen.getByText("Timer not started")).not.toBeInTheDocument();

    // Multi-provider notices collapse to one summary line and reveal details on click.
    await expect.element(screen.getByText("2 provider notices: Codex · Cursor")).toBeVisible();
    await expect.element(screen.getByText(/Run codex login/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    await expect.element(screen.getByText(/Run codex login/)).toBeVisible();
    await expect.element(screen.getByText(/Cursor sign-in expired/)).toBeVisible();

    // Account details / reset credit trigger opens the shared SegmentPopover.
    await userEvent.click(
      screen.getByRole("button", { name: /Claude Code: 1% left.*2 reset credits banked/ }),
    );
    await expect.element(page.getByText("2 banked")).toBeVisible();
  });
});
