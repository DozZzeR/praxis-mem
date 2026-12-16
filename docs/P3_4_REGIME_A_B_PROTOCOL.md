# TrialMem P3.4 (v2) — Transferable Diagnostic & Engineering Competence Protocol (Regime A + Regime B)

**Status:** **APPROVED & AMENDED (2026-12-17)** per owner sign-off (`TrialMem_P3_4_Stage1_and_workflow_handoff.md`).  
**Primary Regime:** **Regime A** — Tool-Driven Debugging in Partially-Observable Multi-Module Repositories (15–30 files).  
**Secondary Regime:** **Regime B** — Non-Standard, Inspectable Execution Semantics (1 dedicated family, verifying transfer of *how to inspect formal semantics & causal links*, not memorizing arbitrary rules from another system).  
**Deferred:** **Regime C** (deferred); **P3.4b** (cross-model transfer deferred until Stage 1 results & separate approval); **P3.4c** (Feature Lifecycle & Calibrated Initiative planned in `docs/ROADMAP.md`, protocol drafted after Stage 1).  
**Frozen Engine Constraint:** `src/` (TrialMem v2.1 minimal cognitive facade) MUST NOT be modified; no new memory/routing mechanisms; no Ollama; budget ceiling `$1.30–$1.80` USD (stop & notify owner if projected to exceed).

---

## 1. Research Questions & Primary vs Secondary Hierarchy (Amended 2026-12-17)

Following Stage 0d (`N_haiku` 8/12 Att-1, 12/12 Final, 4 genuine boundary failures on `C2`/`C3`), P3.4 Stage 1 enforces a strict metric hierarchy:

1. **PRIMARY — Resolution Quality & Mandatory Corrective Rounds:**
   - First-Shot Pass Rate (Attempt 1 passes public + hidden invariants with zero user/harness intervention);
   - Final Pass Rate (within 2 attempts);
   - **Mandatory corrective rounds** (number of required Attempt 1 → Attempt 2 feedback interventions);
   - Repeat errors of the same class, negative transfer on Boundary tasks, and invariant/contract compliance.
   - *Never equate internal model tool calls with human interventions!*
2. **SECONDARY — Diagnostic Proxies & Total Cost:**
   - Exploration & localization proxy metrics (`files_read`, `red_herring_files_read`, `time/cost_to_root_edit`) alongside confirmed erroneous edits, failed post-edit test probes, and full billable USD (acquisition + reuse).
   - Lower cost alone does NOT equal higher competence; reducing mandatory corrective rounds at preserved/improved quality is valuable even at equal token cost.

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

## 4. Objective Trace-Based Metrics & Proxy Distinction (Zero Reliance on Self-Report)

All diagnostic metrics are extracted directly from live timestamped `stream-json` tool events (`experiments/lib/claude-tool-agent.js`, tracking both native `Read`/`Grep`/`Glob`/`Edit`/`Write` and shell `Bash` `cat`/`head`/`find`/`grep`/redirections — any unparsed shell indirections are explicitly flagged as telemetry limitations) plus independent post-run grading in fresh ESM-isolated temp directories.

**Primary Metrics:**
| Metric | Objective Definition |
|---|---|
| `first_shot_pass` | Passes public `npm test` AND 100% of hidden grading checks on Attempt 1 (0 corrective rounds) |
| `final_pass` | Passes public + hidden checks within 2 attempts |
| `mandatory_corrective_rounds` | Count of required Att-1 → Att-2 feedback interventions (`0` if Att-1 passed, `1` if Att-2 needed) — distinct from internal tool turns! |
| `repeat_errors` / `negative_transfer` | Repeated failure of a previously encountered defect class / misapplying a learned pattern on a Boundary task |
| `regressions` | Public regression test failures after agent submission |
| `defects_resolved` | Count of hidden invariant checks transitioned from starter-fail to pass |

**Secondary Metrics & Explicitly Labeled Proxies:**
| Metric | Category | Objective Definition |
|---|---|---|
| `red_herring_edits_count` | **Confirmed error** | Edits made to innocent/red-herring modules |
| `failed_post_edit_test_runs` | **Confirmed failed probe** | Test executions that exited non-zero *after* an edit was applied |
| `files_read_unique` / `code_lines_read` | **Exploration proxy** | Distinct repo files & lines read (reading an innocent module is an exploration proxy, NOT proof of a false hypothesis!) |
| `red_herring_files_read` | **Exploration proxy** | Designated plausible-distractor files read before first root-cause edit (proxy only) |
| `time_to_root_cause_read_ms` / `edit_ms` | **Localization proxy** | Wall-clock ms to first read/edit of a root-cause file (proxy — reading/editing a file does not alone prove full root-cause localization) |
| `cost_to_root_cause_edit_usd` | **Cost proxy** | Turn-attributed USD up to first edit of a root-cause file |
| `search_queries_count` / `diagnostic_runs_count` | **Internal activity** | Search & test tool calls (NOT human interventions) |
| `total_cost_usd` / `experience_acquisition_cost_usd` | **Economics** | Billable USD across attempts, Discovery+Reflection acquisition vs held-out reuse |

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

### Phase Execution, Artifact Locking & Isolation Rules (Amended 2026-12-17)
1. **Pre-Run Artifact Lock Manifest:** After all 16 repositories (4 Discovery + 12 Held-Out) pass `--verify-refs` (`16/16` deterministic starter-fail / ref-pass, alternative valid solutions verified, zero hidden test leaks), compute and commit `experiments/p3-4-stage1-manifest.json` containing SHA-256 hashes of every repository, hidden suite, prompt template, budget/timeout limit, and grading rubric **before running any memory-line trials**.
2. **Independent Discovery Trajectories:** For each memory line (`M_assisted`, `T_assisted`), execute **2 independent learning trajectories** (`traj1`, `traj2`), each starting from a brand-new empty memory store, completing all 4 Discovery tasks sequentially (Attempt 1 → objective test feedback → Attempt 2 if needed → Reflection to save generalized diagnostic experience without file paths/function names/patches), and freezing the resulting snapshot. This prevents conclusions from depending on a single lucky Discovery run.
3. **Frozen Snapshot Evaluation (12 Held-Out Tasks):** Evaluate every Near Transfer, Far Transfer, and Boundary task (`12` tasks × `2` trajectories = `24` trials per memory line; `12` × `2` repeats = `24` trials for `N` and `Oracle`) independently from the **immutable frozen snapshot** (read-only memory access during held-out runs; zero cross-task learning between held-out tasks). Never inject researcher handoff notes (`wing: "trialmem_handoff"`) into any subject memory!
4. **Symmetric Assisted Delivery:** `M_assisted` and `T_assisted` receive the identical ticket text as initial query, matched compact token budget (`max_tokens=450`), and identical permission for optional autonomous follow-up recall. `Oracle` uses pre-authored domain-agnostic diagnostic principles containing ZERO target-repo names, paths, or spoilers.
5. **Conditional Forced Recall & Revision:**
   - `Forced Recall` runs if `Oracle` outperforms `T_assisted` (or `M_assisted`) on held-out tasks, injecting the agent's own self-formed memory directly (bypassing retrieval) at matched budget to decouple retrieval from content quality.
   - `Revision` triggers ONLY if a real defect or overgeneralization is observed in self-formed memory; post-revision evaluation MUST compare the **original vs revised** frozen snapshots on BOTH a **fresh/unseen boundary scenario** (not only the already-seen trigger) AND a **positive transfer regression task**.

---

## 6. Gate Criteria (§6)

Stage 1 may proceed ONLY after owner review confirms:
1. Calibration repos are 100% solvable & deterministic (`--verify-refs` pass);
2. No overly restrictive grading tests;
3. Baseline (`N_haiku` + `N_sonnet` control) exhibits real engineering failures OR substantial reducible diagnostic cost;
4. Held-out suite and trace-based metrics are locked above before any memory-line Stage 1 runs begin.
