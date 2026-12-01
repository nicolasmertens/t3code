export interface ShackleWatermarkConfig {
  readonly prewarmTokens: number;
  readonly softTokens: number;
  readonly hardTokens: number;
  readonly softItemFallback: number;
  readonly hardItemFallback: number;
  readonly maxConclusionTokens: number;
  readonly baselinePrefixPlusConclusionTokens: number;
}

export const DEFAULT_SHACKLE_WATERMARKS: ShackleWatermarkConfig = {
  prewarmTokens: 120_000,
  softTokens: 150_000,
  hardTokens: 190_000,
  softItemFallback: 180,
  hardItemFallback: 260,
  maxConclusionTokens: 2_500,
  baselinePrefixPlusConclusionTokens: 17_500,
};

export type ShackleModelTier = "frontier" | "standard" | "bulk";

const FRONTIER_MODEL_PATTERN = /(?:opus|orchestrator|gemini-4-neon|gpt-5-pro|\bo3(?:-pro)?\b)/i;
const BULK_MODEL_PATTERN = /(?:deepseek|ds1017|flash|mini|haiku|grok-fast|qwen)/i;

export function classifyShackleModelTier(model: string | null | undefined): ShackleModelTier {
  if (!model) return "standard";
  if (FRONTIER_MODEL_PATTERN.test(model)) return "frontier";
  if (BULK_MODEL_PATTERN.test(model)) return "bulk";
  return "standard";
}

export function resolveModelAwareWatermarks(
  model: string | null | undefined,
  base: ShackleWatermarkConfig = DEFAULT_SHACKLE_WATERMARKS,
): ShackleWatermarkConfig {
  const tier = classifyShackleModelTier(model);
  const multiplier = tier === "frontier" ? 0.75 : tier === "bulk" ? 1.35 : 1;
  if (multiplier === 1) return base;
  return {
    ...base,
    prewarmTokens: Math.round(base.prewarmTokens * multiplier),
    softTokens: Math.round(base.softTokens * multiplier),
    hardTokens: Math.round(base.hardTokens * multiplier),
  };
}

export type ShackleWatermarkReason =
  | "disabled"
  | "blocking_background_work"
  | "pending_transfer"
  | "no_active_runs"
  | "below_watermark"
  | "prewarm_watermark"
  | "soft_watermark_boundary"
  | "hard_watermark";

export interface ShackleWatermarkEvaluation {
  readonly action: "keep" | "prewarm" | "rollover";
  readonly reason: ShackleWatermarkReason;
  readonly shackleIndex: number;
  readonly estimatedTokensSavedNextTurn: number;
}

export function evaluateShackleWatermark(input: {
  readonly autoShackleEnabled: boolean;
  readonly contextUsage: {
    readonly usedTokens: number;
    readonly maxTokens?: number | undefined;
  } | null;
  readonly activeShackleItemCount: number;
  readonly activeShackleRunCount: number;
  readonly isNaturalBoundary: boolean;
  readonly hasBlockingBackgroundWork: boolean;
  readonly hasPendingTransfer: boolean;
  readonly shackleIndex: number;
  readonly config?: Partial<ShackleWatermarkConfig>;
}): ShackleWatermarkEvaluation {
  const cfg: ShackleWatermarkConfig = {
    ...DEFAULT_SHACKLE_WATERMARKS,
    ...input.config,
  };

  const keep = (reason: ShackleWatermarkReason): ShackleWatermarkEvaluation => ({
    action: "keep",
    reason,
    shackleIndex: input.shackleIndex,
    estimatedTokensSavedNextTurn: 0,
  });

  if (!input.autoShackleEnabled) {
    return keep("disabled");
  }
  if (input.hasBlockingBackgroundWork) {
    return keep("blocking_background_work");
  }
  if (input.hasPendingTransfer) {
    return keep("pending_transfer");
  }
  if (input.activeShackleRunCount <= 0) {
    return keep("no_active_runs");
  }

  const usedTokens = input.contextUsage?.usedTokens ?? null;
  const fallbackEstimate = input.activeShackleItemCount * 750;
  const effectiveTokens = usedTokens ?? fallbackEstimate;
  const savedNextTurn = Math.max(0, effectiveTokens - cfg.baselinePrefixPlusConclusionTokens);

  const hitHard =
    usedTokens !== null
      ? usedTokens >= cfg.hardTokens
      : input.activeShackleItemCount >= cfg.hardItemFallback;

  if (hitHard) {
    return {
      action: "rollover",
      reason: "hard_watermark",
      shackleIndex: input.shackleIndex,
      estimatedTokensSavedNextTurn: savedNextTurn,
    };
  }

  const hitSoft =
    usedTokens !== null
      ? usedTokens >= cfg.softTokens
      : input.activeShackleItemCount >= cfg.softItemFallback;

  if (hitSoft && input.isNaturalBoundary) {
    return {
      action: "rollover",
      reason: "soft_watermark_boundary",
      shackleIndex: input.shackleIndex,
      estimatedTokensSavedNextTurn: savedNextTurn,
    };
  }

  if (usedTokens !== null && usedTokens >= cfg.prewarmTokens) {
    return {
      action: "prewarm",
      reason: "prewarm_watermark",
      shackleIndex: input.shackleIndex,
      estimatedTokensSavedNextTurn: 0,
    };
  }

  return keep("below_watermark");
}

export interface ParallelShackleSplitDecision {
  readonly strategy: "single_shackle" | "parallel_map_reduce" | "extended_window_bypass";
  readonly recommendedSlices: number;
  readonly reason: string;
}

export function evaluateParallelShackleSplit(input: {
  readonly candidateFileCount: number;
  readonly projectedReadBytes: number;
  readonly decomposable: boolean;
  readonly maxSingleShackleBytes?: number;
}): ParallelShackleSplitDecision {
  const maxBytes = input.maxSingleShackleBytes ?? 320_000;
  const exceedsBudget = input.candidateFileCount >= 10 || input.projectedReadBytes >= maxBytes;

  if (!exceedsBudget) {
    return {
      strategy: "single_shackle",
      recommendedSlices: 1,
      reason: "Scope fits comfortably within a single 200k shackle",
    };
  }

  if (!input.decomposable) {
    return {
      strategy: "extended_window_bypass",
      recommendedSlices: 1,
      reason: "Scope exceeds 200k but task is non-decomposable; keep intact in extended window",
    };
  }

  const slicesByFiles = Math.ceil(input.candidateFileCount / 5);
  const slicesByBytes = Math.ceil(input.projectedReadBytes / Math.max(1, maxBytes / 2));
  const recommendedSlices = Math.min(8, Math.max(2, Math.max(slicesByFiles, slicesByBytes)));

  return {
    strategy: "parallel_map_reduce",
    recommendedSlices,
    reason: `Decomposable wide scope (${input.candidateFileCount} files, ${Math.round(input.projectedReadBytes / 1024)} KiB); split across ${recommendedSlices} parallel shackles`,
  };
}
