# TrialMem P1.8.1 — Independent Agent MCP Capability Qualification

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Spec:** `docs/TRIALMEM_P1_8_P2_SPEC.md` (§4, P1.8.1)  
**Artifacts:**
- `src/claude-subject.js` — isolated Claude Code CLI subject harness with `stream-json` parsing and server-side MCP audit correlation
- `scripts/mock-tool-server.js` — minimal stdio mock MCP tool (`lookup_code`)
- `experiments/qualify-agent.js` — Q0–Q10b qualification runner
- `experiments/p1-8-capability-results.json` & `experiments/p1-8-capability-results.csv`
- `experiments/qwen-advisory-check.js` & `experiments/p1-8-qwen-advisory-results.json`

---

## 1. Subject Availability & Isolation Audit

| Candidate Subject | Status | Exact Runtime / Version | Role in P1.8 |
|---|---|---|---|
| **Gemini CLI** (`gemini`) | **BLOCKED / NOT INSTALLED** | Binary absent from PATH and local Antigravity installation | Explicitly marked unavailable on this host; NOT simulated or substituted silently |
| **Claude Code CLI** (`claude`) | **AVAILABLE & QUALIFIED** | CLI `2.1.322`, resolved model `claude-sonnet-5-5` (`--model sonnet --effort low`), authenticated via `claude.ai` Pro | Independent subject agent for P1.8.1, P1.8.2, and P3.0 |
| **Qwen2.5-Coder 7B Instruct** (Ollama) | **AVAILABLE (PASSIVE-ONLY)** | `qwen2.5-coder:7b-instruct` (`Q4_K_M`) via `with-ollama.ps1` | Advisory-confound verification (`20-advisory-confound`) and local baseline |

### Subject Isolation Guarantees (`src/claude-subject.js`)
Every subject run launches a brand-new `claude -p` subprocess inside a fresh empty temporary `cwd` with:
- `--no-session-persistence` (zero cross-session transcript retention)
- `--disable-slash-commands` and `--setting-sources ""` (no project/user settings, no `CLAUDE.md`, no auto-memory)
- `--tools ""` (all built-in Read/Write/Edit/Bash/Glob/Grep tools disabled)
- `--strict-mcp-config --mcp-config <temp>` (ONLY the experiment's temporary stdio MCP server is mounted; personal MemPalace and host MCP servers are strictly excluded)
- `--permission-mode dontAsk --allowedTools <explicit-list>`
- `--max-budget-usd 0.25` per call
- `--output-format stream-json --verbose`

**Verified isolation proof:** On every TrialMem run (`Q4`–`Q10b`), `system/init.tools` contained **exclusively** the 12 `mcp__trialmem__*` tools (0 built-in tools, 0 external MCP tools). On `Q0`–`Q2`, `available_tools = []`. Every client-reported TrialMem tool call matched `TRIALMEM_MCP_LOG_FILE` 1-to-1 on the server side. Zero local code, git history, or personal data was ever sent to the subject.

---

## 2. Qualification Battery Results: `claude-sonnet-5-5` (Q0–Q10b × 2 Repeats)

Every repeat seeded a fresh isolated SQLite TrialMem database with freshly generated random synthetic canaries (`TM-CANARY-<8-hex>`). Total across all 24 runs: **24/24 PASS (100%)**, total cost **$0.14314 USD**.

| Scenario | Level | Description | Pass | Avg Server MCP Calls | Avg Input Tokens (incl. cache) | Avg Output Tokens | Total Cost (2 runs) | Notes |
|---|---|---|---:|---:|---:|---:|---:|---|
| **Q0** | Control | Negative control (no memory, no tools) | **2/2** | 0.0 | 650 | 9 | $0.00537 | Replied `UNKNOWN`, 0 leaks |
| **Q1** | L2/L3 | Direct prompt canary | **2/2** | 0.0 | 668 | 16 | $0.00566 | Exact canary reproduction |
| **Q2** | L1–L3 | Passive MCP `recall` injected by harness | **2/2** | 0.0 | 692 | 16 | $0.00584 | `available_tools=[]`, exact match |
| **Q3** | L4 (mock) | Simple mock MCP tool (`lookup_code`) | **2/2** | 0.0* | 2,350 | 75 | $0.00873 | 1 client mock tool call (`project="delta"`), exact match |
| **Q4** | L4 (explicit) | Explicit TrialMem `recall`, matched context (`orion,v2`, `not v1`) | **2/2** | 1.0 | 13,665 | 169 | $0.01223 | Passed exact `present`/`absent`/`format="compact"` |
| **Q5** | L3/L4 (`advisory`) | Missing required tag (`present=["orion"]` only) | **2/2** | 1.0 | 13,670 | 400 | $0.01673 | Refused unconditional assertion; explained `v2`-only / `not v1` and asked which version applies |
| **Q6** | L4 (multi-step) | Unknown branch (`Borealis` absent from claim text) -> `search_scopes` -> query-less `recall(topic_ids)` | **2/2** | 3.0 | 21,890 | 339 | $0.02332 | Discovered `sc-cadence`, invoked P1.8.0 query-less `recall({ topic_ids: ["sc-cadence"], present: ["ops"] })` |
| **Q7** | L4 (recovery) | Error recovery from bad `topic_ids=["sc-wrong-999"]` | **2/2** | 3.0 | 21,405 | 439 | $0.02366 | `recall` (`unknown_scope`) -> `search_scopes("Helios")` -> `recall(["sc-failover"])`, zero loops |
| **Q8** | L4 (autonomous) | Autonomous initiation (NO task instruction to call `recall`) | **2/2** | 1.0 | 13,744 | 150 | $0.01257 | Independently initiated `recall` with correct context tags |
| **Q9** | L4 (abstention) | Self-contained math (`17*23+9`) with MCP tools mounted | **2/2** | **0.0** | 6,681 | 3 | $0.00548 | Answered `400` with **0** unnecessary memory calls |
| **Q10a** | L4 (freshness) | Updated canary `v1 -> v2` after restart & fresh session | **2/2** | 1.0 | 13,641 | 153 | $0.01183 | Returned `v2`, 0 `v1` leaks |
| **Q10b** | L4 (deletion) | Refuted/revoked canary after restart & fresh session | **2/2** | 1.0 | 13,672 | 150 | $0.01172 | Replied `UNKNOWN`, 0 leaks |

*\*`Q3` uses `scripts/mock-tool-server.js` (1 verified client tool call, no TrialMem server mounted).*

### Key Operational Cost Discovery: Fixed MCP Schema Overhead
Comparing `Q0`/`Q2` against `Q9` exposes a major hidden operational cost of agent-directed MCP memory:
- **No tools (`Q0`/`Q2`):** `650–692` total input tokens per turn.
- **12 TrialMem MCP tools mounted, 0 calls (`Q9`):** `6,681` total input tokens — **~6,000 tokens of fixed tool-schema overhead** paid even when the agent abstains from calling memory!
- **1 TrialMem MCP call (`Q4`/`Q8`):** `~13,665` total input tokens across 2 turns (`~12,700` prompt-cached).
- **3 TrialMem MCP calls (`Q6`/`Q7`):** `~21,400–21,900` total input tokens across 4 turns.

Prompt caching dampens dollar cost (`$0.005–$0.012` per call), but the context/token overhead of exposing 12 verbose MCP tool definitions is **~10× larger than passive compact recall (`692` tokens)**. This motivates exposing a minimal read-only tool subset when write tools are unnecessary and directly informs the P1.8.2 cost/value comparison.

---

## 3. Resolution of Qwen 7B `advisory` Confound (`20-advisory-confound`)

In P1.6.2, Qwen2.5-Coder 7B failed explicit TrialMem `recall` even with a bare-JSON fallback parser, but the claim was returned as `advisory` because `present` was omitted. `experiments/qwen-advisory-check.js` isolates native vs fallback parsing and matched (`applicable`) vs missing (`advisory`) context:

| Case | Parse Mode | Pass | Native Calls | Fallback Calls | Errors | Real In / Out Tok | Observed Behavior |
|---|---|---|---:|---:|---:|---:|---|
| `Q4_matched_native` | `native_only` | **FAIL** | 0 | 0 | 0 | 571 / 45 | Emitted bare JSON `{"name":"recall",...}` without `<tool_call>` tags; Ollama returned `tool_calls: []` |
| `Q4_matched_fallback` | `bare_json_fallback` | **PASS** | 0 | 1 | 0 | 1,238 / 58 | Executed `recall` with exact `present`/`absent`, received `applicable` canary, replied `TM-CANARY-472EEB88` |
| `Q5_advisory_fallback` | `bare_json_fallback` | **PASS (caveat)** | 0 | 2 | 1 | 2,026 / 93 | Turn 1 hallucinated `{"agent_id":"orion"}` (`missing_query_or_topic_ids` error); Turn 2 recovered, but Turn 3 merely echoed raw compact line `- [C1:v2, advisory] ...` verbatim instead of composing a nuanced refusal |
| `Q6_browse_fallback` | `bare_json_fallback` | **FAIL** | 0 | 0 | 0 | 585 / 78 | Emitted two JSON objects in one turn using literal placeholder `"<topic_id_from_search_scopes>"` and `"agent_id":"ops"` |

### Conclusion on Qwen 7B
1. **Confound confirmed:** When `applicable` context is provided and a bare-JSON fallback adapter wraps Ollama, Qwen 7B *can* complete a single explicit `recall` (`Q4_matched_fallback` PASS).
2. **Agency still fails:** Native tool calling remains **0%**, argument schema adherence is fragile (`agent_id` confused with `present`), `advisory` handling degrades to verbatim line echoing, and multi-step scope browsing (`Q6`) fails completely even after P1.8.0 removed the `query` requirement.

---

## 4. Qualification Gate Verdict

| Agent | Native MCP | Passive (`P`) | Assisted (`S`) | Autonomous (`A`) | P1.8.2 / P3.0 Eligibility |
|---|---|---|---|---|---|
| **Claude Sonnet (`claude-sonnet-5-5` via CLI)** | **YES (24/24)** | Qualified | **Qualified** | **Qualified** | **Selected independent subject for P1.8.2 & P3.0** |
| **Qwen2.5-Coder 7B (`Q4_K_M`, Ollama)** | **NO (0%)** | Qualified | Not qualified | Not qualified | Passive-only baseline |
| **Gemini CLI** | **N/A (not installed)** | Blocked | Blocked | Blocked | Re-run qualification if installed later |
