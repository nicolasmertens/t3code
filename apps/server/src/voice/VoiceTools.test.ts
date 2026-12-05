import { it } from "@effect/vitest";
import { ProjectId, type TalkToFleetCard } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import { DEFAULT_REMEMBER_SCRIPT_PATH } from "../fleet/wikiMemoryCapture.ts";
import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import type * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import type * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import type * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import type * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import type * as ServerSettings from "../serverSettings.ts";
import type { VoiceContextCache } from "./VoiceContextCache.ts";
import {
  VOICE_TOOL_DEFINITIONS,
  executeVoiceTool,
  type VoiceExecResult,
  type VoiceToolsDeps,
} from "./VoiceTools.ts";

interface ExecCall {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly timeoutMs: number | undefined;
}

const makeVoiceToolTestHarness = Effect.fn("VoiceToolsTest.makeHarness")(function* (
  handler: (command: string, args: ReadonlyArray<string>) => VoiceExecResult,
) {
  const execCalls: ExecCall[] = [];
  const emittedCards: TalkToFleetCard[] = [];
  const refreshed = yield* Deferred.make<void>();
  let refreshCount = 0;

  const deps: VoiceToolsDeps = {
    orchestrator: {
      getShellSnapshot: () =>
        Effect.succeed({
          schemaVersion: 1,
          snapshotSequence: 1,
          threads: [],
          archivedThreads: [],
        }),
      getThreadProjection: () => Effect.die("unused"),
      dispatch: () => Effect.die("unused"),
    } as unknown as Orchestrator.OrchestratorV2["Service"],
    threadManagement: {} as ThreadManagement.ThreadManagementService["Service"],
    threadLaunch: {} as ThreadLaunch.ThreadLaunchService["Service"],
    projectStore: {
      listShells: () => Effect.succeed([]),
    } as unknown as ProjectStore.ProjectStoreV2["Service"],
    managedFolders: {
      ensureScratchProject: Effect.succeed({ projectId: ProjectId.make("proj-scratch") }),
    } as unknown as ManagedProjectFolders.ManagedProjectFolders["Service"],
    serverSettings: {
      getSettings: Effect.die("unused"),
    } as unknown as ServerSettings.ServerSettingsService["Service"],
    providerRegistry: {
      getProviders: Effect.succeed([]),
    } as unknown as ProviderRegistry.ProviderRegistry["Service"],
    contextCache: {
      getSnapshot: Effect.die("unused"),
      refreshNow: Effect.sync(() => {
        refreshCount += 1;
        return {} as never;
      }).pipe(Effect.tap(() => Deferred.succeed(refreshed, undefined))),
    } as unknown as VoiceContextCache["Service"],
    execCommand: async (command, args, timeoutMs) => {
      execCalls.push({ command, args, timeoutMs });
      return handler(command, args);
    },
  };

  return {
    deps,
    execCalls,
    emittedCards,
    refreshed,
    getRefreshCount: () => refreshCount,
    run: (name: string, args: Readonly<Record<string, unknown>>, scopedThreadId?: string) =>
      executeVoiceTool({
        deps,
        callId: "call-test-1",
        name,
        args,
        ...(scopedThreadId ? { scopedThreadId } : {}),
        emitCard: (card) => emittedCards.push(card),
        trackThread: () => {},
      }),
  };
});

describe("VoiceTools fleet_capture", () => {
  it("advertises journal-backed wiki capture without maxbook in tool definitions", () => {
    const captureDef = VOICE_TOOL_DEFINITIONS.find((tool) => tool.name === "fleet_capture");
    expect(captureDef).toBeDefined();
    expect(captureDef!.description.toLowerCase()).not.toContain("maxbook");
    expect(captureDef!.description.toLowerCase()).toContain("journal");

    const kindProp = captureDef!.parameters.properties.kind as
      | { readonly enum?: ReadonlyArray<string> }
      | undefined;
    expect(kindProp?.enum).toEqual(["note", "decision", "event", "waiting", "task"]);
  });

  it.effect(
    "captures wiki notes locally via remember.py without ssh/maxbook and omits --kind",
    () =>
      Effect.gen(function* () {
        const h = yield* makeVoiceToolTestHarness(() => ({
          ok: true,
          stdout: JSON.stringify({ ok: true, via: "journal-ingestgw" }),
          stderr: "",
        }));

        const result = yield* h.run("fleet_capture", {
          kind: "note",
          text: "Fluvius inspection moved to Friday",
        });

        expect(result.ok).toBe(true);
        expect(result.data).toEqual({
          captured: true,
          target: "journal/librarian",
          kind: "note",
          via: "journal-ingestgw",
          queued: false,
          text: "Fluvius inspection moved to Friday",
        });
        expect(h.execCalls).toHaveLength(1);
        expect(h.execCalls[0]?.command).toBe("python3");
        expect(h.execCalls[0]?.args).toEqual([
          DEFAULT_REMEMBER_SCRIPT_PATH,
          "--source",
          "browne-voice",
          "--",
          "Fluvius inspection moved to Friday",
        ]);
        expect(h.execCalls[0]?.args).not.toContain("--kind");
        expect(h.emittedCards.map((card) => card.status)).toEqual(["running", "done"]);
      }),
  );

  it.effect("forwards --kind decision/event and --raw-path for scoped threads", () =>
    Effect.gen(function* () {
      const h = yield* makeVoiceToolTestHarness(() => ({
        ok: true,
        stdout: JSON.stringify({ ok: true, via: "journal-ingestgw" }),
        stderr: "",
      }));

      const decisionRes = yield* h.run(
        "fleet_capture",
        {
          kind: "decision",
          text: "Use journal relay for all voice notes",
        },
        "thread-99",
      );
      expect(decisionRes.ok).toBe(true);
      expect(decisionRes.data).toMatchObject({
        target: "journal/librarian",
        kind: "decision",
        via: "journal-ingestgw",
      });
      expect(h.execCalls[0]?.args).toEqual([
        DEFAULT_REMEMBER_SCRIPT_PATH,
        "--source",
        "browne-voice",
        "--kind",
        "decision",
        "--raw-path",
        "t3://thread/thread-99",
        "--",
        "Use journal relay for all voice notes",
      ]);

      const eventRes = yield* h.run("fleet_capture", {
        kind: "event",
        text: "Submitted permit application",
      });
      expect(eventRes.ok).toBe(true);
      expect(h.execCalls[1]?.args).toEqual([
        DEFAULT_REMEMBER_SCRIPT_PATH,
        "--source",
        "browne-voice",
        "--kind",
        "event",
        "--",
        "Submitted permit application",
      ]);
    }),
  );

  it.effect("normalizes legacy/model kind 'fact' to note without passing --kind fact", () =>
    Effect.gen(function* () {
      const h = yield* makeVoiceToolTestHarness(() => ({
        ok: true,
        stdout: JSON.stringify({ ok: true, via: "journal-queue", queued: true }),
        stderr: "",
      }));

      const result = yield* h.run("fleet_capture", {
        kind: "fact",
        text: "Belgian VAT filing due 20th",
      });

      expect(result.ok).toBe(true);
      expect(result.data).toEqual({
        captured: true,
        target: "journal/librarian",
        kind: "note",
        via: "journal-queue",
        queued: true,
        text: "Belgian VAT filing due 20th",
      });
      expect(h.execCalls[0]?.args).not.toContain("--kind");
      expect(h.execCalls[0]?.args).not.toContain("fact");
    }),
  );

  it.effect("still routes task and waiting items to journal plan.py over ssh", () =>
    Effect.gen(function* () {
      const h = yield* makeVoiceToolTestHarness(() => ({
        ok: true,
        stdout: "added",
        stderr: "",
      }));

      const waitingRes = yield* h.run("fleet_capture", {
        kind: "waiting",
        text: "Wait for notary draft",
        owner: "Notary",
        deadline: "2026-12-10",
      });

      expect(waitingRes.ok).toBe(true);
      expect(waitingRes.data).toEqual({
        captured: true,
        target: "journal/waiting",
        text: "Wait for notary draft",
      });
      expect(h.execCalls[0]?.command).toBe("ssh");
      expect(h.execCalls[0]?.args).toContain("journal");
      expect(h.execCalls[0]?.args.join(" ")).toContain("python3 /opt/life-planner/plan.py add");
      yield* Deferred.await(h.refreshed);
      expect(h.getRefreshCount()).toBe(1);
    }),
  );

  it.effect("emits a journal error card and never blames MaxBook when wiki capture fails", () =>
    Effect.gen(function* () {
      const h = yield* makeVoiceToolTestHarness(() => ({
        ok: false,
        stdout: "",
        stderr: "remember.py failed cleanly",
      }));

      const result = yield* h.run("fleet_capture", {
        kind: "note",
        text: "Save this to wiki",
      });

      expect(result.ok).toBe(false);
      expect(result.error).toContain("Journal wiki capture failed");
      expect(result.error?.toLowerCase()).not.toContain("maxbook");
      const errorCard = h.emittedCards.at(-1);
      expect(errorCard).toMatchObject({
        kind: "tool",
        tool: "fleet_capture",
        status: "error",
      });
      if (errorCard?.kind === "tool") {
        expect(errorCard.detail).toContain("Journal wiki capture failed");
        expect(errorCard.detail?.toLowerCase()).not.toContain("maxbook");
      }
    }),
  );
});
