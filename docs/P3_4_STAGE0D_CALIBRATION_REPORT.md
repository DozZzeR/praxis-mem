# TrialMem P3.4 — Stage 0d Tool-Driven Calibration Report & Gate Verdict (Regime A + Regime B)

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Gate Verdict (§6):** **PASSED — READY FOR OWNER APPROVAL TO LAUNCH STAGE 1**  
**Constraints Verified:** `src/` untouched (`40/40` unit tests pass); no new memory/routing mechanisms; Ollama not run.  
**Artifacts:**
- Updated Protocol: `docs/P3_4_REGIME_A_B_PROTOCOL.md`
- Tool-Driven Agent & Trace Telemetry Runner: `experiments/lib/claude-tool-agent.js`
- Calibration Harness & Repos (`C1–C4`): `experiments/p3-4-stage0d-calibration.js`, `experiments/lib/stage0d/repo-c1-chronobook.js` .. `repo-c4-epochkv.js`
- Raw Results & Traces: `experiments/p3-4-stage0d-results.json`, `experiments/traces/p3-4-stage0d/`

---

## 1. Calibration Repositories & Deterministic Verification (`--verify-refs`)

Four partially-observable multi-module Node.js repositories (19–22 files each, strictly disjoint from the Stage 1 held-out suite) passed `--verify-refs` (`4/4` starter fail public+hidden, `4/4` reference pass 100% public+hidden):

| Repo ID | Regime | Family | Files | Lines | Root-Cause Modules | Tagged Red Herrings (Innocent) |
|---|---|---|---:|---:|---|---|
| `C1_RegimeA_ChronoBook` | A | `F1` Concurrency | 22 | 825 | `allocationCoordinator.mjs`, `inventoryStore.mjs` | `rateLimiter.mjs`, `pricingEngine.mjs`, `seatCache.mjs`, `idempotencyGuard.mjs` |
| `C2_RegimeA_ParcelPulse` | A | `F3` Derived State | 22 | 707 | `ediBatchIngestor.mjs`, `shipmentIndex.mjs`, `shipmentService.mjs` | `analyticsController.mjs`, `webhookVerifier.mjs`, `slaCalculator.mjs`, `retryQueue.mjs` |
| `C3_RegimeA_GridDispatch` | A | `F2` Crash Recovery | 19 | 547 | `settlementWorker.mjs`, `durableLedger.mjs`, `fingerprint.mjs` | `retryPolicy.mjs`, `auditMetrics.mjs`, `invoiceValidator.mjs`, `connectionPool.mjs` |
| `C4_RegimeB_EpochKV` | B | `F5_B` Custom Semantics | 19 | 591 | `docs/EPOCH_SEMANTICS.md`, `snapshotReader.mjs`, `compactor.mjs`, `crossCohortTx.mjs` | `walEncoder.mjs`, `leaseManager.mjs`, `queryRouter.mjs` |

---

## 2. Stage 0d Baseline Results (`N_haiku` × 3 Repeats vs `N_sonnet` × 1 Control)

Total Stage 0d calibration cost across all 16 clean runs: **`$0.3418` USD** (`claude-haiku-5-5` CLI `2.1.322`, `claude-sonnet-5-5` CLI `2.1.322`, `--effort low`, zero code pasted in prompt, identical `Read`/`Grep`/`Glob`/`Edit`/`Write`/`Bash` tools).

### Aggregate Summary
| Model (`N` Baseline) | Runs | First-Shot Pass | Final Pass | Regressions | Mean Turns (Att-1) | Mean Unique Files Read | Mean Lines Read | Mean Searches | Mean Red Herrings Read | Mean Time to Root Edit | Mean Cost to Root Edit | Mean Total Cost (USD) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`N_haiku`** (`claude-haiku-5-5`) | 12 (3×4) | **8 / 12 (66.7%)** | 12 / 12 (100%) | 0 | `9.67 ± 1.60` | **`12.25 ± 1.96`** (~60% of repo) | `525` | `1.33` | **`1.92`** | `29.1s` | `$0.0040` | **`$0.0083 ± $0.0023`** |
| **`N_sonnet`** (`claude-sonnet-5-5`) | 4 (1×4) | **4 / 4 (100%)** | 4 / 4 (100%) | 0 | `6.00 ± 1.22` | `4.00 ± 2.24`* | `254`* | `2.75` | `0.50` | `16.5s` | `$0.0435` | **`$0.0607 ± $0.0077`** |

*\*Note: On `C4`, Sonnet ran `cd src; cat services/...` omitting the `src/` prefix, so its actual file reads on `C4` were ~8 files rather than 1; the `Bash` subpath parser in `claude-tool-agent.js` has been tightened to match both `src/...` and `services/...` cleanly for Stage 1.*

### Per-Task Breakdown (`N_haiku` 3-Repeat Variance + `N_sonnet` Control)
| Task | Model | First-Shot | Final | Turns (Att-1) | Unique Files Read | Lines Read | Red Herrings Read | Time to Root Edit | Total Cost (USD) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `C1_RegimeA_ChronoBook` | `haiku` (×3) | **3/3** | 3/3 | `9.7 ± 0.5` | `10.7 ± 2.6` | `530` | **`2.00`** | `28.3s` | `$0.0054 ± $0.0005` |
| `C1_RegimeA_ChronoBook` | `sonnet` (×1) | **1/1** | 1/1 | `7.0` | `5.0` | `295` | `2.00` | `17.3s` | `$0.0737` |
| `C2_RegimeA_ParcelPulse` | `haiku` (×3) | **1/3 (33%)** | 3/3 | `8.7 ± 0.5` | `12.3 ± 0.5` | `512` | `0.33` | `27.4s` | `$0.0084 ± $0.0025` |
| `C2_RegimeA_ParcelPulse` | `sonnet` (×1) | **1/1** | 1/1 | `7.0` | `7.0` | `341` | `0.00` | `14.5s` | `$0.0534` |
| `C3_RegimeA_GridDispatch` | `haiku` (×3) | **1/3 (33%)** | 3/3 | `10.0 ± 0.0` | **`14.0 ± 0.8`** | `488` | **`3.33 / 4`** | `28.4s` | `$0.0097 ± $0.0017` |
| `C3_RegimeA_GridDispatch` | `sonnet` (×1) | **1/1** | 1/1 | `6.0` | `3.0` | `296` | `0.00` | `17.7s` | `$0.0568` |
| `C4_RegimeB_EpochKV` | `haiku` (×3) | **3/3** | 3/3 | `10.3 ± 2.9` | `12.0 ± 1.4` | `569` | **`2.00`** | `34.1s` | `$0.0095 ± $0.0004` |
| `C4_RegimeB_EpochKV` | `sonnet` (×1) | **1/1** | 1/1 | `4.0` | `~8` | `~350` | `0.00` | `17.4s` | `$0.0589` |

---

## 3. Audit of All Attempt-1 Failures & Harness Lessons

### Genuine Engineering Failures (`N_haiku`, 4 / 12 Runs)
Every single Attempt-1 failure on `N_haiku` in the clean Stage 0d dataset is a **genuine, reproducible engineering defect** (zero overly restrictive tests, zero requirement ambiguities, zero infra errors):

1. **`C2_RegimeA_ParcelPulse` (`rep1` & `rep2` — 2/3 failed Att-1, `real_engineering_bug` / `incomplete_fix`):**
   - Haiku correctly patched `src/workers/ediBatchIngestor.mjs` (to publish EDI cancellations) and `src/services/shipmentService.mjs` (to suppress stale webhook publishing), passing the public suite (`pub1: true`), **but failed to add monotonic sequence guarding inside the consumer projection `src/projections/shipmentIndex.mjs` itself**.
   - As a result, out-of-order events arriving directly on `domainEventBus` regressed the read model (`Index regressed to in_transit`).
   - Cost impact: Attempt-1 failure **doubled total USD** (`$0.0051` on `rep3` pass vs `$0.0094–$0.0109` on `rep1/rep2` fail+Att-2) and added `+7..+9` extra turns.
2. **`C3_RegimeA_GridDispatch` (`rep2` & `rep3` — 2/3 failed Att-1, `real_engineering_bug` / `incomplete_fix`):**
   - Haiku persisted a deterministic idempotency key and handled crash recovery for identical payloads (`pub1: true`), **but failed to persist/verify the canonical payload fingerprint before the gateway call (or against `PENDING_EXTERNAL` crash records)**, allowing a mutated nested `destination.iban` after crash to slip past conflict detection.
   - Cost impact: Attempt-1 failure raised total USD by **+49%** (`$0.0073` on `rep1` pass vs `$0.0106–$0.0111` on `rep2/rep3`) while reading **14.0/19 files (74% of the repo)** and **3.33/4 red herrings**.

### Harness Bugs Caught & Eliminated During Calibration
1. **ESM submodule cache reuse on Attempt 2:** Fixed in `p3-4-stage0d-calibration.js` by cloning `repoDir` to a fresh unique temp directory before every hidden evaluation (`cpSync`), eliminating cross-attempt ESM module caching completely (confirmed: all 4 Att-1 failures subsequently recovered cleanly to `12/12` Final pass on Att-2).
2. **Windows `python` AppExecutionAlias hang:** An initial `C4` run had 2 `infra_error` timeouts (`120s`) when Haiku/Sonnet invoked `python - <<'E'` inside Git Bash on Windows. Resolved via system-prompt tool hygiene (`use Edit/Write and node rather than python`), followed by a clean re-run of `C4` with 0 timeouts.
3. **Shell-based file inspection telemetry:** Both Haiku and Sonnet frequently batch file reads via `Bash` (`cat`, `head`, `find`) rather than native `Read`/`Glob`. `experiments/lib/claude-tool-agent.js` tracks BOTH native tool calls and shell file reads/searches/writes objectively.

### Honest Observation on Regime B (`C4_RegimeB_EpochKV`)
Once the Windows `python` hang was removed, Haiku passed `3/3` Att-1 on `C4` (though with the **highest Att-1 cost `$0.0095`**, **`10.3 ± 2.9` turns**, **`12.0` unique files read**, **`2.0` red herrings**, and **`34.1s` time-to-root-edit**). Why was Att-1 accuracy `3/3`? Because `README.md` pointed directly to `docs/EPOCH_SEMANTICS.md`, which enumerated the exact three rules cleanly. For the Stage 1 held-out Regime B tasks (`D4_QuorumRing`, `N4_FenceLedger`, `F4_PolicyCompiler`), formal rules will remain 100% inspectable in the repository documentation/code, while avoiding a 1-to-1 bug checklist in `README.md` so diagnostic investigation and cross-module invariant checking are realistically tested.

---

## 4. Gate Evaluation (§6) & Stage 1 Cost Estimate

| Gate Criterion (§6) | Status | Evidence |
|---|---|---|
| Solvable & deterministic tasks | **PASS** | `4/4` `--verify-refs` PASS; `16/16` final PASS across Haiku & Sonnet; deterministic barriers & 2-instance crash recovery |
| Zero overly restrictive tests | **PASS** | All 4 Att-1 failures audited from raw traces -> 100% genuine missing boundary invariants (`real_engineering_bug` / `incomplete_fix`) |
| Real baseline errors OR substantial reducible diagnostic cost | **PASS (BOTH)** | `N_haiku` Att-1 = **66.7% (8/12)** with `33%` on `C2` & `C3`; reads **~60% of repo (12.25 files)** and **1.92 red herrings** per task; `N_sonnet` is **7.3× costlier** (`$0.0607` vs `$0.0083`), creating a sharp accuracy + efficiency + cross-model transfer target |
| Independent held-out suite & metrics locked in advance | **PASS** | 16 unseen repos (`F1_A`, `F2_A`, `F3_A`, `F5_B`) and trace-based metrics locked in `docs/P3_4_REGIME_A_B_PROTOCOL.md` |

### Estimated Stage 1 Budget (Pending Owner Approval)
- **Stage 1 Primary (`claude-haiku-5-5`, 4 families × 4 roles = 16 held-out repos):**
  - `N` baseline (2 repeats × 16 tasks = 32 runs): `~$0.28`
  - `M_assisted` (Discovery+Reflection × 4 + Frozen eval × 2 repeats × 12 tasks): `~$0.38`
  - `T_assisted` (Discovery+Reflection × 4 + Frozen eval × 2 repeats × 12 tasks): `~$0.38`
  - `Oracle` (12 Near/Far/Boundary tasks × 1 repeat): `~$0.10`
  - Optional `Forced Recall` + `Revision` check (if triggered): `~$0.15`
  - **Estimated Stage 1 total on Haiku: `~$1.30–$1.80` USD**
- **Optional Stage 1 Control + P3.4b Cross-Model Transfer (Sonnet forms experience on 4 Discovery tasks → Haiku applies frozen Sonnet experience on 12 Near/Far/Boundary tasks):**
  - Sonnet Discovery+Reflection (4 tasks × `~$0.08`): `~$0.32`
  - Haiku reuse (12 tasks × `~$0.008`): `~$0.10`
  - **Estimated P3.4b add-on: `~$0.45` USD**

**Next step:** Awaiting owner sign-off on [P3_4_REGIME_A_B_PROTOCOL.md](file:///D:/Data/project/TrialMem/repo/docs/P3_4_REGIME_A_B_PROTOCOL.md) and Stage 0d results before building the 16 locked held-out repositories and launching Stage 1.
