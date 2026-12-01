import {
  buildCrossCheckPrompt,
  parseCrossCheckVerdict,
  selectDecorrelatedReviewer,
  shouldAutoCrossCheck,
  type CrossCheckCandidate,
  type CrossCheckVerdict,
  type DecorrelatedReviewerSelection,
} from "@browne/core/crosscheck";
import {
  inferModelFamily,
  isCheapLaneModel,
  resolveDomainPolicy,
  type DomainClass,
  type ResolvedDomainPolicy,
} from "@browne/core/policy";
import {
  auditGroundingProvenance,
  type ProvenanceAuditReport,
  type ToolSourceEvidence,
} from "@browne/core/provenance";
import { appendTelemetryEvent, type BrowneTelemetryEvent } from "@browne/core/telemetry";
import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export class NoDecorrelatedReviewerError extends Schema.TaggedError<NoDecorrelatedReviewerError>()(
  "NoDecorrelatedReviewerError",
  {
    authorProviderInstanceId: Schema.String,
    authorModel: Schema.String,
    authorFamily: Schema.String,
  },
) {
  override get message(): string {
    return `No decorrelated reviewer available outside family '${this.authorFamily}' for ${this.authorProviderInstanceId}:${this.authorModel}.`;
  }
}

export class CrossCheckReviewerInvokeError extends Schema.TaggedError<CrossCheckReviewerInvokeError>()(
  "CrossCheckReviewerInvokeError",
  {
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export class CrossCheckExecutionError extends Schema.TaggedError<CrossCheckExecutionError>()(
  "CrossCheckExecutionError",
  {
    reviewerProviderInstanceId: Schema.String,
    reviewerModel: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `CrossCheck reviewer ${this.reviewerProviderInstanceId}:${this.reviewerModel} failed to produce a verdict.`;
  }
}

export type CrossCheckServiceError = NoDecorrelatedReviewerError | CrossCheckExecutionError;

export interface RunCrossCheckInput {
  readonly threadId: string;
  readonly authorProviderInstanceId: string;
  readonly authorModel: string;
  readonly userPrompt: string;
  readonly assistantResponse: string;
  readonly gitDiff?: string;
  readonly commandOutputs?: ReadonlyArray<string>;
  readonly toolEvidence?: ReadonlyArray<ToolSourceEvidence>;
  readonly candidates?: ReadonlyArray<CrossCheckCandidate>;
  readonly providerSnapshots?: ReadonlyArray<ServerProvider>;
  readonly invokeReviewer: (input: {
    readonly reviewer: CrossCheckCandidate;
    readonly prompt: string;
  }) => Effect.Effect<string, CrossCheckReviewerInvokeError>;
  readonly workspaceRoot?: string;
  readonly projectTitle?: string;
  readonly touchedPaths?: ReadonlyArray<string>;
  readonly explicitDomain?: DomainClass;
  readonly effort?: string;
  readonly telemetryFilePath?: string;
  readonly nowIso?: string;
}

export interface RunCrossCheckResult {
  readonly verdict: CrossCheckVerdict;
  readonly selection: DecorrelatedReviewerSelection;
  readonly domainPolicy: ResolvedDomainPolicy;
  readonly provenanceReport: ProvenanceAuditReport;
  readonly autoTriggerCheck: { readonly trigger: boolean; readonly reasons: ReadonlyArray<string> };
}

function discoverCrossCheckCandidates(
  snapshots: ReadonlyArray<ServerProvider>,
): ReadonlyArray<CrossCheckCandidate> {
  const candidates: Array<CrossCheckCandidate> = [];
  for (const provider of snapshots) {
    if (
      !provider.enabled ||
      !isProviderAvailable(provider) ||
      !isProviderTextGenerationCapable(provider)
    ) {
      continue;
    }
    for (const model of provider.models) {
      if (model.supportsTextGeneration === false) continue;
      candidates.push({
        providerInstanceId: provider.instanceId,
        model: model.slug,
        label: model.name,
      });
    }
  }
  return candidates;
}

export interface CrossCheckServiceShape {
  readonly runCrossCheck: (
    input: RunCrossCheckInput,
  ) => Effect.Effect<RunCrossCheckResult, CrossCheckServiceError>;
}

export class CrossCheckService extends Context.Service<CrossCheckService, CrossCheckServiceShape>()(
  "t3/browne/CrossCheckService",
) {}

function mergeUncitedClaims(
  verdict: CrossCheckVerdict,
  provenanceReport: ProvenanceAuditReport,
): CrossCheckVerdict {
  if (provenanceReport.uncitedClaims.length === 0) {
    return verdict;
  }
  const merged = Array.from(
    new Set([
      ...verdict.uncitedBindingClaims,
      ...provenanceReport.uncitedClaims.map((claim) => `${claim.match} (${claim.kind})`),
    ]),
  );
  const downgradedVerdict = verdict.verdict === "sound" ? "caveats" : verdict.verdict;
  const recommendedAction =
    downgradedVerdict === "flawed"
      ? "escalate_frontier"
      : verdict.recommendedAction === "accept"
        ? "fix_in_thread"
        : verdict.recommendedAction;

  return {
    ...verdict,
    verdict: downgradedVerdict,
    uncitedBindingClaims: merged,
    recommendedAction,
  };
}

const makeCrossCheckService = Effect.fn("CrossCheckService.make")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const runCrossCheck: CrossCheckServiceShape["runCrossCheck"] = Effect.fn(
    "CrossCheckService.runCrossCheck",
  )(function* (input: RunCrossCheckInput) {
    const domainPolicy = resolveDomainPolicy({
      ...(input.projectTitle === undefined ? {} : { projectTitle: input.projectTitle }),
      ...(input.workspaceRoot === undefined ? {} : { workspaceRoot: input.workspaceRoot }),
      promptText: input.userPrompt,
      ...(input.touchedPaths === undefined ? {} : { touchedPaths: input.touchedPaths }),
      ...(input.explicitDomain === undefined ? {} : { explicitDomain: input.explicitDomain }),
    });

    const provenanceReport = auditGroundingProvenance({
      assistantText: input.assistantResponse,
      toolEvidence: input.toolEvidence ?? [],
      requireProvenance: domainPolicy.requireProvenance,
    });

    const authorFamily = inferModelFamily(input.authorProviderInstanceId, input.authorModel);
    const candidates =
      input.candidates ??
      (input.providerSnapshots !== undefined
        ? discoverCrossCheckCandidates(input.providerSnapshots)
        : []);
    const selection = selectDecorrelatedReviewer({
      authorProviderInstanceId: input.authorProviderInstanceId,
      authorModel: input.authorModel,
      candidates,
    });
    if (selection === null) {
      return yield* new NoDecorrelatedReviewerError({
        authorProviderInstanceId: input.authorProviderInstanceId,
        authorModel: input.authorModel,
        authorFamily,
      });
    }

    const prompt = buildCrossCheckPrompt({
      userPrompt: input.userPrompt,
      assistantResponse: input.assistantResponse,
      ...(input.gitDiff === undefined ? {} : { gitDiff: input.gitDiff }),
      ...(input.commandOutputs === undefined ? {} : { commandOutputs: input.commandOutputs }),
      provenanceReport,
      domain: domainPolicy.domain,
    });

    const rawResponse = yield* input
      .invokeReviewer({
        reviewer: selection.reviewer,
        prompt,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new CrossCheckExecutionError({
              reviewerProviderInstanceId: selection.reviewer.providerInstanceId,
              reviewerModel: selection.reviewer.model,
              cause,
            }),
        ),
      );

    const parsedVerdict = parseCrossCheckVerdict(rawResponse);
    const verdict = mergeUncitedClaims(parsedVerdict, provenanceReport);

    const autoTriggerCheck = shouldAutoCrossCheck({
      domainPolicy,
      isCheapLane: isCheapLaneModel(input.authorProviderInstanceId, input.authorModel),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(input.touchedPaths === undefined ? {} : { touchedFiles: input.touchedPaths }),
      provenanceReport,
    });

    if (input.telemetryFilePath !== undefined) {
      const now = yield* DateTime.now;
      const event: BrowneTelemetryEvent = {
        kind: "crosscheck_outcome",
        timestamp: input.nowIso ?? DateTime.formatIso(now),
        threadId: input.threadId,
        domain: domainPolicy.domain,
        authorLane: `${input.authorProviderInstanceId}:${input.authorModel}`,
        reviewerLane: `${selection.reviewer.providerInstanceId}:${selection.reviewer.model}`,
        verdict: verdict.verdict,
        uncitedClaimCount: verdict.uncitedBindingClaims.length,
      };
      yield* appendTelemetryEvent(input.telemetryFilePath, event).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.ignore,
      );
    }

    return {
      verdict,
      selection,
      domainPolicy,
      provenanceReport,
      autoTriggerCheck,
    };
  });

  return CrossCheckService.of({ runCrossCheck });
});

export const layer: Layer.Layer<CrossCheckService, never, FileSystem.FileSystem | Path.Path> =
  Layer.effect(CrossCheckService, makeCrossCheckService());
