# DozerClawBot — Read-Only Engineering Audit & `.agents.zip` Applicability Matrix

**Date:** 2026-12-18  
**Audit Mode:** Strictly **READ-ONLY** (zero edits, zero commits, zero `npm install`, zero live bot/provider calls, zero inspection of `oauth.json`/`.env`/credentials).  
**Purpose:** Evidence-based project passport, architecture map, prioritized findings (separating confirmed defects, hypotheses, and intentional tradeoffs), natural improvement candidates for owner wishes, and `.agents.zip` manual-skill applicability matrix for P3.6 field study preparation.

> **Experimental Hygiene Rule:** Private findings in this audit document MUST NOT be leaked as hidden solution hints into prospective field-experiment subject cohorts (`N`, `M`, `T`, `S`, `S+T`).

---

## 1. Project Passport

| Field | Verified Value |
|---|---|
| **User Folder** | `D:\Data\project\DozerClawBot\` (contains `repo\`, plus non-repo sibling files `oauth.json`, `prefs.json` — NOT read) |
| **Exact Git Root** | `D:\Data\project\DozerClawBot\repo\repo` (nested `repo\repo`) |
| **Branch & HEAD** | `main` @ `4ade62043b252b17b51e071744c5733839e65113` (*"Add member profiles for multi-calendar, multi-Singularity, and per-member digest"*) |
| **Working Tree Status** | **Clean** (`git status --short` empty before and after offline checks) — **clean immutable baseline via `git worktree` or isolated `git clone` IS 100% feasible** |
| **Stack & Runtime** | TypeScript `5.8.3`, Node.js `>=22` (`.nvmrc`, ESM `"type": "module"`), `better-sqlite3` `^12.11.1` (only runtime dependency!), Vitest `3.2.6`, ESLint `9` + `typescript-eslint`, Prettier `3.9` |
| **Codebase Scale** | **`169` TS source files (`24,323` LOC)** + **`96` TS test files (`24,957` LOC)** = **`49,280` total LOC** |
| **Safe Offline Checks** | `npm run typecheck` (`0` errors), `npm run lint` (`0` errors), `npm test` (**`96/96` test files, `550/550` tests PASS in `35.6s`**, 100% offline/mocked) |
| **CI Pipeline** | `.github/workflows/ci.yml`: `npm ci` → `lint` → `typecheck` → `test` → `build` |
| **Native Coding-Agent Rules** | **None** (`CLAUDE.md`, `AGENTS.md`, `.agents/` absent). Only runtime LLM bot prompts exist (`agent/MASTER_PROMPT.md`, `agent/skills/structured-output/SKILL.md`). |
| **Missing External Docs** | `README.md:8` references `../docs/spec/`, which does **not** exist under `D:\Data\project\DozerClawBot\repo\` |

---

## 2. Hexagonal Architecture Map & Runtime Flows

DozerClaw is a **family-oriented operational assistant (Telegram first)** designed to stay useful deterministically even when model-backed reasoning (`DOZERCLAW_MODEL_ROUTING_ENABLED`) is disabled:

| Layer | Path | Key Components & Responsibilities |
|---|---|---|
| **Core Domain (No I/O)** | `src/core/domain/` | `identity/access-policy.ts` (`owner` vs `family`, `owner_private`/`family_private`/`family_group`, `admin_session`), `security/redact-sensitive.ts`, `calendar/calendar-event.ts`, `documents/`, `family-memory/`, `family-journal/`, `file-inbox/`, `shopping/`, `notifications/`, `service-health/`, `messaging/` |
| **Ports** | `src/ports/` | `25` clean port interfaces (`messenger`, `model`, `memory`, `planning`, `calendar`, `document-storage`, `document-folder-policy`, `file-storage`, `attachment-download`, `notification-delivery`, `server-monitor`, `service-monitor`, plus 13 repository/state ports) |
| **Application Use-Cases** | `src/application/use-cases/` | **Inbound pipeline:** `handle-normalized-inbound-message.ts` (idempotency receipts + short-term `conversationTurns` + sensitive command exclusions) → `process-inbound-message.ts` (identity/access enforcement) → `route-command.ts` (deterministic command rails) → `dispatch-accepted-command.ts` (`1,778` LOC orchestrator) → `intent-handlers/` (7 modules), `pending-handlers/` (8 confirmation state machines), `command-handlers/` (2 modules), `classify-inbound-intent.ts`, `classify-pending-choice.ts`, `escalation-ladder.ts`. **Domain use-cases:** `calendar/` (`schedule-event`, `send-morning-digest`, `morning-digest-scheduler`, `member-schedule-context`), `documents/` (7), `family-memory/` (6), `family-journal/` (3), `shopping/` (5), `file-inbox/` (3), `identity/` (6), `health/` (4), `planning/` (3), `notifications/` (1), `service-health/` (2). |
| **Infrastructure Providers** | `src/infrastructure/providers/` | `telegram/` (`telegram-api.ts`, `telegram-bot-runtime.ts`, `telegram-attachment-downloader.ts`, `telegram-notification-delivery.ts`), `sqlite/` (`sqlite-database.ts` [622 LOC, 20+ tables] + 13 repos), `codex/codex-cli-model-provider.ts` (spawns Codex CLI with `--output-schema`, semaphore `maxConcurrency`, `120s` timeout), `google/` (`google-oauth-token-client.ts`, `google-calendar-provider.ts`), `google-drive/google-drive-document-storage.ts`, `mempalace/mempalace-memory-provider.ts` (HTTP JSON-RPC MCP client), `singularity/singularity-planning-provider.ts`, `local-file-storage/`, `local-monitor/`, `document-folder-policy/` |
| **Composition Root** | `src/composition/` | `config.ts` (573 LOC), `member-profiles.ts` (226 LOC, multi-member calendars/Singularity/digests), `build-app.ts` (1,000 LOC), `app.ts` |
| **Entrypoints & Ops** | `src/entrypoints/`, `ops/` | `src/main.ts`, `telegram/run-telegram-bot.ts`, `13` dev/maintenance CLIs (`dev:health`, `dev:repair-documents`, `dev:mempalace-smoke`, `dev:google-oauth`, etc.), `ops/healthcheck-liveness.sh`, `ops/healthcheck-model.sh` (ntfy alerts) |

**Inbound UX & Command Surface:**
- Telegram menu commands: `/help`, `/health`, `/shop`, `/fact`, `/journal`, `/doc`, `/plan` (plus `/digest`, `/clear`, `/reset`, `/admin <secret>`, `/pending`, `/notifications`, `/read`, `/approve`, `/reject`, `/start`, `/restart`, `/stop`).
- Natural-language messages fall through `routeCommand()` as `family_message` → pending-decision resolution (9 SQLite pending tables) → deterministic rail or Codex CLI JSON-schema intent classification (fed with `agent/MASTER_PROMPT.md` + `agent/skills/structured-output/SKILL.md` + recent chat turns).

---

## 3. Evidence-Based Findings (Confirmed Defects vs Hypotheses vs Intentional Tradeoffs)

### A. Confirmed Defects & High-Impact Risks

| ID | Severity | Finding & Exact Code Evidence | User / Operational Impact | Uncertainty |
|---|---|---|---|---|
| **DCB-1** | **High** | **Telegram Poison-Pill Loop & Missing 4096-Char Message Splitting:** `TelegramBotApiClient.sendMessage()` (`src/infrastructure/providers/telegram/telegram-api.ts:159-164`) sends unchunked `text` directly to Telegram. In `TelegramBotRuntime.pollOnce()` (`telegram-bot-runtime.ts:90-93`), `this.nextOffset = update.update_id + 1` runs **after** `handleUpdate()` completes — yet `HandleNormalizedInboundMessageUseCase` (`handle-normalized-inbound-message.ts:83-87`) has **already persisted** the reply in `processed_message_receipts`. If `sendMessage` fails permanently (e.g., `HTTP 400: message is too long` on a large digest/search/list reply, or `HTTP 403: bot was blocked by the user`), `nextOffset` never advances; every subsequent poll replays the cached reply from `receipts` and fails forever, stalling all chats. | Complete bot outage for all family members from a single oversized reply or blocked chat until manual intervention. | Low — directly verified in code; live Telegram behavior on 4096-byte replies is a known hard API limit. |
| **DCB-2** | **Medium-High** | **Missing SQLite `PRAGMA busy_timeout`:** `bootstrapSqliteDatabase()` (`src/infrastructure/providers/sqlite/sqlite-database.ts:43-46`) sets `journal_mode = WAL` and `foreign_keys = ON`, but `busy_timeout` is absent across the entire `src/` tree (verified via codebase grep). | Running any of the 12 maintenance CLIs (`dev:repair-documents`, `dev:subject-alias`, `dev:register-services`, etc.) concurrently with the live PM2 bot risks immediate `SQLITE_BUSY` write failures. | Low — directly verified in `sqlite-database.ts`. |
| **DCB-3** | **Medium** | **Single-Queue Head-of-Line Blocking Across All Chats:** `TelegramBotRuntime.pollOnce()` (`telegram-bot-runtime.ts:90-93`) awaits `handleUpdate(update)` strictly sequentially across all updates, while `CodexCliModelProvider` defaults to `timeoutMs = 120_000` (`config.ts:152`, `maxConcurrency = 1`). | One slow model-routed message in Chat A blocks fast deterministic commands (`/shop`, `/health`, `/digest`, `/help`) in Chat B for up to 2 minutes. | Low — confirmed in runtime loop; real severity depends on whether `DOZERCLAW_MODEL_ROUTING_ENABLED=true` and family concurrency. |
| **DCB-4** | **Medium** | **Partial Secret Redaction & Plaintext Token Config:** `redactSensitive()` (`src/core/domain/security/redact-sensitive.ts:6-14`) redacts Telegram tokens, `Bearer ...`, and query-param tokens, but does not redact OpenAI/Codex keys (`sk-...`), JSON OAuth fields (`client_secret`/`refresh_token`), or raw Singularity tokens if logged outside `Bearer`. Additionally, `member-profiles.ts` loads per-member `singularityToken` from `config/member-profiles.json` without checking file mode (`0o600`), unlike `sqlite-database.ts:21`, and `D:\Data\project\DozerClawBot\oauth.json` sits adjacent to `repo/`. | Potential credential leakage in stderr/conversation logs on provider errors; inconsistent file-permission hardening. | Medium — depends on exact upstream error payloads and host filesystem ACLs. |
| **DCB-5** | **Medium (DX / Regression Risk)** | **Large Orchestration Hotspots:** `dispatch-accepted-command.ts` (`1,778` LOC) and `build-app.ts` (`1,000` LOC) remain very dense despite recent handler extractions (`5bf01bf`..`4ea0ff2`). | High risk of scope creep, missed wiring, or broken pending-state/access interactions when adding cross-layer features. *(Also makes DozerClawBot a genuinely realistic, non-saturated field-experiment codebase!)* | Low — directly measured. |

### B. Hypotheses Requiring Runtime / Owner Confirmation
- **DCB-H1 (Restart Duplicate Delivery):** `TelegramBotRuntime.nextOffset` (`telegram-bot-runtime.ts:57`) is in-memory only. While `processed_message_receipts` prevents duplicate side effects on PM2 restart, `handleUpdate()` still calls `telegram.sendMessage(providerChatId, reply.text)` on line 153 with the cached receipt — potentially re-sending the last reply to the user after an unacknowledged restart.
- **DCB-H2 (MemPalace `replace()` Search Ceiling):** `MempalaceMemoryProvider.deleteEntriesMatchingReferences()` (`mempalace-memory-provider.ts:106-119`) searches with `limit: 20` and substring-matches `reference`, which could miss stale entries if a reference returns >20 semantic neighbors or chunked drawers.
- **DCB-H3 (Missing `../docs/spec/`):** `README.md:8` points to `../docs/spec/` as "Product truth", which is absent in `D:\Data\project\DozerClawBot\repo\`. Clarify whether product specs live elsewhere or if code + tests are currently the sole source of truth.

### C. Intentional Tradeoffs / Designs to Preserve (Do NOT "Fix" Blindly)
1. **Deterministic-First Architecture (`DOZERCLAW_MODEL_ROUTING_ENABLED=false` default):** Explicit design goal (`README.md:5-6`) so the bot stays useful without LLM reasoning.
2. **Best-Effort Silent Catch on Short-Term Conversation Turns (`handle-normalized-inbound-message.ts:145-148`) + `SENSITIVE_EXCLUDED_COMMAND_KINDS`:** Intentionally prevents admin/health commands from entering short-term chat history and prevents history write failures from breaking replies.
3. **Strict Access Separation (`access-policy.ts`):** `owner_private` + active `admin_session` (5-min TTL, auto-deleted `/admin <secret>` Telegram message) required for `admin_write`.
4. **`test` Environment Config Isolation (`build-app.ts:246`, `member-profiles.ts:40`):** Intentionally skips loading default `config/*.json` files when `NODE_ENV=test` so tests stay deterministic and isolated.

---

## 4. Audit Limitations
- Strictly read-only: no live Telegram polling, no Codex CLI execution, no Google Drive/Calendar/Singularity/MemPalace network calls, no PM2/server inspection.
- `oauth.json`, `prefs.json`, and any runtime `.env`/SQLite data were deliberately NOT inspected for secret hygiene.
- `../docs/spec/` referenced by `README.md` was not present in the local directory tree.

---

## 5. Five Plausible Natural Improvement Candidates (For Owner Wishes — NOT a Blueprint)

1. **Telegram Delivery Resilience & Poison-Pill Protection (`DCB-1`):** Safe 4096-char message chunking/truncation + distinguishing permanent Telegram 4xx delivery failures from transient 5xx/network errors so one bad reply or blocked chat cannot wedge `nextOffset` for all family members.
2. **SQLite Concurrency Hardening & Restart Idempotency (`DCB-2`, `DCB-H1`):** Add `PRAGMA busy_timeout` in `sqlite-database.ts` for safe concurrent CLI/bot access, and optionally persist Telegram update offset or suppress duplicate re-sends on restart.
3. **Per-Chat Isolation / Non-Blocking Routing (`DCB-3`):** Allow deterministic commands (or independent chats) to proceed without waiting up to 120s behind another chat's Codex CLI call, while preserving per-chat ordering and `maxConcurrency` bounds.
4. **Secret Redaction & Member-Profile Hardening (`DCB-4`):** Expand `redactSensitive()` coverage (OAuth/OpenAI/Singularity token patterns) and tighten `member-profiles.json` permission/validation diagnostics.
5. **Natural Cross-Layer Family Feature + Continuing `dispatch-accepted-command.ts` Modularization (`DCB-5`):** Any owner-requested family UX enhancement (e.g., Calendar/Digest/Shopping/Documents/Notifications extension) naturally spanning domain → ports → use-cases → SQLite → composition → Telegram tests — ideal for testing real cross-layer competence without synthetic ceilings!

---

## 6. `.agents.zip` Original Skills Inventory, Hashes & Applicability Matrix

- **Local Uploaded ZIP SHA-256:** `a445b29bb22d4ff9e13f729d8d5aa059e28dffdc13ff82cfeeea31890c4d1c4c` *(Note: differs at container level from Lumen's `8858d258cfb21ec701850461e56c6020e5d452bf2ec579f98ba9390aed5f6ce7` likely due to ZIP wrapper/timestamps; verify identical inner content via the 12 file SHA-256 hashes below!)*
- **Overlap with DozerClawBot:** **0%** — DozerClawBot contains zero coding-agent skills (`agent/MASTER_PROMPT.md` and `agent/skills/structured-output/SKILL.md` are runtime bot prompts). Clean contrast for `S` and `S+T`!

| File Inside `.agents.zip` | Bytes | SHA-256 (first 16 hex) | Cross-Project / Stack Refs | Applicability to DozerClawBot (`S` / `S+T`) |
|---|---:|---|---|---|
| `.agents/skills/00-coordinator/SKILL.md` | 3,097 | `b3ea6a448fd26da6` | 0 | **Applicable (Generic Lifecycle)** |
| `.agents/skills/01-planner/SKILL.md` | 2,237 | `503e5b396d2ecfa2` | 0 | **Applicable (Generic Lifecycle)** |
| `.agents/skills/02-investigator/SKILL.md` | 2,120 | `e90979489b1171db` | 0 | **Applicable (Generic Lifecycle)** |
| `.agents/skills/03-architect/SKILL.md` | 2,339 | `98bfac04fdd223b3` | 0 | **Applicable (Generic Lifecycle)** |
| `.agents/skills/04-developer/SKILL.md` | 2,074 | `acfc8287d5797be5` | 0 | **Applicable (Generic Lifecycle)** |
| `.agents/skills/05-reviewer/SKILL.md` | 2,142 | `45d376a3827edb0a` | 0 | **Applicable (Generic Lifecycle)** |
| `.agents/skills/06-fixer/SKILL.md` | 1,572 | `b0c278a17559b40d` | 0 | **Applicable (Generic Lifecycle)** |
| `.agents/instructions/SOLID.instructions.md` | 6,215 | `2e9b7e5c6a9e87a9` | 2 generic Python/ORM examples; 0 CRM refs | **Conditional** (stack-agnostic principles; verify with owner) |
| `.agents/instructions/TDD.instructions.md` | 4,344 | `f14c0ef47e4241d0` | 2 Python/pytest examples + 1 `WORKFLOW.md` ref | **Conditional** (verbatim only; do not silently rewrite) |
| `.agents/skills/backend-rules/SKILL.md` | 5,327 | `bb9057b1eaab47d1` | 4 Python/DRF refs + 1 `WORKFLOW.md` ref | **Conditional** (layer-boundary principles fit hexagonal TS, but has Python refs) |
| `.agents/policies/policy.md` | 4,022 | `522047dd36ae1557` | 7 (`window_pvc_crm`, `Оконный`, `MemPalace`) | **NOT Applicable** (belongs to `window_pvc_crm`) |
| `.agents/WORKFLOW.md` | 36,830 | `04a1cbdde1d6c43d` | 28 (`window_pvc_crm`, `Оконный`, `policy.md`) | **NOT Applicable** (belongs to `window_pvc_crm`) |
