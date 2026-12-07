import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  TALK_TO_FLEET_BINARY_HEADER_BYTES,
  TALK_TO_FLEET_FRAME_CLIENT_AUDIO,
  TALK_TO_FLEET_FRAME_SERVER_AUDIO,
  TalkToFleetClientMessage,
  TalkToFleetServerEvent,
  decodeTalkToFleetAudioFrame,
  encodeTalkToFleetAudioFrame,
} from "@t3tools/contracts";

import { DEFAULT_PHONIC_MODEL } from "./PhonicProvider.ts";
import { buildVoiceSystemPrompt } from "./VoicePrompt.ts";
import { extractBoostedKeywordsFromSnapshot } from "./VoiceTools.ts";

describe("TalkToFleet binary audio framing", () => {
  it("encodes and decodes client 16kHz frames with big-endian turnId", () => {
    const pcm = new Uint8Array([0x10, 0x20, 0x30, 0x40]);
    const frame = encodeTalkToFleetAudioFrame(TALK_TO_FLEET_FRAME_CLIENT_AUDIO, 0, pcm);
    expect(frame.byteLength).toBe(TALK_TO_FLEET_BINARY_HEADER_BYTES + pcm.byteLength);
    expect(frame[0]).toBe(0x01);

    const decoded = decodeTalkToFleetAudioFrame(frame);
    expect(decoded).not.toBeNull();
    expect(decoded?.kind).toBe(TALK_TO_FLEET_FRAME_CLIENT_AUDIO);
    expect(decoded?.turnId).toBe(0);
    expect(Array.from(decoded?.pcm ?? [])).toEqual([0x10, 0x20, 0x30, 0x40]);
  });

  it("preserves large 32-bit turnIds in server audio frames", () => {
    const pcm = new Uint8Array([0xaa, 0xbb]);
    const frame = encodeTalkToFleetAudioFrame(TALK_TO_FLEET_FRAME_SERVER_AUDIO, 0x01020304, pcm);
    expect(frame[0]).toBe(0x02);
    expect(frame[1]).toBe(0x01);
    expect(frame[2]).toBe(0x02);
    expect(frame[3]).toBe(0x03);
    expect(frame[4]).toBe(0x04);

    const decoded = decodeTalkToFleetAudioFrame(frame);
    expect(decoded?.turnId).toBe(0x01020304);
    expect(Array.from(decoded?.pcm ?? [])).toEqual([0xaa, 0xbb]);
  });

  it("rejects short or unknown frames", () => {
    expect(decodeTalkToFleetAudioFrame(new Uint8Array([0x01, 0x00]))).toBeNull();
    expect(
      decodeTalkToFleetAudioFrame(new Uint8Array([0x99, 0x00, 0x00, 0x00, 0x01, 0x05])),
    ).toBeNull();
  });

  it("decodes control and event schemas", () => {
    const decodeClient = Schema.decodeUnknownSync(TalkToFleetClientMessage);
    const decodeServer = Schema.decodeUnknownSync(TalkToFleetServerEvent);

    expect(
      decodeClient({
        type: "config",
        sessionId: "sess-1",
        lastEventSeq: 4,
        threadId: "thread-9",
        mode: "thread",
        greet: false,
        resumeContext: [{ speaker: "you", text: "Check Mike Meukens" }],
        pendingOfflineNotes: [
          { id: "n-1", text: "Follow up on email", createdAt: "2026-12-05T21:00:00.000Z" },
        ],
      }),
    ).toEqual({
      type: "config",
      sessionId: "sess-1",
      lastEventSeq: 4,
      threadId: "thread-9",
      mode: "thread",
      greet: false,
      resumeContext: [{ speaker: "you", text: "Check Mike Meukens" }],
      pendingOfflineNotes: [
        { id: "n-1", text: "Follow up on email", createdAt: "2026-12-05T21:00:00.000Z" },
      ],
    });

    expect(
      decodeClient({
        type: "offline_note",
        noteId: "n-2",
        text: "Remember this",
        createdAt: "2026-12-05T21:05:00.000Z",
        mode: "inject",
      }),
    ).toMatchObject({ type: "offline_note", noteId: "n-2", mode: "inject" });

    expect(decodeClient({ type: "interrupt_assistant" })).toEqual({
      type: "interrupt_assistant",
    });

    expect(
      decodeServer({
        type: "ready",
        seq: 1,
        sessionId: "sess-1",
        provider: "phonic",
        model: "phonic-1",
        scopedThreadId: "thread-9",
        scopedThreadTitle: "Refactor voice engine",
        contextBuiltAt: "2026-11-27T14:00:00.000Z",
        degradedSources: [],
        resumed: "reseeded",
      }),
    ).toMatchObject({
      type: "ready",
      scopedThreadId: "thread-9",
      scopedThreadTitle: "Refactor voice engine",
      resumed: "reseeded",
    });

    expect(
      decodeServer({
        type: "briefing_snapshot",
        seq: 2,
        builtAt: "2026-12-05T21:00:00.000Z",
        degradedSources: ["maxbook"],
        text: "## Live Browne State",
      }),
    ).toMatchObject({ type: "briefing_snapshot", seq: 2 });

    expect(
      decodeServer({
        type: "offline_note_ack",
        seq: 3,
        noteId: "n-1",
        status: "injected",
      }),
    ).toMatchObject({ type: "offline_note_ack", noteId: "n-1", status: "injected" });

    expect(
      decodeServer({
        type: "card",
        seq: 7,
        card: {
          kind: "approval",
          id: "approval:req-1",
          threadId: "t-1",
          requestId: "req-1",
          threadTitle: "Deploy fix",
          summary: "command approval needed",
          status: "pending",
          updatedAt: "2026-11-26T10:00:00.000Z",
        },
      }),
    ).toMatchObject({ type: "card", seq: 7 });
  });
});

describe("Browne voice defaults, keywords, and prompt guidance", () => {
  it("defaults to phonic-1.1", () => {
    expect(DEFAULT_PHONIC_MODEL).toBe("phonic-1.1");
  });

  it("filters generic English stopwords from boosted keywords and caps dynamic entries at 10", () => {
    const keywords = extractBoostedKeywordsFromSnapshot({
      projects: [
        "Agents server",
        "No project",
        "Planning & Goals",
        "Code",
        "Tools",
        "Postroom",
        "Mubo",
        "MRTNS",
      ],
      attentionThreads: [],
      activeThreads: [
        {
          id: "t-1",
          title: "Fix bugs for all open tasks",
          projectTitle: "Code",
          status: "idle",
          attention: null,
          updatedAt: "2026-12-02T20:00:00.000Z",
        },
        {
          id: "t-2",
          title: "Godwit",
          projectTitle: "Mubo",
          status: "idle",
          attention: null,
          updatedAt: "2026-12-02T20:00:00.000Z",
        },
        {
          id: "t-3",
          title: "Vlaamse Stem",
          projectTitle: "Postroom",
          status: "idle",
          attention: null,
          updatedAt: "2026-12-02T20:00:00.000Z",
        },
        {
          id: "t-4",
          title: "DossierKit Stalwart Antwerpen Helvetia Bredabaan",
          projectTitle: "MRTNS",
          status: "idle",
          attention: null,
          updatedAt: "2026-12-02T20:00:00.000Z",
        },
      ],
    });

    expect(keywords).toHaveLength(10);
    expect(keywords).toContain("Postroom");
    expect(keywords).toContain("Mubo");
    expect(keywords).toContain("MRTNS");
    expect(keywords).toContain("Godwit");
    expect(keywords).toContain("Vlaamse Stem");
    for (const stopword of [
      "Agents server",
      "Agents",
      "server",
      "No project",
      "project",
      "Planning & Goals",
      "Planning",
      "Goals",
      "Code",
      "Tools",
      "Fix bugs for all open tasks",
      "Fix",
      "bugs",
      "for",
    ]) {
      expect(keywords).not.toContain(stopword);
    }
  });

  it("includes minor Dutch ASR slip tolerance guidance without em-dashes or en-dashes", () => {
    const prompt = buildVoiceSystemPrompt({ briefingText: "Test" });
    expect(prompt).toContain("een en het ander");
    expect(prompt).not.toMatch(/[\u2013\u2014]/u);
  });
});
