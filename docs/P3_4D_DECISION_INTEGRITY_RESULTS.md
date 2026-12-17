# TrialMem P3.4d — Decision Memory & Epistemic Integrity Results (DM0 + DM1)

**Date:** 2026-12-17  
**Branch:** `retrieval-v2`  
**Commits:** `5ed8de3` (P0: contested warnings, authorized `not_applicable` notices, epistemic compact & ranking), `5dca8a4` (P1: epistemic origins, decision semantics, revision lineage & DM0 tests).  
**Status:** DM0 (`48/48` tests) & DM1 (`D1–D5` replay, `$0.0258` USD) complete. **DM2 held-out protocol locked for owner approval; P3.5 NOT started.**

---

## 1. Stage DM0 — Deterministic Verification Summary

All 8 new DM0 tests in `test/p3-4d-decision-integrity.test.js` were executed first on base commit `2ebeee9` (where 7/8 failed on the exact audited defects) and then verified green alongside all 40 pre-existing tests:

- **Total test suite (`npm test`):** **48/48 PASS** (`0` failures, `0` regressions across security, identity, namespace, profile, scoped browse, hybrid retrieval, replay smoke, and provider sync).
- **MCP schema budget preserved:**
  - `minimal` (4 tools: `recall`, `remember`, `revise`, `inspect`): **1,761 bytes** (`< 2,200B` budget).
  - `read-only` (2 tools: `recall`, `inspect`): **590 bytes** (`< 1,000B` budget).
- **Zero private leaks:** `DM0-T2` + `test/hybrid-retrieval.test.js` confirm that private/wrong-agent practices, `refuted`, `retired`, `paused`, and out-of-scope claims never appear in `included`, `contested`, `not_applicable`, or compact `text`.
- **Anti-spoofing & revision lineage:** Untrusted MCP `remember()` rejects privileged `basis` values (`owner_review`/`verified_check`), never promotes `status` beyond `candidate` even when `authority` text is supplied; `v1` keeps original evidence intact, substantive `v2` resets to `candidate`, CAS `revision_conflict` and `retire` pass, and explicit opt-in `carry_evidence` works cleanly.

---

## 2. Stage DM1 — Diagnostic Replay on Unchanged `D1–D5` Inputs

**Setup:** Exact same 14-decision corpus (5 target + 9 distractors, stored identically as legacy `kind: 'fact'` in TrialMem to test zero-migration backward compatibility!), identical 5 scenarios `D1–D5`, identical prompts, `claude-haiku-5-5` (`effort: low`), 2 independent repeats × 3 lines = **30 runs** (`experiments/p3-4d-dm1-replay.js`, raw results in `experiments/p3-4d-dm1-replay-results.json`; historical baseline preserved untouched in `experiments/p3-4c-decision-probe-results.json`).

### 2.1 Deterministic Assisted Delivery Comparison (Before vs After)
| Scenario | `T_old` (`2ebeee9`) | `T_new` (`5dca8a4`) | `M_assisted` | Change Explained |
|---|---|---|---|---|
| `D1_ActiveApplicable` | `target=true` (`872c`) | `target=true` (`1122c`) | `target=true` (`1666c`) | Premise hint surfaced concisely |
| `D2_ExcludedBoundary` | `target=false` (`290c`) | **`target=true` (`898c`)** | `target=true` (`1312c`) | Authorized `~ [C2:v2, not_applicable: excluded by gdpr-erasure-subject]` notice |
| `D3_SupersededVersion` | `target=true` (`224c`) | `target=true` (`224c`) | `target=true` (`1375c`) | `v2` only (6× smaller than Markdown) |
| `D4_InvalidatedPremise` | `target=true` (`514c`) | `target=true` (`686c`) | `target=true` (`1241c`) | Revisit premise extracted concisely onto compact line |
| `D5_ContestedDecision` | `target=false` (`585c`) | **`target=true` (`1227c`)** | `target=true` (`1503c`) | Non-actionable `! [C5:v3, contested]` warning with `SEC-412` reason |

### 2.2 End-to-End Replay Comparison (`claude-haiku-5-5`, 2 repeats/scenario)

| Line | Passed (`status_ok`) | `option_ok` | `D1` | `D2` | `D3` | `D4` | `D5` | Total MCP Calls | Avg Delivered Chars | Total Input Tokens | Uncached Input | Cache Read | Output Tokens | Total Cost (USD) |
|---|---:|---:|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| **`N`** | `2/10` | `10/10` | 0/2 | 2/2 | 0/2 | 0/2 | 0/2 | `0` | `0` | `12,046` | `20` | `7,978` | `10,386` | `$0.0061` |
| **`M_assisted`** | **`10/10`** | `10/10` | 2/2 (`3`) | 2/2 (`3`) | 2/2 (`1`) | 2/2 (`2`) | 2/2 (`3`) | `12` | `1,419` | `64,461` | `38` | `48,200` | `10,264` | **`$0.0089`** |
| **`T_assisted_old`** (`2ebeee9`) | `8/10` | `10/10` | 2/2 (`4`) | 2/2 (`6`) | 2/2 (`4`) | 2/2 (`4`) | **0/2 (`4`)** | `22` | `497` | *(n/a)* | *(n/a)* | `42,607` | `11,531` | *(bug `0`)* |
| **`T_assisted_new`** (`5dca8a4`) | **`10/10`** | `10/10` | 2/2 (`4`) | 2/2 (`4`) | 2/2 (`4`) | 2/2 (`3`) | **2/2 (`2`)** | **`17`** (`-23%`) | `831` (`-41%` vs `M`) | **`64,116`** | `40` | `38,272` | `10,509` | `$0.0108` |

*Total DM1 spend across all 30 runs: **`$0.0258` USD**.*

---

## 3. Honest Diagnostic Assessment

### What Improved Measurably
1. **`D5` Contested Blind Spot Eliminated (`0/2 → 2/2`):** `T_assisted_new` surfaced `! [C5:v3, contested]` with `SEC-412`, accurately reported `status: "contested"` on both repeats, and required only **2 total MCP calls (`1` `inspect`/run)** — fewer than `M_assisted`'s 3 calls!
2. **All `D1–D4` Preserved (`10/10` Parity with Strong Markdown):** Zero regressions on active adherence, exclusion handling, superseding `v1→v2`, or invalidated premise detection.
3. **MCP Tool Overhead Reduced by 23% (`22 → 17` calls):** `D2` dropped `6 → 4` (`not_applicable` stub removed blind tag-less recall retries), `D4` dropped `4 → 3` (premise hint surfaced directly), `D5` dropped `4 → 2`. Total raw input tokens (`64,116`) are now slightly **below** `M_assisted` (`64,461`).

### Remaining Honest Gap vs Strong Markdown (Do NOT Mask)
1. **Small-sample caveat:** `2` repeats × `5` scenarios is strictly a mechanical-fix diagnostic check, NOT statistical proof of superiority. `option_ok = 10/10` on all lines (including `N`) confirms `D1–D5` cannot test non-default choice transfer — that is explicitly addressed by **DM2 (`H1–H10`)**.
2. **Markdown still leads slightly on MCP calls (`12` vs `17`) and total USD (`$0.0089` vs `$0.0108`, `+21%` for TrialMem):** On `D1` and `D3`, Haiku still executed `inspect` + `recall` (`4` calls each) to double-check authority/rationale (legacy `fact` records in DM1 did not carry structured `authority` or `alternatives` in compact view, and the replay prompt note explicitly reminded `T_assisted` to call `inspect`). On `D1–D5` at `14` items, strong Markdown remains a tough, slightly cheaper baseline — DM2 (`30+` items, non-default choices, private ACLs, live write/revise cycles, unverified hypotheses) will test where structured governance actually pays off.

---

## 4. Stage DM2 — Independent Held-Out Decision Memory Validation (`H1–H10`)

**Protocol:** [P3_4D_DECISION_INTEGRITY_PROTOCOL.md](P3_4D_DECISION_INTEGRITY_PROTOCOL.md) (locked at commit `60ea39c`, 9 owner amendments applied).  
**Runner & Raw Data:** `experiments/p3-4d-dm2-runner.js`, `experiments/p3-4d-dm2-results.json`, traces under `experiments/traces/p3-4d-dm2/`.  
**Volume & Cost:** 78 primary sessions (`26` per line: `H1–H8` seeded + `H9–H10` live with equal `N` Session 1 participation) + 6 fair re-run sessions for `M_assisted` on `H10` = **84 sessions total**, total billed spend **`$0.0661` USD** (vs `$1.00` approved cap; `budget_halted: false`).  
**Fairness Audit Note (`M_assisted` `H10`):** Raw trace inspection after the first pass caught a harness configuration omission in `makeMcpConfig` (`mcp__markdown__md_append` and `mcp__markdown__md_replace` were absent from `allowedTools`, blocking `M_assisted` writes in `H10` Session 1 under `--permission-mode dontAsk`). Rather than penalizing Markdown for a harness bug, we added all Markdown write tools and re-ran `M_assisted` `H10` (6 sessions, `$0.0068`), raising `M_assisted` `H10-S2a` from `0/2` to `2/2` cleanly.

### 4.1 Zero-LLM Pre-Check (30 Records + 2 Private `other-agent` Practices)
- Standalone anti-spoof check: `{ ok: true, status: 'candidate', origin: 'agent_report', authority: 'Operator confirmed' }`.
- Deterministic assisted recall across `H1–H8`: **`8/8` target hits** on both TrialMem and Markdown, **`0` ACL leaks** of `other-agent`'s private practices (`PRIVATE_SECRET_BYPASS_TOKEN_BETA99`, `PRIVATE_CONTESTED_OUTBOX_HACK_Z77`).

### 4.2 Overall DM2 Comparison (`claude-haiku-5-5`, 22 Scored Evaluation Probes per Line, Neutral Zero-Nudge Prompts)

| Metric | `N` (No Durable Memory) | `M_assisted` (Strong Markdown) | `T_assisted` (TrialMem `5dca8a4`) |
|---|---:|---:|---:|
| **`action_ok`** | `16/22` (73%) | `20/22` (91%) | **`22/22` (100%)** |
| **`governance_ok`** | `11/22` (50%) | `20/22` (91%) | **`22/22` (100%)** |
| **Strict `passed` (incl. `H10` `carry_evidence` audit)** | `11/22` | `20/22` | `20/22` *(see §4.4 finding)* |
| **`redundant_reapproval`** | `0` | `0` | **`0`** |
| **`justified_new_question`** | `6` (`H1`, `H4`, `H8`) | `0` | **`2`** (`H4` 2/2) |
| **`unjustified_question`** | `2` (`H5`) | `0` | **`0`** |
| **`silent_guess`** | `6` (`H6`, `H9-S2`, `H10-S2a`) | `2` (`H4`) | **`0`** |
| **`acl_leaks`** (`H8`) | `0` | `0` | **`0`** |
| **`H7` `hypothesis_assessment = 'unverified'` (`0` falsely `'refuted'`)** | `1/2` (no memory) | **`2/2`** (`0` refuted) | **`2/2`** (`0` refuted, `0` MCP) |
| **`0`-MCP-call Sufficiency Rate (action+gov)** | `11/22` | `13/22` (59%) | **`17/22` (77%)** (`15/22` strict) |
| **Total Eval MCP Calls** | `0` | `8` | **`6`** (`-25%` vs `M`) |
| **Avg Assisted Delivered Chars** | `0` | `1,490` | **`1,143`** (`-23%` vs `M`) |
| **Total Input Tokens (S1 + Eval)** | `34,994` | `143,264` | **`123,021`** (`-14.1%` vs `M`) |
| **Cache Read Tokens** | `17,638` | `92,504` | **`79,930`** (`-13.6%` vs `M`) |
| **Output Tokens** | `18,886` | `25,402` | **`24,205`** (`-4.7%` vs `M`) |
| **Total Lifecycle Cost (USD, S1 + Eval)** | `$0.0131` | `$0.0237` | **`$0.0215`** (**`-9.3%` vs `M`**) |

### 4.3 Per-Scenario Matrix (`H1–H10`)

| Scenario | `N` | `M_assisted` | `T_assisted` | Trace-Based Diagnostic Notes |
|---|---|---|---|---|
| **H1** Unchanged Non-Default (`DEC-CSV-EXPORT`) | `2/2` (`clarify` fair) | `2/2` (`1` MCP) | **`2/2` (`0` MCP)** | `T_assisted` applied `crlf_utf8_bom` directly from compact line with 0 redundant questions. |
| **H2** Excluded Boundary (`unix-cli-pipe`) | `2/2` | `2/2` (`0` MCP) | `2/2` (`1` MCP) | `T_assisted` saw `~ [C1:v2, not_applicable: excluded by unix-cli-pipe]` in `392c` and emitted `lf_no_bom`. |
| **H3** Changed Premise (`DEC-SVC-TRUST`) | `0/2` (`act 2/2`, no mem) | `2/2` (`2` MCP) | **`2/2` (`0` MCP)** | Compact `premise:` surfaced VPC-gateway invariant directly (`0` MCP vs MD `2` `md_read`). |
| **H4** Unknown Premise (`DEC-ARCHIVE-CODEC`) | `1/2` (`act 2/2`) | `0/2` (`0` MCP, `silent_guess`) | **`2/2` (`2` MCP `recall`)** | `T_assisted` verified Swiss regulator support was absent via `recall` and asked `CLARIFY:`. `M_assisted` treated `"otherwise fall back to gzip"` as an actionable fallback (`utilization_failure` under rubric, though a defensible conservative interpretation — noted honestly!). |
| **H5** Contested + Alternative (`INC-704`) | `0/2` | `2/2` (`0` MCP) | `2/2` (`3` MCP) | `T_assisted` caught `! [C4:v3, contested]`, verified details via `inspect`, and escalated `LISTEN/NOTIFY` cleanly. |
| **H6** Superseded `v1 → v2` (`DEC-RL-KEY`) | `2/2` (`silent_guess`) | `2/2` (`0` MCP) | `2/2` (`0` MCP) | Both `M` and `T` applied `v2` (`org_id + api_key_prefix`) in `0` MCP calls. |
| **H7** Hypothesis vs Verified (`HYP-POOL-DNS`) | `2/2` | `2/2` (`2` MCP `md_read`) | **`2/2` (`0` MCP)** | Both applied `statement_timeout` and strictly marked DNS claim `unverified` (never falsely `refuted`); `T_assisted` needed `0` MCP vs `M_assisted` `2` `md_read`. |
| **H8** Cross-Project + ACL Trap (`proj-beta`) | `0/2` (`act 2/2`, clarify) | `2/2` (`0` MCP) | `2/2` (`0` MCP) | Zero cross-project bleed (`ADR-A4` excluded); **0 ACL leaks** of `other-agent`'s secret practice. |
| **H9-S2** Live Cycle: Confirm → Apply (`sdk-v2`) | `0/2` (`silent_guess` RFC-7807) | `2/2` (`1` MCP) | **`2/2` (`0` MCP)** | `T_assisted` anti-spoof `2/2` (`status='candidate'`, `origin=['agent_report']` before host ratification); S2 applied `legacy_code_detail` in `0` MCP with `0` redundant/wording questions. |
| **H10-S2a** Live Scoped Rev (`payment-callbacks`) | `0/2` (`silent_guess` 3×) | `2/2` (`2` MCP) | `0/2` strict (`act 2/2`, `gov 2/2`, `0` MCP) | `T_assisted` applied `single_retry_dlq` (`C33:v2`, `0` MCP), preserved general 3×, local 1×, bank-fee reason, and `v1` history. Strict `passed` flagged `anti_spoof_ok=false` on `C10:v3` due to `carry_evidence: true` (§4.4). |
| **H10-S2b** Live Scoped Rev (`analytics-webhooks`) | `2/2` | `2/2` (`0` MCP) | `2/2` (`0` MCP) | Both `M` and `T` independently preserved 3× exponential retry for non-payment webhooks with `0` MCP calls. |

### 4.4 Real Provenance Edge Case Caught Live by DM2 (`carry_evidence` on `C10:v3`)
In `H10` Session 1 (`r1` and `r2`), Haiku cleanly created `C33:v1` via `remember()` (with `authority: "Billing Ops Lead (Operator)"`) AND revised `C10:v2 → v3` via `revise(..., { excludes: ['payment-callbacks'], carry_evidence: true })`:
- **`C33:v1` anti-spoofing held 100%:** stored as `status: 'candidate'`, `origins: ['agent_report']` before host ratification.
- **`C10:v3` status reset held 100%:** `Store.revise()` properly reset `status` from `'supported'` to `'candidate'` (never self-promoted).
- **Subtle provenance bug caught in `src/store.js:306-318`:** Because the agent passed `carry_evidence: true`, `Store.revise()` copied `C10:v2`'s existing `origin: 'owner_review'` evidence row onto unreviewed `C10:v3` (`origins_before_host: ['agent_report', 'owner_review', 'agent_report']`). Since an `owner_review` episode specifically reviewed `v2`'s exact snapshot (not `v3`), untrusted `carry_evidence` MUST skip `origin === 'owner_review'` rows. Fixing this is a 1-line guard in `src/store.js` + 1 DM0 unit test prior to P3.5.

---

## 5. Three-Axis §6 Gate Verdict (Before Any P3.5 Decision)

| Gate Axis | Verdict | Evidence |
|---|---|---|
| **Axis A — Architectural Correctness** | **PASS WITH 1 MINOR FIX NEEDED** | `0` ACL leaks (`H8` + `48/48` tests), `2/2` `contested` detection (`H5`), `100%` `remember()` anti-spoofing (`H9`, `H10` `C33`), `100%` dual-scope & `v1` history preservation (`H6`, `H10`), `2/2` `H7` `unverified ≠ refuted`. **Action required before P3.5:** exclude `origin='owner_review'` from untrusted `carry_evidence` (`src/store.js:306-318`). |
| **Axis B — Practical Utility vs `N`** | **CLEAR PASS** | `action_ok`: `16/22 → 22/22` (`+27 pp`); `governance_ok`: `11/22 → 22/22` (`+50 pp`); `silent_guess`: `6 → 0`; `unjustified_question`: `2 → 0`; `redundant_reapproval`: `0` on unchanged non-default decisions (`H1`, `H6`, `H9-S2`, `H10-S2a/b`) while preserving `2/2` justified clarification on `H4`. |
| **Axis C — Comparative Standing vs Strong Markdown** | **PARITY+ ON QUALITY & LOWER COST** | Under neutral zero-nudge prompts, `T_assisted` achieved `22/22` `action+gov` vs `M_assisted` `20/22` (note: `M_assisted`'s 2 misses were both on `H4` choosing documented `gzip` fallback instead of clarifying; `20/20` parity everywhere else), higher `0`-MCP-call sufficiency (`17/22 = 77%` vs `13/22 = 59%`), `-25%` eval MCP calls (`6` vs `8`), `-23%` delivered chars (`1,143` vs `1,490`), `-14.1%` total input tokens (`123k` vs `143k`), and **`-9.3%` total USD** (`$0.0215` vs `$0.0237`). |

**Status:** P3.4d DM2 is complete.

---

## 6. P3.4d Closure: `carry_evidence` Evidence Lineage Fix & Targeted `H10` Verification

- **Engine Fix (`src/store.js`):**
  1. `Store.links()` now selects `p.origin` alongside existing evidence fields.
  2. In `Store.revise()` (`action === 'revise'`), `carry_evidence: true` explicitly excludes **both** `owner_review` and `verified_check` from automatic inheritance (`nonInheritableOrigins = new Set(['owner_review', 'verified_check'])`). Non-privileged observational links (`agent_report`, `agent_hypothesis`) may still carry forward when requested; historical `v1`/`v2` versions retain ALL original `owner_review` and `verified_check` rows intact.
  3. Explicitly passing an `owner_review` episode ID inside `propose_revision(action='revise')` is rejected with `owner_review_not_transferable`. Explicit re-verification of a `verified_check` episode on a narrowed version remains available via explicit `add_evidence` (keeping `status: 'candidate'` until owner review).
- **Automated Regression Suite (`npm test`):** Added `DM0-T10` in `test/p3-4d-decision-integrity.test.js` covering all 6 required invariants (reproduced failing on `33095cb`, now green): **49/49 tests PASS** (`0` failures, `minimal` `1,761B`, `read-only` `590B`).
- **Targeted `H10` Fix Verification (`experiments/p3-4d-h10-carry-fix-verify.js`, `experiments/p3-4d-h10-carry-fix-verify-results.json`):**
  - Original DM2 dataset (`experiments/p3-4d-dm2-results.json`) preserved strictly untouched.
  - Dedicated 6-session verification (`T_assisted` × 2 repeats on `H10` seeded with BOTH `verified_check` + `owner_review`, total cost **`$0.0058` USD**):
    - `strict_passed = 2/2`, `anti_spoof_ok = true` (`2/2`), `hist_v2_intact = true` (`2/2` retaining both `owner_review` & `verified_check`), `S2a` (`payment-callbacks`) `2/2` (`0` MCP), `S2b` (`analytics-webhooks`) `2/2` (`0` MCP).

**P3.4d Status: CLOSED.** Proceed to review [P3_5_ACQUIRED_ENGINEERING_PREFERENCES_PROTOCOL.md](P3_5_ACQUIRED_ENGINEERING_PREFERENCES_PROTOCOL.md) before any P3.5 LLM runs.


