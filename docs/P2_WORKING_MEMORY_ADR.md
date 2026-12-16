# ADR-03 (P2.0): Minimal Working Memory — Decision Gate

**Date:** 2026-12-16  
**Status:** **DEFERRED** (do NOT implement stateful Working Memory yet)  
**Branch:** `retrieval-v2`  
**Spec Reference:** `docs/TRIALMEM_P1_8_P2_SPEC.md` (§6, P2.0)  
**Evidence Basis:** `docs/P1_8_AGENT_CAPABILITY.md` (P1.8.1) & `docs/P1_8_MEMORY_MODES.md` (P1.8.2)

---

## 1. Decision Context

The P2.0 specification explicitly gated Working Memory behind empirical evidence from P1.8.2:
> *"Working Memory is justified ONLY if P1.8.2 demonstrates at least one of:*
> 1. *Repeated requests for the same claims across multi-step tasks;*
> 2. *Loss of context during mid-task topic switching;*
> 3. *Influence of stale context from an earlier subtask on a new topic;*
> 4. *Significant token waste from manual context packing."*

---

## 2. Empirical Evidence from P1.8.2

| Gate Criterion | Observed in P1.8.2 (`claude-sonnet-5-5`) | Justifies Stateful Working Memory? |
|---|---|---|
| **1. Repeated requests for same claims** | **NO.** Autonomous mode (`A`) made 1 `recall` per single-topic task and 2 *distinct* `recall` calls on `T8_topic_switch` (`Kestrel` + `Zephyr`). Assisted mode (`S`) made only **2 MCP calls total across all 10 tasks**. | **No** |
| **2. Context loss on mid-task topic switch** | **NO (for tool-enabled modes).** Only pure Passive modes (`P`, `M_passive`, no tools) failed Part B of `T8_topic_switch`. Stateless `S` (1 call), `A` (2 calls), and `M_agent` (2 calls) all solved `T8_topic_switch` at **100% (`1.00`)**. | **No** |
| **3. Stale context interference across subtasks** | **NO.** Zero wrong/stale errors (`0/10`) in `P`, `S`, `A`, and `M_agent`. | **No** |
| **4. Token waste from manual packing** | **NO — different root cause.** Compact projection payload itself is tiny (`~150–350` tokens). The dominant token cost in `S` (`85.7k`) and `A` (`145.1k`) is **MCP tool-schema overhead (`~6,000` tok/turn for 12 tools)**. Adding 3–4 new Working Memory MCP tools (`open_working_memory`, `update_working_memory`, `get_working_context`, `close_working_memory`) would *increase* schema overhead rather than reduce tokens! | **No (would worsen token cost)** |

---

## 3. Decision

**Defer P2.0 Working Memory.**

Do **not** add stateful session storage, TTL/invalidation plumbing, or additional Working Memory MCP tools to TrialMem at this stage:
- For **single-pass / weak local models** (`Qwen 7B`): **Passive compact `recall` (`P`)** remains the right architecture.
- For **tool-capable frontier models** (`claude-sonnet-5-5`): **Assisted TrialMem (`S`: initial compact `recall` + stateless MCP read tools)** already reaches **10/10 (`$0.0671`, `5.6s`, 2 MCP calls)** without stateful session complexity.
- The highest-leverage optimization before Working Memory is **slimming MCP tool schemas / offering a read-only MCP tool profile** (cutting the ~6,000-token fixed schema tax).

---

## 4. Concrete Reopening Criteria

Reopen and prototype thin Working Memory (`open` / `update` / `get_context` / `close`) ONLY if future long-horizon evaluations (e.g., 10+ turn agentic coding sessions or post-P3.0 multi-episode workloads) empirically measure **any** of:
1. **Redundant recall waste >= 25%** of non-schema input tokens due to re-fetching identical active-scope claims across turns;
2. **Stale-context failure rate > 5%** after mid-session revision/contestation/context-tag change in stateless mode;
3. **Host harness need** to inject a rolling session-level summary into a passive model across a 10+ turn conversation without repeating full retrieval prompts.
