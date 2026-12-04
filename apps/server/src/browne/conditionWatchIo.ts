// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - ssh and the Claude CLI run as plain child processes, like the fleet panel's.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import {
  WATCH_HINTS_JSON_SCHEMA,
  WATCH_HINTS_SYSTEM_PROMPT,
  WATCH_JUDGE_JSON_SCHEMA,
  WATCH_JUDGE_SYSTEM_PROMPT,
  buildWatchHintsPrompt,
  buildWatchJudgePrompt,
  parseWatchHints,
  parseWatchJudgement,
  type WatchHeldSummary,
  type WatchJudgement,
  type WatchMatchHints,
  type WatchSignal,
} from "@browne/core/conditionWatch";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

/** The fleet's canonical signal store; every input source lands here (Browne fleet only). */
const SIGNAL_HOST = "journal";
const SIGNAL_DB = "/srv/journal/signal/signal.db";
const SSH_TIMEOUT_MS = 30_000;
const SSH_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const FETCH_MAX_BYTES = 4 * 1024 * 1024;
const CLAUDE_TIMEOUT_MS = 150_000;
const CLAUDE_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export const FRONTIER_JUDGE_MODEL = "claude-opus-5-5";
export const STANDARD_JUDGE_MODEL = "claude-sonnet-5-5";

// Read-only. argv: after_id (-1 = only report max id), limit, comma-separated sources, max_bytes.
const FETCH_SCRIPT = `
import json, sqlite3, sys
after, limit, sources = int(sys.argv[1]), int(sys.argv[2]), [s for s in sys.argv[3].split(",") if s]
max_bytes = int(sys.argv[4]) if len(sys.argv) > 4 else ${FETCH_MAX_BYTES}
c = sqlite3.connect("file:${SIGNAL_DB}?mode=ro", uri=True, timeout=10)
max_id = c.execute("SELECT max(id) FROM signals").fetchone()[0] or 0
rows = []
total_bytes = 0
truncated = False
if after >= 0 and sources:
    q = ",".join("?" for _ in sources)
    for r in c.execute(
        "SELECT id, source, source_id, occurred_at, substr(coalesce(summary,''),1,600), "
        "substr(coalesce(body_text,''),1,6000), content_hash FROM signals "
        "WHERE id > ? AND source IN (" + q + ") ORDER BY id LIMIT ?",
        [after, *sources, limit],
    ):
        entry = dict(id=r[0], source=r[1], sourceId=r[2] or "", occurredAt=r[3] if isinstance(r[3], (int, float)) else None, summary=r[4], body=r[5], contentHash=r[6])
        row_bytes = len(json.dumps(entry).encode("utf-8")) + 2
        if rows and total_bytes + row_bytes > max_bytes:
            truncated = True
            break
        rows.append(entry)
        total_bytes += row_bytes
print(json.dumps(dict(maxId=max_id, rows=rows, truncated=truncated)))
`;
const FETCH_SCRIPT_B64 = Buffer.from(FETCH_SCRIPT, "utf8").toString("base64");

export interface SignalBatch {
  readonly maxId: number;
  readonly rows: ReadonlyArray<WatchSignal>;
  readonly truncated?: boolean;
}

export async function fetchSignals(input: {
  readonly afterId: number | null;
  readonly sources: ReadonlyArray<string>;
  readonly limit: number;
}): Promise<SignalBatch> {
  const sources = input.sources.filter((source) => /^[a-z_-]+$/.test(source)).join(",");
  const remote = `python3 -c "import base64;exec(base64.b64decode('${FETCH_SCRIPT_B64}'))" ${
    input.afterId ?? -1
  } ${Math.max(1, Math.floor(input.limit))} '${sources}' ${FETCH_MAX_BYTES}`;
  const result = await execFileAsync(
    "ssh",
    ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", SIGNAL_HOST, remote],
    { timeout: SSH_TIMEOUT_MS, maxBuffer: SSH_MAX_BUFFER_BYTES, encoding: "utf8" },
  );
  const parsed = JSON.parse(result.stdout.trim()) as {
    readonly maxId?: unknown;
    readonly rows?: ReadonlyArray<WatchSignal>;
    readonly truncated?: unknown;
  };
  if (typeof parsed.maxId !== "number" || !Array.isArray(parsed.rows)) {
    throw new Error("signal store returned an unexpected shape");
  }
  return {
    maxId: parsed.maxId,
    rows: parsed.rows,
    ...(parsed.truncated === true ? { truncated: true } : {}),
  };
}

/**
 * One structured `claude -p` call on the Max subscription, with no tools, MCP, hooks or user
 * settings. The model is fixed: a finance watch must never fall back to a cheaper model, which
 * the shared text-generation fallback would do.
 */
async function runClaudeStructured(input: {
  readonly model: string;
  readonly systemPrompt: string;
  readonly prompt: string;
  readonly jsonSchema: object;
}): Promise<unknown> {
  const args = [
    "-p",
    "--output-format",
    "json",
    "--json-schema",
    JSON.stringify(input.jsonSchema),
    "--model",
    input.model,
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--permission-mode",
    "dontAsk",
    "--settings",
    JSON.stringify({ disableAllHooks: true }),
    "--system-prompt",
    input.systemPrompt,
  ];
  const stdout = await new Promise<string>((resolve, reject) => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    const child = NodeChildProcess.spawn("claude", args, {
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });
    let out = "";
    let err = "";
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finishReject(new Error("judge timed out"));
    }, CLAUDE_TIMEOUT_MS);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      outBytes += Buffer.byteLength(chunk, "utf8");
      if (outBytes > CLAUDE_MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finishReject(new Error("judge output exceeded buffer limit"));
        return;
      }
      out += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      errBytes += Buffer.byteLength(chunk, "utf8");
      if (errBytes > CLAUDE_MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        finishReject(new Error("judge stderr exceeded buffer limit"));
        return;
      }
      err += chunk;
    });
    child.on("error", (error) => {
      finishReject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`judge exited ${code}: ${(err || out).trim().slice(0, 300)}`));
    });
    child.stdin.end(input.prompt);
  });
  const envelope = JSON.parse(stdout) as { readonly structured_output?: unknown };
  return envelope.structured_output;
}

export async function deriveMatchHints(input: {
  readonly model: string;
  readonly condition: string;
  readonly threadTitle: string;
  readonly threadContext: string;
}): Promise<WatchMatchHints | null> {
  const output = await runClaudeStructured({
    model: input.model,
    systemPrompt: WATCH_HINTS_SYSTEM_PROMPT,
    prompt: buildWatchHintsPrompt(input),
    jsonSchema: WATCH_HINTS_JSON_SCHEMA,
  });
  return parseWatchHints(output);
}

export async function judgeSignal(input: {
  readonly model: string;
  readonly condition: string;
  readonly threadTitle: string;
  readonly threadContext: string;
  readonly held?: ReadonlyArray<WatchHeldSummary> | undefined;
  readonly row: WatchSignal;
}): Promise<WatchJudgement> {
  const output = await runClaudeStructured({
    model: input.model,
    systemPrompt: WATCH_JUDGE_SYSTEM_PROMPT,
    prompt: buildWatchJudgePrompt(input),
    jsonSchema: WATCH_JUDGE_JSON_SCHEMA,
  });
  const judgement = parseWatchJudgement(output);
  if (judgement === null) throw new Error("judge returned no usable verdict");
  return judgement;
}
