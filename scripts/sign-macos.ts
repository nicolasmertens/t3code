// @effect-diagnostics nodeBuiltinImport:off -- invoked as an electron-builder macOS signing hook.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { sign as signApplication, type SignOptions } from "@electron/osx-sign";

const SHARE_EXTENSION_ENTITLEMENTS = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../native/macos-share-extension/entitlements.plist",
);

function matchesIgnoreEntry(entry: unknown, filePath: string): boolean {
  if (typeof entry === "function") {
    return (entry as (file: string) => boolean)(filePath);
  }
  if (entry instanceof RegExp) {
    return entry.test(filePath);
  }
  if (typeof entry === "string") {
    return new RegExp(entry).test(filePath);
  }
  return false;
}

function matchesIgnore(existing: SignOptions["ignore"], filePath: string): boolean {
  if (existing === undefined) return false;
  if (Array.isArray(existing)) {
    return existing.some((entry) => matchesIgnoreEntry(entry, filePath));
  }
  return matchesIgnoreEntry(existing, filePath);
}

export default async function sign(options: SignOptions): Promise<void> {
  const pluginsDir = NodePath.join(options.app, "Contents", "PlugIns");
  let appexBundles: string[] = [];
  try {
    appexBundles = NodeFS.readdirSync(pluginsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.endsWith(".appex"))
      .map((entry) => NodePath.join(pluginsDir, entry.name));
  } catch {
    appexBundles = [];
  }

  if (appexBundles.length > 0) {
    const identity = options.identity ?? process.env.CSC_NAME?.trim();
    if (!identity) {
      throw new Error(
        `Cannot sign app extensions in ${pluginsDir}: no macOS signing identity was provided.`,
      );
    }
    for (const appexPath of appexBundles) {
      const args = [
        "--force",
        "--sign",
        identity,
        ...(options.keychain ? ["--keychain", options.keychain] : []),
        "--timestamp",
        "--options",
        "runtime",
        "--entitlements",
        SHARE_EXTENSION_ENTITLEMENTS,
        appexPath,
      ];
      NodeChildProcess.execFileSync("/usr/bin/codesign", args, { stdio: "inherit" });
    }
  }

  await signApplication({
    ...options,
    batchCodesignCalls: true,
    ignore: (filePath: string) =>
      filePath.includes(".appex") || matchesIgnore(options.ignore, filePath),
  });
}
