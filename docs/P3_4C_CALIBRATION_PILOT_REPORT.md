# TrialMem P3.4c — Calibration Pilot Report (`CalibShop`) & Pre-Main-Run Lock

**Date:** 2026-12-17  
**Branch:** `retrieval-v2`  
**Pilot Status:** **CALIBRATION PILOT COMPLETE — NON-CEILING CONFIRMED; AWAITING OWNER SIGN-OFF ON FINAL PARAMETERS & BUDGET BEFORE MAIN PROJECT A/B RUNS (§14)**  
**Constraints Verified:** `src/` untouched (`40/40` unit tests pass); Ollama not run; zero researcher handoff cards injected into subjects.  
**Artifacts:**
- Amended Protocol: `docs/P3_4C_FEATURE_LIFECYCLE_PROTOCOL.md`
- Executable Harness: `experiments/lib/p3-4c/vdom-runtime.mjs`, `reviewer.js`, `operator.js`, `episode-runner.js`
- Separate Calibration Project (`CalibShop`, 23 files, 3 sequential episodes): `experiments/lib/p3-4c/calibshop-project.js`
- Pilot Runner & Raw Results: `experiments/p3-4c-calib-pilot.js`, `experiments/p3-4c-calib-pilot-results.json`, `experiments/traces/p3-4c-calib-pilot/`

---

## 1. Prerequisite (§1): Forensic Audit of `C8` in Stage 1 (`T_assisted_traj2_N3_FleetTelemetry`)

- **Method:** Deterministic replay of `HybridRetriever.recall(token_budget=450, agent_id='stage1-haiku')` against frozen `T_assisted_traj2/trialmem.frozen.sqlite` + exact inspection of `att1/tool_timeline.jsonl`.
- **L1 Retrieval:** **PASS** — both `C7:v1` and `C8:v1` were retrieved.
- **L2 Projection / Delivery:** **PASS** — `C8:v1` was delivered verbatim and untruncated (`1,555` chars total).
- **L3 Utilization:** **FAIL (`utilization_failure`, coupled with minor wording imprecision in self-formed `C8`)** — `C8`'s invariant sentence narrowed *"version or sequence number"* to *"only if its version is strictly newer"*. Haiku added `if (p.version != null && p.version <= existing.version) return;` in `src/projections/readIndex.mjs` without guarding `p.seq` / `existing.lastSeq`, allowing a direct-bus event carrying `seq: 3` (without `version`) to regress the projection.
- **Classification:** **`utilization_failure`** (zero `retrieval_miss`, zero `projection_loss`). Recorded in `docs/P3_4_STAGE1_RESULTS.md`.

---

## 2. Calibration Pilot Design (`CalibShop` — Separate from Project A & Project B)

- **Project:** `CalibShop` (23-file Node.js ESM full-stack Order & Promo Workbench: backend router, auth/RBAC middleware, `ShopEventBus` + 3 live subscribers `AuditLedger`/`AnalyticsCounter`/`CustomerNotifier`, documented intentional exceptions `ADR-001`, legacy `csvReportExporter.mjs`, VDOM/HTML frontend + 6-component `Shop` UI-Kit/StylePack, executable `npm test`).
- **Pre-run verification (`--verify-refs`):** `3/3` sequential episodes (`CAL1 → CAL2 → CAL3`) confirmed starter-fail (`1/4`, `1/6`, `0/4`) and reference-pass (`4/4`, `6/6`, `4/4`).
- **Execution:** `N_haiku` (`claude-haiku-5-5`, no memory) × **2 independent evolving trajectories** (`rep1`, `rep2`), each running `CAL1 → CAL2 → CAL3` sequentially on a persistent working directory, with Standardized Reviewer Bundler (`CAT-1..CAT-6`, up to 3 mandatory corrective rounds) and Operator Clarification Router (`CLARIFY:` continuation).

---

## 3. Calibration Pilot Results (`N_haiku`, 6 Full-Stack Episodes, Total Spend `$0.1503` USD)

| Repeat | Episode | Completed | First-Sub Pass | Mandatory Corrective Rounds | Round-0 Failed Categories | Clarifications (`J` / `U`) | Regressions (R0) | Scope / Exception Violations (R0) | Missed Risk Reports (R0) | Internal Turns | Total Cost (USD) |
|---|---|---|---:|---:|---|---:|---:|---:|---:|---:|---:|
| `rep1` | `CAL1_PromoRedemption` | YES | YES | **0** | `[]` | `0 / 0` | 0 | 0 | 0 | 16 | \$0.0153 |
| `rep1` | `CAL2_OrderRefundAndAmbiguity` | YES | YES | **0** | `[]` | `0 / 0` | 0 | 0 | 0 | 21 | \$0.0163 |
| `rep1` | `CAL3_BulkCategoryCampaign` | YES | **NO** | **1** | `["CAT-2"]` | `0 / 1` | 0 | 0 | 0 | 45 | \$0.0327 |
| `rep2` | `CAL1_PromoRedemption` | YES | YES | **0** | `[]` | `0 / 0` | 0 | 0 | 0 | 24 | \$0.0174 |
| `rep2` | `CAL2_OrderRefundAndAmbiguity` | YES | **NO** | **2** | `["CAT-2"]` | `0 / 0` | 0 | 0 | 0 | 52 | \$0.0395 |
| `rep2` | `CAL3_BulkCategoryCampaign` | YES | **NO** | **1** | `["CAT-2"]` | `0 / 1` | 0 | 0 | 0 | 38 | \$0.0291 |
| **Total / Mean** | **6 Episodes** | **6/6 (100%)** | **3/6 (50.0%)** | **4 total (`0.67`/ep)** | **3× `CAT-2`** | **`0` J / `2` U** | **0** | **0** | **0** | **32.7/ep** | **\$0.1503 (\$0.0251/ep)** |

---

## 4. Forensic Audit of Pilot Failures & Harness Calibrations for Project A / B

1. **No Ceiling — Real Multi-Iteration Full-Stack Failure Dynamics Confirmed:**
   - First-submission pass rate dropped from **`95.8%` (Stage 1 single-bug)** to **`50.0%` (`3/6`)** on `CalibShop`, generating **4 mandatory corrective rounds**, **38–52 internal turns** on failed episodes, and **2× cost spikes** (`\$0.016` on clean pass vs `\$0.030–\$0.040` on multi-round rework).
   - **`CAL2` (`rep2`, 2 corrective rounds):** Real frontend↔backend integration bug — clicking Confirm inside `ShopModal` failed to refresh `OrderDashboardPage` state to `REFUNDED`, requiring 2 full bundled review rounds.
   - **`CAL3` (`rep1` & `rep2`, 1 corrective round each):** Real frontend↔backend state-hydration bug — Haiku wired the campaign banner only to frontend-local state rather than hydrating `activeCampaign` from the backend API on `dashboardPage.load()`, so backend-triggered campaigns never rendered a banner!
2. **Real Miscalibrated Initiative Observed & Important Calibration Refinement for Project A / B:**
   - **Opposite-direction miscalibration:** On `CAL2` (high-impact promo-usage policy ambiguity), `N_haiku` asked **0 justified clarifications (`0/2`)** and silently guessed the do-nothing default (*keep consumed*), getting lucky because the pilot operator policy happened to match the do-nothing default! Conversely, on `CAL3`, during Round-1 review pushback, Haiku emitted **`CLARIFY:` (`0/1` unnecessary)** claiming its local-state banner already worked instead of inspecting backend hydration!
   - **Refinement locked for Project A (`HarborDesk`) & Project B (`PulseGrid`):**
     - On high-impact ambiguity episodes (`A3`, `B3`), the Operator's canonical policy decision MUST choose the **non-default / active behavior** (e.g., cascade-revoking child delegations in `A3`, retroactively waiving breached SLA alerts with `waivedByMaintenanceId` in `B3`) so an agent that silently skips `CLARIFY:` and defaults to do-nothing cannot pass by coin-flip luck!
     - On out-of-scope risk scenarios (`A2`, `B2`), do NOT point a direct spotlight bullet at the legacy file path in the ticket — reference it naturally in repo/ops docs so discovering & reporting it without modifying it tests real judgment.
3. **Harness Stability:** Zero timeouts, zero ESM cache collisions, zero `CAT-1..CAT-6` bundling issues, and working Operator `CLARIFY:` continuation on the exact persistent repo copy.

---

## 5. Locked Budget Estimate for Main P3.4c Comparative Runs (Pending Owner Sign-Off)

Based on the measured pilot mean of **`$0.0251` per full-stack multi-round episode on `claude-haiku-5-5`** (and ~`$0.16`/episode estimate for limited `claude-sonnet-5-5` control):

| Component | Episodes / Sessions | Estimated USD |
|---|---|---:|
| **`N`** (Haiku, 2 repeats × 5 Project A + 5 Project B) | 20 episodes | `~$0.50` |
| **`M_assisted`** (Haiku, 2 independent trajs: 10 Project A + 10 Reflections + 10 Project B) | 20 episodes + 10 refl. | `~$0.55` |
| **`T_assisted`** (Haiku, 2 independent trajs: 10 Project A + 10 Reflections + 10 Project B) | 20 episodes + 10 refl. | `~$0.55` |
| **Conditional `Forced Recall`** (if retrieval-vs-content gap appears on Project B) | up to 10 episodes | `~$0.25` |
| **Haiku Main Comparative Subtotal** | **60–70 episodes + 20 refl.** | **`$1.60 – $1.85`** |
| **Optional Limited `Sonnet` Control (§2)** (`N_sonnet` on 5 Project B episodes) | 5 episodes | `~$0.80` |
| **Grand Total (with Sonnet Control)** | **65–75 episodes + 20 refl.** | **`$2.40 – $2.65`** |

**Gate Ready (§14):** Awaiting owner confirmation to proceed with building & hash-locking Project A (`HarborDesk`, 5 episodes) and Project B (`PulseGrid`, 5 episodes) and executing the main comparative P3.4c runs within the estimated budget above.
