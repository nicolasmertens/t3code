import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_REMEMBER_SCRIPT_PATH,
  WIKI_MEMORY_CAPTURE_TIMEOUT_MS,
  captureWikiMemory,
  normalizeWikiMemoryKind,
  type WikiMemoryExecResult,
} from "./wikiMemoryCapture.ts";

describe("wikiMemoryCapture", () => {
  it("normalizes wiki memory kinds and maps note/fact/unknown to note", () => {
    expect(normalizeWikiMemoryKind(undefined)).toBe("note");
    expect(normalizeWikiMemoryKind("")).toBe("note");
    expect(normalizeWikiMemoryKind("note")).toBe("note");
    expect(normalizeWikiMemoryKind("fact")).toBe("note");
    expect(normalizeWikiMemoryKind("DECISION")).toBe("decision");
    expect(normalizeWikiMemoryKind(" event ")).toBe("event");
  });

  it("invokes local python3 without ssh/maxbook and omits --kind for note and legacy fact", async () => {
    const calls: Array<{
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly timeoutMs: number | undefined;
    }> = [];

    for (const kind of ["note", "fact", undefined]) {
      const result = await captureWikiMemory({
        text: "  Meet Fluvius inspector on Tuesday  ",
        source: "browne-voice",
        kind,
        execCommand: async (command, args, timeoutMs): Promise<WikiMemoryExecResult> => {
          calls.push({ command, args, timeoutMs });
          return {
            ok: true,
            stdout: JSON.stringify({ ok: true, via: "journal-ingestgw" }),
            stderr:
              "warning: --source 'browne-voice' is not read by the librarian compile; relabeled to agent-memory\n",
          };
        },
      });

      expect(result).toEqual({
        ok: true,
        kind: "note",
        via: "journal-ingestgw",
        queued: false,
      });
    }

    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.command).toBe("python3");
      expect(call.timeoutMs).toBe(WIKI_MEMORY_CAPTURE_TIMEOUT_MS);
      expect(call.timeoutMs).toBe(15_000);
      expect(call.args).toEqual([
        DEFAULT_REMEMBER_SCRIPT_PATH,
        "--source",
        "browne-voice",
        "--",
        "Meet Fluvius inspector on Tuesday",
      ]);
      expect(call.args).not.toContain("--kind");
      expect(call.args.join(" ")).not.toContain("maxbook");
    }
  });

  it("passes --kind decision/event, rawPath, valid sourceId, and protects leading-hyphen text", async () => {
    const calls: Array<ReadonlyArray<string>> = [];

    const decisionRes = await captureWikiMemory({
      text: "- check Fluvius meter",
      source: "browne-panel",
      kind: "decision",
      sourceId: "panel:thread-1:msg-2",
      rawPath: "t3://thread/thread-1",
      rememberScriptPath: "/custom/remember.py",
      execCommand: async (_cmd, args) => {
        calls.push(args);
        return {
          ok: true,
          stdout: '{"ok": true, "via": "journal-ingestgw"}\n',
          stderr: "",
        };
      },
    });
    expect(decisionRes).toEqual({
      ok: true,
      kind: "decision",
      via: "journal-ingestgw",
      queued: false,
    });
    expect(calls[0]).toEqual([
      "/custom/remember.py",
      "--source",
      "browne-panel",
      "--kind",
      "decision",
      "--source-id",
      "panel:thread-1:msg-2",
      "--raw-path",
      "t3://thread/thread-1",
      "--",
      "- check Fluvius meter",
    ]);

    const eventRes = await captureWikiMemory({
      text: "Signed lease addendum",
      source: "browne-voice",
      kind: "event",
      sourceId: "invalid id with spaces",
      execCommand: async (_cmd, args) => {
        calls.push(args);
        return {
          ok: true,
          stdout: '{"ok": true, "via": "steward-ingest"}\n',
          stderr: "",
        };
      },
    });
    expect(eventRes).toEqual({
      ok: true,
      kind: "event",
      via: "steward-ingest",
      queued: false,
    });
    expect(calls[1]).toEqual([
      DEFAULT_REMEMBER_SCRIPT_PATH,
      "--source",
      "browne-voice",
      "--kind",
      "event",
      "--",
      "Signed lease addendum",
    ]);
  });

  it("reports queued status cleanly when journal relay falls back to local spool", async () => {
    const result = await captureWikiMemory({
      text: "Remember accountant call at 15:00",
      source: "browne-voice",
      kind: "note",
      execCommand: async () => ({
        ok: true,
        stdout: JSON.stringify({ ok: true, via: "journal-queue", queued: true }),
        stderr: "",
      }),
    });

    expect(result).toEqual({
      ok: true,
      kind: "note",
      via: "journal-queue",
      queued: true,
    });
  });

  it("filters non-fatal source-relabel warnings when extracting failure detail", async () => {
    const result = await captureWikiMemory({
      text: "Important note",
      source: "browne-voice",
      execCommand: async () => ({
        ok: false,
        stdout: "",
        stderr: [
          "warning: --source 'browne-voice' is not read by the librarian compile; relabeled to agent-memory",
          "PermissionError: spool directory not writable",
        ].join("\n"),
      }),
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe(
      "Journal wiki capture failed (PermissionError: spool directory not writable).",
    );
  });

  it("fails when exit is 0 but remember.py JSON output reports ok: false", async () => {
    const result = await captureWikiMemory({
      text: "Oversized note",
      source: "browne-voice",
      execCommand: async () => ({
        ok: true,
        stdout: JSON.stringify({ ok: false, error: "ingest rejected observation" }),
        stderr: "",
      }),
    });

    expect(result).toEqual({
      ok: false,
      kind: "note",
      error: "Journal wiki capture failed (ingest rejected observation).",
    });
  });

  it("rejects empty or whitespace-only text without spawning python3", async () => {
    let called = false;
    const result = await captureWikiMemory({
      text: "   \n\t  ",
      source: "browne-voice",
      execCommand: async () => {
        called = true;
        return { ok: true, stdout: "", stderr: "" };
      },
    });

    expect(called).toBe(false);
    expect(result.ok).toBe(false);
    expect(result.error).toBe("Provide text to save to the wiki.");
  });
});
