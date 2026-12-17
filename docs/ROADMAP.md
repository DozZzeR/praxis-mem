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
| **P3.4c** Feature Lifecycle & Calibrated Initiative | **Done (`5482338`, `$1.4343` USD)** | Full-stack VDOM/UI-Kit (`UI_KIT_BRAND` anti-forgery) + CQRS/REST + EventBus + Operator Q&A continuation + Bundled Reviewer (≤3 rounds) on `claude-haiku-5-5` (`N`, `M_assisted`, `T_assisted` × 2 trajs, 60 episodes + 20 reflections). Honest result: on Project B (`PulseGrid`), `N` `10/10` (`0` corr, `$0.101`), `M_assisted` `10/10` (`$0.117`), `T_assisted` `9/10` (`$0.143`); Phase 1 `A1`/`A2` exposed a VDOM click-payload test artifact. **Forensic correction (`2ebeee9`, `docs/P3_4C_CAUSAL_AND_DECISION_AUDIT.md`):** `B3`'s 1-in-6 failure is explained by an underspecified `windowId` contract (unseeded `'WIN-5'`/`'WIN-9'`) plus an `operator.js` regex collision — `C6`/`C7` never entered `B3` context and 4×3 causal ablation passed `12/12` (`$0.1395`). However, provenance audit exposed real epistemic & Decision Memory gaps (`C6` unverified hypothesis, `contested` hidden in `recall`, compact stripping grounds; `D1–D5` probe: `M` `10/10` vs `T` `8/10` with `22` vs `11` MCP calls). |
| **P3.4d** Decision Memory & Epistemic Integrity | **Closed (`5ed8de3`, `5dca8a4`, `33095cb`, `d0941c1`)** | Intermediate TDD gate before P3.5 (`docs/P3_4D_DECISION_INTEGRITY_AUDIT.md`, `docs/P3_4D_DECISION_INTEGRITY_PROTOCOL.md`, `docs/P3_4D_DECISION_INTEGRITY_RESULTS.md`). Targeted fixes (`minimal` 1,761B, `read-only` 590B, **49/49 tests**): non-actionable `contested` warnings, authorized `not_applicable` notices (0 private leaks), `agent_hypothesis`/`agent_report` vs host-only `verified_check`/`owner_review`, `decision` kind + FTS-indexed `authority`/`alternatives`/`premise`, calibrated ranking, and audited revision lineage (`carry_evidence` blocks inheritance of `owner_review` & `verified_check`, `owner_review_not_transferable` guard, `DM0-T10`). **DM1 (`D1–D5`, `$0.0258`):** `T` `8/10 → 10/10`. **DM2 (`H1–H10`, 84 sessions, `$0.0661`):** `N` `16/22` act / `11/22` gov (`6` silent guesses, `$0.0131`); `M` `20/22` (`13/22` 0-MCP, `8` eval MCP, `$0.0237`); `T` `22/22` act+gov (`0` silent guesses, `0` ACL leaks, `17/22` 0-MCP, `6` eval MCP, `$0.0215`). **Targeted `H10` closure check (`d0941c1`, `$0.0058`):** `2/2` strict pass (`anti_spoof_ok=true`, `hist_v2_intact=true`, `0` eval MCP). Accepted boundaries: durable memory beat `N` and TrialMem reached parity with strong Markdown at lower overhead, but small-sample caveats apply (`H4` `gzip` fallback conservative) and cumulative engineering competence remains unproven. |
| **P3.5** Acquired Engineering Preferences & Habits | **Stage 0 Done (`$0.0666`); Stage 1 Pending Owner Approval** | **Stage 0 Calibration (`claude-haiku-5-5`, `N`-only, `17` episodes, `$0.0666` / `$0.60` cap, `docs/P3_5_STAGE0_CALIBRATION_REPORT.md`):** `10/10` zero-LLM alternative-architecture audit (`capability`/`inline_roles`, `modular`/`compact` both accepted), `TRIALMEM_EPISODE_SOURCE` stability verified (`1` root same-episode / `2` roots independent), pre-feedback Round-0 initial state captured cleanly. Honest measurability verdict (Gate 0.1–0.3): `H1` capability-centralized saturated on `N` (`2/2`, `0` corr); **`H2` highly measurable** (`N` chose `compact_single_module` **`3/3` with `0%` variance** on `AlertEvaluator` + `2/2` convergence on `H2-Conv` `StreamLogFilter`); **`H3` measurable** paired with `H2-α` (`2/2` single-file restraint on `CsvNormalizerCli`); `H4` documented rules (`H4_1`) saturated `2/2`, while `H4_2` caught a `round0_clarify1` harness context-drop bug AND genuine `2/2` unsolicited out-of-scope `settleEntry` edits. **Final Stage 1 proposal (`docs/P3_5_ACQUIRED_ENGINEERING_PREFERENCES_PROTOCOL.md` §6–§7):** Option A (`$1.50` cap: unified `H1/H2` modular-vs-compact shift + `Swapped Memory` + `H2-Conv` + `H3` + `H4-Implicit` with equal selective reflection for `M` and `T`) or Option B (`$1.00` cap: `H1/H2/H3` only, moving `H4` directly to real-codebase field experiment). Four future architectural hypotheses (action vs reflection retrieval, reflection-time `refuted` visibility, multi-episode provenance, hypothesis maturation) recorded in §7 — **NOT implemented**. Engine `src/` frozen (`49/49` tests). **Stage 1 NOT started pending approval.** |
| **P4** Adaptive Personality & Acquired Habits | **Planned** | Stable yet revisable acquired habits, functional character, and cross-model continuity. |
| **P5** Cognitive Maintenance | **Planned** | Optional curator, consolidation, contradiction detection, and experience distillation — only if experimentally justified. |

---

## Standing Engineering Guardrails
- Keep `src/` modifications strictly targeted, test-driven (DM0), and justified by measurable defects; do not bloat MCP tool schemas (`minimal` 4 tools `< 2200B`, `read-only` 2 tools `< 1000B`) or add external DBs/embeddings/curator/Working Memory without experimental necessity.
- Do **not** run Ollama or re-open local small-model adapters until core architecture value is established.
- Do **not** modify `D:\Data\project\passw_share\repo`.
- Do **not** leak research handoff reflections (`wing: "trialmem_handoff"`) into any experimental subject's memory.
- Negative results are first-class research outcomes; never tune tasks or rubrics after observing memory-line results.
- Local Git commits only (no `git push`).
