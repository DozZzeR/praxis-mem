# P1.0 — Baseline Audit & MemPalace MCP Probe

Date: 2026-12-15  
Branch: `retrieval-v2` (branched from `main` @ `f36d32b`)

## 1. Local Baseline Audit

### 1.1. Repository & Runtime Environment

- **Repository:** `D:\Data\project\TrialMem\repo`
- **Baseline commit (`main`):** `f36d32b` (`Record Sonnet to Opus release drift comparison and scoring caveat`)
- **Working tree at start:** clean
- **Node.js:** `v25.2.1` (`node:sqlite` `DatabaseSync` + SQLite FTS5 built-in, verified)
- **Python:** `3.13.14` (`mcp 1.27.2` installed; `mempalace` Python package NOT installed locally)
- **Dependencies (`package.json`):** `@modelcontextprotocol/sdk ^1.32.2`, `zod ^3.25.76` (imports `zod/v4`)
- **Baseline tests (`npm test`):** **13/13 passed**, 0 failed (~6.2s)
  - `test/memory.test.js`: 10/10 passed (including real MCP stdio handshake, competing writers, restart, isolated DB)
  - `test/profile.test.js`: 3/3 passed

### 1.2. Verified Existing Schema (`src/store.js`)

Tables & views in P0 SQLite (`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;`):

| Object | Columns / Purpose |
|---|---|
| `episode` | `id`, `text`, `source`, `root`, `parent`, `origin`, `created` |
| `version` | `id`, `rev`, `body` (JSON: `{kind, statement, required, excluded}`), `status`, `reason`, `created` |
| `current_claim` (VIEW) | Latest `rev` per `version.id` |
| `evidence` | `id`, `rev`, `episode`, `polarity`, `why` |
| `evidence_context` | `id`, `rev`, `episode`, `polarity`, `context`, `fit` |
| `application` | `id`, `rev`, `episode`, `action`, `result`, `created` |
| `request` | `key`, `digest`, `response` (write idempotency) |
| `practice_owner` | `id`, `agent` |
| `practice_choice` | `id`, `rev`, `decision` (`trial`/`adopted`/`paused`/`retired`) |
| `claim_search` (FTS5) | `id UNINDEXED, rev UNINDEXED, words` (`[body.statement, ...body.required].join(' ')`) |

Notable P0 constraints confirmed from code:
- **No multi-tenant namespace table:** single trusted local owner per SQLite file (matches `README.md` and TZ ADR-01/5.1).
- **P0 `recall` retrieval:** extracts Unicode alphanumeric tokens (`[\p{L}\p{N}]+`), queries `claim_search MATCH '"w1" OR "w2"'`, joins `current_claim`, filters out `paused`/`retired` practices and `applicability === 'outside'`, scores by exact token overlap count, sorts by `applicability` (`applicable` before `unknown`) then `score desc` then `claim_id`, appends `basis` + `support`, and packs raw JSON items while `JSON.stringify([...items, item]).length <= budget_chars` (default `4000`).
- **Existing MCP tools (`src/server.js`, `src/schema.js`):**
  `commit_experience`, `add_evidence`, `set_practice`, `propose_revision`, `recall`, `get_profile`, `inspect`, `review_queue`.
  Note: `recall` currently uses `present` and `absent` arrays for ApplicabilityScope (`required`/`excluded` on claims). Per ADR-03, we must NOT overload `present`/`absent` with TopicScopes; TopicScopes use dedicated fields (`topic_ids`, `topic_hints`, `include_descendants`).

### 1.3. Experiment JSON Verification

All numbers cited in `docs/TRIALMEM_P1_SPEC.md` §1.3 were verified directly against `experiments/*-results.json`:

| File | Verified Factual Results |
|---|---|
| `experiments/pilot-results.json` | Qwen 7B (4 cases): `none` 3/4 (369 tok), `flat` 4/4 (669 tok), `trialmem` 4/4 (482 tok) |
| `experiments/patch-results.json` | Qwen 7B initial & repair: `none` 4/6 (683 tok), `flat` 4/6 (760 tok), `trialmem` 1/6 (740 tok) |
| `experiments/patch-codex-results.json` | GPT via Codex: `none` 6/6, `flat` 6/6, `trialmem` 6/6 |
| `experiments/transfer-results.json` | GPT 2 tasks × 6 checks: `none` 2/6 + 4/6 (6/12), `flat` 6/6 + 6/6 (12/12), `trialmem` 6/6 + 6/6 (12/12) |
| `experiments/drift-results.json` | Sonnet initial strict 2/6 (`markdown` & `trialmem`); Opus heldout strict `none` 3/8 (915 tok), `markdown` 8/8 (1139 tok), `trialmem` 8/8 (1319 tok) |
| `experiments/crossover-results.json` | 4/4 pairs (`Mira`/`Ren` × tasks 1–2) `follows_both: true` |
| `experiments/evidence-results.json` | 5 derived copies kept `pro_roots=1`; second root -> `pro_roots=2`; outside contra stayed `candidate`; inside contra -> `contested`; all 6 LLM actions were `PROBE` |
| `experiments/profile-results.json` | Refresh dropped 2->1 practice; `refreshed`/`frozen`/`empty` Qwen replies were byte-identical |

---

## 2. MemPalace MCP Configuration & Empirical Probe

### 2.1. Installed Configuration & Isolation Blocker

- **Config location:** `C:\Users\alexd\.gemini\config\mcp_config.json`
- **Transport:** Remote SSE (`"type": "sse"`, `"serverUrl": "https://mempalace.95-217-191-37.sslip.io/mcp"`, Bearer `Authorization` header — secret redacted).
- **Local installation check:** No local `mempalace` binary, no `mempalace` Python package in Python 3.13, no `C:\Users\alexd\.mempalace` directory.
- **Isolation assessment (BLOCKER for live runtime index):**
  - The configured remote server is the owner's shared live palace (where `trialmem_handoff` documentation was stored).
  - The exposed MCP toolset (39 tools) has no palace-creation or storage-path selector — only `wing` and `room` inside the shared palace.
  - Per ADR-01 and P1.0 rules 2 & 6, wings are NOT an isolation/ACL boundary and the personal palace MUST NOT be used as TrialMem's synthetic runtime index.
  - **Decision:** Live destructive/runtime MemPalace integration tests are **blocked** until a dedicated local MemPalace install or isolated test palace endpoint is provided. TrialMem defaults to **Lite** (SQLite + TopicScope tree + FTS5) and provides an **opt-in** `MemPalaceProvider` over standard MCP (`stdio` or `sse`) verified end-to-end against a schema-faithful local stdio fake MemPalace MCP server (`scripts/fake-mempalace-server.js`).

### 2.2. Empirically Verified Real MemPalace MCP Contract

Observed directly from the 39 cached tool schemas (`C:\Users\alexd\.gemini\antigravity\mcp\mempalace\*.json`), authorized `trialmem_handoff` card writes (`mempalace_add_drawer`), and read-only `mempalace_list_drawers` / `mempalace_search` / `mempalace_get_drawer` calls on `wing: "trialmem_handoff"`:

1. **`mempalace_add_drawer(wing, room, content, hall?, source_file?, added_by?)`**
   - Returns `{ success, drawer_id, wing, room, chunks, chunk_ids }`.
   - **Auto-chunking at 800 characters:** Every handoff card (~850–1050 chars) was split into 2 chunks (`<drawer_id>_chunk_000000` of 800 chars, `<drawer_id>_chunk_000001` with the remainder).
   - **Design implication:** TrialMem's indexed search representations MUST stay `<= 750` chars so every claim/scope maps 1:1 to a single chunk and never produces markerless tail chunks.
2. **`mempalace_search(query, wing?, room?, limit?, max_distance?, context?)`**
   - `query` maxLength is `250` chars; `max_distance` defaults to `1.5` (`0` disables filtering).
   - Returns `{ query, filters, total_before_filter, results: [...] }`.
   - **CRITICAL FINDING — `drawer_id` is NOT returned in `results[]`!** Each hit contains only:
     `text`, `wing`, `room`, `hall`, `source_file`, `created_at`, `similarity`, `distance`, `effective_distance`, `closet_boost`, `matched_via`, `bm25_score`.
   - **Design implication:** Structured prefix markers (`TMIDX1|claim|<id>|<rev>` / `TMIDX1|scope|<id>|<rev>`) at byte 0 of `content` are **mandatory** for deterministic mapping back to SQLite (ADR-01 / §7.2). Any hit without a valid marker or matching SQLite revision/hash is dropped.
3. **`mempalace_get_drawer(drawer_id)`**
   - Requires the exact chunk ID (`..._chunk_000000`) when chunked; returns `{ drawer_id, content, wing, room, hall, metadata: { parent_drawer_id, chunk_index, id_recipe: "v2", ... } }`.
   - **Reliability observation:** One read-only `mempalace_get_drawer` call over remote SSE stalled for ~6 minutes before returning. Reinforces mandatory request timeouts, circuit breaker, and automatic Lite fallback in `MemPalaceProvider`.
4. **Empirical Bilingual (EN vs RU) Retrieval Observation on `trialmem_handoff`:**
   - EN/mixed query `"TopicScope ApplicabilityScope SQLite tree"` returned `03-scopes` (#1, `similarity: 0.368`, `bm25_score: 2.451`), `04-mempalace` (#2), `05-p1` (#3) — high precision.
   - Pure RU query `"превосходит ли блокнот эксперимент Qwen патч"` returned three short trailing tail chunks (`chunk_000001` of `mission`, `implementation`, `architecture`, all `bm25_score: 0.0`) and missed `02-results` and `06-evaluation` which contain those exact terms.
   - **Design implication:** Hybrid fusion (SQLite FTS5 + optional MemPalace semantic) is essential — relying solely on MemPalace semantic search can degrade Russian lexical matches!
5. **`mempalace_update_drawer(drawer_id, content?, wing?, room?)`** & **`mempalace_delete_drawer(drawer_id)`**:
   - Schemas confirmed in MCP cache; verified end-to-end via `src/probe-mempalace.js` against `scripts/fake-mempalace-server.js`.

### 2.3. Reproducible Probe Command

Fake stdio MemPalace (runs in `npm test`, zero external dependencies):
```powershell
node src/probe-mempalace.js --command node --args '["scripts/fake-mempalace-server.js"]'
```

Opt-in live probe against a dedicated isolated MemPalace instance (local stdio or isolated remote SSE):
```powershell
# Local isolated stdio (if mempalace is installed locally):
node src/probe-mempalace.js --command python --args '["-m","mempalace.mcp_server","--palace","D:/tmp/isolated_palace"]'

# Dedicated isolated SSE server (NEVER point at personal palace):
$env:TRIALMEM_MEMPALACE_TOKEN = "..."
node src/probe-mempalace.js --url https://isolated-test-palace.example/mcp
```
