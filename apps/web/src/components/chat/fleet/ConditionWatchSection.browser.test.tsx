import { EnvironmentId, IsoDateTime, ThreadId, type ConditionWatchView } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../../test/render";

const ENV_ID = EnvironmentId.make("env-1");
const THREAD_ID = ThreadId.make("thread-vat");

const state = vi.hoisted(() => ({
  queryData: null as {
    readonly watch: ConditionWatchView | null;
    readonly error?: string | null;
  } | null,
  cancelMock: vi.fn(async () => ({ _tag: "Success" as const, value: { watch: null } })),
  refreshMock: vi.fn(),
}));

vi.mock(import("../../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: state.queryData,
    error: null,
    isPending: false,
    refresh: state.refreshMock,
  })) as never,
}));

vi.mock(import("../../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.cancelMock) as never,
}));

vi.mock(import("../../../state/conditionWatch"), async (original) => ({
  ...(await original()),
  refreshConditionWatchQueries: state.refreshMock,
}));

import { ConditionWatchSection } from "./ConditionWatchSection";

describe("ConditionWatchSection", () => {
  it("shows error details and triggers refresh on Retry when the watch read fails", async () => {
    state.refreshMock.mockClear();
    state.queryData = {
      watch: null,
      error: "Connection timed out",
    };

    await using screen = await render(
      <ConditionWatchSection environmentId={ENV_ID} threadId={THREAD_ID} />,
    );

    await expect.element(screen.getByText("Unavailable")).toBeVisible();
    await expect.element(screen.getByText("Connection timed out")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Retry" }));
    expect(state.refreshMock).toHaveBeenCalledWith(ENV_ID, THREAD_ID);
  });

  it("renders pending_wake status, lastCheckedAt, failedCandidates, and allows Cancel", async () => {
    state.refreshMock.mockClear();
    state.cancelMock.mockClear();
    state.queryData = {
      watch: {
        threadId: THREAD_ID,
        condition: "Any update on double VAT",
        sources: ["email"],
        status: "pending_wake",
        judge: "frontier",
        createdAt: IsoDateTime.make("2026-12-02T14:00:00.000Z"),
        maxWaitUntil: IsoDateTime.make("2026-12-09T14:00:00.000Z"),
        lastCheckedAt: IsoDateTime.make("2026-12-02T15:30:00.000Z"),
        endedAt: null,
        held: [],
        fired: {
          signalId: 103,
          source: "email",
          occurredAt: IsoDateTime.make("2026-12-02T15:25:00.000Z"),
          summary: "Re: Double VAT",
          excerpt: "Credit note issued.",
          verdict: "substantive",
          reason: "Credit note issued.",
          eta: null,
          judgedAt: IsoDateTime.make("2026-12-02T15:30:00.000Z"),
        },
        lastError: "Matched, but waking the thread failed (will retry): transient error",
        wakeDeliveredAt: null,
        failedCandidates: [
          {
            signalId: 99,
            source: "whatsapp",
            occurredAt: IsoDateTime.make("2026-12-02T15:10:00.000Z"),
            summary: "Voice note transcript",
            excerpt: "Voice note corrupt",
            error: "Malformed JSON output",
            attempts: 3,
            failedAt: IsoDateTime.make("2026-12-02T15:15:00.000Z"),
          },
        ],
      },
    };

    await using screen = await render(
      <ConditionWatchSection environmentId={ENV_ID} threadId={THREAD_ID} />,
    );

    await expect.element(screen.getByText("Match found, waking thread…")).toBeVisible();
    await expect.element(screen.getByText(/Last checked/)).toBeVisible();
    await expect.element(screen.getByText("1 update could not be evaluated")).toBeVisible();
    await expect.element(screen.getByText("Malformed JSON output")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Stop condition watch" }));
    await vi.waitFor(() => {
      expect(state.cancelMock).toHaveBeenCalledTimes(1);
    });
    expect(state.refreshMock).toHaveBeenCalledWith(ENV_ID, THREAD_ID);
  });
});
