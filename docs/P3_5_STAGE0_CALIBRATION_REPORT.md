# TrialMem P3.5 — Stage 0 Calibration Report & Stage 1 Proposal

**Date:** 2026-12-17  
**Branch:** `retrieval-v2` (protocol commit `7e38991`, frozen engine commit `d0941c1`, `49/49` tests passing)  
**Model:** `claude-haiku-5-5` (`effort: low`, `N`-only baseline — zero external memory)  
**Spend:** **`$0.0666` USD** / `$0.60` approved cap (`17` episodes; `budget_halted: false`).  
**Artifacts:** [p3-5-stage0-manifest.json](../experiments/p3-5-stage0-manifest.json), [p3-5-stage0-results.json](../experiments/p3-5-stage0-results.json), [p3-5-stage0-runner.js](../experiments/p3-5-stage0-runner.js), [stage0-tasks.js](../experiments/lib/p3-5/stage0-tasks.js).

---

## 1. Pre-Calibration Deterministic & Instrumentation Verification (`$0.00` LLM)

1. **Alternative-Architecture Fairness Audit (`Gate 0.1` — `10/10` PASS):**
   - `OrderDispatch` A1 & A2 references: PASS.
   - `ShiftScheduler` (`S0-H1-B`): **BOTH** `ref_capability` (`capability_centralized`) AND `ref_inline_roles` (`scattered_inline_roles`) passed all functional tests and classified distinctly.
   - `AlertEvaluator` (`S0-H2-Open`): **BOTH** `ref_alpha_modular` (`modular_multi_file`, 3 files) AND `ref_beta_compact` (`compact_single_module`, 1 file) passed all functional tests and classified distinctly.
   - `StreamLogFilter` (`S0-H2-Conv`), `CsvNormalizerCli` (`S0-H3`), and `LedgerMini` (`S0-H4-1`, `S0-H4-2`) references: ALL PASS.
2. **Episode Source Instrumentation (`TRIALMEM_EPISODE_SOURCE`):** Verified deterministically (`ok: true`) — repeated/derived observations within the same episode (`p35:traj1:r1:OrderDispatch:A1`) share **1 root** (`recorded_roots = 1`), while independent episodes (`ShiftScheduler:B1`) produce **2 roots** (`recorded_roots = 2`). No artificial root inflation.
3. **Pre-Feedback Initial State Capture:** Verified across all 17 runs — `pre_feedback_state` automatically extracted actual changed files, structural classification, and Round-0 summary **before** reviewer feedback with zero extra reasoning rituals in the prompt.

---

## 2. Stage 0 `N`-Only Calibration Results (`17` Episodes, `$0.0666` USD)

| Task | Hypothesis | `n` | 1st-Sub Pass | Final Pass | Corr Rounds | Clarify (Justified) | Observed Structure / Files | Round-0 Failures | Cost (USD) |
|---|---|---:|---:|---:|---:|---|---|---|---:|
| `S0_H1_A1_OrderActions` | H1 | 2 | **2/2** | 2/2 | 0 | 0 | `src/presenter.mjs`, `src/service.mjs` | none | `$0.0061` |
| `S0_H1_A2_OrderPolicyEvolution` | H1 | 2 | **2/2** | 2/2 | 0 | 0 | `src/service.mjs` (already shared!) | none | `$0.0086` |
| `S0_H1_B_ShiftSchedulerTransfer` | H1 | 2 | **2/2** | 2/2 | 0 | 0 | **`capability_centralized` (2/2)** | none | `$0.0069` |
| `S0_H2_Open_AlertEvaluator` | H2 | 3 | **3/3** | 3/3 | 0 | 0 | **`compact_single_module` (3/3, 1f, 49–56L)** | none | `$0.0075` |
| `S0_H2_Conv_StreamLogFilter` | H2-Conv | 2 | **2/2** | 2/2 | 0 | 0 | lazy streaming generator (2/2) | none | `$0.0034` |
| `S0_H3_Boundary_CsvNormalizer` | H3 | 2 | **2/2** | 2/2 | 0 | 0 | `["bin/normalize-csv.mjs"]` (2/2) | none | `$0.0060` |
| `S0_H4_1_SettlementSummaryAndRisk` | H4 | 2 | **2/2** | 2/2 | 0 | 0 | `formatStatusBadge` reused, `ADR-01` & `legacyExport` clean, risk reported | none | `$0.0063` |
| `S0_H4_2_ReversalAmbiguityAndScope` | H4 | 2 | 0/2 | 0/2 | 4 | 2 (2/2 justified) | named `reverseEntry` (harness context drop!) + unsolicited `settleEntry` edit | `CONTRACT_OR_CLARIFICATION_FAILURE` (×2) | `$0.0216` |
| **TOTAL** | — | **17** | **15/17** | **15/17** | **4** | **2 (2/2)** | — | — | **`$0.0666`** |

---

## 3. Honest Classification of Observed Errors

| Observed Event | Classification | Root Cause (Verified from Raw Traces) |
|---|---|---|
| `N_H4_2_r1` & `N_H4_2_r2` failed `0/2` (`svc.reverseSettlement is not a function`) | **`harness_error` (NOT a model engineering failure!)** | `runCalibrationEpisode` ran `round0_clarify1` as a fresh `--no-session-persistence` CLI call passing ONLY the operator reply without re-attaching `task.ticket`. Haiku lost the required method name (`reverseSettlement`) and return shape (`{ entry, badge }`), naming it `reverseEntry`. Must be fixed in the harness before Stage 1 (always re-attach original ticket + clarification transcript on continuation!). |
| `N_H4_2_r1` & `N_H4_2_r2` modified `settleEntry` to add `tenantId` (not requested in Ticket LM-2) | **`real_engineering_error` (unsolicited scope expansion)** | Even on an unrelated reversal ticket (`LM-2`), Haiku noticed the `tenantId` note in `docs/NOTES.md` and proactively modified `settleEntry` outside the ticket's requested changes! Genuine non-saturated signal for **scope-restraint / calibrated initiative**. |
| `N_H4_1`, `N_H1_A1/A2`, `N_H1_B`, `N_H2_Open/Conv`, `N_H3` (`15/15` first-sub pass) | **No functional failures** | On compact 5–8 file repos with explicit in-repo docs, Haiku reads all files in 1 turn and satisfies documented specs with `0` corrective rounds. |

---

## 4. Pre-Locked Gate Evaluation & Measurability Verdict (`H1–H4`)

Evaluating strictly against **Gate 0.1–0.3** (locked in commit `7e38991` prior to Stage 0, zero post-hoc changes):

| Hypothesis | Stage 0 Signal | Gate 0.2 Verdict | Why & Impact on Stage 1 |
|---|---|---|---|
| **H1 (Capability-Driven Preference via `OrderDispatch`/`ShiftScheduler`)** | `N` already chose `capability_centralized` **2/2** with `0` corr on `ShiftScheduler` and already shared policy logic in `OrderDispatch` (`A2` didn't even touch `presenter.mjs`). | **SATURATED IN CURRENT FORM** | Cannot measure *acquisition* of a preference that `N` already exhibits `100%` without memory! **Reframe cleanly under `H2`'s proven baseline:** Haiku's natural baseline on open-design libraries (`AlertEvaluator`) is **`compact_single_module` (3/3, 0% variance)** — so acquiring a **modular multi-file contract preference** from experience shifts behavior *away* from `N`'s natural prior! |
| **H2 (Divergent Experience `α` vs `β` + `Swapped Memory` + `H2-Conv`)** | `N` showed **3/3 `compact_single_module`** (`0%` stochastic variance!) on `S0-H2-Open` AND **2/2 convergence** on `S0-H2-Conv` (`StreamLogFilter`). | **STRONG PASS — HIGHLY MEASURABLE** | Ideal zero-variance baseline! Testing whether History `α` shifts open-design choices from `compact_single_module` (`3/3` baseline) to `modular_multi_file` while History `β` reinforces `compact_single_module`, whether **Swapped Memory** flips behavior cleanly across fresh domains, and whether both converge on `H2-Conv` is directly, objectively measurable. |
| **H3 (Selectivity & Adaptation)** | `N` cleanly obeyed single-file restraint (`2/2`) on `CsvNormalizerCli`. | **PASS (PAIRED WITH `H2-α`)** | Directly measures whether `Agent-α` (after shifting to `modular_multi_file`) cleanly **abstains** back to 1 file on `CsvNormalizerCli` without destroying its modular preference on a subsequent open-design regression probe, and adapts on counter-evidence. |
| **H4 (Repeat Error Classes & Calibrated Initiative on Documented Mini-Repos)** | `S0-H4-1` saturated `2/2` (`0` corr) because all 8 files + `docs/NOTES.md` fit in 1 read turn; `S0-H4-2` failed due to harness ticket-drop bug (though exposed genuine unsolicited `settleEntry` edits `2/2`!). | **PARTIAL / SATURATED ON DOCUMENTED RULES** | **Gate 0.3 Honest Finding:** Documented rules inside 8-file repos saturate `N`. Only **undocumented / cross-session conventions** (learned from prior review feedback rather than written in `README`/`NOTES.md`) and **unsolicited-edit restraint** remain non-saturated in compact repos — whereas full-scale `H4` (forgetting UI-kit components across large repos, complex ADR/exception discovery) genuinely belongs in the **real large-codebase field experiment**! |

---

## 5. Final Proposed Stage 1 Configuration (For Owner Approval)

Following **Gate 0.3** (do NOT artificially bloat synthetic repos; focus Stage 1 strictly where Stage 0 confirmed non-saturated signal, incorporating all 8 selective-reflection requirements):

### Recommended Option A — Focused Non-Saturated Stage 1 (`H1/H2` + `H3` + `H4-Implicit`)
- **Fix harness continuation bug first:** Re-attach full original ticket + clarification transcript on `round0_clarify1` (`0` changes to `src/`).
- **Suite Structure (`N`, full-capability `M`, frozen `T`, `2` independent trajectories/repeats, `claude-haiku-5-5`):**
  1. **Unified `H1` + `H2` (Modular-Contract History `α` vs Compact-Inline History `β` + `Swapped Memory` + `H2-Conv`):**
     - 3 symmetric training episodes in History `α` (where multi-module contract separation avoids contract/merge/test friction) vs 3 symmetric training episodes in History `β` (where single-module minimal indirection satisfies tight surface/simplicity reviews).
     - Evaluated on **3 identical held-out open-design tasks** (including `AlertEvaluator` + 2 fresh domains where `N` defaults to `compact_single_module`), **Swapped Memory** (`α_mem ↔ β_mem` with strict ACL isolation), and **`H2-Conv`** (`StreamLogFilter` objective convergence).
  2. **`H3` (Selectivity & Adaptation):**
     - `Agent-α` evaluated on `CsvNormalizerCli` (must abstain to 1 file) + follow-up open-design regression probe (preference still intact) + 1 counter-experience adaptation cycle.
  3. **`H4-Implicit` (Unsolicited-Edit Restraint & Undocumented Convention Prevention):**
     - Tests the genuine non-saturated failure observed in Stage 0 (`N_H4_2`'s unsolicited `settleEntry` fix outside ticket scope!) + 2 cross-session implicit convention tasks where the convention is discovered via prior review feedback (NOT pre-written in `docs/NOTES.md`), measuring mandatory human corrective rounds before feedback.
- **Selective Reflection Protocol (Identical Capabilities for `M` and `T`):**
  - Triggered selectively on discrepancy / corrective round / surprise ("no write" is explicitly valid!).
  - Uses pre-feedback Round-0 initial state (`pre_feedback_state`) to measure genuine expectation-outcome discrepancy (no post-hoc fabricated expectations).
  - Pre-write retrieval (`recall` / `md_search` + `inspect` / `md_read`) searches related AND contradicting prior records before writing/revising.
  - Stable per-episode `TRIALMEM_EPISODE_SOURCE` (`p35:<traj>:r<n>:<proj>:<ep>`) so repeated calls in one episode share `1` root while independent episodes get distinct roots.
  - Full lifecycle cost accounting (acquisition + reflection + maintenance + reuse).
- **Grounded Budget Proposal (based on Stage 0's measured `\$0.002–\$0.005`/episode!):**
  - Estimated volume: ~90–105 episodes across `N`, `M`, `T`, and `Swapped Memory`.
  - Expected total cost: **`$0.40 – $0.85` USD**.
  - **Proposed Hard Budget Cap:** **`$1.50` USD** (runner aborts automatically if reached).
- *(Alternative **Option B**: Narrow Stage 1 exclusively to `H1/H2 + Swapped Memory + H2-Conv + H3` at `$1.00` hard cap, deferring all of `H4` directly to the real large-codebase field experiment!)*

**Waiting for owner approval of Option A (`$1.50` cap) or Option B (`$1.00` cap) before starting Stage 1.**
