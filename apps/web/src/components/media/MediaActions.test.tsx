import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ThreadId,
  type AuthSessionState,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { createElement, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const state = vi.hoisted(() => ({
  sessions: new Map<string, Pick<AuthSessionState, "authenticated" | "scopes">>(),
  operateGranted: true,
  remoteOpenMode: "remote-unavailable" as "local-exec" | "remote-links" | "remote-unavailable",
  serverConfig: null as {
    shellRevealInFileManager?: boolean;
    availableEditors: string[];
  } | null,
  mint: vi.fn(),
  download: vi.fn(),
  png: vi.fn(),
  revealDesktop: vi.fn(),
  openInEditor: vi.fn(),
  showMenu: vi.fn(),
  openFile: vi.fn(),
  clipboard: vi.fn(),
  copyText: vi.fn(),
  toastClose: vi.fn(),
  menuFinished: null as (() => void) | null,
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: <A,>(callback: A) => callback,
  useRef: <A,>(current: A) => ({ current }),
  useState: <A,>(initial: A) => [initial, () => {}],
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => state.serverConfig,
}));
vi.mock("../../remoteOpen", () => ({
  useRemoteOpenState: () =>
    state.remoteOpenMode === "remote-links"
      ? { mode: "remote-links", host: { kind: "ssh-alias", host: "agents" } }
      : { mode: state.remoteOpenMode },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { configValueAtom: (environmentId: string | null) => environmentId },
}));
vi.mock("../../state/shell", () => ({
  shellEnvironment: { openInEditor: {} },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => state.openInEditor,
}));
vi.mock("../../hooks/useCopyToClipboard", () => ({ writeTextToClipboard: state.copyText }));
vi.mock("../../localApi", () => ({
  readLocalApi: () => ({ contextMenu: { show: state.showMenu } }),
}));
vi.mock("../../state/assets", () => ({ assetEnvironment: { createUrl: {} } }));
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.mint }));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: (environmentId: string) => environmentId },
  readPreparedConnection: () => ({ httpBaseUrl: "https://host.test" }),
  readEnvironmentScope: (_environmentId: string, scope: string) =>
    scope === AuthOrchestrationOperateScope ? state.operateGranted : true,
  useEnvironmentScope: (_environmentId: string | null, scope: string) =>
    scope === AuthOrchestrationOperateScope ? state.operateGranted : true,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (environmentId: string) => ({
    data: state.sessions.get(environmentId) ?? null,
    error: null,
  }),
}));
vi.mock("../../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (environmentId: string) => {
      const session = state.sessions.get(environmentId);
      return session === undefined ? AsyncResult.initial() : AsyncResult.success(session);
    },
  },
}));
vi.mock("./mediaContent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mediaContent")>();
  return {
    extractRevealFolderName: actual.extractRevealFolderName,
    downloadMedia: state.download,
    readMediaBlob: actual.readMediaBlob,
    readMediaPng: state.png,
    revealMediaInDesktopFileManager: state.revealDesktop,
  };
});
vi.mock("../ui/tooltip", () => ({
  Tooltip: "Tooltip",
  TooltipTrigger: "TooltipTrigger",
  TooltipPopup: "TooltipPopup",
}));
vi.mock("../ui/toast", () => ({
  stackedThreadToast: <A,>(toast: A) => toast,
  toastManager: {
    add: (toast: { type: string }) => {
      if (toast.type !== "loading") state.menuFinished?.();
      return "toast";
    },
    update: () => state.menuFinished?.(),
    close: () => state.toastClose(),
  },
}));

import { MediaActions, useMediaActions, type MediaActionSource } from "./MediaActions";

const environmentId = EnvironmentId.make("media-environment");
const threadId = ThreadId.make("media-thread");
const granted: Pick<AuthSessionState, "authenticated" | "scopes"> = {
  authenticated: true,
  scopes: [AuthFilesystemReadScope],
};
const denied: Pick<AuthSessionState, "authenticated" | "scopes"> = {
  authenticated: true,
  scopes: [],
};

function hostSource(_tag: "workspace-file" | "media-file" = "media-file"): MediaActionSource {
  return {
    kind: "image",
    name: "image.png",
    src: null,
    asset: { environmentId, resource: { _tag, threadId, path: "/repo/image.png" } },
    reference: { kind: "file", path: "/repo/image.png", relativePath: "image.png" },
    onOpenFile: state.openFile,
  };
}

function openMenu(source: MediaActionSource) {
  const find = (node: ReactNode): ((event: unknown) => void) | undefined => {
    if (Array.isArray(node)) return node.map(find).find((handler) => handler !== undefined);
    if (!isValidElement<{ children?: ReactNode; onContextMenu?: (event: unknown) => void }>(node))
      return undefined;
    return node.props.onContextMenu ?? find(node.props.children);
  };
  const handler = find(MediaActions({ source, children: createElement("img") }));
  if (!handler) throw new Error("Media menu handler missing");
  handler({
    defaultPrevented: false,
    preventDefault() {},
    stopPropagation() {},
    currentTarget: { getBoundingClientRect: () => ({ left: 0, bottom: 0 }) },
    type: "contextmenu",
    button: 2,
    clientX: 1,
    clientY: 1,
  });
}

beforeEach(() => {
  state.sessions.clear();
  state.sessions.set(environmentId, denied);
  state.operateGranted = true;
  state.remoteOpenMode = "remote-unavailable";
  state.serverConfig = null;
  state.mint
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ relativeUrl: "/api/assets/image.png", expiresAt: 1 }));
  state.download.mockReset().mockResolvedValue(undefined);
  state.png.mockReset().mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  state.revealDesktop
    .mockReset()
    .mockResolvedValue({ path: "/Users/nico/Downloads/Browne/repo/image.png" });
  state.openInEditor.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.showMenu.mockReset().mockResolvedValue(null);
  state.openFile.mockReset();
  state.copyText.mockReset().mockResolvedValue(true);
  state.toastClose.mockReset();
  state.menuFinished = null;
  class TestClipboardItem {
    constructor(readonly items: Record<string, Promise<Blob>>) {}
  }
  state.clipboard.mockReset().mockImplementation(async (items: TestClipboardItem[]) => {
    await Promise.all(items.flatMap((item) => Object.values(item.items)));
  });
  vi.stubGlobal("ClipboardItem", TestClipboardItem);
  vi.stubGlobal("navigator", {
    platform: "MacIntel",
    clipboard: { write: state.clipboard },
  });
});

afterEach(() => vi.unstubAllGlobals());

it("saves the original image and copies the decoded preview", async () => {
  const { save, copyImage } = useMediaActions({
    kind: "image",
    name: "scan.tiff",
    src: "https://host.test/scan.tiff",
    copyImageSrc: "blob:decoded-preview",
  });

  await save();
  await copyImage();

  expect(state.download).toHaveBeenCalledWith("https://host.test/scan.tiff", "scan.tiff");
  expect(state.png).toHaveBeenCalledWith("blob:decoded-preview");
});

it("copies through the desktop main process, which works while the window is unfocused", async () => {
  const writeClipboardPng = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("window", { desktopBridge: { writeClipboardPng } });
  const { copyImage } = useMediaActions({
    kind: "image",
    name: "image.png",
    src: "https://host.test/image.png",
  });

  await copyImage();

  expect(state.png).toHaveBeenCalledWith("https://host.test/image.png");
  expect(writeClipboardPng).toHaveBeenCalledWith(new TextEncoder().encode("png"));
  expect(state.clipboard).not.toHaveBeenCalled();
});

it.each(["workspace-file"] as const)(
  "disables denied %s byte actions and prevents imperative requests",
  async (_tag) => {
    const source = hostSource(_tag);
    openMenu(source);
    expect(state.showMenu).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: "save", disabled: true }),
        expect.objectContaining({ id: "copy-image", disabled: true }),
        expect.objectContaining({ id: "open-file", disabled: true }),
      ]),
      { x: 1, y: 1 },
      "mouse",
    );
    await expect(useMediaActions(source).save()).rejects.toThrow("cannot read host files");
    await expect(useMediaActions(source).copyImage()).rejects.toThrow("cannot read host files");
    expect(state.mint).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
    expect(state.clipboard).not.toHaveBeenCalled();
  },
);
it.each(["save", "copy-image", "open-file"])(
  "rechecks access when %s is selected from an already open native menu",
  async (action) => {
    state.sessions.set(environmentId, granted);
    const choice = deferred<string>();
    const completed = deferred<void>();
    state.showMenu.mockReturnValue(choice.promise);
    state.menuFinished = () => completed.resolve();
    state.openFile.mockImplementation(() => completed.resolve());
    openMenu(hostSource());

    state.sessions.set(environmentId, denied);
    choice.resolve(action);
    await completed.promise;

    expect(state.mint).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
    expect(state.clipboard).not.toHaveBeenCalled();
    expect(state.openFile).not.toHaveBeenCalled();
  },
);

it("reveals local host media in place and enforces operate scope", async () => {
  state.sessions.set(environmentId, granted);
  state.remoteOpenMode = "local-exec";
  state.serverConfig = {
    shellRevealInFileManager: true,
    availableEditors: ["file-manager"],
  };
  const choice = deferred<string>();
  state.showMenu.mockReturnValue(choice.promise);
  openMenu(hostSource());
  expect(state.showMenu).toHaveBeenCalledWith(
    expect.arrayContaining([
      expect.objectContaining({
        id: "reveal-in-file-manager",
        label: "Open in Finder",
        disabled: false,
      }),
    ]),
    { x: 1, y: 1 },
    "mouse",
  );
  choice.resolve("reveal-in-file-manager");
  await vi.waitFor(() => expect(state.openInEditor).toHaveBeenCalledTimes(1));
  expect(state.openInEditor).toHaveBeenCalledWith({
    environmentId,
    input: { cwd: "/repo/image.png", editor: "file-manager", reveal: true },
  });
  expect(state.revealDesktop).not.toHaveBeenCalled();

  state.openInEditor.mockClear();
  state.operateGranted = false;
  const deniedChoice = deferred<string>();
  const completed = deferred<void>();
  state.showMenu.mockReturnValue(deniedChoice.promise);
  state.menuFinished = () => completed.resolve();
  openMenu(hostSource());
  expect(state.showMenu).toHaveBeenLastCalledWith(
    expect.arrayContaining([
      expect.objectContaining({ id: "reveal-in-file-manager", disabled: true }),
    ]),
    { x: 1, y: 1 },
    "mouse",
  );
  deniedChoice.resolve("reveal-in-file-manager");
  await completed.promise;
  expect(state.openInEditor).not.toHaveBeenCalled();
});

it("reveals remote media via desktop bridge and enforces read scope", async () => {
  state.remoteOpenMode = "remote-links";
  vi.stubGlobal("window", {
    desktopBridge: { revealMediaInFileManager: vi.fn() },
  });
  openMenu(hostSource());
  expect(state.showMenu).toHaveBeenCalledWith(
    expect.arrayContaining([
      expect.objectContaining({
        id: "reveal-in-file-manager",
        label: "Open in Finder",
        disabled: true,
      }),
    ]),
    { x: 1, y: 1 },
    "mouse",
  );
  await expect(useMediaActions(hostSource()).revealInFileManager()).rejects.toThrow(
    "cannot read host files",
  );
  expect(state.revealDesktop).not.toHaveBeenCalled();

  state.sessions.set(environmentId, granted);
  const choice = deferred<string>();
  state.showMenu.mockReturnValue(choice.promise);
  openMenu(hostSource());
  expect(state.showMenu).toHaveBeenLastCalledWith(
    expect.arrayContaining([
      expect.objectContaining({
        id: "reveal-in-file-manager",
        label: "Open in Finder",
        disabled: false,
      }),
    ]),
    { x: 1, y: 1 },
    "mouse",
  );
  choice.resolve("reveal-in-file-manager");
  await vi.waitFor(() => expect(state.revealDesktop).toHaveBeenCalledTimes(1));
  expect(state.revealDesktop).toHaveBeenCalledWith({
    url: "https://host.test/api/assets/image.png",
    fileName: "image.png",
    folderName: "repo",
    disallowHtml: true,
  });
  expect(state.toastClose).toHaveBeenCalledTimes(1);
});

it("omits Open in Finder when neither local file manager nor desktop reveal is available", () => {
  state.sessions.set(environmentId, granted);
  openMenu(hostSource());
  const items = state.showMenu.mock.calls[0]?.[0] as Array<{ id: string }>;
  expect(items.some((item) => item.id === "reveal-in-file-manager")).toBe(false);
});
