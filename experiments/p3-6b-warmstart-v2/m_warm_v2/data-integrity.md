# Data Integrity & Persistence (`data-integrity`)

> Schema/FK constraints, migrations, backup/restore deduplication, reference-data verification, and derived-data consistency.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_v2` (`t_warm_v2.sqlite`, engine `7572813`, consolidation order `Q -> P -> V -> F`). Contains identical atomic claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C1:v1 — [practice | candidate | agent_report]

- **Statement:** Never use SQLite INSERT OR REPLACE (e.g., Room OnConflictStrategy.REPLACE) to ensure fixed-ID parent rows exist when child tables reference them with ON DELETE CASCADE: REPLACE executes DELETE+INSERT and silently wipes existing child links. Use INSERT OR IGNORE (or ON CONFLICT DO UPDATE) across both local and sync writers.
- **Applies if:** `sqlite`, `foreign-keys`
- **Excludes (not applicable if):** _(none)_
- **Alternatives:** Use ON CONFLICT DO UPDATE (SQLite upsert) when parent columns must be updated in place without triggering ON DELETE CASCADE, or deprecate/lint against REPLACE-based inserts on FK-referenced parent DAOs.
- **Provenance & Caveats:** Observed twice in dev.keslorod.quickexpense (Room/SQLite): TagDao.insert (REPLACE) wiped prior expense_tags links on every receipt scan (53b47501 -> fixed in 83184302 via insertIfAbsent/IGNORE), and recurred two months later in FamilySyncManager (a8cfff28) because sync still called the generic REPLACE-based insert.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:room-replace-cascade-and-builtin-tag-lifecycle`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C2:v1 — [practice | candidate | agent_report]

- **Statement:** When built-in catalog rows with fixed IDs are lazily seeded on local writes, sync and restore ingestion must explicitly provision those built-ins (idempotently via ignore/no-op on conflict) before inserting child rows; otherwise fresh-install imports fail with foreign-key violations. Test ingestion against an empty database.
- **Applies if:** `foreign-keys`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when fixed-ID built-in catalog rows are lazily seeded on first local use rather than pre-populated at database creation
- **Alternatives:** Pre-populate all fixed-ID built-in rows unconditionally inside database creation/migration callbacks rather than lazily on first feature use.
- **Provenance & Caveats:** Observed in dev.keslorod.quickexpense commit a8cfff28: SyncMergeEngine assumed lazy-seeded built-in rows (has_receipt, unsorted) already existed locally, causing SQLITE_CONSTRAINT_FOREIGNKEY on fresh installs until reconcileCatalog emitted them and FamilySyncTest verified fresh-install Room insertion.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:room-replace-cascade-and-builtin-tag-lifecycle`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C5:v1 — [heuristic | candidate | agent_report]

- **Statement:** SQLite LIKE folds ASCII case only and silently misses non-ASCII (e.g., Cyrillic) case-insensitive matches. Avoid loading whole tables into memory to compensate; pair a coarse SQL keyset-cursor query on structured facets with bounded in-code batch refinement for Unicode text and nested child-row matching.
- **Applies if:** `sqlite`
- **Excludes (not applicable if):** `sqlite-icu`
- **Premise:** when implementing case-insensitive non-ASCII text search or nested child-item matching over paginated SQLite queries
- **Alternatives:** Use SQLite FTS5 with the unicode61 tokenizer, bundle SQLite with the ICU extension, or maintain a dedicated normalized/lowercased search column.
- **Provenance & Caveats:** Observed in dev.keslorod.quickexpense (857d9569 -> reversed 30h later in c01cbcf0): full-period in-memory live filtering was replaced by SearchRepository's two-stage @RawQuery keyset-cursor filter plus bounded Kotlin batch refine() because SQLite LIKE is ASCII-only and cannot match Cyrillic case-insensitively or cleanly express per-split-item rules. Caveat: exact dataset/latency threshold motivating the live-to-Find UX reversal was not quantified.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:search-live-to-paged-find-reversal`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C11:v1 — [practice | candidate | agent_report]

- **Statement:** Key deterministic restore IDs on a stable source-container identifier (sourceId) plus entity kind and source item ID, not a random per-export archiveId; keying on archiveId duplicates every item when importing successive snapshots of the same container. Also check archive.sourceId === targetId for same-container restore even if no original entries survive.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when implementing non-destructive, idempotent restore across successive snapshot exports of the same source container
- **Provenance & Caveats:** Observed in passw_share/repo (aff32d14 -> 5aafd2dc -> 3232d6c8, backup-service.ts and backups.test.ts): keying mapped IDs by per-export archiveId caused newer exports of one vault to duplicate prior imports, and sameVault detection failed when no original entries remained until archive.sourceId === projectId was added. Legacy archives without sourceId still fall back to archiveId.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:backup-authz-and-dedup`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C26:v1 — [practice | candidate | agent_report]

- **Statement:** Content-addressed cache keys for generated assets must include every parameter that changes output (e.g., model_id alongside voice_id and input text); otherwise model upgrades serve stale legacy artifacts. Expose one public digest function shared by writer and freshness checker instead of duplicating hash formulas across modules.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when caching generated assets (e.g., TTS audio, embeddings, rendered artifacts) by content digest across a producer and consumer
- **Alternatives:** Store the rendered text and model metadata directly alongside the asset URL in the plan record instead of reconstructing the cache digest on read.
- **Provenance & Caveats:** Observed in Family V (single coordinated fix across voice_bot_core eb1c3f20 and fotodetstvo-voice-bot b98f521a/dc19de63, GF-90): omitting model_id from audio token digests left 13 old v2 TTS files addressable after switching pre-render to eleven_v3; fixed by promoting public token_digest(voice_id, value, model='') shared by renderer and _prebuilt_matches_text(). Caveat: dc19de63 still sourced voice_id and model_id from two separate helpers.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:prebuilt-opening-key-and-model-digest`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C29:v1 — [practice | candidate | agent_report]

- **Statement:** When versioned reference constants coexist with unverified placeholders, separate draft screening profiles from status-gated reporting profiles, track verification status per independent dimension (e.g., per GWP set), and enforce via automated test that every active verified/official row—including method rows—maps to a primary-source SHA-256 ledger entry.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when a calculation or compliance engine stores versioned reference constants alongside draft or unverified placeholders
- **Provenance & Caveats:** Observed in Family F (kenyaESG/engine 77791e19, 8a80bb10, 7ae000cb, c29e084f; later ported within the same lineage to kenyaESG/backend): primary-source PDF checks with SHA-256 ledger.csv replaced memory-typed fuel densities, fixed SF6 AR6 GWP (25200 -> 24300), split per-set GWP status, and surfaced wood moisture and forklift-classification modeling gaps. Caveat: verification reached single-checker 'verified' (not second-expert 'official'), UK DESNZ proxies remained flagged, and src/library.js was truncated in extract.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:factor-verification-status-gate`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C39:v1 — [practice | candidate | agent_report]

- **Statement:** When tightening RLS read restrictions on an append-only hash-chained audit journal, verify whether write-only cross-tenant actors can still obtain prev_hash; otherwise writers read null and silently fork a disconnected hash chain that tamper audits flag as corrupted. Expose a minimal SECURITY DEFINER tip-lookup returning only the latest hash without leaking row payloads.
- **Applies if:** `rls`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when append-only hash-chained audit logs coexist with row-level security policies that restrict read access for some writers
- **Provenance & Caveats:** Observed in Family F (kenyaESG/backend 202dab08, REVIEW.md §9, 0011_rls_membership.sql): tightening RLS blocked consulting firms from reading client journals, causing appendEvent to see prev_hash=null and start a broken chain until SECURITY DEFINER app_journal_last_hash() was added. Caveat: events.ts body was truncated in extract and DECISIONS.md 8.4 (firm append-only journal access) awaits owner confirmation.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:review-rls-tenancy-hardening`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)
