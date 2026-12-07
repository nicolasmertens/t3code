import * as HomeProjectScopes from "@t3tools/client-runtime/state/home-project-scopes";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, SidebarProjectGroupingMode } from "@t3tools/contracts";

import { m, type MessageResolver } from "../../i18n/messages";

export {
  homeProjectIconFallbacksByKey,
  type HomeProjectSortOrder,
} from "@t3tools/client-runtime/state/home-project-scopes";

export interface HomeProjectScope extends HomeProjectScopes.HomeProjectScope {
  readonly isScratch: boolean;
}

export function buildHomeProjectScopes(
  input: {
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly environmentId: EnvironmentId | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<HomeProjectScope> {
  return HomeProjectScopes.buildHomeProjectScopes(input, resolve).map((scope) => ({
    ...scope,
    isScratch: scope.projects.some((project) => project.isScratch === true),
  }));
}

/** The scope the thread list's project filter shows; an archived or unknown key shows all projects. */
export function resolveHomeProjectFilterScope<T extends HomeProjectScopes.HomeProjectScope>(
  scopes: ReadonlyArray<T>,
  projects: ReadonlyArray<EnvironmentProject>,
  options: {
    readonly selectedProjectKey: string | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
): T | null {
  return HomeProjectScopes.resolveHomeProjectFilterScope(scopes, projects, options) as T | null;
}

export function findHomeProjectScope<T extends HomeProjectScopes.HomeProjectScope>(
  scopes: ReadonlyArray<T>,
  key: string | null,
): T | null {
  return HomeProjectScopes.findHomeProjectScope(scopes, key) as T | null;
}

export function sortHomeProjectScopes<T extends HomeProjectScopes.HomeProjectScope>(input: {
  readonly scopes: ReadonlyArray<T>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: Parameters<
    typeof HomeProjectScopes.sortHomeProjectScopes
  >[0]["pendingTasks"];
  readonly projectSortOrder: HomeProjectScopes.HomeProjectSortOrder;
}): ReadonlyArray<T> {
  return HomeProjectScopes.sortHomeProjectScopes(input) as ReadonlyArray<T>;
}
