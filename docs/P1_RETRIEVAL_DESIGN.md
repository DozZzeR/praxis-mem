# TrialMem P1 — Retrieval & Scopes Design

Date: 2026-12-15  
Branch: `retrieval-v2`

## 1. Module Architecture (Single Responsibility)

P0 core (`src/store.js`, `src/evidence.js`, `src/import.js`, `src/review.js`) was preserved intact with strictly additive SQLite migrations. P1 adds focused, loosely coupled modules:

| Module | Responsibility |
|---|---|
| `src/topics.js` | Additive `topic_scopes`, `scope_aliases`, `claim_topics`, and `topic_search` (FTS5) tables; cycle-safe tree operations, partial unique indexes for SQLite `NULL` root slugs, recursive CTE navigation, cursor pagination, and stale summary invalidation. |
| `src/topics-cli.js` | Owner/admin CLI (`npm run topics -- ...`) for creating, updating, renaming, moving, and binding scopes without exposing unrestricted tree mutation to LLMs. |
| `src/projection.js` | Deterministic compact bullet projection (`format='compact'`), whole-response conservative token estimator (`estimateTokens`), non-truncating budget packing, and cross-case batch deduplication (`projectBatch`). |
| `src/provider.js` | `RetrievalProvider` implementations: `MemPalaceProvider` (single long-lived MCP client over stdio or SSE, `TMIDX1` structured markers, <=750-char anti-chunking cap, timeouts + circuit breaker) and `InMemorySemanticProvider` (deterministic local test/ablation provider). |
| `src/sync.js` | Transactional `index_outbox` + `index_mapping` + `index_meta` lease lock; coalescing, CAS outbox completion, crash orphan recovery, marker-safe isolated `rebuild()`, and mandatory SQLite authority/stale gating (`validateHits`). |
| `src/index-cli.js` | Owner/admin CLI (`npm run index -- status|sync|rebuild`) for derived semantic index lifecycle. |
| `src/retrieval.js` | `HybridRetriever`: combines lexical scope search, optional semantic scope search, direct lexical BM25 claim search, optional semantic claim search, and scoped claim gathering via transparent RRF (`k=60`) + bounded `topicBoost`, followed by non-negotiable SQLite hard filters. |
| `src/probe-mempalace.js` | Reproducible Node.js MCP probe CLI (`stdio` or `sse`) verifying `tools/list`, full CRUD round-trip, bilingual queries, marker parsing, and latency. |

## 2. Key Design Decisions & Deviations from Spec

1. **Single-owner DB model (no fake multi-tenant ACL):** P0 had no `namespace_id` column and documented single-owner isolation per SQLite file. Per TZ §5.1, P1 did not invent a half-enforced `namespace_id` ACL; multi-user isolation remains separate SQLite DBs + separate isolated semantic palaces.
2. **Structured prefix marker `TMIDX1` + 750-char cap (empirically mandated by P1.0 probe):**
   - Real MemPalace `mempalace_search` does **not** return `drawer_id` and auto-chunks content >800 chars into `_chunk_000000` / `_chunk_000001`.
   - Every indexed record starts with `TMIDX1|<kind>|<encodedId>|<rev>|<hash8>\n` and is capped at `750` chars so it maps 1:1 to a single chunk and can always be verified against SQLite without trusting similarity or arbitrary text.
3. **Plain-text compact MCP responses (zero double-injection):**
   - `recall(..., { format: 'compact' })` and `recall_batch(..., { format: 'compact' })` return a single `content: [{ type: 'text', text }]` payload in `src/server.js` (no JSON wrapper around text, no `structuredContent`).
   - Full JSON (`format: 'full'`, default) preserves 100% backward compatibility with all P0 callers and experiments.
4. **Hard filter (`topic_ids`) vs soft hint (`topic_hints`):**
   - `topic_ids` is a strict hard filter across ALL channels (direct lexical, semantic, and scoped gather).
   - `topic_hints` softly boosts hinted scopes while allowing direct global search to rescue misclassified records.
5. **Conservative bilingual token estimator:**
   - Zero-dependency heuristic: `Math.ceil(asciiChars / 3.5 + nonAsciiChars / 1.8)`, explicitly labeled `conservative_char_heuristic` in traces (never claimed to be an exact model tokenizer).
6. **Opt-in semantic backend & tracing:**
   - Default mode is **Lite** (no MemPalace process, no network calls, no trace file).
   - Semantic retrieval activates only when `TRIALMEM_MEMPALACE_CMD` or `TRIALMEM_MEMPALACE_URL` is configured.
   - Trace JSONL logging activates only via constructor `traceSink` or `TRIALMEM_TRACE_FILE` (`*.trace.jsonl` gitignored).

## 3. Security & Epistemic Invariants

- **SQLite is the sole source of truth (ADR-01):** Every semantic hit passes `IndexSync.validateHits()` AND `HybridRetriever` hard filters against `current_claim` before ranking.
- **Zero-leak guarantee:** Refuted, contested, retired, paused/retired practices, wrong-agent practices, `outside` applicability, foreign drawers, and stale semantic revisions are deterministically excluded regardless of similarity score.
- **Scope-gather precision gate:** Candidates pulled *solely* by broad scope gathering (with no direct lexical or semantic hit) must have confirmed `applicable` status (`fit === 'applicable'`), preventing unrelated projects/versions in the same topic branch from polluting context as `unknown` advisory noise. Direct lexical/semantic hits retain P0 advisory behavior.
- **Foreign drawer protection:** `rebuild()` inspects `TMIDX1|` markers via `listEntries()` and skips any drawer without a valid TrialMem marker.
- **Failure isolation:** Main SQLite writes never block on MemPalace I/O. Provider timeouts/errors trip the circuit breaker and transparently degrade `recall` to Lite FTS with `degraded: true` in traces.
