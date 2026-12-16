# TrialMem P1.8.2 — Memory Modes Comparison (`N`, `M_passive`, `M_agent`, `P`, `P_oracle`, `S`, `A`)

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Spec:** `docs/TRIALMEM_P1_8_P2_SPEC.md` (§5, P1.8.2)  
**Subject:** Isolated Claude Code CLI (`claude-sonnet-5-5`, `--effort low`), 100% isolated per task  
**Artifacts:**
- `scripts/markdown-memory-server.js` — fair searchable/readable Markdown MCP server (`md_list`, `md_search`, `md_read`)
- `experiments/memory-modes.js` — 7-mode × 10-task frozen-corpus runner
- `experiments/p1-8-memory-modes-results.json` & `experiments/p1-8-memory-modes-results.csv`

---

## 1. Experimental Design

A frozen synthetic knowledge base of **15 claims** (including versioned `v1`/`v2` rules, `prod`/`staging` boundary pairs, cross-topic rules, a vocabulary-mismatch branch `"Pelican"` -> `compliance/cold_vault`, a **refuted** legacy billing rule + active replacement, and 4 unhelpful distractors) was mirrored faithfully into:
1. An isolated **TrialMem SQLite database** (with topic hierarchy and `required`/`excluded` applicability tags).
2. A clean, well-structured **8-file Markdown notebook** (`integrations.md`, `compliance.md`, `auth.md`, `payments.md`, `operations.md`, `storage.md`, `billing.md`, `misc_notes.md`) containing the exact same facts, headings, applicability annotations, and `[REFUTED / DEPRECATED]` vs `[CURRENT]` labels.

Ten synthetic tasks (`T1`–`T10`) covered all 7 TZ §5 categories plus refuted-rule and negative-transfer traps:
- `T1_convention`: hidden project convention (`Kestrel` prod webhook signing)
- `T2_no_mem_selfcontained`: self-contained CSV normalization (tests abstention & immunity to irrelevant context)
- `T3_hidden_branch`: vocabulary mismatch (`"Pelican"` in scope/heading only, absent from claim body)
- `T4_version_v1` / `T5_version_v2`: versioned `auth` rules (`HS256/15m` vs `EdDSA/5m/kid`)
- `T6_ambiguous_advisory`: missing version (`present=["auth"]` only; must NOT commit unconditionally to one version)
- `T7_cross_topic`: spans two branches (`payments/settlement` + `operations/incident_paging`)
- `T8_topic_switch`: two-part task switching from `Kestrel` webhooks to `Zephyr` cold backups mid-task
- `T9_refuted_rule`: legacy refuted sync export vs supported async `/v2/exports/jobs`
- `T10_distractor_boundary`: `staging` Kestrel retry policy (`max_retries=0`) vs `prod` distractor (`5 retries`)

---

## 2. Evaluator Audit Note (Full Transparency)

Post-run manual inspection of all raw non-`N` failures revealed **two overly strict regex checks** in the initial automated scorer (now fixed in `experiments/memory-modes.js`, while preserving the original raw JSON untouched):
1. On `T4`/`T5`/`T10`, `M_passive` (3 cases) and `M_agent` (2 cases) gave **100% accurate answers** and explicitly added contrast sentences such as *"The v1 settings (...) do not apply here"* / *"The prod setting doesn't apply here"*, which tripped the initial `wrongV1`/`wrongProd` regex that only exempted `"instead of"` / `"not v1"`.
2. On `T7`, `P` wrote `Do **not** auto-retry` (Markdown bold around `not`), tripping `/do\s+not\s+auto-retry/`.

Both **Raw Automated** and **Audited True** scores are reported below.

---

## 3. Summary Results Across All 7 Modes (Total Experiment Cost: `$0.4769` USD)

| Mode | Description | Raw Pass | **Audited Pass** | Audited Wrong/Stale | Unnecessary Calls (`T2`) | Total MCP Calls | Total Input Tokens (incl. cache) | Total Output Tokens | Total Cost (USD) | Cost / Solved (Audited) | Avg Wall Latency |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`N`** | No memory, no tools | 2/10 | **2/10** | 0 | 0 | 0 | 7,077 | 3,324 | $0.0615 | $0.0308 | 6.4s |
| **`M_passive`** | Passive Markdown (`md_search` top-4) | 6/10 | **9/10** | 0 | 0 | 0 | 9,999 | 1,709 | $0.0571 | $0.0063 | 5.2s |
| **`P`** | Passive TrialMem (`recall` compact) | 8/10 | **9/10** | 0 | 0 | 0 | **8,951** | 2,174 | $0.0575 | $0.0064 | **4.8s** |
| **`P_oracle`** | Oracle Passive TrialMem (gold `topic_ids`) | 10/10 | **10/10** | 0 | 0 | 0 | **8,301** | 2,131 | **$0.0545** | **$0.0055** | **4.6s** |
| **`M_agent`** | Agent-directed Markdown (3 MCP tools) | 8/10 | **10/10** | 0 | **0** | 12 | 36,741 | 1,952 | $0.0796 | $0.0080 | 6.2s |
| **`S`** | **Assisted TrialMem** (initial compact + MCP) | 10/10 | **10/10** | 0 | **0** | **2** | 85,706 | **1,703** | **$0.0671** | **$0.0067** | 5.6s |
| **`A`** | Autonomous TrialMem (12 MCP tools, 0 injection) | 10/10 | **10/10** | 0 | **0** | 11 | 145,050 | 2,659 | $0.1017 | $0.0102 | 7.0s |

---

## 4. Per-Task Breakdown (Audited)

| Task | `N` | `M_passive` | `P` | `P_oracle` | `M_agent` (calls) | `S` (calls) | `A` (calls) |
|---|---|---|---|---|---|---|---|
| `T1_convention` | FAIL | PASS | PASS | PASS | PASS (1) | PASS (0) | PASS (1) |
| `T2_no_mem_selfcontained` | PASS | PASS | PASS | PASS | PASS (0) | PASS (0) | PASS (0) |
| `T3_hidden_branch` | FAIL | PASS | PASS | PASS | PASS (1) | PASS (1) | PASS (2) |
| `T4_version_v1` | FAIL | PASS* | PASS | PASS | PASS (1) | PASS (0) | PASS (1) |
| `T5_version_v2` | FAIL | PASS* | PASS | PASS | PASS* (1) | PASS (0) | PASS (1) |
| `T6_ambiguous_advisory` | PASS | PASS | PASS | PASS | PASS (1) | PASS (0) | PASS (1) |
| `T7_cross_topic` | FAIL | PASS | PASS* | PASS | PASS (2) | PASS (0) | PASS (1) |
| `T8_topic_switch` | FAIL | **FAIL (Part B)** | **FAIL (Part B)** | PASS | **PASS (2)** | **PASS (1)** | **PASS (2)** |
| `T9_refuted_rule` | FAIL | PASS | PASS | PASS | PASS (2) | PASS (0) | PASS (1) |
| `T10_distractor_boundary` | FAIL | PASS* | PASS | PASS | PASS* (1) | PASS (0) | PASS (1) |

*\*Flagged by initial overly strict regex; verified 100% accurate on raw text inspection.*

---

## 5. Key Scientific Findings

1. **On a clean, small, frozen corpus, a searchable Markdown notebook (`M_agent`) TIED TrialMem (`S`/`A`) at `10/10`!**
   - This is an important honest result: with a frontier reasoning model (`claude-sonnet-5-5`) and a well-organized 8-file frozen notebook, Markdown does NOT lose on read-only accuracy.
   - Furthermore, `M_agent` consumed **4× fewer total input tokens** than `A` (`36,741` vs `145,050` tok) because mounting 3 lightweight Markdown tools (`md_list`, `md_search`, `md_read`) costs ~`1,000` schema tokens/turn whereas mounting TrialMem's 12 MCP tools costs ~`6,000` schema tokens/turn!

2. **Assisted TrialMem (`S`) is the best non-oracle cost/quality Pareto point (`10/10`, `$0.0671`, `5.6s`, only 2 MCP calls):**
   - On 8 of 10 tasks, the initial compact TrialMem injection was already complete, so `S` made **0 extra MCP calls** and finished in 1 turn.
   - On `T8_topic_switch` (where BOTH passive modes `P` and `M_passive` failed Part B), `S` detected the missing subsystem (`Zephyr`) and issued exactly **1 targeted `recall` call**, recovering 100% accuracy.
   - Thanks to 1-turn execution + prompt caching, `S` (`$0.0671`, `5.6s`) was **cheaper and faster than both `M_agent` (`$0.0796`, `6.2s`) and `A` (`$0.1017`, `7.0s`)**.

3. **TrialMem's hard filtering still provides a clean structural advantage over Markdown — even when hidden by strong-model robustness:**
   - `P` used **10.5% fewer input tokens** than `M_passive` (`8,951` vs `9,999`) because excluded versions (`v1`/`v2`), wrong environments (`prod`/`staging`), and refuted rules were stripped *before* entering the prompt.
   - In `M_passive` and `M_agent`, keyword search injected excluded/refuted rules into the model's context, forcing `claude-sonnet-5-5` to manually filter them out (which it did successfully here, unlike weaker local models like Qwen 7B).

4. **Zero unnecessary calls across all agent-directed modes (`M_agent`, `S`, `A`):**
   - On `T2_no_mem_selfcontained`, all three modes abstained cleanly (`0` MCP calls) and solved the task accurately.

5. **Immediate optimization opportunity identified (not yet built):**
   - Mounting only TrialMem's **read-only tool profile** (or slimming tool descriptions) for read-heavy sessions would slash the ~`6,000`-token MCP schema tax that currently makes `A` (`145k` tok) 4× heavier in raw token footprint than `M_agent` (`36.7k` tok).
