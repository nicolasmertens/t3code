// @effect-diagnostics globalDate:off - plain async engine; the service supplies the clock.
import {
  HumanTaskId,
  type HumanTask,
  type HumanTaskStatus,
  type HumanTaskWakeStatus,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";

const MAX_CLOSED_RETENTION = 200;

export interface HumanTasksStoreFile {
  readonly version: 1;
  readonly tasks: Record<string, HumanTask>;
}

export interface HumanTasksDeps {
  readonly persist: (file: HumanTasksStoreFile) => Promise<void>;
  readonly now: () => number;
  readonly newId: () => HumanTaskId;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function validateHumanTaskActionUrl(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("actionUrl must be an http or https URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("actionUrl must be an http or https URL.");
  }
  return parsed.toString();
}

export class HumanTasksEngine {
  private readonly tasks = new Map<string, HumanTask>();
  private readonly deps: HumanTasksDeps;

  constructor(deps: HumanTasksDeps, initial?: HumanTasksStoreFile | null) {
    this.deps = deps;
    for (const task of Object.values(initial?.tasks ?? {})) {
      this.tasks.set(task.id, task);
    }
  }

  private pruneClosed(): void {
    const closed = [...this.tasks.values()]
      .filter((task) => task.status !== "open")
      .toSorted((left, right) =>
        (right.completedAt ?? right.createdAt).localeCompare(left.completedAt ?? left.createdAt),
      );
    for (const oldTask of closed.slice(MAX_CLOSED_RETENTION)) {
      this.tasks.delete(oldTask.id);
    }
  }

  private async save(): Promise<void> {
    this.pruneClosed();
    const tasks: Record<string, HumanTask> = {};
    for (const [id, task] of this.tasks.entries()) {
      tasks[id] = task;
    }
    await this.deps.persist({ version: 1, tasks });
  }

  get(taskId: HumanTaskId): HumanTask | null {
    return this.tasks.get(taskId) ?? null;
  }

  list(filter?: {
    readonly status?: HumanTaskStatus | "all" | undefined;
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
  }): ReadonlyArray<HumanTask> {
    const status = filter?.status ?? "open";
    return [...this.tasks.values()]
      .filter((task) => {
        if (status !== "all" && task.status !== status) return false;
        if (filter?.threadId !== undefined && task.threadId !== filter.threadId) return false;
        if (filter?.projectId !== undefined && task.projectId !== filter.projectId) return false;
        return true;
      })
      .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async create(input: {
    readonly title: string;
    readonly details?: string | null | undefined;
    readonly actionUrl?: string | null | undefined;
    readonly threadId?: ThreadId | null | undefined;
    readonly threadTitle?: string | null | undefined;
    readonly projectId?: ProjectId | null | undefined;
    readonly createdBy: "agent" | "user";
  }): Promise<HumanTask> {
    const title = input.title.trim();
    if (title.length === 0) {
      throw new Error("Task title is required.");
    }
    const details = input.details?.trim() || null;
    const actionUrl = validateHumanTaskActionUrl(input.actionUrl);
    const task: HumanTask = {
      id: this.deps.newId(),
      title: title.slice(0, 200) as HumanTask["title"],
      details: details ? details.slice(0, 4000) : null,
      actionUrl,
      threadId: input.threadId ?? null,
      threadTitle: input.threadTitle ?? null,
      projectId: input.projectId ?? null,
      createdBy: input.createdBy,
      status: "open",
      createdAt: iso(this.deps.now()),
      completedAt: null,
      completionNote: null,
      wakeStatus: null,
      wakeError: null,
    };
    this.tasks.set(task.id, task);
    await this.save();
    return task;
  }

  async complete(input: {
    readonly taskId: HumanTaskId;
    readonly note?: string | null | undefined;
    readonly wakeStatus?: HumanTaskWakeStatus | null | undefined;
    readonly wakeError?: string | null | undefined;
  }): Promise<HumanTask> {
    const existing = this.tasks.get(input.taskId);
    if (!existing) {
      throw new Error("Human task not found.");
    }
    const note = input.note?.trim() || null;
    const updated: HumanTask = {
      ...existing,
      status: "completed",
      completedAt: iso(this.deps.now()),
      completionNote: note ? note.slice(0, 2000) : null,
      wakeStatus: input.wakeStatus ?? null,
      wakeError: input.wakeError ?? null,
    };
    this.tasks.set(updated.id, updated);
    await this.save();
    return updated;
  }

  async setWakeResult(
    taskId: HumanTaskId,
    result: {
      readonly wakeStatus: HumanTaskWakeStatus;
      readonly wakeError: string | null;
    },
  ): Promise<HumanTask> {
    const existing = this.tasks.get(taskId);
    if (!existing) {
      throw new Error("Human task not found.");
    }
    const updated: HumanTask = {
      ...existing,
      wakeStatus: result.wakeStatus,
      wakeError: result.wakeError,
    };
    this.tasks.set(updated.id, updated);
    await this.save();
    return updated;
  }

  async reopen(taskId: HumanTaskId): Promise<HumanTask> {
    const existing = this.tasks.get(taskId);
    if (!existing) {
      throw new Error("Human task not found.");
    }
    const updated: HumanTask = {
      ...existing,
      status: "open",
      completedAt: null,
      completionNote: null,
      wakeStatus: null,
      wakeError: null,
    };
    this.tasks.set(updated.id, updated);
    await this.save();
    return updated;
  }

  async dismiss(taskId: HumanTaskId): Promise<HumanTask> {
    const existing = this.tasks.get(taskId);
    if (!existing) {
      throw new Error("Human task not found.");
    }
    const updated: HumanTask = {
      ...existing,
      status: "dismissed",
      completedAt: iso(this.deps.now()),
      wakeStatus: null,
      wakeError: null,
    };
    this.tasks.set(updated.id, updated);
    await this.save();
    return updated;
  }
}
