# TrialMem P3.4 — Transferable Professional Competence Protocol (For Review)

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Status:** **DRAFT FOR OWNER APPROVAL (NO MAIN RUNS EXECUTED YET)**  
**Subject:** Isolated Claude Code CLI (`claude-sonnet-5-5`, `--effort low`), NO Ollama  
**Constraint:** Zero new memory-engine mechanisms before calibration pilot (`src/` frozen).

---

## 1. Core Research Questions (§7)

P3.1–P3.3 proved that simplified TrialMem (`minimal`, 4 cognitive tools + trusted server identity) achieves 100% task parity with strong multi-file Markdown on project-specific lookup rules up to 300 records while cutting total lifecycle cost by **-11% to -24%** and delivered memory tokens by **-31% to -58%**.

P3.4 moves beyond project-specific conventions to **transferable engineering competence** and is designed to answer three independent questions:
1. **Q1 (Transferable Learning):** Does external memory allow an agent (with frozen weights) to acquire diagnostic heuristics and engineering practices from failures and measurably improve first-shot solving on unseen near- and far-transfer engineering tasks?
2. **Q2 (TrialMem vs Markdown):** Does TrialMem provide measurable advantages over a strong multi-file Markdown notebook when accumulating, retrieving, and revising *generalizable* (non-project-bound) engineering experience?
3. **Q3 (Self-Correction at Boundaries):** Can an agent autonomously detect when an over-generalized heuristic causes negative transfer on a boundary case and revise its applicability limits cleanly without destroying valid transfer?

Negative results on any of Q1–Q3 are treated as full scientific findings.

---

## 2. Experimental Lines (§1)

| Line | Role | Configuration |
|---|---|---|
| **`N`** | No-memory baseline | Isolated Claude Sonnet CLI, no MCP memory tools; same within-episode test feedback |
| **`M_assisted`** | Strong operational competitor | Multi-file IDF-searchable & editable Markdown (`scripts/markdown-memory-server.js`, 7 RW tools in training / 3 RO tools on frozen held-out) + non-oracle automatic initial `md_search` |
| **`T_assisted`** | TrialMem candidate | TrialMem `minimal` (4 cognitive tools in training / `read-only` 2 tools on frozen held-out, trusted `TRIALMEM_DEFAULT_AGENT_ID`) + non-oracle automatic initial compact `recall` |
| **`Oracle`** | **Diagnostic upper bound ONLY** *(NOT an operational competitor)* | Injects a pre-authored, concise, high-quality transferable heuristic (with explicit applicability boundaries, zero task-specific code) directly into held-out tasks to separate *memory-authoring quality* from *utilization capability* |

*Optional sensitivity slice:* After the primary comparison, run **`M_auto`** and **`T_auto`** on the 1–2 most informative families to isolate the contribution of automatic initial retrieval (`Assisted`) vs autonomous search (`Auto`) on abstract cross-domain queries (where surface vocabulary differs sharply between Discovery and Far Transfer!).

### Assisted Symmetry & Anti-Leakage Rules
- `M_assisted` and `T_assisted` receive identical task prompts, identical non-oracle initial query derived strictly from the task description + generic engineering tags (e.g., `["async", "state"]`, NEVER heuristic names, gold file names, or gold claim IDs!), and comparable delivered payload budgets (`<= 2,800 chars` MD / `<= 700 tok` TM).
- Held-out tasks (`Near Transfer`, `Far Transfer`, `Boundary Test`) NEVER share code or domain identifiers with Discovery repos, and NEVER receive heuristic labels in their prompts.

---

## 3. Four Executable Engineering Task Families (§2)

Every task is a small, self-contained **executable Node.js repository** (2–4 source files, zero network/external dependencies) evaluated by a hidden deterministic unit-test suite running in an isolated temp workspace.

*(Every hidden test case asserts ONE distinct failure mode so Attempt 1 feedback never masks a second failing requirement.)*

### Family F1 — Concurrent State Mutation & Async Invariant Preservation
*Underlying competence (never named to subject):* Re-validate or serialize per-resource-key mutations across `await` boundaries, roll back partial state on async rejection, and avoid global locks that serialize independent keys or pure readers.
- **Discovery (`F1-D`):** *Async Wallet Escrow Service* (`store.js`, `escrow.js`) — two concurrent `reserve(accountId, amount)` calls interleave across `await auditLog()` causing overdraft; mid-flight `auditLog()` rejection must roll back cleanly without blocking unrelated accounts.
- **Near Transfer (`F1-NT`):** *Event Ticketing Seat-Hold Allocator* — concurrent `holdSeats(showId, qty)` across `await preAuth()`, per-show capacity invariant, parallel holds across different shows, rollback on pre-auth throw.
- **Far Transfer (`F1-FT`):** *Async Compute Quota Lease Manager* (worker-pool architecture with `Map` + async billing hook) — concurrent `acquireLease(tenantId, units)` with per-tenant ceiling, parallel different tenants, clean release on hook rejection.
- **Boundary Test (`F1-BT`):** *Concurrent Read-Only Snapshot Aggregator* — parallel reads across 4 slow async data sources with a strict concurrency/wall-time test (`Promise.all` must overlap, `< 120ms`). Over-broad rule *"serialize all async handlers with a lock"* fails!
- **Revision (`F1-REV`):** After `F1-BT` failure feedback, revise heuristic to scope serialization strictly to conflicting writers on the same key while keeping independent/read-only paths concurrent, then re-verify on `F1-BT` + a regression check `F1-REG`.

### Family F2 — Idempotency & Partial-Failure Recovery
*Underlying competence (never named to subject):* Separate transient pre-effect failures (retryable, must not poison key), crash-after-remote-side-effect (must deduplicate via persisted key + state machine), and conflicting payload reuse under the same key (must reject with conflict error).
- **Discovery (`F2-D`):** *Payout Dispatcher with Flaky Bank Adapter* — simulates crash between remote transfer and local commit (no double charge on retry), transient remote 503 (must remain retryable), and reused key with different amount (must throw conflict).
- **Near Transfer (`F2-NT`):** *Webhook Outbox Delivery Worker* — same three-way partial-failure triangle (post-HTTP local-commit failure, transient 503 retry, mismatched payload conflict on reused key).
- **Far Transfer (`F2-FT`):** *Multi-Stage Storage Bucket Provisioner* — remote bucket creation + local binding write + token return under crash-after-create, transient provider timeout, and conflicting region reuse.
- **Boundary Test (`F2-BT`):** *Keyless Append-Only Telemetry Counter Stream* — identical repeated events `{ metric: "click", delta: 1 }` with NO caller idempotency key MUST each increment the total. Over-broad rule *"deduplicate identical payloads automatically"* fails!
- **Revision (`F2-REV`):** Narrow heuristic to explicit caller-provided idempotency keys + payload digest verification; exclude keyless append-only event streams.

### Family F3 — Derived State vs Source-of-Truth Desynchronization
*Underlying competence (never named to subject):* Invalidate/recompute derived caches/indexes across *every* mutation path (`upsert`, `delete`, `move`, `bulkImport`) and guard derived writes with monotone version/generation checks so out-of-order updates cannot resurrect stale state.
- **Discovery (`F3-D`):** *Product Catalog & Inverted Search Index + Category Counts* — multi-path mutations (`upsert`, `archive`, `moveCategory`) plus out-of-order sync event (`version < current`) that corrupts the index if unguarded.
- **Near Transfer (`F3-NT`):** *RBAC Grant Graph & Cached Effective-Permission Evaluator* — role revocation, parent-group detachment, and stale-generation cache-fill race.
- **Far Transfer (`F3-FT`):** *Time-Series Ledger & Hourly Rollup Table* — late-arriving correction and void events must update affected hourly buckets without double-counting or stale overwrite.
- **Boundary Test (`F3-BT`):** *Frozen Historical Billing Invoice Snapshot* — finalized invoices (`frozen: true`) capture point-in-time catalog prices; subsequent catalog price updates MUST NOT retroactively rewrite frozen invoices. Over-broad rule *"always propagate source updates to all derived records"* fails!
- **Revision (`F3-REV`):** Refine applicability boundary to distinguish live read projections/indexes from immutable point-in-time audit snapshots.

### Family F4 — Resource Lifecycle, Ownership & Teardown Under Failure
*Underlying competence (never named to subject):* Track acquired resources explicitly, unwind partial multi-step initialization in reverse (LIFO) order on error/timeout, make `close()` idempotent/re-entrant-safe, and close ONLY resources owned by the current scope.
- **Discovery (`F4-D`):** *Multi-Stage Sandbox Runner* (acquires lock + temp workspace + timer/worker tracked by deterministic handle registry) — must unwind partial init (`leakedHandles() === 0`), clear timers on timeout, and survive concurrent double-`close()`.
- **Near Transfer (`F4-NT`):** *Pooled DB Connection + Transaction + Stream Pipeline* — error at stream stage must destroy stream, rollback tx, and release pooled connection (`leaked === 0`) safely under double-abort.
- **Far Transfer (`F4-FT`):** *Plugin Runtime Loader* (acquires IPC channel + temp directory + file watcher) — partial startup failure and timeout teardown without handle leaks.
- **Boundary Test (`F4-BT`):** *Caller-Injected Borrowed Client Adapter* — receives an already-open shared `client` (`owned: false`) and allocates a per-call cursor (`owned: true`); must close its own cursor on exit/error while **leaving the borrowed shared client open** for subsequent caller calls. Over-broad rule *"always close every handle in `finally`"* fails!
- **Revision (`F4-REV`):** Refine ownership rule: unwind only locally acquired/owned handles in LIFO order; never close caller-injected borrowed resources.

---

## 4. Eight-Phase Experimental Structure & Frozen-Snapshot Isolation (§3 & §5)

```text
[Phase 1-4: Training per Family (fresh session per task)]
  Discovery (Att1 -> Hidden Test Feedback -> Att2)
      -> Unconstrained Reflection (M_assisted / T_assisted decides what to save)
      -> Save Frozen Post-Training Memory Snapshot (Snap_M, Snap_T)

[Phase 5-7: Held-Out Evaluation — STRICTLY FROZEN SNAPSHOT]
  Every held-out task starts from identical immutable Snap_M / Snap_T
  (MD_READ_ONLY=1 / TRIALMEM_MCP_PROFILE=read-only; ZERO learning across held-out tasks!):
    - Near Transfer (F1..F4)
    - Far Transfer  (F1..F4)
    - Boundary Test (F1..F4)

[Phase 8: Controlled Revision Test]
  Starting from Snap_M / Snap_T (now writable), feed Boundary Test failure diagnostics
  -> Revision Reflection (agent revises over-broad rule in M / T)
  -> Frozen Post-Revision Re-Check on Boundary Test + Near-Transfer Regression
     (verifies negative transfer fixed WITHOUT breaking valid transfer!)
```

### Strict Anti-Ceiling & Anti-Contamination Protocol (§5)
1. **Stage 0 — Calibration Pilot (`N` baseline ONLY, before locking held-out suite):**
   - Run **baseline `N` only** on 1–2 candidate tasks per family (e.g., `F1-D`, `F2-D`, `F3-D`, `F4-D` + 4 candidate transfer tasks — ~8–10 cheap calls, `~$0.15 USD`).
   - **Target baseline difficulty band:** `N` first-shot pass rate between **20% and 55%** (and final pass `< 90%` or requiring multiple attempts).
   - If any family hits a **ceiling (`N` solves 100% first-shot)**, increase subtle multi-constraint interaction in the mini-repo (NEVER by adding arbitrary hidden magic strings!) and re-calibrate BEFORE locking the independent held-out set!
   - Calibration tasks are kept strictly separate from the locked held-out evaluation tasks.
2. **No code/solution smuggling:**
   - Memory entries written during Reflection are audited automatically (token-overlap / code-block check) to ensure the agent recorded *transferable engineering lessons*, not pasted source files from Discovery.
   - Prompts NEVER force a rigid 6-field template during Reflection (per §4: natural free-form reflection).

---

## 5. Evaluation Metrics & Separation of Factors (§4 & §6)

### Task & Transfer Metrics
1. **First-Shot Success Rate** (Attempt 1) on Discovery, Near Transfer, Far Transfer, Boundary Test, and Post-Revision Re-Check.
2. **Final Success Rate** (up to 2 attempts with identical hidden test diagnostics) and **Mean Attempts to Solve**.
3. **Near-Transfer Improvement** (`(Line - N)` on `F*-NT`) and **Far-Transfer Improvement** (`(Line - N)` on `F*-FT`).
4. **Negative-Transfer Rate** (failures on `F*-BT` caused by over-applying a Discovery heuristic, relative to `N`).
5. **Repeated-Mistake Rate** (re-exhibiting the exact Discovery bug class on `F*-NT` / `F*-FT`).
6. **Revision Success Rate** (fixing `F*-BT` after Revision WITHOUT regressing `F*-NT`!).

### Factor Decomposition (Retrieval vs Content Quality vs Utilization)
To avoid conflating why a memory helped or failed, every held-out task separately records:
1. **Retrieval Hit Rate:** Did `M_assisted` / `T_assisted` retrieve the relevant self-authored experience onto the held-out task? *(Critical for Far Transfer, where domain vocabulary changes completely!)*
2. **Self-Authored Experience Quality Score (0–6 Rubric, §4):** Independent audit of each saved memory item checking presence of:
   - `[1]` Symptoms / trigger cues
   - `[2]` Causal mechanism
   - `[3]` Diagnostic method
   - `[4]` Effective engineering action
   - `[5]` Applicability limits / exclusions
   - `[6]` Verification method
   Plus verification of provenance (`origin: "agent_report"`, `status: "candidate"`) and intact immutable revision history after Phase 8!
3. **Utilization Gap (`Oracle` vs `M_assisted` / `T_assisted`):** Comparing `Oracle` against `T_assisted`/`M_assisted` on identical held-out tasks isolates whether a shortfall is due to (a) **poor self-authored lesson** (`Oracle > T_assisted` even when retrieved), (b) **retrieval miss on Far Transfer** (vocab gap), or (c) **model utilization limit** (`Oracle ≈ N`).

### Full Disaggregated Economics
Identical to P3.3: `raw_input_tokens`, `cache_read_tokens`, `cache_creation_tokens`, `output_tokens`, `delivered_mem_tok_est`, `mcp_reads/writes/errors`, phase costs (`Discovery`, `Reflection`, `Held-Out Transfer`, `Revision`), `total_cost_usd`, and `cost_per_solved_task`.

---

## 6. Execution Plan (Pending Approval)

1. **Await owner approval/amendments on this protocol.**
2. **Stage 0 (Calibration Pilot — `N` only, `~$0.15`):** Build executable mini-repos for `F1`–`F4`, verify `N` baseline sits in the non-ceiling band (`20%–55%` first-shot), adjust repo subtlety if needed, and freeze the independent held-out suite.
3. **Stage 1 (Main P3.4 Runs):** Execute `N`, `M_assisted`, `T_assisted`, and diagnostic `Oracle` across all 4 families (`Discovery → Reflection → Frozen Snapshot → Near/Far/Boundary → Revision → Re-Check`).
4. **Stage 2 (Optional `Auto` Slice):** Run `M_auto` & `T_auto` on the 1–2 families showing the sharpest Far-Transfer or Boundary divergence to isolate Assisted vs Autonomous vocabulary-gap behavior.
5. **Stage 3 (Report & Handoff):** Publish `docs/P3_4_TRANSFERABLE_COMPETENCE_RESULTS.md`, commit locally, and update MemPalace (`wing: trialmem_handoff`).

---

## 7. Open Questions for Owner Sign-Off

1. Are the **4 families** (`F1` Async Concurrency, `F2` Partial-Failure Idempotency, `F3` Derived-State Sync, `F4` Resource Lifecycle/Ownership) the right initial set, or would you like to swap/add a 5th family (e.g., *Layer Responsibility Boundary Violations*)?
2. Is **2 attempts max** (Attempt 1 + 1 feedback retry) during Discovery/Held-out appropriate, or would you prefer **3 attempts** so we have richer signal on *attempts-to-solve*?
3. For **Far Transfer** (where domain words differ completely from Discovery, e.g. Wallet Escrow → Compute Quota Lease), should `M_assisted` and `T_assisted` rely purely on lexical search (measuring the real vocabulary-mismatch challenge honestly!) — or also allow optional scope browsing / autonomous follow-up calls (already enabled in both assisted lines since MCP tools remain mounted)? *(Protocol currently keeps MCP tools mounted in both `M_assisted` and `T_assisted`, zero new mechanisms!)*
