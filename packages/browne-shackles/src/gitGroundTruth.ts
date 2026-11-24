// @effect-diagnostics-next-line nodeBuiltinImport:off -- Read-only git probe avoids adding ChildProcessSpawner to Orchestrator layer.
import * as NodeChildProcess from "node:child_process";
import * as Effect from "effect/Effect";

export interface WorkspaceGitGroundTruth {
  readonly isGitRepo: boolean;
  readonly cwd: string;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly dirtyFiles: ReadonlyArray<string>;
  readonly recentCommits: ReadonlyArray<string>;
}

const GIT_TIMEOUT_MS = 2_000;

function runGitReadOnly(cwd: string, args: ReadonlyArray<string>): Effect.Effect<string | null> {
  return Effect.callback<string | null>((resume) => {
    const child = NodeChildProcess.execFile(
      "git",
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: "0",
        },
      },
      (error, stdout) => {
        if (error !== null) {
          resume(Effect.succeed(null));
          return;
        }
        resume(Effect.succeed(stdout.trimEnd()));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });
}

export const collectGitGroundTruth = Effect.fn("browneShackles.collectGitGroundTruth")(function* (
  cwd: string,
): Effect.fn.Return<WorkspaceGitGroundTruth> {
  const inside = yield* runGitReadOnly(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (inside !== "true") {
    return {
      isGitRepo: false,
      cwd,
      branch: null,
      headSha: null,
      dirtyFiles: [],
      recentCommits: [],
    };
  }

  const [branchRaw, headRaw, statusRaw, logRaw] = yield* Effect.all(
    [
      runGitReadOnly(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
      runGitReadOnly(cwd, ["rev-parse", "--short", "HEAD"]),
      runGitReadOnly(cwd, ["status", "--short"]),
      runGitReadOnly(cwd, ["log", "-n", "5", "--oneline"]),
    ],
    { concurrency: "unbounded" },
  );

  const dirtyFiles =
    statusRaw === null || statusRaw.length === 0
      ? []
      : statusRaw
          .split(/\r?\n/)
          .map((line) => line.trimEnd())
          .filter((line) => line.length > 0)
          .slice(0, 30);

  const recentCommits =
    logRaw === null || logRaw.length === 0
      ? []
      : logRaw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
          .slice(0, 5);

  return {
    isGitRepo: true,
    cwd,
    branch: branchRaw && branchRaw.length > 0 ? branchRaw : null,
    headSha: headRaw && headRaw.length > 0 ? headRaw : null,
    dirtyFiles,
    recentCommits,
  };
});
