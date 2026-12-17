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

## 4. Next Step (Pending Owner Approval)

Review and approve [P3_4D_DECISION_INTEGRITY_PROTOCOL.md](P3_4D_DECISION_INTEGRITY_PROTOCOL.md) (10 independent non-default held-out scenarios `H1–H10`, seeded + live confirmation/apply cycles, expected `$0.10–$0.25` USD, hard budget cap **`$1.00` USD**). **DM2 and P3.5 will NOT be launched automatically.**
