# Wiki Memory Capture Architecture (Journal Relay)

## Problem and Root Causes

Previously, wiki capture from Browne Talk to Fleet (`fleet_capture` in `apps/server/src/voice/VoiceTools.ts`) and Fleet Panel actions (`commitLibrarian` and `lockDecisionAndSettle` in `apps/server/src/fleet/FleetPanelService.ts`) failed because of three compounding issues:

1. **Stale host routing (`ssh maxbook`):** Both services SSHed to `maxbook` to execute `~/system-architecture/services/wiki-librarian/remember.py`. When `maxbook` was offline, asleep, or unreachable over Tailscale/Headscale from `agents`, every wiki capture attempt failed even though `agents` has had its own direct `remember.py` relay since 2026-11-26.
2. **Invalid `--kind fact` argument:** `VoiceTools.ts` invoked `remember.py --kind fact --source browne-voice ...`, but `remember.py` only accepts `--kind {event,decision}` (plain notes and facts must omit `--kind`). Every call failed immediately with argparse exit code 2 (`invalid choice: 'fact'`), which `VoiceTools.ts` surfaced as a generic `"MaxBook offline or librarian failed (...)"` error.
3. **Timeout shorter than relay SSH timeout:** `VoiceTools.ts` (`6_000` ms) and `FleetPanelService.ts` (`3_500` ms / `6_000` ms) timed out before `/opt/agents-terminal/ingest_relay.py` could hit its `ConnectTimeout=10` and fall back to a clean queued status.

## End-to-End Data Flow

All wiki capture from Browne Server (`t3code.service` on `agents`) now runs locally on `agents` and routes directly to `journal`:

1. Browne Server (`VoiceTools.ts` / `FleetPanelService.ts`) calls `captureWikiMemory()` in `apps/server/src/fleet/wikiMemoryCapture.ts`.
2. `captureWikiMemory()` spawns local `python3 ~/system-architecture/services/wiki-librarian/remember.py` directly (no `ssh`, no shell, `15_000` ms timeout).
3. On `agents`, `remember.py` formats an `agent_memory` observation, resolves `--source` against the librarian compile allowlist (relabeling custom sources like `browne-voice` and `browne-panel` to `agent-memory` while preserving `(source: ...) ` prefix), writes an atomic JSON file to `~/.local/state/fleet-sessions/outbox/agent_memory/<sha256>.json`, and runs `/opt/agents-terminal/ingest_relay.py`.
4. `ingest_relay.py` sends the batch over SSH to `journal` (`ingestgw@46.224.233.145` with `HostKeyAlias=100.96.0.16` and `~/.ssh/ingest_ed25519`). On transient `journal` outages, the file stays safely in `~/.local/state/fleet-sessions/outbox/agent_memory/` and is replayed every minute by `fleet-session-collect.timer`.
5. On `journal`, `signal-drain.service` drains `/srv/journal/ingest/agent_memory/` into `/srv/journal/signal/signal.db` (`source='agent-memory'`).
6. `wiki-librarian` reads `/srv/journal/signal/signal.db` via `sigconn.connect_signal()` and compiles observations into `~/wiki`, which `agents-wiki-mirror.timer` syncs back to `agents:~/wiki` every 10 minutes.

## CLI Contract

`remember.py` is invoked via `execFile("python3", argv)` with no intermediate shell:

- `--source <source>`: caller identifier (`browne-voice`, `browne-panel`, etc.).
- `--kind decision` or `--kind event`: included only when `kind` is `"decision"` or `"event"`. Plain notes and facts (`"note"`, `"fact"`, omitted) omit `--kind`.
- `--source-id <id>`: optional idempotency key matching `/^[A-Za-z0-9_.:-]{1,160}$/`.
- `--raw-path <path>`: optional provenance pointer (such as `t3://thread/<threadId>`), capped at 500 characters.
- `--`: argument terminator before `<text>` so entries starting with `-` are never interpreted as flags.

## Spooling and Timeout Guarantees

- `WIKI_MEMORY_CAPTURE_TIMEOUT_MS` is `15_000` ms so normal `ingest_relay.py` runs (~0.6s) complete fast and transient `journal` connection timeouts (`ConnectTimeout=10`) settle cleanly to `{"ok": true, "via": "journal-queue", "queued": true}` instead of being killed mid-spool.
- Note that no iOS or macOS Browne client rebuild is required because Talk to Fleet tool execution and Fleet Panel actions run server-side in `t3code.service`.

## Scope Note

Live mail search (`postroom-search`) and Mac-edge live search (`owner_search` for Messages, Calendar, Meetings, Calls, Contacts, Notes, and Screen) intentionally remain routed to `maxbook` until Postroom admin access and Apple edge sources migrate off `maxbook`.
