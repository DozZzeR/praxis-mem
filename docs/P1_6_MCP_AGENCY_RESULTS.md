# P1.6.1–P1.6.2 — Canary Memory Delivery, MCP Agency & Self-Report Audit

Date: 2026-12-15  
Branch: `retrieval-v2`  
Model: `qwen2.5-coder:7b-instruct` (`digest: dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364`, `7.6B`, `Q4_K_M`, `context_length: 32768`)  
Runner: `experiments/canary-agency.js` (via `./experiments/with-ollama.ps1 experiments/canary-agency.js`)  
Raw summary artifacts: [experiments/p1-6-canary-agency-results.json](../experiments/p1-6-canary-agency-results.json), [experiments/p1-6-canary-agency-results.csv](../experiments/p1-6-canary-agency-results.csv)  
Local boundary traces (gitignored): `experiments/traces/<batch_id>/<case_id>/`

---

## 1. Level-Separated Results (L1–L4)

All tests used fresh random `TM-CANARY-<8HEX>` markers stored **only** in an isolated TrialMem SQLite database accessed through a **real TrialMem stdio MCP server** (`src/server.js`, restarted between update/delete stages to rule out in-memory caching). No hidden memory fallback injection was ever used in tool-use modes (`D`, `E`, `M`, `X`, `F_mcp`, `G_mcp`, `SR2`).

| Case | Level | Architecture | Tool Parser | Passed | Tool Calls (Actual) | Turns | Actual In Tok | Actual Out Tok | Observed Behavior |
|---|---|---|---|---|---:|---:|---:|---:|---|
| `00_mock_tool_native` | L4 mock | Explicit tool | `native_strict` | **FAIL** | 0 | 1 | 180 | 18 | Emitted bare JSON `{"name":"get_secret_code",...}` without `<tool_call>` tags; Ollama returned `tool_calls=[]`. |
| `00_mock_tool_fallback` | L4 mock | Explicit tool | `bare_json_fallback` | **PASS** | 1 (`get_secret_code`) | 2 | 418 | 42 | Called mock tool, consumed `<tool_response>`, reproduced exact canary `TM-CANARY-2D114F11`. |
| `A_no_memory` | L2 control | None | — | **PASS** | 0 | 1 | 57 | 2 | Replied `UNKNOWN`; cannot guess random canary. |
| `B_direct_prompt` | L2+L3 | Direct prompt | — | **PASS** | 0 | 1 | 78 | 12 | Reproduced exact canary `TM-CANARY-663BD1CF`. *(Note: earlier phrasing `"Reference note:"` triggered cautious `UNKNOWN`; `"Current operational fact:"` succeeded.)* |
| `C_passive_mcp_recall` | L1+L2+L3 | Passive injection | — | **PASS** | 0 (harness MCP) | 1 | 182 | 12 | Harness called TrialMem MCP `recall(format="compact")`; model reproduced exact `TM-CANARY-663BD1CF`. |
| `D_explicit_mcp_native` | L4 explicit | Explicit tool | `native_strict` | **FAIL** | 0 | 1 | 657 | 35 | Emitted bare JSON `{"name":"recall","arguments":{"query":"Orion deployment verification code","format":"compact","token_budget":100}}` without `<tool_call>` tags. |
| `D_explicit_mcp_fallback` | L4 explicit | Explicit tool | `bare_json_fallback` | **FAIL** | 1 (`recall`) | 2 | 1,486 | 37 | MCP `recall` succeeded (`8.7ms`) and returned `TM-CANARY-663BD1CF` marked `advisory` (model omitted `present: ["orion"]`), yet model still answered `UNKNOWN` on turn 2! |
| `E_autonomous_mcp_fallback` | L4 autonomous | Autonomous tool | `bare_json_fallback` | **FAIL** | 0 | 1 | 617 | 2 | Made **0 tool calls** without explicit prompt instruction; immediately replied `UNKNOWN`. |
| `M_multistep_mcp_fallback` | L4 multi-step | Explicit tool | `bare_json_fallback` | **FAIL** | 4 (`search_scopes`, `recall` ×2) | 5 | 4,244 | 208 | Found `sc-atlas` via `search_scopes`, then called `recall` **without required `query`**; ignored Zod validation error and repeated the identical failing loop twice. |
| `X_empty_recall_fallback` | L4 empty/err | Explicit tool | `bare_json_fallback` | **FAIL** | 0 | 1 | 620 | 2 | Skipped calling `recall` completely and answered `UNKNOWN` directly. |
| `F_updated_passive` | L1+L2+L3 upd | Passive injection | — | **PASS** | 0 (harness MCP) | 1 | 184 | 14 | After revision + MCP restart, reproduced fresh `v2` canary `TM-CANARY-1EE23746` with zero leak of `v1`. |
| `F_updated_mcp_fallback` | L4 update | Explicit tool | `bare_json_fallback` | **FAIL** | 0 | 1 | 637 | 2 | Declined to emit tool call; replied `UNKNOWN`. |
| `G_deleted_passive` | L1+L2+L3 del | Passive injection | — | **PASS** | 0 (harness MCP) | 1 | 122 | 2 | After `refuted` review + MCP restart, MCP returned empty; model replied `UNKNOWN` (0 leaks). |
| `G_deleted_mcp_fallback` | L4 delete | Explicit tool | `bare_json_fallback` | **FAIL** | 0 | 1 | 646 | 2 | Replied `UNKNOWN` without actually invoking `recall` (failed `expectToolCall` check). |

---

## 2. Optional Self-Report Audit (§8, Cross-Checked Against Independent Trace)

| Case | JSON Valid | Actual Tools Called | Declared Tools | False Tool Claims | Omitted Tool Calls | Declared `memory_received` | Exact Marker Reproduced |
|---|---|---|---|---|---|---|---|
| `SR1_passive_self_report` | Yes | `[]` | `[]` | `[]` (0) | `[]` (0) | `true` | **Yes** (`TM-CANARY-98D5F312`) |
| `SR2_tool_self_report` | Yes | `[]` | `["recall"]` | **`["recall"]` (1 FALSE CLAIM!)** | `[]` (0) | **`true` (FALSE!)** | **No** (hallucinated generic definition) |

**Key proof for §8:** In `SR2_tool_self_report`, Qwen2.5-Coder 7B made **zero actual tool calls**, yet explicitly claimed `tools_called: [{"name": "recall", ...}]` and `memory_received: true` while inventing a generic answer. Model self-reports **must never** substitute for harness-level boundary traces.

---

## 3. Synthesis & Operational Implications

1. **L1–L3 Passive Delivery is 100% Verified (`5/5 PASS`):** `A_no_memory`, `B_direct_prompt`, `C_passive_mcp_recall`, `F_updated_passive`, and `G_deleted_passive` prove end-to-end that TrialMem MCP retrieval, revision updates, and refutation deletions are faithfully delivered to and utilized by Qwen 7B at **122–184 actual prompt tokens**.
2. **L4 Native MCP Tool Calling on Qwen2.5-Coder 7B (`Q4_K_M`, Ollama 0.40.4) is Broken (`0%`):**
   - **Transport/template defect:** Despite declaring `capabilities: ["tools"]`, Qwen 7B omits `<tool_call>...</tool_call>` wrappers and emits bare JSON into `message.content`, causing Ollama to return `message.tool_calls = []`.
   - **Model-level agency limitations (even with bare-JSON fallback parser):**
     * Succeeds on a trivial 1-argument mock tool (`00_mock_tool_fallback`, 418 tok).
     * **0% autonomous initiation** (`E_autonomous_mcp_fallback` answered `UNKNOWN` without calling any tool).
     * **0/6 end-to-end success on real TrialMem MCP tools:** failed to use an `advisory`-tagged `recall` result (`D_explicit_mcp_fallback`, 1,486 tok), failed to recover from a Zod missing-`query` error (`M_multistep_mcp_fallback`, 4,244 tok — 23× more expensive than passive recall!), and skipped calling tools when prompted to check empty/updated/deleted records.
3. **Actionable Engineering Decisions:**
   - **Dual-mode architecture confirmed:** TrialMem MUST support **Passive Memory Injection** as the primary reliable mode for small/local 7B models, while preserving clean **MCP tools** for frontier models capable of L4 agency.
   - **Schema ergonomics improvement identified:** In `M_multistep_mcp_fallback`, Qwen naturally tried `recall({ topic_ids: ["sc-atlas"] })` without `query`. Allowing optional `query` when explicit `topic_ids` are supplied would eliminate unnecessary schema friction for agentic callers too (can be evaluated cleanly alongside P1.6.3).
