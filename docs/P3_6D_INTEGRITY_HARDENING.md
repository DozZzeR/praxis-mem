# Praxis (`praxis-mem`) P3.6d — Integrity Hardening Report

- **Date:** 2026-12-18
- **Repository:** `git@github.com:DozZzeR/praxis-mem.git`
- **Branch:** `retrieval-v2`
- **Independent Audit Base Commit:** `d35c05f` (verified `HEAD == d35c05f` prior to hardening)
- **Task Commits (logical, atomic, local-only — no `git push`):**
  1. `005be21` — **Task A (P0):** Kind-change ACL bypass fix, authorship vs visibility separation, `TRIALMEM_SHARING_MODE=shared|isolated`
  2. `2df8686` — **Task B (P0):** Engine-level evidence provenance integrity (`owner_review` & `verified_check` binding) + `appendEvidence` `agent_hypothesis` origin fix
  3. `583d47e` — **Task C (P1):** Pre-`LIMIT` SQL deterministic filtering (ACL, active practice, status, `json_each` applicability) + separated active/contested/outside lexical queries + `search_diagnostics`
  4. `6d86058` — **Task D (P1):** Full `premise` preservation, contested warning reservation & omission signaling, per-case batch applicability & warning decoupling
  5. `a17570a` — **Task E (P1):** Opt-in seeded `idGenerator` for deterministic replay benchmarks + unbiased system-integrity smoke test
  6. `fc42fc1` — **Task F (P2):** Episode independence audit + atomic `CognitiveFacade.revise()` via bundled episode in `propose_revision`
- **Guardrails Honored:** Zero paid LLM runs (`$0.00`), zero Ollama, zero edits to owner product repos, zero P3.6 field runs, zero P3.7 implementation, zero retrospective edits to frozen `v1` (`764a86217f4e...`) and `v2` (`e0f96c0d514c...`) corpora, zero `git push`. `src/evidence.js` remained 100% untouched.

---

## 1. Master Defect & Verification Table

| Defect | Reproduction Before Fix (Base `d35c05f`) | Minimal Fix | Result After Fix | Regressions |
| --- | --- | --- | --- | --- |
| **A (P0): Kind-change ACL bypass** | **CONFIRMED (RED):** Agent A created private `practice`, revised `kind -> fact` via full MCP `propose_revision`; Agent B bypassed ACL on `inspect(v1/v2)`, `recall`, `recall_batch`, `review_queue`, `describe_scope` and read private text (`agent_id` became `null`). | Removed all `body.kind !== 'practice'` ACL bypasses across `identity.js`, `store.js`, `retrieval.js`, `topics.js`, `server.js`. Added `TRIALMEM_SHARING_MODE=shared\|isolated` (`isolated` default for existing DB compatibility; `shared` for owner personal multi-LLM collaboration) + additive `version_author` table (`CREATE TABLE IF NOT EXISTS`, zero migration). | **GREEN (`TaskA-A1..A8`):** `isolated` blocks all 6 read paths on v1 & v2 after kind change; `shared` enables cross-agent practice reuse/revision (`sonnet -> gemini -> codex`) while preserving `created_by` & per-version `author_agent` and blocking `owner_review` spoofing. | `0` |
| **B1–B3 (P0): Privileged evidence transfer** | **CONFIRMED (RED):** Claim A's `owner_review` episode accepted onto independent Claim B via `commit_experience` (`has_verified_origin: true`, `supporting_roots: 1`); Claim A's `verified_check` transferable to Claim B; untrusted MCP could attach `verified_check`; `outside`-fit `verified_check` set `has_verified_origin: true`. | Added centralized engine guard `Store._assertEvidenceLinkIntegrity()` enforced across `commit`, `appendEvidence`, and `revise` (all actions: `revise`/`contest`/`retire`): `owner_review` is never transferable outside `Store.review()`; `verified_check` is claim-bound (cannot transfer to another claim) and blocked on untrusted MCP (`trustedHost: false`). Hardened `_claimEpistemicMeta()` to require applicable `fit` + `status === 'supported'` for `owner_review`. | **GREEN (`TaskB-B1..B10`):** All smuggling vectors rejected (`owner_review_not_transferable`, `verified_check_not_transferable`, `verified_check_requires_trusted_host`); original Claim A approval intact; ordinary `agent_report` reuse across claims intact. | `0` |
| **B4 (P0): `appendEvidence` origin downgrade** | **CONFIRMED (RED):** `add_evidence` with `{ text, source, origin: 'agent_hypothesis' }` omitted `origin` in `addEpisode()`, silently storing `'agent_report'`. | Passed `args.episode.origin ?? 'agent_report'` to `this.addEpisode()` in `Store.appendEvidence()`. | **GREEN (`TaskB-B7`):** `origin === 'agent_hypothesis'` preserved; `supporting_roots === 0`, `hypothesis_roots === 2`, `is_hypothesis === true`. | `0` |
| **C (P1): Pre-filter `LIMIT` eviction** | **CONFIRMED (RED):** 30 (and 300) lexically strong `required:['outside']` claims, 40 paused/retired practices, or 40 contested claims filled `LIMIT 30` in `_lexicalClaimSearch()` and evicted 1 applicable claim (`0` included). Same vulnerability in `_gatherClaimsFromScopes()`. | Pushed deterministic ACL, active-practice (`paused`/`retired`), status, and SQLite `json_each` applicability filters BEFORE `LIMIT` in `_buildDeterministicFilterSql()`; separated active (`LIMIT 30`), contested (`LIMIT 6`), and diagnostic `outside` (`LIMIT 4`) queries; added `search_diagnostics` (incl. `semantic_saturated`) to traces without inflating `channelTopK`. | **GREEN (`TaskC-1..C9`):** Applicable claim found cleanly among 300 inapplicable, 40 paused/retired, 40 contested, and 40 other-agent private claims at default `channelTopK=30`; degraded/saturated semantic provider cleanly diagnosed. | `0` |
| **D1–D3 (P1): Premise loss & truncation** | **CONFIRMED (RED):** `projectCompact()` stripped `premise` on tight budget and emitted unconditional statement; explicit `premise` >160 chars was ellipsized (`…`), dropping critical negation at end. | Never strip `premise` in `projectCompact()`/`projectBatch()` — omit claim cleanly if complete line does not fit. Never truncate explicit `item.premise` (`schema.js` already bounds to `<= 400` chars). | **GREEN (`TaskD-D1..D3`):** Full `premise` preserved or whole claim omitted (`omitted_for_budget: 1`). | `0` |
| **D4–D5 (P1): Silent warning loss under budget** | **CONFIRMED (RED):** Active claims consumed entire tight budget and silently dropped `contested` (`C9:v2`) and `not_applicable` warnings with zero signal. | Reserved minimal budget for compact contested warning indicator ONLY when `contested.length > 0` (zero bloat when absent); emit explicit `! [+N contested warning(s) omitted by budget: ...; use inspect]` and `~ [+N not_applicable omitted...]` + return `omitted_contested`, `omitted_not_applicable`. | **GREEN (`TaskD-D4..D5`):** Contested warning signal survives tight budget while respecting whole-response `token_budget`. | `0` |
| **D6–D8 (P1): Batch applicability conflation** | **CONFIRMED (RED):** `projectBatch()` & `recallBatch(format:'full')` stored only Case A's applicability (`applicable`), stripping Case B's `unknown/advisory` status and dropping per-case `contested`/`not_applicable` warnings. | Separated context-independent shared `Notes:` (`includeApplicabilityTag: false`) from per-case `By case:` applicability (`C1:v1` vs `C1:v1 [advisory]`), plus per-case `contested`/`not_applicable` and structured `items` + budget enforcement in both `compact_batch` and `full_batch`. | **GREEN (`TaskD-D6..D8`):** Text deduplicated once; Case A `applicable`, Case B `[advisory]`, Case C `not_applicable`, Case A `contested` all preserved. | `0` |
| **E (P1): Replay harness nondeterminism** | **CONFIRMED (RED):** 5 identical runs of `scale=50, seed=20261215` wobbled (`R0: 0.8889/0.8333`, `R4: 0.8889/0.9444`, `R5: 0.9444/1.0`) because `Store` generated `randomUUID()` IDs used in tie-breaking, making `replay-smoke.test.js` (`R4 > R0`) flaky. | Added opt-in `options.idGenerator` to `Store` (production defaults to `randomUUID()`); injected seeded Mulberry32 ID generator in `experiments/retrieval-replay.js`; removed pre-ordained `R4 > R0` assertion from `replay-smoke.test.js` and added repeatability check. | **GREEN (`TaskE-1..E2`):** 10/10 repeats identical (exact selected claim sets + all metrics); 3 independent seeds (`20261215`, `1337`, `98765`) each 100% deterministic with `0` security leaks. | `0` |
| **F1 (P2): Episode independence** | **AUDITED (CONFIRMED CONSERVATIVE):** Unset `TRIALMEM_EPISODE_SOURCE` falls back to `'agent_report'`, collapsing sessions to 1 root (no false inflation); distinct session sources produce distinct roots. | Retained conservative fallback (did NOT inject per-call random UUIDs); documented operational rule: set `TRIALMEM_EPISODE_SOURCE` per distinct work session/task (e.g. `session:<id>`), never per tool call. | **GREEN (`TaskF-F1`):** 1 root when unset or repeated in one session; 2 roots across 2 distinct session sources. | `0` |
| **F2 (P2): Non-atomic `CognitiveFacade.revise()`** | **CONFIRMED (RED):** `revise()` committed an episode in Tx #1 before `propose_revision` in Tx #2; CAS `revision_conflict` left orphan episode `"REVISE C1:v1: ..."` in DB. | Added optional bundled `episode` field to `propose_revision` (`src/schema.js` + `Store.revise()`), updated `CognitiveFacade.revise()` to commit episode + revision in one single atomic `BEGIN IMMEDIATE` transaction. | **GREEN (`TaskF-F2`):** `0` orphan episodes on CAS conflict/rollback; intentional standalone observations via `commit_experience` remain supported. | `0` |

*No Lumen hypotheses were refuted; every suspected defect reproduced cleanly on `d35c05f` before fixing.*

---

## 2. Architectural Invariants Established

1. **Authorship ≠ Visibility ≠ Authority ≠ Applicability ≠ Provenance:**
   - `version_author(id, rev, agent)` records who authored each revision; `practice_owner(id, agent)` governs private visibility in `isolated` mode **regardless of `current_claim.body.kind`** (changing `kind` cannot un-isolate current or historical versions).
   - `TRIALMEM_SHARING_MODE=shared` is the owner's personal multi-LLM collaboration mode (`sonnet`/`gemini`/`codex` share experience while retaining exact per-version authorship and privileged-authority boundaries); `isolated` remains the default when unset to preserve existing experimental DBs/protocols.
2. **Evidence Provenance Non-Transferability (Engine-Enforced):**
   - `owner_review` episodes are strictly bound to the exact `(claim_id, rev)` created inside `Store.review()` and rejected on all other write paths.
   - `verified_check` episodes are claim-bound in the engine (cannot be linked to a second independent claim) and rejected on untrusted MCP (`trustedHost: false`).
   - `has_verified_origin` requires positive polarity + applicable `fit` (plus `status === 'supported'` for `owner_review`).
3. **Pre-`LIMIT` Deterministic Candidate Qualification:**
   - Active recall never lets inapplicable (`outside`), `paused`/`retired`, `contested`, or ACL-excluded records consume `LIMIT` slots in SQLite. External semantic providers lacking pre-filter pushdown emit `search_diagnostics.semantic_saturated`.
4. **Semantic Integrity of Compact & Batch Projection:**
   - Compactness never strips or truncates explicit `premise`, never silently drops `contested` warnings under tight budgets, and never conflates different per-case applicability states across batch cases.
5. **Reproducible Research Benchmarks Without Polluting Production IDs:**
   - Production uses cryptographic `randomUUID()`; seeded benchmarks inject `idGenerator` explicitly; integrity tests assert repeatability and zero leaks, not pre-ordained scientific winners.
6. **Atomic Cognitive Revisions:**
   - `CognitiveFacade.revise()` writes the revision episode and claim version in one SQLite transaction (`0` orphan episodes on rollback).

---

## 3. Full Verification Summary

### 3.1 Automated Tests (`70` existing + `18` new = **`88` total**)
- **Standard `npm test` (parallel):** **`88/88` PASS** (`0` fail, `91.5s`).
- **Sequential `node --test --test-concurrency=1 test/*.test.js`:** **`88/88` PASS** (`0` fail, `154.3s`).
- **New test files added (18 tests):**
  - `test/p3-6d-task-a-authorship-sharing.test.js` (3 tests: A1–A8)
  - `test/p3-6d-task-b-evidence-provenance.test.js` (4 tests: B1–B10)
  - `test/p3-6d-task-c-eviction-overfetch.test.js` (3 tests: C1–C9)
  - `test/p3-6d-task-d-projection-integrity.test.js` (4 tests: D1–D8)
  - `test/p3-6d-task-e-determinism.test.js` (2 tests: 10-repeat + 3-seed determinism)
  - `test/p3-6d-task-f-episode-atomicity.test.js` (2 tests: F1–F2)

### 3.2 Determinism Results (`scale=50, tokenBudget=256, limit=5`)
- **10 consecutive repeats (`seed=20261215`):** `10/10` bit-identical selected claim sets & metrics across all 7 modes.
- **Multi-seed check (0 security leaks across all TrialMem modes):**
  - `seed=20261215`: `R0_p0_full=0.8889`, `R1_flat_fts=0.8889`, `R4_scoped_lite=0.9444`, `R5_scoped_hybrid=1.0000`
  - `seed=1337`: `R0_p0_full=0.8333`, `R1_flat_fts=0.8889`, `R4_scoped_lite=0.9444`, `R5_scoped_hybrid=1.0000`
  - `seed=98765`: `R0_p0_full=0.8333`, `R1_flat_fts=0.8889`, `R4_scoped_lite=0.9444`, `R5_scoped_hybrid=1.0000`

### 3.3 P3.6c Frozen Corpora Re-Check (`postfix-p36d`, temp copies, both DB SHA-256 unchanged)
- `v1` (`764a86217f4e...`) & `v2` (`e0f96c0d514c...`) verified **100% bit-identical** before & after.
- **`original_20` (19 mechanisms, `token_budget=700`):**
  - `v2`: **`18/19 (94.7%)`** mechanisms, `15/16` full, `13/16` Top-1, `0` false shielding, `relShare 33.13% -> 33.54%`, distractors `61 -> 59`, avg tokens `582.3 -> 573.45` (`0` regressions).
  - `v1`: `14/19 (73.7%)`, `11/16` full/Top-1, `relShare 35.19% -> 37.71%`, distractors `34 -> 25`, avg tokens `553.5 -> 501.25` (`0` regressions).
- **`heldout_12` (7 mechanisms, `H5–H8` alt-slugs, `H11` empty):**
  - `v2`: **`7/7 (100%)`** mechanisms, **`7/7 (100%)` Top-1**, `0` false shielding, `0` inapp on `H5–H8`, `1/1` `H11`, distractors `39 -> 36`, avg tokens `567.4 -> 551.0` (`0` regressions).
  - `v1`: improved `3/7 -> 4/7` (`H4` rescued `C5` cleanly when full-premise budgeting dropped an oversized distractor), distractors `24 -> 19`.

### 3.4 Schema Sizes, `src/` Scope, DB Compatibility & Trade-Offs
- **MCP Tool Schema Bytes (unchanged — `0 B` delta!):**
  - `minimal` (4 tools): **`2,189 B`** (`< 2,200 B`)
  - `read-only` (2 tools): **`699 B`** (`< 1,000 B`)
- **`src/` Diff (`d35c05f..fc42fc1`):** `8` files changed (`+461 / -142` lines): `store.js`, `retrieval.js`, `projection.js`, `identity.js`, `cognitive.js`, `server.js`, `topics.js`, `schema.js`. `src/evidence.js` untouched.
- **Existing DB Migration:** **None required.** Only additive `CREATE TABLE IF NOT EXISTS version_author (...)` in `ddl`; verified on a temp copy of frozen `t_warm_v2.sqlite` (`TaskA-A8`).
- **Known Limitations & Trade-Offs Documented:**
  1. External semantic providers (e.g., `MemPalaceProvider`) cannot push applicability/ACL filters into remote vector search; mitigated by `search_diagnostics.semantic_saturated` + SQLite authoritative post-filtering and Lite lexical pre-`LIMIT` pushdown.
  2. Preserving full explicit `premise` (up to `400` chars) slightly reduces max claims packed under very tight budgets (`token_budget <= 100`) — intentional safety trade-off so conditional knowledge is never delivered as unconditional advice.
  3. Default `TRIALMEM_SHARING_MODE` remains `isolated` so existing experimental scripts/DBs do not silently change behavior; owner personal deployments should set `TRIALMEM_SHARING_MODE=shared` and per-session `TRIALMEM_EPISODE_SOURCE`.
  4. **Deferred to P3.7 (not implemented here):** near-duplicate hypothesis deduplication, reflection-time retrieval (`retrieval for reflection` vs `retrieval for action`), practice maturation, `helpful`/`harmful` application feedback weighting, and cross-model competence transfer evaluation.
