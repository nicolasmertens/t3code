/* oxlint-disable t3code/no-global-process-runtime -- Build script invoked directly by Node outside the Effect runtime. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const DEFAULT_BUNDLE_ID = "com.nicolasmertens.browne";
const DEFAULT_DISPLAY_NAME = "Browne";
const DEFAULT_VERSION = "0.1.0";
const MIN_MACOS_VERSION = "13.0";
const EXECUTABLE_NAME = "BrowneShareExtension";
const PRINCIPAL_CLASS = "BrowneShareExtension.ShareViewController";

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function renderInfoPlist({ bundleId, displayName, version, hasIcon }) {
  const iconEntry = hasIcon ? `  <key>CFBundleIconFile</key>\n  <string>icon.icns</string>\n` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${escapeXml(displayName)}</string>
  <key>CFBundleExecutable</key>
  <string>${EXECUTABLE_NAME}</string>
${iconEntry}  <key>CFBundleIdentifier</key>
  <string>${escapeXml(`${bundleId}.share`)}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${escapeXml(displayName)}</string>
  <key>CFBundlePackageType</key>
  <string>XPC!</string>
  <key>CFBundleShortVersionString</key>
  <string>${escapeXml(version)}</string>
  <key>CFBundleSupportedPlatforms</key>
  <array>
    <string>MacOSX</string>
  </array>
  <key>CFBundleVersion</key>
  <string>${escapeXml(version)}</string>
  <key>LSMinimumSystemVersion</key>
  <string>${MIN_MACOS_VERSION}</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionAttributes</key>
    <dict>
      <key>NSExtensionActivationRule</key>
      <dict>
        <key>NSExtensionActivationSupportsAttachmentsWithMaxCount</key>
        <integer>10</integer>
        <key>NSExtensionActivationSupportsAttachmentsWithMinCount</key>
        <integer>1</integer>
        <key>NSExtensionActivationSupportsFileWithMaxCount</key>
        <integer>10</integer>
        <key>NSExtensionActivationSupportsImageWithMaxCount</key>
        <integer>10</integer>
        <key>NSExtensionActivationSupportsText</key>
        <true/>
        <key>NSExtensionActivationSupportsWebPageWithMaxCount</key>
        <integer>1</integer>
        <key>NSExtensionActivationSupportsWebURLWithMaxCount</key>
        <integer>1</integer>
      </dict>
    </dict>
    <key>NSExtensionPointIdentifier</key>
    <string>com.apple.share-services</string>
    <key>NSExtensionPrincipalClass</key>
    <string>${PRINCIPAL_CLASS}</string>
  </dict>
</dict>
</plist>
`;
}

const hostArch = process.arch;
const hostPlatform = process.platform;

const { values } = NodeUtil.parseArgs({
  options: {
    output: { type: "string" },
    arch: { type: "string", default: hostArch },
    version: { type: "string", default: DEFAULT_VERSION },
    "bundle-id": { type: "string", default: DEFAULT_BUNDLE_ID },
    "display-name": { type: "string", default: DEFAULT_DISPLAY_NAME },
    icon: { type: "string" },
  },
});

const required = values.output !== undefined;

if (hostPlatform !== "darwin") {
  if (required) {
    throw new Error("The macOS Share Extension can only be built on macOS.");
  }
} else {
  const targets = { arm64: ["arm64"], x64: ["x86_64"], universal: ["arm64", "x86_64"] }[
    values.arch
  ];
  if (targets === undefined) {
    throw new Error(`Unsupported macOS architecture: ${values.arch}`);
  }

  const root = NodeURL.fileURLToPath(
    new URL("../../../native/macos-share-extension/", import.meta.url),
  );
  const sources = ["SharePayload.swift", "ShareViewController.swift"].map((file) =>
    NodePath.resolve(root, file),
  );
  const entitlementsPath = NodePath.resolve(root, "entitlements.plist");
  const output =
    values.output ?? NodePath.resolve(root, "build", values.arch, `${EXECUTABLE_NAME}.appex`);
  const iconPath = values.icon ? NodePath.resolve(values.icon) : undefined;
  const hasIcon = iconPath !== undefined && NodeFS.existsSync(iconPath);
  const bundleExecutable = NodePath.join(output, "Contents", "MacOS", EXECUTABLE_NAME);
  const bundlePlist = NodePath.join(output, "Contents", "Info.plist");

  const inputMtimes = [
    ...sources.map((source) => NodeFS.statSync(source).mtimeMs),
    NodeFS.statSync(entitlementsPath).mtimeMs,
    NodeFS.statSync(NodeURL.fileURLToPath(import.meta.url)).mtimeMs,
    ...(hasIcon ? [NodeFS.statSync(iconPath).mtimeMs] : []),
  ];
  const latestInputMtime = Math.max(...inputMtimes);

  let current = false;
  try {
    current =
      NodeFS.statSync(bundleExecutable).mtimeMs >= latestInputMtime &&
      NodeFS.statSync(bundlePlist).mtimeMs >= latestInputMtime;
  } catch {}

  if (!current) {
    NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
    const stageBundle = `${output}.${process.pid}.tmp`;
    const contentsDir = NodePath.join(stageBundle, "Contents");
    const macOsDir = NodePath.join(contentsDir, "MacOS");
    const resourcesDir = NodePath.join(contentsDir, "Resources");
    const slices = targets.map((target) => `${stageBundle}.${target}.bin`);

    try {
      NodeFS.rmSync(stageBundle, { recursive: true, force: true });
      NodeFS.mkdirSync(macOsDir, { recursive: true });
      NodeFS.mkdirSync(resourcesDir, { recursive: true });

      targets.forEach((target, index) => {
        NodeChildProcess.execFileSync(
          "xcrun",
          [
            "swiftc",
            "-O",
            "-swift-version",
            "6",
            "-parse-as-library",
            "-application-extension",
            "-module-name",
            EXECUTABLE_NAME,
            "-target",
            `${target}-apple-macos${MIN_MACOS_VERSION}`,
            "-framework",
            "Foundation",
            "-framework",
            "AppKit",
            "-framework",
            "UniformTypeIdentifiers",
            "-Xlinker",
            "-e",
            "-Xlinker",
            "_NSExtensionMain",
            ...sources,
            "-o",
            slices[index],
          ],
          { stdio: "inherit" },
        );
      });

      NodeChildProcess.execFileSync(
        "xcrun",
        ["lipo", "-create", ...slices, "-output", NodePath.join(macOsDir, EXECUTABLE_NAME)],
        { stdio: "inherit" },
      );

      if (hasIcon) {
        NodeFS.copyFileSync(iconPath, NodePath.join(resourcesDir, "icon.icns"));
      }

      NodeFS.writeFileSync(
        NodePath.join(contentsDir, "Info.plist"),
        renderInfoPlist({
          bundleId: values["bundle-id"] ?? DEFAULT_BUNDLE_ID,
          displayName: values["display-name"] ?? DEFAULT_DISPLAY_NAME,
          version: values.version ?? DEFAULT_VERSION,
          hasIcon,
        }),
        "utf8",
      );

      NodeFS.rmSync(output, { recursive: true, force: true });
      NodeFS.renameSync(stageBundle, output);
    } catch (cause) {
      if (required) {
        throw new Error("Building the macOS Share Extension requires Xcode tools.", { cause });
      }
      console.warn("Skipping the macOS Share Extension build because Xcode tools failed.");
    } finally {
      NodeFS.rmSync(stageBundle, { recursive: true, force: true });
      for (const slice of slices) {
        NodeFS.rmSync(slice, { force: true });
      }
    }
  }
}
