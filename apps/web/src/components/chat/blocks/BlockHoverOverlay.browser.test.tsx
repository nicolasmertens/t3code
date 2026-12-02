import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { render } from "../../../../test/render";
import { BlockHoverOverlay } from "./BlockHoverOverlay";
import { BlockOriginBanner } from "./BlockOriginBanner";
import type { BlockHoverActions } from "./useBlockActions";

const ENV_ID = EnvironmentId.make("env-1");
const SOURCE_THREAD_ID = ThreadId.make("thread-source");
const OTHER_THREAD_ID = ThreadId.make("thread-other");
const MESSAGE_ID = MessageId.make("msg-assistant-1");
const RUN_ID = RunId.make("run-exact-1");
const THREAD_REF = { environmentId: ENV_ID, threadId: SOURCE_THREAD_ID };

function makeActions(overrides: Partial<BlockHoverActions> = {}): BlockHoverActions {
  return {
    availability: {
      copy: { available: true },
      fork: { available: true, fallbackRunAvailable: true, disabledReason: null },
      reply: { available: true },
      runInBackground: { available: true, disabledReason: null },
      freshThread: { available: true, disabledReason: null },
      sideChat: { available: true, disabledReason: null },
      xResearch: { available: true, disabledReason: null },
      voice: { available: true, disabledReason: null },
    },
    onCopy: vi.fn(async () => true),
    onFork: vi.fn(async () => true),
    onReply: vi.fn(),
    onRunInBackground: vi.fn(async () => true),
    onRunInlineAction: vi.fn(async () => true),
    onFreshThread: vi.fn(async () => true),
    onSideChat: vi.fn(async () => true),
    onXResearch: vi.fn(async () => true),
    onVoice: vi.fn(),
    ...overrides,
  };
}

function OverlayHarness({
  actions,
  viewportWidth = 1000,
  laneWidth = 600,
  streaming = false,
}: {
  readonly actions: BlockHoverActions;
  readonly viewportWidth?: number;
  readonly laneWidth?: number;
  readonly streaming?: boolean;
}) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  return (
    <div style={{ width: viewportWidth, height: 420, position: "relative" }}>
      <div
        ref={setViewport}
        data-assistant-citation-viewport="true"
        style={{ position: "relative", width: "100%", height: "100%" }}
      >
        <BlockHoverOverlay
          viewport={viewport}
          threadRef={THREAD_REF}
          actions={actions}
          getMessageMeta={() => ({ streaming, runId: RUN_ID })}
        />
        <div
          className="messages-timeline-scroll"
          style={{ width: "100%", height: "100%", overflowY: "auto" }}
        >
          <div style={{ width: laneWidth, marginLeft: 40 }}>
            <div
              data-assistant-citation-source={MESSAGE_ID}
              data-assistant-citation-environment={ENV_ID}
              data-assistant-citation-thread={SOURCE_THREAD_ID}
            >
              <div className="chat-markdown" data-streaming={streaming ? "" : undefined}>
                <h2>Overview</h2>
                <p data-testid="first-paragraph">
                  Verify adaptive gutter spacing cleanly on completed blocks.
                </p>
                <ul>
                  <li data-testid="outer-li">
                    <p>Outer list item</p>
                    <ul>
                      <li data-testid="nested-li">
                        <p>Nested bullet detail</p>
                      </li>
                    </ul>
                  </li>
                </ul>
              </div>
            </div>
            <div data-testid="user-markdown">
              <div className="chat-markdown">
                <p data-testid="user-paragraph">User message without citation source</p>
              </div>
            </div>
          </div>
          <input data-testid="typing-input" aria-label="Filter notes" />
        </div>
      </div>
    </div>
  );
}

describe("BlockHoverOverlay", () => {
  it("stays calm at rest, adapts 1x8 / 4+4 / under on resize, and hides during streaming or non-assistant blocks", async () => {
    const actions = makeActions();
    await using screen = await render(
      <OverlayHarness actions={actions} viewportWidth={1000} laneWidth={600} />,
    );

    // Calm at rest
    expect(screen.container.querySelector('[data-testid="block-hover-overlay"]')).toBeNull();

    // Non-assistant markdown stays calm
    await userEvent.hover(screen.getByTestId("user-paragraph"));
    expect(screen.container.querySelector('[data-testid="block-hover-overlay"]')).toBeNull();

    // Right gutter = 1000 - (40 + 600) = 360px (>= 187px) -> 1x8 ("wide")
    await userEvent.hover(screen.getByTestId("first-paragraph"));
    await expect
      .element(screen.getByTestId("block-hover-overlay"))
      .toHaveAttribute("data-layout", "wide");

    const buttons = screen.container.querySelectorAll('[data-testid="block-hover-overlay"] button');
    expect(buttons).toHaveLength(8);
    for (const btn of buttons) {
      expect(btn.textContent).toBe("");
      const rect = btn.getBoundingClientRect();
      expect(Math.round(rect.width)).toBe(20);
      expect(Math.round(rect.height)).toBe(20);
    }

    // Resize so gutter = 760 - (40 + 600) = 120px (102..186px) -> 4+4 ("medium")
    await screen.rerender(<OverlayHarness actions={actions} viewportWidth={760} laneWidth={600} />);
    await expect
      .element(screen.getByTestId("block-hover-overlay"))
      .toHaveAttribute("data-layout", "medium");

    // Resize so gutter = 700 - (40 + 600) = 60px (< 102px) -> below block ("under")
    await screen.rerender(<OverlayHarness actions={actions} viewportWidth={700} laneWidth={600} />);
    await expect
      .element(screen.getByTestId("block-hover-overlay"))
      .toHaveAttribute("data-layout", "under");

    // Streaming disables block hover actions
    await screen.rerender(
      <OverlayHarness actions={actions} viewportWidth={1000} laneWidth={600} streaming />,
    );
    await userEvent.hover(screen.getByTestId("first-paragraph"));
    expect(screen.container.querySelector('[data-testid="block-hover-overlay"]')).toBeNull();
  });

  it("shows tooltips and dispatches all 8 block actions, feedback morphs, and S/X/V shortcuts cleanly", async () => {
    const actions = makeActions();
    await using screen = await render(
      <OverlayHarness actions={actions} viewportWidth={1000} laneWidth={600} />,
    );

    await userEvent.hover(screen.getByTestId("nested-li"));
    await expect
      .element(screen.getByTestId("block-hover-overlay"))
      .toHaveAttribute("data-block-tag", "li");

    // Hover Copy shows tooltip and click triggers copy morph
    await userEvent.hover(screen.getByTestId("block-action-copy"));
    await expect.element(page.getByText("Copy block")).toBeVisible();
    await userEvent.click(screen.getByTestId("block-action-copy"));
    expect(actions.onCopy).toHaveBeenCalledTimes(1);
    const copyArg = (actions.onCopy as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(copyArg.copyText).toBe("- Nested bullet detail");
    expect(copyArg.citation.threadId).toBe(SOURCE_THREAD_ID);
    await expect
      .element(screen.getByTestId("block-action-copy"))
      .toHaveAttribute("aria-label", "Copied");

    // Fork / Reply / Run in background / Fresh thread / Side chat / X research / Voice
    await userEvent.hover(screen.getByTestId("block-action-fork"));
    await expect.element(page.getByText("Fork from turn")).toBeVisible();
    await userEvent.click(screen.getByTestId("block-action-fork"));
    expect(actions.onFork).toHaveBeenCalledTimes(1);
    expect((actions.onFork as ReturnType<typeof vi.fn>).mock.calls[0]?.[0].target.runId).toBe(
      RUN_ID,
    );

    await userEvent.click(screen.getByTestId("block-action-reply"));
    expect(actions.onReply).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByTestId("block-action-run-background"));
    expect(actions.onRunInBackground).toHaveBeenCalledTimes(1);
    await expect
      .element(screen.getByTestId("block-action-run-background"))
      .toHaveAttribute("aria-label", "Started in background");
    await userEvent.click(screen.getByTestId("block-action-fresh-thread"));
    expect(actions.onFreshThread).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByTestId("block-action-side-chat"));
    expect(actions.onSideChat).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByTestId("block-action-x-research"));
    expect(actions.onXResearch).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByTestId("block-action-voice"));
    expect(actions.onVoice).toHaveBeenCalledTimes(1);

    // Keyboard shortcuts S / X / V while hovered
    await userEvent.hover(screen.getByTestId("first-paragraph"));
    await userEvent.keyboard("s");
    await userEvent.keyboard("x");
    await userEvent.keyboard("v");
    expect(actions.onSideChat).toHaveBeenCalledTimes(2);
    expect(actions.onXResearch).toHaveBeenCalledTimes(2);
    expect(actions.onVoice).toHaveBeenCalledTimes(2);

    // Typing inside input suppresses S / X / V
    const inputEl = screen.getByTestId("typing-input");
    await userEvent.click(inputEl);
    await userEvent.keyboard("sxv");
    expect(actions.onSideChat).toHaveBeenCalledTimes(2);
    expect(actions.onXResearch).toHaveBeenCalledTimes(2);
    expect(actions.onVoice).toHaveBeenCalledTimes(2);
  });

  it("hides hover dock when text is selected so selection toolbar can take over", async () => {
    const actions = makeActions();
    await using screen = await render(
      <OverlayHarness actions={actions} viewportWidth={1000} laneWidth={600} />,
    );

    await userEvent.hover(screen.getByTestId("first-paragraph"));
    await expect.element(screen.getByTestId("block-hover-overlay")).toBeVisible();

    const paragraph = screen.container.querySelector('[data-testid="first-paragraph"]')!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));

    await expect
      .poll(() => screen.container.querySelector('[data-testid="block-hover-overlay"]'))
      .toBeNull();
    selection?.removeAllRanges();
  });

  it("renders BlockOriginBanner for cross-thread draft or first message citations and navigates on click", async () => {
    const crossThreadCitation = {
      version: 1 as const,
      environmentId: ENV_ID,
      threadId: SOURCE_THREAD_ID,
      messageId: MESSAGE_ID,
      text: "Check the origin excerpt here",
      start: 0,
      end: 29,
      prefix: "",
      suffix: "",
    };
    const token = serializeAssistantCitation(crossThreadCitation);
    const otherRef = { environmentId: ENV_ID, threadId: OTHER_THREAD_ID };
    useComposerDraftStore.getState().setPrompt(otherRef, `${token} Follow up?`);

    await using screen = await render(<BlockOriginBanner threadRef={otherRef} messages={[]} />, {
      router: `/${ENV_ID}/${OTHER_THREAD_ID}`,
    });

    const banner = screen.getByTestId("block-origin-banner");
    await expect.element(banner).toBeVisible();
    await userEvent.click(banner.getByRole("button"));

    await expect
      .poll(() => screen.router?.state.location.pathname)
      .toBe(`/${ENV_ID}/${SOURCE_THREAD_ID}`);

    useComposerDraftStore.getState().clearDraftThread(otherRef);

    // Same-thread citation must not show origin backlink
    useComposerDraftStore.getState().setPrompt(THREAD_REF, `${token} Same thread`);
    await screen.rerender(<BlockOriginBanner threadRef={THREAD_REF} messages={[]} />);
    expect(screen.container.querySelector('[data-testid="block-origin-banner"]')).toBeNull();
    useComposerDraftStore.getState().clearDraftThread(THREAD_REF);
  });

  it("folds to 4+4 before an inline thread details panel instead of clipping at the right edge", async () => {
    const actions = makeActions();
    function CanvasObstacleHarness({ showInlineDetails }: { readonly showInlineDetails: boolean }) {
      return (
        <div data-chat-canvas="" style={{ position: "relative", width: 1200, height: 420 }}>
          <OverlayHarness actions={actions} viewportWidth={1200} laneWidth={723} />
          {showInlineDetails ? (
            <aside
              data-thread-details-panel="inline"
              style={{ position: "absolute", left: 915, top: 12, width: 273, height: 380 }}
            >
              Details
            </aside>
          ) : null}
        </div>
      );
    }

    await using screen = await render(<CanvasObstacleHarness showInlineDetails />);

    await userEvent.hover(screen.getByTestId("first-paragraph"));
    const overlayEl = screen.getByTestId("block-hover-overlay");
    await expect.element(overlayEl).toHaveAttribute("data-layout", "medium");

    const overlayNode = screen.container.querySelector<HTMLElement>(
      '[data-testid="block-hover-overlay"]',
    )!;
    const inlineDetailsNode = screen.container.querySelector<HTMLElement>(
      '[data-thread-details-panel="inline"]',
    )!;
    expect(overlayNode.getBoundingClientRect().right).toBeLessThanOrEqual(
      inlineDetailsNode.getBoundingClientRect().left,
    );

    await screen.rerender(<CanvasObstacleHarness showInlineDetails={false} />);
    await userEvent.hover(screen.getByTestId("user-paragraph"));
    await userEvent.hover(screen.getByTestId("first-paragraph"));
    await expect
      .element(screen.getByTestId("block-hover-overlay"))
      .toHaveAttribute("data-layout", "wide");
  });

  it("renders BlockOriginBanner for a DraftId-keyed project draft and navigates back on click", async () => {
    const crossThreadCitation = {
      version: 1 as const,
      environmentId: ENV_ID,
      threadId: SOURCE_THREAD_ID,
      messageId: MESSAGE_ID,
      text: "Check the origin excerpt here",
      start: 0,
      end: 29,
      prefix: "",
      suffix: "",
    };
    const token = serializeAssistantCitation(crossThreadCitation);
    const projectId = ProjectId.make("project-1");
    const projectRef = scopeProjectRef(ENV_ID, projectId);
    const draftId = DraftId.make("draft-fresh-1");
    const draftThreadId = ThreadId.make("thread-draft-1");
    const draftThreadRef = { environmentId: ENV_ID, threadId: draftThreadId };

    useComposerDraftStore
      .getState()
      .setLogicalProjectDraftThreadId(`${ENV_ID}:${projectId}`, projectRef, draftId, {
        threadId: draftThreadId,
      });
    useComposerDraftStore.getState().setPrompt(draftId, `${token} Follow up in project?`);

    await using screen = await render(
      <BlockOriginBanner threadRef={draftThreadRef} messages={[]} />,
      {
        router: `/draft/${draftId}`,
      },
    );

    const banner = screen.getByTestId("block-origin-banner");
    await expect.element(banner).toBeVisible();
    await userEvent.click(banner.getByRole("button"));

    await expect
      .poll(() => screen.router?.state.location.pathname)
      .toBe(`/${ENV_ID}/${SOURCE_THREAD_ID}`);

    useComposerDraftStore.getState().clearDraftThread(draftId);
  });
});
