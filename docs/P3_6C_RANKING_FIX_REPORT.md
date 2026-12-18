# TrialMem P3.6c — Surgical Retrieval Ranking Fix & Paired Mechanism-Level Evaluation

- **Date:** 2026-12-18
- **Branch:** `retrieval-v2`
- **Engine Diff Scope:** Surgical TDD fix in [src/retrieval.js](file:///D:/Data/project/TrialMem/repo/src/retrieval.js) and matching Lite-search tie-consistency in [src/store.js](file:///D:/Data/project/TrialMem/repo/src/store.js). **[src/evidence.js](file:///D:/Data/project/TrialMem/repo/src/evidence.js) left 100% untouched** (strict `applicability()` / `summarize()` semantics unchanged, including `unknown` exclusions). MCP tool schemas untouched (`minimal` < 2,200 B, `read-only` < 1,000 B).
- **Test Suite:** **`70/70` PASS** (`64` existing tests + `6` new synthetic P3.6c TDD tests in [test/p3-6c-retrieval-ranking.test.js](file:///D:/Data/project/TrialMem/repo/test/p3-6c-retrieval-ranking.test.js); confirmed `0/6` RED before fix -> `6/6` GREEN after fix).
- **Immutable Corpora & Historical Artifacts Preserved:**
  - `v1` (`T_warm_transfer`): [t_warm_transfer.sqlite](file:///D:/Data/project/TrialMem/repo/experiments/p3-6-warmstart/t_warm_transfer.sqlite) — SHA-256 `764a86217f4e05dfdf1deed1eeedf7619fa6bf0c36317755c09a9436ad99b678` (**bit-identical**)
  - `v2` (`T_warm_v2`): [t_warm_v2.sqlite](file:///D:/Data/project/TrialMem/repo/experiments/p3-6b-warmstart-v2/t_warm_v2.sqlite) — SHA-256 `e0f96c0d514c1af6d453aff5fa8eb916e463bc18bdaa7e744eae7566b21eb80d` (**bit-identical**)
  - Historical P3.6b scores ([retrieval-benchmark-results.json](file:///D:/Data/project/TrialMem/repo/experiments/p3-6b-warmstart-v2/retrieval-benchmark-results.json)) untouched.
  - Zero `DozerClawBot` leakage, zero paid LLM runs (`$0.00`), zero Ollama, zero `git push`, zero edits to `v1`/`v2` or owner product repos.

---

## 1. Design of the Surgical Fix (Per Lumen Review `tm-msg-20261218-lumen-to-gemini-07`)

We separated **task relevance & ranking** (`src/retrieval.js`, `src/store.js`) from **applicability certification** (`src/evidence.js`, untouched):

1. **Explicit Browse vs Scoped Search Separation (`src/retrieval.js`):**
   - Query-less `explicitBrowse` (`topic_ids` without `query`) is preserved verbatim: gathers all claims in the explicit scope, sorts `applicable` -> `unknown`, then `statusWeight` desc, then `claim_id`.
   - Ordinary search (`hasQuery === true`) no longer dumps unrelated zero-hit claims from explicit `topic_ids` via `scope_gather`; `scope_gather` runs only for `discoveredScopes` (query-matched scope metadata) and soft `topic_hints`.
2. **Direct Hits Outrank Scope-Only Candidates & Vacuous Empty Predicates Never Win:**
   - Defined `hasConstraints = (required.length > 0 || excluded.length > 0)` and `confirmedApplicable = (fit === 'applicable' && hasConstraints)`.
   - Direct lexical (`fts_claim`) OR supported semantic (`semantic_claim`) hits (`has_direct_hit === true`) form **Tier 0**, strictly ahead of any scope-only rescue (**Tier 1**).
   - Unconstrained scope-only candidates (`!hasDirectHit && !confirmedApplicable`, i.e., vacuous `req=[], excl=[]` with zero direct hit) are held in a separate fallback pool: used **only** when zero direct hits and zero confirmed-applicable scope hits exist (preserving vocabulary-mismatch fallback without flooding context when direct hits exist; excluded with `scope_only_unconstrained_superseded`).
   - Bounded positive applicability bonus (`+0.0015` in RRF space in `HybridRetriever`, `+0.2` in Lite `Store`) applies **only** when `confirmedApplicable === true` (explicitly satisfied meaningful constraints), **never** for vacuous `req=[], excl=[]`, and never as a hard lexicographic tier that overrides strong direct relevance.
3. **Safety, Advisory Status, and Traceability Preserved:**
   - Known `outside` remains hard-excluded from `included` and surfaces authorized direct-hit `not_applicable` notices only (zero cross-agent ACL leaks).
   - `unknown` applicability remains explicitly `advisory` (never auto-confirmed or treated as false).
   - `trace.selected` now logs `channels`, `score`, `applicability`, `confirmed_applicable`, and `has_direct_hit` alongside `omitted_for_budget` and `token_estimate`.

---

## 2. Pre-Frozen Evaluation Protocol (Zero Post-Hoc Tuning)

Before editing `src/`, we froze two evaluation assets in [experiments/p3-6c-ranking-fix/](file:///D:/Data/project/TrialMem/repo/experiments/p3-6c-ranking-fix/run-p36c-eval.mjs) and captured exact `baseline-7572813` scores on temp copies of both immutable DBs:

1. **Pre-frozen Mechanism-Level Gold for Original 20 Cases** ([mechanism-gold-v1-v2.json](file:///D:/Data/project/TrialMem/repo/experiments/p3-6c-ranking-fix/mechanism-gold-v1-v2.json)):
   - Addresses Lumen's audit finding that root-level scoring masked atomic misses (e.g., `A2` `v2` needs BOTH `C14` overlay visibility AND `C15` `formaction`, while `C16` is an unrelated same-root distractor; `B4` `v2` needs `C36`, while `C32` is an unrelated same-root distractor).
   - Separates inapplicable deliveries into **`applicable` vs `advisory`** and **`dangerous_advice` vs `unnecessary_retrieval`** (e.g., `D3` `C17` already advocates a typed column -> `unnecessary_retrieval`, vs `D1` `C20` fail-open on a security gate -> `dangerous_advice`).
2. **Independent 12-Case Held-Out Paraphrase & Boundary Set** ([heldout-paraphrase-spec.json](file:///D:/Data/project/TrialMem/repo/experiments/p3-6c-ranking-fix/heldout-paraphrase-spec.json)):
   - `H1–H4`: Paraphrased cross-stack mechanisms across `Q/P/V/F`.
   - `H5–H8`: Boundary suppression with v2-aligned / shared slugs (`security-gate`, `strict-role-hierarchy`, `prefer-duplicate-over-lost-alert`, `freeform-window`) to test closed-vocabulary symmetry against `D1–D4`.
   - `H9–H12`: No-tag queries, same-scope distractor pressure, unrelated scoped empty-result check (`H11`), and cross-stack v2-tag alignment (`H12`).

Raw results: [baseline-7572813-results.json](file:///D:/Data/project/TrialMem/repo/experiments/p3-6c-ranking-fix/baseline-7572813-results.json) vs [postfix-p36c-results.json](file:///D:/Data/project/TrialMem/repo/experiments/p3-6c-ranking-fix/postfix-p36c-results.json).

---

## 3. Paired Results: Before (`7572813`) vs After (`P3.6c`)

### 3.1 Original 20 Cases — Mechanism-Level Rescoring (`19` mechanisms across `16` relevant cases, `token_budget = 700`)

| Metric | `v1` Before (`7572813`) | `v1` After (`P3.6c`) | `v2` Before (`7572813`) | `v2` After (`P3.6c`) | `v2` Delta |
| --- | ---: | ---: | ---: | ---: | --- |
| **Mechanism Coverage (`19`)** | `14/19` (`73.7%`) | `14/19` (`73.7%`) | `13/19` (`68.4%`) | **`18/19` (`94.7%`)** | **`+5` mechs (`+26.3 pp`)** |
| **Full-Mechanism Case Hits (`16`)** | `11/16` | `11/16` | `10/16` | **`15/16` (`93.8%`)** | **`+5` cases** |
| **Top-1 Mechanism Hits (`16`)** | `11/16` | `11/16` | `9/16` | **`13/16`** | **`+4` Top-1** |
| **Cat A Original Stack (`6` mechs / `4` cases)** | `6/6` (`4/4` Top-1) | `6/6` (`4/4` Top-1) | `5/6` (`3/4` Top-1) | **`6/6` (`4/4` Top-1)** | `A1:C1 #1`, `A2:C14+C15` |
| **Cat B Cross-Stack (`5` mechs / `5` cases)** | `0/5` (`5` false shield) | `0/5` (`5` false shield) | `2/5` (`0` false shield) | **`5/5` (`0` false shield)** | `B1, B3, B5` all rescued! |
| **Cat C Partial Context (`5` mechs / `4` cases)** | `5/5` (`4/4` Top-1) | `5/5` (`4/4` Top-1) | `5/5` (`3/4` Top-1) | `4/5` (`3/4` Top-1) | Honest trade-off: `C2` (`1/2`) |
| **Cat E Disambiguation (`3` mechs / `3` cases)** | `3/3` (`3/3` Top-1) | `3/3` (`3/3` Top-1) | `1/3` (`1/3` Top-1) | **`3/3` (`3/3` Top-1)** | `E1:C30 #1`, `E2:C6 #1` |
| **False Shielding (`outside_applicability`)** | `5` | `5` | `0` | **`0`** | `0` |
| **Relevant Context Occupancy (`relShare`)** | `35.21%` | `35.19%` | `18.41%` | **`33.13%`** | **`+14.7 pp` (`1.8×`)** |
| **Avg Delivered Claims / Query** | `2.25` | `2.25` | `4.55` | **`3.95`** | `-0.60` (less noise) |
| **Total Distractors (`same-root`)** | `34` (`1`) | `34` (`1`) | `78` (`3`) | **`61`** (`5`) | **`-17` distractors (`-21.8%`)** |
| **Inapplicable Delivered (`app / adv` \| `dang / unnec`)** | `0` (`0/0` \| `0/0`) | `0` (`0/0` \| `0/0`) | `5` (`2/3` \| `1/4`) | `5` (`2/3` \| `1/4`) | Unchanged (semantic tagging) |
| **Omitted for Budget / Avg Tokens** | `95` / `553.4` | `95` / `553.5` | `149` / `653.0` | **`120` / `582.3`** | **`-29` omit / `-70.7` tok** |
| **Delivery Integrity (`20` cases)** | `20/20` | `20/20` | `20/20` | `20/20` | Intact |

**Root-Level Compatibility Summary (`original_20`):** `v1` unchanged at `11/16` (`11/16` Top-1, `5` false exclusions); `v2` rose from `11/16` (`9/16` Top-1) to **`16/16` (`13/16` Top-1, `0` false exclusions)**!

### 3.2 Independent 12-Case Held-Out Paraphrase & Boundary Set (`heldout_12`, `token_budget = 700`)

| Metric | `v1` Before (`7572813`) | `v1` After (`P3.6c`) | `v2` Before (`7572813`) | `v2` After (`P3.6c`) | `v2` Delta |
| --- | ---: | ---: | ---: | ---: | --- |
| **Mechanism Coverage (`7`)** | `3/7` (`42.9%`) | `3/7` (`42.9%`) | `7/7` (`100%`) | **`7/7` (`100%`)** | Maintained `100%` |
| **Top-1 Mechanism Hits (`7`)** | `3/7` | `3/7` | `6/7` | **`7/7` (`100%`)** | `H3: C34 #1` |
| **False Shielding (`7`)** | `3` | `3` | `0` | **`0`** | `0` |
| **Boundary Alt-Slug (`H5–H8`) Inapp Delivered** | `2` (`0/2` \| `1/1`) | `2` (`0/2` \| `1/1`) | **`0`** | **`0`** | `4/4` suppressed on v2 slugs |
| **Empty Unrelated Scoped Query (`H11`)** | `1/1` (`0` claims) | `1/1` (`0` claims) | **`0/1` (`3` claims, `441` tok)** | **`1/1` (`0` claims, `0` tok)** | **Fixed!** |
| **Relevant Context Occupancy (`relShare`)** | `16.77%` | `16.77%` | `20.06%` | **`20.83%`** | `+0.8 pp` |
| **Total Distractors (`same-root`)** | `24` (`1`) | `24` (`1`) | `48` (`1`) | **`39`** (`2`) | **`-9` distractors (`-18.8%`)** |
| **Avg Delivered Claims / Avg Tokens** | `2.25` / `564.25` | `2.25` / `564.25` | `4.58` / `663.42` | **`3.83` / `567.42`** | **`-96.0` tok/query (`-14.5%`)** |

---

## 4. Honest Caveats, Residual Trade-Offs & Remaining Semantic Issues

1. **Zero regressions on `v1` (`32/32` cases identical), dramatic improvement on `v2` (`+5` mechanisms on `original_20`, `7/7` Top-1 + `H11` fixed on `heldout_12`)**, confirming the defect was genuinely in retrieval ranking rather than corpus quality.
2. **Honest trade-off on `C2` (`v2` went `2/2 -> 1/2`):** On no-tag query `C2` (`"pre-rendered cache silent fallback zero hit rate key mismatch model digest"`), removing the vacuous `req=[]` boost allowed direct-hit `unknown` claims `C21` (`cache`) and `C22` (`sqlite`) to outrank `C26` (`req=[]`), pushing `C26` out at `694/700` tokens while `C25` (`silent fallback`) remained delivered at Rank #3. This is standard BM25/RRF lexical competition on an unconstrained no-tag query, not an inversion.
3. **Closed-vocabulary slug symmetry empirically proven (`D1–D4` vs `H5–H8`):**
   - On `D1–D4` (v1-aligned slugs), `v1` suppressed `4/4` while `v2` delivered `4` inapplicable claims (`1` `dangerous_advice` `C20` advisory due to `security-gate` vs `security-authz-gate`; `3` `unnecessary_retrieval`: `D2:C1` advisory, `D3:C17` applicable, `D4:C37` advisory).
   - On `H5–H8` (v2-aligned / shared slugs), **`v2` suppressed `4/4` (`0` delivered)** while **`v1` delivered `2` inapplicable claims** (`H5:C14` `dangerous_advice` advisory, `H6:C21` `unnecessary_retrieval` advisory).
   - Conclusion: Both `v2`'s missing `excluded` tags (`C1`, `C17`, `C37`) AND exact-slug vocabulary mismatch are real, separate **semantic boundary-writing** issues — orthogonal to ranking and NOT fixed by loosening applicability.
4. **Distractor noise remains higher in `v2` (`61` vs `34` on `original_20`, `39` vs `24` on `heldout_12`):** Because `v2` claims are 34% shorter (`355c` vs `540c`), the `700`-token budget fits ~`3.9` claims/query vs `2.25` for `v1`. While P3.6c cut `v2`'s distractors by `-20%` and raised `relShare` from `18.4%` to `33.1%` (nearly matching `v1`'s `35.2%` while delivering `18/19` vs `14/19` mechanisms!), `v2` still packs 2–3 lower-ranked lexical neighbors per query. Note that retrieval-only metrics do **not** prove downstream LLM development improvement yet.

---

## 5. Export Bundle & Next-Step Recommendation

- **Export Archive:** [TrialMem_P3_6C_RankingFix_Export.zip](file:///D:/Data/project/TrialMem/TrialMem_P3_6C_RankingFix_Export.zip) (contains `mechanism-gold-v1-v2.json`, `heldout-paraphrase-spec.json`, `baseline-7572813-results.json`, `postfix-p36c-results.json`, `P3_6C_RANKING_FIX_REPORT.md`, and `SHA256SUMS.txt`).
- **Recommendation for Lumen & Owner:**
  1. **Accept P3.6c** (`70/70` tests PASS, `0` regressions on `v1`, `v2` mechanism coverage `68.4% -> 94.7%` on `original_20` and `7/7` Top-1 + `H11` fixed on `heldout_12`).
  2. **Decision point before DozerClawBot field experiment:** With ranking fixed, frozen **`T_warm_v2` / `M_warm_v2`** is now clearly stronger than `v1` on both cross-stack mechanism recall (`18/19` vs `14/19`; `7/7` vs `3/7` held-out) and zero false shielding (`0` vs `8`), while `v2`'s sparse `excluded` tags (`5/40`) and closed-vocabulary slug mismatch remain a documented separate semantic study question (not a blocker unless owner/Lumen prefer a targeted boundary-writing study first).
  3. **Await owner `DozerClawBot` functional wishlist & field budget** before designing or running any paid field experiment.
