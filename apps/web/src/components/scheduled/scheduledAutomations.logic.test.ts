import {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  type ScheduledActivityEntry,
  type ScheduledTask,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildScheduledTimelineItems,
  computeGanttLoadBuckets,
  expandTaskOccurrenceMs,
  formatCompactScheduleBadge,
  formatDurationCompact,
  formatScheduledRelativeLabel,
  groupJournalItemsByDay,
  parseMinuteTickIso,
  rescheduleTaskSchedule,
  zonedDayKey,
} from "./scheduledAutomations.logic";

function makeTask(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: ScheduledTaskId.make("task-1"),
    title: "Daily PR Triage",
    prompt: "Review open pull requests",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "09:00" },
    projectId: ProjectId.make("proj-1"),
    threadId: ThreadId.make("thread-1"),
    threadMode: "fresh_session",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: "codex" as never, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    nextRunAt: "2026-12-08T14:00:00.000Z",
    lastRunAt: "2026-12-07T14:00:00.000Z",
    lastRunStatus: "succeeded",
    lastRunError: null,
    runCount: 5,
    ...overrides,
  };
}

describe("scheduledAutomations.logic", () => {
  it("formats concise schedule badges for all trigger types", () => {
    expect(formatCompactScheduleBadge({ type: "fixed_time", timeOfDay: "08:30" }, "24-hour")).toBe(
      "Daily 08:30",
    );
    expect(
      formatCompactScheduleBadge(
        { type: "fixed_time", timeOfDay: "21:15", weekdays: [1, 2, 3, 4, 5] },
        "24-hour",
      ),
    ).toBe("Weekdays 21:15");
    expect(
      formatCompactScheduleBadge({ type: "interval", everyMs: 12 * 3_600_000 }, "24-hour"),
    ).toBe("Every 12h");
    expect(formatCompactScheduleBadge({ type: "webhook", signature: null }, "24-hour")).toBe(
      "Webhook",
    );
  });

  it("projects fixed_time and interval occurrences in America/New_York and deduplicates executed runs", () => {
    const task = makeTask();
    const envId = EnvironmentId.make("local");
    const rangeStartMs = Date.parse("2026-12-07T05:00:00.000Z");
    const rangeEndMs = Date.parse("2026-12-10T05:00:00.000Z");
    const nowMs = Date.parse("2026-12-07T13:55:00.000Z");

    const projected = expandTaskOccurrenceMs(
      task,
      rangeStartMs,
      rangeEndMs,
      "America/New_York",
      nowMs,
    );
    expect(projected.map((ms) => new Date(ms).toISOString())).toEqual([
      "2026-12-07T14:00:00.000Z",
      "2026-12-08T14:00:00.000Z",
      "2026-12-09T14:00:00.000Z",
    ]);

    const activity: ScheduledActivityEntry = {
      id: "run-1",
      taskId: task.id,
      taskTitle: task.title,
      projectId: task.projectId,
      threadId: task.threadId,
      threadTitle: "Thread",
      runId: "run-1",
      startedAt: "2026-12-07T14:00:04.000Z",
      completedAt: "2026-12-07T14:04:00.000Z",
      durationMs: 236_000,
      status: "succeeded",
      triggerKind: "fixed_time",
      provider: "codex",
      model: "gpt-5",
      summary: "All PRs reviewed cleanly.",
      promptPreview: "Review open pull requests",
      error: null,
    };

    const items = buildScheduledTimelineItems({
      taskRefs: [{ environmentId: envId, task, timeZone: "America/New_York" }],
      activityEntriesByEnvironment: new Map([[envId, [activity]]]),
      rangeStartMs,
      rangeEndMs,
      fallbackTimeZone: "America/New_York",
      nowMs,
    });

    expect(items).toHaveLength(3);
    expect(items[0]?.kind).toBe("run");
    expect(items[1]?.kind).toBe("upcoming");
    expect(items[2]?.kind).toBe("upcoming");
  });

  it("computes Gantt load buckets, Journal day groups, and drag reschedules", () => {
    const taskOnce = makeTask({
      id: ScheduledTaskId.make("once-1"),
      schedule: { type: "once", runAt: "2026-12-08T14:00:00.000Z" },
    });
    const rescheduledOnce = rescheduleTaskSchedule(
      taskOnce,
      Date.parse("2026-12-09T16:30:00.000Z"),
      "America/New_York",
    );
    expect(rescheduledOnce).toEqual({
      type: "once",
      runAt: "2026-12-09T16:30:00.000Z",
    });

    const taskSingleDay = makeTask({
      schedule: { type: "fixed_time", timeOfDay: "08:30", weekdays: [1] },
    });
    const rescheduledFixed = rescheduleTaskSchedule(
      taskSingleDay,
      Date.parse("2026-12-09T15:15:00.000Z"), // Wed Dec 9 10:15 EST
      "America/New_York",
    );
    expect(rescheduledFixed).toEqual({
      type: "fixed_time",
      timeOfDay: "10:15",
      weekdays: [3],
    });

    const envId = EnvironmentId.make("local");
    const t0 = Date.parse("2026-12-07T14:00:00.000Z");
    const entries: readonly ScheduledActivityEntry[] = [
      {
        id: "r1",
        taskId: ScheduledTaskId.make("t1"),
        taskTitle: "A",
        projectId: null,
        threadId: null,
        threadTitle: null,
        runId: "r1",
        startedAt: "2026-12-07T14:00:00.000Z",
        completedAt: "2026-12-07T14:30:00.000Z",
        durationMs: 1_800_000,
        status: "succeeded",
        triggerKind: "fixed_time",
        provider: null,
        model: "gpt-5",
        summary: "Done",
        promptPreview: null,
        error: null,
      },
      {
        id: "r2",
        taskId: ScheduledTaskId.make("t2"),
        taskTitle: "B",
        projectId: null,
        threadId: null,
        threadTitle: null,
        runId: "r2",
        startedAt: "2026-12-07T14:15:00.000Z",
        completedAt: "2026-12-07T14:20:00.000Z",
        durationMs: 300_000,
        status: "failed",
        triggerKind: "interval",
        provider: null,
        model: "gpt-5",
        summary: "Boom",
        promptPreview: null,
        error: "Boom",
      },
    ];
    const items = buildScheduledTimelineItems({
      taskRefs: [],
      activityEntriesByEnvironment: new Map([[envId, entries]]),
      rangeStartMs: t0 - 3_600_000,
      rangeEndMs: t0 + 3_600_000,
      fallbackTimeZone: "America/New_York",
      nowMs: t0 + 3_600_000,
    });

    const buckets = computeGanttLoadBuckets(items, t0, t0 + 3_600_000, 2);
    expect(buckets[0]?.count).toBe(2);
    expect(buckets[0]?.failedCount).toBe(1);

    const journal = groupJournalItemsByDay(items, "America/New_York");
    expect(journal).toHaveLength(1);
    expect(journal[0]?.dayKey).toBe(zonedDayKey(t0, "America/New_York"));
    expect(journal[0]?.total).toBe(2);
    expect(journal[0]?.succeeded).toBe(1);
    expect(journal[0]?.failed).toBe(1);
    expect(formatDurationCompact(325_000)).toBe("5m 25s");
  });

  it("parses minuteTick UTC strings without timezone suffix and formats future relative times", () => {
    const utcNowMs = Date.parse("2026-12-07T23:46:00.000Z");
    expect(parseMinuteTickIso("2026-12-07T23:46")).toBe(utcNowMs);
    expect(parseMinuteTickIso("2026-12-07T23:46:00.000Z")).toBe(utcNowMs);

    expect(formatScheduledRelativeLabel("2026-12-08T00:31:00.000Z", utcNowMs)).toBe("in 45m");
    expect(formatScheduledRelativeLabel("2026-12-08T02:46:00.000Z", utcNowMs)).toBe("in 3h");
    expect(formatScheduledRelativeLabel("2026-12-09T23:46:00.000Z", utcNowMs)).toBe("in 2d");
    expect(formatScheduledRelativeLabel("2026-12-07T23:41:00.000Z", utcNowMs)).toBe("5m ago");
    expect(formatScheduledRelativeLabel(null, utcNowMs)).toBe("Not scheduled");
  });
});
