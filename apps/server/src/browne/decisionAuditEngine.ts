// @effect-diagnostics globalDate:off - plain async engine; the service supplies the clock.
import {
  DecisionId,
  type DecisionAnswerEntry,
  type DecisionListQuery,
  type DecisionRecord,
  type DecisionSource,
  type ProjectId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";

const MAX_RECORDS = 1_000;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

export interface DecisionAuditStoreFile {
  readonly version: 1;
  readonly decisions: ReadonlyArray<DecisionRecord>;
}

export interface DecisionAuditDeps {
  readonly persist: (file: DecisionAuditStoreFile) => Promise<void>;
  readonly now: () => number;
  readonly newId: () => DecisionId;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export class DecisionAuditEngine {
  private records: Array<DecisionRecord> = [];
  private readonly deps: DecisionAuditDeps;

  constructor(deps: DecisionAuditDeps, initial?: DecisionAuditStoreFile | null) {
    this.deps = deps;
    this.records = [...(initial?.decisions ?? [])].slice(0, MAX_RECORDS);
  }

  private async save(): Promise<void> {
    this.records = this.records.slice(0, MAX_RECORDS);
    await this.deps.persist({ version: 1, decisions: this.records });
  }

  async record(input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly threadTitle: string;
    readonly branch: string | null;
    readonly requestId: RuntimeRequestId | null;
    readonly source: DecisionSource;
    readonly summary: string;
    readonly entries: ReadonlyArray<DecisionAnswerEntry>;
    readonly decidedBy: string;
    readonly decidedAt?: string | undefined;
  }): Promise<DecisionRecord> {
    if (input.requestId !== null) {
      const existing = this.records.find((record) => record.requestId === input.requestId);
      if (existing !== undefined) {
        return existing;
      }
    }

    const summary = input.summary.trim().slice(0, 400);
    if (summary.length === 0) {
      throw new Error("Decision summary is required.");
    }

    const record: DecisionRecord = {
      id: this.deps.newId(),
      threadId: input.threadId,
      projectId: input.projectId,
      threadTitle: input.threadTitle,
      branch: input.branch,
      requestId: input.requestId,
      source: input.source,
      summary,
      entries: [...input.entries],
      decidedBy: input.decidedBy.trim().slice(0, 120) || "user",
      decidedAt: input.decidedAt ?? iso(this.deps.now()),
    };

    this.records.unshift(record);
    this.records.sort((left, right) => right.decidedAt.localeCompare(left.decidedAt));
    await this.save();
    return record;
  }

  list(query?: DecisionListQuery): ReadonlyArray<DecisionRecord> {
    const limit = Math.min(
      Math.max(Math.trunc(query?.limit ?? DEFAULT_LIST_LIMIT), 1),
      MAX_LIST_LIMIT,
    );
    const search = query?.q?.trim().toLowerCase() ?? "";
    const sinceMs = query?.since ? Date.parse(query.since) : Number.NaN;

    const filtered: Array<DecisionRecord> = [];
    for (const record of this.records) {
      if (query?.projectId !== undefined && record.projectId !== query.projectId) continue;
      if (query?.threadId !== undefined && record.threadId !== query.threadId) continue;
      if (Number.isFinite(sinceMs)) {
        const recordMs = Date.parse(record.decidedAt);
        if (!Number.isFinite(recordMs) || recordMs < sinceMs) continue;
      }
      if (search.length > 0) {
        const matches =
          record.summary.toLowerCase().includes(search) ||
          record.threadTitle.toLowerCase().includes(search) ||
          (record.branch?.toLowerCase().includes(search) ?? false) ||
          record.decidedBy.toLowerCase().includes(search) ||
          record.entries.some(
            (entry) =>
              entry.header.toLowerCase().includes(search) ||
              entry.question.toLowerCase().includes(search) ||
              entry.answer.toLowerCase().includes(search),
          );
        if (!matches) continue;
      }
      filtered.push(record);
      if (filtered.length >= limit) break;
    }
    return filtered;
  }
}
