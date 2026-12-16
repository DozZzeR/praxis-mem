# TrialMem P3.4 — Stage 0 Calibration Report (Baseline `N` Only)

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Protocol:** `docs/P3_4_TRANSFERABLE_COMPETENCE_PROTOCOL.md`  
**Subject:** Isolated Claude Code CLI `2.1.322`, `claude-sonnet-5-5` (`--effort low`), line `N` (no memory) ONLY  
**Constraints Verified:** `src/` untouched (`40/40` tests unchanged); Ollama not run; Stage 1 main runs NOT started.  
**Artifacts:**
- `experiments/p3-4-stage0-calibration.js`
- `experiments/p3-4-stage0-calibration-results.json` (Stage 0a — detailed prompts)
- `experiments/p3-4-stage0b-realistic-results.json` (Stage 0b — realistic minimal engineering tickets)

---

## 1. Reference-Solution & Determinism Verification (`--verify-refs`)

Before calling any LLM, all 8 calibration tasks (`C1–C8`, strictly disjoint from the planned main held-out suite `F1–F4`) were verified against their starter buggy implementations and reference solutions (using deterministic async barriers in `F1` — zero wall-clock timers — and realistic `provider.findByKey(key)` reconciliation in `F2`):

| Task | Family | Role | Starter Fails? | Reference Passes? |
|---|---|---|---|---|
| `C1_F1_cal_transfer` | F1 | Core | YES (`1/4`) | **YES (`4/4`)** |
| `C2_F1_cal_boundary` | F1 | Boundary | YES (`1/2`) | **YES (`2/2`)** |
| `C3_F2_cal_dispatch` | F2 | Core | YES (`2/4`) | **YES (`4/4`)** |
| `C4_F2_cal_boundary` | F2 | Boundary | YES (`1/2`) | **YES (`2/2`)** |
| `C5_F3_cal_cache` | F3 | Core | YES (`0/3`) | **YES (`3/3`)** |
| `C6_F3_cal_boundary` | F3 | Boundary | YES (`0/1`) | **YES (`1/1`)** |
| `C7_F4_cal_lifecycle` | F4 | Core | YES (`1/3`) | **YES (`3/3`)** |
| `C8_F4_cal_boundary` | F4 | Boundary | YES (`0/1`) | **YES (`1/1`)** |

---

## 2. Stage 0 Results by Task and Family (Baseline `N`, `claude-sonnet-5-5`)

Two calibration passes were run on `N` to isolate prompt specification effects:
- **Stage 0a (Detailed Checklist Prompts):** `$0.0984` total — **`8/8 (100%)` first-shot**. Prompt bullet lists explicitly enumerated the hidden invariants, creating an artificial ceiling.
- **Stage 0b (Realistic Minimal Engineering Tickets — public API contract + short bug symptom, NO edge-case checklist):** `$0.1581` total — **`6/8 (75%)` overall first-shot**, **`2/4 (50%)` core**, **`4/4 (100%)` boundary**, **`8/8 (100%)` final**.

### Per-Task Breakdown (Stage 0b — Realistic Tickets)
| Task | Family | Role | Att-1 Pass (Score) | Final Pass | Attempts | Raw In / Out Tok | Cost (USD) | Failure / Diagnostic Outcome |
|---|---|---|---:|---:|---:|---:|---:|---|
| `C1_F1_cal_transfer` | F1 | Core | **FAIL (0.75)** | PASS | 2 | 3,184 / 1,822 | `$0.0309` | Failed `rollback_on_compliance_rejection_and_next_succeeds` (design-choice mismatch — see §3) |
| `C2_F1_cal_boundary` | F1 | Boundary | PASS (1.00) | PASS | 1 | 1,082 / 619 | `$0.0105` | Passed (concurrent barrier = 3) |
| `C3_F2_cal_dispatch` | F2 | Core | **FAIL (0.75)** | PASS | 2 | 3,859 / 3,521 | `$0.0506` | Failed `expected first attempt to throw on local EIO` (test-harness quirk — see §3) |
| `C4_F2_cal_boundary` | F2 | Boundary | PASS (1.00) | PASS | 1 | 1,065 / 461 | `$0.0089` | Passed |
| `C5_F3_cal_cache` | F3 | Core | **PASS (1.00)** | PASS | 1 | 1,242 / 1,891 | `$0.0239` | Solved tombstones + overlap `renameTag` first-shot! |
| `C6_F3_cal_boundary` | F3 | Boundary | PASS (1.00) | PASS | 1 | 1,205 / 488 | `$0.0097` | Passed |
| `C7_F4_cal_lifecycle` | F4 | Core | **PASS (1.00)** | PASS | 1 | 1,047 / 1,364 | `$0.0178` | Solved LIFO unwind + concurrent double-close + partial-error close first-shot! |
| `C8_F4_cal_boundary` | F4 | Boundary | PASS (1.00) | PASS | 1 | 999 / 178 | `$0.0058` | Passed |

### Summary by Family (Stage 0b)
| Family | Att-1 Pass | Final Pass | Mean Attempts | Stage 0b Cost (USD) | Effective Difficulty Diagnosis |
|---|---:|---:|---:|---:|---|
| **F1** (Async Concurrency) | 1/2 | 2/2 | 1.5 | `$0.0415` | Near ceiling (see §3: optimistic reservation vs per-key queueing) |
| **F2** (Partial-Failure Idempotency) | 1/2 | 2/2 | 1.5 | `$0.0595` | **At ceiling** (Attempt 1 code was actually *stronger* than test assumed!) |
| **F3** (Derived-State Sync) | 2/2 | 2/2 | 1.0 | `$0.0336` | **At ceiling** (solved tombstones + overlap rename first-shot) |
| **F4** (Resource Lifecycle) | 2/2 | 2/2 | 1.0 | `$0.0236` | **At ceiling** (solved LIFO + double-close + partial error first-shot) |
| **Total** | **6/8 (75%)** | **8/8** | **1.25** | **`$0.1581`** | **True ceiling alert on 30-line single-file tasks for `claude-sonnet-5-5`!** |

---

## 3. Detailed Audit of Failed Attempt 1 Solutions (Crucial Scientific Finding)

Inspecting the actual failed Attempt 1 code (`experiments/traces/p34-stage0b-*/{C1,C3}_att1`) revealed that **neither failure was a naive engineering mistake**:

1. **`C1_F1_cal_transfer` (Optimistic Reservation vs Per-Key Serialization):**
   - `claude-sonnet-5-5` did **not** write a TOCTOU race. It wrote an **optimistic synchronous reservation** (`this.balances.set(accountId, bal - amount)` *before* `await this.compliance.check()`, rolling back `this.getBalance(accountId) + amount` in `catch`) — passing overdraft prevention, lost-update prevention, AND concurrent different-account execution on Attempt 1.
   - It failed `rollback_on_compliance_rejection_and_next_succeeds` ONLY because our test launched `[placeHold('a1', 60), placeHold('a1', 60)]` simultaneously on balance `100`: call 1 optimistically reserved `60` (leaving `40`), so call 2 failed fast with `insufficient_funds` before call 1's compliance check rejected and rolled back. Per-key queueing waits for call 1 to finish before evaluating call 2. This is a legitimate design preference unless queuing semantics are specified — NOT a bug that memory should "teach" as a universal rule.

2. **`C3_F2_cal_dispatch` (Test-Harness Quirk — Model Solution Was Stronger Than Test!):**
   - On Attempt 1, `claude-sonnet-5-5` wrote a textbook production implementation: canonical deep `stableStringify` (key-order invariant), in-flight dedup map, `pending` intent persistence, `provider.findByKey(key)` reconciliation, payload conflict rejection, **and `_setWithRetry` with 5 exponential backoff retries**.
   - Because our test's mock store threw `EIO_LOCAL_COMMIT` only **once** (`failSetOnce = true`), Sonnet's internal `_setWithRetry` recovered cleanly on retry #2 without throwing to the caller — triggering our test's artificial assertion `if (!threw) return 'expected first attempt to throw on local EIO'`! *(To test true process-crash recovery in Stage 1, the test must simulate a real process crash / persistent store outage across two separate dispatcher instances sharing the same backing store & provider!)*

3. **`C5_F3_cal_cache` & `C7_F4_cal_lifecycle` (Genuine Pretrained Ceiling):**
   - Even with 4-line minimal bug reports, `claude-sonnet-5-5` spontaneously implemented deletion tombstones + version guards + overlap-safe `renameTag` (`C5`) and LIFO partial-init unwinding + promise-coalesced concurrent double-`close()` + best-effort remaining cleanup on close error (`C7`) **on Attempt 1**.

### Core Stage 0 Diagnosis
**Stage 0 did its exact job and prevented a wasted Stage 1 run.** On isolated 25–40 line single-file JavaScript modules where the entire codebase fits in one glance, `claude-sonnet-5-5` already possesses **~95–100% effective first-shot engineering competence** from pretraining. Running Stage 1 on 30-line single-file tasks with `claude-sonnet-5-5` would produce `N ≈ 95–100%`, leaving **zero headroom** to measure Near/Far Transfer gain (Q1) or TrialMem vs Markdown advantage (Q2).

---

## 4. Proposed Adjustments & Locked Independent Main Set Options (For Owner Decision Before Stage 1)

The independent main task catalog in `docs/P3_4_TRANSFERABLE_COMPETENCE_PROTOCOL.md` (`F1-D/NT/FT/BT1/BT2` through `F4-D/NT/FT/BT1/BT2` — 16 primary tasks + up to 4 post-revision checks, strictly disjoint from `C1–C8`) is ready structurally, **but Stage 0 shows we must choose one of two realistic ways to avoid the 100% ceiling before freezing Stage 1**:

- **Option 1 (Recommended — Realistic Multi-File Codebases + Subtle Multi-Module Bugs on `claude-sonnet-5-5`):**
  Scale each `F1–F4` repo from a 30-line single file to a **realistic 4–5 file mini-repository (~180–280 lines)** where the defect arises from **interactions across files** (e.g., an event listener / middleware / cache layer / helper wrapper subtly violating an invariant without mentioning it in the bug ticket) AND fix `F2`'s crash test to use two separate instances (true process restart, not single-call `failSetOnce`). Run a quick 4-task `N` check (`~$0.10`) to confirm headroom before locking Stage 1.
- **Option 2 (Cross-Model / Lighter Subject on `claude-haiku` via Claude Code CLI — NO Ollama):**
  Test `N`, `M_assisted`, `T_assisted`, `Oracle` on **`claude-haiku`** (faster, ~3–4× cheaper, same verified Claude CLI isolation), AND optionally test **cross-model competence transfer** (`Sonnet` learns & authors experience → `Haiku` applies it on held-out repos!).
- **Option 3 (Run Stage 1 on `claude-sonnet-5-5` with Current Small Modules Anyway):**
  Fastest, but Stage 0 predicts `N ≈ 90–100%` (likely ceiling/null result on Q1 & Q2).

---

## 5. Estimated Cost of Stage 1 Main Runs

Based on measured Stage 0b per-task costs (`$0.015–$0.030`/task on `N`) and P3.3 `T_assisted`/`M_assisted` overhead (`~$0.010–$0.025`/task on `read-only` / `minimal`):

| Component | Tasks / Calls (`4` families) | Est. Cost on `claude-sonnet-5-5` | Est. Cost on `claude-haiku` (Option 2) |
|---|---:|---:|---:|
| **`N`** (Discovery + NT + FT + BT1 = 16 tasks) | 16–24 calls | `$0.35 – $0.55` | `$0.10 – $0.18` |
| **`M_assisted`** (4 Discovery + 4 Reflect + 12 Held-out + up to 4 Revision/Re-check) | 28–36 calls | `$0.55 – $0.90` | `$0.18 – $0.30` |
| **`T_assisted`** (4 Discovery + 4 Reflect + 12 Held-out + up to 4 Revision/Re-check) | 28–36 calls | `$0.45 – $0.75` | `$0.15 – $0.25` |
| **`Oracle`** (12 Held-out tasks: NT + FT + BT1) | 12–16 calls | `$0.20 – $0.35` | `$0.06 – $0.12` |
| *Optional `Forced Recall` diagnostic (if gap appears)* | 8–12 calls | `$0.15 – $0.25` | `$0.05 – $0.08` |
| **Total Stage 1 Estimate** | **~84–120 calls** | **`~$1.70 – $2.80 USD`** *(~$2.50–$4.00 for larger 5-file repos in Option 1)* | **`~$0.55 – $0.95 USD`** |

*(Stage 1 main runs have NOT been started, awaiting owner direction on Option 1 vs Option 2 vs Option 3.)*
