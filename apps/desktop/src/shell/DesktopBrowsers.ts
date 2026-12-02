import type {
  DesktopBrowserApp,
  DesktopBrowserProfile,
  DesktopOpenUrlInBrowserInput,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ElectronShell from "../electron/ElectronShell.ts";

type BrowserEngine = "chromium" | "firefox" | "safari" | "webkit";
type BrowserPrivateModeLabel = DesktopBrowserApp["privateModeLabel"];

interface BrowserDefinition {
  readonly id: string;
  readonly name: string;
  readonly engine: BrowserEngine;
  readonly supportsPrivate: boolean;
  readonly privateModeLabel: BrowserPrivateModeLabel;
  readonly privateFlag?: string;
  readonly macBundleIds: readonly string[];
  readonly macAppNames: readonly string[];
  readonly macUserDataSegments?: readonly string[];
  readonly linuxBinaries?: readonly string[];
  readonly linuxDesktopIds?: readonly string[];
  readonly linuxConfigSegments?: readonly string[];
  readonly windowsPaths?: readonly string[];
  readonly windowsLocalPaths?: readonly string[];
  readonly windowsUserDataSegments?: readonly string[];
}

export const KNOWN_BROWSERS: ReadonlyArray<BrowserDefinition> = [
  {
    id: "safari",
    name: "Safari",
    engine: "safari",
    supportsPrivate: false,
    privateModeLabel: "private",
    macBundleIds: ["com.apple.Safari"],
    macAppNames: ["Safari.app"],
  },
  {
    id: "chrome",
    name: "Google Chrome",
    engine: "chromium",
    supportsPrivate: true,
    privateModeLabel: "incognito",
    privateFlag: "--incognito",
    macBundleIds: ["com.google.Chrome"],
    macAppNames: ["Google Chrome.app"],
    macUserDataSegments: ["Google", "Chrome"],
    linuxBinaries: ["google-chrome", "google-chrome-stable"],
    linuxDesktopIds: ["google-chrome.desktop"],
    linuxConfigSegments: ["google-chrome"],
    windowsPaths: ["Google\\Chrome\\Application\\chrome.exe"],
    windowsLocalPaths: ["Google\\Chrome\\Application\\chrome.exe"],
    windowsUserDataSegments: ["Google", "Chrome", "User Data"],
  },
  {
    id: "chrome-canary",
    name: "Google Chrome Canary",
    engine: "chromium",
    supportsPrivate: true,
    privateModeLabel: "incognito",
    privateFlag: "--incognito",
    macBundleIds: ["com.google.Chrome.canary"],
    macAppNames: ["Google Chrome Canary.app"],
    macUserDataSegments: ["Google", "Chrome Canary"],
    windowsLocalPaths: ["Google\\Chrome SxS\\Application\\chrome.exe"],
    windowsUserDataSegments: ["Google", "Chrome SxS", "User Data"],
  },
  {
    id: "brave",
    name: "Brave",
    engine: "chromium",
    supportsPrivate: true,
    privateModeLabel: "incognito",
    privateFlag: "--incognito",
    macBundleIds: ["com.brave.Browser"],
    macAppNames: ["Brave Browser.app"],
    macUserDataSegments: ["BraveSoftware", "Brave-Browser"],
    linuxBinaries: ["brave-browser", "brave"],
    linuxDesktopIds: ["brave-browser.desktop"],
    linuxConfigSegments: ["BraveSoftware", "Brave-Browser"],
    windowsPaths: ["BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
    windowsLocalPaths: ["BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
    windowsUserDataSegments: ["BraveSoftware", "Brave-Browser", "User Data"],
  },
  {
    id: "edge",
    name: "Microsoft Edge",
    engine: "chromium",
    supportsPrivate: true,
    privateModeLabel: "inprivate",
    privateFlag: "--inprivate",
    macBundleIds: ["com.microsoft.edgemac"],
    macAppNames: ["Microsoft Edge.app"],
    macUserDataSegments: ["Microsoft Edge"],
    linuxBinaries: ["microsoft-edge", "microsoft-edge-stable"],
    linuxDesktopIds: ["microsoft-edge.desktop"],
    linuxConfigSegments: ["microsoft-edge"],
    windowsPaths: ["Microsoft\\Edge\\Application\\msedge.exe"],
    windowsUserDataSegments: ["Microsoft", "Edge", "User Data"],
  },
  {
    id: "arc",
    name: "Arc",
    engine: "chromium",
    supportsPrivate: true,
    privateModeLabel: "incognito",
    privateFlag: "--incognito",
    macBundleIds: ["company.thebrowser.Browser"],
    macAppNames: ["Arc.app"],
    macUserDataSegments: ["Arc", "User Data"],
    windowsLocalPaths: ["Programs\\Arc\\Arc.exe"],
  },
  {
    id: "dia",
    name: "Dia",
    engine: "chromium",
    supportsPrivate: true,
    privateModeLabel: "incognito",
    privateFlag: "--incognito",
    macBundleIds: ["company.thebrowser.dia"],
    macAppNames: ["Dia.app"],
    macUserDataSegments: ["Dia", "User Data"],
  },
  {
    id: "vivaldi",
    name: "Vivaldi",
    engine: "chromium",
    supportsPrivate: true,
    privateModeLabel: "incognito",
    privateFlag: "--incognito",
    macBundleIds: ["com.vivaldi.Vivaldi"],
    macAppNames: ["Vivaldi.app"],
    macUserDataSegments: ["Vivaldi"],
    linuxBinaries: ["vivaldi", "vivaldi-stable"],
    linuxDesktopIds: ["vivaldi-stable.desktop"],
    linuxConfigSegments: ["vivaldi"],
    windowsLocalPaths: ["Vivaldi\\Application\\vivaldi.exe"],
    windowsUserDataSegments: ["Vivaldi", "User Data"],
  },
  {
    id: "opera",
    name: "Opera",
    engine: "chromium",
    supportsPrivate: true,
    privateModeLabel: "private",
    privateFlag: "--private",
    macBundleIds: ["com.operasoftware.Opera"],
    macAppNames: ["Opera.app"],
    macUserDataSegments: ["com.operasoftware.Opera"],
    linuxBinaries: ["opera"],
    linuxDesktopIds: ["opera.desktop"],
    linuxConfigSegments: ["opera"],
    windowsLocalPaths: ["Programs\\Opera\\opera.exe"],
  },
  {
    id: "helium",
    name: "Helium",
    engine: "chromium",
    supportsPrivate: true,
    privateModeLabel: "incognito",
    privateFlag: "--incognito",
    macBundleIds: ["net.imput.helium"],
    macAppNames: ["Helium.app"],
    macUserDataSegments: ["net.imput.helium"],
    linuxBinaries: ["helium", "helium-browser"],
    linuxConfigSegments: ["net.imput.helium"],
    windowsLocalPaths: ["imput\\Helium\\Application\\helium.exe"],
    windowsUserDataSegments: ["imput", "Helium", "User Data"],
  },
  {
    id: "chromium",
    name: "Chromium",
    engine: "chromium",
    supportsPrivate: true,
    privateModeLabel: "incognito",
    privateFlag: "--incognito",
    macBundleIds: ["org.chromium.Chromium"],
    macAppNames: ["Chromium.app"],
    macUserDataSegments: ["Chromium"],
    linuxBinaries: ["chromium", "chromium-browser"],
    linuxDesktopIds: ["chromium.desktop", "chromium-browser.desktop"],
    linuxConfigSegments: ["chromium"],
  },
  {
    id: "firefox",
    name: "Firefox",
    engine: "firefox",
    supportsPrivate: true,
    privateModeLabel: "private",
    privateFlag: "-private-window",
    macBundleIds: ["org.mozilla.firefox"],
    macAppNames: ["Firefox.app"],
    macUserDataSegments: ["Firefox"],
    linuxBinaries: ["firefox"],
    linuxDesktopIds: ["firefox.desktop"],
    windowsPaths: ["Mozilla Firefox\\firefox.exe"],
  },
  {
    id: "firefox-developer",
    name: "Firefox Developer Edition",
    engine: "firefox",
    supportsPrivate: true,
    privateModeLabel: "private",
    privateFlag: "-private-window",
    macBundleIds: ["org.mozilla.firefoxdeveloperedition"],
    macAppNames: ["Firefox Developer Edition.app"],
    macUserDataSegments: ["Firefox"],
    linuxBinaries: ["firefox-developer-edition"],
  },
  {
    id: "zen",
    name: "Zen",
    engine: "firefox",
    supportsPrivate: true,
    privateModeLabel: "private",
    privateFlag: "-private-window",
    macBundleIds: ["app.zen-browser.zen"],
    macAppNames: ["Zen.app", "Zen Browser.app"],
    macUserDataSegments: ["zen"],
    linuxBinaries: ["zen-browser", "zen"],
    linuxDesktopIds: ["zen.desktop", "app.zen_browser.zen.desktop"],
    linuxConfigSegments: ["zen"],
    windowsPaths: ["Zen Browser\\zen.exe"],
  },
  {
    id: "orion",
    name: "Orion",
    engine: "webkit",
    supportsPrivate: false,
    privateModeLabel: "private",
    macBundleIds: ["com.kagi.kagimacOS"],
    macAppNames: ["Orion.app"],
  },
];

const ChromiumLocalStateSchema = Schema.fromJsonString(
  Schema.Struct({
    profile: Schema.optionalKey(
      Schema.Struct({
        info_cache: Schema.optionalKey(
          Schema.Record(
            Schema.String,
            Schema.Struct({
              name: Schema.optionalKey(Schema.String),
            }),
          ),
        ),
      }),
    ),
  }),
);
const decodeChromiumLocalState = Schema.decodeUnknownOption(ChromiumLocalStateSchema);

const LaunchServicesSchema = Schema.fromJsonString(
  Schema.Struct({
    LSHandlers: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          LSHandlerURLScheme: Schema.optionalKey(Schema.String),
          LSHandlerRoleAll: Schema.optionalKey(Schema.String),
        }),
      ),
    ),
  }),
);
const decodeLaunchServices = Schema.decodeUnknownOption(LaunchServicesSchema);

const isSafeProfileId = (id: string): boolean =>
  id.length > 0 &&
  id !== "." &&
  id !== ".." &&
  !/[\\/]/.test(id) &&
  !id.includes("\u0000") &&
  id !== "System Profile" &&
  id !== "Guest Profile";

export function parseChromiumProfiles(
  localStateJson: string,
): ReadonlyArray<DesktopBrowserProfile> {
  const decoded = decodeChromiumLocalState(localStateJson);
  if (Option.isNone(decoded)) return [];
  const infoCache = decoded.value.profile?.info_cache;
  if (!infoCache) return [];
  const profiles: Array<DesktopBrowserProfile> = [];
  for (const [id, info] of Object.entries(infoCache)) {
    if (!isSafeProfileId(id)) continue;
    profiles.push({
      id,
      name: info.name?.trim() || id,
    });
  }
  return profiles;
}

export function parseFirefoxProfilesIni(ini: string): ReadonlyArray<DesktopBrowserProfile> {
  const seen = new Set<string>();
  const profiles: Array<DesktopBrowserProfile> = [];
  let inProfileSection = false;
  let currentName: string | undefined;

  const flush = () => {
    if (!inProfileSection || currentName === undefined) {
      currentName = undefined;
      return;
    }
    const trimmed = currentName.trim();
    if (trimmed.length > 0 && !trimmed.includes("\u0000") && !seen.has(trimmed)) {
      seen.add(trimmed);
      profiles.push({ id: trimmed, name: trimmed });
    }
    currentName = undefined;
  };

  for (const rawLine of ini.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("[")) {
      flush();
      inProfileSection = /^\[Profile\d+\]$/i.test(line);
      continue;
    }
    if (!inProfileSection) continue;
    const separator = line.indexOf("=");
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    if (key === "name") {
      currentName = line.slice(separator + 1);
    }
  }
  flush();
  return profiles;
}

export function parseMacDefaultHttpsBundleId(launchServicesJson: string): string {
  const decoded = decodeLaunchServices(launchServicesJson);
  if (Option.isNone(decoded)) return "com.apple.safari";
  const handlers = decoded.value.LSHandlers ?? [];
  const httpsHandler = handlers.find(
    (entry) => entry.LSHandlerURLScheme?.toLowerCase() === "https" && entry.LSHandlerRoleAll,
  );
  const httpHandler = handlers.find(
    (entry) => entry.LSHandlerURLScheme?.toLowerCase() === "http" && entry.LSHandlerRoleAll,
  );
  const role = (httpsHandler ?? httpHandler)?.LSHandlerRoleAll?.trim().toLowerCase();
  return role && role.length > 0 ? role : "com.apple.safari";
}

export function parseSafeHttpUrl(rawUrl: string): string | null {
  const safe = ElectronShell.parseSafeExternalUrl(rawUrl);
  if (Option.isNone(safe)) return null;
  try {
    const parsed = new URL(safe.value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function buildBrowserLaunchCommand(input: {
  readonly platform: NodeJS.Platform;
  readonly definition: BrowserDefinition;
  readonly executablePath: string;
  readonly url: string;
  readonly profileId?: string | undefined;
  readonly privateMode?: boolean | undefined;
}): { readonly command: string; readonly args: ReadonlyArray<string> } {
  const profileId = input.profileId?.trim() || undefined;
  const privateMode = input.privateMode === true && input.definition.supportsPrivate;
  const engineArgs = buildEngineArgs({
    definition: input.definition,
    url: input.url,
    profileId,
    privateMode,
  });

  if (input.platform === "darwin") {
    if (!profileId && !privateMode) {
      return {
        command: "/usr/bin/open",
        args: ["-a", input.executablePath, input.url],
      };
    }
    return {
      command: "/usr/bin/open",
      args: ["-n", "-a", input.executablePath, "--args", ...engineArgs],
    };
  }

  return {
    command: input.executablePath,
    args: engineArgs,
  };
}

function buildEngineArgs(input: {
  readonly definition: BrowserDefinition;
  readonly url: string;
  readonly profileId: string | undefined;
  readonly privateMode: boolean;
}): ReadonlyArray<string> {
  if (input.definition.engine === "chromium") {
    return [
      ...(input.profileId ? [`--profile-directory=${input.profileId}`] : []),
      ...(input.privateMode && input.definition.privateFlag ? [input.definition.privateFlag] : []),
      input.url,
    ];
  }
  if (input.definition.engine === "firefox") {
    return [
      ...(input.profileId ? ["-P", input.profileId] : []),
      ...(input.privateMode ? ["-private-window", input.url] : ["-new-tab", input.url]),
    ];
  }
  return [input.url];
}

interface DiscoveredBrowser {
  readonly app: DesktopBrowserApp;
  readonly executablePath: string;
  readonly definition: BrowserDefinition;
}

const DISCOVERY_CACHE_TTL_MS = 30_000;
let cachedDiscovery:
  | {
      readonly key: string;
      readonly expiresAtMs: number;
      readonly browsers: ReadonlyArray<DiscoveredBrowser>;
    }
  | undefined;

export function clearBrowserDiscoveryCacheForTests(): void {
  cachedDiscovery = undefined;
}

const readProcessStdout = Effect.fn("desktop.browsers.readProcessStdout")(
  function* (command: string, args: ReadonlyArray<string>) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(command, args, {
        stdin: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    const [stdout, exitCode] = yield* Effect.all(
      [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
      { concurrency: "unbounded" },
    );
    return exitCode === 0 ? stdout.trim() : "";
  },
  Effect.scoped,
  Effect.timeout("2 seconds"),
  Effect.orElseSucceed(() => ""),
);

const pathExists = (targetPath: string) =>
  FileSystem.FileSystem.use((fs) => fs.exists(targetPath)).pipe(Effect.orElseSucceed(() => false));

const readOptionalFileString = (targetPath: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(targetPath)).pipe(
    Effect.orElseSucceed(() => undefined),
  );

const findMacAppBundlePath = Effect.fn("desktop.browsers.findMacAppBundlePath")(function* (
  definition: BrowserDefinition,
  home: string,
) {
  const path = yield* Path.Path;
  const roots = ["/Applications", ...(home ? [path.join(home, "Applications")] : [])];
  for (const root of roots) {
    for (const appName of definition.macAppNames) {
      const candidate = path.join(root, appName);
      if (yield* pathExists(candidate)) {
        return candidate;
      }
    }
  }
  return null;
});

const findBrowserProfiles = Effect.fn("desktop.browsers.findBrowserProfiles")(function* (
  definition: BrowserDefinition,
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
) {
  const path = yield* Path.Path;
  if (definition.engine === "chromium") {
    const dataDirs: string[] = [];
    if (platform === "darwin" && home && definition.macUserDataSegments) {
      dataDirs.push(
        path.join(home, "Library", "Application Support", ...definition.macUserDataSegments),
      );
    } else if (platform === "linux" && definition.linuxConfigSegments) {
      const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
      const configRoot =
        xdgConfigHome && path.isAbsolute(xdgConfigHome)
          ? xdgConfigHome
          : home
            ? path.join(home, ".config")
            : undefined;
      if (configRoot) {
        dataDirs.push(path.join(configRoot, ...definition.linuxConfigSegments));
      }
    } else if (platform === "win32" && definition.windowsUserDataSegments) {
      const localAppData = env.LOCALAPPDATA?.trim();
      if (localAppData) {
        dataDirs.push(path.join(localAppData, ...definition.windowsUserDataSegments));
      }
    }
    for (const dir of dataDirs) {
      const localState = yield* readOptionalFileString(path.join(dir, "Local State"));
      if (localState !== undefined) {
        const parsed = parseChromiumProfiles(localState);
        if (parsed.length > 0) return parsed;
      }
    }
    return [];
  }

  if (definition.engine === "firefox") {
    const iniCandidates: string[] = [];
    if (platform === "darwin" && home && definition.macUserDataSegments) {
      iniCandidates.push(
        path.join(
          home,
          "Library",
          "Application Support",
          ...definition.macUserDataSegments,
          "profiles.ini",
        ),
      );
    } else if (platform === "linux") {
      const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
      const configRoot =
        xdgConfigHome && path.isAbsolute(xdgConfigHome)
          ? xdgConfigHome
          : home
            ? path.join(home, ".config")
            : undefined;
      if (definition.id === "zen") {
        if (configRoot) iniCandidates.push(path.join(configRoot, "zen", "profiles.ini"));
        if (home) iniCandidates.push(path.join(home, ".zen", "profiles.ini"));
      } else if (home) {
        iniCandidates.push(path.join(home, ".mozilla", "firefox", "profiles.ini"));
      }
    } else if (platform === "win32") {
      const appData = env.APPDATA?.trim();
      if (appData) {
        iniCandidates.push(
          definition.id === "zen"
            ? path.join(appData, "zen", "profiles.ini")
            : path.join(appData, "Mozilla", "Firefox", "profiles.ini"),
        );
      }
    }
    for (const candidate of iniCandidates) {
      const ini = yield* readOptionalFileString(candidate);
      if (ini !== undefined) {
        const parsed = parseFirefoxProfilesIni(ini);
        if (parsed.length > 0) return parsed;
      }
    }
    return [];
  }

  return [];
});

const resolveExecutableForPlatform = Effect.fn("desktop.browsers.resolveExecutableForPlatform")(
  function* (
    definition: BrowserDefinition,
    platform: NodeJS.Platform,
    home: string,
    env: NodeJS.ProcessEnv,
  ) {
    const path = yield* Path.Path;
    if (platform === "darwin") {
      return yield* findMacAppBundlePath(definition, home);
    }
    if (platform === "linux") {
      for (const binary of definition.linuxBinaries ?? []) {
        const resolved = yield* resolveCommandPath(binary, { env });
        if (resolved !== null) return resolved;
      }
      return null;
    }
    if (platform === "win32") {
      const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432].filter(
        (value): value is string => Boolean(value?.trim()),
      );
      for (const relPath of definition.windowsPaths ?? []) {
        for (const root of roots) {
          const candidate = path.join(root, relPath);
          if (yield* pathExists(candidate)) return candidate;
        }
      }
      const localAppData = env.LOCALAPPDATA?.trim();
      if (localAppData) {
        for (const relPath of definition.windowsLocalPaths ?? []) {
          const candidate = path.join(localAppData, relPath);
          if (yield* pathExists(candidate)) return candidate;
        }
      }
      return null;
    }
    return null;
  },
);

const detectDefaultBrowserKey = Effect.fn("desktop.browsers.detectDefaultBrowserKey")(function* (
  platform: NodeJS.Platform,
  home: string,
) {
  const path = yield* Path.Path;
  if (platform === "darwin") {
    if (!home) return "com.apple.safari";
    const plistPath = path.join(
      home,
      "Library",
      "Preferences",
      "com.apple.LaunchServices",
      "com.apple.launchservices.secure.plist",
    );
    const json = yield* readProcessStdout("/usr/bin/plutil", [
      "-convert",
      "json",
      "-o",
      "-",
      plistPath,
    ]);
    return parseMacDefaultHttpsBundleId(json);
  }
  if (platform === "linux") {
    const desktopId = yield* readProcessStdout("xdg-settings", ["get", "default-web-browser"]);
    return desktopId.toLowerCase();
  }
  return "";
});

const discoverInstalledBrowsers = Effect.fn("desktop.browsers.discover")(function* () {
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const nowMs = yield* Clock.currentTimeMillis;
  const cacheKey = `${platform}\u0000${home}\u0000${env.PATH ?? ""}\u0000${env.XDG_CONFIG_HOME ?? ""}`;

  if (
    cachedDiscovery !== undefined &&
    cachedDiscovery.key === cacheKey &&
    nowMs < cachedDiscovery.expiresAtMs
  ) {
    return cachedDiscovery.browsers;
  }

  const defaultKey = yield* detectDefaultBrowserKey(platform, home);
  const discovered: Array<DiscoveredBrowser> = [];

  for (const definition of KNOWN_BROWSERS) {
    const executablePath = yield* resolveExecutableForPlatform(definition, platform, home, env);
    if (executablePath === null) continue;
    const profiles = yield* findBrowserProfiles(definition, platform, home, env);
    const isDefault =
      platform === "darwin"
        ? definition.macBundleIds.some((bundleId) => bundleId.toLowerCase() === defaultKey)
        : platform === "linux"
          ? (definition.linuxDesktopIds ?? []).some((id) => id.toLowerCase() === defaultKey)
          : false;
    discovered.push({
      executablePath,
      definition,
      app: {
        id: definition.id,
        name: definition.name,
        isDefault,
        supportsPrivate: definition.supportsPrivate,
        privateModeLabel: definition.privateModeLabel,
        profiles: [...profiles],
      },
    });
  }

  discovered.sort((a, b) => Number(b.app.isDefault) - Number(a.app.isDefault));

  cachedDiscovery = {
    key: cacheKey,
    expiresAtMs: nowMs + DISCOVERY_CACHE_TTL_MS,
    browsers: discovered,
  };
  return discovered;
});

export const listInstalledBrowsers = Effect.fn("desktop.browsers.list")(function* () {
  const discovered = yield* discoverInstalledBrowsers();
  return discovered.map((entry) => entry.app);
});

export const openUrlInBrowser = Effect.fn("desktop.browsers.openUrl")(function* (
  input: DesktopOpenUrlInBrowserInput,
) {
  const safeUrl = parseSafeHttpUrl(input.url);
  if (safeUrl === null) return false;

  const profileId = input.profileId?.trim() || undefined;
  const privateMode = input.privateMode === true;
  if (!input.browserId && !profileId && !privateMode) {
    const shell = yield* ElectronShell.ElectronShell;
    return yield* shell.openExternal(safeUrl);
  }

  const discovered = yield* discoverInstalledBrowsers();
  const target = input.browserId
    ? discovered.find((entry) => entry.app.id === input.browserId)
    : (discovered.find((entry) => entry.app.isDefault) ?? discovered[0]);

  if (!target) {
    return false;
  }

  if (profileId && !target.app.profiles.some((profile) => profile.id === profileId)) {
    return false;
  }
  if (privateMode && !target.app.supportsPrivate) {
    return false;
  }

  const platform = yield* HostProcess.Platform;
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = yield* HostProcess.Environment;
  const launch = buildBrowserLaunchCommand({
    platform,
    definition: target.definition,
    executablePath: target.executablePath,
    url: safeUrl,
    profileId,
    privateMode,
  });

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const command = ChildProcess.make(launch.command, launch.args, {
    detached: true,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    env,
    extendEnv: false,
  });

  return yield* spawner.spawn(command).pipe(
    Effect.flatMap((handle) => handle.unref),
    Effect.as(true),
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );
});
