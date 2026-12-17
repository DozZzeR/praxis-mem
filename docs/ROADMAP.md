# TrialMem Research & Engineering Roadmap

**Updated:** 2026-12-17  
**Branch:** `retrieval-v2`  
**Core Mission:** Measure whether structured external memory (TrialMem) enables genuine cumulative development of engineering competence, judgment, and continuity without modifying base model weights — judged honestly against a strong editable/searchable Markdown notebook (`M`).

> **Owner Priority Clarification (2026-12-17):** On multi-iteration software engineering tasks, the primary practical value of TrialMem is reducing **mandatory human corrective rounds** (repeated user prompts to fix missed conventions, broken events, violated contracts, or regressions) while maintaining or improving solution quality. Even equal token/USD cost with fewer required human corrections is a meaningful success; lower total lifecycle USD is the "excellent" tier. Never conflate internal model tool calls with human interventions.

---

## Completed Milestones

| Stage | Status | Summary & Key Artifact |
|---|---|---|
| **P0** Epistemic Memory | Done | Append-only claims, evidence, revisions, lifecycle transitions, SQLite store (`src/`). |
| **P1.0–P1.5** Scoped Retrieval & Compact Projection | Done | Hierarchical scopes, Scoped Lite + global fallback, hard applicability/security filters, compact projection (`docs/P1_RESULTS.md`). |
| **P1.6–P1.7** Harness Audit, Canary, MCP Agency & Experience Quality | Done | Trace infrastructure, canary delivery verified, Qwen 7B native tool limits documented, causal intervention (`docs/P1_6_HARNESS_AUDIT.md`, `docs/P1_7_EXPERIENCE_QUALITY_AND_ROADMAP.md`). |
| **P1.8** Strong-Model Qualification & Memory Modes | Done | `claude-sonnet-5-5` 24/24 MCP qualification; 7-mode comparison vs Markdown (`docs/P1_8_AGENT_CAPABILITY.md`, `docs/P1_8_MEMORY_MODES.md`). |
| **P2** Working Memory | **Deferred (ADR)** | Deferred until measured need appears (`docs/P2_WORKING_MEMORY_ADR.md`). |
| **P3.0** Initial Cumulative Pilot | Done (Baseline) | Historical baseline: Markdown `5/5` beat old 12-tool TrialMem `3/5` (`docs/P3_PILOT_RESULTS.md`). |
| **P3.1** Radical Simplification | Done (`4b9cc8f`) | Trusted server identity (`src/identity.js`), 4-tool cognitive facade (`src/cognitive.js`), static profiles (`minimal`/`read-only`/`full`/`admin`), 5.4× schema tax reduction (`docs/P3_1_RESULTS.md`). Engine `src/` frozen at `40/40` tests. |
| **P3.2** Replay & Independent Validation | Done (`fb4b6b2`) | Causal ablation on VortexPay + independent HelixLedger: `T2`/`T3` matched `5/5` transfer and beat Markdown by -7.4%..-24.2% USD (`docs/P3_2_REPLAY_RESULTS.md`). |
| **P3.3** Scaling (`S1=20 ⊂ S2=80 ⊂ S3=300`) + Noisy Cumulative | Done (`57e3ba1`) | Zero-LLM `Scoped Lite` 0.955 vs `Flat` 0.864, 0 leaks; 12/12 parity with -31%..-52% memory tokens & -11%..-24% cost; noisy cumulative -22% USD (`docs/P3_3_SCALING_RESULTS.md`). |
| **P3.4 Stage 0a–0d** Competence Calibration & Haiku Qualification | Done (`e4d0920`) | `claude-haiku-5-5` 8/8 MCP qualification (`$0.0026`); Stage 0d tool-driven Regime A+B calibration passed Gate (`N_haiku` 8/12 Att-1, 12/12 Final, 4 real boundary defects, ~60% repo read; `N_sonnet` 4/4 control; `docs/P3_4_STAGE0D_CALIBRATION_REPORT.md`). |

---

## Active & Planned Stages

| Stage | Status | Scope & Gate |
|---|---|---|
| **P3.4 Stage 1** Transferable Diagnostic & Engineering Competence (Regime A + Regime B) | **Done (`3d3781a`)** | 16 hash-locked repos (`ee77151`, `4 Discovery + 12 Held-Out`) on `claude-haiku-5-5` (2 independent trajectories/line, 128 sessions, `$0.5806` USD). Saturated null vs `N` (`N` 23/24, `Oracle` 24/24, `M_assisted` 23/24, `T_assisted` 23/24 Att-1 / 24/24 Final, -10.5% held-out cost vs `M`, 0/8 negative transfer, 5.5–5.8/6 self-formed memory quality). Forensic audit of `T_assisted_traj2_N3` classified miss as `utilization_failure` (C8 delivered verbatim; zero `retrieval_miss`/`projection_loss`). (`docs/P3_4_STAGE1_RESULTS.md`). |
| **P3.4b** Cross-Model Experience Transfer (`Sonnet → Haiku`) | **Deferred** | Deferred pending P3.4c results. |
| **P3.4c** Feature Lifecycle & Calibrated Initiative | **Done (`HarborDesk` + `PulseGrid`, `$1.4343` USD)** | Full-stack VDOM/UI-Kit (`UI_KIT_BRAND` anti-forgery) + CQRS/REST + EventBus + Operator Q&A continuation + Bundled Reviewer (≤3 rounds) on `claude-haiku-5-5` (`N`, `M_assisted`, `T_assisted` × 2 trajs, 60 episodes + 20 reflections). Honest result: on uncontaminated Project B (`PulseGrid`), `N` already hit `10/10` (`0` corrective rounds, `2/2` calibrated clarifications, `$0.101`), `M_assisted` `10/10` (`$0.117`), `T_assisted` `9/10` (`$0.143`); Phase 1 `A1`/`A2` exposed a VDOM click-payload test artifact plus meta-habit defensive `CLARIFY:` negative transfer (`docs/P3_4C_MAIN_RESULTS.md`). Confirms compact synthetic repos with in-repo docs saturate even Haiku — motivates P3.5 (implicit/undocumented preferences & trade-offs) or real large-repo field evaluation. |
| **P3.5** Engineering Trade-offs & Preference Formation | **Planned** | Choice among multiple valid engineering solutions and formation/persistence of coherent architectural preferences & style across sessions. |
| **P4** Adaptive Personality & Acquired Habits | **Planned** | Stable yet revisable acquired habits, functional character, and cross-model continuity. |
| **P5** Cognitive Maintenance | **Planned** | Optional curator, consolidation, contradiction detection, and experience distillation — only if experimentally justified. |

---

## Standing Engineering Guardrails
- Do **not** modify TrialMem core engine (`src/`) during P3.4 evaluation.
- Do **not** run Ollama or re-open local small-model adapters until core architecture value is established.
- Do **not** modify `D:\Data\project\passw_share\repo`.
- Do **not** leak research handoff reflections (`wing: "trialmem_handoff"`) into any experimental subject's memory.
- Negative results are first-class research outcomes; never tune tasks or rubrics after observing memory-line results.
