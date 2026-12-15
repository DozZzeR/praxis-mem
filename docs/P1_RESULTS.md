# TrialMem P1 — Evaluation Results & Go/No-Go Analysis

Date: 2026-12-15  
Branch: `retrieval-v2`  
Generator: `experiments/retrieval-replay.js` (`p1-retrieval-replay-v1`, `seed=20261215`, `limit=5`, `token_budget=256`)  
Raw artifacts: [experiments/p1-retrieval-results.json](../experiments/p1-retrieval-results.json), [experiments/p1-retrieval-results.csv](../experiments/p1-retrieval-results.csv)

> **Update (P1.6–P1.7 follow-up):** Harness audit, canary/MCP agency diagnostics, short-ref (`C1..Cn`) optimization, and causal intervention results that **revise the single-note Qwen hypothesis below** are documented in [P1_6_HARNESS_AUDIT.md](P1_6_HARNESS_AUDIT.md), [P1_6_MCP_AGENCY_RESULTS.md](P1_6_MCP_AGENCY_RESULTS.md), and [P1_7_EXPERIENCE_QUALITY_AND_ROADMAP.md](P1_7_EXPERIENCE_QUALITY_AND_ROADMAP.md).

## 1. Non-LLM Multi-Scale Retrieval Replay (Held-out Split, 20 Queries)

All modes were evaluated on the exact same SQLite snapshot, identical indexed content, and identical 256-token budget (conservative heuristic). The query set is split into 20 dev and 20 held-out queries covering exact match, vocabulary mismatch, misclassified claims, RU/EN bilingual queries, v1/v2 version drift, unknown context, adversarial inactive/refuted/contested/retired/paused/wrong-DB distractors, and no-answer queries.

> **Important caveat on semantic modes (`R2`, `R3`, `R5`, `R6`):** Live MemPalace semantic testing is **blocked** on this host (see §5). Semantic modes in this table use the deterministic local `InMemorySemanticProvider` (character 3-gram + token + controlled synonym cosine similarity), NOT live MemPalace embeddings. Treat `R2/R3/R5` numbers as local ablation evidence for the hybrid architecture, not a benchmark of MemPalace's hosted embedding model.

### Scale = 50 claims (DB 260 KB, build 568 ms, semFlush 211 ms, RSS 113.3 MB)

| Mode | Heldout R@5 | P@5 | nDCG@5 | NoAns Empty | Security Leaks | Avg Tokens | p50 ms | p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `MD_notebook` (flat Markdown) | 0.889 | 0.281 | 0.827 | 1.00 | **11** | 98.8 | 0.08 | 0.18 |
| `R0_p0_full` (P0 raw JSON) | 0.833 | 0.639 | 0.833 | 1.00 | 0 | 169.5 | 2.74 | 4.52 |
| `R1_flat_fts` (BM25 + compact) | 0.889 | 0.334 | 0.868 | 1.00 | 0 | 137.5 | 1.93 | 4.77 |
| `R2_flat_semantic` (sem only) | 0.833 | 0.412 | 0.813 | 1.00 | 0 | 94.2 | 3.66 | 6.11 |
| `R3_flat_hybrid` (FTS + sem) | 0.889 | 0.324 | 0.868 | 1.00 | 0 | 144.8 | 5.34 | 7.15 |
| `R4_scoped_lite` (FTS + tree) | **0.944** | 0.278 | 0.924 | 1.00 | 0 | 149.6 | 10.65 | 31.27 |
| `R4b_scoped_lite_noboost` | 0.944 | 0.278 | 0.924 | 1.00 | 0 | 149.6 | 8.08 | 14.76 |
| `R5_scoped_hybrid` (R3 + tree) | **1.000** | 0.326 | **0.980** | 1.00 | 0 | 157.0 | 12.89 | 36.33 |
| `R6_oracle_scopes` (ceiling) | 1.000 | 0.491 | 1.000 | 1.00 | 0 | 110.7 | 9.37 | 18.02 |

### Scale = 500 claims (DB 728 KB, build 3069 ms, semFlush 1282 ms, RSS 120.7 MB)

| Mode | Heldout R@5 | P@5 | nDCG@5 | NoAns Empty | Security Leaks | Avg Tokens | p50 ms | p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `MD_notebook` (flat Markdown) | 0.889 | 0.230 | 0.788 | 1.00 | **4** | 113.8 | 0.35 | 23.73 |
| `R0_p0_full` (P0 raw JSON) | 0.778 | 0.528 | 0.778 | 1.00 | 0 | 187.1 | 24.51 | 46.80 |
| `R1_flat_fts` (BM25 + compact) | 0.889 | 0.230 | 0.868 | 1.00 | 0 | 185.2 | 10.90 | 41.30 |
| `R2_flat_semantic` (sem only) | 0.833 | 0.229 | 0.813 | 1.00 | 0 | 165.2 | 19.21 | 39.07 |
| `R3_flat_hybrid` (FTS + sem) | 0.889 | 0.230 | 0.848 | 1.00 | 0 | 184.1 | 22.51 | 51.31 |
| `R4_scoped_lite` (FTS + tree) | **0.944** | 0.213 | 0.896 | 1.00 | 0 | 187.1 | 22.43 | 35.92 |
| `R4b_scoped_lite_noboost` | 0.944 | 0.213 | 0.896 | 1.00 | 0 | 187.1 | 13.67 | 22.20 |
| `R5_scoped_hybrid` (R3 + tree) | **1.000** | 0.269 | **0.931** | 1.00 | 0 | 190.2 | 27.91 | 48.71 |
| `R6_oracle_scopes` (ceiling) | 1.000 | 0.434 | 0.952 | 1.00 | 0 | 141.3 | 24.85 | 53.21 |

### Scale = 5,000 claims (DB 4.72 MB, build 21.9 s, semFlush 11.3 s, RSS 283.4 MB)

| Mode | Heldout R@5 | P@5 | nDCG@5 | NoAns Empty | Security Leaks | Avg Tokens | p50 ms | p95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `MD_notebook` (flat Markdown) | 0.778 | 0.207 | 0.716 | 1.00 | **3** | 111.9 | 6.18 | 8.55 |
| `R0_p0_full` (P0 raw JSON) | 0.833 | 0.556 | 0.833 | 1.00 | 0 | 192.2 | 115.85 | 317.89 |
| `R1_flat_fts` (BM25 + compact) | 0.889 | 0.230 | 0.868 | 1.00 | 0 | 184.8 | 15.02 | 39.03 |
| `R2_flat_semantic` (sem only) | 0.722 | 0.196 | 0.702 | 1.00 | 0 | 172.3 | 72.02 | 112.18 |
| `R3_flat_hybrid` (FTS + sem) | 0.889 | 0.230 | 0.848 | 1.00 | 0 | 182.6 | 104.24 | 146.43 |
| `R4_scoped_lite` (FTS + tree) | **0.944** | 0.213 | 0.903 | 1.00 | 0 | 187.3 | 54.53 | 88.32 |
| `R4b_scoped_lite_noboost` | 0.944 | 0.213 | 0.903 | 1.00 | 0 | 187.8 | 50.03 | 84.69 |
| `R5_scoped_hybrid` (R3 + tree) | **1.000** | 0.269 | **0.939** | 1.00 | 0 | 188.6 | 151.97 | 333.90 |
| `R6_oracle_scopes` (ceiling) | 1.000 | 0.434 | 0.959 | 1.00 | 0 | 140.9 | 100.95 | 124.20 |

## 2. Qwen2.5-Coder 7B Patch-Case Ablation (Arms A–G × 3 Repeats = 21 Runs)

Model: `qwen2.5-coder:7b-instruct` (`qwen2`, `7.6B`, `Q4_K_M`, `gguf`) via local Ollama (`with-ollama.ps1`), scored against the exact historical TypeScript contract (`tsc`) and 6 Vitest tests on read-only `passw_share` (`base`: types=False 3/6, `gold`: types=True 6/6). Repeat 1 used `temperature=0, seed=17` (exact match to `experiments/patch-results.json`); repeats 2–3 used `temperature=0.2, seeds=102, 103` with shuffled arm order. Full raw outputs, prompts, and scores: [experiments/patch-ablation-results.json](../experiments/patch-ablation-results.json).

| Arm | Description | Actual Prompt Tokens | Passed (r1 / r2 / r3) | Mean Passed | Full Success (6/6) | Output Variant Hash | Mean Eval ms |
|---|---|---:|---|---:|---:|---|---:|
| `A_none` | No external memory | 683 | 4 / 4 / 4 | 4.00 | 0/3 | `e13b536d` (3/3) | 30,897 |
| `B_markdown` | Markdown bullets (all 3 notes) | 749 | 4 / 4 / **1** | 3.00 | 0/3 | `e13b536d` (2/3), `a971b74f` (1/3) | 30,619 |
| `C_p0_trialmem_json` | P0 exact JSON (2 storage notes) | 740 | 1 / 1 / 1 | 1.00 | 0/3 | `a971b74f` (3/3) | 30,000 |
| `D_p0_selection_plain` | Same 2 notes as C, plain bullets | 726 | 1 / 1 / 1 | 1.00 | 0/3 | `a971b74f` (3/3) | 30,216 |
| `E_oracle_plain` | Manual oracle selection, plain bullets | 726 | 1 / 1 / 1 | 1.00 | 0/3 | `a971b74f` (3/3) | 29,506 |
| `F_neutral_length_matched` | Neutral filler of comparable length | 714 | 4 / 4 / 4 | 4.00 | 0/3 | `e13b536d` (3/3) | 30,899 |
| `G_p1_routed_compact` | P1 routed + compact (with UUID & `if:`) | 812 | 1 / 1 / 1 | 1.00 | 0/3 | `a971b74f` (3/3) | 30,256 |

### Causal Diagnosis (Root Cause of the 4/6 → 1/6 Qwen Regression)

Across **all 21 runs**, every patch compiled (`tsc` passed 21/21), **0/21 achieved full 6/6 success**, and outputs collapsed into **only two byte-identical patches**:
- **`e13b536d` (647 output tokens, 4/6 tests):** preserves `.slice(0, 500)` and `undefined` default; fails only the 2 explicit-clearing tests.
- **`a971b74f` (625 output tokens, 1/6 tests):** copies the `label` ternary verbatim (`options.description?.trim() ? options.description.trim() : target.description`), defaults missing description to `''` instead of `undefined`, and **drops `.slice(0, 500)`**.

Controlled comparisons cleanly falsify three earlier hypotheses and isolate the true cause:
1. **JSON format hypothesis (`C` vs `D` vs `G`) — FALSIFIED:** JSON (`C`, 740 tok), plain bullets (`D`, 726 tok), and P1 compact (`G`, 812 tok) produced **byte-identical** `a971b74f` (1/6) in 9/9 runs.
2. **Context-load / length hypothesis (`A` vs `F`) — FALSIFIED:** Neutral filler (`F`, 714 tok) produced **byte-identical** `e13b536d` (4/6) in 3/3 runs, matching `A_none` (683 tok).
3. **Retrieval selection / P1 routing hypothesis (`D` vs `E` vs `G`) — FALSIFIED:** Manual oracle selection (`E`) produced the exact same `a971b74f` (1/6) in 3/3 runs.
4. **Confirmed root cause — Negative transfer from an underspecified heuristic note:** The storage note (*"Server profile updates preserve existing optional metadata when the caller omits it"*, derived from `label`) omits the boundary rule for explicit clearing (`''` vs `undefined`). Giving Qwen 7B focused attention on that note reliably triggered verbatim `label`-pattern copying (`a971b74f`, 12/12 across `C/D/E/G`). Even `B_markdown` fell into the **exact same `a971b74f` (1/6) basin on repeat 3** (`temp=0.2`); its 3rd irrelevant `layout` note had only diluted attention enough to keep `e13b536d` (4/6) on repeats 1–2.
5. **Engineering takeaway:** Better retrieval or formatting cannot compensate for an underspecified lesson; focused retrieval can amplify negative transfer when a stored heuristic omits its exception/boundary condition.

## 3. Compact Projection & Batch Deduplication Measurements

1. **Single-query MCP response size (`test/projection.test.js`):** Compact plain-text bullets shrink raw TrialMem MCP `recall` JSON by **>50–70%** while preserving exact `[claim_id:v<rev>]`, `candidate`/`trial`/`advisory` uncertainty markers, and `(if: ...; not: ...)` applicability conditions.
2. **8-case `drift` batch deduplication (`recall_batch` vs P0 per-case `recall`):**
   - P0 raw MCP JSON across 8 cases: `5,675 chars` (~`1,622` est tokens).
   - P1 `recall_batch` compact (4 unique claims): `1,187 chars` (~`340` est tokens) — **-79% vs raw P0 MCP JSON**.
   - **Honest gap vs stripped Markdown:** Bare harness-stripped statements repeated across 8 cases were `691 chars` (~`198` est tokens), because P1's `recall_batch` currently prints full 36-char UUIDs in both `Notes:` and `By case:`. Short local batch handles (`#1..#N`) in `By case:` are an immediate low-risk optimization for the next slice.
3. **Real Ollama token count on `patch-ablation`:** `G_p1_routed_compact` used **812** actual Qwen prompt tokens vs **749** (`B_markdown`), **740** (`C_p0_trialmem_json`), and **726** (`D_p0_selection_plain`) — a **+86 token UUID/metadata overhead** on 2 short notes when compared against harness-stripped plain bullets.

## 4. Key Findings — Including Negative Results

### Positive Findings
1. **Zero security leaks across all TrialMem modes (`0/40` at 50, 500, and 5,000 claims):** Refuted, contested, retired, paused, and wrong-DB claims were 100% blocked, whereas flat Markdown leaked `11 / 4 / 3` adversarial entries.
2. **TopicScope routing delivers measurable recall lift in Lite mode without any ML dependency:** `R4_scoped_lite` beat `R1_flat_fts` by **+5.5 pp R@5** (`0.944` vs `0.889`) and **+3.5 pp nDCG@5** (`0.903` vs `0.868`) at scale 5,000, while keeping `p50 = 54.5 ms` and `1.00` no-answer empty rate.
3. **Hybrid + Scopes (`R5_scoped_hybrid`) beat flat hybrid (`R3_flat_hybrid`) by +11.1 pp R@5 (`1.000` vs `0.889`) and +9.1 pp nDCG@5 (`0.939` vs `0.848`)** at scale 5,000, meeting the §9.4 engineering threshold (`+5 pp` recall at equal token budget) in local synthetic replay.
4. **Scope-gather precision gate was essential:** Before gating `scope_gather`-only candidates to `applicability === 'applicable'`, broad branch gathering pulled unrelated `unknown`-applicability claims from other projects/DBs, hurting precision (`0.196`) and causing wrong-DB noise. Adding the gate eliminated that noise and improved `R4` nDCG from `0.862` to `0.903`.

### Negative & Cautionary Findings
1. **`topicBoost` showed ZERO measurable benefit (`R4` == `R4b` at every scale):** All gains came from scope candidate discovery (rescuing vocabulary mismatches via scope descriptions/aliases), NOT from adding a score bonus to matched-scope claims. **Action:** Default `topicBoost` can be kept minimal or set to `0` to simplify ranking.
2. **Pure semantic search (`R2_flat_semantic`) degraded sharply with scale (`0.833 → 0.722` at 5,000 claims):** Worse than flat SQLite BM25 (`0.889`) and ~5x slower. Confirms ADR-07: semantic search must remain an additive hybrid signal, never a replacement for FTS5.
3. **Real MemPalace Russian search weakness (observed during P1.0 read-only probe on `trialmem_handoff`):** An English query matched topically (`03-scopes` #1, `bm25_score: 2.451`), whereas a pure Russian query returned three markerless tail chunks (`_chunk_000001`, `bm25_score: 0.0`) and missed the cards containing the exact Russian terms. Additionally, `mempalace_get_drawer` exhibited a ~6-minute SSE stall.
4. **UUID token tax in compact projection:** Full 36-char UUIDs add ~10–15 tokens per bullet, making 2-bullet `G_p1_routed_compact` (107 est tok) slightly larger than 3-bullet `B_markdown` (98 est tok) on tiny prompts. At larger memory scales or vs raw P0 JSON, compact still wins massively, but short stable claim codes (e.g. `C42` or local aliases) are worth considering in P2.
5. **Per-item SQLite commit cost during bulk `indexSync.flush()`:** Flushing 5,000 outbox rows took `11.3 s` because each item committed its own WAL fsync transaction on Windows NTFS. Normal incremental writes (1–5 items) take `<15 ms`, but bulk rebuilds should batch SQLite mapping commits.

## 5. Recommendations (What to Enable / Keep Opt-In)

| Component | Recommendation | Reason |
|---|---|---|
| **TopicScope tree + FTS navigation (`list_scopes`, `search_scopes`, `describe_scope`)** | **Enable by default (Lite)** | +5.5 pp R@5 in Lite, zero external deps, clean additive migration. |
| **Compact recall (`format: "compact"`) & `recall_batch`** | **Enable opt-in via parameter (preserve P0 `format: "full"` default)** | >50–79% token reduction vs raw P0 JSON; zero backward-compat breakage. |
| **Scope-gather precision gate (`fit === 'applicable'` for scope-only hits)** | **Enable by default** | Eliminates wrong-project/wrong-DB advisory noise from broad branches. |
| **`topicBoost` additive weight** | **Disable (`0`) or keep optional** | Ablation `R4` vs `R4b` showed zero measurable gain across 50/500/5,000. |
| **MemPalace MCP semantic adapter** | **Keep strictly opt-in (do NOT fork)** | Live isolated palace not yet available; observed RU retrieval weakness and SSE stall risk; Lite already achieves 0.944 R@5 with zero external process. |

## 6. Experiment Status & Reproducible Commands

| Experiment | Status | Real Outcome / How to Unblock |
|---|---|---|
| **Non-LLM Multi-Scale Retrieval Replay (50 / 500 / 5,000)** | **COMPLETED** | `R4_scoped_lite` 0.944 R@5 (+5.5 pp vs flat FTS, 0 leaks); `R5_scoped_hybrid` 1.000 (local provider); `MD_notebook` 0.778 (3–11 leaks). |
| **Qwen2.5-Coder 7B Patch-Case Ablation (Arms A–G × 3 repeats)** | **COMPLETED** | All 21 runs scored via `tsc` + 6 Vitest tests ([patch-ablation-results.json](../experiments/patch-ablation-results.json)). Falsified JSON/length/selection hypotheses; isolated negative transfer from underspecified storage note (0/21 full passes). |
| **Live MemPalace opt-in smoke test & live R2/R3/R5 embeddings** | **BLOCKED** | Configured MemPalace (`C:\Users\alexd\.gemini\config\mcp_config.json`) is the owner's remote shared personal palace (`https://mempalace.95-217-191-37.sslip.io/mcp`); no local `mempalace` Python install exists. Per ADR-01/P1.0, personal palace was NOT used. **Unblock:** Install local `mempalace` (or provide an isolated test SSE URL) and run `node src/probe-mempalace.js --command ...` or `--url ...`. |
| **20–50 Task Cumulative Replay vs Updatable Markdown** | **DEFERRED (next phase per §9.3)** | Protocol prepared; requires multi-turn LLM budget and well-scoped lessons (avoiding underspecified heuristics identified in §2). |

### Verification Commands

```powershell
# All unit + integration + replay smoke tests (34 tests)
npm test

# Multi-scale non-LLM retrieval replay (50 / 500 / 5000 claims)
node experiments/retrieval-replay.js

# Qwen patch ablation (works on Windows PowerShell 5.1 and PowerShell 7)
./experiments/with-ollama.ps1 experiments/patch-ablation.js D:/Data/project/passw_share/repo --ollama --repeats 3
./experiments/score-patch.ps1 D:/Data/project/passw_share/repo <RUN_DIR> -Controls
./experiments/score-patch.ps1 D:/Data/project/passw_share/repo <RUN_DIR>
```
