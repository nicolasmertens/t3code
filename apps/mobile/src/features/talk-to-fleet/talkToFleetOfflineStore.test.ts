import { describe, expect, it } from "vite-plus/test";
import {
  MAX_OFFLINE_NOTES,
  MAX_OFFLINE_NOTE_CHARS,
  MAX_RESUME_TOTAL_CHARS,
  MAX_RESUME_TURNS,
  MAX_RESUME_TURN_CHARS,
  buildResumeContextFromTranscript,
  normalizeOfflineNoteText,
  parseStoredBriefing,
  parseStoredOfflineNotes,
  serializeBriefing,
  serializeOfflineNotes,
  type TalkToFleetOfflineNote,
} from "./talkToFleetOfflineStore";

function makeNote(
  index: number,
  status: TalkToFleetOfflineNote["status"] = "queued",
): TalkToFleetOfflineNote {
  return {
    id: `note-${index}`,
    text: `Thought number ${index}`,
    createdAt: `2026-12-05T16:00:${String(index % 60).padStart(2, "0")}.000Z`,
    environmentId: "env-1",
    scopedThreadId: null,
    deliveryTarget: "resume_call",
    status,
  };
}

describe("talkToFleetOfflineStore", () => {
  it("normalizes and bounds offline note text", () => {
    expect(normalizeOfflineNoteText("  hello   world \n  test ")).toBe("hello world test");
    const long = "a".repeat(MAX_OFFLINE_NOTE_CHARS + 200);
    expect(normalizeOfflineNoteText(long).length).toBe(MAX_OFFLINE_NOTE_CHARS);
  });

  it("builds bounded chronological resume context from transcript", () => {
    const turns = Array.from({ length: 24 }, (_, idx) => ({
      id: `t-${idx}`,
      speaker: (idx % 2 === 0 ? "you" : "fleet") as "you" | "fleet",
      text: `Turn ${idx}: ${"x".repeat(500)}`,
    }));
    const context = buildResumeContextFromTranscript(turns);
    expect(context).toHaveLength(MAX_RESUME_TURNS);
    expect(context[0]?.text.startsWith("Turn 8:")).toBe(true);
    expect(context.at(-1)?.text.startsWith("Turn 23:")).toBe(true);
    for (const item of context) {
      expect(item.text.length).toBeLessThanOrEqual(MAX_RESUME_TURN_CHARS);
    }

    const hugeTurns = Array.from({ length: 25 }, (_, idx) => ({
      id: `h-${idx}`,
      speaker: "you" as const,
      text: `${idx}:${"y".repeat(600)}`,
    }));
    const bounded = buildResumeContextFromTranscript(hugeTurns);
    const total = bounded.reduce((acc, item) => acc + item.text.length, 0);
    expect(total).toBeLessThanOrEqual(MAX_RESUME_TOTAL_CHARS);
  });

  it("recovers stale sending notes back to queued and ignores malformed JSON", () => {
    expect(parseStoredOfflineNotes(null)).toEqual([]);
    expect(parseStoredOfflineNotes("{not valid")).toEqual([]);
    expect(parseStoredOfflineNotes('{"not":"array"}')).toEqual([]);

    const raw = JSON.stringify([
      { ...makeNote(1, "sending"), detail: "stale" },
      makeNote(2, "sent"),
      makeNote(3, "failed"),
      { id: "", text: "missing id" },
      { id: "ok-empty", text: "   ", createdAt: "2026-12-05T16:00:00Z", environmentId: "env-1" },
    ]);
    const parsed = parseStoredOfflineNotes(raw);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]?.status).toBe("queued");
    expect(parsed[1]?.status).toBe("sent");
    expect(parsed[2]?.status).toBe("failed");
  });

  it("retains unsent notes over sent history up to MAX_OFFLINE_NOTES", () => {
    const notes: TalkToFleetOfflineNote[] = [
      ...Array.from({ length: 10 }, (_, idx) => makeNote(idx, "sent")),
      ...Array.from({ length: 18 }, (_, idx) => makeNote(100 + idx, "queued")),
    ];
    const serialized = serializeOfflineNotes(notes);
    const restored = parseStoredOfflineNotes(serialized);
    expect(restored).toHaveLength(MAX_OFFLINE_NOTES);
    expect(restored.filter((n) => n.status === "queued")).toHaveLength(18);
    expect(restored.filter((n) => n.status === "sent")).toHaveLength(2);
  });

  it("roundtrips cached briefing snapshots and handles corrupt payloads", () => {
    expect(parseStoredBriefing(null)).toBeNull();
    expect(parseStoredBriefing("corrupt")).toBeNull();
    const briefing = {
      text: "## Live Browne State\nProjects: fleet",
      builtAt: "2026-12-05T21:00:00.000Z",
      degradedSources: ["maxbook"],
      cachedAt: "2026-12-05T21:01:00.000Z",
    };
    const roundtrip = parseStoredBriefing(serializeBriefing(briefing));
    expect(roundtrip).toEqual(briefing);
  });
});
