import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  getEnvironmentTalkToFleetStreamUrl,
  sendEnvironmentTalkToFleetOfflineNote,
} from "@t3tools/client-runtime/voice-input";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  TalkToFleetServerEvent,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { msg } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { makeMutable } from "react-native-reanimated";

import { m } from "../../i18n/messages";
import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
} from "../../lib/audioSession";
import { uuidv4 } from "../../lib/uuid";
import { getVoiceCallNativeBridge } from "../../native/voiceCall";
import { getLocalVoiceTranscriber } from "../../native/voiceTranscription";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { environmentSession, sessionHasScope } from "../../state/session";
import { voiceInputAtom } from "../voice-input/VoiceInputProvider";
import { runSpeech } from "../voice-input/voiceDestination";
import {
  buildResumeContextFromTranscript,
  loadTalkToFleetCachedBriefing,
  loadTalkToFleetOfflineNotes,
  normalizeOfflineNoteText,
  saveTalkToFleetCachedBriefing,
  saveTalkToFleetOfflineNotes,
  type TalkToFleetOfflineNote,
} from "./talkToFleetOfflineStore";
import {
  TALK_TO_FLEET_DROP_CUE_DELAY_MS,
  TALK_TO_FLEET_GIVE_UP_MS,
  TALK_TO_FLEET_RECONNECT_DELAYS_MS,
  type TalkToFleetState,
  createInitialTalkToFleetState,
  dismissOfflineNoteState,
  enqueueOfflineNoteState,
  isTalkToFleetActivePhase,
  reduceTalkToFleetEvent,
  retargetQueuedNotesForBackgroundCapture,
  updateOfflineNoteState,
} from "./talkToFleetState";

const WAVEFORM_BAR_COUNT = 16;
const decodeServerEvent = Schema.decodeUnknownSync(Schema.fromJsonString(TalkToFleetServerEvent));

export const talkToFleetCurrentRouteAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:talk-to-fleet:route"),
);

export function setTalkToFleetCurrentRouteName(routeName: string | null): void {
  if (appAtomRegistry.get(talkToFleetCurrentRouteAtom) !== routeName) {
    appAtomRegistry.set(talkToFleetCurrentRouteAtom, routeName);
  }
}

export interface StartTalkToFleetOptions {
  readonly environmentId?: EnvironmentId;
  readonly threadId?: string;
}

function createTalkToFleetController(registry: AtomRegistry.AtomRegistry) {
  const bridge = getVoiceCallNativeBridge();
  const initialPrefs = AsyncResult.getOrElse(registry.get(mobilePreferencesAtom), () => null);
  let state: TalkToFleetState = createInitialTalkToFleetState({
    speaker: initialPrefs?.talkToFleetSpeaker ?? true,
    showCaptions: initialPrefs?.talkToFleetShowCaptions ?? true,
  });

  const audioLevels = makeMutable<ReadonlyArray<number>>(Array<number>(WAVEFORM_BAR_COUNT).fill(0));
  let latestLevels = Array<number>(WAVEFORM_BAR_COUNT).fill(0);

  const listeners = new Set<() => void>();
  let audioToken: ReturnType<typeof acquireAudioSession> | null = null;
  let audioHoldForOfflineOnly = false;
  let keepAwakeHeld = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let dropCueTimer: ReturnType<typeof setTimeout> | null = null;
  let dropCuePlayed = false;
  let reconnectAttempt = 0;
  let reconnectDialInFlight = false;
  let disconnectedAtMs: number | null = null;
  let intentionalStop = false;
  let activeStartSequence = 0;
  let flushingBackgroundNotes = false;
  let activeTranscriptionAbort: AbortController | null = null;
  let sentInConfigNoteIds = new Set<string>();
  const hydratedEnvIds = new Set<EnvironmentId>();

  const setState = (next: TalkToFleetState) => {
    state = next;
    for (const listener of listeners) {
      listener();
    }
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const clearDropCueTimer = () => {
    if (dropCueTimer !== null) {
      clearTimeout(dropCueTimer);
      dropCueTimer = null;
    }
  };

  const resetAudioLevels = () => {
    latestLevels = Array<number>(WAVEFORM_BAR_COUNT).fill(0);
    audioLevels.set(latestLevels);
  };

  const releaseHoldResources = () => {
    clearReconnectTimer();
    clearDropCueTimer();
    resetAudioLevels();
    audioHoldForOfflineOnly = false;
    if (keepAwakeHeld) {
      keepAwakeHeld = false;
      void deactivateKeepAwake("talk-to-fleet").catch(() => {});
    }
    const token = audioToken;
    audioToken = null;
    if (token) {
      void releaseAudioSession(token).catch(() => {});
    }
  };

  const persistOfflineNotesForEnv = (
    primaryEnvId: EnvironmentId | null,
    notes: ReadonlyArray<TalkToFleetOfflineNote>,
  ) => {
    const byEnv = new Map<EnvironmentId, TalkToFleetOfflineNote[]>();
    if (primaryEnvId) {
      byEnv.set(primaryEnvId, []);
    }
    for (const note of notes) {
      const envId = note.environmentId as EnvironmentId;
      const bucket = byEnv.get(envId) ?? [];
      bucket.push(note);
      byEnv.set(envId, bucket);
    }
    for (const [envId, envNotes] of byEnv.entries()) {
      void saveTalkToFleetOfflineNotes(envId, envNotes);
    }
  };

  const resolveConnectedEnvironment = (preferredId?: EnvironmentId) => {
    const presentations = registry.get(environmentPresentations.presentationsAtom);
    if (preferredId) {
      const preferred = presentations.get(preferredId);
      if (
        preferred?.connection.phase === "connected" &&
        sessionHasScope(
          registry.get(environmentSession.sessionStateAtom(preferredId)),
          AuthOrchestrationOperateScope,
        )
      ) {
        const prepared = Option.getOrNull(
          registry.get(environmentSession.preparedConnectionValueAtom(preferredId)),
        );
        if (prepared) return { environmentId: preferredId, prepared };
      }
    }
    for (const [id, presentation] of presentations.entries()) {
      if (presentation.connection.phase !== "connected") continue;
      if (
        !sessionHasScope(
          registry.get(environmentSession.sessionStateAtom(id)),
          AuthOrchestrationOperateScope,
        )
      ) {
        continue;
      }
      const prepared = Option.getOrNull(
        registry.get(environmentSession.preparedConnectionValueAtom(id)),
      );
      if (prepared) return { environmentId: id, prepared };
    }
    return null;
  };

  const isLiveSocketReadyPhase = (phase: TalkToFleetState["phase"]) =>
    phase === "listening" || phase === "thinking" || phase === "speaking";

  const resetSendingNotesToQueued = (current: TalkToFleetState): TalkToFleetState => {
    const hasSending = current.offlineNotes.some((note) => note.status === "sending");
    if (!hasSending) return current;
    return {
      ...current,
      offlineNotes: current.offlineNotes.map((note) =>
        note.status === "sending" ? { ...note, status: "queued" } : note,
      ),
    };
  };

  const sendPendingLiveNotes = () => {
    if (!state.sessionId || !isLiveSocketReadyPhase(state.phase)) return;
    let next = state;
    let changed = false;
    for (const note of state.offlineNotes) {
      if (note.status !== "queued") continue;
      if (state.environmentId && note.environmentId !== state.environmentId) continue;
      if (sentInConfigNoteIds.has(note.id)) {
        next = updateOfflineNoteState(next, note.id, { status: "sending" });
        changed = true;
        continue;
      }
      bridge.sendControl(
        JSON.stringify({
          type: "offline_note",
          noteId: note.id,
          text: note.text,
          createdAt: note.createdAt,
          mode: "inject",
        }),
      );
      next = updateOfflineNoteState(next, note.id, { status: "sending" });
      changed = true;
    }
    if (changed) {
      setState(next);
    }
  };

  const flushBackgroundOfflineNotes = async () => {
    if (flushingBackgroundNotes || isTalkToFleetActivePhase(state.phase)) {
      return;
    }
    flushingBackgroundNotes = true;
    try {
      while (!isTalkToFleetActivePhase(state.phase)) {
        const nextNote = state.offlineNotes.find((note) => note.status === "queued");
        if (!nextNote) break;
        const targetEnvId = nextNote.environmentId as EnvironmentId;
        const resolved = resolveConnectedEnvironment(targetEnvId);
        if (!resolved || resolved.environmentId !== targetEnvId) {
          break;
        }
        setState(
          updateOfflineNoteState(state, nextNote.id, { status: "sending", detail: undefined }),
        );
        try {
          const result = await runSpeech(
            sendEnvironmentTalkToFleetOfflineNote(resolved.prepared, {
              noteId: nextNote.id,
              text: nextNote.text,
              createdAt: nextNote.createdAt,
              target: "capture",
            }),
          );
          const updated = updateOfflineNoteState(state, nextNote.id, {
            status: result.ok ? "sent" : "failed",
            detail: result.detail,
          });
          setState(updated);
          persistOfflineNotesForEnv(targetEnvId, updated.offlineNotes);
          if (!result.ok) {
            break;
          }
        } catch (error) {
          const updated = updateOfflineNoteState(state, nextNote.id, {
            status: "failed",
            detail:
              error instanceof Error ? error.message : m(msg("Could not deliver offline note.")),
          });
          setState(updated);
          persistOfflineNotesForEnv(targetEnvId, updated.offlineNotes);
          break;
        }
      }
    } finally {
      flushingBackgroundNotes = false;
    }
  };

  const hydrateEnvironment = async (envId: EnvironmentId, setAsPrimaryBriefing: boolean) => {
    if (hydratedEnvIds.has(envId)) return;
    hydratedEnvIds.add(envId);
    const [storedNotes, storedBriefing] = await Promise.all([
      loadTalkToFleetOfflineNotes(envId),
      loadTalkToFleetCachedBriefing(envId),
    ]);
    const existingIds = new Set(state.offlineNotes.map((note) => note.id));
    const mergedNotes = [
      ...storedNotes.filter((note) => !existingIds.has(note.id)),
      ...state.offlineNotes,
    ];
    const nextBriefing =
      storedBriefing && (setAsPrimaryBriefing || state.cachedBriefing === null)
        ? storedBriefing
        : state.cachedBriefing;
    if (mergedNotes.length !== state.offlineNotes.length || nextBriefing !== state.cachedBriefing) {
      setState({
        ...state,
        offlineNotes: mergedNotes,
        cachedBriefing: nextBriefing,
      });
    }
    if (!isTalkToFleetActivePhase(state.phase) && mergedNotes.some((n) => n.status === "queued")) {
      void flushBackgroundOfflineNotes();
    }
  };

  const dialNativeSocket = async (
    targetEnvId: EnvironmentId,
    configPayload: Record<string, unknown>,
    sequence: number,
    threadId?: string,
  ) => {
    const resolved = resolveConnectedEnvironment(targetEnvId);
    if (!resolved) {
      throw new Error(m(msg("Environment disconnected before Talk to Fleet could connect.")));
    }
    const wsUrl = await runSpeech(
      getEnvironmentTalkToFleetStreamUrl(resolved.prepared, threadId ? { threadId } : undefined),
    );
    if (sequence !== activeStartSequence || intentionalStop) return;
    await bridge.start(wsUrl, JSON.stringify(configPayload), state.speaker);
  };

  const buildReconnectConfigPayload = (envId: EnvironmentId) => {
    const resumeContext = buildResumeContextFromTranscript(state.transcript);
    const pendingNotes = state.offlineNotes
      .filter(
        (note) =>
          note.environmentId === envId && (note.status === "queued" || note.status === "sending"),
      )
      .slice(-10);
    sentInConfigNoteIds = new Set(pendingNotes.map((note) => note.id));
    if (pendingNotes.length > 0) {
      let updated = state;
      for (const note of pendingNotes) {
        if (note.status === "queued") {
          updated = updateOfflineNoteState(updated, note.id, { status: "sending" });
        }
      }
      if (updated !== state) {
        setState(updated);
      }
    }
    return {
      type: "config",
      sessionId: state.sessionId,
      lastEventSeq: state.lastEventSeq,
      greet: false,
      ...(state.scopedThreadId ? { threadId: state.scopedThreadId } : {}),
      ...(resumeContext.length > 0 ? { resumeContext } : {}),
      ...(pendingNotes.length > 0
        ? {
            pendingOfflineNotes: pendingNotes.map((note) => ({
              id: note.id,
              text: note.text,
              createdAt: note.createdAt,
            })),
          }
        : {}),
    };
  };

  const dialReconnectSocket = async (envId: EnvironmentId, seq: number) => {
    if (intentionalStop || seq !== activeStartSequence || !state.sessionId) return;
    if (reconnectDialInFlight) return;
    reconnectDialInFlight = true;
    try {
      const payload = buildReconnectConfigPayload(envId);
      await dialNativeSocket(envId, payload, seq, state.scopedThreadId ?? undefined);
    } catch {
      reconnectDialInFlight = false;
      sentInConfigNoteIds.clear();
      setState(resetSendingNotesToQueued(state));
      scheduleReconnect();
    }
  };

  const scheduleReconnect = () => {
    if (intentionalStop || !state.sessionId || !state.environmentId) return;
    const now = Date.now();
    if (disconnectedAtMs === null) {
      disconnectedAtMs = now;
    }
    if (now - disconnectedAtMs >= TALK_TO_FLEET_GIVE_UP_MS) {
      clearDropCueTimer();
      sentInConfigNoteIds.clear();
      if (state.offlineRecording === "idle") {
        bridge.stop();
        releaseHoldResources();
      } else {
        clearReconnectTimer();
        audioHoldForOfflineOnly = true;
      }
      const next = resetSendingNotesToQueued(state);
      setState({
        ...next,
        phase: "error",
        sessionId: null,
        error: m(msg("Could not reconnect to Talk to Fleet.")),
      });
      return;
    }
    const delay =
      TALK_TO_FLEET_RECONNECT_DELAYS_MS[
        Math.min(reconnectAttempt, TALK_TO_FLEET_RECONNECT_DELAYS_MS.length - 1)
      ]!;
    reconnectAttempt += 1;
    setState({
      ...state,
      phase: "reconnecting",
      disconnectedSinceMs: disconnectedAtMs,
      statusDetail: dropCuePlayed
        ? m(msg("Connection lost. Reconnecting..."))
        : m(msg("Reconnecting...")),
    });
    clearReconnectTimer();
    const envId = state.environmentId;
    const seq = activeStartSequence;
    reconnectTimer = setTimeout(() => {
      void dialReconnectSocket(envId, seq);
    }, delay);
  };

  const finishOfflineVoiceNote = async () => {
    if (state.offlineRecording !== "recording") return;
    const abortController = new AbortController();
    activeTranscriptionAbort = abortController;
    setState({ ...state, offlineRecording: "transcribing", offlineNoteError: null });
    let uri: string | null = null;

    try {
      uri = await bridge.stopOfflineRecording();
      if (!uri) {
        setState({
          ...state,
          offlineRecording: "idle",
          offlineNoteError: m(
            msg("No speech captured. Try speaking a bit longer or type a quick note."),
          ),
        });
        return;
      }
      const transcriber = await getLocalVoiceTranscriber();
      if (!transcriber) {
        setState({
          ...state,
          offlineRecording: "idle",
          offlineNoteError: m(
            msg("On-device transcription requires iOS 26 or later. Type a quick note instead."),
          ),
        });
        return;
      }
      const prepared = await transcriber.prepare({ signal: abortController.signal });
      const rawTranscript = await prepared.transcribe(uri, { signal: abortController.signal });
      if (abortController.signal.aborted) {
        setState({ ...state, offlineRecording: "idle" });
        return;
      }
      const normalized = normalizeOfflineNoteText(rawTranscript);
      if (!normalized) {
        setState({
          ...state,
          offlineRecording: "idle",
          offlineNoteError: m(
            msg("Could not hear words in that recording. Try again or type a quick note."),
          ),
        });
        return;
      }
      const targetEnvId = state.environmentId ?? resolveConnectedEnvironment()?.environmentId;
      if (!targetEnvId) {
        setState({
          ...state,
          offlineRecording: "idle",
          offlineNoteError: m(
            msg("Connect to your Browne environment once before saving offline notes."),
          ),
        });
        return;
      }
      const note: TalkToFleetOfflineNote = {
        id: uuidv4(),
        text: normalized,
        createdAt: new Date().toISOString(),
        environmentId: targetEnvId,
        scopedThreadId: state.scopedThreadId,
        deliveryTarget: isTalkToFleetActivePhase(state.phase) ? "resume_call" : "capture",
        status: "queued",
      };
      bridge.playCue("note_saved");
      const next = enqueueOfflineNoteState(
        { ...state, offlineRecording: "idle", offlineNoteError: null },
        note,
      );
      setState(next);
      persistOfflineNotesForEnv(targetEnvId, next.offlineNotes);

      if (isLiveSocketReadyPhase(next.phase) && next.sessionId) {
        sendPendingLiveNotes();
      } else if (!isTalkToFleetActivePhase(next.phase)) {
        void flushBackgroundOfflineNotes();
      }
    } catch (error) {
      if (abortController.signal.aborted) {
        setState({ ...state, offlineRecording: "idle" });
      } else {
        setState({
          ...state,
          offlineRecording: "idle",
          offlineNoteError:
            error instanceof Error ? error.message : m(msg("Could not transcribe voice note.")),
        });
      }
    } finally {
      if (activeTranscriptionAbort === abortController) {
        activeTranscriptionAbort = null;
      }
      if (uri) {
        bridge.deleteTempRecording(uri);
      }
      if (audioHoldForOfflineOnly && !isTalkToFleetActivePhase(state.phase)) {
        bridge.stop();
        releaseHoldResources();
      }
    }
  };

  const cancelOfflineVoiceNote = () => {
    activeTranscriptionAbort?.abort();
    activeTranscriptionAbort = null;
    bridge.cancelOfflineRecording();
    if (state.offlineRecording !== "idle") {
      setState({ ...state, offlineRecording: "idle", offlineNoteError: null });
    }
    if (audioHoldForOfflineOnly && !isTalkToFleetActivePhase(state.phase)) {
      bridge.stop();
      releaseHoldResources();
    }
  };

  const startOfflineVoiceNote = async () => {
    if (!bridge.supportsOfflineRecording || state.offlineRecording !== "idle") return;
    setState({ ...state, offlineNoteError: null });
    try {
      if (!audioToken || audioToken.released) {
        const token = acquireAudioSession("liveVoice", () => {
          cancelOfflineVoiceNote();
        });
        audioToken = token;
        audioHoldForOfflineOnly = !isTalkToFleetActivePhase(state.phase);
        await activateAudioSession(token);
      }
      bridge.playCue("note_start");
      await bridge.startOfflineRecording();
      setState({ ...state, offlineRecording: "recording", offlineNoteError: null });
    } catch (error) {
      if (audioHoldForOfflineOnly && !isTalkToFleetActivePhase(state.phase)) {
        bridge.stop();
        releaseHoldResources();
      }
      setState({
        ...state,
        offlineRecording: "idle",
        offlineNoteError:
          error instanceof Error ? error.message : m(msg("Could not start voice note recording.")),
      });
    }
  };

  const nativeSubscriptions = [
    bridge.addListener("onState", ({ state: nativeState }) => {
      if (nativeState === "connected") {
        reconnectAttempt = 0;
        reconnectDialInFlight = false;
        disconnectedAtMs = null;
        return;
      }
      if (nativeState === "ended") {
        reconnectDialInFlight = false;
        clearDropCueTimer();
        dropCuePlayed = false;
        sentInConfigNoteIds.clear();
        if (state.offlineRecording === "idle") {
          releaseHoldResources();
        } else {
          clearReconnectTimer();
          audioHoldForOfflineOnly = true;
        }
        if (state.phase !== "ended" && state.phase !== "error") {
          setState({
            ...resetSendingNotesToQueued(state),
            phase: "ended",
            sessionId: null,
            statusDetail: null,
            disconnectedSinceMs: null,
          });
        }
        return;
      }
      if (nativeState === "disconnected") {
        reconnectDialInFlight = false;
        sentInConfigNoteIds.clear();
        const resetState = resetSendingNotesToQueued(state);
        if (resetState !== state) {
          setState(resetState);
        }
        if (!intentionalStop && state.sessionId) {
          if (disconnectedAtMs === null) {
            disconnectedAtMs = Date.now();
          }
          if (dropCueTimer === null && !dropCuePlayed) {
            dropCueTimer = setTimeout(() => {
              dropCueTimer = null;
              if (!intentionalStop && state.phase === "reconnecting") {
                dropCuePlayed = true;
                bridge.playCue("disconnected");
                setState({
                  ...state,
                  statusDetail: m(msg("Connection lost. Reconnecting...")),
                });
              }
            }, TALK_TO_FLEET_DROP_CUE_DELAY_MS);
          }
          scheduleReconnect();
        } else {
          clearDropCueTimer();
          dropCuePlayed = false;
          if (state.offlineRecording === "idle") {
            releaseHoldResources();
          } else {
            clearReconnectTimer();
            audioHoldForOfflineOnly = true;
          }
          if (state.phase !== "error") {
            setState({
              ...state,
              phase: "ended",
              sessionId: null,
              statusDetail: null,
              disconnectedSinceMs: null,
            });
          }
        }
      }
    }),
    bridge.addListener("onEvent", ({ json }) => {
      try {
        const event = decodeServerEvent(json);
        if (event.type === "interrupt") {
          bridge.interruptPlayback();
        }
        const next = reduceTalkToFleetEvent(state, event);
        setState(next);
        if (event.type === "ready") {
          clearDropCueTimer();
          const shouldPlayReconnectCue = dropCuePlayed || event.resumed === "reseeded";
          dropCuePlayed = false;
          if (shouldPlayReconnectCue) {
            bridge.playCue("reconnected");
          }
          for (const noteId of sentInConfigNoteIds) {
            const currentNote = state.offlineNotes.find((n) => n.id === noteId);
            if (currentNote && currentNote.status === "queued") {
              setState(updateOfflineNoteState(state, noteId, { status: "sending" }));
            }
          }
        } else if (event.type === "phase" && isLiveSocketReadyPhase(event.phase)) {
          sendPendingLiveNotes();
          sentInConfigNoteIds.clear();
        } else if (
          event.type === "briefing_snapshot" &&
          next.cachedBriefing &&
          next.environmentId
        ) {
          void saveTalkToFleetCachedBriefing(next.environmentId, next.cachedBriefing);
        } else if (event.type === "offline_note_ack" && next.environmentId) {
          persistOfflineNotesForEnv(next.environmentId, next.offlineNotes);
        } else if (
          event.type === "session_ended" ||
          (event.type === "error" && !event.recoverable)
        ) {
          intentionalStop = true;
          clearDropCueTimer();
          dropCuePlayed = false;
          sentInConfigNoteIds.clear();
          if (state.offlineRecording === "idle") {
            bridge.stop();
            releaseHoldResources();
          } else {
            clearReconnectTimer();
            audioHoldForOfflineOnly = true;
          }
        }
      } catch {
        // ignore unrecognized server event frames
      }
    }),
    bridge.addListener("onOfflineLimit", () => {
      if (state.offlineRecording === "recording") {
        void finishOfflineVoiceNote();
      }
    }),
    bridge.addListener("onLevel", ({ level }) => {
      const clamped = Math.max(0, Math.min(1, level));
      latestLevels = [...latestLevels.slice(1), clamped];
      audioLevels.set(latestLevels);
    }),
    bridge.addListener("onRoute", ({ route }) => {
      setState({ ...state, route });
      if (state.sessionId && isTalkToFleetActivePhase(state.phase)) {
        bridge.sendControl(
          JSON.stringify({
            type: "playback_state",
            speaking: state.phase === "speaking",
            route,
          }),
        );
      }
    }),
    bridge.addListener("onError", ({ message }) => {
      if (!state.sessionId) {
        releaseHoldResources();
        setState({ ...state, phase: "error", error: message });
      } else {
        setState({ ...state, error: message });
      }
    }),
  ];

  const handlePresentationSnapshot = (
    presentations: ReadonlyMap<EnvironmentId, { readonly connection: { readonly phase: string } }>,
  ) => {
    for (const envId of presentations.keys()) {
      if (!hydratedEnvIds.has(envId)) {
        void hydrateEnvironment(envId, state.environmentId === envId);
      }
    }
    if (
      !intentionalStop &&
      state.phase === "reconnecting" &&
      state.environmentId &&
      state.sessionId &&
      resolveConnectedEnvironment(state.environmentId)?.environmentId === state.environmentId
    ) {
      clearReconnectTimer();
      reconnectAttempt = 0;
      const envId = state.environmentId;
      const seq = activeStartSequence;
      void dialReconnectSocket(envId, seq);
    } else if (!isTalkToFleetActivePhase(state.phase)) {
      if (state.offlineNotes.some((note) => note.status === "queued")) {
        void flushBackgroundOfflineNotes();
      }
    }
  };

  const presentationUnsubscribe = registry.subscribe(
    environmentPresentations.presentationsAtom,
    (presentations) => {
      handlePresentationSnapshot(presentations);
    },
  );
  queueMicrotask(() => {
    handlePresentationSnapshot(registry.get(environmentPresentations.presentationsAtom));
  });

  const start = async (options?: StartTalkToFleetOptions) => {
    if (!bridge.isSupported) {
      setState({
        ...state,
        phase: "error",
        error: m(
          msg("Talk to Fleet live audio requires the updated iOS native build on your Mac."),
        ),
      });
      return;
    }

    if (isTalkToFleetActivePhase(state.phase) && !options?.threadId) {
      return;
    }

    const sequence = ++activeStartSequence;
    intentionalStop = false;
    clearReconnectTimer();
    clearDropCueTimer();
    dropCuePlayed = false;
    reconnectAttempt = 0;
    reconnectDialInFlight = false;
    disconnectedAtMs = null;
    audioHoldForOfflineOnly = false;
    sentInConfigNoteIds.clear();

    const target = resolveConnectedEnvironment(options?.environmentId);
    if (!target) {
      const fallbackEnvId = options?.environmentId ?? state.environmentId;
      if (fallbackEnvId) {
        void hydrateEnvironment(fallbackEnvId, true);
      }
      setState({
        ...state,
        phase: "error",
        error: m(msg("Connect to your Browne environment first to use Talk to Fleet.")),
      });
      return;
    }

    await hydrateEnvironment(target.environmentId, true);
    if (sequence !== activeStartSequence || intentionalStop) return;

    // Cancel any active dictation recording cleanly before claiming full-duplex liveVoice.
    registry.get(voiceInputAtom).session.controller.cancel();

    const isManualErrorResume =
      state.phase === "error" && state.environmentId === target.environmentId;
    const resumeContext = isManualErrorResume
      ? buildResumeContextFromTranscript(state.transcript)
      : [];
    const pendingNotes = state.offlineNotes
      .filter(
        (note) =>
          note.environmentId === target.environmentId &&
          (note.status === "queued" || note.status === "sending"),
      )
      .slice(-10);

    if (!audioToken || audioToken.released) {
      const token = acquireAudioSession("liveVoice", () => {
        hangup();
      });
      audioToken = token;
    }

    let nextState: TalkToFleetState = {
      ...createInitialTalkToFleetState({
        speaker: state.speaker,
        showCaptions: state.showCaptions,
        offlineNotes: state.offlineNotes,
        cachedBriefing: state.cachedBriefing,
      }),
      phase: "connecting",
      environmentId: target.environmentId,
      scopedThreadId: options?.threadId ?? null,
      ...(isManualErrorResume ? { transcript: state.transcript, cards: state.cards } : {}),
    };
    if (pendingNotes.length > 0) {
      sentInConfigNoteIds = new Set(pendingNotes.map((note) => note.id));
      for (const note of pendingNotes) {
        if (note.status === "queued") {
          nextState = updateOfflineNoteState(nextState, note.id, { status: "sending" });
        }
      }
    }
    setState(nextState);

    try {
      if (audioToken) {
        await activateAudioSession(audioToken);
      }
      if (sequence !== activeStartSequence || intentionalStop) return;
      if (!keepAwakeHeld) {
        keepAwakeHeld = true;
        void activateKeepAwakeAsync("talk-to-fleet").catch(() => {});
      }
      const hasResumeData = resumeContext.length > 0 || pendingNotes.length > 0;
      await dialNativeSocket(
        target.environmentId,
        {
          type: "config",
          ...(options?.threadId ? { threadId: options.threadId } : {}),
          greet: !hasResumeData,
          ...(resumeContext.length > 0 ? { resumeContext } : {}),
          ...(pendingNotes.length > 0
            ? {
                pendingOfflineNotes: pendingNotes.map((note) => ({
                  id: note.id,
                  text: note.text,
                  createdAt: note.createdAt,
                })),
              }
            : {}),
        },
        sequence,
        options?.threadId,
      );
    } catch (error) {
      if (sequence !== activeStartSequence) return;
      sentInConfigNoteIds.clear();
      releaseHoldResources();
      bridge.stop();
      setState({
        ...resetSendingNotesToQueued(state),
        phase: "error",
        error: error instanceof Error ? error.message : m(msg("Failed to start Talk to Fleet.")),
      });
    }
  };

  const hangup = () => {
    intentionalStop = true;
    activeStartSequence += 1;
    reconnectDialInFlight = false;
    clearReconnectTimer();
    clearDropCueTimer();
    dropCuePlayed = false;
    sentInConfigNoteIds.clear();
    activeTranscriptionAbort?.abort();
    activeTranscriptionAbort = null;
    bridge.cancelOfflineRecording();
    if (state.sessionId) {
      bridge.sendControl(JSON.stringify({ type: "hangup" }));
    }
    bridge.stop();
    releaseHoldResources();
    const retargetedNotes = retargetQueuedNotesForBackgroundCapture(state.offlineNotes);
    persistOfflineNotesForEnv(state.environmentId, retargetedNotes);
    setState({
      ...state,
      phase: "ended",
      sessionId: null,
      statusDetail: null,
      error: null,
      offlineRecording: "idle",
      offlineNoteError: null,
      offlineNotes: retargetedNotes,
      disconnectedSinceMs: null,
    });
    if (retargetedNotes.some((note) => note.status === "queued")) {
      void flushBackgroundOfflineNotes();
    }
  };

  const newSession = () => {
    if (!isTalkToFleetActivePhase(state.phase)) {
      void start({
        environmentId: state.environmentId ?? undefined,
        threadId: state.scopedThreadId ?? undefined,
      });
      return;
    }
    setState({
      ...state,
      transcript: [],
      cards: [],
      error: null,
      statusDetail: m(msg("Starting fresh session...")),
    });
    bridge.sendControl(JSON.stringify({ type: "new_session" }));
  };

  const toggleMute = () => {
    const nextMuted = !state.muted;
    bridge.setMuted(nextMuted);
    setState({ ...state, muted: nextMuted });
  };

  const toggleSpeaker = () => {
    const nextSpeaker = !state.speaker;
    bridge.setSpeaker(nextSpeaker);
    setState({ ...state, speaker: nextSpeaker });
    void runAtomCommand(registry, saveMobilePreferences, {
      transform: () => ({ talkToFleetSpeaker: nextSpeaker }),
    }).catch(() => {});
  };

  const toggleCaptions = () => {
    const nextCaptions = !state.showCaptions;
    setState({ ...state, showCaptions: nextCaptions });
    void runAtomCommand(registry, saveMobilePreferences, {
      transform: () => ({ talkToFleetShowCaptions: nextCaptions }),
    }).catch(() => {});
  };

  const respondApproval = (threadId: string, requestId: string, decision: "accept" | "decline") => {
    bridge.sendControl(
      JSON.stringify({
        type: "approve",
        threadId,
        requestId,
        decision,
      }),
    );
  };

  const interruptAssistant = () => {
    if (!isTalkToFleetActivePhase(state.phase)) {
      return;
    }
    bridge.interruptPlayback();
    if (state.sessionId) {
      bridge.sendControl(JSON.stringify({ type: "interrupt_assistant" }));
    }
    setState({
      ...state,
      phase: "listening",
      statusDetail: null,
    });
  };

  const submitOfflineTextNote = (rawText: string) => {
    const normalized = normalizeOfflineNoteText(rawText);
    if (!normalized) return;
    const targetEnvId = state.environmentId ?? resolveConnectedEnvironment()?.environmentId;
    if (!targetEnvId) {
      setState({
        ...state,
        offlineNoteError: m(
          msg("Connect to your Browne environment once before saving offline notes."),
        ),
      });
      return;
    }
    const note: TalkToFleetOfflineNote = {
      id: uuidv4(),
      text: normalized,
      createdAt: new Date().toISOString(),
      environmentId: targetEnvId,
      scopedThreadId: state.scopedThreadId,
      deliveryTarget: isTalkToFleetActivePhase(state.phase) ? "resume_call" : "capture",
      status: "queued",
    };
    if (isTalkToFleetActivePhase(state.phase) && bridge.supportsCues) {
      bridge.playCue("note_saved");
    }
    const next = enqueueOfflineNoteState(state, note);
    setState(next);
    persistOfflineNotesForEnv(targetEnvId, next.offlineNotes);

    if (isLiveSocketReadyPhase(next.phase) && next.sessionId) {
      sendPendingLiveNotes();
    } else if (!isTalkToFleetActivePhase(next.phase)) {
      void flushBackgroundOfflineNotes();
    }
  };

  const retryOfflineNotes = () => {
    let next = state;
    let changed = false;
    for (const note of state.offlineNotes) {
      if (note.status === "failed") {
        next = updateOfflineNoteState(next, note.id, { status: "queued", detail: undefined });
        changed = true;
      }
    }
    if (!changed) return;
    setState(next);
    persistOfflineNotesForEnv(next.environmentId, next.offlineNotes);
    if (isLiveSocketReadyPhase(next.phase) && next.sessionId) {
      sendPendingLiveNotes();
    } else if (!isTalkToFleetActivePhase(next.phase)) {
      void flushBackgroundOfflineNotes();
    }
  };

  const dismissOfflineNote = (noteId: string) => {
    const target = state.offlineNotes.find((note) => note.id === noteId);
    const next = dismissOfflineNoteState(state, noteId);
    setState(next);
    persistOfflineNotesForEnv(
      (target?.environmentId as EnvironmentId | undefined) ?? state.environmentId,
      next.offlineNotes,
    );
  };

  const dispose = () => {
    intentionalStop = true;
    clearReconnectTimer();
    clearDropCueTimer();
    activeTranscriptionAbort?.abort();
    activeTranscriptionAbort = null;
    bridge.cancelOfflineRecording();
    bridge.stop();
    releaseHoldResources();
    presentationUnsubscribe();
    for (const sub of nativeSubscriptions) {
      sub.remove();
    }
  };

  return {
    audioLevels,
    isNativeSupported: bridge.isSupported,
    canRecordOfflineVoice: bridge.supportsOfflineRecording,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    start,
    hangup,
    newSession,
    toggleMute,
    toggleSpeaker,
    toggleCaptions,
    respondApproval,
    interruptAssistant,
    startOfflineVoiceNote,
    finishOfflineVoiceNote,
    cancelOfflineVoiceNote,
    submitOfflineTextNote,
    retryOfflineNotes,
    dismissOfflineNote,
    dispose,
  };
}

export const talkToFleetAtom = Atom.make((get) => {
  get.mount(mobilePreferencesAtom);
  const controller = createTalkToFleetController(get.registry);
  get.addFinalizer(() => controller.dispose());
  return controller;
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:talk-to-fleet"));

export function useTalkToFleet() {
  const controller = useAtomValue(talkToFleetAtom);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return {
    state,
    audioLevels: controller.audioLevels,
    isNativeSupported: controller.isNativeSupported,
    canRecordOfflineVoice: controller.canRecordOfflineVoice,
    start: controller.start,
    hangup: controller.hangup,
    newSession: controller.newSession,
    toggleMute: controller.toggleMute,
    toggleSpeaker: controller.toggleSpeaker,
    toggleCaptions: controller.toggleCaptions,
    respondApproval: controller.respondApproval,
    interruptAssistant: controller.interruptAssistant,
    startOfflineVoiceNote: controller.startOfflineVoiceNote,
    finishOfflineVoiceNote: controller.finishOfflineVoiceNote,
    cancelOfflineVoiceNote: controller.cancelOfflineVoiceNote,
    submitOfflineTextNote: controller.submitOfflineTextNote,
    retryOfflineNotes: controller.retryOfflineNotes,
    dismissOfflineNote: controller.dismissOfflineNote,
  };
}
