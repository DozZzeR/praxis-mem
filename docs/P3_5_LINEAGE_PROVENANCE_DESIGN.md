# TrialMem — Task A MCP Ergonomics Audit & Task B Minimal Lineage/Provenance Design Proposal

**Date:** 2026-12-18  
**Branch:** `retrieval-v2`  
**Status:**
- **Task A (MCP Tag Ergonomics):** **IMPLEMENTED & VERIFIED** (`src/cognitive.js`, `test/p3-5-mcp-ergonomics.test.js`, zero new tools, `minimal` `2,163B < 2,200B`, `read-only` `699B < 1,000B`).
- **Task B (Lineage/Provenance on `revise`):** **IMPLEMENTED & VERIFIED** (`src/schema.js`, `src/store.js`, `src/cognitive.js`, `test/p3-5-lineage-provenance.test.js`, incorporating Lumen's review `tm-msg-20261218-lumen-to-gemini-01` & `-02`; **`60/60` tests PASS**; measured `minimal` = `2,189B < 2,200B`, `read-only` = `699B < 1,000B`).

---

## Part 1 — Task A: Audit & Fix of `COGNITIVE_TOOLS` Tag Ergonomics

### 1.1 Exact Limitations of Old Schema (`d0941c1`)
1. **Undocumented slug validator mismatch:** `src/cognitive.js` enforced `TAG_RE = /^[\p{L}\p{N}_./-]{1,64}$/u` inside `cleanTags()`, while `COGNITIVE_TOOLS` declared `present`, `absent`, `applies`, and `excludes` only as `{ type: 'array', items: { type: 'string' } }` — with zero `pattern`, `minLength`, `maxLength`, `maxItems`, or description of the no-space slug rule.
2. **Opaque error string:** `cleanTags()` threw `invalid_tag:${s}` with no field name, no character rule, no length bound, and no concrete example. In Stage 1 (`mcp_audit.jsonl`), `claude-haiku-5-5` passed natural prose (`"multi-consumer service where pricing logic is expected to evolve"`), retried 2–3 times per write (`+57%` reflection cost: `$0.0327` vs `$0.0208`, `62` vs `43` calls), and then dropped `applies`/`excludes` to `[]`, pushing boundaries into free-text `text` (sometimes triggering `text_too_long > 800`).
3. **Unchecked `maxItems` leak:** Passing `> 20` tags bypassed `cleanTags()` and failed deep inside `Store.call()` with a raw Zod error pointing to internal `claim.required` + a confusing secondary `"Evidence needs a claim"` error.
4. **Missing `maxLength: 800` on `text` / `reason`:** Models only learned the `800`-char limit after hitting bare `text_too_long` / `reason_too_long`.

### 1.2 Minimal Implemented Fix (`src/cognitive.js`)
- Added shared `TAG_ARRAY_SCHEMA`: `{ type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64, pattern: '^\\S+$' } }` (ECMA-262 compatible without `/u` flag so Unicode slugs like `прод/оплата` remain 100% backward compatible while rejecting whitespace at schema level).
- Added concise upfront format guidance directly in `recall`, `remember`, and `revise` tool descriptions (`Tags: slugs, no spaces (e.g. bin/cli)`, `<=800c`) and `maxLength: 800` on `remember.text`, `revise.text`, and `revise.reason`.
- Upgraded `cleanTags()` error without auto-coercing user intent and without suggesting tag removal:
  `invalid_tag:${field}="${s}" — tags must be 1-64 chars using only letters, digits, "_", ".", "/", or "-" with NO spaces (e.g. "multi-consumer", "bin/cli"); rewrite the scope condition as short slug tag(s) rather than prose.`
- Enforced `MAX_TAGS = 20` cleanly in `cleanTags()` (`too_many_tags:${field}`) and concrete length bounds in `text_too_long` / `reason_too_long`.
- **Schema compactness preserved:** `minimal` = `2,163B` (`< 2,200B`), `read-only` = `699B` (`< 1,000B`).
- **TDD verified:** `test/p3-5-mcp-ergonomics.test.js` (`TaskA-1`, `TaskA-2`, `TaskA-3`) failed `0/3` on `d0941c1` before the fix and passed `3/3` after the fix.

---

## Part 2 — Task B: Minimal Lineage & Provenance Design Proposal (For Review)

### 2.1 Root-Cause Diagnosis on Real Stage 1 SQLite Stores
Inspecting `adapt_T_traj1_alpha.sqlite` and `adapt_T_traj2_alpha.sqlite` (`C2:v1 → v2 → v3 → v4`) revealed **two distinct mechanisms**:

1. **All 4 independent episode roots are ALREADY preserved in SQLite (`version` + `evidence` + `episode`):**
   - `adapt_T_traj1_alpha.sqlite`: `v1` (`OrderPricing`, root `5911fad1177a`) → `v2` (`OrderPricing` + `AccessMatrix`, root `94cc6fb0d6b4`) → `v3` (`EventIngestPipeline`, root `e1b2a510a5b2`) → `v4` (`EventIngestPipeline` + `MicroCliFormatter`, root `1abeef415c36`).
   - `adapt_T_traj2_alpha.sqlite`: `v1` (`OrderPricing`, root `cec8b3a02f96`) → `v2` (`AccessMatrix`, root `4b872cd86bc5`) → `v3` (`AccessMatrix` + `EventIngestPipeline`, root `f3ff31f59e4e`) → `v4` (`MicroCliFormatter`, root `633c753c9066`).
   - Because `inspect()` computes `recorded_roots: new Set(evidence.map(e => e.root)).size` ONLY over `WHERE e.id = ? AND e.rev = ?`, omitting `carry_evidence: true` made `recorded_roots` collapse to `1` on `v3`/`v4` even though all 4 independent roots exist immutably in `evidence` across `rev <= 4`.
2. **Boundary-narrowing counter-examples were silently labeled `polarity = 'pro'` in `src/cognitive.js:347`:**
   - Currently `const polarity = action === 'contest' ? 'contra' : 'pro';` hardcodes `'pro'` for every `action: 'revise'`.
   - As a result, `MicroCliFormatter` (a genuine counter-example qualifying the boundary of `C2` in `v4`) was stored with `polarity = 'pro'` — indistinguishable from a corroborating confirmation!

### 2.2 Why NOT Simply Default `carry_evidence: true`
Defaulting `carry_evidence: true` is **explicitly rejected**:
- Even with `DM0-T10`'s `owner_review`/`verified_check` filter, blindly copying old `agent_report` evidence rows onto a substantively rewritten `v2` conflates *historical lineage* ("which episodes motivated evolving this skill") with *current-version proof* ("which observations actually tested this exact new wording").
- Keeping `carry_evidence: false` by default preserves strict epistemic honesty for `evidence` on `rev`, while a **read-time computable projection** recovers full lineage cleanly with **zero new database tables** and **zero weakening of P3.4d guards**.

### 2.3 Proposed Minimal Solution: Pure Computable Provenance Projection (+ Optional `evidence_polarity` on `revise`)

#### A. Pure Read-Time Projection in `Store._computeProvenance(claimId, rev)` (Zero DB Schema Change!)
Query existing immutable rows `WHERE e.id = ? AND e.rev <= ?`:

```sql
SELECT e.rev, e.polarity, p.root, p.origin, p.source
FROM evidence e
JOIN episode p ON p.id = e.episode
WHERE e.id = ? AND e.rev <= ?
ORDER BY e.rev ASC, e.rowid ASC
```

From this single lightweight query, compute the five strictly separated concepts (A–E):

| Concept | Computed Field in `inspect()` `provenance` | Exact Deterministic Definition |
|---|---|---|
| **A. Independent developmental episodes** | `lineage_roots` (`count` + `roots[]`) | Distinct `p.root` across `rev <= inspected_rev` where `p.origin NOT IN ('owner_review')` (optionally also excluding `agent_hypothesis` or tracking `hypothesis_roots` separately so speculative guesses never inflate empirical lineage!). |
| **B. Supporting roots for formulation** | `current_supporting_roots` (on `rev`) & `lineage_supporting_roots` (across `<= rev`) | Distinct `p.root` with `polarity = 'pro'` and empirical/verified origin (`origin IN ('agent_report', 'verified_check', 'owner_review')`, excluding `agent_hypothesis`). Strictly separates *this version's* support from *historical lineage* support! |
| **C. Counter-examples & boundary qualifiers** | `counterexample_roots` (`count` + `roots[]`) | Distinct `p.root` with `polarity = 'contra'` across `rev <= inspected_rev` — **NEVER counted in `supporting_roots`!** |
| **D. Evidence of current version specifically** | `current_version_evidence_count` & existing `evidence[]` + `recorded_roots` | Unchanged semantics: exact evidence rows linked directly to `rev` (`e.rev === rev`). Revising a claim does NOT auto-inherit prior evidence into `current_version_evidence`. |
| **E. Authoritative owner / verified check on current version** | `current_version_owner_approved` (`boolean`), `current_version_verified` (`boolean`), `historical_owner_approved_versions` (`number[]`) | `true` **ONLY** if `rev` itself has `status === 'supported'` with an `origin === 'owner_review'` pro link (or `origin === 'verified_check'` pro link on `rev`). Previous approved versions appear ONLY in `historical_owner_approved_versions`, NEVER promoting `rev`! |

#### B. Preserving Counter-Example Target Semantics on `revise` (Refined per Lumen Review!)
Per Lumen's critical review (`tm-msg-20261218-lumen-to-gemini-01` & `-02`): a counter-example to parent `v3` is precisely why narrowed child `v4` is correct — therefore **do NOT attach a `contra` link onto the corrected child AND do NOT grant automatic `pro` evidence to the corrected child**.
- Implemented as an **atomic two-step append** inside `Store.revise()` when `action === 'revise' && from_counterexample === true` (zero new DB tables, zero mutation of historical links, CAS + rollback protected):
  1. Appends an immutable `contested` snapshot at `head.rev + 1` holding the **OLD parent proposition** with `polarity: 'contra'` (explicitly targeting the parent proposition!).
  2. Immediately appends the **corrected child revision** at `head.rev + 2` as `status: 'candidate'` with `links = []` (or only non-`owner_review`/non-`verified_check` carried `pro` links if `carry_evidence: true` was explicitly passed — never putting `contra` or fake `pro` on the child!).
- This makes `revise(from_counterexample: true)` structurally canonical with the manual `contest → revise` sequence!
- Measured exact schema sizes: `minimal` = **`2,189B`** (`< 2,200B`), `read-only` = **`699B`** (`< 1,000B`).
- Legacy Stage 1 SQLite DBs (`adapt_T_traj1_alpha.sqlite`, `C2:v4`): read-time projection recovers `lineage.distinct_episode_roots: 4` cleanly without mutating historical links (legacy `pro` labels from pre-Task-B `revise` remain flagged as unverified recorded labels).

#### C. What Changes in `recall(format="compact")` vs `inspect()`
- **`inspect(id)`:** Exposes the full structured `provenance` object (`lineage_roots`, `current_supporting_roots`, `lineage_supporting_roots`, `counterexample_roots`, `current_version_owner_approved`, `current_version_verified`, `historical_owner_approved_versions`) alongside existing `evidence`, `recorded_roots`, and `history` (100% backward compatible).
- **`recall(format="compact")`:** Keep compact bullets unchanged initially (zero token inflation and zero auto-boosting of recall rank from `lineage_roots`!). Lineage does NOT auto-promote `candidate` to `supported` and does NOT bias ranking ahead of verified claims.

### 2.4 Mapping to All 8 Mandatory Tests (Ready to Implement Once Design Is Approved)
1. **Same-episode repeated reflections (`1` root):** Multiple `remember`/`revise`/`add_evidence` calls sharing `TRIALMEM_EPISODE_SOURCE` (or `derived_from`) produce `lineage_roots = 1` and `supporting_roots = 1`.
2. **Two independent episodes preserved across sequential `revise`:** `ep1` creates `v1`, `ep2` revises to `v2` (with default `carry_evidence: false`) → `v2` has `lineage_roots = 2`, `current_supporting_roots = 1`, `recorded_roots = 1`.
3. **Revision preserves full history:** `inspect('C1:v1')` retains exact `v1` statement, status, and evidence; `inspect('C1:v2')` lists both versions in `history`.
4. **Revision does NOT inherit proof/authority:** Owner approves `v1` (`supported`, `owner_review`) + host records `verified_check` on `v1`; agent revises to `v2` (both with `carry_evidence: false` and `carry_evidence: true`) → `v2.status === 'candidate'`, `current_version_owner_approved === false`, `current_version_verified === false`, while `historical_owner_approved_versions` equals `[2]` (exact approved rev).
5. **Counter-example never counted as confirmation:** `v2` revised with `from_counterexample: true` (or `contest`) records `polarity: 'contra'` → appears in `counterexample_roots`, strictly excluded from `current_supporting_roots` and `lineage_supporting_roots`.
6. **Anti-spoofing provenance/authority:** Passing `authority: "Owner Approved"` via MCP `remember`/`revise` or trying to reference an `owner_review` episode never sets `current_version_owner_approved = true` or `origin = 'owner_review'` (`owner_review_not_transferable` remains enforced).
7. **Local qualification preserves general applicability:** Narrowing `C1` via `excludes: ['bin/cli']` (or creating a scoped local exception) leaves general recall intact outside `bin/cli` and preserves `v1` in history.
8. **ACL, CAS & `carry_evidence` invariants intact:** Unauthorized agent still receives `practice_access_denied` on `inspect`/`revise`; stale `C1:v1` pin throws `revision_conflict`; `carry_evidence: true` still strips `owner_review` and `verified_check` (`DM0-T10`).

**Task B implemented and verified (`test/p3-5-lineage-provenance.test.js`: 8/8 PASS; full suite `npm test`: 60/60 PASS).**
