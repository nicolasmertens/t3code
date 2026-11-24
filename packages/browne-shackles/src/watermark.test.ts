import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SHACKLE_WATERMARKS,
  evaluateParallelShackleSplit,
  evaluateShackleWatermark,
} from "./watermark.ts";

describe("evaluateShackleWatermark", () => {
  const baseInput = {
    autoShackleEnabled: true,
    contextUsage: { usedTokens: 50_000, maxTokens: 200_000 },
    activeShackleItemCount: 30,
    activeShackleRunCount: 2,
    isNaturalBoundary: true,
    hasBlockingBackgroundWork: false,
    hasPendingTransfer: false,
    shackleIndex: 1,
  };

  it("keeps active shackle below watermark and never rolls when disabled or blocked", () => {
    expect(evaluateShackleWatermark(baseInput).action).toBe("keep");
    expect(
      evaluateShackleWatermark({
        ...baseInput,
        autoShackleEnabled: false,
        contextUsage: { usedTokens: 195_000 },
      }),
    ).toMatchObject({ action: "keep", reason: "disabled" });
    expect(
      evaluateShackleWatermark({
        ...baseInput,
        hasBlockingBackgroundWork: true,
        contextUsage: { usedTokens: 195_000 },
      }),
    ).toMatchObject({ action: "keep", reason: "blocking_background_work" });
  });

  it("prewarms at 120k, rolls softly at 150k boundary, and forces hard rollover at 190k", () => {
    expect(
      evaluateShackleWatermark({
        ...baseInput,
        contextUsage: { usedTokens: DEFAULT_SHACKLE_WATERMARKS.prewarmTokens },
      }),
    ).toMatchObject({ action: "prewarm", reason: "prewarm_watermark" });

    expect(
      evaluateShackleWatermark({
        ...baseInput,
        isNaturalBoundary: false,
        contextUsage: { usedTokens: 165_000 },
      }),
    ).toMatchObject({ action: "prewarm", reason: "prewarm_watermark" });

    const soft = evaluateShackleWatermark({
      ...baseInput,
      isNaturalBoundary: true,
      contextUsage: { usedTokens: 165_000 },
    });
    expect(soft.action).toBe("rollover");
    expect(soft.reason).toBe("soft_watermark_boundary");
    expect(soft.estimatedTokensSavedNextTurn).toBe(
      165_000 - DEFAULT_SHACKLE_WATERMARKS.baselinePrefixPlusConclusionTokens,
    );

    expect(
      evaluateShackleWatermark({
        ...baseInput,
        isNaturalBoundary: false,
        contextUsage: { usedTokens: 192_000 },
      }),
    ).toMatchObject({ action: "rollover", reason: "hard_watermark" });
  });

  it("falls back cleanly to active shackle item count when contextUsage is null", () => {
    expect(
      evaluateShackleWatermark({
        ...baseInput,
        contextUsage: null,
        activeShackleItemCount: 185,
        isNaturalBoundary: true,
      }),
    ).toMatchObject({ action: "rollover", reason: "soft_watermark_boundary" });

    expect(
      evaluateShackleWatermark({
        ...baseInput,
        contextUsage: null,
        activeShackleItemCount: 270,
        isNaturalBoundary: false,
      }),
    ).toMatchObject({ action: "rollover", reason: "hard_watermark" });
  });
});

describe("evaluateParallelShackleSplit", () => {
  it("splits wide decomposable tasks and keeps indivisible monoliths in extended window", () => {
    expect(
      evaluateParallelShackleSplit({
        candidateFileCount: 4,
        projectedReadBytes: 40_000,
        decomposable: true,
      }).strategy,
    ).toBe("single_shackle");

    const parallel = evaluateParallelShackleSplit({
      candidateFileCount: 22,
      projectedReadBytes: 512_000,
      decomposable: true,
    });
    expect(parallel.strategy).toBe("parallel_map_reduce");
    expect(parallel.recommendedSlices).toBeGreaterThanOrEqual(2);
    expect(parallel.recommendedSlices).toBeLessThanOrEqual(8);

    expect(
      evaluateParallelShackleSplit({
        candidateFileCount: 15,
        projectedReadBytes: 600_000,
        decomposable: false,
      }).strategy,
    ).toBe("extended_window_bypass");
  });
});
