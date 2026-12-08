// @effect-diagnostics globalDate:off - Pure sample math over plain epoch-ms records.
import type {
  FleetProviderEntry,
  FleetProviderGroup,
  FleetProviderHourBucket,
  FleetProviderKind,
  FleetProviderPassive,
  FleetProviderStatus,
} from "@t3tools/contracts";

/**
 * The Fleet providers catalog: every model provider, voice service, GPU source, server and fleet
 * service Browne keeps an eye on, plus the pure math that turns stored samples into the page's
 * numbers. I/O lives in FleetProvidersService.ts.
 */

export type HealthCheck =
  /** GET `{baseUrl}/models` with the key. 200 = up, 401/403 = key rejected. */
  | { readonly type: "models"; readonly baseUrl: string }
  /** Plain GET; any status below 500 counts as reachable. */
  | { readonly type: "reach"; readonly url: string }
  /** TCP connect, e.g. SSH on a fleet host. */
  | { readonly type: "tcp"; readonly host: string; readonly port: number };

export interface CatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly group: FleetProviderGroup;
  readonly kind: FleetProviderKind;
  readonly role: string;
  readonly health: HealthCheck;
  /** Secret file name under ~/.config/agent-secrets, or an env var, holding the API key. */
  readonly key?: { readonly file: string; readonly env: string };
  /** Hourly streamed test call (OpenAI-compatible chat completions). Paid APIs only. */
  readonly probe?: { readonly baseUrl: string; readonly model: string };
  /** Browne provider ids (prefix match) whose real turns feed the passive metrics. */
  readonly browneProviders?: ReadonlyArray<string>;
  /** Shown as the target when there is no probe model. */
  readonly target?: string;
}

const REFUSELESS = "https://api.refuseless.com/v1";
const TOGETHER = "https://api.together.xyz/v1";
const FIREWORKS = "https://api.fireworks.ai/inference/v1";
const VENICE = "https://api.venice.ai/api/v1";
const GEMINI_OPENAI = "https://generativelanguage.googleapis.com/v1beta/openai";
const DEEPINFRA_OPENAI = "https://api.deepinfra.com/v1/openai";

export const STATIC_CATALOG: ReadonlyArray<CatalogEntry> = [
  {
    id: "anthropic",
    name: "Anthropic (Claude Max)",
    group: "models",
    kind: "subscription",
    role: "Interactive default, finance frontier",
    target: "claude-opus-5-5",
    health: { type: "reach", url: "https://api.anthropic.com/v1/models" },
    browneProviders: ["claudeAgent"],
  },
  {
    id: "openai",
    name: "OpenAI (Codex)",
    group: "models",
    kind: "subscription",
    role: "Background frontier, finance frontier",
    target: "gpt-6-astra",
    health: { type: "reach", url: "https://api.openai.com/v1/models" },
    browneProviders: ["codex"],
  },
  {
    id: "antigravity",
    name: "Antigravity (Google AI Ultra)",
    group: "models",
    kind: "subscription",
    role: "Orchestrator (Neon), finance frontier",
    target: "gemini-pro-orchestrator-neon",
    health: { type: "reach", url: "https://generativelanguage.googleapis.com/" },
    browneProviders: ["antigravity"],
  },
  {
    id: "grok",
    name: "Grok (X subscription)",
    group: "models",
    kind: "subscription",
    role: "X research, non-finance",
    target: "grok-4.7",
    health: { type: "reach", url: "https://api.x.ai/v1/models" },
    browneProviders: ["grok"],
  },
  {
    id: "refuseless",
    name: "Refuseless",
    group: "models",
    kind: "api",
    role: "Primary bulk DS1017 + Qwen4 abliterated",
    health: { type: "models", baseUrl: REFUSELESS },
    key: { file: "refuseless-t3", env: "REFUSELESS_API_KEY" },
    probe: { baseUrl: REFUSELESS, model: "deepseek-v4.1-flash-fast" },
    browneProviders: ["opencode_refuseless"],
  },
  {
    id: "together",
    name: "Together",
    group: "models",
    kind: "api",
    role: "DS1017 failover, OpenCode workbench",
    health: { type: "models", baseUrl: TOGETHER },
    key: { file: "together", env: "TOGETHER_API_KEY" },
    probe: { baseUrl: TOGETHER, model: "deepseek-ai/DeepSeek-V4.1-Flash-1017" },
    browneProviders: ["opencode_together"],
  },
  {
    id: "fireworks",
    name: "Fireworks",
    group: "models",
    kind: "api",
    role: "Candidate ultra-fast DS1017 (unrouted)",
    health: { type: "models", baseUrl: FIREWORKS },
    key: { file: "fireworks", env: "FIREWORKS_API_KEY" },
    probe: { baseUrl: FIREWORKS, model: "accounts/fireworks/models/deepseek-v4p1-flash" },
  },
  {
    id: "venice",
    name: "Venice",
    group: "models",
    kind: "api",
    role: "Reserve uncensored lane (superseded by Refuseless Qwen4)",
    health: { type: "models", baseUrl: VENICE },
    key: { file: "venice", env: "VENICE_API_KEY" },
    probe: { baseUrl: VENICE, model: "deepseek-v4-1-flash-uncensored" },
    browneProviders: ["opencode_venice"],
  },
  {
    id: "gemini_ai_studio",
    name: "Gemini API (AI Studio credits)",
    group: "models",
    kind: "api",
    role: "Text, image, video, music, TTS credits",
    health: { type: "models", baseUrl: GEMINI_OPENAI },
    key: { file: "gemini-ai-studio", env: "GEMINI_API_KEY" },
    probe: { baseUrl: GEMINI_OPENAI, model: "gemini-3.5-flash" },
  },
  {
    id: "vertex",
    name: "Vertex",
    group: "models",
    kind: "api",
    role: "Account open; Antigravity is the Google lane",
    health: { type: "reach", url: "https://aiplatform.googleapis.com/" },
    browneProviders: ["opencode_vertex"],
  },
  {
    id: "deepinfra",
    name: "DeepInfra (Nemotron Transcribe)",
    group: "voice",
    kind: "api",
    role: "Meeting recording transcription",
    target: "nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B",
    health: { type: "models", baseUrl: DEEPINFRA_OPENAI },
    key: { file: "deepinfra-t3", env: "DEEPINFRA_API_KEY" },
  },
  {
    id: "twilio_voice",
    name: "Twilio voice webhook",
    group: "voice",
    kind: "endpoint",
    role: "Fleet phone line",
    target: "twilio-voice.spine.email",
    health: { type: "reach", url: "https://twilio-voice.spine.email/" },
  },
  {
    id: "colab_gpu",
    name: "Google Colab GPU",
    group: "gpu",
    kind: "endpoint",
    role: "Primary batch GPU bursts (Colab Ultra)",
    health: { type: "reach", url: "https://colab.research.google.com/" },
  },
  {
    id: "runpod",
    name: "RunPod",
    group: "gpu",
    kind: "endpoint",
    role: "GPU reserve",
    health: { type: "reach", url: "https://api.runpod.io/graphql" },
  },
  {
    id: "vaultwarden",
    name: "Vaultwarden",
    group: "services",
    kind: "endpoint",
    role: "Password and 2FA vault",
    target: "vault.spine.email",
    health: { type: "reach", url: "https://vault.spine.email/alive" },
  },
  {
    id: "screen_gallery",
    name: "Screen gallery",
    group: "services",
    kind: "endpoint",
    role: "Screen observer search",
    target: "screen.spine.email",
    health: { type: "reach", url: "https://screen.spine.email/" },
  },
];

export interface ManifestHost {
  readonly alias: string;
  readonly role: string;
  readonly address: string | null;
}

/** Reads `hosts:` from fleet-manifest.yaml: alias, role and the mesh (else public) address. */
export function parseManifestHosts(yamlText: string): ManifestHost[] {
  const hosts: ManifestHost[] = [];
  let inHosts = false;
  let alias: string | null = null;
  let role = "fleet_node";
  let mesh: string | null = null;
  let publicIp: string | null = null;
  const flush = () => {
    if (alias) hosts.push({ alias, role, address: mesh ?? publicIp });
    alias = null;
    role = "fleet_node";
    mesh = null;
    publicIp = null;
  };
  for (const line of yamlText.split("\n")) {
    if (/^hosts:\s*$/u.test(line)) {
      inHosts = true;
      continue;
    }
    if (!inHosts) continue;
    if (/^[a-zA-Z_][\w-]*:/u.test(line)) break;
    const hostMatch = line.match(/^ {2}([a-z0-9_-]+):\s*$/u);
    if (hostMatch?.[1]) {
      flush();
      alias = hostMatch[1];
      continue;
    }
    const value = (key: string) =>
      line.match(new RegExp(`^ {4}${key}:\\s*"?([^"\\n#]+?)"?\\s*$`, "u"))?.[1] ?? null;
    role = value("role") ?? role;
    mesh = value("mesh_ip") ?? mesh;
    publicIp = value("public_ip") ?? publicIp;
  }
  flush();
  return hosts;
}

export function hostCatalogEntries(hosts: ReadonlyArray<ManifestHost>): CatalogEntry[] {
  return hosts
    .filter((host): host is ManifestHost & { address: string } => host.address !== null)
    .map((host) => ({
      id: `host:${host.alias}`,
      name: host.alias,
      group: "servers" as const,
      kind: "host" as const,
      role: host.role.replaceAll("_", " "),
      target: `${host.address}:22`,
      health: { type: "tcp" as const, host: host.address, port: 22 },
    }));
}

/** One stored measurement. Kept compact: it is appended to a JSONL file every few minutes. */
export interface Sample {
  readonly t: number;
  readonly id: string;
  readonly type: "health" | "probe";
  readonly ok: boolean;
  readonly ms: number | null;
  readonly status?: FleetProviderStatus;
  readonly ttft?: number;
  readonly tps?: number;
  readonly detail?: string;
}

export interface PassiveTurn {
  readonly provider: string;
  readonly status: string;
  readonly startedAt: number;
  readonly completedAt: number | null;
  readonly outputTokens: number | null;
}

const HOUR_MS = 3_600_000;
const SLOW_HEALTH_MS = 3_000;

function median(values: ReadonlyArray<number>): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function ratio(samples: ReadonlyArray<Sample>): number | null {
  if (samples.length === 0) return null;
  return samples.filter((sample) => sample.ok).length / samples.length;
}

function hourlyBuckets(
  health: ReadonlyArray<Sample>,
  now: number,
  hours = 24,
): FleetProviderHourBucket[] {
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const buckets: FleetProviderHourBucket[] = [];
  for (let index = hours - 1; index >= 0; index -= 1) {
    const start = currentHour - index * HOUR_MS;
    const inHour = health.filter((sample) => sample.t >= start && sample.t < start + HOUR_MS);
    const latencies = inHour.flatMap((sample) =>
      sample.ok && sample.ms !== null ? [sample.ms] : [],
    );
    buckets.push({
      hourStart: new Date(start).toISOString(),
      okRatio: ratio(inHour),
      latencyMs: median(latencies),
    });
  }
  return buckets;
}

export function passiveMetrics(
  turns: ReadonlyArray<PassiveTurn>,
  providers: ReadonlyArray<string>,
): FleetProviderPassive {
  const mine = turns.filter((turn) =>
    providers.some((provider) => turn.provider.startsWith(provider)),
  );
  const finished = mine.filter((turn) => turn.status === "completed" && turn.completedAt !== null);
  const durations = finished.map((turn) => (turn.completedAt! - turn.startedAt) / 1000);
  const speeds = finished.flatMap((turn) => {
    const seconds = (turn.completedAt! - turn.startedAt) / 1000;
    return turn.outputTokens && seconds > 0 ? [turn.outputTokens / seconds] : [];
  });
  const last = mine.reduce<number | null>(
    (latest, turn) => (latest === null || turn.startedAt > latest ? turn.startedAt : latest),
    null,
  );
  return {
    turns24h: mine.length,
    failed24h: mine.filter((turn) => turn.status === "failed").length,
    medianTurnSeconds: median(durations),
    effectiveTokensPerSecond: median(speeds),
    lastTurnAt: last === null ? null : new Date(last).toISOString(),
  };
}

function round(value: number | null, digits = 0): number | null {
  if (value === null) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Turns the stored samples for one catalog entry into the row the page shows. */
export function summarizeEntry(input: {
  readonly entry: CatalogEntry;
  readonly samples: ReadonlyArray<Sample>;
  readonly turns: ReadonlyArray<PassiveTurn>;
  readonly now: number;
}): FleetProviderEntry {
  const { entry, samples, turns, now } = input;
  const day = now - 24 * HOUR_MS;
  const week = now - 7 * 24 * HOUR_MS;
  const allHealth = samples.filter((sample) => sample.id === entry.id && sample.type === "health");
  // A missing key is not an outage: those checks never ran, so they stay out of uptime.
  const health = allHealth.filter((sample) => sample.status !== "no_key");
  const probes = samples.filter(
    (sample) => sample.id === entry.id && sample.type === "probe" && sample.t >= day,
  );
  const health24h = health.filter((sample) => sample.t >= day);
  const lastHealth = allHealth.at(-1) ?? null;
  const lastProbe = probes.at(-1) ?? null;

  let status: FleetProviderStatus = lastHealth?.status ?? "unknown";
  let detail = lastHealth?.detail ?? null;
  if (status === "up" && lastProbe && !lastProbe.ok && lastProbe.t >= now - 2 * HOUR_MS) {
    status = "degraded";
    detail = `Test call failed: ${lastProbe.detail ?? "error"}`;
  }

  const okProbes = probes.filter((sample) => sample.ok);
  return {
    id: entry.id,
    name: entry.name,
    group: entry.group,
    kind: entry.kind,
    role: entry.role,
    target: entry.probe?.model ?? entry.target ?? null,
    status,
    detail,
    lastCheckedAt: lastHealth ? new Date(lastHealth.t).toISOString() : null,
    uptime24h: round(ratio(health24h), 4),
    uptime7d: round(ratio(health.filter((sample) => sample.t >= week)), 4),
    latencyP50Ms: round(
      median(health24h.flatMap((sample) => (sample.ok && sample.ms !== null ? [sample.ms] : []))),
    ),
    ttftP50Ms: round(median(okProbes.flatMap((sample) => (sample.ttft ? [sample.ttft] : [])))),
    tokensPerSecondP50: round(
      median(okProbes.flatMap((sample) => (sample.tps ? [sample.tps] : []))),
      1,
    ),
    lastProbeAt: lastProbe ? new Date(lastProbe.t).toISOString() : null,
    hourly: hourlyBuckets(health24h, now),
    passive: entry.browneProviders ? passiveMetrics(turns, entry.browneProviders) : null,
  };
}

/** Status from one health response. */
export function classifyHealth(input: {
  readonly check: HealthCheck["type"];
  readonly httpStatus: number | null;
  readonly ms: number;
  readonly error: string | null;
}): { readonly status: FleetProviderStatus; readonly ok: boolean; readonly detail?: string } {
  if (input.error !== null) return { status: "down", ok: false, detail: input.error };
  const code = input.httpStatus;
  if (input.check === "models" && code !== null) {
    if (code === 401 || code === 403) return { status: "down", ok: false, detail: "Key rejected" };
    if (code === 402) return { status: "down", ok: false, detail: "Out of credit (402)" };
    if (code === 429) return { status: "degraded", ok: true, detail: "Rate limited (429)" };
    if (code >= 400) return { status: "degraded", ok: false, detail: `HTTP ${code}` };
  }
  if (code !== null && code >= 500) return { status: "down", ok: false, detail: `HTTP ${code}` };
  if (input.ms > SLOW_HEALTH_MS) {
    return { status: "degraded", ok: true, detail: `Slow: ${Math.round(input.ms)} ms` };
  }
  return { status: "up", ok: true };
}

/** Parses one OpenAI-compatible SSE stream body into timing numbers. */
export function parseStreamTiming(input: {
  readonly chunks: ReadonlyArray<{ readonly at: number; readonly text: string }>;
  readonly startedAt: number;
}): { readonly ttftMs: number | null; readonly tokensPerSecond: number | null } {
  let firstTokenAt: number | null = null;
  let lastTokenAt: number | null = null;
  let completionTokens: number | null = null;
  let characters = 0;
  let buffer = "";
  for (const chunk of input.chunks) {
    buffer += chunk.text;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (data === "[DONE]") continue;
      let parsed: {
        choices?: Array<{ delta?: { content?: string | null; reasoning_content?: string | null } }>;
        usage?: { completion_tokens?: number } | null;
      };
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      const delta = parsed.choices?.[0]?.delta;
      const text = `${delta?.content ?? ""}${delta?.reasoning_content ?? ""}`;
      if (text.length > 0) {
        firstTokenAt ??= chunk.at;
        lastTokenAt = chunk.at;
        characters += text.length;
      }
      if (typeof parsed.usage?.completion_tokens === "number") {
        completionTokens = parsed.usage.completion_tokens;
      }
    }
  }
  if (firstTokenAt === null || lastTokenAt === null) return { ttftMs: null, tokensPerSecond: null };
  const tokens = completionTokens ?? Math.max(1, Math.round(characters / 4));
  const seconds = (lastTokenAt - firstTokenAt) / 1000;
  return {
    ttftMs: firstTokenAt - input.startedAt,
    tokensPerSecond: seconds > 0.05 ? tokens / seconds : null,
  };
}
