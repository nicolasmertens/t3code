import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type {
  DecisionListQuery,
  DecisionListResult,
  DecisionRecord,
  DecisionRecordInput,
  EnvironmentId,
  HumanTask,
  HumanTaskCompleteInput,
  HumanTaskCreateInput,
  HumanTaskIdInput,
  HumanTaskListQuery,
  HumanTaskListResult,
  ThreadTouchClaim,
  ThreadTouchesListQuery,
  ThreadTouchesSnapshotResult,
  ThreadTouchReleaseInput,
  TouchCollision,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentAtomList, environmentIdsKey } from "./environmentAtomList";
import { useConnectedEnvironmentIds } from "./environments";

const COORDINATION_TIMEOUT_MS = 15_000;

export type TouchesQueryState = ThreadTouchesSnapshotResult | null;
export type HumanTasksQueryState = HumanTaskListResult | null;
export type DecisionsQueryState = DecisionListResult | null;

export const browneCoordinationEnvironment = {
  listTouches: createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
    label: "browne-coordination:list-touches",
    staleTimeMs: 10_000,
    idleTtlMs: 60_000,
    execute: (input: ThreadTouchesListQuery) =>
      executeConnectedEnvironmentHttpRequest({
        group: "browneCoordination",
        method: "GET",
        url: (urls) => urls.listTouches({ query: input }),
        timeoutMs: COORDINATION_TIMEOUT_MS,
        request: ({ client, headers }) => client.listTouches({ headers, query: input }),
      }).pipe(
        Effect.map((data): TouchesQueryState => data),
        Effect.orElseSucceed((): TouchesQueryState => null),
      ),
  }),

  releaseTouches: createEnvironmentCommand(connectionAtomRuntime, {
    label: "browne-coordination:release-touches",
    execute: (input: ThreadTouchReleaseInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "browneCoordination",
        method: "POST",
        url: (urls) => urls.releaseTouches(),
        timeoutMs: COORDINATION_TIMEOUT_MS,
        request: ({ client, headers }) => client.releaseTouches({ headers, payload: input }),
      }),
  }),

  listTasks: createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
    label: "browne-coordination:list-tasks",
    staleTimeMs: 10_000,
    idleTtlMs: 60_000,
    execute: (input: HumanTaskListQuery) =>
      executeConnectedEnvironmentHttpRequest({
        group: "browneCoordination",
        method: "GET",
        url: (urls) => urls.listTasks({ query: input }),
        timeoutMs: COORDINATION_TIMEOUT_MS,
        request: ({ client, headers }) => client.listTasks({ headers, query: input }),
      }).pipe(
        Effect.map((data): HumanTasksQueryState => data),
        Effect.orElseSucceed((): HumanTasksQueryState => null),
      ),
  }),

  createTask: createEnvironmentCommand(connectionAtomRuntime, {
    label: "browne-coordination:create-task",
    execute: (input: HumanTaskCreateInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "browneCoordination",
        method: "POST",
        url: (urls) => urls.createTask(),
        timeoutMs: COORDINATION_TIMEOUT_MS,
        request: ({ client, headers }) => client.createTask({ headers, payload: input }),
      }),
  }),

  completeTask: createEnvironmentCommand(connectionAtomRuntime, {
    label: "browne-coordination:complete-task",
    execute: (input: HumanTaskCompleteInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "browneCoordination",
        method: "POST",
        url: (urls) => urls.completeTask(),
        timeoutMs: COORDINATION_TIMEOUT_MS,
        request: ({ client, headers }) => client.completeTask({ headers, payload: input }),
      }),
  }),

  reopenTask: createEnvironmentCommand(connectionAtomRuntime, {
    label: "browne-coordination:reopen-task",
    execute: (input: HumanTaskIdInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "browneCoordination",
        method: "POST",
        url: (urls) => urls.reopenTask(),
        timeoutMs: COORDINATION_TIMEOUT_MS,
        request: ({ client, headers }) => client.reopenTask({ headers, payload: input }),
      }),
  }),

  dismissTask: createEnvironmentCommand(connectionAtomRuntime, {
    label: "browne-coordination:dismiss-task",
    execute: (input: HumanTaskIdInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "browneCoordination",
        method: "POST",
        url: (urls) => urls.dismissTask(),
        timeoutMs: COORDINATION_TIMEOUT_MS,
        request: ({ client, headers }) => client.dismissTask({ headers, payload: input }),
      }),
  }),

  listDecisions: createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
    label: "browne-coordination:list-decisions",
    staleTimeMs: 10_000,
    idleTtlMs: 60_000,
    execute: (input: DecisionListQuery) =>
      executeConnectedEnvironmentHttpRequest({
        group: "browneCoordination",
        method: "GET",
        url: (urls) => urls.listDecisions({ query: input }),
        timeoutMs: COORDINATION_TIMEOUT_MS,
        request: ({ client, headers }) => client.listDecisions({ headers, query: input }),
      }).pipe(
        Effect.map((data): DecisionsQueryState => data),
        Effect.orElseSucceed((): DecisionsQueryState => null),
      ),
  }),

  recordDecision: createEnvironmentCommand(connectionAtomRuntime, {
    label: "browne-coordination:record-decision",
    execute: (input: DecisionRecordInput) =>
      executeConnectedEnvironmentHttpRequest({
        group: "browneCoordination",
        method: "POST",
        url: (urls) => urls.recordDecision(),
        timeoutMs: COORDINATION_TIMEOUT_MS,
        request: ({ client, headers }) => client.recordDecision({ headers, payload: input }),
      }),
  }),
};

const connectedTouchesListAtom = environmentAtomList(
  "web-connected-browne-touches",
  (environmentId) => browneCoordinationEnvironment.listTouches({ environmentId, input: {} }),
);

const connectedOpenHumanTasksListAtom = environmentAtomList(
  "web-connected-browne-human-tasks-open",
  (environmentId) =>
    browneCoordinationEnvironment.listTasks({ environmentId, input: { status: "open" } }),
);

const connectedAllHumanTasksListAtom = environmentAtomList(
  "web-connected-browne-human-tasks-all",
  (environmentId) =>
    browneCoordinationEnvironment.listTasks({ environmentId, input: { status: "all" } }),
);

const connectedDecisionsListAtom = environmentAtomList(
  "web-connected-browne-decisions",
  (environmentId) =>
    browneCoordinationEnvironment.listDecisions({ environmentId, input: { limit: 200 } }),
);

export function refreshBrowneCoordinationQueries(environmentIds: readonly EnvironmentId[]): void {
  for (const environmentId of environmentIds) {
    appAtomRegistry.refresh(
      browneCoordinationEnvironment.listTouches({ environmentId, input: {} }),
    );
    appAtomRegistry.refresh(
      browneCoordinationEnvironment.listTasks({ environmentId, input: { status: "open" } }),
    );
    appAtomRegistry.refresh(
      browneCoordinationEnvironment.listTasks({ environmentId, input: { status: "all" } }),
    );
    appAtomRegistry.refresh(
      browneCoordinationEnvironment.listDecisions({ environmentId, input: { limit: 200 } }),
    );
  }
}

export interface ConnectedTouchClaimEntry {
  readonly environmentId: EnvironmentId;
  readonly claim: ThreadTouchClaim;
}

export function useConnectedTouches(environmentIds?: readonly EnvironmentId[]): {
  readonly claims: ReadonlyArray<ConnectedTouchClaimEntry>;
  readonly collisionsByScopedThreadKey: ReadonlyMap<string, ReadonlyArray<TouchCollision>>;
  readonly loading: boolean;
} {
  const connectedIds = useConnectedEnvironmentIds();
  const targetIds = environmentIds ?? connectedIds;
  const results = useAtomValue(connectedTouchesListAtom(environmentIdsKey(targetIds)));

  const claims: ConnectedTouchClaimEntry[] = [];
  const collisionsByScopedThreadKey = new Map<string, ReadonlyArray<TouchCollision>>();
  let loading = false;

  for (let i = 0; i < targetIds.length; i += 1) {
    const environmentId = targetIds[i];
    const result = results[i];
    if (!environmentId || !result) continue;
    if (result._tag === "Initial") loading = true;
    const data = AsyncResult.getOrElse(result, () => null);
    if (!data) continue;
    for (const claim of data.claims) {
      claims.push({ environmentId, claim });
    }
    for (const [threadId, collisions] of Object.entries(data.collisionsByThreadId)) {
      if (collisions.length === 0) continue;
      collisionsByScopedThreadKey.set(
        scopedThreadKey(scopeThreadRef(environmentId, threadId as ThreadTouchClaim["threadId"])),
        collisions,
      );
    }
  }

  return { claims, collisionsByScopedThreadKey, loading };
}

export interface ConnectedHumanTaskEntry {
  readonly environmentId: EnvironmentId;
  readonly task: HumanTask;
}

export function useConnectedHumanTasks(
  status: "open" | "all" = "open",
  environmentIds?: readonly EnvironmentId[],
): {
  readonly tasks: ReadonlyArray<ConnectedHumanTaskEntry>;
  readonly loading: boolean;
} {
  const connectedIds = useConnectedEnvironmentIds();
  const targetIds = environmentIds ?? connectedIds;
  const listAtom =
    status === "all" ? connectedAllHumanTasksListAtom : connectedOpenHumanTasksListAtom;
  const results = useAtomValue(listAtom(environmentIdsKey(targetIds)));

  const tasks: ConnectedHumanTaskEntry[] = [];
  let loading = false;

  for (let i = 0; i < targetIds.length; i += 1) {
    const environmentId = targetIds[i];
    const result = results[i];
    if (!environmentId || !result) continue;
    if (result._tag === "Initial") loading = true;
    const data = AsyncResult.getOrElse(result, () => null);
    if (!data) continue;
    for (const task of data.tasks) {
      tasks.push({ environmentId, task });
    }
  }

  tasks.sort((a, b) => b.task.createdAt.localeCompare(a.task.createdAt));

  return { tasks, loading };
}

export interface ConnectedDecisionEntry {
  readonly environmentId: EnvironmentId;
  readonly decision: DecisionRecord;
}

export function useConnectedDecisions(environmentIds?: readonly EnvironmentId[]): {
  readonly decisions: ReadonlyArray<ConnectedDecisionEntry>;
  readonly loading: boolean;
} {
  const connectedIds = useConnectedEnvironmentIds();
  const targetIds = environmentIds ?? connectedIds;
  const results = useAtomValue(connectedDecisionsListAtom(environmentIdsKey(targetIds)));

  const decisions: ConnectedDecisionEntry[] = [];
  let loading = false;

  for (let i = 0; i < targetIds.length; i += 1) {
    const environmentId = targetIds[i];
    const result = results[i];
    if (!environmentId || !result) continue;
    if (result._tag === "Initial") loading = true;
    const data = AsyncResult.getOrElse(result, () => null);
    if (!data) continue;
    for (const decision of data.decisions) {
      decisions.push({ environmentId, decision });
    }
  }

  decisions.sort((a, b) => b.decision.decidedAt.localeCompare(a.decision.decidedAt));

  return { decisions, loading };
}
