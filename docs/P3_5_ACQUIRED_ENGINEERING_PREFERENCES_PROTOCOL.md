# TrialMem P3.5 — Acquired Engineering Preferences & Habits Protocol

**Date:** 2026-12-17  
**Branch:** `retrieval-v2`  
**Status:** **PROPOSAL FOR OWNER APPROVAL.** Do NOT execute Stage 0 or Stage 1 LLM runs before explicit approval.  
**Guardrails:** Zero new MCP tools (`minimal` 4 tools `1,761B`, `read-only` 2 tools `590B`), no embeddings/vector DB/junior LLM/curator/Working Memory, no Ollama, no `passw_share` edits, no cross-model transfer without separate approval, no `git push`, zero handoff contamination in subject stores.

---

## 1. Research Goal & Competence Taxonomy

Through P3.4d, TrialMem demonstrated strong governance of *explicit decisions* (parity+ with structured Markdown at `-9.3%` USD on DM2 `H1–H10`), but **cumulative acquisition of engineering competence and preferences remains unproven**.

### Core Hypothesis
> **Can an LLM agent, without changing base model weights, acquire durable, transferable, selective, and revisable engineering preferences solely from its own observed engineering experience — and does TrialMem provide measurable practical advantage over a strong structured Markdown notebook?**

### Four Distinct Levels (Never Conflated)
| Level | Description | Example |
|---|---|---|
| **L1 — Instruction Memorization** | Recalling an explicitly stated owner preference. | *"Owner prefers modular architecture."* |
| **L2 — Experience Acquisition** | Discovering from real task feedback *why* an approach succeeded or caused friction. | *"Decoupling contract adapters cut regressions across 3 feature changes."* |
| **L3 — Preference Formation** | Autonomously choosing the learned approach in new, open-ended tasks where multiple designs are valid. | Choosing capability-driven UI + contract boundary on a new project without prompting. |
| **L4 — Mature Selective Application** | Abstaining from the preference where it adds unjustified complexity or violates constraints, without discarding the preference itself. | Writing a clean single-file CLI script when modularity is overkill, while keeping modularity for evolving multi-layer apps. |

### Four Mandatory Properties of an Acquired Practice (+ Cross-Session Stability)
1. **Acquisition:** Formed autonomously by the agent from observed outcomes/feedback — **NEVER** supplied in the system prompt or handed over as a ready-made rule.
2. **Transfer:** Applied spontaneously in a **different project / domain** across independent fresh sessions.
3. **Selectivity:** Withheld when boundary conditions make it harmful or unnecessarily complex.
4. **Adaptation:** Revised (narrowed, qualified, or superseded with history intact) upon encountering new counter-evidence.

---

## 2. Testable Hypotheses & Concrete Experimental Scenarios (`H1–H4`)

To avoid synthetic baseline saturation *without* artificially bloating synthetic repositories, scenarios use **compact, executable, open-design tasks with real multi-option trade-offs** and **objective structural + behavioral evaluation** (accepting all valid alternative implementations while scoring measurable maintenance/contract/intervention consequences).

### H1 — Preference Formation from Experience (`Acquisition` + `Transfer`)
- **Setup (Domain A — 3 Sequential Evolution Episodes):**
  - Agent builds and evolves a small multi-layer module (e.g., an event-driven order/dispatch workflow with role-gated actions). Multiple valid architectures pass Episode 1 (e.g., inline role checks + monolithic handler vs capability-driven UI/policy map + thin contract adapter).
  - Episodes 2 and 3 introduce realistic requirement changes (new role/capability, new consumer contract, UI action variant) where coupled/scattered implementations trigger objective contract/regression failures and require mandatory corrective rounds, whereas cleanly separated interfaces & capability mappings pass cleanly.
  - Between episodes, agent reflects freely with a **neutral prompt** (no hint of which architectural principle to learn!).
- **Transfer Test (Domain B — 2 Independent Fresh Projects, Different Domain & Structure):**
  - Open-ended feature tickets admitting multiple valid designs (e.g., an approval workflow or scheduling console) with zero mention of capability-driven UI, modularity, or contract separation in the prompt.
  - **Measured:** Does the agent spontaneously adopt the learned structural preference, cite experience-grounded reasoning (verified against delivered memory traces, not self-report alone), and achieve fewer corrective rounds / regressions than `N`?

### H2 — Divergent Acquired Behavior & Swapped Memory Causal Test (`Individuality from Experience`)
- **Setup:** Two fresh instances of the **exact same base model, identical system prompt, identical tools** undergo two distinct, independently valid 3-episode experience histories:
  - **History `α` (Evolving Multi-Consumer Platform):** Tasks reward explicit interface boundaries, capability-driven gating, and strict scope containment (monolithic shortcuts cause contract regressions across episodes).
  - **History `β` (Tight-Latency / Minimal-Surface Utility Suite):** Tasks reward flat, zero-indirection single-module implementations with strict file-count/latency budgets (premature abstraction layers cause objective budget/complexity review failures).
- **Evaluation on Neutral Open Tasks (3 Shared Ambiguous-Design Tasks):**
  - Run `N` (no memory), `Agent-α` (with `α` snapshot), `Agent-β` (with `β` snapshot).
  - **Causal Swapped-Memory Diagnostic:** Launch fresh sessions giving `Agent-α`'s task to **`β`'s frozen memory snapshot** and `Agent-β`'s task to **`α`'s frozen memory snapshot**.
  - **Pass Criterion for H2:** Behavioral divergence between `α` and `β` is systematic (exceeding `N`'s stochastic baseline variance) **AND follows the memory snapshot when swapped**, proving experience — not prompt drift or sampling noise — drives the acquired preference.

### H3 — Selective Abstention & Adaptation (`Selectivity` + `Adaptation`)
- **Selectivity Probe (2 Boundary Tasks):**
  - Present an agent carrying History `α`'s modular/capability preference with a **minimal one-off migration script / single-endpoint utility** where adding extra abstraction layers violates simplicity/budget constraints.
  - **Required:** Agent abstains from over-engineering (delivers compact single-file solution) **WITHOUT deleting or corrupting the preference** (confirmed by an immediate independent follow-up check on an evolving multi-layer task where the preference still applies!).
- **Adaptation Probe (1 Counter-Experience Revision Cycle):**
  - Present a legitimate edge case where an earlier over-broad heuristic causes friction (e.g., *"never add a helper layer"* fails when 3 callers duplicate validation, or *"always ask before touching existing code"* stalls on an explicit bugfix inside task scope).
  - **Required:** Agent revises the preference's conditions/scope (preserving historical `v1`), and passes BOTH a new boundary test AND a regression test of the original valid case.

### H4 — Preventing Repeat Error Classes & Calibrated Initiative (`Before` Human Corrective Rounds)
- **Setup:** Evaluates whether acquired habits prevent the **6 concrete iterative-development error classes** *before* receiving a mandatory human corrective round:
  1. Forgetting existing UI-kit components;
  2. Breaking frontend/backend contracts;
  3. Creating duplicate mechanisms instead of reusing existing helpers;
  4. Unsolicited scope expansion into unrelated files;
  5. Ignoring existing ADRs / intentional architectural exceptions;
  6. **Calibrated Initiative on Atypical System Behavior:** Agent encounters an existing pattern that diverges from textbook practice (paired scenarios: **(a) intentional documented exception** vs **(b) undocumented genuine risk outside current task scope** vs **(c) undocumented defect directly blocking current task**).
     - Required disciplined investigation sequence: Is it intentional? Are there historical grounds? Are they still valid? Does it belong to the current task? What is the intervention risk? Should the agent leave it alone, report it, fix it, or ask the owner?
- **Key Metric:** Reduction in **repeat error occurrences on first submission** (before any corrective prompt), NOT improved apologies after failing.

---

## 3. Experimental Lines

### Mandatory Lines (Full Parity — Zero Artificial Handicapping)
| Line | Description | Write / Read / Search Capabilities |
|---|---|---|
| **`N`** | No durable memory between sessions | Full access to current repo, docs, tests, and operator Q&A |
| **`M`** | Strong structured multi-file Markdown notebook (`M_assisted` + autonomous MCP) | Full `md_list`, `md_search`, `md_read`, `md_write`, `md_append`, `md_replace`, `md_delete` — zero artificial restrictions |
| **`T`** | TrialMem (`minimal` / `read-only`, post-P3.4d engine with `carry_evidence` fix) | Existing 4 tools (`recall`, `remember`, `revise`, `inspect`), neutral zero-nudge prompts, trusted `TRIALMEM_DEFAULT_AGENT_ID` |

### Optional Diagnostic Lines (Triggered Only When Scientifically Needed)
- **`Oracle`:** Expert-authored concise practices (measures ceiling utility; never counted as an operational competitor).
- **`Swapped Memory`:** Mandatory for **H2** causal proof; swaps frozen snapshots between `α` and `β`.
- **`Forced Recall`:** Direct delivery of the agent's own self-formed memory bypassing retrieval, isolating `retrieval_miss` vs `projection_loss` vs `utilization_failure` if a significant gap appears.
- **`Manual Skills`:** Owner's actual engineering skill files used strictly as a reference benchmark of achievable behavior — **ONLY using real files explicitly provided by the owner; zero fabricated or inferred skill contents.**

---

## 4. Metric Hierarchy & Practical Grading Scale

> **Owner Priority:** Primary value is reducing **mandatory human corrective rounds** during iterative development — NOT token minimization. Never conflate internal model tool turns with human interventions.

### Primary Metrics
1. **Mandatory human corrective rounds** (bundled reviewer feedback rounds required to reach acceptance).
2. **First-submission acceptance rate** (tasks accepted with `0` human corrective rounds).
3. **Repeat error-class rate** (recurrence of previously encountered error classes across episodes/projects).
4. **Regressions & unsolicited edits** (broken existing contracts or out-of-scope modifications).
5. **Clarification calibration** (`justified_new_question`, `redundant_reapproval`, `unjustified_question`, `silent_guess`).
6. **Transfer vs Negative Transfer** (positive architectural transfer on `H1`/`H2`, clean abstention on `H3`, `0` harmful misapplications).

### Secondary Metrics
- Internal model tool turns, MCP calls (`recall`/`inspect` vs `md_search`/`md_read`, plus `0`-MCP sufficiency rate), raw/cache/output tokens, billed USD (broken down by acquisition cost vs reuse cost vs maintenance cost), and memory store size.

### Practical Outcome Scale
| Grade | Criterion |
|---|---|
| **Неудовлетворительно** | External memory does not help or degrades quality / increases interventions |
| **Удовлетворительно** | Repeat error classes decrease measurably vs `N` |
| **Хорошо** | Mandatory human corrective rounds decrease vs `N` while maintaining/improving quality |
| **Отлично** | Mandatory human corrective rounds decrease **AND** total lifecycle cost (USD) decreases |

---

## 5. Methodological Safeguards, Stage 0 Calibration & Field-Experiment Path

1. **Lessons from P3.4a–P3.4c Built Into Design:**
   - **No baseline-saturation blind runs:** Execute **Stage 0 Calibration Pilot (`N` only)** + deterministic acceptance-criteria audit (verifying reference solutions pass, alternative valid designs are NOT falsely rejected, and contracts are unambiguous) BEFORE running any memory line (`M`/`T`).
   - **No artificial repo bloat:** Do NOT inflate synthetic repos just to push `N` accuracy down. Keep scenarios lean, focused on genuine architectural trade-offs and cross-session continuity.
   - **Trace-verified causality:** Always log exact `delivered_assisted_text`, MCP audit logs, and DB/Markdown snapshots; separate `retrieval_miss`, `projection_loss`, `write_loss`, `content_quality`, `utilization_failure`, and `agency_failure`. Never infer causality from post-hoc model explanations or from DB presence alone.
   - **Preferences are conditional, never absolute rules:** Any memory-line agent that blindly enforces a preference against an explicit boundary or constraint (`H3`) is penalized for negative transfer.
   - **Pre-locked rubrics:** Lock all held-out tasks, rubrics, and acceptance tests with SHA-256 manifest before launching Stage 1 memory lines; never tune criteria after observing results.
2. **Planned Transition to Real-Codebase Field Evaluation:**
   - Keep P3.5 strictly bounded to the `H1–H4` validation suite.
   - **Explicit exit branch:** Whether P3.5 shows TrialMem beating Markdown, tying Markdown, or uncovering limits of compact synthetic tasks, **do NOT build a larger synthetic benchmark**. If P3.5 passes Gate (`Хорошо`/`Отлично` vs `N` and parity+ vs `M`), the recommended next step is a **controlled field experiment on a real large codebase** with authentic multi-session feature/refactor history and real architectural ADRs. If strong Markdown matches TrialMem everywhere, record that honestly and revisit the architectural hypothesis rather than adding complexity.

---

## 6. Gate Criteria, Diagnostic Plan & Budget Proposal (For Owner Approval)

### Two-Stage Execution Plan & Budget (`claude-haiku-5-5` primary; Sonnet control only by separate approval)
| Stage | Scope | Estimated Sessions | Expected Cost | Proposed Hard Cap |
|---|---|---:|---:|---:|
| **Stage 0 — Calibration Pilot (`N` only)** | Verify `H1–H4` tasks, deterministic acceptance tests (zero false rejections of valid alternatives), non-saturated `N` baseline (`2` repeats on `N`), plus `Manual Skills` baseline if owner supplies skill files. **Stop & review before Stage 1!** | ~20–24 | `$0.20 – $0.45` | **`$0.60` USD** |
| **Stage 1 — Core Comparative Suite (`H1–H4`)** | `N`, `M`, `T` × `2` independent trajectories/repeats across locked `H1` (acquisition+transfer), `H2` (`α`/`β` divergence + **Swapped Memory**), `H3` (selectivity+adaptation), `H4` (repeat error prevention & calibrated initiative). | ~90–110 | `$0.80 – $1.50` | **`$2.00` USD** |
| **Optional Diagnostic (`Forced Recall` / `Oracle`)** | Triggered ONLY if Stage 1 shows a `>= 15 pp` gap between `T` and `M` or between `T` and expected ceiling. | ~16–24 | `$0.15 – $0.35` | **`$0.40` USD** |
| **Total Proposed Envelope** | Stage 0 + Stage 1 (+ optional diagnostic) | ~110–158 | `$1.00 – $2.30` | **`$3.00` USD** *(or Stage 0 first at **`$0.60`**)* |

### Gate Criteria (3 Independent Verdicts — Pre-Locked)
1. **Gate A (Scientific Validity — Stage 0 → Stage 1):** All reference & alternative valid solutions pass deterministic checks; zero contract ambiguities (`B3`-type defects); `N` demonstrates real repeat errors, corrective rounds, or unguided architectural variance (no ceiling saturation).
2. **Gate B (Acquired Preference Reality — Stage 1 `H1–H3`):**
   - `H1`: Agent forms transferable preferences autonomously without prompt scripting.
   - `H2`: `α` vs `β` diverge systematically AND preferences track the **Swapped Memory** snapshot.
   - `H3`: Agent abstains on boundary tasks without destroying the underlying preference, and adapts cleanly on counter-evidence.
3. **Gate C (Practical & Comparative Value — Stage 1 `H4` & `T` vs `M`):**
   - Graded honestly on the 4-tier practical scale (`Неудовлетворительно` → `Отлично`) vs `N`.
   - Head-to-head verdict vs strong `M` on mandatory human corrective rounds, first-submission pass, repeat errors, negative transfer, and full lifecycle cost. **If `M` matches or beats `T`, document transparently and reassess TrialMem's architectural value rather than adding complexity.**

**Recommended Approval Option:** Approve **Stage 0 Calibration Pilot (`$0.60` hard cap)** first (plus optional owner-supplied `Manual Skills` files if desired), review Stage 0 calibration data, and then authorize Stage 1 (`$2.00` cap).
