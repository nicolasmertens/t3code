// @effect-diagnostics globalDate:off - Fixtures build plain epoch-ms samples.
import { assert, describe, it } from "@effect/vitest";

import {
  classifyHealth,
  hostCatalogEntries,
  parseManifestHosts,
  parseStreamTiming,
  passiveMetrics,
  type Sample,
  STATIC_CATALOG,
  summarizeEntry,
} from "./fleetProviderCatalog.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-02T20:30:00.000Z");

describe("fleet provider catalog", () => {
  it("never gives a subscription a paid test call", () => {
    for (const entry of STATIC_CATALOG) {
      if (entry.kind === "subscription") assert.strictEqual(entry.probe, undefined, entry.id);
    }
  });

  it("reads hosts with mesh address first, public as fallback, and skips addressless hosts", () => {
    const yaml = [
      "hosts:",
      "  agents:",
      '    mesh_ip: "100.96.0.18"',
      '    public_ip: "91.99.5.22"',
      '    role: "agent_exec"',
      "  collaboration:",
      '    public_ip: "167.233.140.153"',
      '    role: "zulip_collab"',
      "  ghost:",
      '    role: "nothing"',
      "providers:",
      "  active:",
    ].join("\n");
    const hosts = parseManifestHosts(yaml);
    assert.deepStrictEqual(hosts, [
      { alias: "agents", role: "agent_exec", address: "100.96.0.18" },
      { alias: "collaboration", role: "zulip_collab", address: "167.233.140.153" },
      { alias: "ghost", role: "nothing", address: null },
    ]);
    const entries = hostCatalogEntries(hosts);
    assert.deepStrictEqual(
      entries.map((entry) => [entry.id, entry.target, entry.role]),
      [
        ["host:agents", "100.96.0.18:22", "agent exec"],
        ["host:collaboration", "167.233.140.153:22", "zulip collab"],
      ],
    );
  });

  it("classifies health responses", () => {
    const base = { check: "models" as const, ms: 120, error: null };
    assert.strictEqual(classifyHealth({ ...base, httpStatus: 200 }).status, "up");
    assert.deepStrictEqual(classifyHealth({ ...base, httpStatus: 401 }), {
      status: "down",
      ok: false,
      detail: "Key rejected",
    });
    assert.strictEqual(classifyHealth({ ...base, httpStatus: 429 }).status, "degraded");
    // A reach check only cares that the host answers: 401 without a key is fine.
    assert.strictEqual(classifyHealth({ ...base, check: "reach", httpStatus: 401 }).status, "up");
    assert.strictEqual(classifyHealth({ ...base, check: "reach", httpStatus: 503 }).status, "down");
    assert.strictEqual(classifyHealth({ ...base, httpStatus: 200, ms: 4_500 }).status, "degraded");
    assert.strictEqual(
      classifyHealth({ ...base, httpStatus: null, error: "Timed out" }).status,
      "down",
    );
  });

  it("measures time to first token and tokens per second from an SSE stream", () => {
    const line = (body: unknown) => `data: ${JSON.stringify(body)}\n\n`;
    const timing = parseStreamTiming({
      startedAt: 1_000,
      chunks: [
        { at: 1_250, text: line({ choices: [{ delta: { role: "assistant" } }] }) },
        { at: 1_300, text: line({ choices: [{ delta: { content: "1 2 3" } }] }) },
        // A chunk split mid-line must still parse.
        { at: 1_800, text: 'data: {"choices":[{"delta":{"content":" 4 5"}}]}' },
        { at: 2_300, text: "\n\n" + line({ choices: [], usage: { completion_tokens: 100 } }) },
        { at: 2_310, text: "data: [DONE]\n\n" },
      ],
    });
    assert.strictEqual(timing.ttftMs, 300);
    // 100 tokens between the first (1300) and last (2300) content chunk.
    assert.strictEqual(timing.tokensPerSecond, 100);
  });

  it("returns nulls when a stream carries no tokens", () => {
    const timing = parseStreamTiming({
      startedAt: 0,
      chunks: [{ at: 10, text: "data: [DONE]\n\n" }],
    });
    assert.deepStrictEqual(timing, { ttftMs: null, tokensPerSecond: null });
  });

  it("summarizes uptime, medians and a degraded status after a failed test call", () => {
    const entry = STATIC_CATALOG.find((candidate) => candidate.id === "together")!;
    const samples: Sample[] = [
      { t: NOW - 3 * HOUR, id: "together", type: "health", ok: false, ms: null, status: "down" },
      { t: NOW - 2 * HOUR, id: "together", type: "health", ok: true, ms: 100, status: "up" },
      { t: NOW - 1 * HOUR, id: "together", type: "health", ok: true, ms: 300, status: "up" },
      { t: NOW - 10 * 60_000, id: "together", type: "health", ok: true, ms: 200, status: "up" },
      { t: NOW - 3 * HOUR, id: "together", type: "probe", ok: true, ms: 900, ttft: 400, tps: 80 },
      {
        t: NOW - 30 * 60_000,
        id: "together",
        type: "probe",
        ok: false,
        ms: null,
        detail: "HTTP 500",
      },
      { t: NOW - HOUR, id: "refuseless", type: "health", ok: false, ms: null, status: "down" },
    ];
    const row = summarizeEntry({ entry, samples, turns: [], now: NOW });
    assert.strictEqual(row.uptime24h, 0.75);
    assert.strictEqual(row.latencyP50Ms, 200);
    assert.strictEqual(row.ttftP50Ms, 400);
    assert.strictEqual(row.tokensPerSecondP50, 80);
    assert.strictEqual(row.status, "degraded");
    assert.strictEqual(row.detail, "Test call failed: HTTP 500");
    assert.strictEqual(row.hourly.length, 24);
    assert.strictEqual(row.hourly.at(-1)?.okRatio, 1);
    assert.deepStrictEqual(row.passive, {
      turns24h: 0,
      failed24h: 0,
      medianTurnSeconds: null,
      effectiveTokensPerSecond: null,
      lastTurnAt: null,
    });
  });

  it("keeps no-key checks out of uptime", () => {
    const entry = STATIC_CATALOG.find((candidate) => candidate.id === "fireworks")!;
    const samples: Sample[] = [
      { t: NOW - HOUR, id: "fireworks", type: "health", ok: false, ms: null, status: "no_key" },
    ];
    const row = summarizeEntry({ entry, samples, turns: [], now: NOW });
    assert.strictEqual(row.status, "no_key");
    assert.strictEqual(row.uptime24h, null);
    assert.strictEqual(row.hourly.at(-2)?.okRatio, null);
  });

  it("derives passive metrics from real turns by provider prefix", () => {
    const metrics = passiveMetrics(
      [
        {
          provider: "antigravity",
          status: "completed",
          startedAt: 0,
          completedAt: 10_000,
          outputTokens: 500,
        },
        {
          provider: "antigravity_max_antigravity",
          status: "completed",
          startedAt: 20_000,
          completedAt: 50_000,
          outputTokens: 600,
        },
        {
          provider: "antigravity",
          status: "failed",
          startedAt: 60_000,
          completedAt: 61_000,
          outputTokens: null,
        },
        {
          provider: "codex",
          status: "completed",
          startedAt: 0,
          completedAt: 1_000,
          outputTokens: 10,
        },
      ],
      ["antigravity"],
    );
    assert.strictEqual(metrics.turns24h, 3);
    assert.strictEqual(metrics.failed24h, 1);
    assert.strictEqual(metrics.medianTurnSeconds, 20);
    assert.strictEqual(metrics.effectiveTokensPerSecond, 35);
    assert.strictEqual(metrics.lastTurnAt, new Date(60_000).toISOString());
  });
});
