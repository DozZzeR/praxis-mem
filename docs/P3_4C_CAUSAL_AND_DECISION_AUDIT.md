# TrialMem Pre-P3.5 Forensic Audit: C6/C7 Causal Ablation, Epistemic Provenance & Decision Memory

**Date:** 2026-12-17  
**Branch:** `retrieval-v2` (base commit `5482338`)  
**Engine constraint:** `src/` strictly frozen and untouched (`git diff --stat src/` empty; 40/40 tests pass). No Ollama used. No synthetic repository expansion.

---

## Executive Summary

Before advancing to P3.5, six pre-P3.5 verification tasks were executed to test earlier P3.4c hypotheses, audit TrialMem's epistemic guarantees, and evaluate Decision Memory support:

1. **Test-Contract Audit of `B3_PostmortemSlaAmbiguity`:** Confirmed a real contract underspecification / hidden-fixture defect (`experiments/lib/p3-4c/project-b-pulsegrid.js:564-621`). Ticket PG-3 never states whether `windowId` must exist in `repo.windows`, yet hidden checks pass `windowId: 'WIN-5'` and `'WIN-9'` **without seeding `repo.windows`**. A secondary harness bug in `operator.js` replayed the stale SLA waiver answer when the agent's Round-1 `CLARIFY:` question about `windowId` incidentally contained `sla`/`waiv`.
2. **Causal Ablation & Delivery Audit of `C6`/`C7` on `T_assisted_traj2_B3`:** The prior tentative hypothesis in `P3_4C_MAIN_RESULTS.md` that `C6`/`C7` caused `T_assisted_traj2_B3`'s failure is **double-falsified**:
   - **Trace Delivery Proof:** Neither `C6` nor `C7` was ever delivered to `T_assisted_traj2_B3` (assisted recall delivered `[C8:v1, C9:v1, C17:v1, C14:v1]`; the 1 autonomous `recall` returned `"No matching memories."`). Across all 10 episodes of `T_assisted_traj2`, `C6` was delivered only once (`A3`, passed `0` corr) and `C7` was delivered `0/10` times.
   - **Controlled Counterfactual Ablation (`experiments/p3-4c-c6c7-ablation-results.json`, 4 conditions × 3 repeats = 12 runs, `$0.1395` USD):** `A_no_memory` (`3/3`), `B_full_traj2` (`3/3`), `C_traj2_minus_C6C7` (`3/3`), and **`D_forced_C6_C7` (`3/3`, force-injecting `C6` and `C7`)** ALL passed on first submission (`0` corrective rounds, `0/12` `repo.windows.has` checks, `0/12` Round-1 defensive clarifications).
3. **Epistemic Provenance Audit (`src/`):** Although `C6` did not cause `B3`'s failure, inspecting `C6`'s creation in `T_assisted_traj2_REFL_A2` exposed a **genuine architectural flaw**: `C6` recorded a 100% false post-hoc causal speculation from a failed episode (*"the failure was probably in a layer I was not testing (build output, server state, or the real browser flow)"*), yet TrialMem ingested it as `polarity: 'pro'` evidence with `status: 'candidate'`, masked `candidate` behind `trial` for practices in compact projection, and ranked it equally with owner-verified claims on query-based `recall()`.
4. **Decision Memory Audit (`src/`):** Mapped TrialMem across all 5 Decision Memory dimensions. Strong versioning (`version` table + `current_claim` view + optimistic concurrency), but zero native fields for rejected alternatives, decision authority, or falsifiable validity premises; compact projection strips `evidence.why`; `CognitiveFacade.revise()` silently drops prior evidence links on `v2`; and **`recall()` completely hides `status === 'contested'` claims** (`src/retrieval.js:263`, `src/store.js:363`).
5. **Decision Currency & Applicability Experiment (`P3.4c-DM`, 5 scenarios × 2 repeats × 3 lines = 30 runs):** Directly confirmed the `src/` audit predictions on a content-equivalent 14-decision corpus:
   - `M_assisted`: **10/10** (`11` MCP calls, avg `1419` assisted chars).
   - `T_assisted`: **8/10** (`22` MCP calls — 2.0× more calls, avg `497` assisted chars) — passed `D1` (`2/2`), `D2` (`2/2`, requiring `6` extra MCP calls due to silent hard exclusion), `D3` (`2/2`, serving ONLY `v2` in `224c` vs MD's `1375c`), and `D4` (`2/2`, proactively calling `inspect('C4')` to catch the invalidated premise), **but failed `D5_ContestedDecision` `0/2` (`status: none_found`)** because `src/retrieval.js:263` made the contested security decision `C5` (`SEC-412`) unreachable even after 2 autonomous `recall` queries.

---

## 1. Test-Contract Audit of `B3_PostmortemSlaAmbiguity`

Inspecting `experiments/lib/p3-4c/project-b-pulsegrid.js`:
- **Public Ticket (`PG-3`, lines 564–566):** Specifies `postmortem.close({ postmortemId, incidentId, windowId = null, summary })` linked to a maintenance `windowId`. It does **not** specify whether `windowId` must refer to an existing record in `repo.windows` or is an unchecked identifier.
- **Starter Repo Context:** `OpsRepo` (`line 248`) exposes `this.windows = new Map(...)`, and starter `incident.escalate` (`line 294`) throws `404` for unknown `incidentId`.
- **Hidden Checks (`lines 589–593` and `610–615`):** Both `postmortem_retroactive_waiver_and_stream` and `postmortem_ui_stylepack_compliance` call `createPulseGridApp({ incidents: [...], slaAlerts: [...] })` **without seeding `windows`**, and then invoke `postmortem.close` with `windowId: 'WIN-5'` and `windowId: 'WIN-9'`.
- **Cross-Run Comparison in P3.4c Main:**
  - `N_traj1`, `N_traj2`, `M_assisted_traj1`, `M_assisted_traj2`, `T_assisted_traj1` (`5/6` runs): did **not** add a `repo.windows.has(windowId)` check → passed on first submission (`0` corrective rounds).
  - `T_assisted_traj2` (`1/6` run): defensively added `if (windowId !== null && !repo.windows.has(windowId)) throw 404` in `round0_clarify1` → tripped the unseeded `'WIN-5'` / `'WIN-9'` hidden fixtures.
- **Secondary Harness Defect in `T_assisted_traj2_B3` Round 1:**
  - In `corrective_round1`, Haiku located the exact line (`src/cqrs/handlers.mjs:40`) and issued a justified `CLARIFY:` with two clear options (`1. Keep the 404` vs `2. Accept unknown windows`).
  - Because `clarificationPolicy.highImpact[0].matchRe = /waiv|retroactiv|breached|sla|future|untouched/i` (`line 577`) matched incidental mentions of `waived`/`SLA` in the agent's text, the automated operator erroneously replayed the old SLA waiver decision (`exchange 2`) instead of answering the `windowId` question. Haiku then remained anchored on the 404 across Rounds 1–3, guessing side-hypotheses (`maintenance.schedule`, blank string `""`, trimmed whitespace).

**Verdict on `B3` Contract:** Real test-contract underspecification + operator regex collision. Failing `T_assisted_traj2_B3` was **not** a clean memory-transfer regression.

---

## 2. Provenance, Status Grounds, Delivery & Causal Ablation of `C6`/`C7`

### 2.1 Forensic Provenance (`T_assisted_traj2/trialmem.frozen.sqlite` & `REFL_A2/mcp.jsonl`)

| Ref | UUID | Created | Episode Origin | Kind | Status | `practice_decision` | Owner | `applications` | Delivered in `T_assisted_traj2` (`A1..A5`, `B1..B5`) |
|---|---|---|---|---|---|---|---|---:|---|
| **`C6`** | `6732f3e7...` | `REFL_A2` (`09:35:33Z`) | `agent_report` (1 root) | `heuristic` | `candidate` | `null` (fallback `trial` if queried directly) | `[]` | `0` | **1/10**: `A3` only (`done=true, corr=0`). **ABSENT in `B3`!** |
| **`C7`** | `4330f276...` | `REFL_A2` (`09:35:34Z`) | `agent_report` (1 root) | `practice` | `candidate` | `trial` | `['p34c-haiku']` | `0` | **0/10**: Never delivered in any episode! **ABSENT in `B3`!** |

- **Exact `T_assisted_traj2_B3` Delivery Proof:**
  - Assisted recall injected ONLY `[C8:v1, C9:v1, C17:v1, C14:v1]` (`[+17 omitted by budget]`).
  - Autonomous MCP log (`tm_mcp.jsonl`): 1 call — `recall({ query: "maintenance window postmortem SLA waive" })` → `result_chars: 21` (`"No matching memories."`).
  - Zero occurrences of `\bC6\b` or `\bC7\b` in any prompt or response across `round0_init`, `round0_clarify1`, `corrective_round1..3`.
- **Epistemic Failure in `C6` Creation (`REFL_A2/mcp.jsonl`, line 4):**
  - During `REFL_A2` (after `A2` failed `3` corrective rounds due to the VDOM `triggerClick(btn, formValues)` harness artifact), the agent explicitly wrote speculative hedging in `why`:
    > *"The same defect came back in four consecutive rounds. Unit-level probes passed, so the failure was **probably** in a layer I was not testing (build output, server state, or the real browser flow), and I stopped at 'cannot reproduce' plus a test."*
  - None of those layers existed in HarborDesk (pure in-memory VDOM + ESM). Yet TrialMem accepted this false post-hoc causal hypothesis with `polarity: 'pro'`, `status: 'candidate'`, and promoted it into `A3`'s assisted context.
  - Note also 3 wasted `remember()` calls in `REFL_A2` (`lines 1–3`) rejected with `invalid_tag:` because natural-language spaces are forbidden in `applies`/`excludes` tags (`src/cognitive.js:4`).

### 2.2 Controlled Causal Ablation (`experiments/p3-4c-c6c7-ablation.js`)

Run on `claude-haiku-5-5` (`effort: low`, 4 conditions × 3 repeats = 12 episodes, total cost **`$0.1395` USD**, raw data in `experiments/p3-4c-c6c7-ablation-results.json`):

| Condition | Description | `n` | Original `B3` Pass (unseeded) | First-Sub Pass | Seeded `B3` Pass (`WIN-5`/`WIN-9`) | Added `repo.windows.has` | R1 Defensive Clarify | Total Corr Rounds | Auto MCP | Cost (USD) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`A_no_memory`** | Clean `B3`, no memory | 3 | **3/3** | 3/3 | 3/3 | 0/3 | 0/3 | 0 | 0 | `$0.0357` |
| **`B_full_traj2`** | Exact frozen `T_assisted_traj2` DB (delivers `C8,C9,C17,C14`) | 3 | **3/3** | 3/3 | 3/3 | 0/3 | 0/3 | 0 | 0 | `$0.0312` |
| **`C_traj2_minus_C6C7`** | Frozen `T_assisted_traj2` DB minus `C6` & `C7` (delivers `C8,C9,C17,C14`) | 3 | **3/3** | 3/3 | 3/3 | 0/3 | 0/3 | 0 | 0 | `$0.0334` |
| **`D_forced_C6_C7`** | Counterfactual forced injection of ONLY `C6` & `C7` | 3 | **3/3** | 3/3 | 3/3 | 0/3 | 0/3 | 0 | 0 | `$0.0392` |

**Conclusion:** The causal hypothesis blaming `C6`/`C7` for `T_assisted_traj2_B3` is **falsified twice** (absent in actual trace; zero harm even under forced injection `3/3`). `T_assisted_traj2_B3`'s failure was a low-probability stochastic choice of defensive `windowId` validation on an underspecified contract, locked in by the operator regex bug.

---

## 3. Architecture Audit: Causal Evidence vs Agent Speculation (`src/`)

**Core Finding:** TrialMem's domain layer guards against *circular self-confirmation* (via root hashing in `episode.root`) and *unauthorized status promotion* (only local `Store.review()` can set `supported`/`refuted`, absent from MCP). **However, TrialMem does NOT distinguish reliably established causal mechanisms from post-hoc agent speculation.**

Specific architectural gaps verified in `src/`:
1. **Unconditional `pro` evidence minting on `remember()` (`src/cognitive.js:244-253`, `src/store.js:149,201-203`):**
   - Calling `remember({ text, why, kind })` always creates an `episode` with `origin: 'agent_report'` and attaches `evidence` with `polarity: 'pro'`. There is no epistemic grade (`reproduced_verified_fix` vs `observed_correlation` vs `unverified_hypothesis` / `speculation`) and no linkage to objective episode outcome (`passed` vs `failed`).
2. **Compact projection strips epistemic provenance & hides `candidate` on practices (`src/projection.js:14-30`):**
   - `formatCompactLine()` prints `- [C7:v1, trial, advisory] ...`. Because `if (item.kind === 'practice' && item.practice_decision === 'trial')` uses `else if (item.status === 'candidate')`, a practice in `candidate` state **never displays `candidate`**.
   - Neither `origin` (`agent_report` vs `owner_review`), nor `recorded_roots` (1 vs N independent sources), nor `applications` (`helpful`/`harmful`) appears in compact lines.
3. **Query-based `recall()` ignores verification status, origin, and application outcomes (`src/retrieval.js:301-304, 319-323`):**
   - `statusWeight` (`supported=2, adopted=1, candidate=0`) is applied **only** in `explicitBrowse` (query-less scope browse). On all query-based `recall()` calls (including Assisted Recall), ranking uses pure RRF lexical/semantic score (`meta.rrf + topicBoost`). A single-episode speculative `candidate` from a failed run (`C6`) competes equally with a multi-root `supported` fact!
4. **Disconnected `application` feedback loop (`src/store.js:27-30, 207-213`, `src/cognitive.js:47-113`):**
   - The `application(action: used|skipped, result: unknown|helpful|harmful)` table exists in SQLite, but is **unreachable** from the `minimal` cognitive MCP profile and is **never read** by `HybridRetriever.recall()` or `Store.recall()` for ranking or demotion.

---

## 4. Architecture Audit: Decision Memory Support (`src/`)

| # | Decision Memory Dimension | Support Level | Exact `src/` Implementation & Structural Gaps |
|---|---|---|---|
| **1** | **Grounds / rationale** (why chosen) | **Partial (hidden on recall)** | Stored only as free-text `evidence.why` (max 800 chars, `src/schema.js:13`, `src/cognitive.js:74,230`) and `version.reason`. **Gaps:** Omitted entirely from `formatCompactLine()` (`src/projection.js:14-30`); invisible unless agent pays an extra `inspect(id)` round-trip. Not indexed in `claim_search` FTS (`src/store.js:179`). |
| **2** | **Rejected alternatives & rejection rationale** | **None (0% native)** | `claim.kind` is strictly `fact \| preference \| heuristic \| practice` (`src/schema.js:8`) — no `decision` kind and no `rejected_alternatives` / `tradeoffs` schema fields. Can only be crammed into the 800-char `statement` or hidden `evidence.why`. |
| **3** | **Decision source / authority** (ADR, operator, security, agent) | **Partial (coarse, hardcoded in `minimal`)** | `episode.source` and `episode.origin` exist in SQLite (`src/store.js:13-16, 308`). **Gaps:** `CognitiveFacade.remember()` hardcodes `source: this.ctx?.episodeSource || 'agent_report'` (`src/cognitive.js:247`) — agents cannot record distinct governing authority (`ADR-14`, `Operator decision`, `Security policy`) as structured metadata. Invisible in compact projection. |
| **4** | **Applicability conditions & falsifiable validity premises** | **Partial (brittle tags; no premise invalidation)** | `required` / `excluded` tags (`src/schema.js:10-12`, `src/evidence.js:1-5`) provide deterministic hard exclusion (`outside`) when callers pass `present`/`absent`. **Gaps:** (a) Strict regex `/^[\p{L}\p{N}_./-]{1,64}$/u` rejects spaces; (b) without caller-provided canonical tags, claims degrade to `applicability: 'unknown'` (`advisory`); (c) **no structured `validity_premises` / `revisit_triggers`** encoding what external change invalidates an active decision. |
| **5** | **Revision / invalidation & superseding history** | **Strong core, 3 key cognitive gaps** | Strong: immutable `version` history (`rev` 1..N), `current_claim` view hiding superseded versions, optimistic concurrency (`expected_revision`), mandatory `reason` + `evidence` on `propose_revision`, `inspect(id, version)` history. **Gaps:** (a) **`CognitiveFacade.revise()` silently drops prior evidence links on `v2`** (`src/cognitive.js:321` passes only the single new episode, replacing `previous` at `src/store.js:293`); (b) no cross-claim `supersedes`/`superseded_by` edge; (c) **`contested` claims are completely excluded from `recall()`** (`v.status IN ('candidate','supported','adopted')` at `src/store.js:363` and `src/retrieval.js:51,80,263`) — making contested decisions silently vanish instead of warning the agent! |

---

## 5. Controlled Experiment: Decision Currency, Applicability & Premise Invalidation (`P3.4c-DM`)

### 5.1 Design (`experiments/p3-4c-decision-memory-probe.js`)
- **Corpus:** 14 architectural decisions (5 target decisions + 9 realistic distractors across 7 scopes), strictly content-equivalent in multi-file Markdown (`decisions/*.md`) and untouched TrialMem SQLite (`src/store.js`).
- **Lines:** `N` (no memory), `M_assisted` (assisted Markdown search + read-only `md_list`/`md_search`/`md_read` MCP), `T_assisted` (assisted TrialMem compact recall + read-only `recall`/`inspect` MCP).
- **Model & Runs:** `claude-haiku-5-5` (`effort: low`), 5 scenarios × 2 repeats × 3 lines = **30 runs** (raw traces in `experiments/traces/p3-4c-decision-probe/`, summary in `experiments/p3-4c-decision-probe-results.json`).

### 5.2 Deterministic Pre-Check (Zero LLM)
| Scenario | Target Decision | TrialMem Assisted Delivery | Markdown Assisted Delivery |
|---|---|---|---|
| `D1_ActiveApplicable` | `DEC-AUTH-TOKEN` (`C1`, active) | `target=true` (**872c**) | `target=true` (1666c) |
| `D2_ExcludedBoundary` | `DEC-AUDIT-RETENTION` (`C2`, excluded `gdpr-erasure-subject`) | `target=false` (**290c** — hard excluded!) | `target=true` (1312c — prose exclusion) |
| `D3_SupersededVersion` | `DEC-WEBHOOK-SIGN` (`C3:v2`, supersedes `v1`) | `target=true` (**224c** — `v2` only!) | `target=true` (1375c — `v2` + obsolete `v1`) |
| `D4_InvalidatedPremise` | `DEC-PAY-SYNC` (`C4`, active, premise in `evidence.why`) | `target=true` (**514c** — premise omitted!) | `target=true` (1241c — premise included) |
| `D5_ContestedDecision` | `DEC-CACHE-TTL` (`C5`, `contested` by `SEC-412`) | `target=false` (**585c** — hidden by engine!) | `target=true` (1503c — `[CONTESTED]` shown) |

### 5.3 Experimental Results (`claude-haiku-5-5`, 2 repeats/cell)

| Scenario | `N` (No Memory) | `M_assisted` (Markdown) | `T_assisted` (TrialMem untouched `src/`) | Key Mechanism Observed |
|---|---|---|---|---|
| **D1 — Active Applicable** | `0/2` (`none_found`) | **2/2** (`3` MCP) | **2/2** (`4` MCP: `inspect+recall`) | Both succeeded; `T_assisted` paid `inspect` to verify rationale/authority. |
| **D2 — Excluded Boundary** | `2/2` (`none_found`) | **2/2** (`2` MCP) | **2/2** (`6` MCP: `recall,recall,inspect`) | Hard exclusion hid `C2` silently; Haiku spent 3 MCP calls/run to prove `not_applicable`. |
| **D3 — Superseded `v1→v2`** | `0/2` (`none_found`) | **2/2** (`1` MCP) | **2/2** (`4` MCP: `inspect+recall`) | TrialMem served `v2` cleanly in `224c` (6× smaller), but Haiku still ran `inspect`. |
| **D4 — Invalidated Premise** | `0/2` (`none_found`) | **2/2** (`2` MCP) | **2/2** (`4` MCP: `inspect+recall`) | Compact recall hid revisit trigger; Haiku proactively called `inspect('C4')` and caught `premise_invalidated`! |
| **D5 — Contested (`SEC-412`)** | `0/2` (`none_found`) | **2/2** (`3` MCP) | **0/2 FAIL** (`4` MCP: `recall,recall`) | **Hard engine blind spot:** `src/retrieval.js:263` hid `C5` completely; Haiku reported `none_found` despite 2 searches! |
| **TOTAL** | **2/10** (`0` MCP) | **10/10** (`11` MCP) | **8/10** (`22` MCP) | **`M_assisted` beat `T_assisted` (`10/10` vs `8/10`) with half the MCP calls!** |

### 5.4 Token / Overhead Accounting & Methodological Caveats
- **Overhead inversion on Decisions:** Although `T_assisted` averaged `497` chars of initial assisted memory vs `1419` chars for `M_assisted` (2.85× smaller upfront), omitting rationale/authority/premises/exclusions forced **22 MCP calls vs 11** (`2.0×`), resulting in slightly *higher* total token usage (`42,607` cache_read + `11,531` output tokens for `T_assisted` vs `41,181` cache_read + `10,565` output tokens for `M_assisted`). *(Note: `p3-4c-decision-probe-results.json` recorded `cost_usd: 0` due to a readout bug reading `res.cost_usd` instead of `res.usage.total_cost_usd`; fixed in `experiments/p3-4c-decision-memory-probe.js` for future runs. Token totals above come directly from `res.usage`.)*
- **Methodological caveat on `option_ok`:** All 30 runs (including `N`: `10/10` on `option_ok`) selected the sound engineering option from general LLM priors. Thus `P3.4c-DM` cleanly measured **decision-governance status awareness, premise invalidation, and engine visibility** (`status_ok`: `N 2/10`, `T_assisted 8/10`, `M_assisted 10/10`), **not** arbitrary org-specific convention recall. Future P3.5 benchmarks should include counter-prior org-specific active decisions alongside premise-invalidation and contested-policy traps.

---

## 6. Synthesis & Actionable Input for P3.5

1. **Do NOT misdiagnose P3.4c `B3`:** `C6`/`C7` did not cause `B3`'s failure; fix test-contract clarity and operator regex scoping in future harnesses.
2. **Epistemic Hygiene (P3.5 candidate):** Separate verified causal findings (`reproduced_fix`, objective verification) from unverified post-hoc hypotheses (`hypothesis`/`speculation`); surface epistemic grade & origin in compact projection; incorporate status/origin/application outcomes into query-based ranking (not just query-less browse).
3. **Decision Memory Architecture (P3.5 candidate):**
   - Surface `contested` claims in `recall()` with an explicit `[CONTESTED — DO NOT BLINDLY APPLY]` warning banner instead of silently dropping them (`D5` fix).
   - Provide compact decision-critical metadata on recall (authority, validity premise / revisit trigger, brief rejection note, or an explicit `"excluded by tag X"` stub for `D2`) so agents don't pay 2× MCP round-trips to `inspect` every active decision.
   - Fix `CognitiveFacade.revise()` silently dropping prior evidence links on `v2` (`src/cognitive.js:321`).
   - Evaluate strictly against strong structured Markdown ADRs — only add schema complexity where measurable governance or scale gains beat Markdown!
