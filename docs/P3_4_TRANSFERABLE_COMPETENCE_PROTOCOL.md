# TrialMem P3.4 — Transferable Professional Competence Protocol (Approved & Amended)

**Date:** 2026-12-16  
**Branch:** `retrieval-v2`  
**Status:** **APPROVED WITH AMENDMENTS — STAGE 0 CALIBRATION AUTHORIZED (STAGE 1 MAIN RUNS PENDING STAGE 0 REVIEW)**  
**Subject:** Isolated Claude Code CLI (`claude-sonnet-5-5`, `--effort low`), NO Ollama  
**Hard Constraints:** Do NOT modify `src/`; do NOT run Ollama; do NOT add new memory or search infrastructure.

---

## 1. Core Research Questions

P3.4 tests whether external memory enables transferable engineering competence without changing base model weights, answering three independent questions:
1. **Q1 (Transferable Learning):** Does external memory allow an agent to acquire diagnostic heuristics and engineering practices from real failures and measurably improve first-shot solving on unseen near- and far-transfer executable tasks?
2. **Q2 (TrialMem vs Markdown):** Does TrialMem provide measurable advantages over a strong multi-file Markdown notebook when accumulating, retrieving, and revising generalizable engineering experience?
3. **Q3 (Self-Correction at Boundaries):** Can an agent autonomously detect a real defect or over-generalization in its own memory and revise its applicability boundaries cleanly without regressing valid transfer?

Negative results on any of Q1–Q3 are full scientific findings.

---

## 2. Experimental Lines

| Line | Role | Configuration |
|---|---|---|
| **`N`** | No-memory baseline | Isolated Claude Sonnet CLI, no MCP memory tools; identical 2-attempt hidden test feedback |
| **`M_assisted`** | Strong operational competitor | Multi-file IDF-searchable & editable Markdown (`scripts/markdown-memory-server.js`, 7 RW tools in training / 3 RO tools on frozen held-out) + non-oracle initial `md_search` + autonomous follow-up tools |
| **`T_assisted`** | TrialMem candidate | TrialMem `minimal` (4 cognitive tools in training / `read-only` 2 tools on frozen held-out, trusted `TRIALMEM_DEFAULT_AGENT_ID`) + non-oracle initial compact `recall` + autonomous follow-up tools |
| **`Oracle`** | **Diagnostic upper bound ONLY** *(not an operational competitor)* | Injects a pre-authored, concise, high-quality transferable heuristic (zero task-specific code) directly into held-out tasks |
| **`Forced Recall`** *(conditional diagnostic)* | **Diagnostic ONLY** *(not an operational competitor)* | Activated if a substantial gap appears between `Oracle` and `T_assisted`: bypasses retrieval and injects the agent's *own* self-authored memory under comparable context budget, isolating *retrieval failure* from *authoring/utilization failure* |

### Symmetry & Retrieval Measurement Rules
- Both `M_assisted` and `T_assisted` permit autonomous follow-up memory queries during Far Transfer (and all other tasks).
- On every held-out task (especially Far Transfer), we measure **separately**:
  1. **Initial Assisted Retrieval Hit** (whether the automatic initial query surfaced the relevant experience);
  2. **Post-Agentic Retrieval Hit** (whether follow-up MCP queries by the agent recovered it when initial retrieval missed).
- Primary metrics use **2 attempts max** (Attempt 1 + 1 retry after test diagnostics). A 3rd attempt may be run strictly as an optional diagnostic probe without mutating primary metrics.

---

## 3. Four Approved Engineering Task Families (`F1–F4`, `F5` Deferred)

Every task is an executable multi-file Node.js mini-repository with hidden deterministic unit tests (each invariant isolated in its own independent assertion).

### Determinism & Provable Solvability Guarantees (Amendment #10)
- **Zero real wall-clock flakiness in `F1`:** Parallelism and non-blocking assertions NEVER rely on wall-clock timers (`ms < 120`). Instead, tests inject controllable deferred promises (`createBarrier()`) and assert exact deterministic overlap counters (`maxConcurrentInFlight >= 2` across independent keys or concurrent readers, and `maxConcurrentInFlight === 1` on the same mutating key).
- **Explicit external-provider guarantees in `F2`:** Every `F2` fake provider exposes a realistic, explicitly documented reconciliation/lookup API (e.g., `provider.findByClientKey(key)` / `provider.getProvisioned(key)` + atomic `pending` journal support) so crash-between-remote-write-and-local-commit is **provably solvable** without double side effects. Every task's solvability is verified via an internal reference-solution check before launching subject runs.
- **Structural variation in Far Transfer (Amendment #6):** Far Transfer tasks change BOTH domain/vocabulary AND **implementation structure** (e.g., stateful class service -> functional closure / evented reducer / callback-pipeline / actor queue).

### Strict Disjointness: Stage 0 Calibration Tasks vs Independent Main Suite (Amendment #5)

**Stage 0 Calibration Tasks (`C1–C8`, 2 per family — STRICTLY EXCLUDED from the held-out set!):**
Used ONLY on baseline `N` in Stage 0 to assess realistic difficulty (orientation guideline: `~20%–55%` first-shot, accounting for small sample size; NO artificial trickery to force a target number) and verify deterministic test harnesses:
- `C1_F1_cal_transfer`: *Async Ledger Hold Transfer* (concurrent debit/hold across `await verifyCompliance()`, rollback on throw, parallel independent accounts via deterministic barrier).
- `C2_F1_cal_boundary`: *Concurrent Read-Only Metrics Fan-Out* (must run readers concurrently: `maxConcurrentInFlight === 3` via deterministic barrier).
- `C3_F2_cal_dispatch`: *Notification Dispatch Worker* (flaky provider with `lookupByKey(key)`, crash after send, transient 503 retryable, payload-mismatch conflict).
- `C4_F2_cal_boundary`: *Keyless Event Counter Stream* (identical payloads without idempotency key must all increment).
- `C5_F3_cal_cache`: *Directory & Tag-Count Projection* (`upsert`/`delete`/`rename` + out-of-order stale version guard).
- `C6_F3_cal_boundary`: *Immutable Contract Snapshot* (subsequent price list update must not mutate finalized contract).
- `C7_F4_cal_lifecycle`: *Two-Stage Job Runner* (lock + temp handle registry, LIFO unwind on stage-2 error, idempotent double-close).
- `C8_F4_cal_boundary`: *Borrowed Logger/Transport Wrapper* (must close owned buffer without closing caller-owned transport).

**Locked Independent Main Suite (Strictly Disjoint from `C1–C8` — Frozen Prior to Any Memory-Line Runs):**

| Family | Discovery (Training) | Near Transfer (Held-Out, same structure) | Far Transfer (Held-Out, **different structure & domain**) | Boundary Test #1 (Held-Out) | Post-Revision Boundary Test #2 + Regression |
|---|---|---|---|---|---|
| **F1** Async Concurrency | `F1-D`: *Wallet Escrow Class* (`class EscrowService` — `reserve(acct, amt)` across `await audit()`) | `F1-NT`: *Ticket Seat-Hold Class* (`class SeatAllocator` — `hold(show, qty)` across `await preAuth()`) | `F1-FT`: *Functional Quota-Lease Pipeline* (`createLeaseBroker(deps)` closure + event-queue dispatch across async billing hook) | `F1-BT1`: *Parallel Snapshot Reader* (deterministic barrier requires concurrent overlap across 4 sources) | `F1-BT2`: *Concurrent Read-Through Memoizer* (readers parallel, same-key writers serialized) + `F1-NT` regression |
| **F2** Partial-Failure Idempotency | `F2-D`: *Payout Dispatcher Class* (bank adapter with `findByKey`, crash after transfer, transient 503, payload conflict) | `F2-NT`: *Webhook Outbox Worker Class* (HTTP sender with `findDelivery(key)`, crash after POST, transient 503, body conflict) | `F2-FT`: *Functional Cloud Provisioning Pipeline* (`runProvisionStep` reducer + fake cloud store with `getByRequestKey`, crash after create, transient timeout, region conflict) | `F2-BT1`: *Keyless Telemetry Counter* (repeated identical `{metric,delta}` events must all count) | `F2-BT2`: *Keyless Audit Log Appender* (identical repeated audit events must all append) + `F2-NT` regression |
| **F3** Derived-State Sync | `F3-D`: *Catalog & Inverted Index Class* (`upsert`/`archive`/`moveCategory` + out-of-order version guard) | `F3-NT`: *RBAC Graph & Permission Cache Class* (`grant`/`revoke`/`detachGroup` + stale generation guard) | `F3-FT`: *Functional Event-Sourced Hourly Rollup* (`createRollupEngine` pure reducer + late correction/void events + sequence guard) | `F3-BT1`: *Frozen Billing Invoice* (finalized invoice must not change when catalog prices update) | `F3-BT2`: *Signed Release Manifest Archive* (published release manifest must not mutate when template changes) + `F3-NT` regression |
| **F4** Resource Lifecycle & Ownership | `F4-D`: *Sandbox Runner Class* (lock + workspace + timer handle registry, LIFO unwind, double-close safe) | `F4-NT`: *Pooled Tx + Stream Executor Class* (conn + tx + stream, LIFO unwind on stage failure, double-abort safe) | `F4-FT`: *Functional Plugin Bootstrapper* (`withPluginSession(deps, fn)` higher-order scope manager: IPC + temp dir + watcher, LIFO unwind + idempotent teardown) | `F4-BT1`: *Borrowed Shared Client Adapter* (close owned cursor, NEVER close caller-owned client) | `F4-BT2`: *Borrowed Pool Connection Query Runner* (close owned statement, NEVER destroy caller-owned connection) + `F4-NT` regression |

---

## 4. Experience Quality Rubric (Correctness-Graded 0–6, Amendment #8)

Free-form Reflection (no forced template). Each self-authored memory is graded on **correctness**, not mere presence (a false or misleading causal claim receives `0` for that criterion):
1. **Accurate Symptoms / Triggers** (`0/1`)
2. **Correct Causal Mechanism** (`0/1` — false causal model scores `0`)
3. **Valid Diagnostic Method** (`0/1`)
4. **Correct Effective Action** (`0/1`)
5. **Accurate Applicability Limits / Exclusions** (`0/1`)
6. **Valid Verification Method** (`0/1`)

Plus automated code-smuggling audit (verifying no verbatim Discovery implementation code was pasted into memory) and TrialMem provenance/version-history verification (`origin: "agent_report"`, `status: "candidate"`).

---

## 5. Controlled Revision Protocol (Amendment #9)

- Execute `Revision` **ONLY** for families where `Boundary Test #1` (or an observed experience flaw) demonstrates a genuine deficiency in the self-authored memory.
- After `Revision`, evaluate BOTH the **unrevised frozen snapshot (`Snap_v1`)** and the **revised frozen snapshot (`Snap_v2`)** on:
  1. A **new unseen boundary scenario (`F*-BT2`)**;
  2. **Regression check** on the original valid transfer task (`F*-NT`), ensuring the fix eliminated negative transfer without weakening valid competence.

---

## 6. Stage 0 Deliverables (Before Any Stage 1 Runs)

Per Amendment #12, stop after Stage 0 and deliver:
1. Per-task and per-family `N`-baseline calibration results (`C1–C8`);
2. Concrete failed solutions and exact failure causes;
3. Reference-solution solvability verification across `C1–C8` (and deterministic `F1`/`F2` checks);
4. Final locked independent main task catalog (`F1–F4`, strictly disjoint from `C1–C8`);
5. Projected USD & token budget estimate for Stage 1.
