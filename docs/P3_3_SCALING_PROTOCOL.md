# TrialMem P3.3 — Experience Scaling Protocol (Pre-Registered)

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Spec Reference:** P3.3 (§18–§20)  
**Prerequisite Gate:** **PASSED** (`docs/P3_2_REPLAY_RESULTS.md`: TrialMem `minimal` `T2`/`T3` achieved `5/5` transfer parity and `-7.4%` to `-24.2%` lower USD cost vs Markdown across both VortexPay and HelixLedger).

---

## 1. Core Hypothesis for P3.3

At small scale (~3–15 rules, ~2 KB of notes), a single well-kept Markdown file already achieves `5/5` transfer accuracy on a frontier model, and TrialMem `minimal` wins primarily on **token/cost efficiency** (`-7%` to `-24%`) plus built-in versioning/isolation.

**P3.3 Hypothesis:** As accumulated experience scales to **50–300+ heterogeneous, partially obsolete, cross-project, and conflicting records**, structured hard filtering (`required`/`excluded`, `status`, topic scopes, immutable revisions) should create measurable advantages over a strong multi-file Markdown notebook in:
1. **Retrieval precision & stale-rule resistance** (avoiding deprecated/refuted/wrong-version/wrong-project rules without burning context tokens reading multi-file noise);
2. **Maintenance & revision cost** (updating/deprecating conflicting experience without manual cross-file housekeeping).

If strong multi-file Markdown continues to tie or beat TrialMem at 100–300+ records (or achieves parity by spontaneously inventing its own index/versioning conventions), that is an equally valuable empirical finding and must be documented honestly.

---

## 2. Scale Tiers

Run three controlled scale tiers using identical seeded synthetic knowledge mirrored faithfully between multi-file Markdown and TrialMem:

| Tier | Total Records | Realistic Noise & Conflict Composition |
|---|---:|---|
| **S1 (Small)** | **20 records** | Baseline control matching P1.8.2/P3.2 scale (4 projects, 2 versions, 2 refuted/deprecated) |
| **S2 (Medium)** | **80 records** | 8 similar projects with **term collisions** (e.g., identical field names `retry`, `signing`, `quota`, `webhook` with different rules per project/env/version), 12 superseded/refuted rules, 10 partial/advisory heuristics, 10 private vs shared practices |
| **S3 (Large)** | **300 records** | 20 projects, deep 3–4 level topic hierarchy, 50+ refuted/retired/contested historical rules, multi-contributor style contradictions, subtle environment exceptions (`prod`/`staging`/`sandbox`/`eu`/`us`), and vocabulary-mismatch branches |

*(Optional S4 = 500–1,000 records only if S1–S3 reveal a clear scaling divergence.)*

---

## 3. Explicit Separation: Seeded Retrieval Scale vs Live Cumulative Learning

Per §19, P3.3 strictly separates two sub-experiments:
- **P3.3a (Retrieval & Interference under Scale):** Frozen seeded corpora at `S1=20`, `S2=80`, `S3=300` evaluated on 12 synthetic tasks (term collision, wrong-version trap, refuted-rule trap, cross-topic synthesis, missing-applicability `advisory`, vocabulary mismatch, and self-contained abstention).
- **P3.3b (Live Cumulative Learning on Top of a Noisy Existing Store):** Start from a pre-populated `S2=80` (or `S3=300`) noisy store, then run a 9-episode live cumulative sequence (like HelixLedger/new project) where the agent must **search through existing noise, add new experience without colliding with legacy projects, revise rules cleanly, and avoid negative transfer from lookalike projects**.

---

## 4. Strong Markdown Baseline Requirements (§20)

To avoid strawmanning Markdown at scale, `scripts/markdown-memory-server.js` will be upgraded (or verified) to provide full parity capabilities for `M`:
- Multi-file thematic organization (`projects/<name>.md`, `index.md`, etc. — support subdirectories safely inside `MD_MEMORY_DIR`);
- Full search (`md_search` with file/section ranking and optional path filter);
- Read (`md_read` with line ranges), Create/Write (`md_write`), Append (`md_append`), Edit/Revise (`md_replace`), and Delete/Archive (`md_delete` or moving to `archive/`);
- Clear applicability and `[DEPRECATED]` / `[REFUTED]` annotations in seeded Markdown files.
- **Qualitative audit:** Explicitly record what manual structure (indexes, tags, deprecation headers, cross-links) the agent invents or maintains in Markdown to stay accurate at `S2`/`S3`.

---

## 5. Compared Systems & Metrics

Systems:
- **`M_strong`:** Strong multi-file editable & searchable Markdown MCP
- **`T2`:** TrialMem `minimal` (4 cognitive tools, autonomous, trusted server identity)
- **`T3`:** TrialMem `minimal` + non-oracle Assisted compact recall

Metrics tracked per tier (`S1`, `S2`, `S3`):
1. Task pass rate (first-shot & final)
2. Stale / refuted rule leakage rate
3. Cross-project term-collision / negative-transfer error rate
4. Correct `advisory` / ambiguity abstention rate
5. Full economic breakdown: `raw_input_tokens`, `cache_read`, `cache_creation`, `output_tokens`, `total_cost_usd`, `cost_per_solved_task`, `model_turns`, `mcp_reads/writes/errors`, and wall latency vs scale (`20 -> 80 -> 300`).
