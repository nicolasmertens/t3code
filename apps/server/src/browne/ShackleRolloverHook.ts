import {
  collectGitGroundTruth,
  type WorkspaceGitGroundTruth,
} from "@browne/shackles/gitGroundTruth";
import {
  evaluateShackleWatermark,
  type ShackleWatermarkConfig,
  type ShackleWatermarkEvaluation,
} from "@browne/shackles/watermark";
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
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type {
  ContextHandoffServiceV2Error,
  ContextHandoffServiceV2Shape,
} from "../orchestration-v2/ContextHandoffService.ts";

export function isAutoShackleFeatureEnabled(): boolean {
  return process.env.BROWNE_AUTO_SHACKLES === "1";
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
  const currentShackleIndex = priorShackleHandoffs.length + 1;
  const latestRun = closingRuns.at(-1);
  const defaultBoundary = latestRun !== undefined && TERMINAL_RUN_STATUSES.has(latestRun.status);
  const hasPendingTransfer = input.projection.contextTransfers.some(
    (transfer) => transfer.status === "pending",
  );

  const evaluation = evaluateShackleWatermark({
    autoShackleEnabled: true,
    contextUsage: active.contextUsage ?? null,
    activeShackleItemCount: activeItems.length,
    activeShackleRunCount: closingRuns.length,
    isNaturalBoundary: input.isNaturalBoundary ?? defaultBoundary,
    hasBlockingBackgroundWork: input.hasBlockingBackgroundWork,
    hasPendingTransfer,
    shackleIndex: currentShackleIndex,
    ...(input.watermarkConfig === undefined ? {} : { config: input.watermarkConfig }),
  });

  if (evaluation.action !== "rollover") {
    return null;
  }

  const nextShackleIndex = currentShackleIndex + 1;
  const priorConclusion = priorShackleHandoffs.at(-1)?.summaryText ?? null;
  const cwd = input.projection.thread.worktreePath;
  const gitGroundTruth =
    cwd !== null ? yield* (input.collectGit ?? collectGitGroundTruth)(cwd) : null;

  const coveredFrom = closingRuns[0]!.ordinal;
  const coveredTo = closingRuns.at(-1)!.ordinal;

  const handoff = yield* input.contextHandoffService.prepareShackleConclusion({
    threadId: input.projection.thread.id,
    targetRunId: input.targetRunId,
    fromProviderThreadIds: [active.id],
    toProviderThreadId: input.nextProviderThreadId,
    providerInstanceId: input.providerInstanceId,
    shackleIndex: nextShackleIndex,
    coveredRunOrdinals: { from: coveredFrom, to: coveredTo },
    priorConclusionText: priorConclusion,
    items: activeItems,
    gitGroundTruth,
    createdAt: input.now,
  });

  return {
    handoff,
    evaluation,
    closingRunIds,
    shackleIndex: nextShackleIndex,
  };
});
