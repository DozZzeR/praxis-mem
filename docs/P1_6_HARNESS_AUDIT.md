# P1.6.0 — Experimental Harness Audit

Date: 2026-12-15  
Branch: `retrieval-v2` (audited at commit `a8f82ab`)

## 1. Executive Summary

An exhaustive code audit of all 9 historical model experiment scripts in `experiments/` reveals a critical distinction:

> **Every historical experiment in P0 and P1.5 (`9/9`) used Passive Injection (L1 Retrieval + L2 Injection + L3 Utilization). Zero (`0/9`) experiments tested Explicit Tool Use (L4) or Autonomous Memory Use (L4).**

Specifically:
- The **owner's hypothesis** that local Qwen2.5-Coder 7B was **not** interacting with TrialMem MCP directly is **CONFIRMED**: in `patch-replay.js` and `patch-ablation.js`, Ollama was called via `/api/generate` with no `tools` schema and no tool loop.
- Simultaneously, the **delivery of memory into the prompt** in `patch-ablation.js` IS confirmed as authentic (not a harness bug, parser collapse, cache reuse, or context truncation): Ollama's real `prompt_eval_count` varied faithfully across arms (`683`, `714`, `726`, `740`, `749`, `812`), `num_ctx=8192` never truncated inputs, raw response SHA-256 hashes before parsing showed two genuinely distinct model outputs, and `temperature`/`seed` were genuinely forwarded per repeat.
- **Installed model capability (`scripts/inspect-ollama-model.js`):** `qwen2.5-coder:7b-instruct` (`digest: dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364`, `7.6B`, `Q4_K_M`, `context_length: 32768`) **does** declare `capabilities: ["completion", "tools", "insert"]` and includes a Qwen `<tools>` / `<tool_call>` / `<tool_response>` chat template in Ollama. Whether it executes TrialMem MCP tool loops reliably in practice must be measured empirically (P1.6.1–P1.6.2).

---

## 2. Architecture Classification Across All Historical Experiments

| Script | Model / Endpoint | Who invokes TrialMem? | Real MCP process? | `tools` sent to LLM? | Tool loop (`tool_calls`)? | Actual Architecture |
|---|---|---|---|---|---|---|
| `experiments/pilot.js` | Ollama `/api/generate` (`inference.js`) | Harness (`client.call('recall')`) | Yes (stdio) | No | No | **Passive Injection** |
| `experiments/revision.js` | Ollama `/api/generate` (`inference.js`) | Harness (`commit_experience`, `propose_revision`, `recall`) | Yes (stdio) | No | No | **Passive Injection** |
| `experiments/evidence.js` | Ollama `/api/generate` (`inference.js`) | Harness (`add_evidence`, `recall`, `inspect`) | Yes (stdio) | No | No | **Passive Injection** |
| `experiments/profile.js` | Ollama `/api/chat` | Harness (`get_profile`), injected as synthetic `{role:'tool'}` | Yes (stdio) | No | No | **Passive Injection** |
| `experiments/crossover.js` | Ollama `/api/chat` | Harness (`get_profile`), injected as synthetic `{role:'tool'}` | Yes (stdio) | No | No | **Passive Injection** |
| `experiments/patch-replay.js` | Ollama `/api/generate` or Codex CLI (`--disable memories/shell_tool`) | Harness (`client.call('recall')`) | Yes (stdio) | No | No (Codex throws on tool use) | **Passive Injection** |
| `experiments/patch-ablation.js` | Ollama `/api/generate` | Harness (in-process `Store` + `HybridRetriever`) | **No** (in-process) | No | No | **Passive Injection** |
| `experiments/transfer.js` | Codex CLI (`codex.js`, tools disabled) | Harness (`client.call('recall')`) | Yes (stdio) | No | No | **Passive Injection** |
| `experiments/drift.js` | Claude CLI (`--tools '' --strict-mcp-config`) | Harness (`client.call('recall')`) | Yes (stdio) | No | No | **Passive Injection** |

---

## 3. Exact Answers to the 12 Audit Questions (§4)

1. **Who initiates TrialMem calls — the model or the harness?**  
   **Always the harness.** In `patch-replay.js:49` (`client.call('recall', ...)`) and `patch-ablation.js:116–130` (`store.call('recall', ...)` / `retriever.recall(...)`), the Node.js script queries TrialMem before contacting the model.
2. **Is MCP used directly?**  
   In `pilot.js`, `revision.js`, `evidence.js`, `profile.js`, `crossover.js`, `patch-replay.js`, `transfer.js`, and `drift.js`, the **harness** connects to `src/server.js` via `@modelcontextprotocol/sdk` stdio (`experiments/client.js`). In `patch-ablation.js`, the harness bypassed stdio MCP and called `Store` + `HybridRetriever` directly in-process. In **zero** scripts did the LLM itself talk to MCP.
3. **Does the harness retrieve memory and inject it into the prompt?**  
   **Yes.** `patch-replay.js:63–64` and `patch-ablation.js:211` concatenate `task + "\nSource snippets:\n" + JSON.stringify(snippets) + "\nExperience:\n" + memoryBlock`.
4. **What messages are actually sent to Ollama?**  
   - In `/api/generate` scripts (`pilot`, `revision`, `evidence`, `patch-replay`, `patch-ablation`), a single `prompt` string is sent with structured JSON output schema (`format`) and `stream: false`. Ollama's template wraps it as `<|im_start|>user\n{{ .Prompt }}<|im_end|>\n<|im_start|>assistant\n`.
   - In `/api/chat` scripts (`profile.js`, `crossover.js`), `messages` contains `{role:'system'}`, an **orphan synthetic** `{role:'tool', tool_name:'get_profile', content:...}` (with no `tools` schema and no preceding assistant `tool_calls`), and `{role:'user'}`. Per `/api/show`, Qwen's template renders `role:'tool'` as `<|im_start|>user\n<tool_response>\n{{ .Content }}\n</tool_response><|im_end|>`.
5. **Which Ollama endpoint is used?**  
   `/api/generate` in 5 scripts (including `patch-replay.js` and `patch-ablation.js`); `/api/chat` in 2 scripts (`profile.js`, `crossover.js`).
6. **Are tool definitions passed to the model?**  
   **No.** None of the existing scripts pass `tools` to `/api/chat`.
7. **Does the installed model and its chat template support tool calls?**  
   **Declared yes, empirically untested until P1.6.2.** `/api/show` reports `capabilities: ["completion", "tools", "insert"]`, `context_length: 32768`, and a Go template that renders `.Tools` inside `<tools>...</tools>` and expects `<tool_call>{"name": ..., "arguments": ...}</tool_call>`. Note a subtle template detail: `{{ if .Content }}{{ .Content }}{{- else if .ToolCalls }}<tool_call>...` — if an assistant turn contains both non-empty `content` and `tool_calls`, re-sending both in history drops `<tool_call>` from the rendered prompt unless `content` is cleared when replaying tool calls!
8. **Does the harness handle `tool_calls`?**  
   **No.** No existing script reads `message.tool_calls`.
9. **Is a tool result sent back to the model?**  
   **No real tool round-trip existed.** Only synthetic pre-injected `role:'tool'` messages in `profile.js`/`crossover.js`.
10. **Where did the reported input token counts come from?**  
    From Ollama's actual `prompt_eval_count` field in the HTTP JSON response (`patch-ablation.js:225`: `prompt_tokens: out.prompt_eval_count`), NOT from our heuristic estimator. (Estimated tokens were printed separately only in `--dry-run`.)
11. **Could context truncation, template errors, response reuse, or parser collapse explain the 2-variant patch outcome?**  
    - **Truncation:** No (`num_ctx: 8192`, max prompt `812` tokens, model max `32768`).
    - **Response reuse/cache:** No (each of the 21 calls ran ~29.0–31.5 s live inference; `B_markdown_r3` differed from `B_markdown_r1/r2`).
    - **Parser collapse:** No (`sha256(row.raw)` on raw Ollama response strings *before* `JSON.parse` / snippet splicing already collapsed to the exact 2 hashes `e13b536d` and `a971b74f`).
    - **Chat template:** `/api/generate` applies standard `<|im_start|>user` / `<|im_start|>assistant` framing cleanly without double-wrapping.
12. **Were different `temperature` and `seed` values actually sent?**  
    **Yes**, verified in `experiments/patch-ablation-results.json`: `r1` sent `{temperature: 0, seed: 17}`, `r2` sent `{temperature: 0.2, seed: 102}`, `r3` sent `{temperature: 0.2, seed: 103}` with shuffled arm order. Low temperature (`0.2`) on a deterministic structured-JSON coding prompt simply stayed inside the same two sharp output basins.

---

## 4. What Previous Conclusions Must Be Qualified

- **Still valid:** P1 retrieval benchmark (L1), compact projection token measurements, and passive-injection sensitivity of Qwen 7B to the storage note in `patch-ablation-results.json` (L2+L3, though single-note causality still requires P1.7 A–H intervention!).
- **NOT proven by any prior experiment:** L4 Agency (whether Qwen 7B can invoke TrialMem MCP tools explicitly or autonomously). P1.6.1–P1.6.2 directly test L2, L3, and L4 with independent canary markers and boundary traces.
