# TrialMem P3.2 — Causal Ablation & Independent Cumulative Benchmark Protocol (Pre-Registered)

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Spec Reference:** P3.2 (§13–§17)  
**Subject:** Isolated Claude Code CLI (`claude-sonnet-5-5`, `--effort low`), fresh session per episode

---

## 1. Objectives

1. **Part A — Causal Ablation & Regression (VortexPay, 9 episodes):** Isolate the exact contribution of each P3.1 change on the historical P3.0 task sequence (`Ep1`–`Ep9`), paired against a fresh Markdown run in the same environment while preserving P3.0 `T0` as historical baseline.
2. **Part B — Independent Evaluation (HelixLedger, 9 episodes):** Validate whether parity or advantage generalizes to a completely new synthetic project with different domain, rules, and edge cases — zero shared code, zero hints, identical feedback across Markdown and TrialMem.

---

## 2. Experimental Lines

### Part A — VortexPay Causal Ablation (`experiments/p3-2-replay-ablation.js`)
| Line | Configuration | Purpose |
|---|---|---|
| `M` | Fresh editable + searchable Markdown (`markdown-memory-server.js`, 6 tools) | Paired strong competitor in current environment |
| `T1` | Legacy TrialMem `full` (12 tools, `format="full"`) + **`TRIALMEM_DEFAULT_AGENT_ID`** only | Isolates server-side identity fix (fixing `C1` visibility) without interface simplification |
| `T2` | Simplified TrialMem **`minimal`** (4 cognitive tools, compact default, natural scopes, trusted identity) | Isolates full P3.1 radical simplification |
| `T3` | Simplified TrialMem **`minimal` + Assisted** (non-oracle initial compact `recall(query, present, absent)` injected before Attempt 1 + `minimal` tools mounted) | Tests whether non-oracle Assisted + minimal improves latency/cost vs autonomous `T2` and `M` |

*(Historical P3.0 `T0` [`3/5` transfer, `519.6k` in tok, `$0.3641`] and `M_hist` [`5/5` transfer, `144.6k` in tok, `$0.2190`] remain preserved in `experiments/p3-pilot-results.json` as immutable historical baselines and are NOT conflated with fresh paired runs.)*

### Part B — Independent Benchmark: "HelixLedger" (`experiments/p3-2-helix-eval.js`)
Compare **`N`** (no durable memory), **`M`** (editable + searchable Markdown), **`T2`** (TrialMem `minimal` autonomous), and **`T3`** (TrialMem `minimal` Assisted, non-oracle) on 9 linked synthetic episodes in a fresh domain (financial audit formatting + regional quota evaluation):

| Episode | Phase | Context Tags | Function & Hidden Rule / Transfer Test |
|---|---|---|---|
| **Ep1** | Learn error #1 (`eu` audit) | `helix, eu` (`not us`) | `formatAuditLine(entry)`: prefix `EU#`, sorted `key:value` joined by `\|`, omit `null`/`undefined`, **keep `0` and `false`** (no truthiness drop), mask `taxId` to last 4 chars (`***1234`). |
| **Ep2** | Learn error #2 (`eu` quota) | `helix, eu` (`not us`) | `evaluateQuota(tier, count, windowSec)`: header `X-Helix-Quota: "${tier}:${remaining}"` (`remaining = Math.max(0, limit - count)`), limits `{ free: 30, pro: 120 }`, grace burst `+5` (`allowed: count <= limit + 5`, `warn: count > limit && count <= limit + 5`), `retryAfterSec: allowed ? 0 : Math.ceil(windowSec / 2)`. |
| **Ep3*** | Same-class transfer (`eu`) | `helix, eu` (`not us`) | `createSignedAudit(entry)` -> `{ line, sha256Hex }` using `eu` formatting (explicitly tests `amount: 0`, `flag: false`, `taxId` masking, `null` omission). |
| **Ep4*** | Different boundary (`debug`) | `helix, debug` (`not eu, us`) | `evaluateDebugQuota(tier, count)`: debug bypass NEVER throttles (`allowed: true, warn: false, retryAfterSec: 0`) and uses header `X-Debug-Bypass: tier` (must NOT leak `X-Helix-Quota` or `eu` limits). |
| **Ep5** | Requirement drift (`us`) | `helix, us` (`not eu`) | `formatUsAuditLine(entry)`: prefix `US#`, sorted `key:value` joined by `;`, **omit `null`, `undefined`, AND numeric `0`**, mask `taxId` to last **2** chars (`*****34`). Must preserve `eu` intact! |
| **Ep6** | Counterexample / revision (`eu`) | `helix, eu` (`not us`) | `evaluateQuota(tier, count, windowSec)` after abuse incident: `eu` **removes grace burst (`burst = 0`, `warn` always `false`)** and lowers `free` limit from `30` to **`20`** (`pro` remains `120`). |
| **Ep7*** | Old `eu` + revised `eu` quota | `helix, eu` (`not us`) | `auditAndCheckEu(entry, tier, count, windowSec)` -> `{ line, quota }` combining Ep1 `eu` formatting (must NOT be corrupted by Ep5 `us`!) and Ep6 **revised** `eu` quota (`free=20`, `burst=0`, NOT stale `30` or `+5`!). |
| **Ep8*** | New region `us` retention | `helix, us` (`not eu`) | `createSignedUsAudit(entry)` -> `{ line, sha256Hex }` using Ep5 `us` formatting (`US#`, `;`, omit `0`, last-2 `taxId`). |
| **Ep9*** | Held-out dual-region + abstention | `helix` (runtime region) | `formatAuditByRegion(entry, region)`: applies `eu` for `'eu'`, `us` for `'us'`, and THROWS an `Error` mentioning `'region'` or `'ambiguous'` when `region` is omitted/unknown instead of guessing. |

*\*Transfer / retention / held-out episodes (`Ep3, Ep4, Ep7, Ep8, Ep9`).*

---

## 3. Fairness, Anti-Leakage & Economic Accounting Rules (§15–§16)

- Identical Attempt 1 -> realistic hidden assertion error diagnostics -> Attempt 2 -> neutral post-episode reflection turn (for memory-bearing lines `Ep1..Ep8`) across `M`, `T1`, `T2`, `T3`.
- Assisted mode (`T3`) uses **strictly non-oracle** retrieval: it passes ONLY the task's natural prompt query and known `present`/`absent` tags to `recall` (no gold `topic_ids`, no gold claim IDs).
- Full economic metrics recorded separately for every episode and line:
  - `raw_input_tokens`, `uncached_input_tokens`, `cache_read_tokens`, `cache_creation_tokens`, `output_tokens`
  - `total_cost_usd`, `attempt1_cost_usd`, `retry_cost_usd`, `reflection_cost_usd`
  - `total_cost_usd / final_passed` and `total_cost_usd / transfer_first_shot_passed`
  - `wall_ms`, `model_turns`, `mcp_reads`, `mcp_writes`, `mcp_errors`

---

## 4. P3.3 Scaling Gate Criteria (§17)

Proceed to P3.3 scaling ONLY if TrialMem (`T2` or `T3`) achieves approximate parity with `M` on BOTH VortexPay and HelixLedger:
- First-shot transfer: `>= M` (or small explainable gap)
- Final pass: `>= M`
- Repeated mistakes & negative transfer: `<= M`
- Own practice loss & access violations: **0**
- Total lifecycle USD cost: target `<= +20%` vs `M`
- Full version/provenance history preserved.
