import type { EnvironmentId, TalkToFleetResumeTurn } from "@t3tools/contracts";

export const MAX_OFFLINE_NOTES = 20;
export const MAX_RECENT_SENT_NOTES = 5;
export const MAX_OFFLINE_NOTE_CHARS = 1_000;
export const MAX_RESUME_TURNS = 16;
export const MAX_RESUME_TURN_CHARS = 400;
export const MAX_RESUME_TOTAL_CHARS = 8_000;

const OFFLINE_NOTES_CACHE_KEY = "offline-notes";
const BRIEFING_SNAPSHOT_CACHE_KEY = "briefing-snapshot";

export type TalkToFleetOfflineNoteStatus = "queued" | "sending" | "sent" | "failed";
export type TalkToFleetOfflineNoteDeliveryTarget = "resume_call" | "capture";

export interface TalkToFleetOfflineNote {
  readonly id: string;
  readonly text: string;
  readonly createdAt: string;
  readonly environmentId: string;
  readonly scopedThreadId: string | null;
  readonly deliveryTarget: TalkToFleetOfflineNoteDeliveryTarget;
  readonly status: TalkToFleetOfflineNoteStatus;
  readonly detail?: string;
}

export interface TalkToFleetCachedBriefing {
  readonly text: string;
  readonly builtAt: string;
  readonly degradedSources: ReadonlyArray<string>;
  readonly cachedAt: string;
}

export function normalizeOfflineNoteText(raw: string): string {
  return raw.replace(/\s+/gu, " ").trim().slice(0, MAX_OFFLINE_NOTE_CHARS);
}

export function buildResumeContextFromTranscript(
  transcript: ReadonlyArray<{ readonly speaker: "you" | "fleet"; readonly text: string }>,
): ReadonlyArray<TalkToFleetResumeTurn> {
  if (transcript.length === 0) return [];
  const recent = transcript.slice(-MAX_RESUME_TURNS);
  const selected: TalkToFleetResumeTurn[] = [];
  let totalChars = 0;

  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const item = recent[i]!;
    const cleaned = item.text.replace(/\s+/gu, " ").trim().slice(0, MAX_RESUME_TURN_CHARS);
    if (!cleaned) continue;
    if (totalChars + cleaned.length > MAX_RESUME_TOTAL_CHARS && selected.length > 0) {
      break;
    }
    selected.unshift({ speaker: item.speaker, text: cleaned });
    totalChars += cleaned.length;
  }

  return selected;
}

function boundOfflineNotes(
  notes: ReadonlyArray<TalkToFleetOfflineNote>,
): ReadonlyArray<TalkToFleetOfflineNote> {
  const unsent: TalkToFleetOfflineNote[] = [];
  const sent: TalkToFleetOfflineNote[] = [];

  for (const note of notes) {
    if (note.status === "sent") {
      sent.push(note);
    } else {
      unsent.push(note);
    }
  }

  const keptSent = sent.slice(-MAX_RECENT_SENT_NOTES);
  const keptSentIds = new Set(keptSent.map((note) => note.id));
  const combined = notes.filter((note) => note.status !== "sent" || keptSentIds.has(note.id));

  if (combined.length <= MAX_OFFLINE_NOTES) {
    return combined;
  }

  // Prefer retaining unsent/failed notes over sent history when trimming to MAX_OFFLINE_NOTES.
  const maxSentSlots = Math.max(0, MAX_OFFLINE_NOTES - unsent.length);
  const trimmedSentIds = new Set(keptSent.slice(-maxSentSlots).map((note) => note.id));
  const trimmedUnsent = unsent.slice(-MAX_OFFLINE_NOTES);
  const trimmedUnsentIds = new Set(trimmedUnsent.map((note) => note.id));

  return notes.filter((note) =>
    note.status === "sent" ? trimmedSentIds.has(note.id) : trimmedUnsentIds.has(note.id),
  );
}

export function parseStoredOfflineNotes(raw: string | null): ReadonlyArray<TalkToFleetOfflineNote> {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const valid: TalkToFleetOfflineNote[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) continue;
    const candidate = entry as Record<string, unknown>;
    if (
      typeof candidate.id !== "string" ||
      !candidate.id ||
      typeof candidate.text !== "string" ||
      typeof candidate.createdAt !== "string" ||
      typeof candidate.environmentId !== "string" ||
      !candidate.environmentId
    ) {
      continue;
    }
    const text = normalizeOfflineNoteText(candidate.text);
    if (!text) continue;
    const deliveryTarget: TalkToFleetOfflineNoteDeliveryTarget =
      candidate.deliveryTarget === "resume_call" ? "resume_call" : "capture";
    const rawStatus = candidate.status;
    // Recover any note left in-flight across an app restart back into the retry queue.
    const status: TalkToFleetOfflineNoteStatus =
      rawStatus === "sent" ? "sent" : rawStatus === "failed" ? "failed" : "queued";
    valid.push({
      id: candidate.id,
      text,
      createdAt: candidate.createdAt,
      environmentId: candidate.environmentId,
      scopedThreadId:
        typeof candidate.scopedThreadId === "string" && candidate.scopedThreadId.length > 0
          ? candidate.scopedThreadId
          : null,
      deliveryTarget,
      status,
      ...(typeof candidate.detail === "string" && candidate.detail.length > 0
        ? { detail: candidate.detail }
        : {}),
    });
  }

  return boundOfflineNotes(valid);
}

export function serializeOfflineNotes(notes: ReadonlyArray<TalkToFleetOfflineNote>): string {
  return JSON.stringify(boundOfflineNotes(notes));
}

export function parseStoredBriefing(raw: string | null): TalkToFleetCachedBriefing | null {
  if (!raw || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const candidate = parsed as Record<string, unknown>;
  if (
    typeof candidate.text !== "string" ||
    typeof candidate.builtAt !== "string" ||
    typeof candidate.cachedAt !== "string" ||
    !Array.isArray(candidate.degradedSources)
  ) {
    return null;
  }
  const degradedSources = candidate.degradedSources.filter(
    (item): item is string => typeof item === "string",
  );
  return {
    text: candidate.text,
    builtAt: candidate.builtAt,
    degradedSources,
    cachedAt: candidate.cachedAt,
  };
}

export function serializeBriefing(briefing: TalkToFleetCachedBriefing): string {
  return JSON.stringify(briefing);
}

export async function loadTalkToFleetOfflineNotes(
  environmentId: EnvironmentId,
): Promise<ReadonlyArray<TalkToFleetOfflineNote>> {
  try {
    const { loadTalkToFleetCache } = await import("../../persistence/imperative");
    const raw = await loadTalkToFleetCache(environmentId, OFFLINE_NOTES_CACHE_KEY);
    return parseStoredOfflineNotes(raw);
  } catch (error) {
    console.warn("[talk-to-fleet] failed to load offline notes", error);
    return [];
  }
}

export async function saveTalkToFleetOfflineNotes(
  environmentId: EnvironmentId,
  notes: ReadonlyArray<TalkToFleetOfflineNote>,
): Promise<void> {
  try {
    const { saveTalkToFleetCache } = await import("../../persistence/imperative");
    await saveTalkToFleetCache(
      environmentId,
      OFFLINE_NOTES_CACHE_KEY,
      serializeOfflineNotes(notes),
    );
  } catch (error) {
    console.warn("[talk-to-fleet] failed to save offline notes", error);
  }
}

export async function loadTalkToFleetCachedBriefing(
  environmentId: EnvironmentId,
): Promise<TalkToFleetCachedBriefing | null> {
  try {
    const { loadTalkToFleetCache } = await import("../../persistence/imperative");
    const raw = await loadTalkToFleetCache(environmentId, BRIEFING_SNAPSHOT_CACHE_KEY);
    return parseStoredBriefing(raw);
  } catch (error) {
    console.warn("[talk-to-fleet] failed to load cached briefing", error);
    return null;
  }
}

export async function saveTalkToFleetCachedBriefing(
  environmentId: EnvironmentId,
  briefing: TalkToFleetCachedBriefing,
): Promise<void> {
  try {
    const { saveTalkToFleetCache } = await import("../../persistence/imperative");
    await saveTalkToFleetCache(
      environmentId,
      BRIEFING_SNAPSHOT_CACHE_KEY,
      serializeBriefing(briefing),
    );
  } catch (error) {
    console.warn("[talk-to-fleet] failed to save cached briefing", error);
  }
}
