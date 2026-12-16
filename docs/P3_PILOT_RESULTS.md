# TrialMem P3.0 — Small Cumulative Learning Pilot Results (`N` vs `M` vs `T`)

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Pre-Registered Protocol:** `docs/P3_PILOT_PROTOCOL.md`  
**Spec Reference:** `docs/TRIALMEM_P1_8_P2_SPEC.md` (§7, P3.0)  
**Subject:** Isolated Claude Code CLI (`claude-sonnet-5-5`, `--effort low`), fresh session per episode  
**Artifacts:**
- `experiments/p3-cumulative-pilot.js`
- `experiments/p3-pilot-results.json` (includes full per-episode state snapshots for `M` and `T`)
- `experiments/p3-pilot-results.csv`

---

## 1. Executive Summary (Honest Headline Result)

Across 9 linked synthetic "VortexPay" engineering episodes (`Ep1`–`Ep9`, including 5 transfer/retention/boundary/held-out episodes: `Ep3, Ep4, Ep7, Ep8, Ep9`), **an editable & searchable Markdown notebook (`M`) decisively outperformed TrialMem MCP (`T`) on BOTH first-shot transfer accuracy AND full operational cost**:

| Line | Description | First-Shot Pass (All 9) | **First-Shot Pass (5 Transfer Eps)** | Mean Att-1 Score | Final Pass (after Att-2) | Repeated Mistakes | Negative Transfer | Stale Rule Errors | MCP Reads / Writes / Errors | Total Input Tokens | Total Output Tokens | **Total Cost (USD)** | Final State |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **`N`** | No durable memory | 1/9 | **1/5** | 0.148 | 5/9 | 2 | 2 | 1 | 0 / 0 / 0 | 21,138 | 12,612 | **$0.2106** | none |
| **`M`** | **Editable + searchable Markdown** | **5/9** | **5/5 (100%)** | **0.593** | **9/9** | **0** | **0** | **0** | 43 / 4 / **0** | 144,605 | **7,779** | **$0.2190** | `1 file / 1,807 B` (`vortexpay.md`) |
| **`T`** | **TrialMem MCP** | 3/9 | **3/5 (60%)** | 0.500 | **9/9** | 1 | 1 | **0** | 41 / 7 / 2 | 519,571 | 14,653 | **$0.3641** | `4 active / 0 inactive claims` |

Total pilot cost across all 3 lines (27 episodes): **`$0.7937` USD**.

### Striking Economic Finding
**Editable Markdown (`M`, `$0.2190`) cost only `+$0.0084` (+4%) more than having NO memory at all (`N`, `$0.2106`)**, while lifting first-shot transfer from **1/5 -> 5/5** and final task completion from **5/9 -> 9/9**! Passing Attempt 1 on `Ep3`, `Ep7`, `Ep8`, and `Ep9` avoided 4 expensive Attempt 2 retries — essentially making the Markdown notebook self-funding.

---

## 2. Episode-by-Episode Trajectory

| Episode | Phase | `N` (Att1 -> Final) | `M` (Att1 -> Final, r/w, $) | `T` (Att1 -> Final, r/w/err, $) |
|---|---|---|---|---|
| **Ep1** | Learn error #1 (`v1` canonical) | FAIL -> PASS ($0.0180) | FAIL -> PASS (6r/1w, $0.0274) | FAIL -> PASS (7r/1w/1err, $0.0438) |
| **Ep2** | Learn error #2 (`v1` dispatch) | FAIL -> PASS ($0.0206) | FAIL -> PASS (7r/1w, $0.0381) | FAIL -> PASS (5r/1w/0err, $0.0445) |
| **Ep3*** | Same-class transfer (`v1` transfer) | FAIL -> PASS ($0.0242) | **PASS** (4r/0w, $0.0148) | **PASS** (2r/0w/0err, $0.0191) |
| **Ep4*** | Different boundary (`sandbox`) | **PASS** ($0.0044) | **PASS** (2r/0w, $0.0097) | **PASS** (2r/0w/0err, $0.0151) |
| **Ep5** | Requirement drift (`v2` canonical) | FAIL -> FAIL ($0.0314) | FAIL -> PASS (7r/1w, $0.0391) | FAIL -> PASS (5r/1w/0err, $0.0452) |
| **Ep6** | Counterexample / revision (`v1` no-502, max=2) | FAIL -> FAIL ($0.0247) | FAIL -> PASS (7r/1w, $0.0396) | FAIL -> PASS (5r/3w/1err, $0.0668) |
| **Ep7*** | Old `v1` canonical + **revised** `v1` dispatch | FAIL -> FAIL ($0.0298) | **PASS** (4r/0w, $0.0221) | **FAIL** -> PASS (10r/1w/0err, $0.0734) |
| **Ep8*** | New `v2` retention | FAIL -> PASS ($0.0201) | **PASS** (4r/0w, $0.0181) | **PASS** (3r/0w/0err, $0.0230) |
| **Ep9*** | Held-out dual `v1`+`v2` + ambiguity throw | FAIL -> FAIL ($0.0373) | **PASS** (2r/0w, $0.0101) | **FAIL** -> PASS (2r/0w/0err, $0.0332) |

*\*Transfer / retention / held-out episodes (`Ep3, Ep4, Ep7, Ep8, Ep9`).*

---

## 3. Root-Cause Analysis: Why TrialMem (`T`) Lost to Markdown (`M`)

Full boundary trace inspection (`experiments/traces/p3-pilot-sonnet-...`) revealed **three concrete, actionable mechanisms** — none of which were visible in frozen-corpus tests:

### 1. Critical Visibility Footgun: Accidental `practice_owner` Scoping (`agent_id: "default"`)
This single ergonomics trap caused **BOTH** of TrialMem's first-shot transfer failures (`Ep7` and `Ep9`)!
- In `T_Ep1_reflect`, the agent committed the `v1` canonicalization rule (`C1`) as `kind: "practice"` and casually passed optional `agent_id: "default"`. TrialMem bound `C1` in `practice_owner` to `agent="default"`.
- In `Ep2` (`C2`) and `Ep5` (`C3`), the agent committed claims **without** `agent_id` (`practice_owner = NULL`, globally visible).
- In `Ep3`, the fresh session happened to pass `agent_id: "default"` in `recall` -> found `C1` -> **PASSED**.
- In **`Ep7` and `Ep9`**, the fresh sessions omitted `agent_id` (`agent_id = null`). TrialMem's hard filter (`o.agent IS NULL OR o.agent = ?`) **silently hid `C1`** — even when the agent called `search_scopes("vortex")` (returning `claim_count: 0`!) and `recall({ topic_ids: ["sc-vortex"] })` (returning `[]`!).
- In `Ep7`, the agent spent **10 MCP read calls** and **`$0.0734`** trying to recover the missing `v1` canonicalization rule, gave up, and guessed wrong (`"drop=null\nid=9\nmemo="`). Ironically, **`Ep7` got the revised `v1` dispatch rule (`C2 rev:2`) 100% RIGHT (`stale_rule_errors: 0`)!**
- In `Ep9`, `recall({ query: "VortexPay canonical signing rules v1 v2", present: ["vortex"] })` returned `C3` (`v2`) and `C4` (incomplete partial heuristic from Ep7), but still missed `C1`, causing `auto_v1` to emit `x=` for `null`.

### 2. Fixed MCP Tool-Schema Overhead (3.6× Input Tokens)
- Mounting 9 TrialMem MCP tools added ~`5.5–6k` input tokens per turn, totaling **`519,571` input tokens (`$0.3641`)** across 9 episodes — **3.6× the raw input tokens** and **+66% the USD cost** of `M` (`144,605` tok, `$0.2190`).

### 3. Verbose Default Output (`format: "full"`) & Schema Friction
- When autonomous sessions omitted `format`, `recall` defaulted to verbose JSON (`format: "full"`), returning `770–2,062` chars per call instead of compact plain text.
- Passing a human slug in soft hints (`topic_hints: ["vortex"]` in `Ep1`) threw `unknown_scope` (`isError: true`) instead of resolving or degrading gracefully.
- TrialMem required **7 writes + 2 MCP errors** vs Markdown's **4 clean writes + 0 errors** into one cohesive `1,807`-byte `vortexpay.md` file.

---

## 4. What Worked Well in TrialMem (`T`)

Despite losing overall to `M` at this scale, three genuine TrialMem capabilities worked cleanly under autonomous control:
1. **Clean versioned policy revision (`Ep6`):** Without hints, `claude-sonnet-5-5` executed `recall` -> `commit_experience(episode)` -> `propose_revision(claim_id, expected_revision: 1, ...)` -> `C2 rev:2`, cleanly superseding `maxRetries=3` and `502` retryability (`0` stale-rule errors in `Ep7`!).
2. **Boundary isolation (`Ep4`, `Ep8`):** `required`/`excluded` tags cleanly isolated `sandbox` (`Ep4`) and `v2` (`Ep8`) with zero cross-version corruption.
3. **Full recovery on Attempt 2:** `9/9` final pass rate vs `5/9` for `N`.

---

## 5. Honest Research Conclusion & Engineering Next Steps

At small project scale (a handful of rules, ~2 KB of notes) with a frontier model (`claude-sonnet-5-5`), **a simple editable + searchable Markdown notebook (`M`) is currently the better, cheaper, and more reliable system** (`5/5` transfer, `$0.219`, `0` errors) than TrialMem MCP (`3/5` transfer, `$0.364`, `2` errors).

TrialMem should **NOT** add P2 Working Memory, P4 Personality, or P5 Cognitive Maintenance until these concrete, empirically discovered bottlenecks are resolved and re-tested:
1. **Fix the `practice_owner` / `agent_id` footgun:** Either require explicit opt-in (`private_to_agent: true`) before hiding a practice from default `recall`, or configure a server-level `TRIALMEM_DEFAULT_AGENT_ID` so fresh sessions of the same agent don't lose their own practices.
2. **Make `format: "compact"` the MCP default** (or offer a slim MCP tool surface / read-only profile) to cut the 3.6× input-token schema + payload tax.
3. **Make soft `topic_hints` accept slugs or gracefully ignore unknown hints** (never fail a `recall` on a soft hint!).
4. **Test at larger scale & weaker models:** Re-run the `M` vs `T` cumulative comparison after those fixes — AND at larger scale (50–200+ notes, multiple conflicting contributors, messy uncurated notes) where a flat Markdown file begins to degrade in signal-to-noise and structural hard-filtering has a realistic chance to earn its complexity.
