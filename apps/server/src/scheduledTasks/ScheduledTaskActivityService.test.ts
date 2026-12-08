import { assert, it } from "@effect/vitest";
import { ScheduledTaskId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ScheduledTaskActivityService from "./ScheduledTaskActivityService.ts";

const testLayer = ScheduledTaskActivityService.ScheduledTaskActivityService.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it.effect("returns empty activity when no scheduled runs exist", () =>
  Effect.gen(function* () {
    const service = yield* ScheduledTaskActivityService.ScheduledTaskActivityService;
    const result = yield* service.list({});
    assert.deepEqual(result.entries, []);
    assert.isTrue(result.timeZone.length > 0);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("joins scheduled run messages, durations, assistant summaries, and webhook events", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const service = yield* ScheduledTaskActivityService.ScheduledTaskActivityService;

    yield* sql`
      INSERT INTO scheduled_tasks ${sql.insert({
        task_id: "scheduled-task:daily-review",
        title: "Daily PR Review",
        prompt: "Review open PRs",
        enabled: 1,
        schedule_json: '{"type":"fixed_time","timeOfDay":"09:00"}',
        project_id: "project:core",
        thread_id: "thread:daily-review",
        workspace_strategy_json: '{"type":"root"}',
        model_selection_json: '{"instanceId":"codex","model":"gpt-5"}',
        runtime_mode: "full-access",
        interaction_mode: "default",
        created_by: "user",
        creation_source: "web",
        created_at: "2026-12-01T08:00:00.000Z",
        updated_at: "2026-12-07T14:00:00.000Z",
        next_run_at: "2026-12-08T14:00:00.000Z",
        last_run_at: "2026-12-07T14:00:00.000Z",
        last_run_status: "succeeded",
        last_run_error: null,
        run_count: 2,
      })}
    `;

    yield* sql`
      INSERT INTO orchestration_v2_projection_threads ${sql.insert({
        thread_id: "thread:daily-review",
        project_id: "project:core",
        title: "Daily PR Review Thread",
        default_provider: "codex",
        runtime_mode: "full-access",
        interaction_mode: "default",
        active_provider_thread_id: null,
        created_at: "2026-12-01T08:00:00.000Z",
        updated_at: "2026-12-07T14:05:00.000Z",
        archived_at: null,
        deleted_at: null,
        payload_json: "{}",
      })}
    `;

    yield* sql`
      INSERT INTO orchestration_v2_projection_runs ${sql.insert({
        run_id: "run:1",
        thread_id: "thread:daily-review",
        ordinal: 1,
        provider: "codex",
        provider_thread_id: null,
        status: "completed",
        requested_at: "2026-12-07T14:00:00.000Z",
        completed_at: "2026-12-07T14:05:30.000Z",
        payload_json: JSON.stringify({
          startedAt: "2026-12-07T14:00:05.000Z",
          modelSelection: { instanceId: "codex", model: "gpt-5" },
        }),
      })}
    `;

    yield* sql`
      INSERT INTO orchestration_v2_projection_messages ${sql.insert({
        message_id: "msg:user:1",
        thread_id: "thread:daily-review",
        run_id: "run:1",
        node_id: "node:1",
        role: "user",
        streaming: 0,
        created_at: "2026-12-07T14:00:00.000Z",
        updated_at: "2026-12-07T14:00:00.000Z",
        payload_json: JSON.stringify({
          scheduledTaskId: "scheduled-task:daily-review",
          text: "## Check PRs\nReview open pull requests cleanly.",
        }),
      })}
    `;

    yield* sql`
      INSERT INTO orchestration_v2_projection_messages ${sql.insert({
        message_id: "msg:assistant:1",
        thread_id: "thread:daily-review",
        run_id: "run:1",
        node_id: "node:1",
        role: "assistant",
        streaming: 0,
        created_at: "2026-12-07T14:05:29.000Z",
        updated_at: "2026-12-07T14:05:29.000Z",
        payload_json: JSON.stringify({
          text: "**All checks green**: reviewed 3 PRs and posted 2 comments.",
        }),
      })}
    `;

    yield* sql`
      INSERT INTO orchestration_v2_projection_messages ${sql.insert({
        message_id: "msg:user:deleted-task",
        thread_id: "thread:daily-review",
        run_id: null,
        node_id: null,
        role: "user",
        streaming: 0,
        created_at: "2026-12-06T14:00:00.000Z",
        updated_at: "2026-12-06T14:00:00.000Z",
        payload_json: JSON.stringify({
          scheduledTaskId: "scheduled-task:removed",
          text: "Legacy run prompt",
        }),
      })}
    `;

    yield* sql`
      INSERT INTO scheduled_task_webhook_deliveries ${sql.insert({
        delivery_id: "delivery:wh-1",
        task_id: "scheduled-task:daily-review",
        received_at: "2026-12-07T16:00:00.000Z",
        method: "POST",
        query: "",
        headers_json: "{}",
        body: "{}",
        body_bytes: 2,
        body_truncated: 0,
        outcome: "rejected_signature",
        signature_verified: 0,
        missing_fields_json: "[]",
        rendered_prompt: null,
        error: "Signature mismatch",
      })}
    `;

    const result = yield* service.list({
      from: "2026-12-06T00:00:00.000Z",
      to: "2026-12-07T23:59:59.000Z",
    });

    assert.equal(result.entries.length, 3);
    assert.equal(result.entries[0]!.id, "delivery:wh-1");
    assert.equal(result.entries[0]!.status, "failed");
    assert.equal(result.entries[0]!.triggerKind, "webhook");
    assert.equal(result.entries[0]!.summary, "Signature mismatch");

    const runEntry = result.entries[1]!;
    assert.equal(runEntry.id, "run:1");
    assert.equal(runEntry.taskId, ScheduledTaskId.make("scheduled-task:daily-review"));
    assert.equal(runEntry.taskTitle, "Daily PR Review");
    assert.equal(runEntry.status, "succeeded");
    assert.equal(runEntry.model, "gpt-5");
    assert.equal(runEntry.durationMs, 325_000);
    assert.equal(runEntry.summary, "All checks green: reviewed 3 PRs and posted 2 comments.");
    assert.equal(runEntry.promptPreview, "Check PRs Review open pull requests cleanly.");

    const deletedTaskEntry = result.entries[2]!;
    assert.equal(deletedTaskEntry.taskTitle, "Daily PR Review Thread");
  }).pipe(Effect.provide(testLayer)),
);
