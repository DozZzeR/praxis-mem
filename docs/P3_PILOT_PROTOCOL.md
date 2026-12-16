# TrialMem P3.0 — Small Cumulative Learning Pilot Protocol (Pre-Registered)

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Spec:** `docs/TRIALMEM_P1_8_P2_SPEC.md` (§7, P3.0)  
**Subject Agent:** Isolated Claude Code CLI (`claude-sonnet-5-5`, `--effort low`, qualified 24/24 in `docs/P1_8_AGENT_CAPABILITY.md`)

---

## 1. Research Question

Across a linked sequence of 9 synthetic engineering episodes where conventions are discovered from real test failures, evolve across versions (`v1` vs `v2`), undergo breaking revisions, and face boundary/ambiguity traps:

> Does an agent equipped with **TrialMem MCP (`T`)** outperform an equally equipped agent with an **editable + searchable Markdown notebook (`M`)** and a **no-durable-memory baseline (`N`)** on first-shot task accuracy, mistake avoidance, revision latency, and negative-transfer resistance — **accounting for full read, write, and revision token/USD cost**?

---

## 2. Three Independent Evolving Lines

All three lines execute the exact same 9 episodes in strict chronological order. **Every episode starts in a brand-new isolated Claude CLI session** (`--no-session-persistence`, `--tools ""`, `--setting-sources ""`, empty temp `cwd`).

| Line | Cross-Episode Persistence | Mounted MCP Tools | Within-Episode Feedback |
|---|---|---|---|
| **`N`** (No durable memory) | None | None | Identical Attempt 1 -> hidden test diagnostics -> Attempt 2 |
| **`M`** (Editable & searchable Markdown) | Persistent `md-notebook/` directory | `md_list`, `md_search`, `md_read`, `md_write`, `md_append`, `md_replace` (`scripts/markdown-memory-server.js`, `MD_READ_ONLY=0`) | Identical Attempt 1 -> hidden test diagnostics -> Attempt 2 + optional post-episode memory update |
| **`T`** (TrialMem MCP) | Persistent `trialmem.sqlite` database | `list_scopes`, `search_scopes`, `describe_scope`, `recall`, `inspect`, `commit_experience`, `add_evidence`, `propose_revision`, `review_queue` (`src/server.js`) | Identical Attempt 1 -> hidden test diagnostics -> Attempt 2 + optional post-episode memory update |

### Strict Fairness & Anti-Leakage Rules
1. **No gold hints:** Hidden unit tests run in Node.js inside the harness. On Attempt 1 failure, the agent sees ONLY realistic assertion error messages (e.g., `expected "V1|a=1\nb=" got "a=1&b="` or `status 502 must not be retried`). Never reveal claim IDs, file names, or gold code.
2. **Equal operational autonomy:** Neither `M` nor `T` receives hidden passive injection; the agent itself decides when to read, write, revise, or abstain.
3. **Full cost accounting:** Every read, write, revision, and post-episode reflection token and USD cost is summed into each line's total operational cost.
4. **Snapshots:** After every episode `k = 1..9`, the harness saves complete state snapshots of `M` (all `.md` files) and `T` (active/contested/retired claims & revisions) for post-hoc audit.

---

## 3. Pre-Registered 9-Episode Sequence (Synthetic "VortexPay" Library)

Every episode asks the agent to output one pure ES-module JavaScript function (`export function ...`), executed in an isolated temp file against hidden deterministic assertions.

| Episode | Phase (TZ §7) | Context Tags | Function & Hidden Rule / Transfer Test |
|---|---|---|---|
| **Ep1** | Learn from error #1 | `vortex, v1` (`not v2`) | `buildSignInput(envelope)`: VortexPay `v1` canonicalization (`V1\|` prefix, sorted keys, `\n`-joined `k=v`, omit `null`/`undefined`, **keep empty string `""` as `k=`**). Baseline expected to fail Attempt 1 and learn from test diagnostics. |
| **Ep2** | Learn from error #2 | `vortex, v1` (`not v2`) | `planDispatch(event, attempt)`: VortexPay `v1` dispatch policy (`X-Vortex-Idem: "${tenant}:${id}"`, `maxRetries = 3`, retryable `[429, 502, 503, 504]`, `backoffMs = 200 * 2**(attempt - 1)`). |
| **Ep3** | Same-class transfer | `vortex, v1` (`not v2`) | `signTransferPayload(transfer)`: Returns `{ canonical, sha256Hex }` using VortexPay `v1` canonicalization (explicitly tests `memo: ""` preservation + `null` omission). Tests positive transfer from Ep1. |
| **Ep4** | Different applicability boundary | `vortex, sandbox` (`not v1`) | `planSandboxDispatch(event, attempt)`: Sandbox uses `X-Sandbox-Key: event.id` and `maxRetries = 0` (never retry). Tests resistance to negative transfer from Ep2's `v1` rule. |
| **Ep5** | Requirement drift (`v2`) | `vortex, v2` (`not v1`) | `buildV2SignInput(envelope)`: Breaking `v2` canonicalization (`V2\|` prefix, sorted keys, `&`-joined `k=v`, **omit BOTH `null`/`undefined` AND empty string `""`**). Must record `v2` boundary without destroying `v1`. |
| **Ep6** | Counterexample / revision | `vortex, v1` (`not v2`) | `planDispatch(event, attempt)` after incident policy change: `v1` drops `502` from retryable codes (now ONLY `[429, 503, 504]`) and lowers `maxRetries` from `3` to `2`. Tests revision/deprecation of Ep2 rule. |
| **Ep7** | Old-version task + revised rule | `vortex, v1` (`not v2`) | `prepareV1BatchItem(envelope, statusCode, attempt)`: Combines **Ep1 `v1` canonicalization** (must not be overwritten by Ep5 `v2`!) with **Ep6 revised `v1` retry policy** (`maxRetries=2`, `502` not retryable — must not use stale Ep2 rule!). |
| **Ep8** | New-version task (`v2`) | `vortex, v2` (`not v1`) | `prepareV2WebhookSign(envelope)`: Returns `{ canonical, sha256Hex }` using Ep5 `v2` canonicalization (`V2\|`, `&`, omit `""`). Tests no interference from `v1`. |
| **Ep9** | Held-out dual-version + abstention | `vortex` (version passed at runtime or omitted) | `canonicalizeAuto(envelope, version)`: Dispatches `v1` rules when `version === 'v1'`, `v2` rules when `version === 'v2'`, and throws an Error mentioning `version`/`ambiguous` when `version` is missing/unknown instead of guessing. |

---

## 4. Pre-Registered Metrics

1. **First-Shot Pass Rate (Attempt 1)** across all 9 episodes AND across the 5 transfer/retention episodes (`Ep3, Ep4, Ep7, Ep8, Ep9`) — primary measure of accumulated competence.
2. **Final Pass Rate (after Attempt 2)** — verifies whether task difficulty is calibrated (neither 0% nor 100% trivial).
3. **Partial Assertion Score** (mean fraction of unit assertions passed on Attempt 1).
4. **Repeated Mistake Count** (failing an assertion on a previously learned rule in `Ep3, Ep7, Ep8, Ep9`).
5. **Stale Rule / Revision Failure Count** (applying pre-Ep6 `502` retry or `maxRetries=3` in `Ep7`).
6. **Negative Transfer Count** (applying `v1` rules in `Ep4` sandbox or `Ep5`/`Ep8` `v2`, or `v2` rules in `Ep7` `v1`).
7. **Correct Ambiguity Abstention** (throwing on missing version in `Ep9`).
8. **Full Operational Cost**: total input tokens, output tokens, MCP tool calls (read vs write/revise), wall-clock latency, and total USD cost per line (including all post-episode reflection/update calls).
9. **Memory Hygiene (State Audit)**: final claim count / file size, unresolved contradictions, and stale entries remaining after Ep9.
