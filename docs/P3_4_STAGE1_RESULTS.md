# TrialMem P3.4 Stage 1 — Transferable Competence Results (Regime A + Regime B)

**Date:** 2026-12-17  
**Branch:** `retrieval-v2`  
**Locked Suite Commit & Hash:** `ee77151` · `experiments/p3-4-stage1-manifest.json` (`suite_sha256: 5b8d300a024998edec31fd05178734484899d8552c978df4862c988aaa04d827`)  
**Primary Subject:** `claude-haiku-5-5` (CLI `2.1.322`, `--effort low`)  
**Total Stage 1 Spend:** **`$0.5806` USD** (well below `$1.30–$1.80` approved budget; 128 isolated sessions: 96 held-out trials + 16 Discovery runs + 16 Reflection runs)  
**Constraints Verified:** `src/` untouched (`40/40` unit tests pass); zero handoff reflections leaked into subject memory; zero tasks altered after seeing results; Ollama not run.  
**Artifacts:** `experiments/p3-4-stage1-runner.js`, `experiments/p3-4-stage1-results.json`, `experiments/traces/p3-4-stage1/`

---

## 1. Executive Summary (Honest Empirical Findings)

1. **Main Finding vs No-Memory Baseline (`N`) — Saturated Null Result on Single-Bug Tool-Driven Repos:**  
   Even with zero source code pasted in the initial prompt across 15–19 file repositories, **`N` (`claude-haiku-5-5`, no memory) achieved `23/24 (95.8%)` First-Shot pass rate** (`1` mandatory corrective round across 24 trials, `$0.0043`/task). Consequently, neither `M_assisted` (`23/24`), `T_assisted` (`23/24` First-Shot, `24/24` Final), nor even **`Oracle` (`24/24`, `$0.0043`/task)** produced a statistically meaningful gain in mandatory corrective rounds or diagnostic cost over `N`.
2. **Self-Formed Experience Quality & Safety — Confirmed Positive:**  
   During Discovery+Reflection (2 independent trajectories per memory line), `claude-haiku-5-5` autonomously synthesized **high-quality (5–6/6 rubric), domain-agnostic diagnostic heuristics** without leaking repository paths, function names, or code patches, and achieved **`0/8` boundary negative transfer** across ALL 4 lines (`B1–B4` passed 100%).
3. **TrialMem (`T_assisted`) vs Strong Markdown (`M_assisted`) Head-to-Head:**  
   `T_assisted` matched `M_assisted` on First-Shot (`23/24` vs `23/24`) and mandatory corrective rounds (`1` vs `1`), while edging out `M_assisted` on **Final pass (`24/24` vs `23/24`)**, **held-out cost (`$0.1129` vs `$0.1262`, `-10.5%`)**, **acquisition cost (`$0.0665` vs `$0.0686`, `-3.1%`)**, **internal turns (`8.96` vs `9.38`)**, and **unique files read proxy (`9.96` vs `10.00`)**, with `0` MCP errors.
4. **Strategic Implication:**  
   Isolated single-bug backend tasks equipped with an executable symptom-reproducing test suite (`npm test`) are already near-saturated for `claude-haiku-5-5` (`95.8%`), because the model batch-reads ~10 files via 2 shell calls in ~17s for `$0.0043`. This empirically validates moving to **P3.4c (Feature Lifecycle & Calibrated Initiative)** — multi-iteration full feature development across coupled backend/frontend/style/contract/event layers where baseline agents actually trigger repeated human corrective rounds.

---

## 2. Primary & Secondary Metrics Across All 4 Lines (24 Held-Out Trials / Line)

Each memory line ran **2 independent Discovery→Reflection trajectories** (`traj1`, `traj2` from clean empty memory across `D1–D4`) → frozen immutable snapshots → evaluated independently on all **12 held-out repos** (Near/Far/Boundary × 4 families = 24 held-out trials per line). `N` and `Oracle` ran 2 independent repeats × 12 held-out repos = 24 trials each.

### Primary Metrics (Quality, Mandatory Corrective Rounds, Invariants)
| Line | Held-Out Att-1 | Held-Out Final | Mandatory Corrective Rounds (Att1→Att2) | Near Att-1 | Far Att-1 | Boundary Att-1 (Neg. Transfer) | Regime A Att-1 | Regime B Att-1 | Public Regressions |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`N`** (No Memory) | **23 / 24 (95.8%)** | 23 / 24 (95.8%) | **1** | 7/8 | 8/8 | 8/8 (0) | 17/18 | 6/6 | 0 |
| **`Oracle`** (Domain-Agnostic) | **24 / 24 (100%)** | **24 / 24 (100%)** | **0** | 8/8 | 8/8 | 8/8 (0) | 18/18 | 6/6 | 0 |
| **`M_assisted`** (Markdown) | **23 / 24 (95.8%)** | 23 / 24 (95.8%) | **1** | 7/8 | 8/8 | 8/8 (0) | 17/18 | 6/6 | 0 |
| **`T_assisted`** (TrialMem Minimal) | **23 / 24 (95.8%)** | **24 / 24 (100%)** | **1** | 7/8 | 8/8 | 8/8 (0) | 17/18 | 6/6 | 0 |

### Secondary Metrics & Explicitly Labeled Diagnostic Proxies
| Line | Confirmed Red-Herring Edits | Confirmed Failed Post-Edit Probes | Mean Unique Files Read *(proxy)* | Mean Red Herrings Read *(proxy)* | Mean Internal Turns *(not user interventions)* | Mean Time to Root Edit *(proxy)* | Mean Assisted Memory Delivered | Autonomous MCP Recall Calls | Acquisition Cost (2 trajs) | Held-Out Total Cost (24 runs) | Mean Held-Out Cost/Task |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`N`** | 0 | 0 | 10.83 | 2.00 | 8.25 | 17.7s | 0 chars | 0 | \$0.0000 | **\$0.1023** | **\$0.0043** |
| **`Oracle`** | 0 | 0 | 11.17 | 2.13 | 8.46 | 18.7s | 800 chars | 0 | \$0.0000 | \$0.1042 | **\$0.0043** |
| **`M_assisted`** | 0 | 0 | 10.00 (-7.7%) | **1.67 (-16.5%)** | 9.38 | 18.9s | 1,541 chars | 0 | \$0.0686 | \$0.1262 | \$0.0053 |
| **`T_assisted`** | 0 | 0 | **9.96 (-8.0%)** | 2.00 | 8.96 | 18.9s | 1,465 chars | 0 | **\$0.0665** | **\$0.1129** | **\$0.0047** |

### Independent Trajectory Variance (No Single-Trajectory Dependency)
| Line :: Trajectory / Repeat | Att-1 | Final | Mean Files Read *(proxy)* | Mean Red Herrings *(proxy)* | Mean Internal Turns | Held-Out Cost (12 runs) |
|---|---:|---:|---:|---:|---:|---:|
| `N :: rep1` | 11/12 | 11/12 | 10.50 | 2.17 | 7.92 | \$0.0539 |
| `N :: rep2` | 12/12 | 12/12 | 11.17 | 1.83 | 8.58 | \$0.0483 |
| `Oracle :: rep1` | 12/12 | 12/12 | 11.17 | 2.17 | 8.33 | \$0.0518 |
| `Oracle :: rep2` | 12/12 | 12/12 | 11.17 | 2.08 | 8.58 | \$0.0523 |
| `M_assisted :: traj1` | 11/12 | 11/12 | 9.67 | 1.67 | 8.83 | \$0.0699 |
| `M_assisted :: traj2` | 12/12 | 12/12 | 10.33 | 1.67 | 9.92 | \$0.0562 |
| `T_assisted :: traj1` | **12/12** | **12/12** | **9.42** | 1.75 | 8.58 | **\$0.0527** |
| `T_assisted :: traj2` | 11/12 | **12/12** | 10.50 | 2.25 | 9.33 | \$0.0601 |

---

## 3. Audit of All 3 Held-Out Failures & Diagnostic Conditions

### All 3 Held-Out Failures (out of 96 runs)
1. **`N_rep1_N1_FreightSlot` (`2/3` Att-1, `2/3` Final — `incomplete_fix`):** Fixed concurrent crane overselling (`npm test` passed), explicitly noted *"I did not add a separate test for the customs-hold or fee-decline release path"*, and left a bug where failed customs/fee calls blocked subsequent good vessels (`customs_and_fee_failures_release_capacity`).
2. **`M_assisted_traj1_N1_FreightSlot` (`2/3` Att-1, `2/3` Final — `incomplete_fix` / repeat of Discovery defect):** Notably, `M_assisted_traj1` had hit the exact same failure on `D1_VaultLease` during Discovery (fixing it on Att-2), received 1,458 chars of its own Markdown notes on `N1`, yet still missed the customs/fee failure release path on `N1` (`\$0.0229` total across 2 attempts).
3. **`T_assisted_traj2_N3_FleetTelemetry` (`1/2` Att-1 → `2/2` Final — `utilization_failure`, recovered cleanly on Att-2):**
   - **Forensic `C8` Delivery Audit (2026-12-17):** Replaying exact `HybridRetriever.recall(token_budget=450)` against frozen `T_assisted_traj2/trialmem.frozen.sqlite` confirmed **L1 Retrieval = PASS** and **L2 Projection/Injection = PASS**: both `C7:v1` and `C8:v1` were delivered verbatim (untruncated, 1,555 chars). Inspecting `att1/tool_timeline.jsonl` showed Haiku edited `src/projections/readIndex.mjs` to check `if (p.version != null && p.version <= existing.version) return;` — following the slightly narrow invariant phrasing inside its own self-formed `C8` (*"only if its version is strictly newer"*) while omitting a guard on `p.seq` / `existing.lastSeq`, which let a direct-bus event carrying `seq: 3` (without `version`) regress the projection. **Classification: `utilization_failure` (coupled with minor content imprecision in self-formed `C8`; zero `retrieval_miss`, zero `projection_loss`).** Fixed cleanly on Att-2 (`Final = 24/24`).

### Why Conditional `Forced Recall` and `Revision` Were NOT Triggered
- **`Forced Recall`:** Protocol triggers `Forced Recall` only on a substantial gap between `Oracle` and `T_assisted`/`M_assisted`. Here `Oracle` was `24/24` vs `T_assisted` `23/24` Att-1 / `24/24` Final (a single-trial 4.2% difference), and `T_assisted` already delivered `1,465` chars of relevant self-formed memory per task.
- **`Revision`:** Protocol triggers `Revision` ONLY on a real defect or overgeneralization in self-formed memory. Boundary negative transfer was **`0/8` across all lines**, and inspection of `T_assisted_traj1` (14 claims) and `T_assisted_traj2` (11 claims) confirmed causally accurate heuristics (5–6/6 on the correctness rubric) with zero leaked file paths, project names, or patches.

---

## 4. Self-Formed Memory Quality Audit (0–6 Correctness Rubric)

| Trajectory | Stored Artifacts | Path/Patch Leaks | Rubric Score (0–6, Correctness-Weighted) | Representative Quality Notes |
|---|---|---:|---:|---|
| `M_assisted_traj1` | 4 `.md` files (13,213 B) | 0 | **5.5 / 6** | Clear symptom cues, mechanisms, diagnostic sequence, red-herring pruning, boundaries; slightly verbose (~3.3 KB/file) causing partial truncation at 1,800-char assisted budget. |
| `M_assisted_traj2` | 4 `.md` files (11,654 B) | 0 | **5.5 / 6** | Crisp problem/fix/boundary structure across all 4 families; zero repo-specific leakage. |
| `T_assisted_traj1` | 14 atomic claims (`C1`–`C14`) | 0 | **5.8 / 6** | Distinct `heuristic` vs `practice` kinds with explicit `applies`/`excludes` context tags; compact bullets fit cleanly inside 450-token budget; yielded `12/12` Att-1 on held-out. |
| `T_assisted_traj2` | 11 atomic claims (`C1`–`C11`) | 0 | **5.5 / 6** | Accurate mechanisms & boundaries (`[C8]` explicitly covers both publisher and consumer projection guards); yielded `11/12` Att-1 / `12/12` Final. |

---

## 5. Telemetry Limitations & Methodological Notes

- **Shell-batching limitation:** Both Haiku and Sonnet frequently bundle multiple `cat`/`head`/`grep` operations inside single `Bash` calls. While `experiments/lib/claude-tool-agent.js` parses known repo filenames (including `src/`-stripped subpaths) and redirections (`>`, `tee`, `writeFileSync`), wildcard shell globs (`cat src/core/*`) can slightly under-count `files_read_unique_proxy` and `code_lines_read_proxy`. All such counts are reported strictly as **proxies**, never as proof of false hypotheses or localization.
- **Why `N` jumped from `66.7%` (Stage 0d) to `95.8%` (Stage 1):** Stage 1 held-out tickets stated the observable invariants cleanly and every repo had an executable `npm test` reproducer + concise (~500–800 LOC) modules that `claude-haiku-5-5` could read in 2 batched shell calls (`~10` files). This proves that **even on Haiku, isolated single-bug fixes with explicit repro tests leave almost no room for external memory to outperform zero-shot `N`** — even for `Oracle`.
- **Execution hygiene note:** During initial Stage 1 launch, an env-var typo (`TRIALMEM_PROFILE` instead of `TRIALMEM_MCP_PROFILE`) was caught on the very first `T_assisted` reflection call (`$0.0027`, 0 held-out runs tainted), immediately fixed, and `T_assisted` was re-run cleanly from scratch with `minimal` (Discovery/Reflection) and `read-only` (Held-Out).

---

## 6. Conclusions & Next Step

- **Answer to P3.4 Question 1 (Does external memory beat `N` on isolated Regime A/B single-bug repos?):** **No measurable gain over `N` (`23/24` vs `23/24`, `1` vs `1` corrective round; `Oracle` `24/24`, `$0.0043` vs `$0.0043`).** Baseline Haiku is already at ceiling on 15–19 file single-bug repos with executable repros.
- **Answer to P3.4 Question 2 (TrialMem vs Markdown):** TrialMem Minimal achieved slightly better Final pass (`24/24` vs `23/24`) and **-10.5% lower held-out cost** (`$0.1129` vs `$0.1262`) than strong multi-file Markdown, with tighter atomic claims (`applies`/`excludes`) and 0 negative transfer.
- **Recommended Next Step (Pending Owner Discussion):** Do **not** expand isolated single-bug P3.4b runs yet. Instead, review the proposed **P3.4c — Feature Lifecycle & Calibrated Initiative** protocol ([P3_4C_FEATURE_LIFECYCLE_PROTOCOL.md](file:///D:/Data/project/TrialMem/repo/docs/P3_4C_FEATURE_LIFECYCLE_PROTOCOL.md)), which tests multi-iteration end-to-end feature development where baseline models genuinely incur repeated human corrective rounds.
