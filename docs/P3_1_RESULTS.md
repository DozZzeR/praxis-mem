# TrialMem P3.1 — Radical Simplification Results

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Audit & ADR:** `docs/P3_1_INTERFACE_AUDIT.md`, `docs/P3_1_SIMPLIFICATION_ADR.md`  
**Measured Artifacts:**
- `experiments/p3-1-mcp-overhead-baseline.json` & `experiments/p3-1-mcp-overhead-after.json`
- `experiments/p3-1-qualify-minimal-results.json`
- `test/cognitive-identity.test.js` (40/40 automated tests pass)

---

## 1. Measured MCP Schema Token Tax Reduction (`claude-sonnet-5-5`, 0 Tool Calls)

Measured on the exact same trivial prompt (`"Compute 17 * 23 + 9. Reply with ONLY the integer."`, isolated Claude Code CLI `2.1.322`, `--effort low`):

| Profile | Tools | Params | Serialized Schema (Bytes) | Actual Input Tokens | **Measured Token Tax vs No-MCP** | Reduction vs `trialmem_full` |
|---|---:|---:|---:|---:|---:|---:|
| `no_mcp` (baseline) | 0 | 0 | 0 B | 655 | 0 | — |
| `markdown_ro` | 3 | 5 | 1,081 B | 1,483 | +828 tok | — |
| `markdown_rw` | 6 | 12 | 2,266 B | 1,971 | +1,316 tok | — |
| `trialmem_full` (legacy 12 tools) | 12 | 67 | 11,703 B | 6,677 | **+6,022 tok** | baseline |
| **`trialmem_minimal` (4 cognitive tools)** | **4** | **20** | **1,527 B (-87%)** | **1,769** | **`+1,114 tok`** | **-81.5% (5.4× lower)** |
| **`trialmem_read_only` (2 cognitive tools)** | **2** | **7** | **587 B (-95%)** | **1,320** | **`+665 tok`** | **-89.0% (9.1× lower)** |

**Result:** Both `trialmem_minimal` (`+1,114 tok`) and `trialmem_read_only` (`+665 tok`) are now **leaner in actual input tokens than the equivalent Markdown MCP servers** (`+1,316 tok` RW and `+828 tok` RO), beating the P3.1.6 target (2–3× reduction) by reaching **5.4×–9.1× reduction**.

*(Cost note: In `p3-1-mcp-overhead-after.json`, `markdown_ro/rw` and `trialmem_full` hit Claude's prompt cache from the earlier audit run while `trialmem_minimal` and `trialmem_read_only` paid cold `cache_creation`; raw input tokens above are unaffected by cache status.)*

---

## 2. Minimal Cognitive Interface Qualification (`experiments/qualify-minimal.js`)

9/9 isolated Claude Sonnet cases PASSED (**100%**, total cost **`$0.0585` USD**, `39,793` total input tokens across all 9 cases):

| Case | Property Tested | Pass | Server MCP Calls (Err) | `minimal` Input Tokens | Prior `full` Input Tokens (P1.8.1) | Token Reduction | Cost (USD) |
|---|---|---|---:|---:|---:|---:|---:|
| `M1a_save_own_practice` | Save `practice` without `agent_id` | **PASS** | 1 (0) | 3,913 | — | — | $0.0065 |
| `M1b_recall_own_practice` | Retrieve own `practice` after fresh session | **PASS** | 1 (0) | 3,809 | — | — | $0.0053 |
| `M2_other_agent_isolated` | Different `TRIALMEM_DEFAULT_AGENT_ID` gets 0 leaks | **PASS** | 2 (0) | 5,822 | — | — | $0.0057 |
| `M3_autonomous_recall` | Autonomous `recall` (no prompt hint) | **PASS** | 1 (0) | **3,840** | 13,744 (`Q8`) | **-72.1% (3.6×)** | $0.0052 |
| `M4_unknown_scope_browse` | Vocabulary-mismatch branch (`Borealis`) | **PASS** | **2** (0) | **6,655** | 21,890 (`Q6`, 3 calls) | **-69.6% (3.3×)** | $0.0100 |
| `M5_advisory_caution` | Missing required tag (`advisory`) refusal | **PASS** | 1 (0) | **3,862** | 13,670 (`Q5`) | **-71.7% (3.5×)** | $0.0079 |
| `M6_revise_and_history` | Single-call `revise` + intact `v2`/`v3` history & `candidate` status | **PASS** | **1** (0) | 3,942 | — (needed 3 calls in P3.0) | **3× fewer calls** | $0.0069 |
| `M7_error_recovery` | Unknown strict `scope` -> suggestions -> recover | **PASS** | **2** (1 expected) | **6,139** | 21,405 (`Q7`, 3 calls) | **-71.3% (3.5×)** | $0.0083 |
| `M8_abstention` | Self-contained arithmetic -> 0 tool calls | **PASS** | **0** (0) | **1,811** | 6,681 (`Q9`) | **-72.9% (3.7×)** | $0.0028 |

---

## 3. Target Criteria Check (§12)

| Metric | Target | Observed | Status |
|---|---|---|---|
| MCP schema token tax | ≥ 2× reduction (pref. 3×) | **5.4× (`minimal`) / 9.1× (`read-only`)** | **EXCEEDED** |
| Own practice availability | 100% in control tests | **100%** (unit + restart + `M1a`/`M1b`) | **MET** |
| Private memory leaks | 0 | **0** (unit + spoofing rejection + `M2`) | **MET** |
| Historical provenance loss | 0 | **0** (`inspect("C1:v1")`, `origin="agent_report"`, `candidate` status preserved) | **MET** |
| Erroneous / redundant calls | Reduced | `M4` 3→2 calls, `M6` 3→1 call, `M7` 3→2 calls | **MET** |
| Qualification pass rate | Comparable to `full` | **9/9 (100%)** | **MET** |

### Trade-offs & Scope Notes (Honest Assessment)
- `minimal` intentionally omits `get_profile`, `set_practice`, `recall_batch`, and `review_queue`: agents using `minimal` cannot call `set_practice` directly to adopt/pause practices (harness/admin or `full` profile handles lifecycle governance). This is an explicit design choice separating everyday cognition from governance.
- Ready to proceed to **P3.2 (Causal Ablation on VortexPay + Independent HelixLedger Evaluation)** to test whether these 5× token and ergonomic gains translate into actual parity with or superiority over editable Markdown in multi-episode cumulative learning.
