// @effect-diagnostics nodeBuiltinImport:off - spawns a local pre-check shell command with a bounded timeout.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

export type PrecheckResult =
  | { readonly kind: "run"; readonly stdout: string }
  | { readonly kind: "skip"; readonly reason: string }
  | { readonly kind: "error"; readonly message: string };

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 8 * 1024;

function appendBounded(current: string, chunk: Buffer): string {
  if (current.length >= MAX_OUTPUT_BYTES) return current;
  const next = current + chunk.toString("utf8");
  return next.length > MAX_OUTPUT_BYTES ? next.slice(0, MAX_OUTPUT_BYTES) : next;
}

function tryParseSkipJson(stdout: string): boolean {
  if (!stdout.startsWith("{")) return false;
  try {
    const parsed = JSON.parse(stdout) as unknown;
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      "wakeAgent" in parsed &&
      (parsed as { wakeAgent: unknown }).wakeAgent === false
    );
  } catch {
    return false;
  }
}

/**
 * Runs a cheap shell pre-check before starting a scheduled agent turn:
 * - Exit 1, or exit 0 printing JSON `{"wakeAgent": false}`: skip silently.
 * - Exit 0 (otherwise): proceed with the agent turn.
 * - Exit 2+, signal, timeout, or spawn failure: surface as a run error.
 */
export function runPrecheck(
  command: string,
  cwd: string,
  options?: { readonly timeoutMs?: number },
): Promise<PrecheckResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const resolvedCwd = NodeFS.existsSync(cwd) ? cwd : process.cwd();

  const execution = Effect.callback<PrecheckResult>((resume) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let child: NodeChildProcess.ChildProcess | undefined;

    const finish = (result: PrecheckResult) => {
      if (settled) return;
      settled = true;
      resume(Effect.succeed(result));
    };

    try {
      child = NodeChildProcess.spawn("/bin/sh", ["-lc", command], {
        cwd: resolvedCwd,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      finish({
        kind: "error",
        message: `Pre-check failed to start: ${error instanceof Error ? error.message : String(error)}`,
      });
      return;
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = appendBounded(stderr, chunk);
    });

    child.on("error", (error) => {
      finish({
        kind: "error",
        message: `Pre-check failed: ${error.message}`,
      });
    });

    child.on("close", (code, signal) => {
      if (signal !== null) {
        finish({
          kind: "error",
          message: `Pre-check terminated by signal ${signal}.`,
        });
        return;
      }
      if (code === 1) {
        finish({ kind: "skip", reason: "exit 1" });
        return;
      }
      const trimmedStdout = stdout.trim();
      if (code === 0) {
        if (tryParseSkipJson(trimmedStdout)) {
          finish({ kind: "skip", reason: "wakeAgent: false" });
          return;
        }
        finish({ kind: "run", stdout: trimmedStdout });
        return;
      }
      const detail = stderr.trim() || trimmedStdout;
      const suffix = detail.length > 0 ? `: ${detail.slice(0, 400)}` : "";
      finish({
        kind: "error",
        message: `Pre-check exited with code ${code ?? "unknown"}${suffix}`,
      });
    });

    return Effect.sync(() => {
      if (settled) return;
      settled = true;
      child?.kill("SIGKILL");
    });
  }).pipe(
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.map((result) =>
      Option.getOrElse(result, (): PrecheckResult => ({
        kind: "error",
        message: `Pre-check timed out after ${Math.round(timeoutMs / 1000)}s.`,
      })),
    ),
  );

  return Effect.runPromise(execution);
}
