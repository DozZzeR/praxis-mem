# TrialMem P3.3 — Experience Scaling Protocol (Amended & Locked)

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Status:** **APPROVED WITH AMENDMENTS & LOCKED PRIOR TO EXECUTION**  
**Spec Reference:** P3.3 (§18–§20) + Owner Protocol Review Amendments (§1–§7)  
**Prerequisite Gate:** **PASSED** (`docs/P3_2_REPLAY_RESULTS.md`: TrialMem `minimal` `T2`/`T3` achieved `5/5` transfer parity and `-7.4%` to `-24.2%` lower USD cost vs Markdown across both VortexPay and HelixLedger; HelixLedger `Ep2` failure diagnosed as symmetric early-return test-feedback truncation, zero memory defect).  
**Execution Policy:** Claude Sonnet via isolated Claude Code CLI (`claude-sonnet-5-5`, `--effort low`); **NO Ollama / local models**.

---

## 1. Core Hypothesis for P3.3

At small scale (~3–15 rules, ~2 KB of notes), a single well-kept Markdown file already achieves `5/5` transfer accuracy on a frontier model, and TrialMem `minimal` wins primarily on **token/cost efficiency** (`-7%` to `-24%`) plus built-in versioning/isolation.

**P3.3 Hypothesis:** As accumulated experience scales to **50–300+ heterogeneous, partially obsolete, cross-project, and conflicting records**, structured hard filtering (`required`/`excluded`, `status`, topic scopes, immutable revisions) should create measurable advantages over a strong multi-file Markdown notebook in:
1. **Retrieval precision & stale-rule resistance** (avoiding deprecated/refuted/wrong-version/wrong-project rules without burning context tokens reading multi-file noise);
2. **Maintenance & revision cost** (updating/deprecating conflicting experience without manual cross-file housekeeping).

If strong multi-file Markdown continues to tie or beat TrialMem at 80–300 records (or achieves parity by spontaneously inventing its own index/versioning conventions), or if topic-scope routing provides no measurable gain over flat TrialMem search, that is an equally valuable empirical result and will be recorded honestly without metric fitting.

---

## 2. Four Symmetric Experimental Lines (Separating Memory Architecture vs Retrieval Mode)

To separate the effect of **memory architecture** (Markdown vs TrialMem) from **retrieval mode** (Autonomous vs Assisted), all agentic experiments compare four symmetric lines:

| Line | Memory Architecture | Retrieval Mode | Mounted MCP Tools |
|---|---|---|---|
| **`M_auto`** | Strong multi-file Markdown (`scripts/markdown-memory-server.js`) | Autonomous (no initial injection) | `md_list`, `md_search`, `md_read` (+ `md_write`, `md_append`, `md_replace`, `md_delete` in P3.3b) |
| **`M_assisted`** | Same strong multi-file Markdown | Non-oracle automatic initial `md_search` injected before Attempt 1 + Markdown MCP tools | Same as `M_auto` |
| **`T_auto`** | TrialMem `minimal` (`read-only` in frozen P3.3a, `minimal` in live P3.3b, trusted server identity) | Autonomous (no initial injection) | `recall`, `inspect` (P3.3a) / `recall`, `remember`, `revise`, `inspect` (P3.3b) |
| **`T_assisted`** | Same TrialMem (`read-only` in P3.3a, `minimal` in P3.3b, trusted server identity) | Non-oracle automatic initial compact `recall` injected before Attempt 1 + TrialMem MCP tools | Same as `T_auto` |

### Strict Symmetry Rules for Assisted Mode (`M_assisted` vs `T_assisted`)
- Both `M_assisted` and `T_assisted` receive the **exact same task input**, the **exact same natural query + available context tags**, and **comparable delivered memory budget** (e.g., `<= 700` estimated tokens / `<= 2,800` chars).
- **Zero oracle hints:** Neither assisted retriever may ever receive gold claim IDs, gold file names, gold scope IDs, or expected answers.

---

## 3. Nested Scale Tiers & Corpus Control (`S1 ⊂ S2 ⊂ S3`)

Corpora are strictly **nested**: `S2` extends `S1`, and `S3` extends `S2`, preserving the exact same 12 benchmark tasks across all three tiers so scale effects are measured cleanly without task drift.

| Tier | Total Records | Composition (Strictly Nested `S1 ⊂ S2 ⊂ S3`) |
|---|---:|---|
| **S1 (Small)** | **20 records** | Core 12 task-relevant active claims + 4 refuted/retired historical versions + 4 distractor notes across 4 projects (`kestrel`, `auth`, `sepa`, `pelican`/`zephyr`). |
| **S2 (Medium)** | **80 records** (`S1` + 60) | Adds 6 lookalike projects with **term collisions** (reusing `webhook`, `signing`, `retry`, `token`, `TTL`, `export`, `backup`, `settlement`, `checksum`, `retention`), 16 refuted/superseded historical rules, 12 partial/advisory heuristics, and multi-env (`prod`/`staging`/`eu`/`us`) distractors. |
| **S3 (Large)** | **300 records** (`S2` + 220) | Adds 14 more projects across a 3–4 level topic hierarchy, 60+ refuted/retired/contested historical rules, conflicting cross-project rules sharing identical terminology, subtle version/region exceptions, and vocabulary-mismatch scopes. |

### Corpus Equivalence & Isolation Guarantees
1. **Substantive equivalence:** Every active and historical record visible to the test agent is mirrored faithfully between multi-file Markdown and TrialMem, including explicit applicability conditions (`applies: ...; excludes: ...`), version tags, and revision history / `[REFUTED]` / `[SUPERSEDED]` markers.
2. **Strict privacy boundary:** Private practices belonging to *other* agents (`agent-other`) are **NEVER** placed into the Markdown baseline (since Markdown has no multi-agent ACL); cross-agent privacy isolation is verified in a **dedicated TrialMem security test** (`0` leaks required).
3. **Zero cross-task carry-over in frozen P3.3a:** Every frozen benchmark task executes in a brand-new isolated session against an immutable read-only snapshot (`MD_READ_ONLY=1` / `TRIALMEM_MCP_PROFILE=read-only`).

---

## 4. P3.3a.0 — Deterministic Retrieval-Only Benchmark (Zero LLM Cost)

Executed **before** any LLM runs across all three nested tiers (`S1=20`, `S2=80`, `S3=300`), comparing:
1. **`Markdown Search`** (`md_search` over multi-file Markdown with TF-IDF / token-overlap + heading/path matching, budgeted to `<= 2,800` chars);
2. **`TrialMem Flat Search`** (`HybridRetriever` with `useScopeRouting: false`, keeping identical security, applicability hard filters, BM25 ranking, and compact projection);
3. **`TrialMem Scoped Lite`** (`HybridRetriever` with `useScopeRouting: true`, identical security, applicability hard filters, RRF ranking, and compact projection).

For each of the 12 benchmark tasks, **gold relevant record IDs** and **trap record IDs** (refuted, superseded/wrong-version, wrong-environment, lookalike term-collision distractors) are pre-registered in `experiments/p3-3-corpus.js` and **NEVER passed to the search engine**.

### Retrieval-Only Metrics
- `Recall@K` (K=6) and `Precision@K`
- Full-set coverage rate (fraction of tasks where **100%** of required gold records are retrieved)
- Wrong-version leakage rate (retrieving `v1` on a `v2` task or vice versa)
- Inapplicable / refuted trap leakage rate
- Delivered payload size (chars & estimated tokens)
- Median / p95 search latency (ms)
- Global fallback frequency (in `TrialMem Scoped Lite`)
- **Scope-hiding regressions:** explicit count of any gold record found by `TrialMem Flat Search` that was hidden/missed by `TrialMem Scoped Lite`!

---

## 5. Multi-Label Failure Taxonomy (P3.3a & P3.3b)

Every failed agentic task is diagnosed and tagged with one or more standardized causes (or `undetermined`):
- `retrieval_miss` — required knowledge was never retrieved by assisted injection or agent calls;
- `projection_loss` — knowledge was retrieved/matched internally but dropped or obscured by compact projection/budget truncation;
- `utilization_failure` — required knowledge appeared in context/tool output, but the model misapplied or omitted it;
- `negative_transfer` — model applied an irrelevant/wrong-project/wrong-environment rule;
- `stale_memory` — model applied a refuted, superseded, or wrong-version rule;
- `agency_failure` — model failed to invoke memory tools or failed to ask/clarify on `advisory`/ambiguous conditions;
- `task_failure` — coding/formatting/logic error unrelated to memory;
- `undetermined` — cause could not be isolated cleanly from boundary traces.

---

## 6. Disaggregated Economic Accounting

Every run reports **raw tokens** separately from **billable/cached tokens** and decomposes total lifecycle cost into:
1. **MCP infrastructure cost** (fixed tool-schema token tax per turn across `M_auto`/`M_assisted`/`T_auto`/`T_assisted`);
2. **Delivered memory tokens** (estimated + actual tokens of injected/returned memory payloads);
3. **Search, write, and revision cost** (Attempt 1 search cost, Attempt 2 retry cost, post-episode write/revision cost);
4. **Initial memory setup / indexing cost** (measured wall-time ms & DB/file footprint for seeding `S1`/`S2`/`S3`);
5. **Index & structure maintenance cost** (measured write/update/reindex latency & agent housekeeping turns, plus qualitative audit of manual structure invented by Markdown agents);
6. **Total lifecycle USD cost per successfully solved task** (`total_cost_usd / solved_tasks`).

---

## 7. Strong Markdown Baseline Requirements (§20)

`scripts/markdown-memory-server.js` provides a genuinely strong multi-file notebook competitor:
- Nested subdirectory support (`projects/<name>.md`, `ops/<name>.md`, `archive/<name>.md`, `index.md`, with strict path-traversal protection);
- `md_list({ prefix? })` recursively listing files, headings, and sizes;
- `md_search({ query, prefix?, limit?, max_chars? })` with IDF-weighted multi-section ranking across file paths, headings, and body text;
- `md_read({ file, start_line?, end_line? })`, plus `md_write`, `md_append`, `md_replace`, `md_delete` when `MD_READ_ONLY !== '1'`.

---

## 8. Execution Order (Strict Sequence)

1. ~~Diagnose P3.2 HelixLedger `Ep2` failure~~ *(completed — symmetric early-return feedback truncation).*
2. Lock this amended protocol (`docs/P3_3_SCALING_PROTOCOL.md`) and commit before any P3.3 runs.
3. Run deterministic LLM-free **`P3.3a.0`** across `S1=20`, `S2=80`, `S3=300` + dedicated privacy isolation verification.
4. Run agentic frozen-corpus **`P3.3a`** sequentially **`S1 → S2 → S3`** across all 4 symmetric lines (`M_auto`, `M_assisted`, `T_auto`, `T_assisted`).
5. Run independent paired replication on the most informative tier (`S3` key pairs, repeat #2) to check stability.
6. Run **`P3.3b`** — 9-episode live cumulative learning (new synthetic project **"AegisFlow"**) layered on top of the noisy `S2` (80-record) store across `M_auto`, `M_assisted`, `T_auto`, `T_assisted` (with every hidden check isolated into its own assertion so Attempt 1 feedback never masks a second check).
7. Publish full report (`docs/P3_3_SCALING_RESULTS.md`), commit locally, and update MemPalace (`wing: trialmem_handoff`).
