import { it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expect } from "vite-plus/test";
import { collectGitGroundTruth } from "./gitGroundTruth.ts";

it.layer(NodeServices.layer)("collectGitGroundTruth", (it) => {
  it.effect("collects live git metadata in a git worktree", () =>
    Effect.gen(function* () {
      const truth = yield* collectGitGroundTruth(process.cwd());
      expect(truth.isGitRepo).toBe(true);
      expect(truth.branch).not.toBeNull();
      expect(truth.headSha).not.toBeNull();
      expect(Array.isArray(truth.recentCommits)).toBe(true);
    }),
  );

  it.effect("gracefully returns isGitRepo: false for a non-git temp directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectory({ prefix: "browne-nogit-" });
      const truth = yield* collectGitGroundTruth(tmpDir).pipe(
        Effect.ensuring(fs.remove(tmpDir, { recursive: true }).pipe(Effect.ignore)),
      );
      expect(truth).toEqual({
        isGitRepo: false,
        cwd: tmpDir,
        branch: null,
        headSha: null,
        dirtyFiles: [],
        recentCommits: [],
      });
    }),
  );
});
