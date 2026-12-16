# ADR-04 (P3.1): Radical Simplification — Cognitive Facade, Trusted Identity & MCP Profiles

**Date:** 2026-12-16  
**Status:** **ACCEPTED**  
**Branch:** `retrieval-v2`  
**Evidence Basis:** `docs/P3_PILOT_RESULTS.md` (P3.0) & `docs/P3_1_INTERFACE_AUDIT.md` (P3.1.0)

---

## 1. Architectural Principle

> **Complex epistemic core inside; simpler-than-a-notebook cognitive interface outside.**

TrialMem's SQLite epistemic core (`src/store.js`, `src/topics.js`, `src/retrieval.js`, `src/evidence.js`, `src/projection.js`) already guarantees immutable versioned snapshots, provenance/root tracking, applicability filtering, and private practice isolation. The P3.0 failure came from exposing all 12 domain-internal primitives directly to the LLM as verbose MCP schemas.

We therefore introduce a thin **Cognitive Facade** (`src/cognitive.js`) and **Trusted Identity Resolver** (`src/identity.js`) on top of the untouched epistemic core, keeping 100% backward compatibility with the legacy `full` profile.

---

## 2. Design Decisions

### D1. Trusted Server-Side Identity (`src/identity.js`)
- Resolved statically from trusted server environment variables (never mutable by the LLM):
  - `TRIALMEM_DEFAULT_AGENT_ID` -> `agentId` (optional; when absent, legacy P0/P1 behavior applies)
  - `TRIALMEM_AGENT_NAMESPACE` -> `namespace` (default `"default"`)
  - `TRIALMEM_PROJECT_ID` -> `projectId` (optional)
  - `TRIALMEM_MCP_PROFILE` -> static tool profile (`full` | `minimal` | `read-only` | `admin`, default `full`)
- **Strict identity rules when `agentId` is configured:**
  1. Missing `agent_id` in read/navigation/profile calls automatically inherits `agentContext.agentId`.
  2. Writing a `practice` (via `remember` or `commit_experience`) automatically binds `practice_owner = agentContext.agentId`, making the agent's own practices consistently visible across restarts in `recall`, `list_scopes`, `search_scopes`, `describe_scope`, and `get_profile`.
  3. Any attempt by the LLM to pass a *different* `agent_id` (`arg !== agentContext.agentId`) is **rejected** with `agent_identity_override_forbidden`.
  4. Shared non-practice knowledge (`fact`, `heuristic`, `preference`) remains shared across agents in the DB; private `practice` claims remain strictly invisible to any other `agentId`.

### D2. Minimal Cognitive Interface (`minimal` = 4 tools, `read-only` = 2 tools)
Static JSON schemas (clean flat parameters, no repeated Unicode regexes in exported MCP schemas — strict validation still runs inside the server!):

1. **`recall({ query?, scope?, present?, absent?, limit? })`**
   - Default output: **compact plain text** (`- [C1:v2, candidate] ... (if: ...; not: ...)`), strictly version-pinned and deduplicated.
   - Omitting both `query` and `scope` (or passing `scope: "*"`) lists available top-level scopes compactly (replacing `list_scopes`).
   - Passing `scope` resolves naturally across exact ID, path (`a/b`), slug, and alias:
     - Unique match -> hard-filtered scoped search (with `query`) or deterministic `scoped_browse` (without `query`).
     - Ambiguous match -> returns compact list of candidate scopes (does NOT silently widen to global).
     - Unknown strict `scope` -> returns `unknown_scope` error + suggested closest scopes (does NOT silently downgrade a strict filter to global).
2. **`remember({ text, kind?, applies?, excludes?, topic?, why? })`**
   - Maps cleanly to `Store.call('commit_experience', ...)`:
     - Generates deterministic idempotency key; records honest `agent_report` episode (or `TRIALMEM_EPISODE_SOURCE` if supplied by trusted harness).
     - Never fabricates `verified_excerpt`; never self-promotes to `supported` (remains `candidate`!).
     - Softly resolves `topic` (by ID/path/slug/alias); unknown optional topic is ignored gracefully and noted in the response rather than failing the write.
     - Automatically binds `trustedAgentId` when `kind === 'practice'`.
3. **`revise({ id, reason, text?, action?, applies?, excludes?, topic? })`**
   - Accepts short ref `C1`, version-pinned `C1:v2`, or UUID.
   - If `:vN` is supplied, enforces optimistic concurrency (`head.rev === N`, failing with `revision_conflict` if stale); otherwise reads head inside a single transaction.
   - Records a fresh `agent_report` episode (`pro` for `revise`, `contra` for `contest`), preserves full revision history and prior evidence snapshots, keeps revised claim as `candidate` (never self-approving to `supported`), and supports `revise`, `contest`, and `retire`.
4. **`inspect({ id, version? })`**
   - Accepts `C1`, `C1:v1`, or UUID; returns exact revision snapshot, recorded roots, evidence, topics, applications, and revision history.

### D3. Static MCP Profiles (`TRIALMEM_MCP_PROFILE`)
| Profile | Exposed Tools | Target Use |
|---|---|---|
| `minimal` | `recall`, `remember`, `revise`, `inspect` | Everyday cumulative agent |
| `read-only` | `recall`, `inspect` | Retrieval/assisted read-only sessions |
| `full` *(default)* | All 12 legacy domain tools | Backward compatibility, P0/P1 tests, development |
| `admin` | All 12 domain tools (reserved for owner/admin ops) | Maintenance & diagnostics |

Profile selection is strictly static at server startup; the model cannot escalate profiles at runtime.

### D4. Natural Scope Ergonomics in Both `minimal` and `full`
- Add `TopicStore.resolveScopeRef(ref)` resolving exact `id`, full `path` (`a/b`), exact `slug`, exact `alias` (case-insensitive), returning `{ status: 'unique', scope } | { status: 'ambiguous', matches } | { status: 'not_found', suggestions }`.
- In `full` profile:
  - Strict `topic_ids` still enforces hard validation (never silently falls back to global).
  - Soft `topic_hints` resolves via `resolveScopeRef` and **silently drops unresolved soft hints** so global search proceeds instead of crashing with `unknown_scope`.
- Optional `TRIALMEM_DEFAULT_FORMAT=compact` allows `full` profile callers to opt into compact default without breaking P0/P1 tests that expect `format: "full"` by default.

---

## 3. Non-Goals (Explicitly Preserved Boundaries)
- Epistemic core (`version`, `evidence`, `episode`, `practice_owner`, hard applicability & status filters) is **not** rewritten or weakened.
- No Working Memory, no PostgreSQL, no graph DB, no confidence scoring, no Ollama changes.
