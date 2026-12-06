// @effect-diagnostics nodeBuiltinImport:off -- lstat inspection requires non-following link checks.
import * as NodeFSP from "node:fs/promises";
import { DesktopSharedFileReadSchema, PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as DesktopWebLinks from "../../app/DesktopWebLinks.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

class SharedFileReadError extends Schema.TaggedError<SharedFileReadError>()("SharedFileReadError", {
  cause: Schema.Defect(),
}) {}

const MIME_TYPE_OVERRIDES: Readonly<Record<string, string>> = {
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".txt": "text/plain",
};

function inferSharedFileMimeType(path: Path.Path, filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const override = MIME_TYPE_OVERRIDES[ext];
  if (override !== undefined) return override;
  return Option.getOrElse(Mime.getType(filePath), () => "application/octet-stream");
}

export const readSharedFile = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.READ_SHARED_FILE_CHANNEL,
  payload: Schema.String,
  result: Schema.NullOr(DesktopSharedFileReadSchema),
  handler: Effect.fn("desktop.ipc.sharedFiles.readSharedFile")(function* (filePath, event) {
    const window = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (
      event === undefined ||
      Option.isNone(window) ||
      window.value.webContents.id !== event.sender.id
    ) {
      return null;
    }

    const path = yield* Path.Path;
    const trimmed = filePath.trim();
    if (trimmed.length === 0 || !path.isAbsolute(trimmed)) {
      return null;
    }

    const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
    const allowed = yield* webLinks.consumeSharedFile(trimmed);
    if (!allowed) {
      return null;
    }

    const resolvedPath = path.resolve(trimmed);
    const stat = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(resolvedPath),
      catch: (cause) => new SharedFileReadError({ cause }),
    }).pipe(Effect.orElseSucceed(() => null));
    if (
      stat === null ||
      stat.isSymbolicLink() ||
      !stat.isFile() ||
      stat.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES
    ) {
      return null;
    }

    const buffer = yield* Effect.tryPromise({
      try: () => NodeFSP.readFile(resolvedPath),
      catch: (cause) => new SharedFileReadError({ cause }),
    }).pipe(Effect.orElseSucceed(() => null));
    if (buffer === null || buffer.byteLength > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
      return null;
    }

    return {
      name: path.basename(resolvedPath),
      mimeType: inferSharedFileMimeType(path, resolvedPath),
      bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    };
  }),
});
