// @effect-diagnostics nodeBuiltinImport:off globalDate:off - atomic JSON persistence and millisecond clock in the engine.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  DecisionId,
  type DecisionAnswerEntry,
  type DecisionListQuery,
  type DecisionRecord,
  type DecisionRecordInput,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import { parseRecommendedOption } from "@t3tools/shared/decisionCardNorms";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import { DecisionAuditEngine, type DecisionAuditStoreFile } from "./decisionAuditEngine.ts";

export class DecisionAuditError extends Schema.TaggedError<DecisionAuditError>()(
  "DecisionAuditError",
  {
    kind: Schema.Literals(["invalid_input", "not_found", "internal"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface DecisionAuditServiceShape {
  readonly list: (
    query?: DecisionListQuery,
  ) => Effect.Effect<{ readonly decisions: ReadonlyArray<DecisionRecord> }>;
  readonly record: (
    input: DecisionRecordInput,
  ) => Effect.Effect<{ readonly decision: DecisionRecord }, DecisionAuditError>;
}

async function readStore(filePath: string): Promise<DecisionAuditStoreFile | null> {
  try {
    const parsed = JSON.parse(await NodeFSP.readFile(filePath, "utf8")) as DecisionAuditStoreFile;
    return parsed.version === 1 && Array.isArray(parsed.decisions) ? parsed : null;
  } catch {
    return null;
  }
}

async function writeStore(filePath: string, file: DecisionAuditStoreFile): Promise<void> {
  const tmp = `${filePath}.${process.pid}.tmp`;
  await NodeFSP.writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  await NodeFSP.rename(tmp, filePath);
}

function stringifyAnswerValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item).trim())
      .filter(Boolean)
      .join(", ");
  }
  if (value !== null && typeof value === "object" && "answers" in value) {
    return stringifyAnswerValue((value as { readonly answers: unknown }).answers);
  }
  return value === undefined || value === null ? "" : String(value).trim();
}

export class DecisionAuditService extends Context.Service<
  DecisionAuditService,
  DecisionAuditServiceShape
>()("t3/browne/DecisionAuditService") {
  static readonly layer = Layer.effect(
    DecisionAuditService,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const projections = yield* ProjectionStoreV2.ProjectionStoreV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const storePath = NodePath.join(config.stateDir, "browne-decisions.json");
      const initial = yield* Effect.promise(() => readStore(storePath));

      const engine = new DecisionAuditEngine(
        {
          persist: (file) => writeStore(storePath, file),
          now: () => Date.now(),
          newId: () => DecisionId.make(`dec_${NodeCrypto.randomUUID().slice(0, 12)}`),
        },
        initial,
      );

      const followDomainEvents = Effect.fn("DecisionAuditService.followDomainEvents")(function* (
        event: OrchestrationV2DomainEvent,
      ) {
        if (event.type !== "runtime-request.updated") return;
        const payload = event.payload;
        if (payload.status !== "resolved") return;

        const decidedAt = payload.resolvedAt
          ? DateTime.formatIso(payload.resolvedAt)
          : DateTime.formatIso(event.occurredAt);

        if (
          payload.kind === "user_input" &&
          payload.answers !== undefined &&
          payload.decision !== "cancel" &&
          payload.decision !== "decline"
        ) {
          const projection = yield* projections
            .getThreadProjection(event.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (projection === null) return;

          const item = projection.turnItems.find(
            (candidate) =>
              candidate.type === "user_input_request" && candidate.requestId === payload.id,
          );
          const entries: DecisionAnswerEntry[] = [];
          const answersRecord = payload.answers as Record<string, unknown>;

          if (item?.type === "user_input_request") {
            for (const question of item.questions) {
              const answerText = stringifyAnswerValue(answersRecord[question.id]);
              if (!answerText) continue;
              const options = question.options.map(
                (opt) => parseRecommendedOption(opt).displayLabel,
              );
              const recommendedOption = question.options.find(
                (opt) => parseRecommendedOption(opt).isRecommended,
              );
              entries.push({
                questionId: question.id,
                header: question.header,
                question: question.question,
                options,
                recommended: recommendedOption
                  ? parseRecommendedOption(recommendedOption).displayLabel
                  : null,
                answer: answerText,
              });
            }
          } else {
            for (const [questionId, rawValue] of Object.entries(answersRecord)) {
              const answerText = stringifyAnswerValue(rawValue);
              if (!answerText) continue;
              entries.push({
                questionId,
                header: questionId,
                question: questionId,
                options: [],
                recommended: null,
                answer: answerText,
              });
            }
          }

          const summary = entries
            .map((entry) => `${entry.header}: ${entry.answer}`)
            .join("; ")
            .slice(0, 240);
          if (!summary) return;

          yield* Effect.promise(() =>
            engine.record({
              threadId: projection.thread.id,
              projectId: projection.thread.projectId,
              threadTitle: projection.thread.title,
              branch: projection.thread.branch,
              requestId: payload.id,
              source: "user_input",
              summary,
              entries,
              decidedBy: "user",
              decidedAt,
            }),
          );
          return;
        }

        const feedback = typeof payload.feedback === "string" ? payload.feedback.trim() : "";
        if (payload.kind !== "user_input" && feedback.length > 0) {
          const shell = yield* projections
            .getThreadShell(event.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (shell === null) return;

          yield* Effect.promise(() =>
            engine.record({
              threadId: shell.id,
              projectId: shell.projectId,
              threadTitle: shell.title,
              branch: shell.branch,
              requestId: payload.id,
              source: "approval_feedback",
              summary: feedback.slice(0, 240),
              entries: [],
              decidedBy: "user",
              decidedAt,
            }),
          );
        }
      });

      yield* forkParked(
        Stream.runForEach(orchestrator.streamDomainEvents, followDomainEvents).pipe(
          Effect.catch((cause) => Effect.logWarning("decision-audit.events-failed", { cause })),
        ),
      );

      return DecisionAuditService.of({
        list: Effect.fn("DecisionAuditService.list")(function* (query) {
          return yield* Effect.sync(() => ({ decisions: engine.list(query) }));
        }),

        record: Effect.fn("DecisionAuditService.record")(function* (input) {
          const shell = yield* projections.getThreadShell(input.threadId).pipe(
            Effect.mapError(
              (cause) =>
                new DecisionAuditError({
                  kind: "internal",
                  detail: `Thread lookup failed: ${cause}`,
                }),
            ),
          );
          if (shell === null) {
            return yield* new DecisionAuditError({
              kind: "not_found",
              detail: "Thread not found.",
            });
          }
          const decision = yield* Effect.tryPromise({
            try: () =>
              engine.record({
                threadId: shell.id,
                projectId: shell.projectId,
                threadTitle: shell.title,
                branch: shell.branch,
                requestId: null,
                source: "recorded",
                summary: input.summary,
                entries: input.entries ?? [],
                decidedBy: input.decidedBy ?? "user",
              }),
            catch: (cause) =>
              new DecisionAuditError({
                kind: "invalid_input",
                detail: cause instanceof Error ? cause.message : String(cause),
              }),
          });
          return { decision };
        }),
      });
    }),
  );
}
