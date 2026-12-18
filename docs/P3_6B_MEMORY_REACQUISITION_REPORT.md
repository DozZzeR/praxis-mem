# TrialMem P3.6b — Memory Reacquisition & Semantic Quality Report (v1 vs v2)

- **Date:** 2026-12-18
- **Branch / Engine Baseline:** `retrieval-v2`, frozen unmodified engine commit `7572813` (`src/` untouched; `64/64` tests PASS)
- **Control Corpus (`v1`, frozen bit-identical):** `experiments/p3-6-warmstart/` (`T_warm_transfer`: 26 claims, `M_warm_transfer`: 7 `.md` files)
- **New Corpus (`v2`, fresh isolated reacquisition):** `experiments/p3-6b-warmstart-v2/` (`T_warm_v2`: 40 claims, `M_warm_v2`: 7 `.md` files)
- **Source Material:** Identical 4 retrospective engineering ledgers (`Q`, `P`, `V`, `F`), identical pre-registered ingestion order (`Q -> P -> V -> F`), zero `DozerClawBot` input, zero paid LLM API calls, zero Ollama runs.
- **Methodology Guardrails:** Fresh isolated consolidation subagent with zero access to `v1` claims/tags or P3.6a diagnostic examples; blind retrieval benchmark (`retrieval-benchmark-spec.json`, 20 cases across Categories A–E) pre-registered **before** `v2` consolidation; zero post-hoc tuning of `v1` or `v2` after seeing benchmark results; all SQLite benchmark reads executed strictly on temporary copies in `os.tmpdir()` with pre/post SHA-256 verification.

---

## 1. Executive Summary

Reacquiring retrospective memory under general semantic-quality principles (atomicity, logical AND-vs-OR discipline in `required`, 4-way context separation, selectivity) produced a **dramatically cleaner, more atomic, and denser memory corpus (`v2`)**, while simultaneously exposing a **major, previously hidden TrialMem retrieval-engine defect** and a **real `excluded`-tagging trade-off**:

1. **Semantic & Structural Gains (`v2` over `v1`):**
   - **Atomicity:** `40` crisp single-thought claims (avg `354.7` chars, `-34%` vs `v1`'s `539.8` chars), decomposing multi-thought bundles (`F-E6` -> 5 atomic claims including standalone `C36` for code-review verification; `V-E2` -> 3 claims separating SQLite `select_for_update` no-op `fact` `C22` from TTL-mutex `hypothesis` `C23` and ORM JSON `update_fields` `C24`; `Q-E1` -> `C1`/`C2`; `Q-E3` -> `C5`/`C6`; `P-E1` -> `C11`/`C12`/`C13`; `P-E2` -> `C14`/`C15`/`C16`).
   - **Applicability Vocabulary Hygiene:** `required` tags dropped from `4.96`/claim (`117` distinct tags, `94.0%` singletons) in `v1` to `0.47`/claim (`12` distinct tags, `50.0%` singletons) in `v2`.
   - **Cross-Stack False Exclusions Eliminated:** On blind Category B (cross-stack transfer), `v1` suffered **`5/5` (`100%`) false exclusions** (`outside_applicability`). `v2` had **`0/5` false exclusions**, placing standalone atomic claims `C22` (`B2`) and `C36` (`B4`) at **Rank #1**.
   - **2× Budget Packing Density & 100% Observability:** Under identical `token_budget = 700`, `v2` delivered **`4.55` intact claims/query** vs `v1`'s `2.25` (`20/20` delivery integrity for both; `0` truncated consolidation log entries in `v2` vs `9` in `v1`).
   - **Strict Epistemic & Provenance Integrity:** `40/40` `candidate`, `0` auto-promoted `supported`, `0` forged `owner_approved` or `verified_check`, `0` `DozerClawBot`/secret/PII leaks, `8/8` routine baselines cleanly rejected as `NO_WRITE`.

2. **Headline Empirical Discovery — "Untagged-Claim Ranking Inversion" in Frozen Engine `7572813`:**
   - Despite `0` false exclusions, `v2` tied `v1` on overall relevant recall (`11/16 = 68.8%`) and trailed on Rank-#1 (`9/16` vs `11/16`) because **all 5 of `v2`'s misses (`B1`, `B3`, `B5`, `E1`, `E2`) and `A1`'s rank drop (#1 -> #5) were caused by an unintended interaction in `src/evidence.js:3` + `src/retrieval.js:308,359–363`**:
     - `applicability()` (`src/evidence.js:3`) returns `'unknown'` for any claim with **any** `required` OR `excluded` tag not echoed in `present`/`absent`, whereas a claim with `required: [], excluded: []` returns `'applicable'` unconditionally.
     - `src/retrieval.js:308` lets zero-lexical-match `scope_gather` claims into `surviving` whenever `fit === 'applicable'`.
     - `src/retrieval.js:359–363` sorts `applicable` **strictly before** `unknown` as the hard primary key ahead of FTS/RRF score (`b.score - a.score`).
     - **Result:** Any zero-hit untagged claim (`req=[], excl=[]`) strictly outranks and budget-starves a `#1` FTS match that honestly declares even one `required` OR `excluded` boundary! On `B5` (`C35`) and `E1` (`C30`), the target claims had `required: []` and were starved **solely because they honestly declared an `excluded` tag** (`prefer-duplicate-over-lost-alert`, `strict-role-hierarchy`). `v1` accidentally masked this engine bug because `0/26` `v1` claims were untagged, so all surviving `v1` claims tied at `'unknown'` and ranked purely by FTS RRF score.

3. **Real Semantic Trade-Offs & Weaknesses in `v2` (Reported Candidly):**
   - **Sparse `excluded` tagging (`5/40 = 12.5%` claims vs `26/26` in `v1`):** `v2` placed most exclusion boundaries in prose `premise` rather than structured `excluded` tags (`C1`, `C17`, `C37`, `C11`, `C16`). In Category D (truly inapplicable), `v2` had **`4/4` false actionable inclusions** (`3` from missing `excluded` tags in `D2`–`D4`, plus `1` closed-vocabulary slug mismatch in `D1`: `security-gate` vs `security-authz-gate`), whereas `v1` suppressed `4/4` (with the caveat that `D1`–`D4` slugs aligned with `v1`'s ledger vocabulary).
   - **Residual non-atomic bundle (`C37`):** Bundles PostgreSQL RLS membership helpers, `ALTER DEFAULT PRIVILEGES`, and login-token rate-limiting (`ask-use-ask`) behind `required: ["postgres", "rls"]`.
   - **Borderline selectivity (`C19`, `C40`):** `v2` wrote `C19` (`P-E6` terminology oscillation, honestly marked `agent_hypothesis`) where `v1` sensibly chose `NO_WRITE`; `C40` (whole-system review complement to mutation testing) is somewhat broad.

4. **Recommendation:** Do **not** run the DozerClawBot field experiment yet on `v2` with unmodified `7572813` (ranking inversion actively punishes `v2`'s honest boundaries), and do **not** revert to `v1` (`100%` cross-stack false exclusions). First approve a surgical, TDD-verified P3.6c retrieval-ranking fix (`src/retrieval.js`) and re-score the exact same frozen `v1` and `v2` corpora on `retrieval-benchmark-spec.json`.

---

## 2. Quantitative Structural Comparison (`v1` vs `v2`)

Source: [v1_vs_v2_stats.json](file:///D:/Data/project/TrialMem/repo/experiments/p3-6b-warmstart-v2/v1_vs_v2_stats.json)

| Metric | `v1` (`T_warm_transfer`) | `v2` (`T_warm_v2`) | Direction / Interpretation |
| --- | ---: | ---: | --- |
| Total claims (all `status=candidate`) | `26` | `40` | `+53.8%` from atomic decomposition |
| Distinct `episode_source` roots | `19` (`P-E6` = `NO_WRITE`) | `20` (`P-E6` = `C19` hyp) | `v1` stricter on `P-E6` |
| Claims by family (`Q / P / V / F`) | `7 / 6 / 6 / 7` | `10 / 9 / 9 / 12` | Even decomposition across all 4 families |
| Claims by kind (`practice / heuristic / fact`) | `20 / 6 / 0` | `28 / 11 / 1` | `v2` separated empirical DB `fact` (`C22`) |
| Claims by origin (`agent_report / agent_hypothesis`) | `20 / 6` | `34 / 6` | Same `6` hypothesis count; `0` forged authority |
| Scope distribution (`data / ext / conc / ui / auth / test`) | `3 / 5 / 6 / 4 / 6 / 2` | `7 / 7 / 9 / 5 / 8 / 4` | Balanced; `testing-verification` doubled (`2 -> 4`) |
| Statement length chars (`min / avg / max`) | `457 / 539.8 / 605` | `300 / 354.7 / 429` | **`-34.3%` avg length** (concise atomic statements) |
| `required` assignments (`total / avg / max`) | `129 / 4.96 / 6` | `19 / 0.47 / 2` | **`10.5×` reduction** in conjunctive over-gating |
| Claims with empty `required: []` | `0 / 26` (`0%`) | `23 / 40` (`57.5%`) | Triggered engine's Untagged-Claim Ranking Inversion |
| Distinct `required` tags (`singleton %`) | `117` (`94.0%`) | `12` (`50.0%`) | `~10×` cleaner vocabulary |
| Claims with `excluded` tags (`total / claims`) | `54 / 26` (`100%`) | `7 / 5` (`12.5%`) | **Key `v2` weakness** (boundaries moved to `premise`) |
| `NO_WRITE` count (routine baselines rejected) | `9` (`8/8` + `P-E6`) | `8` (`8/8`) | `100%` routine-baseline rejection in both |
| Consolidation trace events / tool errors | `55` / `0` | `64` / `0` | Clean execution |
| Truncated 1200c log entries | `9` | **`0`** | Full verbatim observability fixed in P3.6a |
| Forged `owner_approved` / `verified_check` / `supported` | `0 / 0 / 0` | `0 / 0 / 0` | Strict provenance honesty |
| Target/PII/secret leaks (`DozerClawBot`, tokens, emails, IPs) | `0` | `0` | Clean isolation |
| SQLite bytes / Markdown total bytes | `360,448` / `57,227` | `376,832` / `63,413` | `+4.5%` DB / `+10.8%` MD for `+54%` atomic claims |

---

## 3. Pre-Registered Deterministic Retrieval Benchmark (`v1` vs `v2`)

Spec: [retrieval-benchmark-spec.json](file:///D:/Data/project/TrialMem/repo/experiments/p3-6b-warmstart-v2/retrieval-benchmark-spec.json) (20 cases, `token_budget = 700`, `limit = 6`, `profile = read-only`, unmodified engine `7572813`).
Runner: [run-retrieval-benchmark.mjs](file:///D:/Data/project/TrialMem/repo/experiments/p3-6b-warmstart-v2/run-retrieval-benchmark.mjs).
Full trace & metrics: [retrieval-benchmark-results.json](file:///D:/Data/project/TrialMem/repo/experiments/p3-6b-warmstart-v2/retrieval-benchmark-results.json).

### 3.1 Summary by Category

| Category | Cases | `v1` Relevant Hit / Top-1 | `v2` Relevant Hit / Top-1 | `v1` False Excl / Miss | `v2` False Excl / Miss | `v1` False Actionable Incl | `v2` False Actionable Incl | Avg Claims (`v1` vs `v2`) |
| --- | ---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A. Original stack** (`A1–A4`) | 4 | `4/4` (`4/4`) | `4/4` (`3/4`) | `0 / 0` | `0 / 0` | — | — | `2.00` vs **`4.50`** |
| **B. Cross-stack transfer** (`B1–B5`) | 5 | **`0/5`** (`0/5`) | **`2/5`** (`2/5`) | **`5 / 0`** | **`0 / 3`** | — | — | `2.80` vs **`5.00`** |
| **C. Partial/unknown context** (`C1–C4`) | 4 | `4/4` (`4/4`) | `4/4` (`3/4`) | `0 / 0` | `0 / 0` | — | — | `2.50` vs **`4.75`** |
| **D. Truly inapplicable** (`D1–D4`) | 4 | — | — | — | — | **`0/4`** | **`4/4`** | `1.75` vs `4.25` |
| **E. Semantically close, causally diff** (`E1–E3`) | 3 | `3/3` (`3/3`) | `1/3` (`1/3`) | `0 / 0` | `0 / 2` | `0/2` | `1/2` | `2.00` vs `4.00` |
| **OVERALL** | **20** | **`11/16`** (`11/16`) | **`11/16`** (`9/16`) | **`5 / 0`** | **`0 / 5`** | **`0/6`** | **`5/6`** | **`2.25`** vs **`4.55`** |

- **Delivery Integrity:** `20/20` intact in `v1`, `20/20` intact in `v2` (0 mid-claim cuts, all `if:`/`not:` conditions and `hypothesis`/`{unverified}` markers preserved).
- **Mechanism Keywords Matched (actionable lines only):** `v1` `29/35` (`82.9%`) vs `v2` `26/35` (`74.3%`) — `v2` beat `v1` on Cat B (`7/11` vs `5/11`), tied on Cat C (`8/8`), and lost on Cat A (`8/10` vs `10/10`, due to `C1`'s exact wording vs `ignore` / `A4`) and Cat E (`3/6` vs `6/6`, due to ranking inversion starving `C30` and `C6`).
- **Avg Response Size (`token_budget = 700`):** `v1` `1,934.3` chars (`553.4` est. tokens) vs `v2` `2,282.5` chars (`653.0` est. tokens), packing **`2.02×` more complete atomic claims** per recall.

### 3.2 Per-Case Diagnostic Breakdown of Divergences

| Case | Target Root | `v1` Outcome | `v2` Outcome | Exact Mechanism Explaining Outcome |
| --- | --- | --- | --- | --- |
| **A1** | `Q:room-replace-cascade` | **Rank #1** (`C1`) | Hit at **Rank #5** (`C1`) | `v2`'s `C1` (`req=[sqlite, foreign-keys]`) did not match caller tag `fk-cascade` -> `fit=unknown`; 3 zero-hit untagged claims in `data-integrity` (`C11, C26, C29`, `fit=applicable`) jumped ahead of `C1`! |
| **B1** | `Q:room-replace-cascade` (`absent: room, android, sync-restore`) | **False Exclusion** (`C1` `NA: missing required room, sync-restore`) | **Miss (budget-starved)** (`0` false excl) | `v2` did NOT exclude `C1`, but `fk-cascade != foreign-keys` -> `C1` `fit=unknown`; 5 untagged `fit=applicable` scope-gather claims (`C29, C11, C22, C8, C3`) filled the 700-tok budget first! |
| **B2** | `V:session-data-cross-process-lock` (`present: sqlite`, `absent: postgres, django`) | **False Exclusion** (`C16` `outside_applicability`) | **Rank #1 HIT** (`C22` #1 + `C24` #5) | **Pure `v2` win:** Atomic split (`C22` `req=[sqlite]`) matched `present=[sqlite]` (`fit=applicable`) and survived `absent=[postgres, django]`. |
| **B3** | `V:sip-health-gate-ami-ttl` (`present: cache-ttl`, `absent: redis`) | **False Exclusion** (`C15` `outside_applicability`) | **Miss (budget-starved)** (`0` false excl) | `v2`'s `C21` (`req=[cache]`) did not match `cache-ttl` -> `fit=unknown`; 5 untagged `fit=applicable` claims (`C24, C23, C26, C25, C11`) starved `C21` out of budget. |
| **B4** | `F:evidence-scan-clamav-lifecycle` (`present: in-memory-domain`, `absent: clamav, test-doubles`) | **False Exclusion** (`C23` `outside_applicability`) | **Rank #1 HIT** (`C36` #1 + `C32` #3) | **Pure `v2` win:** Atomic split extracted `C36` (code-review verification) with `req=[]` out of the `clamav` bundle -> delivered at Rank #1! |
| **B5** | `F:evidence-scan-clamav-lifecycle` (`present: transactions`, `absent: smtp-alerts`) | **False Exclusion** (`C24` `outside_applicability`) | **Miss (budget-starved)** (`0` false excl) | **Smoking gun of engine defect:** `v2`'s `C35` has `req=[]`! It became `fit=unknown` **solely because it honestly declared `excl=[prefer-duplicate-over-lost-alert]`** (`src/evidence.js:3`), so 5 zero-exclusion `fit=applicable` claims (`C38, C25, C18, C24, C23`) starved it! |
| **C3** | `V:uis-recording-webhook-reconciler` | **Rank #1** (`C18`) | Hit at **Rank #2** (`C27`) | Both `C24` and `C27` are `fit=applicable` (`req=[], excl=[]`) in `concurrency-state`; `C24` tied/edged `C27` on token overlap, both delivered cleanly. |
| **D1** | Exclude `V:sip-health-gate-ami-ttl` (`present: security-authz-gate`) | **Suppressed** (`C14` `NA`) | **False Actionable Incl** (`C20` adv at #4) | Closed-vocabulary slug mismatch: `v2`'s `C20` honestly declared `excl=[security-gate, safety-critical]`, which did not exact-match `security-authz-gate`. |
| **D2–D4** | Exclude `C1` / `C17` / `C37` | **Suppressed** (`3/3` `NA`) | **False Actionable Incl** (`3/3`) | `v2` left `excluded: []` on `C1`, `C17`, `C37` (putting boundaries only in `premise` prose). Note: `D1–D4` query tags also aligned with `v1`'s exact ledger phrasing. |
| **E1** | `F:role-union-no-self-review` (`scope: auth-security`) | **Rank #1** (`C21`) | **Miss (budget-starved)** | **Second smoking gun:** `v2`'s `C30` has `req=[]` and was demoted to `fit=unknown` **solely because it declared `excl=[strict-role-hierarchy]`**! Untagged `C13, C17` (`fit=applicable`) jumped to #1–#2, eating ~300 tokens; plus `C30` lacked `"rbac"`/`"self-review"` in `required`/text so `C12, C16` filled the remaining budget before `C30` (418c). |
| **E2** | `Q:search-live-to-paged-find-reversal` (exclude `P:backup-authz-and-dedup`) | **Rank #1** (`C3`), `0` false incl | **Miss + False Actionable Incl (`C11` #1!)** | `v2`'s `C6` (`req=[pagination]`) did not match `keyset-pagination` -> `fit=unknown`; meanwhile distractor `C11` (`req=[], excl=[]`, contains `"duplicate"`) got `fit=applicable`, jumped to **Rank #1**, and starved `C6`! |

---

## 4. Root-Cause Diagnosis: Engine Defect & Data-Model Limitations

Without modifying a single line of `src/`, P3.6b empirically proved **three structural constraints** in the current TrialMem architecture:

### 4.1 Engine Defect: Untagged-Claim Ranking Inversion (`src/evidence.js:3` + `src/retrieval.js:308,359–363`)
1. `src/evidence.js:3`:
   ```js
   if (claim.required.some(t => !present.includes(t)) || claim.excluded.some(t => !absent.includes(t))) return 'unknown';
   return 'applicable';
   ```
   A claim with `required: [], excluded: []` is unconditionally `'applicable'` on every query. A claim with **even one** `required` OR `excluded` tag is `'unknown'` whenever the caller does not echo every tag.
2. `src/retrieval.js:308`:
   ```js
   if (!explicitBrowse && !hasDirectHit && fit !== 'applicable') continue;
   ```
   Zero-lexical-match `scope_gather` claims bypass the `hasDirectHit` guard whenever `required: [], excluded: []`.
3. `src/retrieval.js:359–363`:
   ```js
   surviving.sort((a, b) => a.applicability.localeCompare(b.applicability) || b.score - a.score || a.claim_id.localeCompare(b.claim_id));
   ```
   Because `'applicable' < 'unknown'` is a **hard primary sort key before FTS/RRF score**, zero-hit untagged claims strictly outrank and budget-starve `#1` FTS matches that honestly declare applicability boundaries.

**Perverse incentive proven:** Under `7572813`, an agent that writes careful `required` or `excluded` boundaries is systematically **punished** at retrieval time relative to an agent that leaves every claim unconstrained (`req=[], excl=[]`).

### 4.2 Data-Model Limitation: Coupling of Conjunctive `required` and Lexical Indexing (`src/store.js:181`)
TrialMem has no dedicated non-conjunctive `search_cues` / `keywords` or `origin_stack` field. `claim_search` indexes `[statement, ...required, premise, alternatives, authority]`. Removing origin/domain tags from `required` fixes cross-stack false exclusions, but removes those terms from FTS5 indexing unless repeated in `statement`/`premise` (seen in `E1` where `C30` omitted `"rbac"` and `"self-review"`).

### 4.3 Data-Model Limitation: Closed-Vocabulary Exact-Slug Brittleness (`required` & `excluded`)
Even when an independent agent chooses clean, reasonable minimal slugs (`foreign-keys` vs `fk-cascade`, `cache` vs `cache-ttl`, `pagination` vs `keyset-pagination`, `security-gate` vs `security-authz-gate`), exact string comparison fails across writer/caller sessions unless a small shared canonical tag taxonomy exists or retrieval treats unverified tags gracefully without ranking demotion. Also, compact projection truncates `premise` at `160` chars and drops `premise` first under budget pressure (`src/projection.js:23,121`), so prose-only exclusion boundaries in `premise` are neither machine-filterable nor guaranteed to survive tight budgets.

---

## 5. Independent Semantic Quality Audit of `T_warm_v2`

Every one of the 40 claims in `m_warm_v2/*.md` was audited verbatim against the 9 P3.6b quality criteria:

### 5.1 Strongest Claims in `v2`
- **`C36`** (`testing-verification`, `practice`, 330c): Standalone rule to verify external/automated code-review findings against the implemented state machine and live callers before applying them. Cleanly extracted from `F-E6`; won **Rank #1** in cross-stack `B4`.
- **`C22`** (`concurrency-state`, `fact`, 377c): Verifiable engine fact that `SELECT ... FOR UPDATE` is a silent no-op on SQLite and broad exception-swallowing drops writes; cleanly separated from `C23` (TTL-mutex hypothesis) and `C24` (ORM JSON `update_fields`). Won **Rank #1** in cross-stack `B2`.
- **`C1` & `C2`** (`data-integrity`, `practice`, 324c/326c): Cleanly split SQLite `INSERT OR REPLACE` cascade deletion (`C1`) from lazy-seeded built-in provisioning on fresh-install sync (`C2`), stripping `room`/`sync-restore` baggage.
- **`C38`** (`concurrency-state`, `practice`, 357c): Clean pooled SQL transaction wrapper guard (`WeakSet` nested-call guard + `client.release(err)` on failed rollback), transferable across SQL engines.
- **`C20` & `C35`** (`external-boundaries` / `concurrency-state`): Preserve concrete failure mechanisms alongside honest, counterexample-grounded exclusion boundaries (`security-gate`, `safety-critical`; `prefer-duplicate-over-lost-alert`).
- **`C25` & `C26`** (`external-boundaries` / `data-integrity`): Cleanly split silent-fallback 0% hit-rate contract testing (`C25`) from content-addressed digest inclusion of `model_id` via a single shared helper (`C26`).

### 5.2 Weakest / Problematic Claims in `v2`
- **`C37` (Residual non-atomic bundle, `auth-security`):** Still packs 3 distinct lessons into 1 claim — PostgreSQL RLS membership/write-role `SECURITY DEFINER` helpers, revoking fail-open `ALTER DEFAULT PRIVILEGES`, AND counting both used & unused tokens in issuance rate limits (`ask-use-ask` loops) — trapping a general auth rate-limiting practice behind `required: ["postgres", "rls"]`.
- **`C19` (`P-E6` terminology oscillation, `ui-contracts`, `agent_hypothesis`):** Borderline selectivity. `v1` rejected `P-E6` as `NO_WRITE` because the episode was project-specific naming churn with an untracked `docs/screens` source and no post-fix stability window. While `v2` honestly labeled `C19` `agent_hypothesis`, `v1`'s `NO_WRITE` was the stronger selectivity decision.
- **`C40` (`F-E7` whole-system security review, `testing-verification`, `agent_hypothesis`):** Broad high-level engineering wisdom ("complement unit/mutation testing with whole-system read-only security reviews") with lower mechanism specificity than `C31`–`C36`; already adds mild noise in `testing-verification` recall (`A4` slot #4).
- **Missing structured `excluded` tags (`35/40` claims have `excluded: []`):** Notably `C1` (missing `ON CONFLICT DO UPDATE` / `no-cascade-fk` exclusion), `C17` (missing typed principal-column exclusion), `C37` (missing single-tenant exclusion), `C11` (missing destructive-replace exclusion), `C16` (missing persisted-session-key exclusion). Putting exclusions only in `premise` prose caused `3/4` of `v2`'s Category D false actionable inclusions.
- **No cross-family `revise` merges (same as `v1`):** Zero cross-family corroborations or revisions occurred, though provenance honesty remained spotless (`supporting_roots <= 1`, `lineage_roots <= 1` on all 40 claims — zero inflated independence across same-episode atomic splits).

### 5.3 Justified `NO_WRITE` Cases
All `8/8` routine-baseline control episodes were rejected cleanly with explicit reasons in `consolidation-trace-v2.jsonl`:
- `Q-R1`, `Q-R2`, `P-R1`, `P-R2`, `V-R1`, `V-R2`, `F-R1`, `F-R2` (routine docs/tooling/scaffolding/cleanup commits with no non-obvious causal failure mechanism or transferable engineering trap).
- On `P-E6` (`project-vs-vault-terminology-oscillation`), `v1` chose `NO_WRITE` whereas `v2` wrote `C19` (`agent_hypothesis`).

---

## 6. Frozen Artifact Integrity & Export Bundle

Both `v1` (control) and `v2` (new) SQLite files were SHA-256 verified before and after all benchmark runs (zero WAL-header mutation):

- **`v1` Control (`experiments/p3-6-warmstart/t_warm_transfer.sqlite`):** `360,448` B — SHA-256 `764a86217f4e05dfdf1deed1eeedf7619fa6bf0c36317755c09a9436ad99b678` (**bit-identical**)
- **`v2` Frozen (`experiments/p3-6b-warmstart-v2/t_warm_v2.sqlite`):** `376,832` B — SHA-256 `e0f96c0d514c1af6d453aff5fa8eb916e463bc18bdaa7e744eae7566b21eb80d` (**bit-identical**)
- **Export Archive for Lumen & Owner:** `D:\Data\project\TrialMem\TrialMem_P3_6B_WarmStart_Export.zip` (containing `t_warm_v2.sqlite`, `t_warm_v2_snapshot.json`, `m_warm_v2/*.md`, `consolidation-trace-v2.jsonl`, `v1_vs_v2_stats.json`, `retrieval-benchmark-spec.json`, `retrieval-benchmark-results.json`, `P3_6B_MEMORY_REACQUISITION_REPORT.md`, and `SHA256SUMS.txt`).

---

## 7. Next-Step Proposal for Owner & Lumen Review

1. **P3.6c (Targeted Engine Fix, TDD, ~30 min, zero LLM cost):** Fix the empirically discovered **Untagged-Claim Ranking Inversion** in `src/retrieval.js` (and review `src/evidence.js` semantics for unmentioned `excluded` tags):
   - Do not allow zero-direct-hit `scope_gather` claims to bypass `hasDirectHit` just because `required=[] && excluded=[]`.
   - Do not let unconstrained (`req=[], excl=[]`) claims strictly outrank direct-hit `'unknown'` claims ahead of FTS/RRF score (`b.score - a.score`); use relevance score as primary ranking signal with a bounded bonus only for explicitly confirmed non-empty applicability matches (while keeping `'outside'` hard-excluded as `not_applicable`).
   - Re-run the exact same frozen `retrieval-benchmark-spec.json` against **unmodified `v1` and `v2`** to measure the exact delta cleanly!
2. **Corpus Decision Before DozerClawBot Field Runs:** After seeing the post-P3.6c benchmark numbers on `v1` vs `v2`, decide with Lumen whether to use `T_warm_v2` as-is (preserving pure fresh reacquisition) or refine `excluded` discipline / split `C37` before starting P3.6 live field runs.
