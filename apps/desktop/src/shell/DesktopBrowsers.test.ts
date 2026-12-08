import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import * as ElectronShell from "../electron/ElectronShell.ts";
import {
  buildBrowserLaunchCommand,
  clearBrowserDiscoveryCacheForTests,
  KNOWN_BROWSERS,
  listInstalledBrowsers,
  openUrlInBrowser,
  parseChromiumProfiles,
  parseFirefoxProfilesIni,
  parseMacDefaultHttpsBundleId,
  parseSafeHttpUrl,
} from "./DesktopBrowsers.ts";

describe("DesktopBrowsers pure helpers", () => {
  it("parses Chromium profiles and skips System/Guest and traversal ids", () => {
    const json = JSON.stringify({
      profile: {
        info_cache: {
          Default: { name: "Personal" },
          "Profile 1": { name: "Work" },
          "Profile 2": { name: "  " },
          "System Profile": { name: "System" },
          "Guest Profile": { name: "Guest" },
          "../escape": { name: "Bad" },
          "nested/dir": { name: "Bad2" },
        },
      },
    });
    assert.deepEqual(parseChromiumProfiles(json), [
      { id: "Default", name: "Personal" },
      { id: "Profile 1", name: "Work" },
      { id: "Profile 2", name: "Profile 2" },
    ]);
    assert.deepEqual(parseChromiumProfiles("not-json"), []);
  });

  it("parses Firefox profiles.ini Profile sections and ignores General/Install", () => {
    const ini = [
      "[Install123]",
      "Default=Profiles/abc.default-release",
      "Name=IgnoredInstallName",
      "",
      "[General]",
      "StartWithLastProfile=1",
      "",
      "[Profile0]",
      "Name=default-release",
      "IsRelative=1",
      "Path=Profiles/abc.default-release",
      "",
      "[Profile1]",
      "Name=Work Profile",
      "IsRelative=1",
      "Path=Profiles/def.work",
      "",
      "[Profile2]",
      "Name=Work Profile",
    ].join("\n");
    assert.deepEqual(parseFirefoxProfilesIni(ini), [
      { id: "default-release", name: "default-release" },
      { id: "Work Profile", name: "Work Profile" },
    ]);
  });

  it("detects macOS default HTTPS bundle id with HTTP and Safari fallbacks", () => {
    assert.equal(
      parseMacDefaultHttpsBundleId(
        JSON.stringify({
          LSHandlers: [
            { LSHandlerURLScheme: "http", LSHandlerRoleAll: "org.mozilla.firefox" },
            { LSHandlerURLScheme: "https", LSHandlerRoleAll: "com.google.Chrome" },
          ],
        }),
      ),
      "com.google.chrome",
    );
    assert.equal(
      parseMacDefaultHttpsBundleId(
        JSON.stringify({
          LSHandlers: [{ LSHandlerURLScheme: "http", LSHandlerRoleAll: "com.brave.Browser" }],
        }),
      ),
      "com.brave.browser",
    );
    assert.equal(parseMacDefaultHttpsBundleId("{}"), "com.apple.safari");
  });

  it("accepts only http and https URLs in parseSafeHttpUrl", () => {
    assert.equal(parseSafeHttpUrl("https://example.com/a?b=1#c"), "https://example.com/a?b=1#c");
    assert.equal(parseSafeHttpUrl("http://localhost:3000/test"), "http://localhost:3000/test");
    assert.isNull(parseSafeHttpUrl("file:///etc/passwd"));
    assert.isNull(parseSafeHttpUrl("javascript:alert(1)"));
    assert.isNull(parseSafeHttpUrl("vscode://file/Users/me/app.ts"));
    assert.isNull(parseSafeHttpUrl("zed://ssh/host/path"));
  });

  it("builds macOS open commands with -n --args for profiles and private mode", () => {
    const chrome = KNOWN_BROWSERS.find((b) => b.id === "chrome")!;
    const edge = KNOWN_BROWSERS.find((b) => b.id === "edge")!;
    const opera = KNOWN_BROWSERS.find((b) => b.id === "opera")!;
    const firefox = KNOWN_BROWSERS.find((b) => b.id === "firefox")!;

    assert.deepEqual(
      buildBrowserLaunchCommand({
        platform: "darwin",
        definition: chrome,
        executablePath: "/Applications/Google Chrome.app",
        url: "https://example.com/",
      }),
      {
        command: "/usr/bin/open",
        args: ["-a", "/Applications/Google Chrome.app", "https://example.com/"],
      },
    );

    assert.deepEqual(
      buildBrowserLaunchCommand({
        platform: "darwin",
        definition: chrome,
        executablePath: "/Applications/Google Chrome.app",
        url: "https://example.com/",
        privateMode: true,
      }),
      {
        command: "/usr/bin/open",
        args: [
          "-n",
          "-a",
          "/Applications/Google Chrome.app",
          "--args",
          "--incognito",
          "https://example.com/",
        ],
      },
    );

    assert.deepEqual(
      buildBrowserLaunchCommand({
        platform: "darwin",
        definition: chrome,
        executablePath: "/Applications/Google Chrome.app",
        url: "https://example.com/",
        profileId: "Profile 1",
        privateMode: true,
      }),
      {
        command: "/usr/bin/open",
        args: [
          "-n",
          "-a",
          "/Applications/Google Chrome.app",
          "--args",
          "--profile-directory=Profile 1",
          "--incognito",
          "https://example.com/",
        ],
      },
    );

    assert.deepEqual(
      buildBrowserLaunchCommand({
        platform: "darwin",
        definition: edge,
        executablePath: "/Applications/Microsoft Edge.app",
        url: "https://example.com/",
        privateMode: true,
      }),
      {
        command: "/usr/bin/open",
        args: [
          "-n",
          "-a",
          "/Applications/Microsoft Edge.app",
          "--args",
          "--inprivate",
          "https://example.com/",
        ],
      },
    );

    assert.deepEqual(
      buildBrowserLaunchCommand({
        platform: "darwin",
        definition: opera,
        executablePath: "/Applications/Opera.app",
        url: "https://example.com/",
        privateMode: true,
      }),
      {
        command: "/usr/bin/open",
        args: [
          "-n",
          "-a",
          "/Applications/Opera.app",
          "--args",
          "--private",
          "https://example.com/",
        ],
      },
    );

    assert.deepEqual(
      buildBrowserLaunchCommand({
        platform: "darwin",
        definition: firefox,
        executablePath: "/Applications/Firefox.app",
        url: "https://example.com/",
        profileId: "Work Profile",
        privateMode: true,
      }),
      {
        command: "/usr/bin/open",
        args: [
          "-n",
          "-a",
          "/Applications/Firefox.app",
          "--args",
          "-P",
          "Work Profile",
          "-private-window",
          "https://example.com/",
        ],
      },
    );

    assert.deepEqual(
      buildBrowserLaunchCommand({
        platform: "linux",
        definition: chrome,
        executablePath: "/usr/bin/google-chrome",
        url: "https://example.com/",
        profileId: "Profile 1",
        privateMode: true,
      }),
      {
        command: "/usr/bin/google-chrome",
        args: ["--profile-directory=Profile 1", "--incognito", "https://example.com/"],
      },
    );
  });
});

describe("DesktopBrowsers discovery & launch", () => {
  it.effect("discovers Linux browsers and validates unknown profiles", () =>
    Effect.gen(function* () {
      clearBrowserDiscoveryCacheForTests();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-browsers-test-" });
      const binDir = path.join(root, "bin");
      const configDir = path.join(root, "config");
      const chromeBin = path.join(binDir, "google-chrome");
      const chromeConfig = path.join(configDir, "google-chrome");
      yield* fs.makeDirectory(binDir, { recursive: true });
      yield* fs.makeDirectory(chromeConfig, { recursive: true });
      yield* fs.writeFileString(chromeBin, "#!/bin/sh\n");
      yield* fs.chmod(chromeBin, 0o755);
      yield* fs.writeFileString(
        path.join(chromeConfig, "Local State"),
        JSON.stringify({
          profile: {
            info_cache: {
              Default: { name: "Personal" },
              "Profile 2": { name: "Client" },
            },
          },
        }),
      );

      const spawned: Array<{ readonly executable: string; readonly args: ReadonlyArray<string> }> =
        [];
      const spawner = ChildProcessSpawner.make((command) => {
        const standard = command as ChildProcess.StandardCommand;
        if (standard.command === "xdg-settings") {
          return Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(101),
              stdin: Sink.drain,
              stdout: Stream.make(new TextEncoder().encode("google-chrome.desktop\n")),
              stderr: Stream.empty,
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
              exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          );
        }
        spawned.push({
          executable: standard.command,
          args: standard.args.map((arg) => (typeof arg === "string" ? arg : Redacted.value(arg))),
        });
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(102),
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      });

      const envLayer = Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, "linux"),
        Layer.succeed(HostProcess.HomeDirectory, root),
        Layer.succeed(HostProcess.Environment, {
          HOME: root,
          PATH: binDir,
          XDG_CONFIG_HOME: configDir,
          ELECTRON_RUN_AS_NODE: "1",
        }),
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(ElectronShell.ElectronShell, {
          openExternal: () => Effect.succeed(true),
          openSystemSettings: () => Effect.succeed(true),
          copyText: () => Effect.void,
          showItemInFolder: () => Effect.void,
        }),
      );

      const browsers = yield* listInstalledBrowsers().pipe(Effect.provide(envLayer));
      assert.deepEqual(browsers, [
        {
          id: "chrome",
          name: "Google Chrome",
          isDefault: true,
          supportsPrivate: true,
          privateModeLabel: "incognito",
          profiles: [
            { id: "Default", name: "Personal" },
            { id: "Profile 2", name: "Client" },
          ],
        },
      ]);

      const invalidProfile = yield* openUrlInBrowser({
        url: "https://example.com",
        browserId: "chrome",
        profileId: "Unknown",
      }).pipe(Effect.provide(envLayer));
      assert.isFalse(invalidProfile);

      const invalidUrl = yield* openUrlInBrowser({
        url: "file:///etc/passwd",
        browserId: "chrome",
      }).pipe(Effect.provide(envLayer));
      assert.isFalse(invalidUrl);

      const launched = yield* openUrlInBrowser({
        url: "https://example.com/path",
        browserId: "chrome",
        profileId: "Profile 2",
        privateMode: true,
      }).pipe(Effect.provide(envLayer));
      assert.isTrue(launched);
      assert.deepEqual(spawned, [
        {
          executable: chromeBin,
          args: ["--profile-directory=Profile 2", "--incognito", "https://example.com/path"],
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
