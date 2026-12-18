# TrialMem P3.6a — Memory Quality, Delivery Integrity & Task B Closure Audit

- **Date:** 2026-12-18
- **Triggered by:** Lumen review `tm-msg-20261218-lumen-to-gemini-05` + Owner P3.6a technical iteration directive
- **Frozen Corpus Status:** `T_warm_transfer` (`t_warm_transfer.sqlite`, `sha256: 764a86217f4e...`), `M_warm_transfer` (7 `.md` files, `57,227` B), `t_warm_transfer_snapshot.json` (`a24e79ee0c1f...`), `consolidation-trace.jsonl` (`98099ccdc986...`), and all 26 claims remain **100% unchanged** (`0` mutations, `0` owner-repo touches, `\$0.00` paid LLM spend).

---

## 1. Memory Delivery Integrity & 1200-Char Truncation Audit

### Finding: Truncation Occurred **Exclusively in Experimental CLI Logging**, Not in Engine Retrieval/Projection or MCP

Lumen observed in `experiments/p3-6-warmstart/consolidation-trace.jsonl`:
- `17` `recall` events: `4` empty (`"No matching memories."`), `7` intact (`< 1,200` chars), and `6` cut off at **exactly `1,200` chars** mid-sentence inside the second claim (`recalls #3, #5, #10, #13, #14, #15`) — plus all `3` `inspect` events (`C12`, `C16`, `C14`) also cut at `1,200` chars.

Layer-by-layer inspection established the exact boundary:

| Layer | File & Lines | Truncates Claims Mid-Sentence? | Measured Evidence |
| --- | --- | --- | --- |
| **Retrieval / Compact Projection** | `src/projection.js:115-205` (`projectCompact`) | **NO** | Whole-claim atomic gating under `token_budget: 700` (~2,450 ASCII chars). Drops optional `premise` hint first (`160`-char cap in `extractPremiseHint:23`), never strips `if:`/`not:` conditions or epistemic tags (`{unverified}`, `candidate`, `hypothesis`), and omits whole overflowing claims cleanly (`omitted_for_budget++`). Verified by live probe `Recall15` (`1,848` chars, 2 complete intact claims `C14`+`C17` + `[+1 omitted by budget]`) and new unit test `TaskB-12`. |
| **Cognitive Facade** | `src/cognitive.js:150-237` | **NO** | Passes `projectCompact()` text verbatim without slicing. |
| **MCP Server Wrapper** | `src/server.js:130-138` | **NO** | Returns `{ content: [{ type: 'text', text }] }` completely untruncated; `appendMcpAuditLog` records `result_chars: text.length` only. |
| **Experimental CLI Logger** | `experiments/p3-6-warmstart/tm-cli.mjs:122` & `:172` | **YES (LOG ONLY)** | `--batch` logged `output.slice(0, 1200)` (`:122`) and single-call logged `output.slice(0, 1000)` (`:172`), while printing the **untruncated** `rec.output` to `stdout` (`:120, :137`). |

### Secondary Observability & Budget Findings (Non-Blocking; Retrieval Unchanged)
1. **Tight-budget footer / `not_applicable` starvation (`src/projection.js:174-203`):** When 3 long (~800-char) claims pack up to `2,421–2,437` chars inside `token_budget = 700`, remaining budget (~13–29 chars) is too small to append either the `not_applicable` notice or the 58-char `[+N omitted by budget; use inspect or increase budget]` footer, so both can be silently omitted even though `omitted_for_budget > 0`. Logged as a known projection trade-off (do NOT increase `token_budget` to mask it; shorter atomic claims directly relieve this pressure).
2. **Premise hint cap (`src/projection.js:23`):** `extractPremiseHint()` intentionally trims optional `premise` text to `160` chars (`…`); full premise remains accessible via `inspect`.
3. **Phase C orchestration forwarding detail:** During Phase C, `tm-cli.mjs` stdout returned full untruncated `recall` text to the coordinator, which then passed concise per-claim digests (plus `inspect` fields) to the isolated consolidation subagent in Turns 2B/3B/4B. Future harness runs should forward raw untruncated tool outputs verbatim and log them untruncated.

### Minimal Harness Fix Applied
- Updated `experiments/p3-6-warmstart/tm-cli.mjs` (both `--batch` and single-call modes) to record full untruncated `output`, `output_chars`, and `truncated: false` in JSONL logs.
- Frozen `experiments/p3-6-warmstart/consolidation-trace.jsonl` was **NOT** rewritten.
- `src/projection.js`, `src/retrieval.js`, and `token_budget` were **NOT** modified.

---

## 2. Task B Edge Semantics Closure (Red → Green TDD)

All edge cases raised in `tm-msg-20261218-lumen-to-gemini-03` and `-05` were tested deterministically in `test/p3-5-lineage-provenance.test.js` (`TaskB-9` .. `TaskB-12`):

| Check | Test | Pre-Fix Result | Verdict & Minimal Fix |
| --- | --- | --- | --- |
| **`carry_evidence=true` + `from_counterexample=true`** | `TaskB-9` | **FAIL (Confirmed Mechanical Defect)** | `src/store.js:326-339` previously copied old `pro` (`agent_report`) evidence from the contested parent onto the newly narrowed child (`v+2`), falsely attributing pre-counterexample support to a changed proposition. **Fixed:** Rejected explicitly with `carry_evidence_with_counterexample_forbidden` in both `src/store.js` and `src/cognitive.js` (checked before episode creation so zero orphan episodes or dangling contested versions are written). |
| **`add_evidence` after atomic `contest → revise` + `owner_review` smuggling** | `TaskB-10` | **FAIL on `owner_review` smuggling (Confirmed Mechanical Defect)** | Fresh `add_evidence` on `v4` (`candidate`) already attached cleanly to `v4→v5` without auto-upgrading via historical `v2` `owner_review`. **However**, `appendEvidence()` (`src/store.js:281`) failed to block passing an existing `owner_review` episode ID (unlike `propose_revision`, which already threw `owner_review_not_transferable`). **Fixed:** Added exact `origin === 'owner_review'` guard in `appendEvidence()` throwing `owner_review_not_transferable`, while preserving explicit `verified_check` re-linking (`DM0-T10`, `v5→v6` marks `verified_check=true` on `v6` only, keeping `status='candidate'` and `owner_approved=false`). |
| **Atomic rollback of BOTH `v+1` (`contested`) & `v+2` (`candidate`) + CAS** | `TaskB-11` | **PASS (Verified Sound)** | Forcing a post-insert failure via invalid `topic_ids` inside `propose_revision(from_counterexample: true)` rolls back BOTH `v+1` and `v+2` cleanly (`head.rev` stays `1`, `history.length === 1`). Stale `expected_revision` rejects with `revision_conflict`. |
| **Compact recall whole-claim delivery integrity** | `TaskB-12` | **PASS (Verified Sound)** | Under `token_budget = 700` with five 520-char claims, `CognitiveFacade.recall()` delivers complete intact claims preserving full `(if: ...; not: ...)` conditions and `{unverified}` / `hypothesis` markers, cleanly omitting overflowing claims with `[+N omitted by budget; use inspect or increase budget]`. |

**Full Test Suite Verification:** `64/64` PASS (up from `60/60`), MCP schema byte budgets unchanged (`minimal = 2,189B < 2,200B`, `read-only = 699B < 1,000B`). Committed in its own dedicated TDD commit prior to docs/audit commit.

---

## 3. Semantic Organization Audit of Frozen `T_warm_transfer` (Read-Only)

All measurements below were computed read-only on frozen `t_warm_transfer.sqlite` and `t_warm_transfer_snapshot.json` without modifying any claim.

### 3.1 Over-Specific Applicability Conditions (`required` Tag Inflation)

**Quantitative Profile:**
- `26` claims carry **`117` distinct `required` tags** (`min 4`, `avg 4.96`, `max 6` tags per claim).
- **`110` of `117` tags (`94.0%`) are singletons** appearing in only one claim! Only 7 tags repeat across ≥ 2 claims (`postgres:4`, `sqlite:3`, `rbac:3`, `multi-tenant:3`, `deduplication:2`, `android-ime:2`, `browser-extension:2`).
- In `src/evidence.js:1-5`, `applicability()` evaluates `required` as a **strict conjunctive AND**:
  - If **any** tag in `required` appears in `absent` → `fit = 'outside'` (hard-suppressed from actionable recall).
  - If **any** tag in `required` is missing from `present` → `fit = 'unknown'` (`advisory`, excluded from `get_profile()`, and counted as `unknown` rather than `pro_roots` in `summarize()`).

**Measured Live-Retrieval Consequences (Read-Only Probes on `t_warm_transfer.sqlite`):**

| Claim | Current `required` Tags | Probe Context | Live `recall` Outcome | Root Cause |
| --- | --- | --- | --- | --- |
| **`C1`** | `sqlite, room, fk-cascade, builtin-seeds, sync-restore` | `query: "sqlite replace on delete cascade"`, `present: [sqlite, fk-cascade]`, `absent: [room]` | **`C1` completely suppressed!** (`C8, C16, C12` returned instead; `2,437` chars starved even the `not_applicable` notice.) | `room` and `sync-restore` are **origin context**, not prerequisites of SQLite's `REPLACE = DELETE+INSERT` FK-cascade hazard. Even without `absent: [room]`, `C1` can never reach `applicable` on any non-Android SQLite project. |
| **`C16`** | `django, sqlite, postgres, select-for-update, cross-process-lock, json-column` | `query: "sqlite select_for_update lock json"`, `present: [django, sqlite]`, `absent: [postgres]` | **`C16` completely suppressed!** (`C1, C3, C18` returned instead.) | Bundling BOTH `sqlite` AND `postgres` into conjunctive `required` makes `C16` inapplicable to every pure-SQLite OR pure-Postgres app that declares the absent DB! |
| **`C15`** | `redis, cache-ttl, two-level-index, registry-key, heartbeat` | Any non-Redis TTL cache (`absent: [redis]`) | Suppressed as `outside` | `redis` is origin context; the index-TTL-vs-member-TTL expiry trap applies to any TTL key-value cache. |
| **`C24`** | `transactions, post-commit, smtp-alerts, security-verdict, side-effects` | Webhook/Slack/push side-effect (`absent: [smtp-alerts]`) | Suppressed as `outside` | `smtp-alerts` and `security-verdict` are overly narrow origin/domain labels for a broader transactional side-effect rule. |

**Conceptual Taxonomy Needed (Future Design Reference — Not Implemented Now):**

| Dimension | Role | Example for `C1` | Should Gate Hard `outside` Filter? |
| --- | --- | --- | --- |
| **1. Applicability Conditions (`required`)** | Minimal necessary domain preconditions (ideally 1–3) | `sqlite`, `fk-cascade` | **Yes** |
| **2. Exclusion Conditions (`excluded`)** | Verified boundary/counterexample conditions | `upsert-do-update`, `no-cascade-fk` | **Yes** |
| **3. Origin Context (provenance metadata)** | Stack/repo/framework where observed | `android`, `room`, `sync-restore`, `builtin-seeds` | **No** (stored in episode/provenance, never conjunctive `required`) |
| **4. Search / Lexical Cues** | Words helping find the claim | `replace`, `insert-or-replace`, `on-delete-cascade` | **No** (indexed in FTS/statement, never hard applicability) |

Because `COGNITIVE_TOOLS.remember` exposes only `applies`/`excludes`, the model naturally overloaded `applies` with origin-stack tags and search keywords.

### 3.2 Non-Atomic / Compound Claims (`C23` and Corpus-Wide Prevalence)

**Case Study — `C23` (`testing-verification`, `575` chars):**
`C23` bundles **two completely independent engineering lessons** from `F-E6` into a single claim:
- **Lesson A (Test-double drift):** Pair lightweight host fakes with containerized real-dependency smoke tests and exact-string protocol parsing (`clamav` EICAR byte-0 & `endsWith('OK')`).
- **Lesson B (Review-finding verification):** Verify external code-review findings against the implemented state machine before applying them (roadmap-grounded advice can break live transitions).

**Measured Consequence (Live Read-Only Probes):**
- Querying `"verify code review findings state machine"` with `present: [code-review-verification], absent: [clamav]` → **`C23` COMPLETELY SUPPRESSED!**
- Querying the same text with `present: [in-memory-domain]` → **`C23` COMPLETELY SUPPRESSED** because Lesson A added `excludes: [pure-unit-logic, in-memory-domain]`, which kills Lesson B on every pure-domain code review!

**Four Structural Failure Modes of Compound Claims:**
1. **Retrieval & Budget Pressure:** Frozen corpus statements average `540` chars (`min 457`, `max 605`), making each compact line ~800–920 chars (~230–270 tokens). Only **2–3 claims** fit `token_budget = 700`, starving lower-ranked claims and footers.
2. **Applicability Cross-Contamination:** `required` and `excluded` become the union of two unrelated contexts (`clamav` + `in-memory-domain` gating `code-review-verification`).
3. **Revision / Contestation Coupling:** Contesting Lesson A via `revise(from_counterexample: true)` marks the entire `C23` version `contested`, dragging unrelated Lesson B into contested state.
4. **Evidence Fragmentation Across Families:** Both `Q-E1` (`83184302`, `/code-review high` false positive) and `F-E6` (`6838cb54`, rejected `REVIEW #10` finding) independently observed false-positive/misaligned review findings, yet `Q-E1`'s observation was buried inside `C1` (Room cascade) and `F-E6`'s was bundled inside `C23` (ClamAV fakes) — preventing natural cross-family retrieval and evidence linkage.

**Corpus-Wide Compound Claim Audit (Left Untouched in Frozen `T_warm_transfer`):**
- **Severely compound (2 unrelated mechanisms):** `C23` (test-double/ClamAV drift + code-review state-machine check).
- **Moderately compound (2 coupled sub-mechanisms from one incident):** `C1` (SQLite `REPLACE` cascade + fresh-install lazy-seed sync provisioning), `C3` (keyset-pagination mutable-key dedup + SQLite ASCII `LIKE` batch refinement), `C8` (`sourceId` dedup + 64-char slug normalization), `C9` (`preParsing` authz hook + active-admin vs `createdBy` + uniform 403), `C10` (3 distinct browser autofill guards), `C14` (fail-open availability gating + passive READ event stream), `C16` (SQLite `select_for_update` no-op + Redis/Postgres 2-layer lock + `update_fields` clobber), `C25` (RLS membership/default-privs + cross-tenant hash-chain tip helper), `C2` (3 Android share boundaries).
- **Cleanly atomic (1 focused mechanism):** `C4`, `C5`, `C6`, `C7`, `C11`, `C12`, `C13`, `C15`, `C17`, `C18`, `C19`, `C20`, `C21`, `C22`, `C24`, `C26`.

---

## 4. P3.7 Future Research Hypothesis — Experience Consolidation & Acquired Cognitive Habits

*(Recorded as a future research direction ONLY — NOT implemented in `src/`, NOT injected into `T_warm_transfer`.)*

### Three Levels of Experiential Knowledge
- **Level A — Specific Engineering Experience:** Concrete incident anchored to specific tools/protocols (e.g., `C17`: pre-rendered TTS opening silently bypassed due to `start_prompt`/`opening` key mismatch; `C22`: `Promise.all` let a dropped-`FOR UPDATE` mutant survive; `C19`: bot promised DNC opt-out without persisting `opted_out_at`).
- **Level B — Generalized Engineering Practice:** Transferable causal rule with explicit applicability & exclusion boundaries (e.g., share public key/digest contracts across silent-fallback tiers; validate concurrency tests against lock-removed mutants in full-file runs; bind compliance side effects to structured outcome codes + single-sourced linter).
- **Level C — Acquired Cognitive Habit (Metacognitive Disposition):** Cross-domain reasoning habit triggered before writing or approving code, independent of stack:
  - *From `C17` →* **"An externally successful outcome does not prove the intended execution path ran"** (whenever a silent fallback exists, verify hit-rate/path execution directly).
  - *From `C22` →* **"Verify that a test can distinguish a correct implementation from one with a broken invariant"** (mutation/counter-check test discriminative power, especially for concurrency).
  - *From `C19` →* **"Distinguish stated intent, attempted execution, and confirmed persisted state"** (user-facing promises must be coupled to verified state transitions).

### Deferred Hypothesis Maturation Mechanism (To Investigate in P3.7)
Rather than forcing premature Level-C habits from a single episode (which risks generic platitudes or negative transfer):
1. **Preliminary capture:** Record a low-commitment observation/hypothesis with its exact origin context.
2. **No constant injection of unverified hypotheses:** Do not inject immature single-episode hypotheses into every actionable prompt (`retrieval for action` stays high-signal).
3. **Reflection-time re-retrieval:** When a genuinely new, semantically related incident arrives in a later session/project (`retrieval for reflection`), retrieve prior observations/hypotheses — including historical counterexamples — to test whether a shared causal mechanism recurs.
4. **Mechanism & origin verification:** Confirm whether the two incidents share a true causal mechanism AND come from genuinely independent episode roots (never same-family derived commits).
5. **Form, narrow, or reject generalization:** Only when independent mechanisms converge does a generalized Level-B practice or Level-C habit emerge (or get narrowed/rejected on counterexample), retaining full lineage links to its constituent episodes.
