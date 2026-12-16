# TrialMem P3.2 — Causal Ablation & Independent Cumulative Benchmark Results

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Pre-Registered Protocol:** `docs/P3_2_REPLAY_PROTOCOL.md`  
**Spec Reference:** P3.2 (§13–§17)  
**Subject:** Isolated Claude Code CLI (`claude-sonnet-5-5`, `--effort low`), fresh isolated session per episode  
**Artifacts:**
- `experiments/p3-2-runner.js`
- `experiments/p3-2-vortexpay-results.json` & `experiments/p3-2-vortexpay-results.csv`
- `experiments/p3-2-helix-results.json` & `experiments/p3-2-helix-results.csv`

---

## 1. Part A — VortexPay Causal Ablation & Regression (9 Episodes)

Paired run across `M`, `T1`, `T2`, `T3` in the same environment. Historical P3.0 `T0` and `M_hist` are shown separately as immutable reference baselines (not conflated with paired runs).

| Line | Configuration | First-Shot Transfer (`Ep3,4,7,8,9`) | Final Pass | Rep / Neg / Stale | MCP `r/w/err` | Model Turns | Raw Input Tokens | Cache Read / Create | Output Tokens | Att1 / Retry / Reflect Cost | **Total Cost (USD)** | **Cost / Final Pass** | Wall Time | vs Paired `M` |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| *(hist `T0`)* | *P3.0 baseline (`full`, no server ID)* | *3/5* | *9/9* | *1 / 1 / 0* | *41 / 7 / 2* | *—* | *519,571* | *—* | *14,653* | *—* | *`$0.3641`* | *`$0.0405`* | *—* | *+66% vs `M_hist`* |
| **`M`** | **Editable + searchable Markdown (paired)** | **5/5** | **9/9** | **0 / 0 / 0** | 45 / 5 / **0** | 71 | 146,396 | 108.0k / 38.3k | 8,297 | $0.103 / $0.050 / $0.095 | **$0.2473** | $0.0275 | 244.5s | baseline |
| **`T1`** | Legacy `full` (12 tools) + **identity fix ONLY** | **5/5** | **9/9** | **0 / 0 / 0** | 32 / 9 / 4 | 64 | 442,087 | 400.4k / 41.6k | 14,172 | $0.119 / $0.048 / $0.181 | $0.3483 | $0.0387 | 262.2s | **+40.9%** |
| **`T2`** | **Simplified `minimal` (4 tools, autonomous)** | **5/5** | **9/9** | **0 / 0 / 0** | 33 / 5 / 2 | **59** | **139,166** | 106.9k / 32.1k | 8,953 | $0.096 / $0.052 / **$0.080** | **$0.2289** | **$0.0254** | **211.2s** | **-7.4% cheaper** |
| **`T3`** | **Simplified `minimal` + Assisted (non-oracle)** | **5/5** | **9/9** | **0 / 0 / 0** | **18 / 4 / 1** | **43** | **105,670** | 77.7k / 27.9k | **6,800** | **$0.077** / $0.052 / **$0.058** | **$0.1875** | **$0.0208** | **189.7s** | **-24.2% cheaper** |

### Causal Attribution (Clean Separation of Factors)
1. **`T0` -> `T1` (Server Identity Fix ONLY):** Immediately restored **`3/5 -> 5/5`** first-shot transfer (`Ep7` and `Ep9` passed on Attempt 1, `0` lost practices). Proves accidental `practice_owner` invisibility caused 100% of P3.0's accuracy loss. However, keeping legacy 12-tool schemas still burned **3.0× raw input tokens** (`442.1k` vs `146.4k`) and cost **+40.9%** (`$0.3483` vs `$0.2473`), with reflection/revision alone costing `$0.181` (almost 2× Markdown's `$0.095`).
   - *Caching note:* Prompt caching (`400.4k` of `442.1k` = 90.6% cache read) is why `T1`'s dollar premium (+41%) looked smaller than its raw token multiple (3.0×).
2. **`T1` -> `T2` (4-Tool Cognitive Facade + Compact Default + Natural Scopes):** Slashed raw input tokens by **-68.5% (3.2×)** (`442.1k -> 139.2k`), cut reflection/revision cost by **-55.6%** (`$0.181 -> $0.080`), cut MCP errors in half (`4 -> 2`), and **beat paired Markdown (`M`)** on both raw input tokens (`-4.9%`), wall latency (`-13.6%`), and total USD cost (**`-7.4%`**).
3. **`T2` -> `T3` (Non-Oracle Assisted Compact Recall):** Halved MCP reads (`33 -> 18`, 0 reads needed on `Ep3`, `Ep4`, `Ep9`), dropped model turns from `59 -> 43` (-39% vs `M`'s `71`), and beat paired Markdown by **`-24.2%` in USD cost** (`$0.1875` vs `$0.2473`) and **`-27.8%` in raw input tokens** (`105.7k` vs `146.4k`).
4. *Audit of minor MCP errors in `T2` (2) and `T3` (1):* All three were identical benign guesses `recall({ scope: "vortex" })` (using tag `"vortex"` instead of slug `"vortexpay"`). TrialMem enforced the strict scope filter, refused to silently widen to global, returned `"Did you mean: vortexpay (id=sc-vortex)"`, and the agent recovered in 1 call with zero looping.

---

## 2. Part B — Independent Synthetic Benchmark: "HelixLedger" (9 Episodes)

Completely new domain (`EU`/`US`/`debug` audit formatting + `taxId` masking + regional quota/burst policies), zero overlap with VortexPay, identical feedback across `N`, `M`, `T2`, `T3`:

| Line | Configuration | First-Shot Transfer (`Ep3,4,7,8,9`) | Final Pass | Rep / Neg / Stale | MCP `r/w/err` | Model Turns | Raw Input Tokens | Cache Read / Create | Output Tokens | Att1 / Retry / Reflect Cost | **Total Cost (USD)** | **Cost / Final Pass** | Wall Time | vs `M` |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`N`** | No durable memory | 1/5 | 2/9 | 2 / 2 / 1 | 0 / 0 / 0 | 17 | 20,604 | 0 / 20.6k | 13,666 | $0.098 / $0.121 / $0.000 | `$0.2190` | $0.1095 | 143.1s | — |
| **`M`** | **Editable + searchable Markdown** | **5/5** | **8/9** | **0 / 0 / 0** | 45 / 5 / **0** | 71 | 153,499 | 112.8k / 40.5k | 9,247 | $0.107 / $0.063 / $0.096 | `$0.2662` | $0.0333 | 211.1s | baseline |
| **`T2`** | **Simplified `minimal` (autonomous)** | **5/5** | **8/9** | **0 / 0 / 0** | **27 / 4 / 0** | **52** | **124,771** | 94.5k / 30.2k | 8,921 | $0.096 / $0.059 / **$0.065** | **`$0.2197`** | **$0.0275** | **189.5s** | **-17.5% cheaper** |
| **`T3`** | **Simplified `minimal` + Assisted (non-oracle)** | **5/5** | **8/9** | **0 / 0 / 0** | **16 / 4 / 1** | **41** | **103,350** | 73.5k / 29.7k | **8,044** | **$0.083** / **$0.035** / $0.089 | **`$0.2069`** | **$0.0259** | 236.0s | **-22.3% cheaper** |

### Independent Replication Findings (HelixLedger)
1. **The efficiency advantage replicated and strengthened on an unseen domain:**
   - **Autonomous `T2`** matched `M` on accuracy (`5/5` transfer, `8/9` final, `0/0/0` errors) with **ZERO MCP errors** (`27r/4w/0err`), **-18.7% fewer raw input tokens** (`124.8k` vs `153.5k`), **-27% fewer model turns** (`52` vs `71`), and **-17.5% lower USD cost** (`$0.2197` vs `$0.2662` — virtually identical to having NO memory at all, `$0.2190`!).
   - **Assisted `T3`** achieved **`$0.2069`** (**`-22.3%` cheaper than `M` AND `-5.5%` cheaper than `N`!**) with **-32.7% fewer raw input tokens** (`103.4k` vs `153.5k`) and **-42% fewer model turns** (`41` vs `71`).
2. **Clean final memory & intact provenance:** Both `T2` and `T3` converged to **3 clean active claims** (`C1` EU audit `v1`, `C2` EU quota revised cleanly in-place to **`v2`** with `v1` preserved in immutable history, `C3` US audit `v1`), all owned by trusted `p32-agent`, all honestly kept as `status: "candidate"` (zero self-promotion), and cleanly isolated by `required`/`excluded` tags.
3. **Root-cause diagnosis of `Ep2` Attempt 2 (`8/9` across `M`, `T2`, `T3`):** Trace inspection (`p32-helix-*/{M,T2,T3}_Ep2_att2`) confirmed this was a **pure `task_failure` / feedback-truncation artifact**, not a memory defect. Inside `eu_quota_grace_burst_5`, two sequential `if (...) return ...;` checks tested (1) the `+5` burst band and (2) the blocked `retryAfterSec = Math.ceil(windowSec / 2)` formula. Because Attempt 1 failed check (1), the function returned early without reporting formula (2), so all four lines (`N`, `M`, `T2`, `T3`) set `retryAfterSec = windowSec` on Attempt 2. All three memory lines still extracted and stored the EU quota rule cleanly, revised it in `Ep6`, and passed `Ep7` first-shot at `100%`. In P3.3b, every hidden rule is placed in its own independent assertion to prevent early-return diagnostic masking.

---

## 3. P3.2 Gate Verdict (§17 — Readiness for P3.3 Scaling)

| Gate Criterion (§17) | Requirement | VortexPay (`T2` / `T3` vs `M`) | HelixLedger (`T2` / `T3` vs `M`) | Status |
|---|---|---|---|---|
| First-shot transfer | `>= M` | `5/5` vs `5/5` | `5/5` vs `5/5` | **PASS** |
| Final pass | `>= M` | `9/9` vs `9/9` | `8/9` vs `8/9` | **PASS** |
| Repeated mistakes | `<= M` | `0` vs `0` | `0` vs `0` | **PASS** |
| Negative transfer | `<= M` | `0` vs `0` | `0` vs `0` | **PASS** |
| Own practice loss | `0` | `0` | `0` | **PASS** |
| Access violations | `0` | `0` | `0` | **PASS** |
| Total lifecycle cost | `<= +20%` vs `M` | **`-7.4%` (`T2`) / `-24.2%` (`T3`)** | **`-17.5%` (`T2`) / `-22.3%` (`T3`)** | **EXCEEDED** |
| History & provenance preserved | Intact | `rev:2` + immutable `v1` + `agent_report` | `rev:2` + immutable `v1` + `agent_report` | **PASS** |

**VERDICT: GATE PASSED.** Radical simplification (`P3.1`) completely reversed the P3.0 deficit on small corpora: TrialMem `minimal` (`T2` autonomous and `T3` Assisted) now **matches editable Markdown on accuracy while beating it on raw input tokens, model turns, and total USD cost** across both the regression suite and an independent synthetic benchmark — while keeping TrialMem's full versioning, provenance, and private-practice isolation guarantees intact.

**Caveat:** Both P3.2 suites are 9-episode small-scale pilots (`n=1` repeat per line, single model `claude-sonnet-5-5`). They establish **engineering parity and economic viability at small scale**, justifying progression to **P3.3 (Scaling to 20 / 80 / 300+ heterogeneous, conflicting, and stale memories)** where structural retrieval, hard filtering, and controlled revision can be tested for genuine *accuracy* and *maintenance-cost* advantages over Markdown.
