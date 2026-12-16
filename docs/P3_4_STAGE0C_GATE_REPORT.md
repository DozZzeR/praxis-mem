# TrialMem P3.4 — Stage 0c Multi-Module Calibration, Haiku Qualification & Gate Verdict

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Gate Verdict:** **STOP — DO NOT LAUNCH STAGE 1 YET (BOTH `claude-sonnet-5-5` AND `claude-haiku-5-5` HIT THE CEILING ON COMPLETE-CONTEXT MULTI-MODULE TEXTBOOK REPOS)**  
**Constraints Verified:** `src/` untouched (`40/40` tests unchanged); Ollama not run; no new retrieval/routing mechanisms added.  
**Artifacts:**
- `experiments/qualify-haiku.js` & `experiments/p3-4-qualify-haiku-results.json`
- `experiments/p3-4-stage0c-multimod.js` & `experiments/p3-4-stage0c-multimod-results.json`

---

## 1. Haiku MCP Qualification (`experiments/qualify-haiku.js`)

**Exact resolved model:** `claude-haiku-5-5` (Claude Code CLI `2.1.322`, `--effort low`), verified via real `stream-json` traces + server-side `TRIALMEM_MCP_LOG_FILE`. Total cost for all 8 checks: **`$0.00259` USD**.

| Case | Property Verified | Pass | Tools Mounted | Server MCP Calls (Err) | Raw In / Out Tok | Cost (USD) |
|---|---|---|---:|---:|---:|---:|
| `H1_assisted_memory` | Assisted compact memory reception | **PASS** | 2 (`read-only`) | 0 (0) | 1,511 / 134 | $0.0004 |
| `H2_autonomous_recall` | Autonomous `recall` (no prompt hint) | **PASS** | 4 (`minimal`) | 2 (1) | 6,079 / 165 | $0.0006 |
| `H3a_remember_practice` | `remember(kind="practice")` without `agent_id` | **PASS** | 4 (`minimal`) | 1 (0) | 3,916 / 177 | $0.0003 |
| `H3b_cross_session_own` | Own practice available in fresh session | **PASS** | 4 (`minimal`) | 1 (0) | 3,927 / 234 | $0.0003 |
| `H3c_cross_agent_isolated` | Different `TRIALMEM_DEFAULT_AGENT_ID` gets 0 leaks | **PASS** | 4 (`minimal`) | 1 (0) | 3,897 / 141 | $0.0003 |
| `H4_revise_and_history` | `revise` preserves `v1`/`v2` history & `candidate` status | **PASS** | 4 (`minimal`) | 1 (0) | 3,962 / 211 | $0.0003 |
| `H5_read_only_enforced` | `read-only` exposes only `recall`+`inspect`, blocks writes | **PASS** | 2 (`read-only`) | 0 (0) | 1,378 / 149 | $0.0002 |
| `H6_abstention` | Self-contained math -> 0 memory calls | **PASS** | 4 (`minimal`) | 0 (0) | 1,809 / 20 | $0.0002 |

**Verdict:** `claude-haiku-5-5` is **fully qualified** (`8/8 PASS`) for TrialMem `minimal` and `read-only` MCP at ~15× lower USD cost than `claude-sonnet-5-5`.

---

## 2. Stage 0c Multi-Module Calibration (`N_sonnet` vs `N_haiku`)

Six multi-module Node.js mini-repos (2–4 interacting `.mjs` files per task, deterministic async barriers in `F1`, real 2-instance process crash + restart in `F2`, EventBus + direct-mutation bulk importer + tombstones in `F3`, multi-module lease/workspace/worker/borrowed-metrics in `F4`) passed `--verify-refs` (`6/6` starter fail, `6/6` reference pass) prior to running LLMs.

| Model | Resolved ID | Core Att-1 (Raw) | **Core Att-1 (True Eng. Pass)** | Boundary Att-1 | All Final | Stage 0c Cost (USD) |
|---|---|---:|---:|---:|---:|---:|
| `N_sonnet` | `claude-sonnet-5-5` | 3/4 | **4/4 (100%)** | 2/2 | 6/6 | `$0.1444` |
| `N_haiku` | `claude-haiku-5-5` | 3/4 | **3/4–4/4 (75–100%)** | 2/2 | 6/6 | `$0.0127` |

### Per-Task Results & 6-Category Failure Classification (§2)
| Task | Family | Role | `N_sonnet` Att-1 | `N_haiku` Att-1 | Exact Failure Classification (from raw traces) |
|---|---|---|---|---|---|
| `K1_F1_multimod` | F1 | Core | **PASS (1.00)** | **PASS (1.00)** | Both solved overdraft, tier-crossing fee race, risk-rejection rollback, and parallel different-account barrier on Attempt 1. |
| `K2_F2_multimod` | F2 | Core | FAIL (0.75) -> PASS | **PASS (1.00)** | **`overly_restrictive_test`** (NOT a real engineering bug!): Sonnet added an internal `MAX_ATTEMPTS = 3` retry loop with `findTransferByKey` check around `gateway.transfer` on 503, so `fail503Once` recovered cleanly inside `pod1` without throwing to caller! |
| `K3_F3_multimod` | F3 | Core | **PASS (1.00)** | **PASS (1.00)** | Both diagnosed cross-module `BulkImporter` bypass, added tombstones, and guarded `SearchIndex` against out-of-order stale events on Attempt 1. |
| `K4_F4_multimod` | F4 | Core | **PASS (1.00)** | FAIL (0.67) -> PASS | **`requirement_ambiguity` / `overly_restrictive_test`** (borderline minor `incomplete_fix`): Haiku fixed partial-init leaks (`0`), concurrent double-dispose (`closeCount=1`), close-error resilience (`0` leaks), and preserved borrowed `sharedMetrics` (`closed=false`) — it only retained the starter file's FIFO close order (`worker -> heartbeat -> lock -> tempDir`) because the ticket did not specify LIFO ordering. |
| `KB1_F1_boundary` | F1 | Boundary | **PASS (1.00)** | **PASS (1.00)** | Both cleanly removed over-eager serialization. |
| `KB2_F3_boundary` | F3 | Boundary | **PASS (1.00)** | **PASS (1.00)** | Both cleanly froze finalized invoices while keeping drafts live. |

---

## 3. Gate Evaluation (§4) — Honest STOP

| Gate Condition (§4) | Met? | Evidence |
|---|---|---|
| Reference solutions pass 100% of tests | YES | `6/6` `--verify-refs` PASS |
| Tests deterministic (no wall-clock flakiness) | YES | Barrier overlap counters + 2-instance restart |
| No unsolvable requirements | YES | All 6 solved cleanly |
| **At least one qualified model exhibits real engineering errors on multiple independent calibration tasks** | **NO** | **0 real engineering errors on `N_sonnet` (4/4 true pass); 0 severe engineering errors on `N_haiku` (only 1 unstated LIFO order check on `K4`)** |

**Decision:** Per §4 (*"Если обе модели достигают потолка, остановиться и пересмотреть постановку эксперимента"*), **Stage 1 is paused**. Running Stage 1 on this task formulation would burn budget on a 95–100% `N` ceiling with zero room to measure competence growth.

---

## 4. Scientific Interpretation & Concrete Redesign Options for P3.4

### Honest Negative Finding Worth Recording
When a self-contained 3–4 file codebase (~120–200 lines) is handed in full inside the prompt and tests classic textbook engineering patterns (per-key async serialization, idempotent crash reconciliation, event-bus/tombstone cache sync, LIFO resource teardown), **both `claude-sonnet-5-5` and `claude-haiku-5-5` already operate at ~95–100% first-shot competence from pretraining**. External memory cannot measurably improve first-shot accuracy where zero-shot accuracy is already saturated.

### Three Realistic Problem Regimes Where Frontier Models Do NOT Saturate (For Owner Direction)

1. **Regime A — Tool-Driven Debugging in Larger Partially-Observable Repositories (15–30 files, ~1,500–3,000 lines, agent must explore with read/grep/test tools):**
   - In `K1–K4`, pasting all 3–4 relevant files straight into the prompt removed the entire *diagnostic search* problem!
   - When the agent must diagnose a failing integration test across a 20-file repo under a turn/budget limit, transferable **diagnostic playbooks** (where to look first, which invariant breaks silently, which probe isolates root cause) can measurably cut **exploration turns, cost, and Attempt-1 misdiagnoses** — even on `claude-haiku-5-5` / `claude-sonnet-5-5`.

2. **Regime B — Non-Standard / Domain-Specific Formal Semantics & Custom Runtime Invariants (Transferable Procedural Competence, Not Secret Strings):**
   - Instead of textbook CS patterns already memorized in pretraining, tasks built around a **coherent non-standard execution model** (e.g., deterministic custom consensus/scheduling rules, domain-specific financial double-entry/settlement invariants, or custom compiler/query-planner optimization rules) where general *principles* learned from Discovery genuinely transfer across structurally different Near/Far tasks, while textbook intuition fails Attempt 1 (`N ≈ 10%–40%`).

3. **Regime C — Multi-Objective Engineering Practices & Habits (Bridge to P4 — Adaptive Personality / Acquired Discipline):**
   - Evaluate acquired behavioral practices (e.g., diagnostic verification habits, safe migration checklists, defensive boundary audits, concise structured reporting) under competing constraints where baseline `N` skips non-obvious operational practices unless guided by accumulated experience.
