import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScheduledTask } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { useConnectedEnvironmentIds } from "./environments";
import { environmentAtomList, environmentIdsKey } from "./environmentAtomList";
import { serverEnvironment } from "./server";

const connectedScheduledTasksListAtom = environmentAtomList(
  "web-connected-scheduled-tasks-list",
  (environmentId) => serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

export interface EnvironmentScheduledTasksEntry {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
}

export function useConnectedScheduledTasks(environmentIds?: readonly EnvironmentId[]): {
  readonly entries: readonly EnvironmentScheduledTasksEntry[];
  readonly tasksByEnvironment: ReadonlyMap<EnvironmentId, readonly ScheduledTask[]>;
  readonly timeZoneByEnvironment: ReadonlyMap<EnvironmentId, string | undefined>;
  readonly isLoading: boolean;
} {
  const connectedIds = useConnectedEnvironmentIds();
  const targetIds = environmentIds ?? connectedIds;
  const queries = useAtomValue(connectedScheduledTasksListAtom(environmentIdsKey(targetIds)));

  const tasksByEnvironment = new Map<EnvironmentId, readonly ScheduledTask[]>();
  const timeZoneByEnvironment = new Map<EnvironmentId, string | undefined>();
  const entries: EnvironmentScheduledTasksEntry[] = [];
  let isLoading = false;

  for (let index = 0; index < targetIds.length; index += 1) {
    const environmentId = targetIds[index]!;
    const query = queries[index];
    if (!query) continue;
    if (query._tag === "Initial") {
      isLoading = true;
      continue;
    }
    const data = AsyncResult.getOrElse(query, () => null);
    if (!data) continue;
    tasksByEnvironment.set(environmentId, data.tasks);
    timeZoneByEnvironment.set(environmentId, data.timeZone);
    for (const task of data.tasks) {
      entries.push({ environmentId, task, timeZone: data.timeZone });
    }
  }

  return { entries, tasksByEnvironment, timeZoneByEnvironment, isLoading };
}
