import { requireOptionalNativeModule } from "expo";
import type {
  VoiceCallCue,
  VoiceCallNativeBridge,
  VoiceCallNativeErrorEvent,
  VoiceCallNativeJsonEvent,
  VoiceCallNativeLevelEvent,
  VoiceCallNativeRouteEvent,
  VoiceCallNativeStateEvent,
} from "./voiceCall";

interface NativeVoiceCallModule {
  start(url: string, configJson: string, speaker: boolean): Promise<void>;
  stop(): void;
  setMuted(muted: boolean): void;
  setSpeaker(speaker: boolean): void;
  interruptPlayback(): void;
  sendControl(json: string): void;
  playCue?: (cue: VoiceCallCue) => void;
  startOfflineRecording?: () => Promise<void>;
  stopOfflineRecording?: () => Promise<string | null>;
  cancelOfflineRecording?: () => void;
  deleteTempRecording?: (uri: string) => void;
  addListener(
    event: "onState",
    listener: (payload: VoiceCallNativeStateEvent) => void,
  ): { remove(): void };
  addListener(
    event: "onEvent",
    listener: (payload: VoiceCallNativeJsonEvent) => void,
  ): { remove(): void };
  addListener(
    event: "onLevel",
    listener: (payload: VoiceCallNativeLevelEvent) => void,
  ): { remove(): void };
  addListener(
    event: "onRoute",
    listener: (payload: VoiceCallNativeRouteEvent) => void,
  ): { remove(): void };
  addListener(
    event: "onError",
    listener: (payload: VoiceCallNativeErrorEvent) => void,
  ): { remove(): void };
  addListener(event: "onOfflineLimit", listener: () => void): { remove(): void };
}

const native = requireOptionalNativeModule<NativeVoiceCallModule>("T3VoiceCall");

export function getVoiceCallNativeBridge(): VoiceCallNativeBridge {
  if (!native || typeof native.start !== "function") {
    return {
      isSupported: false,
      supportsCues: false,
      supportsOfflineRecording: false,
      async start() {
        throw new Error(
          "T3VoiceCall native module is not installed in this iOS build yet. Rebuild the iOS app on Mac to enable Talk to Fleet.",
        );
      },
      stop() {},
      setMuted() {},
      setSpeaker() {},
      interruptPlayback() {},
      sendControl() {},
      playCue() {},
      async startOfflineRecording() {
        throw new Error("Offline voice note recording is unavailable on this build.");
      },
      async stopOfflineRecording() {
        return null;
      },
      cancelOfflineRecording() {},
      deleteTempRecording() {},
      addListener() {
        return { remove() {} };
      },
    };
  }

  const supportsCues = typeof native.playCue === "function";
  const supportsOfflineRecording =
    typeof native.startOfflineRecording === "function" &&
    typeof native.stopOfflineRecording === "function" &&
    typeof native.cancelOfflineRecording === "function";

  return {
    isSupported: true,
    supportsCues,
    supportsOfflineRecording,
    start: (url, configJson, speaker) => native.start(url, configJson, speaker),
    stop: () => native.stop(),
    setMuted: (muted) => native.setMuted(muted),
    setSpeaker: (speaker) => native.setSpeaker(speaker),
    interruptPlayback: () => {
      if (typeof native.interruptPlayback === "function") {
        native.interruptPlayback();
      }
    },
    sendControl: (json) => native.sendControl(json),
    playCue: (cue) => {
      native.playCue?.(cue);
    },
    startOfflineRecording: async () => {
      if (!native.startOfflineRecording) {
        throw new Error(
          "Offline voice note recording requires the updated iOS native build on your Mac.",
        );
      }
      await native.startOfflineRecording();
    },
    stopOfflineRecording: async () => {
      if (!native.stopOfflineRecording) return null;
      return native.stopOfflineRecording();
    },
    cancelOfflineRecording: () => {
      native.cancelOfflineRecording?.();
    },
    deleteTempRecording: (uri) => {
      native.deleteTempRecording?.(uri);
    },
    addListener: ((event: string, listener: (payload: never) => void) => {
      try {
        return (
          native.addListener as unknown as (
            name: string,
            fn: (payload: never) => void,
          ) => { remove(): void }
        )(event, listener);
      } catch {
        return { remove() {} };
      }
    }) as VoiceCallNativeBridge["addListener"],
  };
}
