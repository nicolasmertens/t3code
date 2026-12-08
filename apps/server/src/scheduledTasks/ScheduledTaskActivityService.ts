import {
  ProjectId,
  type ScheduledActivityEntry,
  type ScheduledActivityQueryInput,
  type ScheduledActivityResult,
  type ScheduledActivityRunStatus,
  type ScheduledActivityTriggerKind,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

const DEFAULT_LIMIT = 200;
const MAX_SUMMARY_CHARS = 280;
const MAX_PROMPT_CHARS = 180;
const WEBHOOK_DEDUPE_WINDOW_MS = 90_000;

interface RunMessageRow {
  readonly message_id: string;
  readonly thread_id: string;
  readonly run_id: string | null;
  readonly msg_created_at: string;
  readonly task_id: string;
  readonly prompt_text: string | null;
  readonly run_status: string | null;
  readonly run_started_at: string | null;
  readonly requested_at: string | null;
  readonly completed_at: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly thread_project_id: string | null;
  readonly thread_title: string | null;
  readonly task_title: string | null;
  readonly task_project_id: string | null;
  readonly schedule_json: string | null;
  readonly task_last_run_at: string | null;
  readonly task_last_run_error: string | null;
  readonly has_pending_request: number;
  readonly turn_error: string | null;
}

interface AssistantTextRow {
  readonly run_id: string;
  readonly text: string | null;
}

interface WebhookDeliveryRow {
  readonly delivery_id: string;
  readonly task_id: string;
  readonly received_at: string;
  readonly outcome: string;
  readonly error: string | null;
  readonly rendered_prompt: string | null;
  readonly task_title: string | null;
  readonly task_project_id: string | null;
  readonly task_thread_id: string | null;
  readonly model_selection_json: string | null;
}

function normalizeExcerpt(raw: string | null | undefined, maxChars: number): string | null {
  if (!raw) return null;
  const plain = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return null;
  if (plain.length <= maxChars) return plain;
  return `${plain.slice(0, maxChars - 3).trimEnd()}...`;
}

function parseTriggerKind(scheduleJson: string | null): ScheduledActivityTriggerKind {
  if (!scheduleJson) return "fixed_time";
  try {
    const parsed = JSON.parse(scheduleJson) as { type?: unknown };
    if (
      parsed.type === "fixed_time" ||
      parsed.type === "interval" ||
      parsed.type === "once" ||
      parsed.type === "webhook"
    ) {
      return parsed.type;
    }
  } catch {
    // Ignore malformed JSON from legacy or deleted tasks.
  }
  return "fixed_time";
}

function parseModelFromJson(jsonText: string | null): string | null {
  if (!jsonText) return null;
  try {
    const parsed = JSON.parse(jsonText) as { model?: unknown };
    return typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : null;
  } catch {
    return null;
  }
}

function mapRunStatus(
  rawStatus: string | null,
  hasPendingRequest: boolean,
): ScheduledActivityRunStatus {
  if (hasPendingRequest) return "needs_attention";
  switch (rawStatus) {
    case "completed":
      return "succeeded";
    case "failed":
      return "failed";
    case "interrupted":
      return "interrupted";
    case "cancelled":
      return "cancelled";
    case "queued":
      return "queued";
    case "waiting":
      return "waiting";
    case "running":
    case "starting":
    case "preparing":
    default:
      return "running";
  }
}

function mapWebhookOutcomeStatus(outcome: string): ScheduledActivityRunStatus {
  switch (outcome) {
    case "accepted":
      return "succeeded";
    case "dispatch_failed":
    case "rejected_signature":
      return "failed";
    default:
      return "cancelled";
  }
}

function formatWebhookOutcomeSummary(outcome: string, error: string | null): string {
  if (error && error.trim()) {
    return normalizeExcerpt(error, MAX_SUMMARY_CHARS) ?? `Webhook (${outcome})`;
  }
  switch (outcome) {
    case "accepted":
      return "Webhook accepted and dispatched.";
    case "rejected_signature":
      return "Webhook rejected: invalid signature.";
    case "disabled":
      return "Webhook ignored while automation is paused.";
    case "rate_limited":
      return "Webhook skipped due to rate limit.";
    case "expired":
      return "Webhook skipped because delivery expired offline.";
    case "dispatch_failed":
      return "Webhook failed to dispatch to thread.";
    default:
      return `Webhook delivery (${outcome.replaceAll("_", " ")}).`;
  }
}

function safeIsoOrFallback(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  const parsed = DateTime.make(value);
  return parsed._tag === "Some" ? DateTime.formatIso(parsed.value) : fallback;
}

function safeNullableIso(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = DateTime.make(value);
  return parsed._tag === "Some" ? DateTime.formatIso(parsed.value) : null;
}

export interface ScheduledTaskActivityServiceShape {
  readonly list: (input: ScheduledActivityQueryInput) => Effect.Effect<ScheduledActivityResult>;
}

export class ScheduledTaskActivityService extends Context.Service<
  ScheduledTaskActivityService,
  ScheduledTaskActivityServiceShape
>()("t3/scheduledTasks/ScheduledTaskActivityService") {
  static readonly layer = Layer.effect(
    ScheduledTaskActivityService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const list: ScheduledTaskActivityServiceShape["list"] = Effect.fn(
        "ScheduledTaskActivityService.list",
      )(function* (input) {
        const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), 500);
        const fromIso = safeNullableIso(input.from ?? null);
        const toIso = safeNullableIso(input.to ?? null);
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

        const runRows = yield* sql<RunMessageRow>`
          SELECT
            m.message_id AS message_id,
            m.thread_id AS thread_id,
            m.run_id AS run_id,
            m.created_at AS msg_created_at,
            json_extract(m.payload_json, '$.scheduledTaskId') AS task_id,
            json_extract(m.payload_json, '$.text') AS prompt_text,
            r.status AS run_status,
            json_extract(r.payload_json, '$.startedAt') AS run_started_at,
            r.requested_at AS requested_at,
            r.completed_at AS completed_at,
            r.provider AS provider,
            json_extract(r.payload_json, '$.modelSelection.model') AS model,
            t.project_id AS thread_project_id,
            t.title AS thread_title,
            st.title AS task_title,
            st.project_id AS task_project_id,
            st.schedule_json AS schedule_json,
            st.last_run_at AS task_last_run_at,
            st.last_run_error AS task_last_run_error,
            EXISTS (
              SELECT 1
              FROM orchestration_v2_projection_runtime_requests rq
              WHERE rq.thread_id = m.thread_id AND rq.status = 'pending'
            ) AS has_pending_request,
            (
              SELECT json_extract(ti.payload_json, '$.failure.message')
              FROM orchestration_v2_projection_turn_items ti
              WHERE ti.run_id = m.run_id
                AND ti.type = 'error'
                AND ti.status = 'failed'
              ORDER BY ti.ordinal DESC
              LIMIT 1
            ) AS turn_error
          FROM orchestration_v2_projection_messages m
          LEFT JOIN orchestration_v2_projection_runs r
            ON r.thread_id = m.thread_id AND r.run_id = m.run_id
          LEFT JOIN orchestration_v2_projection_threads t
            ON t.thread_id = m.thread_id
          LEFT JOIN scheduled_tasks st
            ON st.task_id = json_extract(m.payload_json, '$.scheduledTaskId')
          WHERE m.role = 'user'
            AND json_extract(m.payload_json, '$.scheduledTaskId') IS NOT NULL
            AND (${fromIso} IS NULL OR COALESCE(json_extract(r.payload_json, '$.startedAt'), r.requested_at, m.created_at) >= ${fromIso})
            AND (${toIso} IS NULL OR COALESCE(json_extract(r.payload_json, '$.startedAt'), r.requested_at, m.created_at) <= ${toIso})
          ORDER BY COALESCE(json_extract(r.payload_json, '$.startedAt'), r.requested_at, m.created_at) DESC
          LIMIT ${limit}
        `.pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("scheduled activity run query failed", { cause }),
          ),
          Effect.orElseSucceed((): ReadonlyArray<RunMessageRow> => []),
        );

        const runIds = runRows
          .map((row) => row.run_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0);

        const assistantTextByRunId = new Map<string, string>();
        if (runIds.length > 0) {
          const assistantRows = yield* sql<AssistantTextRow>`
            SELECT
              run_id AS run_id,
              json_extract(payload_json, '$.text') AS text
            FROM orchestration_v2_projection_messages
            WHERE role = 'assistant'
              AND ${sql.in("run_id", runIds)}
            ORDER BY created_at DESC, message_id DESC
          `.pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("scheduled activity assistant query failed", { cause }),
            ),
            Effect.orElseSucceed((): ReadonlyArray<AssistantTextRow> => []),
          );

          for (const row of assistantRows) {
            if (!assistantTextByRunId.has(row.run_id)) {
              const excerpt = normalizeExcerpt(row.text, MAX_SUMMARY_CHARS);
              if (excerpt) assistantTextByRunId.set(row.run_id, excerpt);
            }
          }
        }

        const webhookRows = yield* sql<WebhookDeliveryRow>`
          SELECT
            d.delivery_id AS delivery_id,
            d.task_id AS task_id,
            d.received_at AS received_at,
            d.outcome AS outcome,
            d.error AS error,
            d.rendered_prompt AS rendered_prompt,
            st.title AS task_title,
            st.project_id AS task_project_id,
            st.thread_id AS task_thread_id,
            st.model_selection_json AS model_selection_json
          FROM scheduled_task_webhook_deliveries d
          LEFT JOIN scheduled_tasks st ON st.task_id = d.task_id
          WHERE (${fromIso} IS NULL OR d.received_at >= ${fromIso})
            AND (${toIso} IS NULL OR d.received_at <= ${toIso})
          ORDER BY d.received_at DESC
          LIMIT ${Math.min(limit, 100)}
        `.pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("scheduled activity webhook query failed", { cause }),
          ),
          Effect.orElseSucceed((): ReadonlyArray<WebhookDeliveryRow> => []),
        );

        const runTimestampsByTaskId = new Map<string, number[]>();
        const entries: ScheduledActivityEntry[] = [];

        for (const row of runRows) {
          const rawTaskId = row.task_id?.trim();
          if (!rawTaskId) continue;
          const startedAt = safeIsoOrFallback(
            row.run_started_at ?? row.requested_at ?? row.msg_created_at,
            row.msg_created_at,
          );
          const completedAt = safeNullableIso(row.completed_at);
          const startedMs = Date.parse(startedAt);
          const completedMs = completedAt ? Date.parse(completedAt) : Number.NaN;
          const durationMs =
            Number.isFinite(startedMs) && Number.isFinite(completedMs) && completedMs >= startedMs
              ? completedMs - startedMs
              : null;

          if (Number.isFinite(startedMs)) {
            const listForTask = runTimestampsByTaskId.get(rawTaskId);
            if (listForTask) listForTask.push(startedMs);
            else runTimestampsByTaskId.set(rawTaskId, [startedMs]);
          }

          const rawProjectId = row.task_project_id ?? row.thread_project_id;
          const status = mapRunStatus(row.run_status, row.has_pending_request === 1);
          const error =
            row.turn_error ??
            (status === "failed" && row.task_last_run_error ? row.task_last_run_error : null);
          const summary =
            (row.run_id ? assistantTextByRunId.get(row.run_id) : undefined) ??
            (error ? normalizeExcerpt(error, MAX_SUMMARY_CHARS) : null);

          entries.push({
            id: row.run_id ?? row.message_id,
            taskId: ScheduledTaskId.make(rawTaskId),
            taskTitle: row.task_title ?? row.thread_title ?? "Scheduled automation",
            projectId: rawProjectId ? ProjectId.make(rawProjectId) : null,
            threadId: row.thread_id ? ThreadId.make(row.thread_id) : null,
            threadTitle: row.thread_title ?? null,
            runId: row.run_id ?? null,
            startedAt,
            completedAt,
            durationMs,
            status,
            triggerKind: parseTriggerKind(row.schedule_json),
            provider: row.provider ?? null,
            model: row.model ?? null,
            summary,
            promptPreview: normalizeExcerpt(row.prompt_text, MAX_PROMPT_CHARS),
            error,
          });
        }

        for (const wh of webhookRows) {
          const receivedAt = safeNullableIso(wh.received_at);
          if (!receivedAt) continue;
          const receivedMs = Date.parse(receivedAt);
          if (wh.outcome === "accepted") {
            const taskRunTimes = runTimestampsByTaskId.get(wh.task_id) ?? [];
            const alreadyRepresented = taskRunTimes.some(
              (runMs) => Math.abs(runMs - receivedMs) <= WEBHOOK_DEDUPE_WINDOW_MS,
            );
            if (alreadyRepresented) continue;
          }
          const status = mapWebhookOutcomeStatus(wh.outcome);
          entries.push({
            id: wh.delivery_id,
            taskId: ScheduledTaskId.make(wh.task_id),
            taskTitle: wh.task_title ?? "Webhook automation",
            projectId: wh.task_project_id ? ProjectId.make(wh.task_project_id) : null,
            threadId: wh.task_thread_id ? ThreadId.make(wh.task_thread_id) : null,
            threadTitle: null,
            runId: null,
            startedAt: receivedAt,
            completedAt: receivedAt,
            durationMs: 0,
            status,
            triggerKind: "webhook",
            provider: null,
            model: parseModelFromJson(wh.model_selection_json),
            summary: formatWebhookOutcomeSummary(wh.outcome, wh.error),
            promptPreview: normalizeExcerpt(wh.rendered_prompt, MAX_PROMPT_CHARS),
            error: wh.error ?? null,
          });
        }

        entries.sort((left, right) => {
          const leftMs = Date.parse(left.startedAt);
          const rightMs = Date.parse(right.startedAt);
          return rightMs - leftMs || right.id.localeCompare(left.id);
        });

        return {
          entries: entries.slice(0, limit),
          timeZone,
        };
      });

      return { list } satisfies ScheduledTaskActivityServiceShape;
    }),
  );
}
