import * as NodeServices from "@effect/platform-node/NodeServices";
import { appendTelemetryEvent, type ShackleRolloverEvent } from "@browne/core/telemetry";
import {
  collectGitGroundTruth,
  type WorkspaceGitGroundTruth,
} from "@browne/shackles/gitGroundTruth";
import {
  DEFAULT_SHACKLE_WATERMARKS,
  evaluateShackleWatermark,
  resolveModelAwareWatermarks,
  type ShackleWatermarkConfig,
  type ShackleWatermarkEvaluation,
} from "@browne/shackles/watermark";
import { compileDeterministicShackleConclusion } from "@browne/shackles/conclusion";
import {
  clearPrewarmInFlight,
  isPrewarmInFlight,
  markPrewarmInFlight,
  setPrewarmedShackleConclusion,
  takePrewarmedShackleConclusion,
} from "./ShacklePrewarmCache.ts";
import type {
  OrchestrationV2ContextHandoff,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type {
  ContextHandoffServiceV2Error,
  ContextHandoffServiceV2Shape,
} from "../orchestration-v2/ContextHandoffService.ts";

export function isAutoShackleFeatureEnabled(): boolean {
  return process.env.BROWNE_AUTO_SHACKLES === "1";
}

export function resolveBrowneTelemetryPathFromEnv(): string | undefined {
  const raw = process.env.BROWNE_TELEMETRY_PATH?.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

function parsePositiveIntEnv(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function resolveShackleWatermarkConfigFromEnv(
  model?: string | null,
): ShackleWatermarkConfig {
  const base = resolveModelAwareWatermarks(model, DEFAULT_SHACKLE_WATERMARKS);
  const prewarmTokens = parsePositiveIntEnv("BROWNE_SHACKLE_PREWARM_TOKENS") ?? base.prewarmTokens;
  const softTokens = parsePositiveIntEnv("BROWNE_SHACKLE_SOFT_TOKENS") ?? base.softTokens;
  const hardTokens =
    parsePositiveIntEnv("BROWNE_SHACKLE_HARD_TOKENS") ?? Math.max(base.hardTokens, softTokens);
  const softItemFallback =
    parsePositiveIntEnv("BROWNE_SHACKLE_SOFT_ITEMS") ?? base.softItemFallback;
  const hardItemFallback =
    parsePositiveIntEnv("BROWNE_SHACKLE_HARD_ITEMS") ??
    Math.max(base.hardItemFallback, softItemFallback);
  return {
    ...base,
    prewarmTokens: Math.min(prewarmTokens, softTokens),
    softTokens,
    hardTokens: Math.max(hardTokens, softTokens),
    softItemFallback,
    hardItemFallback: Math.max(hardItemFallback, softItemFallback),
  };
}

export interface ShackleRolloverPreparation {
  readonly handoff: OrchestrationV2ContextHandoff;
  readonly evaluation: ShackleWatermarkEvaluation;
  readonly closingRunIds: ReadonlyArray<RunId>;
  readonly shackleIndex: number;
}

export interface EvaluateShackleRolloverInput<E = never> {
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "turnItems" | "contextHandoffs" | "contextTransfers"
  >;
  readonly activeProviderThread: OrchestrationV2ProviderThread | undefined;
  readonly nextProviderThreadId: ProviderThreadId;
  readonly targetRunId: RunId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly model?: string | null;
  readonly hasBlockingBackgroundWork: boolean;
  readonly isNaturalBoundary?: boolean;
  readonly enabledOverride?: boolean;
  readonly watermarkConfig?: Partial<ShackleWatermarkConfig>;
  readonly now: DateTime.Utc;
  readonly contextHandoffService: Pick<ContextHandoffServiceV2Shape, "prepareShackleConclusion">;
  readonly readHandoffItems: (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId | null>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2TurnItem>, E>;
  readonly collectGit?: (cwd: string) => Effect.Effect<WorkspaceGitGroundTruth>;
  readonly refineConclusion?: (input: {
    readonly threadId: ThreadId;
    readonly deterministicSummary: string;
    readonly maxTokens: number;
  }) => Effect.Effect<string | null>;
}

const TERMINAL_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
]);

export const evaluateAndPrepareShackleRollover = Effect.fn(
  "BrowneShackleRollover.evaluateAndPrepare",
)(function* <E = never>(
  input: EvaluateShackleRolloverInput<E>,
): Effect.fn.Return<ShackleRolloverPreparation | null, E | ContextHandoffServiceV2Error> {
  const enabled = input.enabledOverride ?? isAutoShackleFeatureEnabled();
  if (!enabled) return null;

  const active = input.activeProviderThread;
  if (active === undefined || input.projection.thread.autoShackleDisabled === true) {
    return null;
  }

  const closingRuns = input.projection.runs.filter(
    (run) =>
      run.providerThreadId === active.id && run.status !== "rolled_back" && run.status !== "queued",
  );
  if (closingRuns.length === 0) return null;

  const closingRunIds = closingRuns.map((run) => run.id);
  const activeItems = yield* input.readHandoffItems(input.projection.thread.id, closingRunIds);

  const priorShackleHandoffs = input.projection.contextHandoffs.filter(
    (handoff) => handoff.strategy === "shackle_conclusion" && handoff.status !== "superseded",
  );
  const allPriorShackleHandoffs = input.projection.contextHandoffs.filter(
    (handoff) => handoff.strategy === "shackle_conclusion",
  );
  const distinctRunProviderThreads = new Set(
    input.projection.runs
      .filter(
        (run) =>
          run.providerThreadId !== null && run.status !== "rolled_back" && run.status !== "queued",
      )
      .map((run) => run.providerThreadId),
  ).size;
  const currentShackleIndex = Math.max(
    priorShackleHandoffs.length + 1,
    allPriorShackleHandoffs.length + 1,
    distinctRunProviderThreads,
  );
  const latestRun = closingRuns.at(-1);
  const defaultBoundary = latestRun !== undefined && TERMINAL_RUN_STATUSES.has(latestRun.status);
  const hasPendingTransfer = input.projection.contextTransfers.some(
    (transfer) => transfer.status === "pending",
  );

  const envConfig = resolveShackleWatermarkConfigFromEnv(input.model);
  const mergedConfig: Partial<ShackleWatermarkConfig> = {
    ...envConfig,
    ...input.watermarkConfig,
  };

  const evaluation = evaluateShackleWatermark({
    autoShackleEnabled: true,
    contextUsage: active.contextUsage ?? null,
    activeShackleItemCount: activeItems.length,
    activeShackleRunCount: closingRuns.length,
    isNaturalBoundary: input.isNaturalBoundary ?? defaultBoundary,
    hasBlockingBackgroundWork: input.hasBlockingBackgroundWork,
    hasPendingTransfer,
    shackleIndex: currentShackleIndex,
    config: mergedConfig,
  });

  const coveredFrom = closingRuns[0]!.ordinal;
  const coveredTo = closingRuns.at(-1)!.ordinal;
  const priorConclusion = priorShackleHandoffs.at(-1)?.summaryText ?? null;

  if (evaluation.action === "prewarm") {
    if (
      input.refineConclusion !== undefined &&
      !isPrewarmInFlight(input.projection.thread.id, active.id)
    ) {
      markPrewarmInFlight(input.projection.thread.id, active.id);
      const deterministic = compileDeterministicShackleConclusion({
        threadId: input.projection.thread.id,
        shackleIndex: currentShackleIndex + 1,
        coveredRunOrdinals: { from: coveredFrom, to: coveredTo },
        priorConclusionText: priorConclusion,
        items: activeItems,
        maxTokens:
          mergedConfig.maxConclusionTokens ?? DEFAULT_SHACKLE_WATERMARKS.maxConclusionTokens,
      });
      const refine = input.refineConclusion;
      const maxTokens =
        mergedConfig.maxConclusionTokens ?? DEFAULT_SHACKLE_WATERMARKS.maxConclusionTokens;
      yield* Effect.forkDetach(
        refine({
          threadId: input.projection.thread.id,
          deterministicSummary: deterministic.text,
          maxTokens,
        }).pipe(
          Effect.tap((refined) =>
            Effect.sync(() => {
              const trimmed = refined?.trim() ?? "";
              if (trimmed.length > 0 && trimmed.length <= maxTokens * 4) {
                setPrewarmedShackleConclusion({
                  threadId: input.projection.thread.id,
                  providerThreadId: active.id,
                  coveredToOrdinal: coveredTo,
                  summaryText: trimmed,
                  refinedAtMs: DateTime.toEpochMillis(input.now),
                });
              }
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => clearPrewarmInFlight(input.projection.thread.id, active.id)),
          ),
        ),
      );
    }
    return null;
  }

  if (evaluation.action !== "rollover") {
    return null;
  }

  const nextShackleIndex = currentShackleIndex + 1;
  const prewarmed = takePrewarmedShackleConclusion(
    input.projection.thread.id,
    active.id,
    Math.max(1, coveredTo - 1),
  );
  const cwd = input.projection.thread.worktreePath;
  const gitGroundTruth =
    cwd !== null ? yield* (input.collectGit ?? collectGitGroundTruth)(cwd) : null;

  const handoff = yield* input.contextHandoffService.prepareShackleConclusion({
    threadId: input.projection.thread.id,
    targetRunId: input.targetRunId,
    fromProviderThreadIds: [active.id],
    toProviderThreadId: input.nextProviderThreadId,
    providerInstanceId: input.providerInstanceId,
    shackleIndex: nextShackleIndex,
    coveredRunOrdinals: { from: coveredFrom, to: coveredTo },
    priorConclusionText: prewarmed?.summaryText ?? priorConclusion,
    items: activeItems,
    gitGroundTruth,
    createdAt: input.now,
  });

  const telemetryPath = resolveBrowneTelemetryPathFromEnv();
  if (
    telemetryPath &&
    (evaluation.reason === "soft_watermark_boundary" || evaluation.reason === "hard_watermark")
  ) {
    const event: ShackleRolloverEvent = {
      kind: "shackle_rollover",
      timestamp: DateTime.formatIso(input.now),
      threadId: input.projection.thread.id,
      shackleIndex: nextShackleIndex,
      reason: evaluation.reason,
      previousUsedTokens: active.contextUsage?.usedTokens ?? 0,
      conclusionTokens: Math.ceil((handoff.summaryText?.length ?? 0) / 4),
      estimatedTokensSavedNextTurn: evaluation.estimatedTokensSavedNextTurn,
    };
    yield* appendTelemetryEvent(telemetryPath, event).pipe(
      Effect.provide(NodeServices.layer),
      Effect.ignore,
    );
  }

  return {
    handoff,
    evaluation,
    closingRunIds,
    shackleIndex: nextShackleIndex,
  };
});
