// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off - Probes time raw sockets and streamed bytes; samples are plain epoch-ms records.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  type CatalogEntry,
  classifyHealth,
  parseStreamTiming,
  type Sample,
} from "./fleetProviderCatalog.ts";

const HEALTH_TIMEOUT_MS = 8_000;
const PROBE_TIMEOUT_MS = 30_000;
const SECRETS_DIR = NodePath.join(NodeOS.homedir(), ".config", "agent-secrets");
const PROBE_PROMPT = "Count from 1 to 40. Numbers only, separated by single spaces.";

async function readKey(entry: CatalogEntry): Promise<string | null> {
  if (!entry.key) return null;
  const fromEnv = process.env[entry.key.env]?.trim();
  if (fromEnv) return fromEnv;
  try {
    const raw = (await NodeFSP.readFile(NodePath.join(SECRETS_DIR, entry.key.file), "utf8")).trim();
    // Bare key files hold just the value; env-style files hold NAME=value.
    const line = raw.split("\n").find((candidate) => candidate.trim().length > 0) ?? "";
    const value = line.includes("=") ? line.slice(line.indexOf("=") + 1) : line;
    return value.trim().replace(/^["']|["']$/gu, "") || null;
  } catch {
    return null;
  }
}

function errorText(cause: unknown): string {
  if (cause instanceof Error) {
    if (cause.name === "TimeoutError" || cause.name === "AbortError") return "Timed out";
    const code = (cause as { cause?: { code?: string } }).cause?.code;
    return code ? `Unreachable (${code})` : cause.message.slice(0, 120);
  }
  return String(cause).slice(0, 120);
}

function tcpConnect(host: string, port: number, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const startedAt = performance.now();
    const socket = NodeNet.connect({ host, port });
    const done = (error?: Error) => {
      socket.destroy();
      if (error) reject(error);
      else resolve(performance.now() - startedAt);
    };
    socket.setTimeout(timeoutMs, () => {
      const error = new Error("Timed out");
      error.name = "TimeoutError";
      done(error);
    });
    socket.once("connect", () => done());
    socket.once("error", (error) => done(error));
  });
}

export async function runHealth(entry: CatalogEntry): Promise<Sample> {
  const t = Date.now();
  const check = entry.health;
  if (check.type === "tcp") {
    try {
      const ms = await tcpConnect(check.host, check.port, HEALTH_TIMEOUT_MS);
      const verdict = classifyHealth({ check: "tcp", httpStatus: null, ms, error: null });
      return { t, id: entry.id, type: "health", ms: Math.round(ms), ...verdict };
    } catch (cause) {
      return {
        t,
        id: entry.id,
        type: "health",
        ok: false,
        ms: null,
        status: "down",
        detail: errorText(cause),
      };
    }
  }
  let headers: Record<string, string> = {};
  let url: string;
  if (check.type === "models") {
    const key = await readKey(entry);
    if (!key) {
      return {
        t,
        id: entry.id,
        type: "health",
        ok: false,
        ms: null,
        status: "no_key",
        detail: "No API key on this server",
      };
    }
    headers = { authorization: `Bearer ${key}` };
    url = `${check.baseUrl}/models`;
  } else {
    url = check.url;
  }
  const startedAt = performance.now();
  try {
    const response = await fetch(url, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    const ms = performance.now() - startedAt;
    const verdict = classifyHealth({
      check: check.type,
      httpStatus: response.status,
      ms,
      error: null,
    });
    return { t, id: entry.id, type: "health", ms: Math.round(ms), ...verdict };
  } catch (cause) {
    return {
      t,
      id: entry.id,
      type: "health",
      ok: false,
      ms: null,
      status: "down",
      detail: errorText(cause),
    };
  }
}

export async function runProbe(entry: CatalogEntry): Promise<Sample | null> {
  if (!entry.probe) return null;
  const key = await readKey(entry);
  if (!key) return null;
  const t = Date.now();
  const startedAt = performance.now();
  try {
    const response = await fetch(`${entry.probe.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: entry.probe.model,
        messages: [{ role: "user", content: PROBE_PROMPT }],
        max_tokens: 200,
        temperature: 0,
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      return {
        t,
        id: entry.id,
        type: "probe",
        ok: false,
        ms: null,
        detail: `HTTP ${response.status}`,
      };
    }
    const decoder = new TextDecoder();
    const chunks: Array<{ at: number; text: string }> = [];
    for await (const part of response.body) {
      chunks.push({ at: performance.now(), text: decoder.decode(part, { stream: true }) });
    }
    const timing = parseStreamTiming({ chunks, startedAt });
    const ms = Math.round(performance.now() - startedAt);
    if (timing.ttftMs === null) {
      return { t, id: entry.id, type: "probe", ok: false, ms, detail: "No tokens returned" };
    }
    return {
      t,
      id: entry.id,
      type: "probe",
      ok: true,
      ms,
      ttft: Math.round(timing.ttftMs),
      ...(timing.tokensPerSecond !== null
        ? { tps: Math.round(timing.tokensPerSecond * 10) / 10 }
        : {}),
    };
  } catch (cause) {
    return { t, id: entry.id, type: "probe", ok: false, ms: null, detail: errorText(cause) };
  }
}
