import {
  type DecisionAnswerEntry,
  type DecisionRecord,
  type HumanTask,
  OrchestratorMcpFailure,
  type TouchCollision,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as DecisionAuditService from "../../../browne/DecisionAuditService.ts";
import * as HumanTasksService from "../../../browne/HumanTasksService.ts";
import * as ThreadTouchesService from "../../../browne/ThreadTouchesService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, resolveThreadId } from "../../threadAccess.ts";
import { CoordinationToolkit } from "./tools.ts";

function invalidRequest(message: string): OrchestratorMcpFailure {
  return new OrchestratorMcpFailure({ code: "invalid_request", message });
}

function mapServiceFailure(
  error:
    | ThreadTouchesService.ThreadTouchesError
    | HumanTasksService.HumanTasksError
    | DecisionAuditService.DecisionAuditError,
): OrchestratorMcpFailure {
  if (error.kind === "not_found") {
    return new OrchestratorMcpFailure({ code: "thread_not_found", message: error.detail });
  }
  if (error.kind === "invalid_input") {
    return invalidRequest(error.detail);
  }
  return new OrchestratorMcpFailure({ code: "orchestration_error", message: error.detail });
}

function withCollisionLinks(
  scope: McpInvocationContext.McpInvocationScope,
  collisions: ReadonlyArray<TouchCollision>,
) {
  return collisions.map((collision) => ({
    ...collision,
    link: McpInvocationContext.threadLinkFor(
      scope,
      collision.otherThreadId,
      collision.otherThreadTitle,
    ),
  }));
}

function withTaskLink(scope: McpInvocationContext.McpInvocationScope, task: HumanTask) {
  return task.threadId === null
    ? { ...task }
    : {
        ...task,
        link: McpInvocationContext.threadLinkFor(
          scope,
          task.threadId,
          task.threadTitle ?? undefined,
        ),
      };
}

function withDecisionLink(
  scope: McpInvocationContext.McpInvocationScope,
  decision: DecisionRecord,
) {
  return {
    ...decision,
    link: McpInvocationContext.threadLinkFor(scope, decision.threadId, decision.threadTitle),
  };
}

export const layer = McpToolAccess.toLayer(CoordinationToolkit, {
  t3_thread_touches: McpToolAccess.either(
    (input) => input.action === "check" || input.action === "list",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const caller = yield* readCaller();
        const touches = yield* ThreadTouchesService.ThreadTouchesService;

        if (input.action === "list") {
          const snap = yield* touches
            .snapshot({
              ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
              ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
            })
            .pipe(Effect.mapError(mapServiceFailure));
          const collisionsByThreadId: Record<string, ReturnType<typeof withCollisionLinks>> = {};
          for (const [id, list] of Object.entries(snap.collisionsByThreadId)) {
            collisionsByThreadId[id] = withCollisionLinks(caller.scope, list);
          }
          return { claims: snap.claims, collisionsByThreadId };
        }

        const threadId = input.threadId ?? caller.caller?.id;
        const result = yield* touches
          .check({
            threadId,
            projectId: input.projectId ?? caller.caller?.projectId,
            touches: input.touches,
          })
          .pipe(Effect.mapError(mapServiceFailure));
        return { collisions: withCollisionLinks(caller.scope, result.collisions) };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) => [input.threadId],
      (input) =>
        Effect.gen(function* () {
          const caller = yield* readCaller();
          const threadId = yield* resolveThreadId(caller, input.threadId);
          const touches = yield* ThreadTouchesService.ThreadTouchesService;

          if (input.action === "release") {
            return yield* touches.release({ threadId }).pipe(Effect.mapError(mapServiceFailure));
          }

          if (!input.touches || input.touches.length === 0) {
            return yield* invalidRequest("`touches` requires at least one path, glob, or PR.");
          }
          const result = yield* touches
            .claim({
              threadId,
              touches: input.touches,
              note: input.note,
            })
            .pipe(Effect.mapError(mapServiceFailure));
          return {
            claim: result.claim,
            collisions: withCollisionLinks(caller.scope, result.collisions),
          };
        }),
    ),
  ),

  t3_human_task: McpToolAccess.either(
    (input) => input.action === "list",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const caller = yield* readCaller();
        const tasks = yield* HumanTasksService.HumanTasksService;
        const result = yield* tasks.list({
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
        });
        return { tasks: result.tasks.map((task) => withTaskLink(caller.scope, task)) };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) => [input.threadId],
      (input) =>
        Effect.gen(function* () {
          const caller = yield* readCaller();
          const tasks = yield* HumanTasksService.HumanTasksService;

          if (input.action === "create") {
            if (!input.title) {
              return yield* invalidRequest("Creating a human task requires `title`.");
            }
            const threadId = input.threadId ?? caller.caller?.id;
            const result = yield* tasks
              .create(
                {
                  title: input.title,
                  ...(input.details !== undefined ? { details: input.details } : {}),
                  ...(input.actionUrl !== undefined ? { actionUrl: input.actionUrl } : {}),
                  ...(threadId !== undefined ? { threadId } : {}),
                  ...(caller.caller?.projectId !== undefined
                    ? { projectId: caller.caller.projectId }
                    : {}),
                  ...(input.markThreadWaiting !== undefined
                    ? { markThreadWaiting: input.markThreadWaiting }
                    : {}),
                },
                { createdBy: "agent" },
              )
              .pipe(Effect.mapError(mapServiceFailure));
            return { task: withTaskLink(caller.scope, result.task) };
          }

          if (!input.taskId) {
            return yield* invalidRequest(`Action "${input.action}" requires \`taskId\`.`);
          }
          if (input.action === "complete") {
            // Agents completing a task themselves default wakeThread to false to avoid a self-wake loop.
            const result = yield* tasks
              .complete({
                taskId: input.taskId,
                ...(input.note !== undefined ? { note: input.note } : {}),
                wakeThread: false,
              })
              .pipe(Effect.mapError(mapServiceFailure));
            return { task: withTaskLink(caller.scope, result.task) };
          }

          const result = yield* tasks
            .dismiss({ taskId: input.taskId })
            .pipe(Effect.mapError(mapServiceFailure));
          return { task: withTaskLink(caller.scope, result.task) };
        }),
    ),
  ),

  t3_decisions: McpToolAccess.either(
    (input) => input.action === "list",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const caller = yield* readCaller();
        const decisions = yield* DecisionAuditService.DecisionAuditService;
        const result = yield* decisions.list({
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
          ...(input.since !== undefined ? { since: input.since } : {}),
          ...(input.query !== undefined ? { q: input.query } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        });
        return {
          decisions: result.decisions.map((decision) => withDecisionLink(caller.scope, decision)),
        };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) => [input.threadId],
      (input) =>
        Effect.gen(function* () {
          const caller = yield* readCaller();
          const threadId = yield* resolveThreadId(caller, input.threadId);
          const decisions = yield* DecisionAuditService.DecisionAuditService;

          const answerText = input.answer?.trim();
          const questionText = input.question?.trim();
          const summary =
            input.summary?.trim() ||
            (answerText ? `${questionText || "Decision"}: ${answerText}`.slice(0, 400) : "");
          if (!summary) {
            return yield* invalidRequest("Recording a decision requires `summary` or `answer`.");
          }

          const entries: DecisionAnswerEntry[] =
            questionText || answerText
              ? [
                  {
                    questionId: "decision",
                    header: (questionText || summary).slice(0, 80),
                    question: questionText || summary,
                    options: [...(input.options ?? [])],
                    recommended: input.recommended ?? null,
                    answer: answerText || summary,
                  },
                ]
              : [];

          const result = yield* decisions
            .record({
              threadId,
              summary,
              entries,
              ...(input.decidedBy !== undefined ? { decidedBy: input.decidedBy } : {}),
            })
            .pipe(Effect.mapError(mapServiceFailure));
          return { decision: withDecisionLink(caller.scope, result.decision) };
        }),
    ),
  ),
});
