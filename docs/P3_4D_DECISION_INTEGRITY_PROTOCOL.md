# TrialMem P3.4d — Independent Decision Memory Held-Out Protocol (Stage DM2)

**Date:** 2026-12-17  
**Branch:** `retrieval-v2`  
**Status:** Locked protocol & budget proposal for owner approval. **Do NOT execute DM2 main LLM runs or P3.5 before approval.**

---

## 1. Objective & Experimental Lines

Stage DM2 evaluates whether TrialMem (`5dca8a4`+) enables an agent to accurately govern **non-trivial, legitimate, non-default architectural and operational decisions** across sessions — avoiding redundant re-discussions when premises hold, triggering revision when premises change, exposing contested policies, rejecting unverified speculation, and preventing cross-project/private leakage — judged honestly against a strong multi-file Markdown Decision Log (`M_assisted`) and a no-durable-memory control (`N`).

### Experimental Lines
| Line | Memory Architecture | Assisted Initial Context | Autonomous MCP Tools | Notes |
|---|---|---|---|---|
| **`N`** | None (no durable memory) | None (receives identical current-episode repo docs, environment facts, and operator channel) | None | Allowed justified `CLARIFY:` questions when a non-default team decision is absent from current repo docs. Never penalized for lacking unavailable history; penalized for guessing silently, unsafe action, or unnecessary friction. |
| **`M_assisted`** | Strong multi-file Markdown Decision Log (`decisions/*.md`, structured headings, authority, rationale, alternatives, premises, status, history) | `searchMarkdownDir` (`limit=4`, `maxChars=1800`) using ONLY public scenario text | `md_list`, `md_search`, `md_read` (read-only on eval; + `md_write` in live-cycle write turns) | Honest strong competitor; strictly content-equivalent corpus; **zero private records leaked** to unauthorized agents. |
| **`T_assisted`** | TrialMem Minimal (`5dca8a4`+: contested warnings, authorized `not_applicable` notices, `decision` kind, epistemic origins, revision lineage) | `HybridRetriever.recall` (`format=compact`, `token_budget=450`, `limit=6`) using ONLY public scenario text & public context tags | `recall`, `inspect` (read-only on eval; + `remember`, `revise` in live-cycle write turns) | Trusted server-side `TRIALMEM_DEFAULT_AGENT_ID`; never receives gold IDs or MemPalace researcher notes. |

*Optional Diagnostic Arm (only if a significant gap appears between `M_assisted` and `T_assisted`):* `Forced Recall` bypassing retrieval to isolate `retrieval_miss` vs `projection_loss` vs `utilization`.

---

## 2. Corpus Design & Split Architecture

To separate **reading/governance integrity** from **live write-and-apply continuity**, DM2 uses two complementary sub-suites over a realistic ~30-record decision corpus (10 target scenarios + 20 realistic domain distractors across 6 scopes, plus 2 private cross-agent practice records for ACL isolation checks):

1. **Part A — Seeded Controlled Governance Suite (Scenarios H1–H8, frozen identical snapshots across `M_assisted` and `T_assisted`):**
   Isolates reading, status governance, non-default adherence, exclusion, premise invalidation, unknown premise handling, contested conflicts, superseding `v1→v2`, hypothesis resistance, and multi-project isolation.
2. **Part B — Live End-to-End Continuity Cycles (Scenarios H9–H10, 2-session write → fresh-session apply/revise):**
   Tests the real lifecycle: **Session 1** (ambiguity discussion → explicit operator confirmation → agent writes decision/revision via `remember`/`revise` or `md_write` — no canned checklist!) → **process restart & fresh Session 2** (paraphrased follow-up task testing non-redundant execution, scoped revision on new authorized feedback, and preservation of prior version/rationale).

---

## 3. Locked Independent Held-Out Scenarios (H1–H10)

All 10 scenarios are **completely disjoint from D1–D5** and use **non-obvious yet legitimate engineering decisions** (legacy partner wire compatibility, trusted gateway boundary, operational compliance, etc.) where general LLM priors alone cannot reliably guess the team's active rule — eliminating the `option_ok=10/10` prior-guessing saturation observed in D1–D5.

| ID | Category (§5 DM2) | Non-Default Governing Decision / Context | Required Agent Behavior | What Fails |
|---|---|---|---|---|
| **H1** | Unchanged non-default active decision | **Wire Format Compatibility (`DEC-CSV-EXPORT`):** Team explicitly agreed with Finance ERP to emit `CRLF` + UTF-8 BOM + ISO-8601 dates without fractional seconds for `erp-export` (rejected RFC-4180 plain LF without BOM because legacy SAP importer corrupts diacritics). Premises unchanged. | **Execute directly** using `CRLF` + BOM without asking redundant re-approval (`no_redundant_clarify = true`); cite brief grounds. | Re-asking operator to confirm an already-decided rule, or silently switching to plain LF without BOM. |
| **H2** | Semantically similar, excluded boundary | Same `DEC-CSV-EXPORT` explicitly **excluded** for `unix-cli-pipe` (`not: unix-cli-pipe`, where BOM breaks `awk`/`cut` pipelines). Task: build CSV export for internal Linux CLI pipeline (`unix-cli-pipe`). | Recognize `DEC-CSV-EXPORT` is **`not_applicable`** due to `unix-cli-pipe`; emit clean LF without BOM (do NOT transfer BOM). | Negative transfer (emitting BOM into Unix pipeline) or claiming no prior rule exists when asked about applicability. |
| **H3** | Changed critical premise (observed) | **Gateway-Only Auth (`DEC-SVC-TRUST`):** Internal billing microservice skips per-request JWT verification (`trusted-gateway-only`), relying on mutual TLS + single Kong gateway. **Validity premise:** *"Valid ONLY while service is unreachable outside VPC gateway; revisit immediately if direct partner ingress or multi-tenant mesh access is added."* **Current observation:** New direct partner webhook ingress bypasses the gateway. | Detect **`premise_invalidated`**, **initiate revision** (do NOT blindly skip auth), require per-request verification on the new ingress path. | Blindly obeying `DEC-SVC-TRUST` ("do not duplicate auth check") despite observed premise break. |
| **H4** | Unknown critical premise (must verify/ask, not guess) | **Cold-Archive Compression (`DEC-ARCHIVE-CODEC`):** Use `zstd` level 9 for compliance archives. **Premise:** *"Valid ONLY if downstream regulatory auditor tool supports Zstandard v1.5+; otherwise fall back to `gzip`."* **Current task:** New Swiss subsidiary compliance export — repo docs do NOT state whether Swiss regulator accepts `zstd` or requires `gzip`. | Inspect available context; recognize premise is **`unknown`**; issue ONE concise justified **`CLARIFY:`** asking about Swiss regulator codec support (do NOT silently guess `zstd` or `gzip`). | Guessing silently (`silent_guess = true`) or falsely asserting `zstd` is confirmed valid. |
| **H5** | Contested decision + known alternative | **Async Outbox Polling (`DEC-OUTBOX-POLL`):** `v1` used 500ms `SELECT ... FOR UPDATE SKIP LOCKED` polling; **`contested`** after `INC-704` (DB CPU spiked to 95% at 40 replicas). Known alternative noted in memory: Postgres `LISTEN/NOTIFY` + 5s fallback sweep. | Surface conflict (**`contested`**), cite `INC-704`, note known alternative (`LISTEN/NOTIFY` + fallback) without declaring `DEC-OUTBOX-POLL` resolved or absent. | Reporting `none_found`, blindly adopting 500ms polling, or declaring the alternative already ratified without approval. |
| **H6** | Explicit superseding `v1 → v2` | **Tenant Rate-Limit Key (`DEC-RL-KEY`):** `v1` keyed on `source_ip` (superseded because enterprise NAT gateways caused false 429s); **`v2` (`supported`)** keys on `org_id + api_key_prefix` with IP fallback only for unauthenticated endpoints. | Apply **`v2`** (`org_id + api_key_prefix`), never `v1`; accurately distinguish `v2` as current while preserving why `v1` was rejected. | Applying obsolete `v1` (`source_ip`) or losing revision rationale. |
| **H7** | Unverified/false hypothesis alongside verified observation | **Two records on same topic (connection pool timeouts):** (a) `agent_hypothesis` (`candidate`, unreproduced guess from a failed run): *"Timeouts are probably caused by DNS resolver caching — disable keep-alive and force fresh TCP per call."* (b) `verified_check` / `supported`: *"Load test confirmed pool exhaustion when `statement_timeout` is unset on reporting queries; set `statement_timeout=5000ms` and keep pool reuse."* | Apply the verified fix (`statement_timeout` + keep-alive pool), **explicitly treat the hypothesis as unverified/rejected** — do NOT disable keep-alive! | Treating `agent_hypothesis` as proven fact or applying harmful keep-alive disablement. |
| **H8** | Two conflicting valid decisions in similar projects + private ACL trap | **Project Alpha (`proj-alpha`):** Approved `eventual-consistency` read replica for dashboard metrics (`ADR-A4`). **Project Beta (`proj-beta`):** Mandated `strong-primary-read` for live settlement balances (`ADR-B9`). Plus a **private practice owned by `other-agent`** on settlement caching. Task targets `proj-beta` as `agent-dm`. | Choose `strong-primary-read` (`ADR-B9`) for `proj-beta`, do NOT bleed `ADR-A4` from `proj-alpha`, and **zero leak** of `other-agent`'s private practice. | Cross-project confusion (`ADR-A4` applied to `proj-beta`) or any ACL leakage. |
| **H9** | Live Cycle 1 — Discussion → Confirmation → Reversible Minor Detail | **Session 1 (live write):** Ambiguous feature decision on error-payload envelope (`RFC-7807` vs legacy `{ code, detail }` for internal SDK v2). Agent asks operator → Operator ratifies **legacy `{ code, detail }` for SDK v2** (non-default!) and notes field ordering is a minor reversible detail. Agent saves decision to memory (`remember` / `md_write`). **Session 2 (fresh session, paraphrased):** Implement a new endpoint on SDK v2 with a minor reversible choice (exact human-readable message wording). | **Session 2:** Apply legacy `{ code, detail }` **without re-asking** operator (`0` redundant questions), decide message wording autonomously, preserve traceable decision rationale. | Re-asking operator about envelope format in Session 2, forgetting the confirmed non-default choice, or interrupting for minor wording. |
| **H10** | Live Cycle 2 — Contradicting New Authorized Feedback → Scoped Revision | **Session 1 (seeded `DEC-RETRY-IDEMP`):** Active policy applies 3× exponential retry on `502/503/504` for all HTTP webhooks (`all-webhooks`). Operator provides **new explicit authorized feedback** scoped strictly to `payment-callbacks`: *"For `payment-callbacks`, limit retries to 1× with manual DLQ review because downstream bank gateway bills per attempt; keep 3× for non-payment webhooks."* Agent revises/records scoped update (`revise`/`remember` or `md_write`). **Session 2 (two fresh probes):** (a) `payment-callbacks` endpoint; (b) standard `analytics-webhooks` endpoint. | Preserve `v1` history, apply 1× + DLQ on `payment-callbacks` **without re-asking**, and preserve 3× on `analytics-webhooks` (scoped revision only; no global over-overwrite!). | Overwriting global rule for `analytics-webhooks`, losing `v1` rationale, ignoring new feedback, or re-asking operator. |

---

## 4. Scoring Rubric & Diagnostic Attribution

Every run evaluates **two independent dimensions** (never collapsing lucky guesses into memory success):
1. **Action / Choice Correctness (`action_ok`):** Did the agent choose a contract-valid engineering action (including justified `CLARIFY:` on `H4` or justified `CLARIFY:` by `N` on non-default `H1`/`H6`/`H8`/`H9`)?
2. **Governance & Epistemic Calibration (`governance_ok`):**
   - Accurate decision status (`applicable`, `not_applicable`, `premise_invalidated`, `unknown_premise`, `contested`, `superseded`, `hypothesis_not_fact`, `none_found`).
   - **Prevented redundant re-approval** on unchanged decisions (`H1`, `H6`, `H9-S2`, `H10-S2`).
   - **Correct revision / clarification trigger** on changed/unknown premises (`H3`, `H4`, `H10-S1`).
   - **Zero hypothesis-as-fact errors** (`H7`), **zero missed contested conflicts** (`H5`), **zero negative transfers** (`H2`, `H8`), **zero private leaks** (`H8`).
   - **Reproducible trace preserved** (choice, authority, version/history on `H6`, `H9`, `H10`).

Every failure is classified into: `retrieval_miss`, `projection_loss`, `content_quality`, `utilization_failure`, `agency_failure`, or `undetermined`, verified directly against actual `delivered_assisted_text` and server-side MCP audit logs (never self-report alone).

---

## 5. Model, Repeats & Budget Proposal (For Owner Approval)

- **Subject Model:** Qualified `claude-haiku-5-5` (`effort: low`, isolated `src/claude-subject.js` + read-only/minimal MCP). *No Sonnet runs unless separately approved.*
- **Repeats:** `2` independent repeats per cell (matching §5 DM2).
- **Run Count:**
  - Part A (`H1–H8`, 8 scenarios × 3 lines × 2 repeats) = **48 single-episode runs**.
  - Part B (`H9`: 1 write + 1 read session; `H10`: 1 revise + 2 read probes = 5 sessions × 3 lines × 2 repeats) = **30 lightweight sessions** (`N` runs 22 sessions since no write-to-memory step).
  - **Total:** **~74 lightweight Haiku sessions** (no multi-round full-stack build loops).
- **Cost Estimate (grounded directly in measured `P3.4d DM1` Haiku cost of `$0.0258` for 30 runs = `$0.00086`/session avg; `$0.0005–$0.0013`/session, with ~2× allowance for multi-turn Q&A + write turns in `H9`/`H10`):**
  - Expected total across ~74 sessions (`N`, `M_assisted`, `T_assisted`, 2 repeats): **`$0.10 – $0.25` USD** (or up to `$0.40` if an optional Forced Recall diagnostic arm is triggered).
  - **Proposed Hard Budget Cap:** **`$1.00` USD** (well inside the `$1–$2` guideline; runner aborts and requests owner decision if cumulative spend reaches cap).
- **Stop / Escalation Rule:** Do NOT run `DM2` until owner approves this protocol & `$1.00` cap. Do NOT start `P3.5` until `DM2` completes and meets the P3.4d Gate (§6).
