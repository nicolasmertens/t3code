import { type DockMenu, type DockMenuIcon, DockMenuSchema } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { SET_DOCK_MENU_CHANNEL } from "../channels.ts";

/**
 * The Dock draws its menu in its own process and drops item images (checked on macOS 27.2 with
 * SF Symbols via nativeImage.createMenuSymbol), so icons are monochrome text glyphs in the label.
 * U+FE0E keeps the envelope in text style instead of a color emoji.
 */
const DOCK_MENU_GLYPHS: Record<DockMenuIcon, string> = {
  compose: "\u270E",
  clipboard: "\u29C9",
  mail: "\u2709\uFE0E",
};

function dockMenuLabel(label: string, icon: DockMenuIcon | undefined): string {
  return icon === undefined ? label : `${DOCK_MENU_GLYPHS[icon]}  ${label}`;
}

export function buildDockMenuTemplate(
  menu: DockMenu,
  onAction: (action: string) => void,
): Electron.MenuItemConstructorOptions[] {
  return menu.map((entry): Electron.MenuItemConstructorOptions => {
    switch (entry.kind) {
      case "separator":
        return { type: "separator" };
      case "header":
        return { label: entry.label, enabled: false };
      case "action":
        return {
          label: dockMenuLabel(entry.label, entry.icon),
          click: () => onAction(entry.action),
        };
    }
  });
}

export const installDockMenu = Effect.fn("desktop.ipc.installDockMenu")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const platform = yield* HostProcess.Platform;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const dispatch = (action: string) => {
    runFork(
      desktopWindow
        .dispatchMenuAction(action, { reveal: true })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not dispatch dock menu action", cause),
          ),
        ),
    );
  };
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: SET_DOCK_MENU_CHANNEL,
      payload: DockMenuSchema,
      result: Schema.Void,
      handler: (menu) => {
        const dock = Electron.app.dock;
        if (platform !== "darwin" || dock === undefined) return Effect.void;
        return Effect.sync(() => {
          try {
            dock.setMenu(Electron.Menu.buildFromTemplate(buildDockMenuTemplate(menu, dispatch)));
            return null;
          } catch (error) {
            return error;
          }
        }).pipe(
          Effect.flatMap((error) =>
            error === null ? Effect.void : Effect.logWarning("Could not update dock menu", error),
          ),
        );
      },
    }),
  );
});
