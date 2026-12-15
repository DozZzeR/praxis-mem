# P1.6.3 & P1.7 — Compact Ref Optimization, Experience Quality & Updated Roadmap

Date: 2026-12-15  
Branch: `retrieval-v2`  
Model tested: `qwen2.5-coder:7b-instruct` (`7.6B`, `Q4_K_M`, `digest: dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364`)  
Raw artifacts:
- [experiments/p1-7-intervention-results.json](../experiments/p1-7-intervention-results.json)
- [experiments/p1-7-transfer-results.json](../experiments/p1-7-transfer-results.json)

---

## 1. P1.6.3 — Short DB-Scoped Refs & Scoped Lite Default

Implemented in commit `162cc28`:
- Added monotonic per-database `claim_code` table (`C1`, `C2`, ..., never reused after refutation/retirement; backfilled automatically on legacy P0 DBs).
- `inspect`, `add_evidence`, `set_practice`, `propose_revision`, `review`, `setClaimTopics`, and `application` accept both `C<n>` and full UUIDs with strict per-DB isolation and exact version validation.
- Set `topicBoost = 0` by default (per P1.5 zero-lift ablation) and enabled **Scoped Lite** (`HybridRetriever` with `provider = null`, preserving direct global fallback and hard filters) as provisional default in `src/server.js` (`TRIALMEM_RETRIEVAL_MODE=p0` preserves legacy P0 path).

### Measured Token Reduction (Before vs After P1.6.3)

| Workload | Before P1.6.3 (full UUIDs) | After P1.6.3 (`C1..Cn` refs) | Delta | Comparison vs Markdown / P0 |
|---|---:|---:|---:|---|
| **Qwen `passw_share` 2-note prompt (REAL Ollama tokens)** | `812` tok (`G_p1_routed_compact`) | **`748` tok** (`B_original_two`) | **-64 real tok** (-7.9% total prompt) | **1 tok smaller** than 3-note Markdown (`749` tok) |
| **8-case `drift` `recall_batch` (est tokens / chars)** | `340` tok (`1,187` chars) | **`145` tok** (`507` chars) | **-57.3%** | **-91%** vs raw P0 JSON (`5,675` chars) and **-27%** smaller than stripped repeated statements (`691` chars) |

---

## 2. P1.7a — Causal Intervention on `passw_share` Server Profile (Arms A–H)

All 8 arms stored claims in isolated TrialMem SQLite DBs, recalled via P1.6.3 Scoped Lite compact projection (`C1..Cn`), ran Qwen2.5-Coder 7B (`temp=0, seed=17`), and were scored by the exact untouched reference evaluator (`score-patch.ps1`: `tsc` + 6 Vitest tests on `passw_share`; `base`: types=False 3/6, `gold`: types=True 6/6).

| Arm | Category | Real In Tok | `tsc` | Passed | Full (6/6) | Output Hash | Key Failure / Note |
|---|---|---:|---|---:|---:|---|---|
| `A_no_memory` | Control | 683 | True | **4/6** | False | `e13b536d` | Fails 2 explicit-clearing tests. |
| `B_original_two` | Baseline (load + suspect) | 748 | True | **1/6** | False | `a971b74f` | Drops `.slice(0,500)`, defaults to `''`. |
| `C_without_suspect` | Ablation (load only) | 713 | True | **4/6** | False | `e13b536d` | Matches `A_no_memory` byte-for-byte. |
| `D_only_suspect` | Ablation (suspect ONLY) | 717 | True | **4/6** | False | `e13b536d` | **Matches `A_no_memory` byte-for-byte!** |
| `E_refined_boundary` | Diagnostic repair *(not held-out)* | 763 | **False** | **2/6** | False | `2a0eb44a` | `TS2322: Type 'unknown' is not assignable to 'string \| undefined'`. |
| `F_transferable_heuristic` | General heuristic + load | 782 | True | **1/6** | False | `a971b74f` | Still fell into `1/6` basin with 2 notes. |
| `G_heuristic_with_check` | Checklist + load | 796 | **False** | **3/6** | False | `2d79a599` | Dropped `description?: string` from `ServerProfile` (`TS2353`/`TS2339`). |
| `H_strong_model_lesson` | Strong-model lesson + load | 789 | True | **4/6** | False | `e13b536d` | Avoided `1/6` drop, stayed at baseline `4/6`. |

### Revision of Previous Conclusion (Important!)

> **Previous hypothesis FALSIFIED:** In P1.5 we hypothesized that the single suspected claim (*"Server profile updates preserve existing optional metadata when the caller omits it"*) alone caused the `4/6 → 1/6` drop on Qwen 7B. **P1.7a refutes single-claim causality:** `D_only_suspect` (`4/6`) and `C_without_suspect` (`4/6`) BOTH produced `e13b536d`, whereas the **two-note prompts** (`B_original_two` and `F_transferable_heuristic`) collapsed to `a971b74f` (`1/6`), and longer prescriptive/checklist notes (`E`, `G`) broke TypeScript compilation (`tsc=False`)!
>
> Across all 29 Qwen2.5-Coder 7B runs on this task (`21` in P1.5 + `8` in P1.7a), **0/29 achieved full 6/6 success**. This task exceeds the reliable multi-slot strict-TypeScript coding floor of 7B Q4_K_M quantization, making Qwen 7B brittle to multi-rule prompts regardless of memory wording.

---

## 3. P1.7b — Held-Out Transfer Check on 3 Unseen Tasks of the Same Class

Three brand-new standalone JS partial-update tasks (`user_bio`, `bookmark_note`, `task_memo`, 6 deterministic checks each = 18 total; zero overlap with `passw_share`) evaluated on Qwen2.5-Coder 7B (`temp=0, seed=17`) using P1.6.3 compact TrialMem recall:

| Condition | Description | `user_bio` | `bookmark_note` | `task_memo` | Checks Passed | Full Tasks (6/6) | Total In Tok |
|---|---|---:|---:|---:|---:|---:|---:|
| `T0_none` | No memory | 5/6 | 2/6 | 4/6 | **11/18** | 0/3 | 645 |
| `T1_underspecified` | Underspecified ("preserve omitted only") | 5/6 | 3/6 | 0/6 *(TypeError)* | **8/18** (-3) | 0/3 | 744 |
| `T2_transferable_F` | Concise transferable heuristic `F` | 5/6 | **4/6** | 4/6 | **13/18** (+2 vs none, +5 vs T1) | 0/3 | 852 |
| `T3_heuristic_check_G` | Verbose heuristic + 4-case checklist `G` | 5/6 | 0/6 | 0/6 *(TypeError)* | **5/18** (-6) | 0/3 | 894 |

**Takeaway on L6 Transfer & Model Limits:**
- On simpler unseen standalone tasks, a **concise transferable heuristic (`T2_transferable_F`)** improved check pass rate (`13/18` vs `11/18` baseline and `8/18` underspecified) with zero runtime errors — though Qwen 7B still solved `0/3` tasks completely (`6/6`).
- **Verbose checklists (`T3_heuristic_check_G`) caused severe negative transfer (`5/18`)**, consistent with `G_heuristic_with_check` breaking `tsc` in P1.7a. Small local models are harmed by verbose procedural memory!

---

## 4. Updated Roadmap (Post-P1.6/P1.7 Reality Check)

| Phase | Status | Concrete Scope & Gate |
|---|---|---|
| **P0 — Epistemic Memory** | Done | Immutable versions, CAS, provenance roots, applicability, practice profiles. |
| **P1.0–P1.5 — Retrieval & Scopes** | Done | TopicScope tree, FTS5, compact recall, MemPalace MCP adapter (opt-in), hybrid RRF, 50/500/5000 replay (`R4_scoped_lite` 0.944 R@5, 0 leaks vs Markdown 0.778 / 3–11 leaks). |
| **P1.6 — Harness Audit, Canary, MCP Agency & Compact Refs** | **Done** | Proved all 9 prior experiments were Passive Injection; verified L1–L3 passive delivery (`5/5`); proved Qwen 7B fails L4 native tool calling (`0%`) and MCP agency (`0/6` even with fallback parser) and hallucinates false tool claims in self-reports; shipped `C1..Cn` short refs (`-64` real tok, `-57%` batch) and Scoped Lite default. |
| **P1.7 — Experience Quality** | **Done (7B slice)** | Falsified single-note causality on `passw_share`; proved Qwen 7B suffers instructional overload from multi-note/checklist prompts (`0/29` + `0/12` full solves) while concise transferable heuristic `F` showed `+2/+5` check lift on unseen tasks (`13/18` vs `11/18` / `8/18`). **Next gate:** repeat P1.6.2 MCP agency + P1.7b transfer on a frontier or tool-capable model (e.g., Claude/Codex/larger local model) before designing P2/P3! |
| **P1.x (Optional) — Live Isolated MemPalace** | Blocked (needs local/isolated palace) | Run `src/probe-mempalace.js` + live R2/R3/R5 benchmark once an isolated MemPalace instance is available. Never use personal palace. |
| **P2 — Working Memory** | Next (after capable-model L4 gate) | Active scope set per task, topic switching, minimal session delta, optional `query` when `topic_ids` is explicit (from `M_multistep` finding). |
| **P3 — Cumulative Learning** | Planned | 20–50 sequential tasks with continuous memory vs honest updatable Markdown baseline, measuring full cost, repeated mistakes, and negative transfer. |
| **P4 — Adaptive Personality** | Planned | Acquired practices, counterexamples, relationship/context separation, cross-model transfer. |
| **P5 — Cognitive Maintenance** | Optional | Reranker / LLM curator only if P3 demonstrates positive ROI over Lite. |
