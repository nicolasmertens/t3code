// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Exercises real loopback WebSocket client framing.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  RuntimeRequestId,
  TALK_TO_FLEET_FRAME_CLIENT_AUDIO,
  TalkToFleetServerEvent,
  ThreadId,
  decodeTalkToFleetAudioFrame,
  encodeTalkToFleetAudioFrame,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import { expect } from "vite-plus/test";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { SOCKET_HEARTBEAT_FRAME, SOCKET_HEARTBEAT_INTERVAL } from "../socketHeartbeat.ts";
import {
  RealtimeVoiceProvider,
  type VoiceProviderCallbacks,
  type VoiceProviderConfig,
  type VoiceProviderConnection,
} from "./RealtimeVoiceProvider.ts";
import { TalkToFleetService } from "./TalkToFleetService.ts";
import { VoiceContextCache } from "./VoiceContextCache.ts";
import type { VoiceExecResult, VoiceToolsDeps } from "./VoiceTools.ts";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(TalkToFleetServerEvent));

type SocketItem =
  | { readonly kind: "event"; readonly event: TalkToFleetServerEvent }
  | { readonly kind: "audio"; readonly turnId: number; readonly pcm: Uint8Array };

function connectClient(url: string, configMsg: Record<string, unknown>) {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  const items: SocketItem[] = [];
  let waiter: ReturnType<typeof Promise.withResolvers<SocketItem>> | undefined;

  const push = (item: SocketItem) => {
    if (waiter) {
      const current = waiter;
      waiter = undefined;
      current.resolve(item);
    } else {
      items.push(item);
    }
  };

  socket.addEventListener("open", () => {
    socket.send(JSON.stringify(configMsg));
  });
  socket.addEventListener("message", ({ data }) => {
    if (typeof data === "string") {
      if (data === SOCKET_HEARTBEAT_FRAME) {
        return;
      }
      push({ kind: "event", event: decodeEvent(data) });
      return;
    }
    const bytes = new Uint8Array(data as ArrayBuffer);
    const decoded = decodeTalkToFleetAudioFrame(bytes);
    if (decoded) {
      push({ kind: "audio", turnId: decoded.turnId, pcm: decoded.pcm });
    }
  });
  socket.addEventListener("error", () => waiter?.reject(new Error("Voice socket error")));

  const next = () => {
    const existing = items.shift();
    if (existing) return Promise.resolve(existing);
    waiter = Promise.withResolvers<SocketItem>();
    return waiter.promise;
  };

  const nextEvent = async (): Promise<TalkToFleetServerEvent> => {
    while (true) {
      const item = await next();
      if (item.kind === "event") return item.event;
    }
  };

  return { socket, next, nextEvent };
}

function makeTestDepsLayer(
  fakeProviderLayer: Layer.Layer<RealtimeVoiceProvider>,
  dispatchedCommands: unknown[] = [],
  options?: {
    readonly sentThreadMessages?: unknown[];
    readonly threads?: ReadonlyArray<{
      readonly id: ThreadId;
      readonly projectId: ProjectId;
      readonly title: string;
    }>;
  },
) {
  const fakeCacheLayer = Layer.succeed(
    VoiceContextCache,
    VoiceContextCache.of({
      getSnapshot: Effect.succeed({
        builtAt: "2026-11-26T15:00:00.000Z",
        planSummary: "Focus: Test suite",
        planStatus: { status: "ok", fetchedAt: "Thu, Nov 26, 2026, 10:00" },
        mailSummary: "No unread mail",
        mailStatus: { status: "ok", fetchedAt: "Thu, Nov 26, 2026, 10:00" },
        fleetDigest: "No recent alerts",
        fleetStatus: { status: "ok", fetchedAt: "Thu, Nov 26, 2026, 10:00" },
        wikiSummary: "Wiki ok",
        wikiStatus: { status: "ok", fetchedAt: "Thu, Nov 26, 2026, 10:00" },
      }),
      refreshNow: Effect.die("unused"),
    }),
  );

  const now = DateTime.makeUnsafe("2026-12-05T16:00:00.000Z");
  const fakeOrchestratorLayer = Layer.succeed(Orchestrator.OrchestratorV2, {
    getShellSnapshot: () =>
      Effect.succeed({
        schemaVersion: 1,
        snapshotSequence: 1,
        threads: (options?.threads ?? []).map((thread) => ({
          id: thread.id,
          projectId: thread.projectId,
          title: thread.title,
          status: "idle",
          pendingRuntimeRequest: null,
          updatedAt: now,
        })),
        archivedThreads: [],
      }),
    getThreadProjection: () => Effect.die("unused"),
    dispatch: (command: unknown) =>
      Effect.sync(() => {
        dispatchedCommands.push(command);
        return {
          sequence: 1,
          result: {
            commandId: CommandId.make("c-1"),
            aggregateVersion: 1,
            events: [],
          },
        };
      }),
    streamDomainEvents: Stream.empty,
  } as unknown as Orchestrator.OrchestratorV2["Service"]);

  const fakeProjectsLayer = Layer.succeed(ProjectStore.ProjectStoreV2, {
    listShells: () => Effect.succeed([]),
  } as unknown as ProjectStore.ProjectStoreV2["Service"]);

  const fakeThreadManagementLayer = Layer.succeed(ThreadManagement.ThreadManagementService, {
    sendToThread: (input: unknown) =>
      Effect.sync(() => {
        options?.sentThreadMessages?.push(input);
        return { delivery: "started" };
      }),
  } as unknown as ThreadManagement.ThreadManagementService["Service"]);
  const fakeThreadLaunchLayer = Layer.succeed(
    ThreadLaunch.ThreadLaunchService,
    {} as ThreadLaunch.ThreadLaunchService["Service"],
  );
  const fakeManagedFoldersLayer = Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
    ensureScratchProject: Effect.succeed({ projectId: ProjectId.make("proj-scratch") }),
  } as unknown as ManagedProjectFolders.ManagedProjectFolders["Service"]);
  const fakeServerSettingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
    getSettings: Effect.die("unused"),
  } as unknown as ServerSettings.ServerSettingsService["Service"]);
  const fakeProviderRegistryLayer = Layer.succeed(ProviderRegistry.ProviderRegistry, {
    getProviders: Effect.succeed([]),
  } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

  return Layer.mergeAll(
    fakeProviderLayer,
    fakeCacheLayer,
    fakeOrchestratorLayer,
    fakeProjectsLayer,
    fakeThreadManagementLayer,
    fakeThreadLaunchLayer,
    fakeManagedFoldersLayer,
    fakeServerSettingsLayer,
    fakeProviderRegistryLayer,
  );
}

function makeTestHarness(options?: {
  readonly execCommand?: VoiceToolsDeps["execCommand"];
  readonly threads?: ReadonlyArray<{
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly title: string;
  }>;
}) {
  const uplinkChunks: Uint8Array[] = [];
  const uplinkArrived = Promise.withResolvers<void>();
  const dispatchedCommands: unknown[] = [];
  const sentThreadMessages: unknown[] = [];
  const systemNotes: string[] = [];
  const generateReplies: string[] = [];
  const toolOutputs: Array<{ readonly callId: string; readonly output: unknown }> = [];
  const execCalls: Array<{ readonly command: string; readonly args: ReadonlyArray<string> }> = [];
  const connectCalls: Array<{
    readonly config: VoiceProviderConfig;
    readonly callbacks: VoiceProviderCallbacks;
  }> = [];
  let closedCount = 0;

  const execCommand: NonNullable<VoiceToolsDeps["execCommand"]> = async (
    command,
    args,
    timeoutMs,
  ) => {
    execCalls.push({ command, args });
    if (options?.execCommand) {
      return options.execCommand(command, args, timeoutMs);
    }
    return { ok: true, stdout: "ok", stderr: "" } satisfies VoiceExecResult;
  };

  const fakeProviderLayer = Layer.succeed(
    RealtimeVoiceProvider,
    RealtimeVoiceProvider.of({
      id: "phonic-mock",
      connect: async (config, callbacks) => {
        connectCalls.push({ config, callbacks });
        const connection: VoiceProviderConnection = {
          sendAudio16k: (pcm) => {
            uplinkChunks.push(pcm);
            uplinkArrived.resolve();
          },
          sendToolOutput: (callId, output) => {
            toolOutputs.push({ callId, output });
          },
          sendSystemNote: (text) => {
            systemNotes.push(text);
          },
          generateReply: (text) => {
            generateReplies.push(text);
          },
          close: () => {
            closedCount += 1;
          },
        };
        queueMicrotask(() => {
          callbacks.onReady({ provider: "phonic-mock", model: "phonic-1" });
        });
        return connection;
      },
    }),
  );

  const depsLayer = makeTestDepsLayer(fakeProviderLayer, dispatchedCommands, {
    sentThreadMessages,
    ...(options?.threads ? { threads: options.threads } : {}),
  });

  return {
    layer: Layer.mergeAll(
      TalkToFleetService.layerWith({ execCommand }).pipe(Layer.provide(depsLayer)),
      NodeHttpServer.layerTest,
    ),
    uplinkChunks,
    uplinkArrived,
    dispatchedCommands,
    sentThreadMessages,
    systemNotes,
    generateReplies,
    toolOutputs,
    execCalls,
    connectCalls,
    get closedCount() {
      return closedCount;
    },
  };
}

function makeWsRouter(talkToFleet: TalkToFleetService["Service"]) {
  return HttpRouter.add(
    "GET",
    "/ws/talk-to-fleet",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const socket = yield* request.upgrade;
      yield* talkToFleet.runSocket(socket).pipe(Effect.scoped);
      return HttpServerResponse.empty();
    }),
  );
}

it.live(
  "routes audio frames, executes tools, handles barge-in interrupts, dispatches approvals, and replays missed events on reconnect",
  () => {
    const uplinkChunks: Uint8Array[] = [];
    const uplinkArrived = Promise.withResolvers<void>();
    const dispatchedCommands: unknown[] = [];
    const systemNotes: string[] = [];
    const toolOutputs: Array<{ readonly callId: string; readonly output: unknown }> = [];
    let capturedConfig: VoiceProviderConfig | null = null;
    let activeCallbacks: VoiceProviderCallbacks | null = null;
    let closedCount = 0;

    const fakeProviderLayer = Layer.succeed(
      RealtimeVoiceProvider,
      RealtimeVoiceProvider.of({
        id: "phonic-mock",
        connect: async (config, callbacks) => {
          capturedConfig = config;
          activeCallbacks = callbacks;
          const connection: VoiceProviderConnection = {
            sendAudio16k: (pcm) => {
              uplinkChunks.push(pcm);
              uplinkArrived.resolve();
            },
            sendToolOutput: (callId, output) => {
              toolOutputs.push({ callId, output });
            },
            sendSystemNote: (text) => {
              systemNotes.push(text);
            },
            generateReply: () => {},
            close: () => {
              closedCount += 1;
            },
          };
          queueMicrotask(() => {
            callbacks.onReady({ provider: "phonic-mock", model: "phonic-1" });
          });
          return connection;
        },
      }),
    );

    const depsLayer = makeTestDepsLayer(fakeProviderLayer, dispatchedCommands);

    const program = Effect.gen(function* () {
      const talkToFleet = yield* TalkToFleetService;
      const routes = HttpRouter.add(
        "GET",
        "/ws/talk-to-fleet",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const socket = yield* request.upgrade;
          yield* talkToFleet.runSocket(socket).pipe(Effect.scoped);
          return HttpServerResponse.empty();
        }),
      );
      yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
      const server = yield* HttpServer.HttpServer;
      const address = server.address as NetAddress.InetAddress;
      const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
      const url = `ws://${host}:${address.port}/ws/talk-to-fleet`;

      yield* Effect.promise(async () => {
        const client1 = connectClient(url, { type: "config", greet: true });
        try {
          const ready = await client1.nextEvent();
          expect(ready.type).toBe("ready");
          if (ready.type !== "ready") throw new Error("Expected ready event");
          const sessionId = ready.sessionId;
          expect(ready.provider).toBe("phonic-mock");
          expect(capturedConfig?.intelligenceLevel).toBeUndefined();

          const snapshot = await client1.nextEvent();
          expect(snapshot.type).toBe("briefing_snapshot");
          if (snapshot.type === "briefing_snapshot") {
            expect(snapshot.text).toContain("Focus: Test suite");
          }

          const initialPhase = await client1.nextEvent();
          expect(initialPhase).toMatchObject({ type: "phase", phase: "listening" });

          // Uplink 16kHz PCM frame
          const uplink = encodeTalkToFleetAudioFrame(
            TALK_TO_FLEET_FRAME_CLIENT_AUDIO,
            0,
            new Uint8Array([1, 2, 3, 4]),
          );
          client1.socket.send(uplink);
          await uplinkArrived.promise;
          expect(uplinkChunks.length).toBe(1);
          expect(Array.from(uplinkChunks[0]!)).toEqual([1, 2, 3, 4]);

          // Downlink 24kHz audio + speaking turnId bump
          activeCallbacks?.onAssistantSpeakingChanged(true);
          expect(await client1.nextEvent()).toMatchObject({ type: "phase", phase: "speaking" });
          activeCallbacks?.onAudio(new Uint8Array([9, 8, 7, 6]));
          const audioFrame = await client1.next();
          expect(audioFrame.kind).toBe("audio");
          if (audioFrame.kind === "audio") {
            expect(audioFrame.turnId).toBe(2);
            expect(Array.from(audioFrame.pcm)).toEqual([9, 8, 7, 6]);
          }

          // User barge-in emits interrupt with new turnId
          activeCallbacks?.onUserInterrupted();
          const interrupt = await client1.nextEvent();
          expect(interrupt).toMatchObject({ type: "interrupt", turnId: 3 });
          expect(await client1.nextEvent()).toMatchObject({ type: "phase", phase: "listening" });

          // Client explicit interrupt_assistant drops pending turn audio and resets phase
          client1.socket.send(JSON.stringify({ type: "interrupt_assistant" }));
          const clientInterrupt = await client1.nextEvent();
          expect(clientInterrupt).toMatchObject({ type: "interrupt", turnId: 4 });
          expect(await client1.nextEvent()).toMatchObject({ type: "phase", phase: "listening" });

          // Tool call emits running & done cards and posts output back to provider
          activeCallbacks?.onToolCall("call-1", "browne_threads", { action: "list" });
          const thinkingPhase = await client1.nextEvent();
          expect(thinkingPhase).toMatchObject({ type: "phase", phase: "thinking" });
          const statusDetail = await client1.nextEvent();
          expect(statusDetail).toMatchObject({ type: "status_detail" });
          const runningCard = await client1.nextEvent();
          expect(runningCard).toMatchObject({
            type: "card",
            card: { kind: "tool", id: "tool:call-1", status: "running" },
          });
          const doneCard = await client1.nextEvent();
          expect(doneCard).toMatchObject({
            type: "card",
            card: { kind: "tool", id: "tool:call-1", status: "done" },
          });
          const clearDetail = await client1.nextEvent();
          expect(clearDetail).toMatchObject({ type: "status_detail", message: null });
          expect(toolOutputs.length).toBe(1);

          // Disconnect without hangup, trigger an event while offline, and reconnect with lastEventSeq
          const lastSeqBeforeDrop = clearDetail.seq;
          const closedClient1 = Promise.withResolvers<void>();
          client1.socket.addEventListener("close", () => closedClient1.resolve(), { once: true });
          client1.socket.close();
          await closedClient1.promise;
          expect(closedCount).toBe(0);

          activeCallbacks?.onTranscript("fleet", "Missed while offline");

          const client2 = connectClient(url, {
            type: "config",
            sessionId,
            lastEventSeq: lastSeqBeforeDrop,
          });
          try {
            const readyResume = await client2.nextEvent();
            expect(readyResume).toMatchObject({
              type: "ready",
              sessionId,
              resumed: "attached",
            });
            const replayedTranscript = await client2.nextEvent();
            expect(replayedTranscript).toMatchObject({
              type: "transcript",
              speaker: "fleet",
              delta: "Missed while offline",
            });
            const phaseAfterResume = await client2.nextEvent();
            expect(phaseAfterResume.type).toBe("phase");

            // Approve action over WebSocket dispatches orchestrator command directly
            client2.socket.send(
              JSON.stringify({
                type: "approve",
                threadId: "thread-1",
                requestId: "req-1",
                decision: "accept",
              }),
            );
            const approvedCard = await client2.nextEvent();
            expect(approvedCard).toMatchObject({
              type: "card",
              card: { kind: "approval", requestId: "req-1", status: "approved" },
            });
            expect(dispatchedCommands[0]).toMatchObject({
              type: "runtime-request.respond",
              threadId: ThreadId.make("thread-1"),
              requestId: RuntimeRequestId.make("req-1"),
              decision: "accept",
            });
            expect(systemNotes.some((n) => n.includes("approved request"))).toBe(true);

            // Hangup terminates session and closes provider
            client2.socket.send(JSON.stringify({ type: "hangup" }));
            const ended = await client2.nextEvent();
            expect(ended).toMatchObject({ type: "session_ended", reason: "hangup" });
            expect(closedCount).toBe(1);
          } finally {
            client2.socket.close();
          }
        } finally {
          client1.socket.close();
        }
      });
    });

    return program.pipe(
      Effect.provide(
        Layer.mergeAll(
          TalkToFleetService.layer.pipe(Layer.provide(depsLayer)),
          NodeHttpServer.layerTest,
        ),
      ),
    );
  },
);

it.effect(
  "writes SOCKET_HEARTBEAT_FRAME every SOCKET_HEARTBEAT_INTERVAL until the socket closes",
  () =>
    Effect.gen(function* () {
      const talkToFleet = yield* TalkToFleetService;
      const written: Array<string | Uint8Array | Socket.CloseEvent> = [];
      const socket = Socket.make({
        reader: Effect.succeed({
          pull: Effect.never,
          upgrade: () => Effect.void,
        }),
        writer: Effect.succeed({
          write: (chunk) => Effect.sync(() => void written.push(chunk)),
          writeAll: (chunks) => Effect.sync(() => void written.push(...chunks)),
        }),
      });

      const socketFiber = yield* talkToFleet
        .runSocket(socket)
        .pipe(Effect.scoped, Effect.forkChild);

      yield* TestClock.adjust(0);
      yield* TestClock.adjust(SOCKET_HEARTBEAT_INTERVAL);
      yield* TestClock.adjust(0);
      yield* TestClock.adjust(SOCKET_HEARTBEAT_INTERVAL);
      yield* TestClock.adjust(0);
      expect(written).toEqual([SOCKET_HEARTBEAT_FRAME, SOCKET_HEARTBEAT_FRAME]);

      yield* Fiber.interrupt(socketFiber);
      yield* TestClock.adjust(SOCKET_HEARTBEAT_INTERVAL);
      yield* TestClock.adjust(0);
      expect(written).toHaveLength(2);
    }).pipe(
      Effect.provide(
        TalkToFleetService.layer.pipe(
          Layer.provide(
            makeTestDepsLayer(
              Layer.succeed(
                RealtimeVoiceProvider,
                RealtimeVoiceProvider.of({
                  id: "phonic-mock",
                  connect: () => Promise.reject(new Error("unused")),
                }),
              ),
            ),
          ),
        ),
      ),
    ),
);

it.live("handles live reattach with pendingOfflineNotes and deduplicates repeated noteIds", () => {
  const h = makeTestHarness();

  const program = Effect.gen(function* () {
    const talkToFleet = yield* TalkToFleetService;
    yield* Layer.build(
      HttpRouter.serve(makeWsRouter(talkToFleet), { disableLogger: true, disableListenLog: true }),
    );
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
    const url = `ws://${host}:${address.port}/ws/talk-to-fleet`;

    yield* Effect.promise(async () => {
      const client1 = connectClient(url, { type: "config", greet: true });
      try {
        const ready = await client1.nextEvent();
        if (ready.type !== "ready") throw new Error("Expected ready");
        const sessionId = ready.sessionId;
        await client1.nextEvent(); // briefing_snapshot
        const initialPhase = await client1.nextEvent(); // phase

        const closed1 = Promise.withResolvers<void>();
        client1.socket.addEventListener("close", () => closed1.resolve(), { once: true });
        client1.socket.close();
        await closed1.promise;

        const client2 = connectClient(url, {
          type: "config",
          sessionId,
          lastEventSeq: initialPhase.seq,
          pendingOfflineNotes: [
            {
              id: "note-1",
              text: "Check Mike Meukens status",
              createdAt: "2026-12-05T21:10:00.000Z",
            },
          ],
        });
        try {
          expect(await client2.nextEvent()).toMatchObject({
            type: "ready",
            sessionId,
            resumed: "attached",
          });
          expect(await client2.nextEvent()).toMatchObject({ type: "phase", phase: "listening" });
          expect(await client2.nextEvent()).toMatchObject({
            type: "transcript",
            id: "offline-note:note-1",
            speaker: "you",
            delta: "Check Mike Meukens status",
          });
          expect(await client2.nextEvent()).toMatchObject({
            type: "offline_note_ack",
            noteId: "note-1",
            status: "injected",
          });
          expect(h.generateReplies).toHaveLength(1);
          expect(h.generateReplies[0]).toContain("Check Mike Meukens status");

          // Sending the exact same noteId again is deduplicated idempotently.
          client2.socket.send(
            JSON.stringify({
              type: "offline_note",
              noteId: "note-1",
              text: "Check Mike Meukens status",
              createdAt: "2026-12-05T21:10:00.000Z",
              mode: "inject",
            }),
          );
          expect(await client2.nextEvent()).toMatchObject({
            type: "offline_note_ack",
            noteId: "note-1",
            status: "injected",
            detail: "Already processed",
          });
          expect(h.generateReplies).toHaveLength(1);
        } finally {
          client2.socket.close();
        }
      } finally {
        client1.socket.close();
      }
    });
  });

  return program.pipe(Effect.provide(h.layer));
});

it.live("auto-reseeds expired session with resumeContext and pendingOfflineNotes", () => {
  const h = makeTestHarness();

  const program = Effect.gen(function* () {
    const talkToFleet = yield* TalkToFleetService;
    yield* Layer.build(
      HttpRouter.serve(makeWsRouter(talkToFleet), { disableLogger: true, disableListenLog: true }),
    );
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
    const url = `ws://${host}:${address.port}/ws/talk-to-fleet`;

    yield* Effect.promise(async () => {
      const clientWithNotes = connectClient(url, {
        type: "config",
        sessionId: "expired-sess-1",
        lastEventSeq: 12,
        greet: false,
        resumeContext: [
          { speaker: "you", text: "Find Mike Meukens" },
          { speaker: "fleet", text: "Checking his last message now" },
        ],
        pendingOfflineNotes: [
          {
            id: "n-reseed-1",
            text: "Ask MaxBook for his last mail",
            createdAt: "2026-12-05T21:12:00.000Z",
          },
        ],
      });
      try {
        const ready = await clientWithNotes.nextEvent();
        expect(ready).toMatchObject({ type: "ready", resumed: "reseeded" });
        expect(h.connectCalls[0]?.config.welcomeMessage).toBeNull();
        expect(h.connectCalls[0]?.config.systemPrompt).toContain("Find Mike Meukens");
        expect(h.connectCalls[0]?.config.systemPrompt).toContain("Ask MaxBook for his last mail");

        expect(await clientWithNotes.nextEvent()).toMatchObject({ type: "briefing_snapshot" });
        expect(await clientWithNotes.nextEvent()).toMatchObject({
          type: "phase",
          phase: "listening",
        });
        expect(await clientWithNotes.nextEvent()).toMatchObject({
          type: "transcript",
          id: "offline-note:n-reseed-1",
          speaker: "you",
          delta: "Ask MaxBook for his last mail",
        });
        expect(await clientWithNotes.nextEvent()).toMatchObject({
          type: "offline_note_ack",
          noteId: "n-reseed-1",
          status: "injected",
        });
        expect(h.generateReplies).toHaveLength(1);
      } finally {
        clientWithNotes.socket.close();
      }

      const clientContextOnly = connectClient(url, {
        type: "config",
        sessionId: "expired-sess-2",
        lastEventSeq: 5,
        greet: false,
        resumeContext: [{ speaker: "you", text: "Earlier turn before tunnel" }],
      });
      try {
        const ready2 = await clientContextOnly.nextEvent();
        expect(ready2).toMatchObject({ type: "ready", resumed: "reseeded" });
        expect(h.connectCalls[1]?.config.welcomeMessage).toBe("Ik ben er weer.");
        expect(h.connectCalls[1]?.config.systemPrompt).toContain("Earlier turn before tunnel");
      } finally {
        clientContextOnly.socket.close();
      }
    });
  });

  return program.pipe(Effect.provide(h.layer));
});

it.live("handles live offline_note inject/capture and allows retry after capture failure", () => {
  let captureAttempts = 0;
  const h = makeTestHarness({
    execCommand: async () => {
      captureAttempts += 1;
      if (captureAttempts === 1) {
        return { ok: false, stdout: "", stderr: "ssh timeout" };
      }
      return { ok: true, stdout: "remembered", stderr: "" };
    },
  });

  const program = Effect.gen(function* () {
    const talkToFleet = yield* TalkToFleetService;
    yield* Layer.build(
      HttpRouter.serve(makeWsRouter(talkToFleet), { disableLogger: true, disableListenLog: true }),
    );
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
    const url = `ws://${host}:${address.port}/ws/talk-to-fleet`;

    yield* Effect.promise(async () => {
      const client = connectClient(url, { type: "config", greet: false });
      try {
        await client.nextEvent(); // ready
        await client.nextEvent(); // briefing_snapshot
        await client.nextEvent(); // phase

        client.socket.send(
          JSON.stringify({
            type: "offline_note",
            noteId: "live-inject",
            text: "Call Bob back",
            createdAt: "2026-12-05T21:14:00.000Z",
            mode: "inject",
          }),
        );
        expect(await client.nextEvent()).toMatchObject({
          type: "transcript",
          id: "offline-note:live-inject",
          speaker: "you",
          delta: "Call Bob back",
        });
        expect(await client.nextEvent()).toMatchObject({
          type: "offline_note_ack",
          noteId: "live-inject",
          status: "injected",
        });
        expect(h.generateReplies).toHaveLength(1);

        // First capture fails -> should NOT poison processedOfflineNoteIds so retry succeeds.
        client.socket.send(
          JSON.stringify({
            type: "offline_note",
            noteId: "live-cap-retry",
            text: "Save retryable fact",
            createdAt: "2026-12-05T21:15:00.000Z",
            mode: "capture",
          }),
        );
        const failedAck = await client.nextEvent();
        expect(failedAck).toMatchObject({
          type: "offline_note_ack",
          noteId: "live-cap-retry",
          status: "failed",
        });

        client.socket.send(
          JSON.stringify({
            type: "offline_note",
            noteId: "live-cap-retry",
            text: "Save retryable fact",
            createdAt: "2026-12-05T21:15:00.000Z",
            mode: "capture",
          }),
        );
        expect(await client.nextEvent()).toMatchObject({
          type: "offline_note_ack",
          noteId: "live-cap-retry",
          status: "captured",
        });
        expect(h.execCalls).toHaveLength(2);
      } finally {
        client.socket.close();
      }
    });
  });

  return program.pipe(Effect.provide(h.layer));
});

it.live(
  "captureOfflineNote service method routes capture, thread delivery, validation, and duplicate idempotency",
  () => {
    const threadId = ThreadId.make("thread-42");
    const projectId = ProjectId.make("proj-1");
    const h = makeTestHarness({
      threads: [{ id: threadId, projectId, title: "Mike investigation" }],
    });

    const program = Effect.gen(function* () {
      const talkToFleet = yield* TalkToFleetService;

      const emptyRes = yield* talkToFleet.captureOfflineNote({
        noteId: "e-1",
        text: "   ",
        createdAt: "2026-12-05T21:20:00.000Z",
      });
      expect(emptyRes).toEqual({
        ok: false,
        noteId: "e-1",
        destination: "capture",
        detail: "Empty note.",
      });
      expect(h.execCalls).toHaveLength(0);

      const capRes = yield* talkToFleet.captureOfflineNote({
        noteId: "c-1",
        text: "Mike got lost near Leuven",
        createdAt: "2026-12-05T21:20:01.000Z",
        target: "capture",
      });
      expect(capRes).toEqual({
        ok: true,
        noteId: "c-1",
        destination: "capture",
      });
      expect(h.execCalls).toHaveLength(1);
      expect(h.execCalls[0]?.args.join(" ")).toContain("remember.py");

      const dupRes = yield* talkToFleet.captureOfflineNote({
        noteId: "c-1",
        text: "Mike got lost near Leuven",
        createdAt: "2026-12-05T21:20:01.000Z",
        target: "capture",
      });
      expect(dupRes).toEqual({
        ok: true,
        noteId: "c-1",
        destination: "capture",
        duplicate: true,
      });
      expect(h.execCalls).toHaveLength(1);

      const threadRes = yield* talkToFleet.captureOfflineNote({
        noteId: "t-1",
        text: "Note for thread",
        createdAt: "2026-12-05T21:20:02.000Z",
        target: "thread",
        threadId,
      });
      expect(threadRes).toEqual({
        ok: true,
        noteId: "t-1",
        destination: "thread",
      });
      expect(h.sentThreadMessages).toHaveLength(1);
      expect(h.sentThreadMessages[0]).toMatchObject({
        threadId,
        text: "Note for thread",
      });
    });

    return program.pipe(Effect.provide(h.layer));
  },
);
