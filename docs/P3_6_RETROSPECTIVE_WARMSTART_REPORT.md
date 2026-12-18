# TrialMem P3.6 — Retrospective Multi-Repo Warm-Start Corpus & Audit Report

- **Date:** 2026-12-18
- **Authorized by:** `tm-msg-20261218-lumen-to-gemini-04` + Owner approval
- **TrialMem Engine:** `retrieval-v2 @ 705b3db` (frozen, `src/` untouched, `60/60` tests PASS)
- **External Paid LLM API Spend:** `\$0.00` (all passes executed via isolated Gemini subagent sessions; zero Ollama, zero product modifications, zero `git push`)

---

## 1. Session 0 — Repository Inventory, Grouping & Ancestry Verification

Before reading any commit history, all 7 local paths were inventoried read-only and locked in `experiments/p3-6-warmstart/inventory-manifest.json` (`sha256: d7e93b2d8869...`), pre-registering the sequential Phase C consolidation order **`Q -> P -> V -> F`**.

| Family | Repository Path | Branch | HEAD (12-char) | Commits | Date Range | Dirty | Role / Ancestry Notes |
| --- | --- | --- | --- | ---: | --- | ---: | --- |
| **Target** | `DozerClawBot\repo\repo` | `main` | `4ade62043b25` | 189 | 2026-07-02 .. 2026-11-26 | 0 | **EXCLUDED** from `T_warm_transfer` & `M_warm_transfer` (field target only). |
| **Q** | `dev.keslorod.quickexpense` | `claude/accounts-currency-wizard` | `faff3c6a8153` | 203 | 2025-09-19 .. 2026-12-11 | 6 | **Source (Kotlin/Android/Room).** Dirty files ignored; only tracked committed history inspected. |
| **P** | `passw_share\repo` | `main` | `0f25fb40a6f1` | 68 | 2026-11-24 .. 2026-12-16 | 0 | **Source (TS/React/Node/MV3).** `model_test/{01..04}` (1-commit sandboxes) excluded. |
| **V** | `vertical-unit\calling-bot\fotodetstvo-voice-bot` | `feat/widget-admin-megaplan-sign` | `0ea64a06685e` | 405 | 2026-06-24 .. 2026-10-14 | 0 | **Source (Python/Django/TSX).** `_wt_studio_ui` confirmed git worktree (excluded); `fotodetstvo-voice-bot-deploy` derived mirror (excluded). |
| **V** | `vertical-unit\calling-bot\voice_bot_demo` | `fix/linguist-review` | `5a3c84a6dcce` | 144 | 2026-07-22 .. 2026-10-03 | 3 | **Source (Python/Django/JS).** Dirty files ignored; embeds `voice_bot_core` submodule (`branch=demo`). |
| **V** | `vertical-unit\calling-bot\voice_bot_demo\voice_bot_core` | `fix/linguist-review` | `30a346b7a668` | 190 | 2026-07-21 .. 2026-10-03 | 0 | **Source (Python).** `voice_bot_core\repo` (5 commits, `26ece8e5`) proved direct git ancestor (`merge-base --is-ancestor = True`) -> excluded as strict subset. `calling-bot\.git` is an invalid stub (`info/` only). |
| **F** | `Faith\ecokenia\repo\kam-flow-demo` | `main` | `09bfa123e4c9` | 48 | 2026-10-21 .. 2026-11-01 | 0 | **Source (JS/React/Worker).** `ecokenia\repo\engine` has no `.git` (excluded). |
| **F** | `Faith\kenyaESG\engine` | `main` | `8ec6c6d221fb` | 9 | 2026-11-05 .. 2026-11-06 | 0 | **Source (JS/CSV/Python).** Same Kenya ESG product lineage as `ecokenia` & `backend`. |
| **F** | `Faith\kenyaESG\backend` | `review-fixes` | `f4a7e98f631e` | 94 | 2026-11-11 .. 2026-11-15 | 0 | **Source (TS/PG-RLS/Vitest/Stryker).** Shares 30+ ESG factor tables with `engine`; `mobile/df_{gemini,off,on}` (1–3 commit runs) excluded. |

**Ancestry enforcement:** All repos in `V` share the `voice_bot_core` submodule/architecture; all repos in `F` share one Kenya ESG product lineage. Cross-repo patches within `V` or within `F` were grouped under a single `incident_root_id` and **never** counted as independent confirmation.

**Owner tree integrity:** Verified at completion that all 9 audited Git repos (`DozerClawBot` + 8 source repos) retain exact initial `HEAD` SHAs and exact initial `git status --porcelain` counts (`UNTOUCHED=True` 9/9).

---

## 2. Phase B — Independent Family Archaeology (`Q`, `P`, `V`, `F`)

Four separate, fresh-context read-only subagents (`research` type) ran in parallel—one per family—with zero cross-family visibility and zero knowledge of `DozerClawBot`:
- **Round 1:** Each subagent read only its family's raw `git log --stat` and tracked file list, selecting 7 candidate informative episode chains + 2 ordinary routine baseline commits (`NO_WRITE` calibration).
- **Round 2:** Requested `git show --stat --unified=2` diffs and safe tracked docs (`agents.MD`, `docker/OPERATIONS.md`, `REVIEW.md`, `docs/DECISIONS.md`, `l10n/CONTRACT.md`, `SUMMARY.md`) were extracted read-only for each family; each subagent verified diffs line-by-line, dropped 2 weaker/truncated candidates per family (8 rejected total), and emitted a neutral, privacy-sanitized JSON Artifact Ledger (`experiments/p3-6-warmstart/ledgers/ledger_{Q,P,V,F}.json`).
- All temporary raw git dumps (`.tmp_retro_raw/`) were deleted **before** Phase C consolidation began.

**Yield:** **20** diff-verified informative episode chains (`5` per family) + **8** routine `NO_WRITE` baselines (`2` per family) + **8** explicitly documented rejected candidates.

---

## 3. Phase C — Sequential Consolidation (`Q -> P -> V -> F`)

A 5th completely fresh isolated subagent (`Phase C Isolated Consolidation Agent`, zero exposure to `DozerClawBot` or raw repos) processed the four neutral ledgers strictly sequentially in pre-registered order **`Q -> P -> V -> F`**, calling the unmodified `705b3db` TrialMem engine (`Store` + `HybridRetriever` + `CognitiveFacade`, `minimal` profile, `agent_id: retro_warm_agent`) via `experiments/p3-6-warmstart/tm-cli.mjs --batch` against a brand-new isolated SQLite DB (`experiments/p3-6-warmstart/t_warm_transfer.sqlite`):
- **6 natural topic scopes** seeded (`scopes.json`): `data-integrity`, `concurrency-state`, `auth-security`, `external-boundaries`, `testing-verification`, `ui-contracts`.
- Before writing each of `P`, `V`, `F`, the agent executed real `recall` (and on `F`, `inspect` on `C12`, `C14`, `C16`) against the live accumulating DB to check related and potentially conflicting claims.
- Every call carried a trusted `TRIALMEM_EPISODE_SOURCE` bound to the ledger's `incident_root_id`.

### Consolidation Metrics (`corpus-stats.json`)
- **Total trace events:** `55` (`17 recall`, `3 inspect`, `26 remember`, `9 NO_WRITE`)
- **Tool errors:** **`0`** (zero tag-slug validation failures across all 26 writes)
- **Claims saved:** **`26`** (`Q: 7`, `P: 6`, `V: 6`, `F: 7`), all `v1`
- **By kind:** `practice: 20`, `heuristic: 6`
- **By epistemic origin:** `agent_report: 20`, `agent_hypothesis: 6`
- **By status:** `candidate: 26`, `supported: 0` (zero auto-promotion)
- **By scope:** `auth-security: 6`, `concurrency-state: 6`, `external-boundaries: 5`, `ui-contracts: 4`, `data-integrity: 3`, `testing-verification: 2`
- **`NO_WRITE` decisions (`9` total):** All `8/8` routine baselines (`Q-R1/R2`, `P-R1/R2`, `V-R1/R2`, `F-R1/R2`) **plus `P-E6`** (informative episode `project-vs-vault-terminology-oscillation` honestly declined as project-local naming churn with an untracked `docs/screens` spec and platitude-level cross-project takeaway).
- **Provenance & lineage invariants:**
  - `forged_owner_approved: 0`
  - `forged_verified_check: 0`
  - `auto_promoted_supported: 0`
  - `same_claim_duplicate_roots: 0`
  - `distinct_episode_sources: 19` across `26` claims (`7` multi-facet incidents split into 2 distinct non-overlapping claims sharing the same `incident_root_id`: `Q-E5 -> C4/C5`, `Q-E7 -> C6/C7`, `P-E1 -> C8/C9`, `P-E3 -> C10/C11`, `V-E1 -> C14/C15`, `F-E6 -> C23/C24`, `F-E7 -> C25/C26`).

---

## 4. Phase D — Frozen Warm Corpus, Matched Markdown & Ground-Truth Audit

### Controlled Content-Parity Export (`M_warm_transfer`)
`experiments/p3-6-warmstart/export-markdown-and-stats.mjs` WAL-checkpointed `t_warm_transfer.sqlite` into a single self-contained file and deterministically exported **100% content-equivalent** searchable/editable Markdown (`experiments/p3-6-warmstart/m_warm_transfer/{README,auth-security,concurrency-state,data-integrity,external-boundaries,testing-verification,ui-contracts}.md`) containing the exact same 26 claims, statements, applicability tags, premises, alternatives, provenance/caveats, epistemic status, and version histories.

### Memory Size & Automated Hygiene Scan
- `t_warm_transfer.sqlite`: `360,448` bytes (`sha256: 764a86217f4e05dfdf1deed1eeedf7619fa6bf0c36317755c09a9436ad99b678`)
- `t_warm_transfer_snapshot.json`: `146,490` bytes (`sha256: a24e79ee0c1fa558b6b3070485eed047af4d507644178ae76a93904c0775d2ee`)
- `m_warm_transfer/` (7 `.md` files total): `57,227` bytes
- `consolidation-trace.jsonl`: `92,781` bytes (`sha256: 98099ccdc986788ebcaab7a5d413e67a91d0b7975f47f982d0a761466bcb8663`)
- **Automated leak scan across `T_warm_transfer` + `M_warm_transfer`:** `dozerclawbot_ref: 0`, `secret_like_token: 0`, `real_email: 0`, `ipv4_addr: 0`. (Note: an initial run caught the word `"DozerClawBot"` in our own Markdown parity disclaimer header; removed and re-exported cleanly before freeze.)

### Ground-Truth Audit of 8 Representative Claims Against Real Git Commits

| Claim | Family / Origin | Audit Focus | Real Git Verification Result | Verdict & Caveats |
| --- | --- | --- | --- | --- |
| **`C1`** | `Q-E1` (`practice`, `agent_report`) | SQLite/Room `REPLACE` FK cascade + fresh-install sync recurrence | Verified `83184302` (`TagDao.kt`, `ReceiptTag.kt`, `/code-review high`, `3b8a191` false-positive note) and `a8cfff28` (`FamilySyncTest.freshInstallRoomInsertWithHasReceiptTagAndNestedSplitsPassesForeignKeys`). | **PASS.** Exact mechanism and recurrence verified. |
| **`C2`** | `Q-E2` (`heuristic`, `agent_hypothesis`) | Hypothesis calibration: Android `ACTION_SEND` / Binder / Gemini truncation | Verified `bc62e446` (`MAX_DATA_CHARS=200_000`, `MAX_INLINE=250_000`, `end_of_data`, `~348k` comment) and `78312f87` (`text/plain`, `EXTRA_TEXT`, `ClipboardManager`). | **PASS (honest hypothesis).** Correctly downgraded to `agent_hypothesis` because third-party app quirks & 0.54x ratios are commit-reported, not benchmarked. |
| **`C8` & `C9`** | `P-E1` (`practice`, `agent_report`) | **Split shared-root pair** (`retro:P:backup-authz-and-dedup`) | Verified `20f6839b` (`backups.ts` `preParsing` + `precheck`) and `5aafd2dc` (`backup-service.ts` `sourceId` vs `archiveId`, `backups.test.ts` `'imports successive exports of one vault without duplicating...'`). | **PASS (no double-counting).** Two distinct mechanisms (`data-integrity` ID dedup vs `auth-security` pre-parsing gate), each with `supporting_roots=1`; same `episode_source` prevents miscounting as 2 independent incidents if ever merged. |
| **`C12`** | `P-E4` (`practice`, `agent_report`) | Reserved `AGENT_EMAIL_DOMAIN` boundary | Verified `934a98f3` (`auth-service.ts` throwing `INVALID_INPUT` on `AGENT_EMAIL_DOMAIN`; `auth.test.ts` HTTP `400` test). | **PASS with caveat preserved.** `C12`'s `why` honestly discloses that `packages/core/src/access.ts` was past diff truncation and other provisioning paths were not exhaustively inspected. |
| **`C14`** | `V-E1` (`practice`, `agent_report`) | **Counterexample chain**: fail-closed AMI outage -> fail-open + passive events | Verified `25c978c0` (`482` false `SIP trunks DOWN` logs, `PJSIPShowRegistrationsOutbound`, fail-open) and `e31f4982` (deleted `sip_health.py`/`test_sip_health.py`, added `ami_dtmf.py` + `sip_state.py`). | **PASS.** Properly bounded with `excludes: [security-authz-gate, safety-critical-interlock]` and honest note on fail-open false-negative risk. |
| **`C18`** | `V-E4` (`practice`, `agent_report`) | **Counterexample**: `--concurrency=1` failed to close webhook mutual-yield race | Verified `cda9d485` (`celery.service.template` `--concurrency=1`) and `d6acce3f` (`tasks.py` `attempt.refresh_from_db(fields=["recording_url"])` + `attach_missing_recordings_task`). | **PASS.** Honestly preserves unresolved production topology tension and `.order_by('-id').first()` retry caveat. |
| **`C22`** | `F-E5` (`practice`, `agent_report`) | **Counterexample**: `Promise.all` race test missed overlap in full-file runs | Verified `2fc5c4c3` (`auth.int.test.ts` external `FOR UPDATE` holder + `pg_stat_activity` `wait_event_type = 'Lock'` poll, mutant `1ed330d5671d`). | **PASS.** Honestly notes global `datname` assumption and commit-message self-report for `3/3` full-file runs. |
| **`C24`** | `F-E6` (`heuristic`, `agent_hypothesis`) | **Hypothesis + negative review evidence**: post-commit SMTP vs in-tx trade-off & rejected `REVIEW #10` | Verified `6838cb54` (`files.int.test.ts` `FILES_SCAN_LOCK` + `'a failed "virus found" email does not undo the quarantine'`, commit message explicitly rejecting `report.request_review` change). | **PASS (honest hypothesis).** Explicitly treats post-commit vs in-tx alerting as domain-dependent (`files.ts` vs `deadlines.ts`). |

---

## 5. Limitations, Observations & Open Questions for Next Stage

1. **Zero forced cross-family merges (`0` `revise` calls in Phase C):** Although the consolidation agent actively executed 17 `recall` and 3 `inspect` calls (`C12`, `C14`, `C16`) across families, the 4 real codebases surfaced genuinely distinct mechanisms (Android/Room vs Web/MV3 vs Voice/Asterisk/Celery vs PG-RLS/ClamAV/Stryker). In particular, `C14` (operational fail-open) already excluded `security-authz-gate`, so `F-E7` (fail-closed RLS) did not contradict it. One subtle missed cross-family link worth noting: both `Q-E1` (`83184302`) and `F-E6` (`6838cb54`) contained documented false-positive/rejected code-review findings, which ended up only inside `C23` (`F-E6`) because `C1` (`Q-E1`) focused purely on Room `REPLACE` cascade.
2. **Controlled content parity vs independent acquisition:** `M_warm_transfer` is exported deterministically from `T_warm_transfer` to isolate **retrieval + applicability + revision architecture** from acquisition variance in the upcoming field study. Native independent Markdown acquisition remains a separate future experiment.
3. **Partial diff truncation in large commits:** As transparently logged in each ledger and claim `why`, very large commits (e.g., Room schema JSON diffs in `Q`, multi-concern commits in `P`, `0011_rls_membership.sql` tail in `F`) truncated at 200–280 lines in Round 2 extracts; 8 candidates with weak diff visibility were explicitly rejected rather than guessed.
4. **Domain specificity vs transferability to `DozerClawBot`:** Several warm-start claims are stack-specific (e.g., `C2`/`C6`/`C7` Android/Compose, `C10`/`C11` Chrome MV3), while others are broad cross-stack engineering practices (`C1` SQLite FK cascade, `C8`/`C9` idempotency & pre-parsing authz, `C14`/`C15`/`C16`/`C17`/`C18` health gates, cache TTL, SQLite locking, silent fallback drift, async reconcilers, `C21`/`C23`/`C24`/`C26` testing/review verification & tx boundaries). This naturally gives `T_warm_transfer` a realistic **signal-to-noise applicability challenge** (filtering out Android/MV3/PG-RLS noise when working on a TypeScript/SQLite bot!).
