# Data Integrity & Persistence (`data-integrity`)

> Schema/FK constraints, migrations, backup/restore deduplication, reference-data verification, and derived-data consistency.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_transfer` (`t_warm_transfer.sqlite`, engine `705b3db`, consolidation order `Q -> P -> V -> F`). Contains identical claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C1:v1 — [practice | candidate | agent_report]

- **Statement:** In SQLite/Room schemas where fixed-ID parent rows are referenced by child tables with ON DELETE CASCADE, avoid OnConflictStrategy.REPLACE on parent inserts: SQLite executes REPLACE as DELETE+INSERT and silently wipes existing child rows on every re-insert. Use OnConflictStrategy.IGNORE (insertIfAbsent) for idempotent seeding, and explicitly provision lazy-seeded built-in parent rows via IGNORE before child inserts on fresh-install sync/restore paths to avoid foreign-key failures.
- **Applies if:** `sqlite`, `room`, `fk-cascade`, `builtin-seeds`, `sync-restore`
- **Excludes (not applicable if):** `upsert-do-update`, `no-cascade-fk`
- **Premise:** Parent rows have stable/fixed IDs referenced by ON DELETE CASCADE child foreign keys, and built-in rows may be lazily seeded rather than pre-populated at DB creation.
- **Alternatives:** Use SQLite/Room @Upsert (INSERT ... ON CONFLICT DO UPDATE) when parent columns must be updated in place without triggering delete cascades, or restrict generic REPLACE DAOs on FK-parent tables.
- **Provenance & Caveats:** Retrospective git ledger Q-E1 (commits 53b47501, 83184302, a8cfff28). Re-inserting a fixed-ID built-in tag via Room REPLACE wiped prior child join links via ON DELETE CASCADE; over two months later, sync recurred both hazards on fresh installs by calling REPLACE and assuming the lazy-seeded built-in already existed. Note: 53b47501 pre-fix Kotlin hunks were reconstructed from 83184302 diffs; the fix-time instrumented test verifies FK safety post-fix, not production frequency.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:room-replace-cascade-and-builtin-tag-lifecycle`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C8:v1 — [practice | candidate | agent_report]

- **Statement:** For non-destructive portable backup/snapshot restore, derive deterministic record IDs and same-container detection from a stable source-container identifier (sourceId) rather than a random per-export archiveId: keying on archiveId only deduplicates re-imports of the exact same file and duplicates all records when importing a newer snapshot of the same container. Also normalize and bound-truncate lookup slugs before collision checks so long or reused slugs do not collide or overwrite on restore.
- **Applies if:** `backup-restore`, `idempotent-import`, `deduplication`, `slug-normalization`, `deterministic-id`
- **Excludes (not applicable if):** `single-shot-migration`, `destructive-replace-restore`
- **Premise:** Users may export multiple successive periodic snapshots from the same container and restore them non-destructively into the same or another target container.
- **Alternatives:** Maintain an explicit server-side import-lineage table mapping (sourceContainerId, sourceRecordId) -> targetRecordId if deterministic hashing is undesirable.
- **Provenance & Caveats:** Retrospective git ledger P-E1 (backup hunks of commits aff32d14, 105afe10, 20f6839b, 5aafd2dc, 3232d6c8; note 20f6839b/5aafd2dc/3232d6c8 are shared multi-concern commits, not separate backup-only passes). Keying mapped IDs by archiveId duplicated entries across successive snapshots until switched to sourceId; 64-char slug truncation caused category collisions; sameVault needed archive.sourceId === projectId when no original entries survived. Legacy archives without sourceId still fall back to archiveId; tests verify suite cases, not production volume.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:backup-authz-and-dedup`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C20:v1 — [practice | candidate | agent_report]

- **Statement:** In reference-data-driven calculation engines where prototype placeholders and primary-source constants coexist, separate exploratory screening profiles (permitting unverified rows) from status-gated reporting profiles (allowing only official/verified/provisional rows). Track verification status per reporting dimension (e.g., per GWP assessment set) and enforce via an automated test that every verified/official factor, method, and blend row has a matching SHA-256 primary-source entry in a verification ledger, keeping single-checker 'verified' distinct from domain-expert 'official'.
- **Applies if:** `reference-data`, `verification-ledger`, `status-gating`, `compliance-calc`, `sha256-provenance`
- **Excludes (not applicable if):** `exploratory-screening`, `non-regulated-estimates`
- **Premise:** Versioned lookup tables drive auditable compliance or scientific calculations where unverified constants, proxy factors, and primary-source-checked values may coexist.
- **Alternatives:** Maintain separate physical datasets for draft vs production releases if a single status-filtered dataset risks accidental cross-contamination.
- **Provenance & Caveats:** Retrospective git ledger F-E3 (single Family F lineage: kenyaESG/engine commits 77791e19, 8a80bb10, 7ae000cb, c29e084f; downstream port into kenyaESG/backend is same lineage, not independent confirmation). Primary-PDF checks caught memory-typed fuel densities, an erroneous SF6 AR6 GWP (25200->24300), wood moisture NCV mismatch, and LPG forklift classification mismatch. Caveats: status reached single-checker 'verified' (not unassigned domain-expert 'official'), DESNZ values are UK proxies, LPG forklift remained deferred, and src/library.js diffs were truncated.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:factor-verification-status-gate`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)
