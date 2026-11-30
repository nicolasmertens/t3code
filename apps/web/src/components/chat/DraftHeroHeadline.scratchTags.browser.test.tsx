import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

const SCRATCH_WORKSPACE_ROOT = "/workspace/No project";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Effect, Layer, Stream] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Effect"),
      import("effect/Layer"),
      import("effect/Stream"),
    ]);
    const wrappedDriver = {
      ...fakeDriver,
      connect: (...args: Parameters<FakeDriver["connect"]>) =>
        fakeDriver.connect(...args).pipe(
          Effect.map((lease) => ({
            ...lease,
            session: {
              ...lease.session,
              initialConfig: lease.session.initialConfig.pipe(
                Effect.map((config) => ({
                  ...config,
                  scratchWorkspaceRoot: SCRATCH_WORKSPACE_ROOT,
                })),
              ),
              subscribeServerConfig: () =>
                lease.session.subscribeServerConfig().pipe(
                  Stream.map((event) =>
                    event.type === "snapshot"
                      ? {
                          ...event,
                          config: {
                            ...event.config,
                            scratchWorkspaceRoot: SCRATCH_WORKSPACE_ROOT,
                          },
                        }
                      : event,
                  ),
                ),
            },
          })),
        ),
    };
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, wrappedDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it("shows and edits tags next to No project in the hero and header for a scratch draft", async () => {
  using stack = new DisposableStack();
  const scratchProjectId = ProjectId.make("project-scratch");
  stack.use(
    installFakeEnvironment([], {
      extraProjects: [{ id: scratchProjectId, title: "No project" }],
    }),
  );
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const scratchRef = scopeProjectRef(ENVIRONMENT_ID, scratchProjectId);
  const draftId = DraftId.make("draft-scratch-tags");
  useComposerDraftStore.getState().setProjectDraftThreadId(scratchRef, draftId, {
    tags: ["MRTNS"],
  });
  stack.defer(() => {
    useComposerDraftStore.getState().clearComposerContent(draftId);
    useComposerDraftStore.getState().clearProjectDraftThreadId(scratchRef);
  });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    router: false,
  });

  await expect.element(page.getByText("No project", { exact: true }).first()).toBeVisible();
  await vi.waitFor(() => {
    expect(document.querySelector('[data-scratch-thread-tags="hero"]')).not.toBeNull();
    expect(document.querySelector('[data-scratch-thread-tags="header"]')).not.toBeNull();
  });
  const heroContainer = document.querySelector<HTMLElement>('[data-scratch-thread-tags="hero"]')!;
  const headerContainer = document.querySelector<HTMLElement>(
    '[data-scratch-thread-tags="header"]',
  )!;
  expect(heroContainer.textContent).toContain("MRTNS");
  expect(headerContainer.textContent).toContain("MRTNS");

  const trigger = document.querySelector<HTMLElement>('[data-scratch-tag-trigger="hero"]');
  if (!trigger) throw new Error("Scratch hero tag trigger did not render.");
  await userEvent.click(page.elementLocator(trigger));
  const input = page.getByRole("textbox", { name: "Add tag" });
  await expect.element(input).toBeVisible();
  await input.fill("Work");
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() => {
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.tags).toEqual([
      "MRTNS",
      "Work",
    ]);
  });

  await userEvent.click(
    page.elementLocator(heroContainer).getByRole("button", { name: "Remove tag MRTNS" }),
  );
  await vi.waitFor(() => {
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.tags).toEqual(["Work"]);
  });
});
