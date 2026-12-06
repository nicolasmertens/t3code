# Talk to Fleet: Offline Resilience & Continuity Specification

## 1. Scope & Explicit Non-Goals

Talk to Fleet is a live, bilingual (Dutch and English) speech-to-speech chief-of-staff assistant built inside Browne (`apps/server/src/voice` and `apps/mobile/src/features/talk-to-fleet`). When cellular reception drops mid-conversation (dead zones, tunnels, poor tower handoffs), the client and server cooperate to fail honestly, keep the user's audio session intact, capture follow-up thoughts offline, and smoothly resume or reseed the conversation when signal returns.

**Explicit non-goals:**

- **No on-device LLM failover:** Running Inkling 2 Mini (8.7-20 GB) or an equivalent bilingual chief-of-staff model inside the iOS app hits iOS Jetsam RAM limits and delivers degraded reasoning.
- **No local TTS or stitched STT -> LLM -> TTS voice-model failover:** Switching from Phonic speech-to-speech to a stitched Apple Speech + small local LLM + system TTS pipeline introduces 2-4s latency, robotic output, and broken turn-taking. When offline, Browne acknowledges the drop instead of faking a live assistant.
- **No speculative bulk background downloading:** Aggressively pulling deep email, wiki, or thread archives over a weakening cellular link competes with the live 16 kHz / 24 kHz PCM voice stream and causes premature dropouts. Only the existing bounded (`<= 26 KB`) briefing snapshot is pushed once per session start.

---

## 2. Drop Detection & Local Audio Cues (Earcons)

A silent dead socket causes the user to speak into a dead microphone for 15+ seconds before noticing.

- **Tightened Native Ping Watchdog (`T3VoiceCallModule.swift`):**
  - Ping interval reduced from 15s to **4 seconds**.
  - Each ping arms a dedicated **3-second pong deadline timer**. If no pong arrives within 3s while the active `URLSessionWebSocketTask` is still current and not intentionally stopped, native emits `"onError"` (`"Voice connection lost (ping timeout)"`), emits `"onState"` (`"disconnected"`), and tears down the dead socket cleanly without tearing down `AVAudioEngine`.
- **2.5-Second Debounce & Local Synthesized Earcons (`VoiceCallAudio.swift`):**
  - When `onState: "disconnected"` fires (from ping timeout, socket error, or unexpected close), `TalkToFleetProvider` arms a **2,500 ms** drop cue timer.
  - Micro-hiccups that recover inside 2.5s stay silent. If still disconnected at 2.5s, native plays a synthesized `"disconnected"` cue and the UI sets `statusDetail` to `"Connection lost. Reconnecting..."`.
  - Audio cues are synthesized in memory at 24 kHz Float32 with a 12 ms cosine fade-in/fade-out and played through a dedicated `cuePlayerNode` (`AVAudioPlayerNode`) attached to `AVAudioEngine.mainMixerNode` (avoiding collisions with `playerNode` turn flushes):
    - `disconnected`: 587 Hz (90 ms, amp 0.18), 30 ms gap, 440 Hz (140 ms, amp 0.18)
    - `reconnected`: 440 Hz (85 ms, amp 0.16), 25 ms gap, 587 Hz (120 ms, amp 0.16)
    - `note_start`: 523 Hz (80 ms, amp 0.15)
    - `note_saved`: 523 Hz (65 ms, amp 0.15), 25 ms gap, 659 Hz (95 ms, amp 0.15)

---

## 3. Offline "Finish Your Thought" Voice & Text Note Capture

When signal drops mid-thought, Nick can keep dictating locally without switching `AVAudioSession` owners or installing extra models.

- **Single-Owner Audio Engine Capture (`VoiceCallAudio.swift`):**
  - `T3VoiceCall` retains `liveVoice` `AVAudioSession` ownership across `reconnecting` and `error` states while Talk to Fleet is active or recording an offline note (never invoking `expo-audio` / `lazyVoiceRecorder`, which would disrupt Bluetooth/Speaker routing).
  - `startOfflineRecording()` lazily starts the engine if stopped, forces `muted = false`, and copies resampled 16 kHz Int16 mono PCM frames directly inside `handleCapturedBuffer` into `offlinePcmBuffer`, capped at **180 seconds** (`16,000 * 2 * 180 = 5,760,000` bytes). Reaching the cap triggers `onOfflineLimit`.
  - `stopOfflineRecording()` writes a 44-byte RIFF/WAVE header + PCM payload to `FileManager.default.temporaryDirectory` (`t3-offline-note-<UUID>.wav`) if at least 0.25s (`8,000` bytes) was captured, returning the `file://` URL.
- **On-Device Transcription (`AppleSpeechEngine.swift` via `voiceTranscription.ios.ts`):**
  - `TalkToFleetProvider` passes the temporary WAV file to `getLocalVoiceTranscriber()` (`AppleSpeechEngine` on iOS 26+) and always calls `bridge.deleteTempRecording(uri)` in a `finally` block (strictly scoped to `t3-offline-note-*` files inside `temporaryDirectory`).
  - If `supportsOfflineRecording` is false (older iOS native build) or Apple Speech is unavailable, a quick text input (`TextInput` + `"Queue note"`) in the Offline Continuity Card remains available as an immediate fallback.
- **Bounded Persistent SQLite Queue (`talkToFleetOfflineStore.ts`, `mobile-database.ts`):**
  - Stored in SQLite `client_cache` under `kind: "talk-to-fleet"`, keyed per `environmentId` (`offline-notes` and `briefing-snapshot`).
  - Up to **20** notes stored per environment (preserving all `queued`/`failed` notes plus up to 5 recent `sent` notes), normalized to `<= 1,000` chars each.
  - Any note left in `"sending"` state after an app crash or force-quit is automatically reset to `"queued"` on load.

---

## 4. Dual Delivery Paths on Reconnect

Queued notes take one of two paths depending on whether the call is still open when connectivity returns:

1. **Path A: Live WebSocket Injection (call open or reconnecting):**
   - On reconnect (`config` frame), `pendingOfflineNotes` carries queued notes directly into the server attach or reseed handler.
   - If a note finishes transcribing after the socket already reconnected, `TalkToFleetProvider` sends `{ type: "offline_note", noteId, text, createdAt, mode: "inject" }`.
   - The server dedupes by `noteId`, appends a user transcript bubble (`offline-note:<noteId>`), feeds the note into Phonic via `generateReply` (when listening) or `sendSystemNote`, and emits `offline_note_ack` (`injected`).
2. **Path B: Background HTTP Capture (`POST /api/talk-to-fleet/offline-note`):**
   - If Nick taps **End** (`hangup()`) while notes are still queued or failed, `hangup()` retargets queued notes from `deliveryTarget: "resume_call"` to `"capture"` and persists them.
   - `TalkToFleetProvider` subscribes to `environmentPresentations.presentationsAtom`. Whenever the target environment transitions to `"connected"` with `AuthOrchestrationOperateScope`, a single-flight background flush posts pending notes to `POST /api/talk-to-fleet/offline-note` via `sendEnvironmentTalkToFleetOfflineNote` (`packages/client-runtime/src/voice-input/environment.ts`).
   - On the server (`TalkToFleetService.captureOfflineNote`), notes are idempotently deduped across a bounded 500-entry `Set<string>` and routed either to `browne_threads` (`target: "thread"`, `threadId`) or `fleet_capture` (`kind: "note"`, wiki librarian).

---

## 5. Resilient Reconnect & Auto-Reseed Protocol

- **Aligned Timeout Windows:**
  - Server orphan TTL (`SESSION_RECONNECT_TTL_MS`): increased from 120s to **300s (5 minutes)**.
  - Phonic silence floor (`no_input_end_conversation_sec` in `PhonicProvider.ts`): clamped to `>= 300s` so Phonic does not drop an orphaned upstream call before the server TTL expires.
  - Mobile auto-recovery window (`TALK_TO_FLEET_GIVE_UP_MS`): extended from 60s to **600s (10 minutes)** with exponential backoff (`500 ms` -> `15 s`), plus an **immediate reconnect trigger** whenever `environmentPresentations.presentationsAtom` reports the target environment is `"connected"` again.
- **Reattach vs. Auto-Reseed (`TalkToFleetService.ts` + `VoicePrompt.ts`):**
  - If the mobile socket reconnects within 300s and the server session is still alive, `attachSession` replays missed events since `lastEventSeq` and emits `ready` with `resumed: "attached"`.
  - If the dead zone outlasted the 300s server orphan TTL (or the server restarted), `config` carries `resumeContext` (last **16** transcript turns, each `<= 400` chars, total `<= 8,000` chars on client / `<= 4,000` chars in prompt) and `pendingOfflineNotes` (up to 10 notes). The total `config` control frame stays well under the `64,000`-byte `TALK_TO_FLEET_MAX_CONTROL_BYTES` limit.
  - When `sessions.get(sessionId)` misses and `resumeContext` or `pendingOfflineNotes` is present, the server automatically spins up a fresh Phonic session with `resumed: "reseeded"`, embeds the untrusted transcript recovery block and offline notes in `buildVoiceSystemPrompt`, injects the offline notes as user transcript turns on `onReady`, emits `offline_note_ack`, and triggers a single `generateReply` so the conversation continues smoothly without repeating prior answers.
  - Manual **Reconnect** from the `"error"` state after 10 minutes also passes `resumeContext` and `pendingOfflineNotes` if prior transcript exists.

---

## 6. One-Shot Briefing Snapshot Cache

- On `onReady`, `TalkToFleetService` emits one `briefing_snapshot` event containing the existing `<= 26 KB` briefing text (`builtAt`, `degradedSources`, `text`).
- During reattach (`attachSession`), `briefing_snapshot` is only re-sent if `lastEventSeq` is absent or `0` to avoid redundant transfers on quick reconnects.
- Mobile persists `cachedBriefing` per `environmentId` in SQLite (`kind: "talk-to-fleet"`, key `"briefing-snapshot"`). `TalkToFleetRouteScreen` provides a collapsible **Cached briefing** panel (auto-expanded toggle visibility when offline) so Nick can still read live project, thread, planner, and mail context in a dead zone.

---

## 7. Backward Compatibility with Existing iOS Native Builds

- `apps/mobile/src/native/voiceCall.ios.ts` feature-detects `playCue`, `startOfflineRecording`, `stopOfflineRecording`, `cancelOfflineRecording`, and `deleteTempRecording` on `requireOptionalNativeModule("T3VoiceCall")`.
- Older iOS binaries that have not yet been rebuilt on `maxbook` report `supportsCues: false` and `supportsOfflineRecording: false`: audio cues become safe no-ops and the Offline Continuity Card automatically presents the quick-text note input, SQLite queue, background HTTP capture, cached briefing viewer, and 10-minute / auto-reseed reconnect logic without runtime errors.
