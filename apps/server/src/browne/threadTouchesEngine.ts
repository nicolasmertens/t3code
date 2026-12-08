// @effect-diagnostics globalDate:off - plain async engine; the service supplies the clock.
import type { ProjectId, ThreadId, ThreadTouchClaim, TouchCollision } from "@t3tools/contracts";
import { findSharedTouches, normalizeTouches } from "@t3tools/shared/touchOverlap";

const DEFAULT_IDLE_PRUNE_MS = 24 * 3_600_000;

export interface ThreadTouchesStoreFile {
  readonly version: 1;
  readonly claims: Record<string, ThreadTouchClaim>;
}

export interface ThreadTouchesDeps {
  readonly persist: (file: ThreadTouchesStoreFile) => Promise<void>;
  readonly now: () => number;
}

export interface LiveThreadCollisionContext {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly status: string;
  readonly isLive: boolean;
  readonly ended: boolean;
  readonly prNumbers: ReadonlyArray<number>;
  readonly updatedAt: string;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export class ThreadTouchesEngine {
  private readonly claims = new Map<string, ThreadTouchClaim>();
  private readonly deps: ThreadTouchesDeps;

  constructor(deps: ThreadTouchesDeps, initial?: ThreadTouchesStoreFile | null) {
    this.deps = deps;
    for (const claim of Object.values(initial?.claims ?? {})) {
      this.claims.set(claim.threadId, claim);
    }
  }

  private async save(): Promise<void> {
    const claims: Record<string, ThreadTouchClaim> = {};
    for (const [threadId, claim] of this.claims.entries()) {
      claims[threadId] = claim;
    }
    await this.deps.persist({ version: 1, claims });
  }

  get(threadId: ThreadId): ThreadTouchClaim | null {
    return this.claims.get(threadId) ?? null;
  }

  list(filter?: {
    readonly projectId?: ProjectId | undefined;
    readonly threadId?: ThreadId | undefined;
  }): ReadonlyArray<ThreadTouchClaim> {
    return [...this.claims.values()]
      .filter((claim) => {
        if (filter?.projectId !== undefined && claim.projectId !== filter.projectId) return false;
        if (filter?.threadId !== undefined && claim.threadId !== filter.threadId) return false;
        return true;
      })
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async claim(input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly threadTitle: string;
    readonly branch: string | null;
    readonly worktreePath: string | null;
    readonly touches: ReadonlyArray<string>;
    readonly note?: string | null | undefined;
  }): Promise<ThreadTouchClaim> {
    const normalized = normalizeTouches(input.touches);
    if (normalized.length === 0) {
      throw new Error("Provide at least one file path, directory, glob, or PR number in touches.");
    }
    const note = input.note?.trim() || null;
    const claim: ThreadTouchClaim = {
      threadId: input.threadId,
      projectId: input.projectId,
      threadTitle: input.threadTitle,
      branch: input.branch,
      worktreePath: input.worktreePath,
      touches: normalized,
      note: note ? note.slice(0, 400) : null,
      updatedAt: iso(this.deps.now()),
    };
    this.claims.set(input.threadId, claim);
    await this.save();
    return claim;
  }

  async release(threadId: ThreadId): Promise<boolean> {
    if (!this.claims.delete(threadId)) return false;
    await this.save();
    return true;
  }

  async pruneEnded(
    liveThreadsById: ReadonlyMap<string, LiveThreadCollisionContext>,
    maxIdleMs = DEFAULT_IDLE_PRUNE_MS,
  ): Promise<number> {
    const nowMs = this.deps.now();
    let removed = 0;
    for (const [threadId, claim] of this.claims.entries()) {
      const live = liveThreadsById.get(threadId);
      if (live?.ended === true) {
        this.claims.delete(threadId);
        removed += 1;
        continue;
      }
      const updatedMs = Date.parse(claim.updatedAt);
      const stale = Number.isFinite(updatedMs) && nowMs - updatedMs > maxIdleMs;
      if (stale && (!live || !live.isLive)) {
        this.claims.delete(threadId);
        removed += 1;
      }
    }
    if (removed > 0) {
      await this.save();
    }
    return removed;
  }

  computeCollisions(input: {
    readonly targetThreadId: ThreadId;
    readonly projectId: ProjectId;
    readonly targetTouches: ReadonlyArray<string>;
    readonly targetBranch: string | null;
    readonly targetPrNumbers?: ReadonlyArray<number> | undefined;
    readonly liveThreads: ReadonlyArray<LiveThreadCollisionContext>;
  }): ReadonlyArray<TouchCollision> {
    const liveById = new Map(input.liveThreads.map((thread) => [thread.id as string, thread]));
    const normalizedTarget = normalizeTouches(input.targetTouches);
    const myPrTouches = new Set<string>([
      ...normalizedTarget.filter((touch) => touch.startsWith("#")),
      ...(input.targetPrNumbers ?? []).map((prNumber) => `#${prNumber}`),
    ]);

    const collisions: TouchCollision[] = [];
    const seen = new Set<string>();
    const addCollision = (collision: TouchCollision) => {
      const key = `${collision.otherThreadId}\u0000${collision.reason}`;
      if (seen.has(key)) return;
      seen.add(key);
      collisions.push(collision);
    };

    if (normalizedTarget.length > 0) {
      for (const otherClaim of this.claims.values()) {
        if (otherClaim.threadId === input.targetThreadId) continue;
        if (otherClaim.projectId !== input.projectId) continue;
        const otherLive = liveById.get(otherClaim.threadId);
        if (otherLive?.ended === true) continue;

        const shared = findSharedTouches(normalizedTarget, otherClaim.touches);
        if (shared.length === 0) continue;
        addCollision({
          otherThreadId: otherClaim.threadId,
          otherThreadTitle: otherLive?.title ?? otherClaim.threadTitle,
          otherBranch: otherLive?.branch ?? otherClaim.branch,
          otherWorktreePath: otherLive?.worktreePath ?? otherClaim.worktreePath,
          otherStatus: otherLive?.status ?? "active",
          reason: "declared_touch",
          overlappingTouches: shared,
          otherNote: otherClaim.note,
          updatedAt: otherClaim.updatedAt,
        });
      }
    }

    for (const other of input.liveThreads) {
      if (other.id === input.targetThreadId) continue;
      if (other.projectId !== input.projectId || other.ended) continue;
      const otherClaim = this.claims.get(other.id);

      if (myPrTouches.size > 0 && other.prNumbers.length > 0) {
        const sharedPrs = Array.from(
          new Set(other.prNumbers.map((n) => `#${n}`).filter((pr) => myPrTouches.has(pr))),
        );
        if (sharedPrs.length > 0) {
          addCollision({
            otherThreadId: other.id,
            otherThreadTitle: other.title,
            otherBranch: other.branch,
            otherWorktreePath: other.worktreePath,
            otherStatus: other.status,
            reason: "linked_pr",
            overlappingTouches: sharedPrs,
            otherNote: otherClaim?.note ?? null,
            updatedAt: other.updatedAt,
          });
        }
      }

      if (input.targetBranch && other.branch === input.targetBranch) {
        addCollision({
          otherThreadId: other.id,
          otherThreadTitle: other.title,
          otherBranch: other.branch,
          otherWorktreePath: other.worktreePath,
          otherStatus: other.status,
          reason: "same_branch",
          overlappingTouches: [input.targetBranch],
          otherNote: otherClaim?.note ?? null,
          updatedAt: other.updatedAt,
        });
      }
    }

    return collisions;
  }
}
