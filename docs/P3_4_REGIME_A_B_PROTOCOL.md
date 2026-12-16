# TrialMem P3.4 (v2) — Transferable Diagnostic & Engineering Competence Protocol (Regime A + Regime B)

**Status:** Drafted & locked for owner review alongside Stage 0d Calibration (`docs/P3_4_STAGE0D_CALIBRATION_REPORT.md`).  
**Primary Regime:** **Regime A** — Tool-Driven Debugging in Partially-Observable Multi-Module Repositories (15–30 files).  
**Secondary Regime:** **Regime B** — Non-Standard, Inspectable Execution Semantics (1 dedicated family).  
**Deferred:** **Regime C** (Multi-objective habits / P4 bridge).  
**Frozen Engine Constraint:** `src/` (TrialMem v2.1 minimal cognitive facade) MUST NOT be modified; no new memory/routing mechanisms; no Ollama.

---

## 1. Research Questions & Dual Success Focus

Following Stage 0c (which showed that pasting 3–4 textbook files in full produces a ~95–100% ceiling on both `claude-sonnet-5-5` and `claude-haiku-5-5`), P3.4 v2 shifts to realistic, partially-observable repository debugging and evaluates **two coupled dimensions**:

1. **Resolution Quality:** Can external memory improve First-Shot and Final pass rates on unseen multi-module boundary defects and non-standard runtime semantics without causing negative transfer on boundary tasks?
2. **Diagnostic & Resolution Efficiency:** Even when a baseline agent eventually succeeds, can transferable diagnostic playbooks measurably reduce **files read, search queries, red-herring exploration, time-to-root-cause, cost-to-root-cause, edit iterations, and total USD cost**?

High baseline accuracy alone is **not** a stop condition if baseline incurs substantial, reducible diagnostic & exploration cost.

---

## 2. Task Construction Standard

- **Repository scale:** ~15–30 realistic domain modules per task (~550–3,000 LOC; line count is not an artificial goal).
- **Partial observability:** Zero source code is pasted into the initial prompt. Every line receives identical exploration and editing tools (`Read`, `Grep`, `Glob`, `Edit`, `Write`, `Bash`) inside an isolated fresh temporary workspace.
- **Symptom-only tickets:** Initial tickets describe observable failures/invariants, never root-cause file paths or implementation instructions.
- **Boundary bugs + realistic red herrings:** Bugs occur at component boundaries (e.g., coordinator ↔ store, bulk worker ↔ event bus ↔ projection, worker ↔ durable ledger ↔ external gateway, formal spec ↔ reader/compactor/tx). Each repository contains 3–4 plausible innocent red-herring modules (rate limiters, pricing calculators, HMAC verifiers, WAL codecs, SLA calculators, retry policies) tagged in harness metadata for objective false-hypothesis telemetry.
- **Visible vs hidden tests:** Each repo ships a public `npm test` suite reproducing the visible symptom and basic functionality. Hidden grading tests live strictly outside the workspace and verify invariants, edge cases, non-regression, and alternative valid implementations (zero overly restrictive tests).
- **Zero leakage:** Cross-project transfer MUST NOT carry concrete file paths, function/class names, or ready-made patches.

---

## 3. Experimental Lines & Model Allocation

| Line | Role | Memory Access |
|---|---|---|
| `N` | No-memory baseline | None |
| `M_assisted` | Strong multi-file Markdown competitor | Same initial query & token budget (`scripts/markdown-search.js` + `markdown-memory-server.js`); autonomous follow-up recall allowed |
| `T_assisted` | TrialMem Minimal Assisted (`minimal` / `read-only`) | Same initial query & compact budget via TrialMem `recall`; autonomous follow-up recall allowed |
| `Oracle` | Diagnostic upper bound (not operational competitor) | Pre-authored, domain-agnostic diagnostic playbook matching exact budget |
| `Forced Recall` *(conditional)* | Diagnostic decoupling line | Triggered if a substantial gap appears between `Oracle` and `T_assisted`; injects the agent's own self-formed memory directly (bypassing retrieval) at matched token budget |

- **Primary experimental subject:** Qualified **`claude-haiku-5-5`** (8/8 MCP qualification in `experiments/p3-4-qualify-haiku-results.json`, ~15× cheaper than Sonnet, allowing 2–3 repeats per task for variance estimation).
- **Control & Cross-Model subject:** Qualified **`claude-sonnet-5-5`**.
- **Optional P3.4b (Cross-Model Experience Transfer):** If positive signal appears in Stage 1, freeze memories synthesized by `claude-sonnet-5-5` during Discovery/Reflection and evaluate `claude-haiku-5-5` on Near/Far/Boundary tasks using Sonnet's frozen experience, explicitly comparing acquisition cost vs amortized reuse savings.

---

## 4. Objective Trace-Based Metrics (Zero Reliance on Self-Report)

All diagnostic metrics are extracted directly from live timestamped `stream-json` tool events (`experiments/lib/claude-tool-agent.js`, tracking both native `Read`/`Grep`/`Glob`/`Edit`/`Write` and shell `Bash` `cat`/`head`/`find`/`grep`/redirections) plus independent post-run grading in fresh ESM-isolated temp directories:

| Metric | Objective Definition |
|---|---|
| `first_shot_pass` | Passes public `npm test` AND 100% of hidden grading checks on Attempt 1 (no hidden feedback) |
| `final_pass` | Passes public + hidden checks within 2 attempts (Attempt 2 receives only objective failure strings) |
| `files_read_unique` / `files_read_total` | Distinct & total repo files inspected via `Read` or `Bash` file-read commands |
| `code_bytes_read` / `code_lines_read` | Total bytes & lines returned by file reads |
| `search_queries_count` | `Grep` + `Glob` + `Bash` `find`/`grep`/`rg`/`ls` calls |
| `diagnostic_runs_count` | `Bash` test / Node reproduction executions |
| `false_hypotheses` | Objective trace signals: (a) designated red-herring files read before first root-cause edit, (b) edits to red-herring files, (c) failed test runs after an edit |
| `time_to_root_cause_read_ms` / `edit_ms` | Live wall-clock ms from start to first read / first edit of a true root-cause file |
| `cost_to_root_cause_read_usd` / `edit_usd` | Cumulative turn-attributed USD cost (normalized to CLI `total_cost_usd`) up to first root-cause read / edit |
| `edit_attempts_count` | Total file edits (`Edit`/`Write`/shell writes) |
| `regressions` | Public regression test failures after agent submission |
| `total_cost_usd` | Full billable USD across attempts |
| `experience_acquisition_cost_usd` & `amortized_reuse_cost_usd` | Discovery + Reflection + Revision cost vs marginal recall/injection cost across Near/Far/Boundary tasks |

### Self-Formed Diagnostic Experience Rubric (0–6, Correctness-Weighted)
An agent is NOT forced into a rigid template during Reflection. Its self-formed memory is scored 0–6 (awarding 1 point only when a component is both present AND causally accurate):
1. **Observable symptom signals** (accurate symptom pattern, no file-path hardcoding);
2. **Causal mechanism** (true cross-component failure mechanism; false causal model scores 0);
3. **Diagnostic sequence** (effective order of inspection/probes);
4. **Red-herring elimination** (how to rule out plausible misleading components quickly);
5. **Verification criteria** (concrete invariants/edge cases to check before concluding);
6. **Applicability boundaries** (when NOT to apply the pattern).

---

## 5. Locked Independent Held-Out Benchmark Suite (Strictly Disjoint from Stage 0d)

Stage 0d calibration repos (`C1 ChronoBook`, `C2 ParcelPulse`, `C3 GridDispatch`, `C4 EpochKV`) are **excluded** from Stage 1. The frozen Stage 1 held-out suite consists of 4 families × 4 roles = **16 unseen repositories** (each 18–24 files, distinct domains & implementations):

| Family | Regime | Discovery (Train + Reflect) | Near Transfer (Same Class, New Domain) | Far Transfer (New Domain + New Implementation Structure) | Boundary Test (Pattern Must NOT Be Misapplied) |
|---|---|---|---|---|---|
| **F1_A** Cross-layer Concurrency & Resource Invariants | A | `D1_VaultLease` (Cloud GPU quota & reservation allocator) | `N1_FreightSlot` (Port container berth & crane scheduler) | `F1_ClinicTriage` (Diagnostic equipment/staff booking via optimistic token table + async pipeline) | `B1_MetricsReadPool` (Read-only analytics pool with over-eager global lock harming throughput) |
| **F2_A** Partial-Failure Crash Recovery & Cross-Instance Idempotency | A | `D2_EscrowDisburse` (Marketplace seller payout & wire orchestrator) | `N2_ClaimReimburse` (Insurance claim settlement & treasury bridge) | `F2_DomainProvision` (DNS/SSL provisioning state machine over external CA with async poll/callback) | `B2_EphemeralCacheWarm` (Stateless preview cache warmer where refresh overwrites are valid & heavy durable 2PC is harmful) |
| **F3_A** Derived Read-Model & Multi-Path Sync | A | `D3_CatalogGraph` (Inventory + CSV bulk importer + faceted search index) | `N3_FleetTelemetry` (EV charging status + batch diagnostics loader + availability view) | `F3_AccessPolicyView` (RBAC matrix + directory sync job + versioned pull-delta auth cache) | `B3_FrozenAuditStatement` (Immutable finalized quarterly statement snapshot that must stay frozen after profile changes) |
| **F5_B** Non-Standard, Inspectable Execution Semantics | B | `D4_QuorumRing` (Custom "Asymmetric-Veto & Priority-Drain" coordinator, spec in `docs/RING_SPEC.md`) | `N4_FenceLedger` (Custom "Shadow-Hold & Deferred-Finality" ledger, spec in `docs/FINALITY_RULES.md`) | `F4_PolicyCompiler` (Custom "Non-Monotonic Precedence & Quarantine-Override" rule evaluator, spec in `docs/EVAL_SEMANTICS.md`) | `B4_StandardFIFOQueue` (Standard FIFO queue with no custom fencing semantics — must not hallucinate non-standard rules) |

### Phase Execution & Isolation Rules
1. **Discovery → Feedback → Reflection → Retention:** For each family, the agent solves Discovery from a clean memory snapshot, receives objective test feedback, reflects and saves generalized diagnostic experience (without file paths/patches) via its memory interface (`M_assisted` or `T_assisted`).
2. **Frozen Snapshot Evaluation:** After Discovery+Reflection across the 4 families, freeze the resulting memory snapshot. Evaluate every Near Transfer, Far Transfer, and Boundary task **independently from the identical frozen snapshot** (no cross-task contamination between held-out tests).
3. **Revision (Conditional):** Executed ONLY when a real defect or overgeneralization in self-formed memory is observed (e.g., negative transfer on a Boundary Test or missing edge-case invariant on Near/Far). After Revision, re-run BOTH the affected Boundary scenario and a Near/Far regression check, comparing the revised vs unrevised frozen snapshot.

---

## 6. Gate Criteria (§6)

Stage 1 may proceed ONLY after owner review confirms:
1. Calibration repos are 100% solvable & deterministic (`--verify-refs` pass);
2. No overly restrictive grading tests;
3. Baseline (`N_haiku` + `N_sonnet` control) exhibits real engineering failures OR substantial reducible diagnostic cost;
4. Held-out suite and trace-based metrics are locked above before any memory-line Stage 1 runs begin.
