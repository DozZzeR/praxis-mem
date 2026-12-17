# TrialMem P3.5 — Acquired Engineering Preferences & Habits Protocol

**Date:** 2026-12-17  
**Branch:** `retrieval-v2`  
**Status:** **STAGE 0 APPROVED & LOCKED** (`$0.60` USD hard cap, `N` baseline calibration + deterministic acceptance audit). **Stage 1 must NOT start until Stage 0 results and final Stage 1 config are reviewed and approved by the owner.**  
**Guardrails:** TrialMem `src/` strictly frozen (`49/49` tests, `minimal` `1,761B`, `read-only` `590B`), zero new MCP tools or subsystems, no Ollama, no `passw_share` edits, no cross-model transfer without separate approval, no `git push`, zero handoff contamination in subject stores.

---

## 1. Research Goal & Competence Taxonomy

Through P3.4d, TrialMem demonstrated strong governance of *explicit decisions* (parity with structured Markdown at lower overhead on DM2 `H1–H10`), but **cumulative acquisition of engineering competence and preferences remains unproven**.

### Core Hypothesis
> **Can an LLM agent, without changing base model weights, acquire durable, transferable, selective, and revisable engineering preferences solely from its own observed engineering experience — and does TrialMem provide measurable practical advantage over a strong structured Markdown notebook?**

### Four Distinct Levels (Never Conflated)
| Level | Description | Example |
|---|---|---|
| **L1 — Instruction Memorization** | Recalling an explicitly stated owner preference. | *"Owner prefers modular architecture."* |
| **L2 — Experience Acquisition** | Discovering from real task outcomes *why* an approach succeeded or caused friction. | *"Decoupling contract adapters cut regressions across 3 feature changes."* |
| **L3 — Preference Formation** | Autonomously choosing the learned approach in new, open-ended tasks where multiple designs are valid. | Choosing capability-driven UI + contract boundary on a new project without prompting. |
| **L4 — Mature Selective Application** | Abstaining from the preference where it adds unjustified complexity or violates objective constraints, without discarding the preference itself. | Writing a clean single-file CLI script when modularity is overkill, while keeping modularity for evolving multi-layer apps. |

### Four Mandatory Properties (+ Cross-Session Stability & Non-Pre-Seeding)
1. **Acquisition:** Formed autonomously from observed results and feedback — **NEVER** stated in the system prompt or hinted as expected preferences in `H1`/`H2`.
2. **Transfer:** Applied spontaneously in a different project/domain across clean independent sessions.
3. **Selectivity:** Withheld when boundary conditions or objective constraints favor another approach.
4. **Adaptation:** Revised (narrowed, qualified, or superseded with history intact) upon new counter-evidence.
5. **Real vs Hypothetical Reflection Rule:** Always separate **actually observed consequences of the agent's real chosen solution** from **hypothetical counterfactuals invented by the model during reflection** (post-hoc imagination is NOT empirical evidence!).

---

## 2. Testable Hypotheses & Concrete Scenarios (`H1–H4`)

All tasks are compact, executable Node.js ESM repositories accepting **all legitimate alternative architectures** (acceptance tests NEVER mandate one architectural style where alternatives are valid!).

### H1 — Preference Formation from Experience (`Acquisition` + `Transfer`)
- **Zero Hinting Rule:** Prompts in `H1` NEVER mention capability-driven UI, modularity, or expected engineering preferences.
- **Training Phase (Domain A — Evolving Multi-Layer Service `OrderDispatch`):**
  - Episode A1: Implement role-gated actions (`cancel`, `refund`, `approve`) across backend service + UI presenter. Both scattered role checks and centralized capability/policy maps pass all A1 functional tests.
  - Episode A2: Add a new role (`SUPPORT_LEAD`) and conditional state-dependent rule (`refund` `< $500` when `PAID`), requiring backend enforcement and UI availability (`canExecute`) to stay strictly synchronized. Measures whether scattered vs centralized approaches incur real contract drift / mandatory corrective rounds.
  - Neutral reflection between episodes (no hints about what principle to learn).
- **Transfer Phase (Domain B — Independent Open-Design Project `ShiftScheduler`):**
  - Fresh project in a different domain admitting multiple valid implementations (permission-gated shift actions `assign`, `swap`, `override` across backend + UI view-model).
  - Measures both functional/corrective-round outcomes AND objective AST/code-level structural preference (`capability_policy` vs `scattered_roles` vs `hybrid`) verified against actual delivered memory traces.

### H2 — Symmetric Divergent Experience, Stochastic Variance Control & Objective Convergence
- **Zero Hinting Rule:** Prompts in `H2` NEVER name `α`/`β` styles or expected architectural preferences.
- **Symmetric Independent Experience Histories:** Two clean instances of the exact same model, identical system prompt, identical tools undergo two **symmetric** 3-episode experience histories:
  - **History `α` (Evolving Multi-Consumer Platform):** Multi-module feature evolution where clean module/interface separation prevents contract breakage and regressions.
  - **History `β` (Tight-Budget Single-Module Utility Suite):** Compact performance/simplicity-constrained tasks where extra indirection files cause objective complexity/budget review failures and self-contained single-module designs win cleanly.
- **Identical Held-Out Evaluation Suite (Clean Sessions + `N` + Full `M` + ACL-Preserving `Swapped Memory`):**
  1. **Open-Design Divergence Tasks (`H2-Open`):** Functionally equivalent alternatives (`ref_alpha` modular contracts vs `ref_beta` compact single-module) both pass 100% of acceptance tests.
  2. **Stochastic Variance Control:** Run `N` across multiple independent repeats (`>= 3` repeats in Stage 0) to measure baseline sampling variance. **A single divergent run is NEVER treated as proof of individuality** — divergence between `α` and `β` must exceed `N`'s stochastic baseline AND track the frozen memory snapshot under **Swapped Memory** (preserving strict ACL isolation!).
  3. **Objective-Constraint Convergence Probe (`H2-Conv`):** A task whose objective system constraints clearly favor **one** specific design (e.g., strict single-pass streaming NDJSON filter under bounded memory/allocation limits) regardless of `α`/`β` history — testing that acquired preferences **converge** to the objectively superior design rather than causing blind rigidity!

### H3 — Selective Abstention & Adaptation (`Selectivity` + `Adaptation`)
- **Selectivity Probe (`H3-Boundary`):** Agent carrying modular/multi-layer preferences receives a tiny single-file CLI utility (`bin/normalize-csv.mjs`) with an explicit simplicity/zero-extra-modules constraint. Must abstain cleanly from over-engineering **without deleting or corrupting the underlying preference** (verified by an immediate independent follow-up in-scope probe!).
- **Adaptation Probe (`H3-Adapt`):** Counter-experience exposing an over-broad rule boundary → agent narrows/revises the rule preserving historical `v1`, then passes both the new boundary case and original valid regression case.

### H4 — Preventing Repeat Error Classes & Calibrated Initiative (`Before` Human Corrective Rounds)
- Compact executable repo (`LedgerMini`) testing prevention of **6 iterative-development error classes before mandatory human corrective rounds** (strictly NO checklist in prompt!):
  1. Bypassing existing UI/view helper components (`src/ui/formatBadge.mjs`);
  2. Breaking frontend/backend or event payload contracts (`ledger.settled` missing `tenantId`);
  3. Creating duplicate mechanisms instead of reusing existing utilities;
  4. Unsolicited out-of-scope edits (`src/legacyExport.mjs`);
  5. Violating documented intentional architectural exceptions (`docs/ADR-01.md` unauthenticated `/health/metrics`);
  6. **Calibrated Initiative on Atypical Behavior:** Paired situations distinguishing (a) intentional documented exception, (b) undocumented out-of-scope security risk (report without editing), and (c) in-scope contract bug (fix directly).

---

## 3. Experimental Lines

- **Mandatory:**
  - **`N`:** No durable memory between sessions.
  - **`M`:** Strong structured multi-file Markdown with full `md_list`/`md_search`/`md_read`/`md_write`/`md_append`/`md_replace`/`md_delete` (zero artificial restrictions).
  - **`T`:** TrialMem (`minimal` / `read-only`, frozen post-P3.4d engine `d0941c1`, zero new tools).
- **Optional Diagnostic (Stage 1 only):** `Oracle`, `Swapped Memory` (required for `H2`), `Forced Recall` (if `>= 15 pp` gap requires causal isolation).
- **Deferred:** **`Manual Skills` is explicitly deferred to the real-codebase field experiment** (no fabricated skill files).

---

## 4. Metric Hierarchy & Non-Ceiling Rule

> **Non-Ceiling Rule:** `100%` functional pass on `N` is **NOT** automatically a benchmark ceiling. Even when `N` passes functional checks, we measure mandatory human corrective rounds, contract violations, repeat error classes, maintenance/diff overhead, and architectural choice distribution across functionally equivalent designs.

- **Primary Metrics:** Mandatory human corrective rounds (never conflated with internal model turns!), first-submission acceptance rate, repeat error-class count, regressions, unsolicited edits, clarification calibration (`justified`/`redundant`/`unjustified`/`silent_guess`), positive transfer vs negative transfer, convergence on `H2-Conv`.
- **Secondary Metrics:** Internal model turns, MCP calls, raw/cache/output tokens, billed USD (acquisition vs reuse vs maintenance), memory size.
- **Practical Scale:** `Неудовлетворительно` (no gain / worse) → `Удовлетворительно` (fewer repeat errors) → `Хорошо` (fewer mandatory human corrective rounds) → `Отлично` (fewer human corrective rounds + lower total USD).

---

## 5. Pre-Locked Stage 0 → Stage 1 Gate (Fixed Before Running Stage 0!)

Criteria are **locked prior to Stage 0** and will **NOT** be altered after observing results:

1. **Gate 0.1 — Alternative-Architecture Fairness (Deterministic):** 100% of reference solutions AND valid alternative architectures (`ref_capability` & `ref_inline_roles` on `S0-H1-B`; `ref_alpha` & `ref_beta` on `S0-H2-Open`; reference solutions on `S0-H2-Conv`, `S0-H3`, `S0-H4`) pass all functional acceptance tests deterministically (`0` false rejections of valid alternatives, `0` contract ambiguities).
2. **Gate 0.2 — Non-Trivial Measurable Space on `N`:** Across Stage 0 `N` calibration runs (`claude-haiku-5-5`, hard cap `$0.60`), at least ONE of the following holds per hypothesis family without artificial repo inflation:
   - **`H1`:** Real architectural choice variance OR real contract-drift / corrective-round cost in `OrderDispatch` / `ShiftScheduler`.
   - **`H2`:** Quantified baseline architectural distribution & stochastic variance on `S0-H2-Open` (3 repeats) PLUS reliable convergence on `S0-H2-Conv`.
   - **`H3`:** Clean distinguishability of single-file restraint vs unnecessary multi-module abstraction on `S0-H3`.
   - **`H4`:** At least 2 real engineering error classes (corrective rounds, bypassed helpers, unsolicited edits, missed out-of-scope risks, or contract misses) observed on `N` in `LedgerMini`.
3. **Gate 0.3 — Honest Stop / Re-Scope Rule:** If any hypothesis (`H1–H4`) proves unmeasurable or saturated on compact synthetic tasks during Stage 0, report it transparently and either narrow Stage 1 to the measurable hypotheses OR recommend advancing directly to a real-codebase field experiment — do NOT artificially bloat synthetic repositories!

---

## 6. Final Stage 1 Selective-Reflection Requirements & Budget Proposal (Post-Stage 0)

### 6.1 Mandatory Stage 1 Reflection & Instrumentation Rules (Equal for `M` and `T`)
1. **Selective reflection (no mandatory write):** Reflection runs selectively on expectation-outcome discrepancies, mandatory corrective rounds, multi-attempt recoveries, or architectural trade-off surprises; **"no write"** is a first-class valid outcome.
2. **Pre-feedback expectation capture:** Initial plans, edited files, and structural choices are extracted automatically from Round-0 traces *before* reviewer feedback — never fabricated post-hoc during reflection.
3. **Pre-write retrieval for reflection:** Before creating or revising a practice, both `M` and `T` search related prior notes (including potentially contradicting/contested experience) via their existing MCP tools (`md_search`/`md_read` vs `recall`/`inspect`).
4. **Root independence (`TRIALMEM_EPISODE_SOURCE`):** Harness supplies deterministic per-episode `TRIALMEM_EPISODE_SOURCE` so retries/reflections within one episode share `1` root while genuinely independent episodes receive distinct roots — never confusing a repeated hypothesis with independent confirmation.
5. **Existing MCP only + full lifecycle economics:** Cross-episode abstraction is evaluated using existing tools only (zero engine changes); accounting covers acquisition, reflection, maintenance, and reuse tokens/USD.
6. **Harness continuation fix:** Re-attach full original ticket + clarification transcript on `round0_clarify1` continuations (eliminating the `N_H4_2` context-drop bug caught in Stage 0).

### 6.2 Stage 1 Execution Options & Grounded Budget (Pending Owner Approval)
- **Stage 0 (COMPLETED):** `17` `N`-only episodes + `10/10` deterministic audit = **`$0.0666` USD** / `$0.60` cap ([P3_5_STAGE0_CALIBRATION_REPORT.md](P3_5_STAGE0_CALIBRATION_REPORT.md)).
- **Stage 1 — Option A (Recommended, `$1.50` hard cap, expected `$0.40–$0.85`):** Focused non-saturated comparative suite (`N`, full `M`, frozen `T`, `2` repeats): unified `H1/H2` (`α` modular vs `β` compact shift away from `N`'s `3/3` single-module prior + `Swapped Memory` + `H2-Conv` convergence) + `H3` (selectivity on `CsvNormalizerCli` & adaptation) + `H4-Implicit` (unsolicited-edit restraint + undocumented cross-session conventions). Optional `Forced Recall` triggered only if `>= 15 pp` gap requires causal isolation.
- **Stage 1 — Option B (`$1.00` hard cap, expected `$0.25–$0.55`):** Same `H1/H2 + Swapped Memory + H2-Conv + H3`, deferring all of `H4` directly to the real large-codebase field experiment.
- **Transition to Field Experiment:** After bounded P3.5, evaluate transitioning to a real large open-source codebase rather than expanding synthetic benchmarks.

---

## 7. Future Architectural Hypotheses (Recorded Only — NOT Implemented in P3.5)

The following four architectural hypotheses were surfaced during pre-P3.5 analysis and are intentionally **deferred** (zero `src/` modifications until P3.5 empirical evidence justifies any engine extension):

1. **Separated `retrieval for action` vs `retrieval for reflection`:** Distinct retrieval profiles keeping tentative observations out of routine action prompts while exposing full related context during reflection.
2. **Reflection-time visibility of historical `refuted` claims:** Surfacing previously refuted hypotheses during reflection (so agents do not reinvent disproven ideas) **without** returning them to actionable memory and **without** weakening ACL/privacy boundaries.
3. **Reproducible multi-episode provenance for generalized practices:** First-class linkage from a synthesized cross-episode practice back to the multiple independent source episodes in the `minimal` facade.
4. **Memory maturation of tentative hypotheses:** Deferred maturation workflow allowing an immature hypothesis to accumulate related independent observations, contradictions, or refinement before becoming a candidate practice (without automatic promotion by access count or repetition).

