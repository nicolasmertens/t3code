// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export const WIKI_MEMORY_CAPTURE_TIMEOUT_MS = 15_000;

export const DEFAULT_REMEMBER_SCRIPT_PATH = NodePath.join(
  NodeOS.homedir(),
  "system-architecture",
  "services",
  "wiki-librarian",
  "remember.py",
);

const VALID_SOURCE_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/u;
const VALID_VIAS = new Set<WikiMemoryVia>([
  "journal-ingestgw",
  "journal-queue",
  "steward-ingest",
  "signal.db",
]);

export type WikiMemoryKind = "note" | "decision" | "event";

export type WikiMemoryVia =
  | "journal-ingestgw"
  | "journal-queue"
  | "steward-ingest"
  | "signal.db"
  | "unknown";

export interface WikiMemoryExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export type WikiMemoryExecFn = (
  command: string,
  args: ReadonlyArray<string>,
  timeoutMs?: number,
) => Promise<WikiMemoryExecResult>;

export interface WikiMemoryCaptureInput {
  readonly text: string;
  readonly source: string;
  readonly kind?: string | undefined;
  readonly sourceId?: string | undefined;
  readonly rawPath?: string | undefined;
  readonly rememberScriptPath?: string | undefined;
  readonly execCommand?: WikiMemoryExecFn | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface WikiMemoryCaptureResult {
  readonly ok: boolean;
  readonly kind: WikiMemoryKind;
  readonly via?: WikiMemoryVia;
  readonly queued?: boolean;
  readonly error?: string;
}

export function normalizeWikiMemoryKind(kind?: string): WikiMemoryKind {
  const normalized = kind?.trim().toLowerCase();
  if (normalized === "decision") return "decision";
  if (normalized === "event") return "event";
  return "note";
}

async function defaultWikiMemoryExec(
  command: string,
  args: ReadonlyArray<string>,
  timeoutMs = WIKI_MEMORY_CAPTURE_TIMEOUT_MS,
): Promise<WikiMemoryExecResult> {
  try {
    const result = await execFileAsync(command, [...args], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
    });
    return { ok: true, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  } catch (error) {
    const err = error as {
      readonly stdout?: unknown;
      readonly stderr?: unknown;
      readonly message?: unknown;
    };
    return {
      ok: false,
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      stderr:
        typeof err.stderr === "string" && err.stderr.trim().length > 0
          ? err.stderr.trim()
          : err.message instanceof Error || typeof err.message === "string"
            ? String(err.message)
            : "command failed",
    };
  }
}

function parseRememberOutput(stdout: string): {
  readonly ok?: unknown;
  readonly via?: unknown;
  readonly queued?: unknown;
  readonly error?: unknown;
} | null {
  const lines = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as {
          readonly ok?: unknown;
          readonly via?: unknown;
          readonly queued?: unknown;
          readonly error?: unknown;
        };
      }
    } catch {
      // Ignore malformed lines and inspect earlier lines.
    }
  }
  return null;
}

function extractStderrDetail(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return "";
  const primary = lines.find((line) => !line.startsWith("warning: --source "));
  return (primary ?? lines[0]!).slice(0, 140);
}

/**
 * Capture a wiki observation locally on `agents` via `wiki-librarian/remember.py`,
 * which relays to `journal` (`ingestgw`) or spools atomically for retry.
 */
export async function captureWikiMemory(
  input: WikiMemoryCaptureInput,
): Promise<WikiMemoryCaptureResult> {
  const kind = normalizeWikiMemoryKind(input.kind);
  const trimmedText = input.text.trim();
  if (!trimmedText) {
    return {
      ok: false,
      kind,
      error: "Provide text to save to the wiki.",
    };
  }

  const scriptPath = input.rememberScriptPath ?? DEFAULT_REMEMBER_SCRIPT_PATH;
  const source = input.source.trim() || "agent-memory";
  const argv: string[] = [scriptPath, "--source", source];

  if (kind === "decision" || kind === "event") {
    argv.push("--kind", kind);
  }
  const sourceId = input.sourceId?.trim();
  if (sourceId && VALID_SOURCE_ID_RE.test(sourceId)) {
    argv.push("--source-id", sourceId);
  }
  const rawPath = input.rawPath?.trim();
  if (rawPath) {
    argv.push("--raw-path", rawPath.slice(0, 500));
  }
  argv.push("--", trimmedText);

  const exec = input.execCommand ?? defaultWikiMemoryExec;
  const timeoutMs = input.timeoutMs ?? WIKI_MEMORY_CAPTURE_TIMEOUT_MS;
  const res = await exec("python3", argv, timeoutMs);
  const parsed = parseRememberOutput(res.stdout);

  if (!res.ok) {
    const parsedError =
      typeof parsed?.error === "string" && parsed.error.trim().length > 0
        ? parsed.error.trim().slice(0, 140)
        : "";
    const detail = parsedError || extractStderrDetail(res.stderr) || "no response";
    return {
      ok: false,
      kind,
      error: `Journal wiki capture failed (${detail}).`,
    };
  }

  if (parsed && parsed.ok === false) {
    const detail =
      typeof parsed.error === "string" && parsed.error.trim().length > 0
        ? parsed.error.trim().slice(0, 140)
        : "ingest rejected observation";
    return {
      ok: false,
      kind,
      error: `Journal wiki capture failed (${detail}).`,
    };
  }

  const rawVia = typeof parsed?.via === "string" ? (parsed.via as WikiMemoryVia) : "unknown";
  const via: WikiMemoryVia = VALID_VIAS.has(rawVia) ? rawVia : "unknown";
  const queued = parsed?.queued === true || via === "journal-queue";

  return {
    ok: true,
    kind,
    via,
    queued,
  };
}
