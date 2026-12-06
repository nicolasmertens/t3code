// @effect-diagnostics nodeBuiltinImport:off -- tests create real temp files and symlinks.
import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopWebLinks from "../../app/DesktopWebLinks.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import { readSharedFile } from "./sharedFiles.ts";

function makeSharedFilesLayer(senderWebContentsId = 1) {
  const mainWindow = {
    webContents: {
      id: senderWebContentsId,
      isDestroyed: () => false,
      send: () => undefined,
      on: () => undefined,
      once: () => undefined,
      removeListener: () => undefined,
    },
  } as unknown as Electron.BrowserWindow;

  const electronWindowLayer = Layer.mock(ElectronWindow.ElectronWindow)({
    main: Effect.succeedSome(mainWindow),
    currentMainOrFirst: Effect.succeedSome(mainWindow),
  });
  const desktopWindowLayer = Layer.mock(DesktopWindow.DesktopWindow)({
    activate: Effect.void,
  });

  const webLinksLayer = DesktopWebLinks.layer.pipe(
    Layer.provide(electronWindowLayer),
    Layer.provide(desktopWindowLayer),
    Layer.provide(Path.layer),
  );

  return Layer.mergeAll(NodeServices.layer, electronWindowLayer, webLinksLayer);
}

describe("readSharedFile", () => {
  it.effect(
    "reads an explicitly shared regular file once, rejects symlinks, wrong senders, and ungranted or expired paths",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-shared-files-" });

        const pdfPath = path.join(tempDir, "brief.pdf");
        const secretPath = path.join(tempDir, "secret.txt");
        const linkPath = path.join(tempDir, "link.txt");
        const missingPath = path.join(tempDir, "missing.png");
        const pngPath = path.join(tempDir, "shot.png");

        yield* fs.writeFile(pdfPath, new Uint8Array([37, 80, 68, 70]));
        yield* fs.writeFileString(secretPath, "do not leak");
        yield* fs.writeFile(pngPath, new Uint8Array([137, 80, 78, 71]));
        yield* fs.symlink(secretPath, linkPath);

        const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
        const shareUrl = `browne://share?file=${encodeURIComponent(pdfPath)}&file=${encodeURIComponent(linkPath)}&file=${encodeURIComponent(missingPath)}&file=${encodeURIComponent(pngPath)}`;
        yield* webLinks.receive(shareUrl);

        // Wrong sender is rejected without consuming the grant.
        assert.strictEqual(yield* readSharedFile.handler(pdfPath, { sender: { id: 99 } }), null);

        // Valid granted regular file succeeds once, then is consumed.
        const firstRead = yield* readSharedFile.handler(pdfPath, { sender: { id: 1 } });
        assert.deepEqual(firstRead, {
          name: "brief.pdf",
          mimeType: "application/pdf",
          bytes: new Uint8Array([37, 80, 68, 70]),
        });
        assert.strictEqual(yield* readSharedFile.handler(pdfPath, { sender: { id: 1 } }), null);

        // Symlinks, non-granted files, directories, and missing files return null.
        assert.strictEqual(yield* readSharedFile.handler(linkPath, { sender: { id: 1 } }), null);
        assert.strictEqual(yield* readSharedFile.handler(secretPath, { sender: { id: 1 } }), null);
        assert.strictEqual(yield* readSharedFile.handler(tempDir, { sender: { id: 1 } }), null);
        assert.strictEqual(yield* readSharedFile.handler(missingPath, { sender: { id: 1 } }), null);

        // Expired grant returns null after TTL elapses.
        yield* TestClock.adjust(`${DesktopWebLinks.SHARED_FILE_GRANT_TTL_MS + 1} millis`);
        assert.strictEqual(yield* readSharedFile.handler(pngPath, { sender: { id: 1 } }), null);
      }).pipe(Effect.scoped, Effect.provide(makeSharedFilesLayer(1))),
  );
});
