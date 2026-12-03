import { type DockMenu, type DockMenuIcon, DockMenuSchema } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { SET_DOCK_MENU_CHANNEL } from "../channels.ts";

const DOCK_MENU_SYMBOLS: Record<DockMenuIcon, string> = {
  compose: "square.and.pencil",
  clipboard: "doc.on.clipboard",
  mail: "envelope",
};

function dockMenuIcon(icon: DockMenuIcon | undefined): Electron.NativeImage | undefined {
  if (icon === undefined) return undefined;
  try {
    const image = Electron.nativeImage.createMenuSymbol(DOCK_MENU_SYMBOLS[icon]);
    return image.isEmpty() ? undefined : image;
  } catch {
    return undefined;
  }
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
      case "action": {
        const icon = dockMenuIcon(entry.icon);
        return {
          label: entry.label,
          ...(icon ? { icon } : {}),
          click: () => onAction(entry.action),
        };
      }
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
