import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { runPrecheck } from "./precheck.ts";

it.live("returns run when command exits 0 without skip json", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "precheck-run-" });
    const result = yield* Effect.promise(() => runPrecheck("printf 'items=3\\n'", dir));
    assert.deepEqual(result, { kind: "run", stdout: "items=3" });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("returns skip when command exits 0 with wakeAgent: false json", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "precheck-skip-json-" });
    const result = yield* Effect.promise(() =>
      runPrecheck(`printf '{"wakeAgent": false, "reason": "nothing new"}'`, dir),
    );
    assert.deepEqual(result, { kind: "skip", reason: "wakeAgent: false" });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("returns skip when command exits 1", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "precheck-skip-exit1-" });
    const result = yield* Effect.promise(() => runPrecheck("exit 1", dir));
    assert.deepEqual(result, { kind: "skip", reason: "exit 1" });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("returns error when command exits 2 or higher", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "precheck-err-" });
    const result = yield* Effect.promise(() => runPrecheck("echo 'bad token' >&2; exit 2", dir));
    assert.deepEqual(result, {
      kind: "error",
      message: "Pre-check exited with code 2: bad token",
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("returns error when command exceeds timeout", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "precheck-timeout-" });
    const result = yield* Effect.promise(() => runPrecheck("sleep 5", dir, { timeoutMs: 50 }));
    assert.equal(result.kind, "error");
    if (result.kind === "error") {
      assert.include(result.message, "timed out");
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
