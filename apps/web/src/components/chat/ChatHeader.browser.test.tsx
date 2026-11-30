import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({
  title: "",
  tagCalls: [] as Array<{ threadId: string; tag: string; tagged: boolean }>,
}));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({
      input,
    }: {
      input: { title?: string; threadId?: string; tag?: string; tagged?: boolean };
    }) => {
      if (typeof input.title === "string") {
        persisted.title = input.title;
      } else if (typeof input.threadId === "string" && typeof input.tag === "string") {
        persisted.tagCalls.push({
          threadId: input.threadId,
          tag: input.tag,
          tagged: Boolean(input.tagged),
        });
      }
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({ openMenu, closeMenu: () => {} }),
}));

import { render, stubGlobal } from "../../../test/render";
import { ChatHeader } from "./ChatHeader";

function header(title: string) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await screen.getByText("Outside rename").click();

    await expect.element(input).not.toBeInTheDocument();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    expect(persisted.title).toBe("My edited title");
  },
);

it("opens the thread menu on a desktop title click without waiting", async () => {
  openMenu.mockClear();
  using _bridge = stubGlobal("desktopBridge", {});
  await using screen = await render(header("New thread"));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).click();
  expect(openMenu).toHaveBeenCalledOnce();
});

it("keeps the Escape that cancels a rename from also reaching window shortcuts", async () => {
  persisted.title = "New thread";
  await using screen = await render(header(persisted.title));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await input.fill("Unsaved title");

  // The thread find bar closes from a window keydown listener that skips handled events.
  const windowEscapes: boolean[] = [];
  const recordEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") windowEscapes.push(event.defaultPrevented);
  };
  window.addEventListener("keydown", recordEscape);
  using _listener = {
    [Symbol.dispose]: () => window.removeEventListener("keydown", recordEscape),
  };
  await userEvent.keyboard("{Escape}");

  await expect.element(input).not.toBeInTheDocument();
  expect(persisted.title).toBe("New thread");
  expect(windowEscapes).toEqual([true]);
});

it("renders and edits scratch thread tags next to No project in the header", async () => {
  persisted.tagCalls = [];
  const environmentId = EnvironmentId.make("environment");
  const scratchProject = {
    id: ProjectId.make("scratch"),
    environmentId,
    title: "No project",
    workspaceRoot: "/scratch",
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    isScratch: true as const,
  } as unknown as EnvironmentProject;
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="One-off chat"
      activeThreadTags={["MRTNS"]}
      isServerThread
      activeProject={scratchProject}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );

  const headerTags = screen.container.querySelector<HTMLElement>(
    '[data-scratch-thread-tags="header"]',
  );
  expect(headerTags?.textContent).toContain("MRTNS");

  const trigger = screen.container.querySelector<HTMLElement>(
    '[data-scratch-tag-trigger="header"]',
  );
  if (!trigger) throw new Error("Scratch header tag trigger did not render.");
  await userEvent.click(trigger);
  const input = page.getByRole("textbox", { name: "Add tag" });
  await expect.element(input).toBeVisible();
  await input.fill("Urgent");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(persisted.tagCalls).toContainEqual({
      threadId: "thread",
      tag: "Urgent",
      tagged: true,
    });
  });

  await userEvent.click(screen.getByRole("button", { name: "Remove tag MRTNS" }));
  await vi.waitFor(() => {
    expect(persisted.tagCalls).toContainEqual({
      threadId: "thread",
      tag: "MRTNS",
      tagged: false,
    });
  });
});
