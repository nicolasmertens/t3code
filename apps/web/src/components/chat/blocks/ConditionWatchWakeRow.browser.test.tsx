import {
  IsoDateTime,
  NonNegativeInt,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConditionWatchWake,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../../test/render";
import { ConditionWatchWakeRow } from "./ConditionWatchWakeRow";

function makeWakeItem(): Extract<OrchestrationV2TurnItem, { readonly type: "system_notice" }> & {
  readonly conditionWatchWake: OrchestrationV2ConditionWatchWake;
} {
  const at = DateTime.makeUnsafe("2026-12-02T16:00:00.000Z");
  return {
    id: TurnItemId.make("turn-item:condition-watch:thread-vat:103"),
    threadId: ThreadId.make("thread-vat"),
    runId: RunId.make("run-1"),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: NonNegativeInt.make(4),
    status: "completed",
    title: "Condition watch woke this thread",
    startedAt: at,
    completedAt: at,
    updatedAt: at,
    type: "system_notice",
    message: "Credit note arrived with updated VAT total.",
    level: "info",
    conditionWatchWake: {
      signalId: 103,
      source: "email",
      occurredAt: IsoDateTime.make("2026-12-02T16:00:00.000Z"),
      summary: "Re: Double VAT | from Noel",
      excerpt: "Credit note #42 attached for EUR 1,210.",
      reason: "Credit note arrived with updated VAT total.",
      eta: "Tomorrow morning",
      condition: "Any update on this VAT story",
      judge: "frontier",
      heldCount: NonNegativeInt.make(2),
    },
  };
}

describe("ConditionWatchWakeRow", () => {
  it("renders quoted signal evidence and dispatches follow-up message on click", async () => {
    const sentMessages: Array<string> = [];
    const onSendAppMessage = vi.fn(async (text: string) => {
      sentMessages.push(text);
    });
    const item = makeWakeItem();

    await using screen = await render(
      <ConditionWatchWakeRow item={item} canOperateThread onSendAppMessage={onSendAppMessage} />,
    );

    const row = screen.getByTestId("condition-watch-wake-row");
    await expect.element(row).toBeVisible();
    await expect.element(screen.getByText("External update")).toBeVisible();
    await expect.element(screen.getByText("Email")).toBeVisible();
    await expect.element(screen.getByText(/Any update on this VAT story/)).toBeVisible();
    await expect.element(screen.getByText(/Credit note #42 attached/)).toBeVisible();
    await expect.element(screen.getByText(/2 earlier updates held/)).toBeVisible();

    const continueButton = page.getByRole("button", { name: "Continue with this update" });
    await userEvent.click(continueButton);

    await vi.waitFor(() => {
      expect(onSendAppMessage).toHaveBeenCalledTimes(1);
    });
    expect(sentMessages[0]).toContain("Any update on this VAT story");
    expect(sentMessages[0]).toContain("Re: Double VAT | from Noel");
    expect(sentMessages[0]).toContain("Credit note #42 attached for EUR 1,210.");
    expect(sentMessages[0]).toMatch(/^[^\u2013\u2014]*$/u);
    await expect.element(page.getByRole("button", { name: "Sent" })).toBeVisible();
  });
});
