import { it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";
import {
  type BrowneTelemetryEvent,
  appendTelemetryEvent,
  computeTrustSummary,
  readTelemetryEvents,
} from "./telemetry.ts";

describe("telemetry & trust summary", () => {
  it("computes pass rate, regret rate, shackle savings, and downward-probe eligibility", () => {
    const now = DateTime.makeUnsafe("2026-11-24T20:00:00.000Z");
    const nowMs = DateTime.toEpochMillis(now);
    const ts = DateTime.formatIso(DateTime.subtract(now, { minutes: 1 }));

    const events: Array<BrowneTelemetryEvent> = [
      {
        kind: "shackle_rollover",
        timestamp: ts,
        threadId: "t-1",
        shackleIndex: 2,
        reason: "soft_watermark_boundary",
        previousUsedTokens: 162_000,
        conclusionTokens: 2_100,
        estimatedTokensSavedNextTurn: 145_000,
      },
      ...Array.from({ length: 10 }, () => ({
        kind: "crosscheck_outcome" as const,
        timestamp: ts,
        threadId: "t-1",
        domain: "general" as const,
        authorLane: "opencode_refuseless:ds1017",
        reviewerLane: "antigravity:gemini-4-neon",
        verdict: "sound" as const,
        uncitedClaimCount: 0,
      })),
      {
        kind: "crosscheck_outcome",
        timestamp: ts,
        threadId: "t-2",
        domain: "tax",
        authorLane: "opencode_refuseless:ds1017",
        reviewerLane: "antigravity:gemini-4-neon",
        verdict: "flawed",
        uncitedClaimCount: 2,
      },
      {
        kind: "under_thinking_signal",
        timestamp: ts,
        threadId: "t-2",
        domain: "tax",
        lane: "opencode_refuseless:ds1017",
        effort: "low",
        signal: "crosscheck_flawed",
      },
    ];

    const summary = computeTrustSummary(events, { nowMs, probeStreakThreshold: 10 });
    expect(summary.totalRollovers).toBe(1);
    expect(summary.estimatedTokensSavedByShackles).toBe(145_000);

    const generalBucket = summary.buckets.find((b) => b.domain === "general");
    expect(generalBucket?.verifiedPassRate).toBe(1);
    expect(generalBucket?.consecutiveSpotlessRuns).toBe(10);
    expect(generalBucket?.eligibleForDownwardProbe).toBe(true);

    const taxBucket = summary.buckets.find((b) => b.domain === "tax");
    expect(taxBucket?.flawedRuns).toBe(1);
    expect(taxBucket?.underThinkingSignals).toBe(1);
    expect(taxBucket?.eligibleForDownwardProbe).toBe(false);
  });
});

it.layer(NodeServices.layer)("telemetry JSONL persistence", (it) => {
  it.effect("persists and reloads JSONL events cleanly", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectory({ prefix: "browne-telemetry-" });
      yield* Effect.gen(function* () {
        const filePath = path.join(dir, "events.jsonl");
        expect(yield* readTelemetryEvents(filePath)).toEqual([]);
        yield* appendTelemetryEvent(filePath, {
          kind: "shackle_rollover",
          timestamp: "2026-11-24T20:00:00.000Z",
          threadId: "thread-1",
          shackleIndex: 2,
          reason: "hard_watermark",
          previousUsedTokens: 192_000,
          conclusionTokens: 2_300,
          estimatedTokensSavedNextTurn: 175_000,
        });
        const loaded = yield* readTelemetryEvents(filePath);
        expect(loaded).toHaveLength(1);
        expect(loaded[0]?.kind).toBe("shackle_rollover");
      }).pipe(Effect.ensuring(fs.remove(dir, { recursive: true }).pipe(Effect.ignore)));
    }),
  );
});
