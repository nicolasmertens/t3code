import { parseDesktopShareLink } from "@t3tools/shared/shareLinks";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { WEB_LINK_OPEN_CHANNEL } from "../ipc/channels.ts";

export const SHARED_FILE_GRANT_TTL_MS = 60_000;

export const isWebLink = (value: string) => {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
};

export const isWebPageFile = (path: string) => /\.x?html?$/i.test(path);

export class DesktopWebLinks extends Context.Service<
  DesktopWebLinks,
  {
    readonly receive: (url: string) => Effect.Effect<void>;
    readonly setRendererReady: (ready: boolean) => Effect.Effect<void>;
    readonly consumeSharedFile: (filePath: string) => Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/app/DesktopWebLinks") {}

const make = Effect.gen(function* () {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const path = yield* Path.Path;
  const pending: Array<string> = [];
  const sharedFileGrants = new Map<string, number>();
  let listening: Electron.WebContents | null = null;
  let detachListening: (() => void) | null = null;
  let rendererHasListened = false;

  const pruneExpiredGrants = (nowMs: number) => {
    for (const [grantedPath, expiresAt] of sharedFileGrants) {
      if (expiresAt <= nowMs) sharedFileGrants.delete(grantedPath);
    }
  };

  const stopListening = () => {
    detachListening?.();
    detachListening = null;
    listening = null;
  };

  const flush = Effect.gen(function* () {
    if (listening === null || pending.length === 0) return;
    const window = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(window) || window.value.webContents !== listening) return;
    if (listening.isDestroyed()) {
      stopListening();
      return;
    }
    for (const url of pending.splice(0)) listening.send(WEB_LINK_OPEN_CHANNEL, url);
    yield* desktopWindow.activate.pipe(Effect.ignore);
  });

  const startListening = Effect.gen(function* () {
    const window = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(window) || window.value.webContents.isDestroyed()) return;
    const webContents = window.value.webContents;
    if (listening === webContents) return;
    stopListening();
    listening = webContents;
    rendererHasListened = true;
    const onNavigation = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (event.isMainFrame && !event.isSameDocument) stopListening();
    };
    webContents.on("did-start-navigation", onNavigation);
    webContents.on("render-process-gone", stopListening);
    webContents.once("destroyed", stopListening);
    detachListening = () => {
      webContents.removeListener("did-start-navigation", onNavigation);
      webContents.removeListener("render-process-gone", stopListening);
      webContents.removeListener("destroyed", stopListening);
    };
  });

  return DesktopWebLinks.of({
    receive: Effect.fn("DesktopWebLinks.receive")(function* (url) {
      const share = parseDesktopShareLink(url);
      if (share !== null && share.filePaths.length > 0) {
        const nowMs = yield* Clock.currentTimeMillis;
        pruneExpiredGrants(nowMs);
        const expiresAt = nowMs + SHARED_FILE_GRANT_TTL_MS;
        for (const filePath of share.filePaths) {
          sharedFileGrants.set(path.resolve(filePath), expiresAt);
        }
      }
      pending.push(url);
      yield* flush;
      if (!rendererHasListened || Option.isSome(yield* electronWindow.main)) return;
      // macOS fires `activate` only on reopen, not when a link opens the app.
      yield* desktopWindow.activate.pipe(Effect.ignore);
    }),
    setRendererReady: Effect.fn("DesktopWebLinks.setRendererReady")(function (ready) {
      return ready ? startListening : Effect.sync(stopListening);
    }, Effect.andThen(flush)),
    consumeSharedFile: Effect.fn("DesktopWebLinks.consumeSharedFile")(function* (filePath) {
      const trimmed = filePath.trim();
      if (trimmed.length === 0 || !path.isAbsolute(trimmed)) return false;
      const nowMs = yield* Clock.currentTimeMillis;
      pruneExpiredGrants(nowMs);
      const resolved = path.resolve(trimmed);
      const expiresAt = sharedFileGrants.get(resolved);
      if (expiresAt === undefined || expiresAt <= nowMs) {
        sharedFileGrants.delete(resolved);
        return false;
      }
      sharedFileGrants.delete(resolved);
      return true;
    }),
  });
});

export const layer = Layer.effect(DesktopWebLinks, make);
