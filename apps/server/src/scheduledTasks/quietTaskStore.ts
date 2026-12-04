// @effect-diagnostics nodeBuiltinImport:off - atomic JSON sidecar alongside SQLite avoids upstream migration collisions.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { ScheduledTask, ScheduledTaskId, ThreadId } from "@t3tools/contracts";

export async function hasActiveConditionWatch(
  stateDir: string | null,
  threadId: ThreadId,
): Promise<boolean> {
  if (stateDir === null) return false;
  try {
    const raw = JSON.parse(
      await NodeFSP.readFile(NodePath.join(stateDir, "condition-watches.json"), "utf8"),
    ) as {
      readonly version?: number;
      readonly watches?: Record<string, { readonly status?: string }>;
    };
    return raw.version === 1 && raw.watches?.[threadId]?.status === "active";
  } catch {
    return false;
  }
}

export interface QuietTaskSettings {
  readonly quiet: boolean;
  readonly precheckCommand: string | null;
  readonly wakeOnCompletion: boolean;
}

interface QuietTaskStoreFile {
  readonly version: 1;
  readonly tasks: Record<string, QuietTaskSettings>;
}

const DEFAULT_SETTINGS: QuietTaskSettings = {
  quiet: false,
  precheckCommand: null,
  wakeOnCompletion: false,
};

function normalizeSettings(input: {
  readonly quiet?: boolean | undefined;
  readonly precheckCommand?: string | null | undefined;
  readonly wakeOnCompletion?: boolean | undefined;
}): QuietTaskSettings {
  const precheckCommand =
    typeof input.precheckCommand === "string" && input.precheckCommand.trim().length > 0
      ? input.precheckCommand.trim()
      : null;
  return {
    quiet: input.quiet === true,
    precheckCommand,
    wakeOnCompletion: input.wakeOnCompletion === true,
  };
}

function isDefaultSettings(settings: QuietTaskSettings): boolean {
  return !settings.quiet && settings.precheckCommand === null && !settings.wakeOnCompletion;
}

export class QuietTaskStore {
  private readonly entries = new Map<string, QuietTaskSettings>();
  private writeChain: Promise<void> = Promise.resolve();
  private readonly filePath: string | null;

  private constructor(filePath: string | null, initial?: Record<string, QuietTaskSettings>) {
    this.filePath = filePath;
    if (initial) {
      for (const [taskId, raw] of Object.entries(initial)) {
        const normalized = normalizeSettings(raw);
        if (!isDefaultSettings(normalized)) {
          this.entries.set(taskId, normalized);
        }
      }
    }
  }

  static async open(stateDir: string | null): Promise<QuietTaskStore> {
    if (stateDir === null) return new QuietTaskStore(null);
    const filePath = NodePath.join(stateDir, "browne-scheduled-task-quiet.json");
    try {
      const raw = JSON.parse(await NodeFSP.readFile(filePath, "utf8")) as QuietTaskStoreFile;
      if (raw.version === 1 && raw.tasks && typeof raw.tasks === "object") {
        return new QuietTaskStore(filePath, raw.tasks);
      }
    } catch {
      // Missing or invalid sidecar starts empty.
    }
    return new QuietTaskStore(filePath);
  }

  get(taskId: ScheduledTaskId): QuietTaskSettings {
    return this.entries.get(taskId) ?? DEFAULT_SETTINGS;
  }

  apply(task: ScheduledTask): ScheduledTask {
    const settings = this.entries.get(task.id);
    if (settings === undefined) return task;
    return {
      ...task,
      ...(settings.quiet ? { quiet: true } : {}),
      ...(settings.precheckCommand !== null ? { precheckCommand: settings.precheckCommand } : {}),
      ...(settings.wakeOnCompletion ? { wakeOnCompletion: true } : {}),
    };
  }

  set(
    taskId: ScheduledTaskId,
    input: {
      readonly quiet?: boolean | undefined;
      readonly precheckCommand?: string | null | undefined;
      readonly wakeOnCompletion?: boolean | undefined;
    },
  ): Promise<void> {
    const normalized = normalizeSettings(input);
    const had = this.entries.has(taskId);
    if (isDefaultSettings(normalized)) {
      if (!had) return Promise.resolve();
      this.entries.delete(taskId);
    } else {
      this.entries.set(taskId, normalized);
    }
    return this.persist();
  }

  delete(taskId: ScheduledTaskId): Promise<void> {
    if (!this.entries.delete(taskId)) return Promise.resolve();
    return this.persist();
  }

  deleteMany(taskIds: ReadonlyArray<ScheduledTaskId>): Promise<void> {
    let changed = false;
    for (const id of taskIds) {
      if (this.entries.delete(id)) changed = true;
    }
    return changed ? this.persist() : Promise.resolve();
  }

  private persist(): Promise<void> {
    if (this.filePath === null) return Promise.resolve();
    const targetPath = this.filePath;
    const payload: QuietTaskStoreFile = {
      version: 1,
      tasks: Object.fromEntries(this.entries),
    };
    const serialized = `${JSON.stringify(payload, null, 2)}\n`;
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        await NodeFSP.mkdir(NodePath.dirname(targetPath), { recursive: true });
        const tmp = `${targetPath}.${process.pid}.tmp`;
        await NodeFSP.writeFile(tmp, serialized, "utf8");
        await NodeFSP.rename(tmp, targetPath);
      });
    return this.writeChain;
  }
}
