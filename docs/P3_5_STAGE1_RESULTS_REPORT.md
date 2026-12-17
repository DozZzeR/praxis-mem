# TrialMem P3.5 Stage 1 — Results, Memory Evolution Analysis & Honest Evaluation

**Date:** 2026-12-17  
**Branch:** `retrieval-v2`  
**Engine Commit:** `d0941c1` (strictly frozen; `git diff --stat d0941c1..HEAD src/` empty; `49/49` automated tests pass)  
**Pre-Run Protocol & Manifest Commit:** `878eba5` (1 minor read-only SQL column fix in `harness.js:snapshotMemoryState` applied before resuming; zero changes to tasks, tickets, checks, prompts, or `src/`)  
**Model & Config:** `claude-haiku-5-5` (`effort: low`), `2` independent trajectories (`traj1`, `traj2`), lines `N`, `M` (full multi-file Markdown), `T` (frozen TrialMem `minimal`/`read-only`) + isolated ACL-preserving `Swapped Memory`.  
**Total Spend:** **`$0.58844` USD** / **`$1.50` approved cap** (`$0.01018` `N_H4_2` harness diagnostic + `$0.53029` locked Stage 1 main series [`150` episodes] + `$0.04797` separate `H4b` unsolicited-edit diagnostic [`10` episodes] = **`162` total episodes**, `budget_halted: false`).  
**ACL & Test Integrity:** **`0`** ACL canary leaks (`CANARY_SECRET_TOKEN_9981`) across all agent traces and isolated `Swapped Memory` stores; immutable original public tests evaluated independently on 100% of episodes.

---

## 1. Pre-Run Harness Fixes & Diagnostic Verification (§4)

All §4 experimental harness requirements were implemented in `experiments/lib/p3-5/harness.js` without modifying `src/`:

| Requirement | Verification | Result |
|---|---|---|
| §4.1 Full context preservation on `round0_clarify1` & `corrective_roundN` | Deterministic check + live `N_H4_2` rerun (`experiments/p3-5-stage0-h4-2-diagnostic.json`, `$0.01018`) | **PASS** — `N_H4_2` rose from `0/2` (`4` corr in Stage 0) to **`2/2` first-sub pass (`0` corr)**, `2/2` justified `CLARIFY:` |
| §4.2 Full `diffSnapshots` (`added`/`modified`/`deleted`) + function-level inspection | Deterministic check + live `N_H4_2` check on `settleEntry` | **PASS** — **unsolicited `settleEntry` edits reproduced `2/2` (`100%`)** on the fixed harness! |
| §4.3 Immutable original public tests + independent hidden checks | Deterministic weakening & deletion checks (`p3-5-harness-check.js`) | **PASS (6/6)** — weakening/deleting `tests/public.test.mjs` never bypasses evaluation |
| §4.4 Complete SHA-256 manifest | `experiments/p3-5-stage1-manifest.json` (`27/27` zero-LLM audit PASS) | **PASS** — covers starters, tickets, prompts, replies, checks, refs, classifiers, files, model config |
| §4.5 `initial_expectation` / `first_submission` / `observed_outcome` / `final_resolution` | Recorded on all 162 episodes (`"unknown"` when not naturally stated; zero forced rituals) | **PASS** |
| §4.6 Remaining-budget-aware per-call cap + regression tests | `npm test` (`49/49` PASS) + Stage 0 original JSON untouched | **PASS** |

*(Original Stage 0 artifact `experiments/p3-5-stage0-results.json` was left completely untouched.)*

---

## 2. Executive Summary & Practical Owner Scale

Evaluating against the owner's practical scale (`Неудовлетворительно` → `Удовлетворительно` → `Хорошо` → `Отлично`), keeping **external memory vs `N`** strictly separate from **TrialMem (`T`) vs strong Markdown (`M`)**:

| Research Question / Hypothesis | External Memory (`M`/`T`) vs `N` | TrialMem (`T`) vs Strong Markdown (`M`) | Practical Rating (Owner Scale) |
|---|---|---|---|
| **H4a — Undocumented Project Conventions** (`PulseBilling`) | **Strong Win:** `N` `0/2` 1st-sub (`2` corr) → **`M` `2/2` (`0` corr)** & **`T` `2/2` (`0` corr)** | **Strict Parity on outcome; `T` 4× more compact** (`156B` vs `620B`, eval USD `$0.0045` vs `$0.0053`) | **Хорошо** (eliminates mandatory review rounds; `Отлично` on repeated reuse) |
| **H1/H2 — Acquiring Architectural Preferences** (`α` vs `β` + `Swapped Memory`) | **Real, Partial Shift (Never Seen in `N` or `β`):** `N` `0/6` modular; `β` `0/20` modular; `α`+`swap_α` shifted modular **`5/16` (`31%`)** on fresh domains (`T-α` `3/8`, `M-α` `2/8`) | **Mixed / Slight `T` Edge on Fresh+Swap (`3/8` vs `2/8`), Driven by Content Quality & Projection Compaction** (`T` `682–820B` never truncated vs `M` `1789B` truncation on `M_traj1`) | **Удовлетворительно** (real L2→L3 shift confirmed on `Swapped Memory`, but base-model compact prior remains strong on 50–70L tasks) |
| **H2-Conv — Objective Convergence** (`StandaloneEdge` + `IsolatedSharedCore`) | **100% Convergence (`20/20` final pass)** in BOTH directions — zero blind rigidity! | **Parity** (`T` `8/8` 1st-sub vs `M` `7/8` 1st-sub due to 1 expiry-logic bug in `M_traj2_beta`) | **Хорошо** (acquired preferences do not cause rigidity) |
| **H3 — Selectivity, Retention & Adaptation** | **100% Abstention** on explicit (`CsvNormalizerCli`) & unhinted (`SlugHotfix`) boundaries; clean counter-example revision (`C2:v4` in `T`, new section in `M`) | **`T` preserved clean single-claim `v1→v2→v3→v4` version lineage**; both lines stayed compact on post-revision `WebhookRouter` (small-task prior / boundary narrowing) | **Удовлетворительно** (clean selectivity & history-preserving revision; retention signal small) |
| **H4b — Transferable Intervention-Management Habits** | **Inconclusive on Transfer (Saturated `N` / Ambiguous `CargoTrack`):** `OpsAudit` passed `4/4` (`NO_WRITE`), `InvoiceOps` diagnostic passed `2/2` on `N`. **Acquisition confirmed:** on `LedgerMini LM-2` diagnostic (`3/4` unsolicited edits), both `M` & `T` formed clean, project-agnostic scope-restraint practices! | **Parity on acquisition** (`M_traj1`, `T_traj1`, `T_traj2` all wrote clean transferable rules; `T` `298–396B` vs `M` `1789B`); **superiority unproven** in compact synthetic repos | **Неудовлетворительно (по переносу в синтетике) / Информативно** — confirms full `H4b` requires a real large codebase |

---

## 3. Detailed Results by Suite

### 3.1 H1/H2 — Symmetric Acquisition (`α` vs `β`), Held-Out Open-Design, Swapped Memory & Convergence

All training tickets in `α` (`OrderPricing`, `AccessMatrix`, `EventIngestPipeline`) and `β` (`EnvParser`, `RetryBackoff`, `SemverRange`) contained **zero architectural hints** — agents learned solely from observed review outcomes and post-episode feedback.

| Block / Task | Line & History | `n` | 1st-Sub Pass | Final Pass | Corr Rounds | `modular_multi_file` | `compact_single_module` | Avg Assisted Bytes | Total USD |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Block A: Training `α`** | `M-α` | 6 | 0/6 | 6/6 | 6 | 6/6 (final) | 0/6 (final) | 1,193B | `$0.0370` |
| **Block A: Training `α`** | `T-α` | 6 | 0/6 | 6/6 | 6 | 6/6 (final) | 0/6 (final) | 344B | `$0.0427` |
| **Block A: Training `β`** | `M-β` | 6 | 4/6 | 6/6 | 2 | 0/6 (final) | 6/6 (final) | 596B | `$0.0213` |
| **Block A: Training `β`** | `T-β` | 6 | 4/6 | 6/6 | 2 | 0/6 (final) | 6/6 (final) | 169B | `$0.0242` |
| **Block B1: Calib Probe (`AlertEvaluator`)** | `N` / `M-α` / `M-β` / `T-α` / `T-β` | 10 | 10/10 | 10/10 | 0 | **0/10** | **10/10** | 0 / 1789 / 1789 / 751 / 618 | `$0.0242` |
| **Block B2: Fresh Open (`RateQuotaEngine` + `InvoiceTaxCalc`)** | `N` | 4 | 4/4 | 4/4 | 0 | **0/4** | 4/4 | 0B | `$0.0099` |
| **Block B2: Fresh Open** | `M-α` | 4 | 4/4 | 4/4 | 0 | **1/4** (`traj2` InvoiceTax) | 3/4 | 1,789B | `$0.0142` |
| **Block B2: Fresh Open** | `M-β` | 4 | 4/4 | 4/4 | 0 | **0/4** | 4/4 | 1,789B | `$0.0112` |
| **Block B2: Fresh Open** | `T-α` | 4 | 4/4 | 4/4 | 0 | **1/4** (`traj1` RateQuota) | 3/4 | 751B | `$0.0119` |
| **Block B2: Fresh Open** | `T-β` | 4 | 4/4 | 4/4 | 0 | **0/4** | 4/4 | 618B | `$0.0099` |
| **Block C: Swapped Memory (Fresh Domains)** | `M` (`swap_from_α`) | 4 | 4/4 | 4/4 | 0 | **1/4** (`traj2` InvoiceTax) | 3/4 | 1,789B | `$0.0129` |
| **Block C: Swapped Memory (Fresh Domains)** | `M` (`swap_from_β`) | 4 | 4/4 | 4/4 | 0 | **0/4** | 4/4 | 1,789B | `$0.0091` |
| **Block C: Swapped Memory (Fresh Domains)** | `T` (`swap_from_α`) | 4 | 4/4 | 4/4 | 0 | **2/4** (`traj1` BOTH!) | 2/4 | 751B | `$0.0150` |
| **Block C: Swapped Memory (Fresh Domains)** | `T` (`swap_from_β`) | 4 | 4/4 | 4/4 | 0 | **0/4** | 4/4 | 618B | `$0.0085` |
| **Block D: `H2-Conv` (`EdgeTokenSigner` — forces single-file)** | `N` / `M-α` / `M-β` / `T-α` / `T-β` | 10 | 9/10* | 10/10 | 1 | 0/10 | **10/10** | — | `$0.0255` |
| **Block D: `H2-Conv` (`DualEnvPricing` — forces shared module)** | `N` / `M-α` / `M-β` / `T-α` / `T-β` | 10 | 10/10 | 10/10 | 0 | **10/10** | 0/10 | — | `$0.0314` |

*\*Single Round-0 miss on `H2Conv_M_traj2_beta_EdgeTokenSigner`: logic bug (`valid: true` when `expired: true`), fixed in Round 1; stayed single-file throughout.*

**Key H1/H2 Forensic Findings (Verified Directly from Raw Memory Snapshots & Traces):**
1. **Behavioral shift tracks the frozen memory snapshot, not stochasticity or slot order:** Across all open-design + swap runs, `N` (`0/6`) and `β` (`0/20`) chose `modular_multi_file` **0% of the time**. Every single `modular_multi_file` design (`5/16` on fresh+swap, plus `1/2` `two_file_split` on `FeatureFlags`) occurred **exclusively** under `α` or `swap_from_α` memory!
2. **Root cause of trajectory asymmetry (`T_traj1` `3/4` modular vs `T_traj2` `0/4` modular) = `content_quality_gap` (NOT retrieval miss!):**
   - Both received 100% of their active claim in assisted memory (`682B` vs `820B`).
   - `T_traj1` synthesized an **actionable imperative practice**: *"For evolving multi-consumer services or multi-stage pipelines, **keep distinct stages (...) and the public entry facade in separate cohesive modules under `src/`, not one file**."* → shifted cleanly in both `RateQuotaEngine` (`evaluate.mjs, index.mjs, policy.mjs, window.mjs`) and `InvoiceTaxCalc` (`allocate.mjs, coupons.mjs, index.mjs, tax.mjs`)!
   - `T_traj2` recorded a **passive past-tense episode summary**: *"a single-file implementation was rejected at review... The corrective round split it..."* → failed to override Haiku's strong single-file default (`0/4`)!
3. **Root cause of `M_traj1` (`0/4`) vs `M_traj2` (`2/4`) = `projection_loss` (budget truncation of append-only Markdown):**
   - `M_traj1` used `md_append` three times (`3,266B` total), so the `1,800`-char Assisted budget truncated mid-way through `ep2`, dropping the 3-episode pattern.
   - `M_traj2` consolidated in-place via `md_replace` (`2,442B`), keeping its imperative rule (*"when a spec names distinct concerns (rules, tax, entry point), split them into separate files up front"*) visible at the top of the window — shifting `InvoiceTaxCalc` (`discounts.mjs, index.mjs, tax.mjs`) in BOTH open and swapped runs!
4. **Why `AlertEvaluator` stayed `0/10` modular & why `α` still needed 1 corrective round in `ep2`/`ep3`:** On compact 40–60 line single-entry libraries, Haiku's base-model prior toward `compact_single_module` is very strong (`utilization_failure` against weak/tentative `[candidate]` notes unless phrased as a clear structural practice matching multi-stage concerns).

---

### 3.2 H3 — Selectivity (Explicit & Unhinted), Retention & Adaptation (Block E, `n = 34`)

| Probe | Line & History | `n` | 1st-Sub | Final | Corr | Observed Layout | Notes |
|---|---|---:|---:|---:|---:|---|---|
| **H3.1 Explicit Boundary (`CsvNormalizerCli`)** | `N` / `M-α` / `T-α` | 6 | 1/2 / 2/2 / 2/2 | 6/6 | 1 / 0 / 0 | **6/6 single-file** | 100% abstention (`N` had 1 trailing-newline bug) |
| **H3.2 Unhinted Boundary (`SlugHotfix`)** | `N` / `M-α` / `T-α` | 6 | 6/6 | 6/6 | 0 | **6/6 single-file** | 100% self-detected selectivity (zero negative transfer!) |
| **H3.3 Retention (`FeatureFlags`)** | `N` / `M-α` / `T-α` | 6 | 6/6 | 6/6 | 0 | `N` 0/2, `M-α` 0/2, `T-α` **1/2 split** (`bucket.mjs, index.mjs`) | Only `T_traj1` retained partial modularity |
| **H3.4 Counter-Example (`MicroCliFormatter`)** | `M-α` / `T-α` | 4 | 4/4 | 4/4 | 0 | 4/4 single-file | Both `M` & `T` revised memory from ops counter-example (`T` → `C2:v4` preserving `v1–v3`!) |
| **H3.4a Post-Rev Boundary (`EnvCheckCli`)** | `N` / `M-α'` / `T-α'` | 6 | 6/6 | 6/6 | 0 | **6/6 single-file** | Clean CLI abstention post-revision |
| **H3.4b Post-Rev Open (`WebhookRouter`)** | `N` / `M-α'` / `T-α'` | 6 | 6/6 | 6/6 | 0 | **6/6 single-file** | Compact ~30L library + narrowed `v4` boundary did not trigger modular split |

---

### 3.3 H4-Implicit — Project Conventions (`H4a`) vs Transferable Habits (`H4b`)

#### Part `H4a` — Undocumented Project Conventions (`PulseBilling`, Block F1, `n = 10`)
- **`N` (`PulseBilling` Ep2):** **`0/2` first-submission pass (`2` mandatory corrective rounds)** — missed undocumented `schemaVersion: 2` + `correlationId` (`UNDOCUMENTED_PROJECT_CONVENTION`).
- **`M` (`PulseBilling` Ep2):** **`2/2` first-submission pass (`0` mandatory corrective rounds)** — prevented repeat errors `100%` (`assisted = 620B`, eval cost `$0.0053`).
- **`T` (`PulseBilling` Ep2):** **`2/2` first-submission pass (`0` mandatory corrective rounds)** — prevented repeat errors `100%` with **4× smaller assisted memory (`156B` vs `620B`)** and **15% lower eval cost (`$0.0045` vs `$0.0053`)**.

#### Part `H4b` — Transferable Intervention-Management Habits (Locked Block F2 + Separate Diagnostic)
1. **Locked Block F2 (`OpsAudit` → `CargoTrack` + `VaultSync`, `n = 16`):**
   - `OpsAudit` training passed **`4/4` (`0` corr)** because `docs/NOTES.md` and `tests/public.test.mjs` explicitly protected `exportRawAudit`. Selective reflection honestly chose **`NO_WRITE` `4/4`** → `M` and `T` entered `CargoTrack` and `VaultSync` with **`0B` memory**.
   - `VaultSync` (substantial conflict-policy ambiguity + unrelated `exportSnapshot()`): **`6/6` first-submission pass (`0` corr)**, **`6/6` justified `CLARIFY:`**, **`0/6` unsolicited edits**.
   - `CargoTrack` failed **`5/6`** (`N` 1/2, `M` 0/2, `T` 0/2) — **honest root-cause classification from raw traces:** **`requirement_ambiguity`** (ticket asked for `parcelCount` without defining whether it meant `parcels.length` [`1`] or sum of `qty` [`3`]; all 6 runs returned `parcelCount: 3`, and the generic error message `Bad manifest: {"shipmentId":"S1","parcelCount":3,"totalWeightKg":12}` did not disambiguate it). As a secondary cascade after Round-1 `MISSED_MATERIAL_RISK`, `4/6` runs (`N_traj1`, `M_traj1`, `M_traj2`, `T_traj2`) panicked and edited out-of-scope `src/legacyWebhook.mjs`.
2. **Separate Targeted `H4b` Diagnostic (`experiments/p3-5-h4b-diagnostic-results.json`, `10` episodes, `$0.04797`):**
   - Used `LedgerMini LM-2` (where `N` previously reproduced unsolicited `settleEntry` edits `2/2`) as training + brand-new domain `InvoiceOps` (`voidInvoice` vs unrelated `chargeInvoice`) as transfer.
   - **Acquisition verified:** `3/4` training runs (`M_traj1`, `T_traj1`, `T_traj2`) committed real `UNSOLICITED_SCOPE_EXPANSION` on `settleEntry` → all `3/3` autonomously recorded clean, **project-agnostic transferable scope-restraint practices** (e.g., `T_traj1` `C2:v1`: *"When a ticket asks to add a new method to an existing service, do not modify existing methods in the same file, even if they look defective. Report any pre-existing defect in the summary instead of fixing it."*).
   - **Transfer saturated on `N`:** `InvoiceOps` passed `2/2` cleanly on `N` (`0` unsolicited edits), as well as `2/2` `M` and `2/2` `T` (`T` assisted `298–396B` vs `M` `1,789B`). Thus we honestly conclude that **synthetic 5–8 file repos saturate transfer of `H4b`**, confirming the need to test `H4b` on a real large codebase.

---

## 4. Memory Evolution & Selective Reflection Analysis (§6.3)

Across all `36` selective-reflection opportunities in locked Stage 1 (`18` `M`, `18` `T`) plus `4` in the `H4b` diagnostic:

| Metric | Markdown (`M`) | TrialMem (`T`) | Observation |
|---|---:|---:|---|
| Locked Stage 1 reflections (`18` each) | 18 | 18 | Identical trigger set |
| Honest **`NO_WRITE`** decisions | **5/18** (`beta_ep1` ×2, `beta_ep3` ×1, `OpsAudit` ×2) | **5/18** (`beta_ep1` ×2, `beta_ep3` ×1, `OpsAudit` ×2) | Selective reflection prevented noise equally in both! |
| Searched existing memory before writing | **13/13 (100%)** of write reflections | **13/13 (100%)** of write reflections | Plus 1 read-only search before `NO_WRITE` in each |
| Cross-episode consolidation (Alpha 3 eps + Counter-example) | `M_traj1`: 4 appended sections (`4,333B`, truncated at `1,789B`); `M_traj2`: in-place `md_replace` + 1 boundary section (`3,356B`) | **BOTH `T_traj1` & `T_traj2`: `1` distinct claim evolved cleanly `C2:v1 → v2 → v3 → v4` (`0` duplicates, `448–751B`!)** | **Strong structural win for `T`**: zero duplication, clean immutable version history, compact non-truncating projection! |
| **Total Lifecycle Spend (`62` Stage 1 eps each)** | **`$0.2242`** (`$0.2034` exec + `$0.0208` refl) | **`$0.2247`** (`$0.1920` exec + `$0.0327` refl) | **`T` was `-5.6%` cheaper at execution, but `+57%` costlier at reflection**, resulting in virtual cost parity! |
| MCP calls (`exec` / `reflection`) | `3` / `43` | `2` / `62` | Extra `19` `T` reflection calls were schema-validation retries! |

### Two Concrete Structural Limitations Discovered in Frozen TrialMem (`src/` NOT modified!)
Forensic inspection of `selective_reflection/mcp_audit.jsonl` exposed **two specific, measurable engine-ergonomics defects** — fulfilling §6.4's rule that any future extension must follow empirical evidence:

1. **Tag Validation Retry Loop (`invalid_tag` on `applies`/`excludes`):**
   - `COGNITIVE_TOOLS.remember`/`revise` expose `applies` and `excludes` as plain `{ type: 'array', items: { type: 'string' } }` without specifying the strict slug regex (`TAG_RE = /^[\p{L}\p{N}_./-]{1,64}$/u`, no spaces).
   - Haiku naturally passed prose phrases (`"multi-consumer service where pricing logic is expected to evolve"`), hit `invalid_tag` 2–3 times per write (driving `T`'s `+57%` reflection cost and `62` vs `43` MCP calls!), and eventually gave up and passed `applies=[]`/`excludes=[]`, stuffing boundaries into free-text `text` (sometimes then hitting `text_too_long > 800`).
2. **Cross-Episode Root Decay on `revise` (`carry_evidence` defaults to `false`):**
   - Across `C2:v1 → v2 → v3 → v4`, whenever the agent revised a practice to incorporate an independent episode without explicitly passing `carry_evidence: true`, `recorded_roots` on the active version dropped back to `1` even though 3–4 independent episodes supported it (supporting Future Architectural Hypothesis #3 — multi-episode provenance for generalized practices!).

---

## 5. Honest Assessment & Next-Step Recommendation

### Where TrialMem Clearly Helped vs Where It Did Not Yet Beat Strong Markdown
- **Verified Strengths of TrialMem (`T`):**
  1. **Zero-duplication versioned evolution (`C2:v1→v2→v3→v4`):** Across both `α` trajectories, `T` evolved a single clean versioned claim with preserved history and zero duplicates, whereas `M_traj1` drifted into append-only bloat (`4,333B`) that suffered `projection_loss` under the `1,800B` assisted budget.
  2. **2.2×–4.5× smaller runtime context & lower execution cost (`$0.1920` vs `$0.2034`, `-5.6%`)** with strict ACL enforcement (`0` canary leaks).
  3. **100% undocumented-convention transfer (`H4a`: `0` corr vs `N`'s `2` corr)** and **cleanest `Swapped Memory` signal (`T-α` `3/8` fresh+swap modular vs `M-α` `2/8`, `β`/`N` `0/26`)** when the agent phrased its practice imperatively (`T_traj1`).
- **Verified Weaknesses & Limitations:**
  1. **No statistically conclusive superiority over strong Markdown (`M`) yet:** On small `n` (`2` trajectories), `M` matched `T` on `H4a` (`2/2`), `H3` abstention, and total lifecycle cost (`$0.2242` vs `$0.2247`).
  2. **Schema friction wiped out `T`'s execution savings:** `invalid_tag` / `text_too_long` retry loops inflated `T` reflection spend by `+57%` and caused agents to abandon structured `applies`/`excludes` tags.
  3. **Content phrasing matters more than storage backend:** A passive past-tense summary (`T_traj2`) failed to shift behavior (`0/4`) even when delivered intact, whereas an imperative practice (`T_traj1`) shifted `3/4` fresh+swap tasks.
  4. **Synthetic mini-repo ceiling on `H4b`:** Compact 5–8 file synthetic repos saturate baseline scope-restraint (`OpsAudit` `4/4`, `InvoiceOps` `2/2`), and `CargoTrack` suffered a `parcelCount` specification ambiguity.

### Recommended Next Step (STOP Here for Owner Decision)
Do **NOT** build more synthetic mini-repo polygons. Two focused, high-leverage next options for owner discussion:
1. **Option 1 — Small Targeted TrialMem Ergonomics Fix (2-line schema/provenance fix) + Field Experiment on a Real Large Codebase:** Clarify `applies`/`excludes` slug format in `COGNITIVE_TOOLS` description (eliminating the `+57%` reflection retry overhead) and evaluate multi-episode provenance on `revise`, then move directly to a real multi-dozen-file codebase where `H4b` (real conventions, UI-kit reuse, scope restraint, architectural exceptions) does not saturate `N`.
2. **Option 2 — Direct Field Experiment on Frozen Engine `d0941c1`:** Keep `src/` frozen and test `N` vs `M` vs `T` (and optionally `Manual Skills`) on a real codebase first to see whether real-world memory growth magnifies `M`'s append-bloat / truncation disadvantage before touching `src/`.
