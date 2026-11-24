# Browne Architecture RFC

**Status:** Phase 1 Foundation (Side-by-Side Worktree Lab)  
**Branch:** `feat/browne-engine` (branched from `feat/browne`, stacked on `feat/local-desktop-combined` + `upstream/main`)  
**Worktree:** `/home/nico/dev-worktrees/browne-lab`

## 1. Repository & Side-by-Side Isolation Model

Browne builds on T3 Code's event-sourced Effect v4 orchestration engine while isolating Browne-specific subsystems to avoid merge conflicts with `pingdotgg/t3code` and avoid touching the live user runtime:

- **Isolated state & ports:** Running `pnpm dev` inside `/home/nico/dev-worktrees/browne-lab` triggers T3 Code's `resolveWorktreeT3Home` (`<worktree>/.t3`) and hashed dev ports so the live `~/.t3` database, threads, and auth are untouched.
- **95% isolated packages:**
  - `packages/browne-core/` (`@browne/core`): domain policy engine, decorrelated CrossCheck review selection/verdicts, fail-closed grounding provenance audit, minimal Block-0 KV-cache prefix builder/validator, and trust/regret JSONL telemetry.
  - `packages/browne-shackles/` (`@browne/shackles`): soft/hard watermark & natural-boundary rollover engine, parallel shackle anticipatory split detector, deterministic git ground-truth collector, and strict-budget Shackle Conclusion compiler.
  - `apps/server/src/browne/`: server services (`ShackleRolloverHook`, `CrossCheckService`) bridging `@browne/*` to T3 Code's `Orchestrator` and `TextGeneration` layers.
- **Thin, feature-flagged core seams:** Only minimal integration points touch `packages/contracts`, `ContextHandoffService.ts`, `ContextHandoffDelivery.ts`, and `Orchestrator.ts`, gated behind `BROWNE_AUTO_SHACKLES=1` so existing T3 Code behavior and tests remain intact.

## 2. Five-Pillar System Design

### Pillar 1: Shackles (`@browne/shackles`) — Invisible Automatic Context Chaining

- **Core thesis:** `5 × 200k` shackles reduce quadratic cumulative input-token burn by ~78% compared to a single `1 × 1M` mega-thread while preserving attention sharpness.
- **Single-thread UX:** A chain is still one `appThread` in the UI, rotating `providerThreads[]` / `activeProviderThreadId` under the hood without emitting `/clear` (`freshContext`) timeline breaks. Users can opt out per thread via `autoShackleDisabled`.
- **Strict Left-to-Right KV-Cache Ordering:**
  - **Block 0 (Minimal Static Kernel, ~1.5k–4k tokens):** Immutable harness rules + core tools + lazy `load_pack` table of contents (`tax-be`, `law-be`, `odoo-erp`, `firecrawl`, `preview-browser`, `pr-tools`). Kept above provider cache floors (1,024–4,096 tokens) with zero dynamic timestamps, turn counters, or changing shackle IDs.
  - **Block 1 (Optional Domain Pack):** Project `AGENTS.md` + active domain pack loaded only for shackles that need it.
  - **Block 2 (Dynamic Tail):** Crisp Shackle Conclusion (`<= 2,500` tokens) + live turns.
- **Watermarks & Boundaries:**
  - `prewarm`: `>= 120k` tokens (prepare rolling conclusion in background).
  - `soft`: `>= 150k` tokens (or `>= 180` items when token telemetry is absent) at a natural turn boundary.
  - `hard`: `>= 190k` tokens (or `>= 260` items fallback) forces rollover at the next turn boundary.
- **Parallel Shackles (Map-Reduce) & Monolith Bypass:** Wide decomposable tasks (`>= 10` candidate files or `>= 320 KB` projected reads) split into bounded parallel worker shackles (`2..8` slices) returning compact conclusions; truly indivisible monoliths bypass splitting to use the full extended window.

### Pillar 2: CrossCheck & Grounding (`@browne/core`) — Trust Without Frontier Bloat

Eliminates "trust anxiety" with verifiable receipts instead of blind frontier burn:

1. **Deterministic Oracles:** Tests, typecheck, linters, and deterministic calculators/dry-runs.
2. **Fail-Closed Grounding Provenance Gate:** Extracts binding assertions (percentage rates, currency amounts, statutory articles like `WIB 92`/`WBTW`/`Art. 45`, Odoo/ERP model identifiers like `account.move`) and verifies matching primary tool evidence ran in-session (`firecrawl*`, `tax_*`, `law_*`, `erp_*`, `odoo*`, `read_file`, `search_web`).
3. **Decorrelated Frontier Review (`CrossCheck`):** Cross-family reviewer matrix (`deepseek` → `google`/`anthropic`; `google` → `anthropic`/`openai`; `anthropic` → `google`/`openai`) strictly forbidding same-family self-review. Runs on a stateless ~2–6k audit packet (prompt, response, diff, command output, provenance flags) and returns structured `CrossCheckVerdict` (`sound` | `caveats` | `flawed`).
4. **Empirical Trust Telemetry:** JSONL event log tracking verified pass rates, regret rates, shackle token savings, and downward-probe eligibility per `(domain, lane)`.

### Pillar 3: Browne ACE (Phase 2/3 — Dynamic Thinking Effort)

- Per-turn effort modulation (`low` | `medium` | `high` | `xhigh`) via ACP `configureSession()` (zero KV-cache reset) and per-step modulation inside Conductor/OpenCode loops.
- <15ms local predictor combining semantic features + workspace risk signals + trajectory error/thrash telemetry, calibrated with conformal asymmetric-risk thresholds, deterministic under-thinking capture, controlled downward probing, and offline counterfactual test replay.

### Pillar 4: Browne Conductor (Phase 4 — Cross-Provider Orchestrator)

- Frontier Planner (`Orchestrator Neon` / `Opus 5.5`, read-only planning & review) paired cross-pool with `Refuseless DS1017` (Together DS1017 health-only failover) for bulk & parallel worktree execution, bounded step limits, and automatic remand on verification failure.

### Pillar 5: Start-of-Task Model Router (Phase 5)

- Policy-locked start-of-thread and subagent lane selection trained continuously on CrossCheck verdicts and user escalations (no mid-thread model ping-pong).

## 3. Side-by-Side Launch

```bash
cd /home/nico/dev-worktrees/browne-lab
BROWNE_AUTO_SHACKLES=1 pnpm dev
```
