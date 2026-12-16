# TrialMem P3.1.0 — Cognitive Load & MCP Schema Overhead Audit

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Spec Reference:** P3.1.0 (§6)  
**Measurement Script:** `experiments/audit-mcp-overhead.js`  
**Raw Data:** `experiments/p3-1-mcp-overhead-baseline.json`  
**Subject Model:** Isolated Claude Code CLI `2.1.322`, `claude-sonnet-5-5` (`--effort low`), identical trivial task (`"Compute 17 * 23 + 9. Reply with ONLY the integer."`, 0 tool calls made).

---

## 1. Measured Token Tax: Baseline vs Markdown vs TrialMem `full`

Serialized JSON schema bytes and **actual measured Claude API input tokens** are reported separately below:

| Profile | Tools Mounted | Total Parameters | Serialized Schema (Bytes) | Actual Input Tokens | **Measured Token Tax vs No-MCP** | Uncached Turn Cost (USD) |
|---|---:|---:|---:|---:|---:|---:|
| **No MCP (baseline)** | 0 | 0 | 0 B | 655 | **0** | $0.00265 |
| **Markdown `read-only`** | 3 | 5 | 1,081 B | 1,483 | **+828 tok** | $0.00596 |
| **Markdown `read-write`** | 6 | 12 | 2,266 B | 1,971 | **+1,316 tok** | $0.00791 |
| **TrialMem `full` (current)** | **12** | **67** | **11,703 B** | **6,677** | **+6,022 tok** | **$0.02673** |

### Headline Audit Findings
1. **TrialMem `full` imposes a `+6,022` input-token tax on every turn** — **4.6× higher than editable Markdown (`+1,316` tok)** and **7.3× higher than read-only Markdown (`+828` tok)**, even when zero memory tools are called.
2. **Schema bloat ratio:** `11,703 B` across 12 tools / 67 parameters translates to `~0.51` Claude tokens per byte of JSON Schema (primarily due to repeated Unicode tag regexes `^[\p{L}\p{N}_./-]{1,64}$`, `additionalProperties: false`, nested `claim`/`evidence`/`episode` objects, and long domain-specific descriptions).
3. In a multi-turn cumulative task (P3.0: 9 episodes × 2–4 turns), this fixed schema tax was the single largest contributor to TrialMem's **3.6× higher total input tokens** (`519,571` vs `144,605` for Markdown).

---

## 2. Per-Tool Inventory, Usage Frequency & Classification (`trialmem_full`)

Usage frequencies aggregate all verified server-side MCP calls across P1.8.1 (`Q0–Q10b × 2`), P1.8.2 (`S` & `A`), and P3.0 (`T` across 9 episodes): **83 total calls**.

| Tool | Schema Size (Bytes) | Params (Req) | P1.8.1 + P1.8.2 Calls | P3.0 Calls | Total Calls | Category | Needed by Everyday Agent? | Action in P3.1 |
|---|---:|---:|---:|---:|---:|---|---|---|
| `commit_experience` | **2,095 B** | 8 (1) | 0 | 5 | 5 | Everyday write (over-complex) | Yes — via simplified facade | Replace in `minimal` with flat `remember` |
| `propose_revision` | **1,641 B** | 8 (6) | 0 | 2 | 2 | Periodic revision (over-complex) | Yes — via simplified facade | Replace in `minimal` with flat `revise` |
| `add_evidence` | **1,422 B** | 7 (7) | 0 | 0 | **0** | Periodic / domain | Folded into `revise` | Keep in `full`/`admin`; fold contest/update into `revise` |
| `recall` | **1,417 B** | 13 (0) | 28 | 35 | **63** | Everyday read | **Essential** | Slim to 5 flat params + `compact` default + natural `scope` |
| `recall_batch` | **1,288 B** | 5 (1) | 0 | 0 | **0** | Harness / batch diagnostic | **No** | Keep in `full`/`admin` only |
| `set_practice` | **755 B** | 6 (5) | 0 | 0 | **0** | Administrative / P4 profile | **No** | Keep in `full`/`admin` only |
| `get_profile` | **727 B** | 4 (1) | 0 | 0 | **0** | Session hook / P4 profile | **No** (harness-driven) | Keep in `full`/`admin` only |
| `list_scopes` | **672 B** | 6 (0) | 2 | 0 | 2 | Navigation (mergeable) | Periodic | Fold root/child browse into `recall` (`scope` omitted or `"*"`) |
| `describe_scope` | **533 B** | 4 (1) | 0 | 0 | **0** | Diagnostic / navigation | **No** | Keep in `full`/`admin` only |
| `search_scopes` | **446 B** | 3 (1) | 4 | 4 | 8 | Navigation (mergeable) | Periodic | Resolve natural `scope` inside `recall` + return candidates on ambiguity |
| `inspect` | **418 B** | 2 (1) | 1 | 1 | 2 | Provenance inspection | Optional / periodic | Keep as slim 4th tool (`id` accepts `C1` or `C1:v1`) |
| `review_queue` | **289 B** | 1 (0) | 0 | 1 | 1 | Administrative review | **No** | Keep in `full`/`admin` only |
| **TOTAL** | **11,703 B** | **67 (24)** | **35** | **48** | **83** | — | — | Target `minimal`: **4 tools, < 2,000 B** |

---

## 3. Cognitive Friction Observed in P3.0 Beyond Raw Token Tax

1. **Identity leak / accidental invisibility:** Optional `agent_id` appeared on **6 separate tools** (`commit_experience`, `set_practice`, `recall`, `recall_batch`, `list_scopes`, `search_scopes`, `describe_scope`, `get_profile` — actually 8!). Passing `"default"` once during write (`Ep1`) and omitting it during later reads (`Ep7`, `Ep9`) silently hid the agent's own practice `C1`.
2. **Domain-internal write friction:** To revise `C2` in `Ep6`, the agent had to orchestrate 3 separate calls (`recall` -> `commit_experience(episode)` -> `propose_revision(claim_id, expected_revision, full claim, evidence array)`), whereas Markdown needed 1 `md_replace` call.
3. **Verbose default output:** `recall` defaulted to `format: "full"` (raw JSON with UUIDs, scores, and evidence arrays), returning 770–2,062 chars per call whenever the agent omitted `format`.
4. **Rigid scope IDs on soft hints:** Passing a natural name like `topic_hints: ["vortex"]` threw `unknown_scope` instead of resolving by slug/alias or degrading cleanly.
