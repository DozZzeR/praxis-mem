# Concurrency, Locking & State (`concurrency-state`)

> Cross-process locking, transaction boundaries, async webhook races, state reconciliation, caching and TTLs.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_transfer` (`t_warm_transfer.sqlite`, engine `705b3db`, consolidation order `Q -> P -> V -> F`). Contains identical claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C3:v1 — [practice | candidate | agent_report]

- **Statement:** When implementing keyset-paginated search over SQLite with mutable sort keys (e.g., createdAt, id) feeding a keyed UI list such as Compose LazyColumn, deduplicate appended pages by stable entity ID against already-displayed items: editing a row's sort key backward can make it reappear in a later cursor page and crash with duplicate keys. Where SQLite's ASCII-only LIKE or nested child-row predicates prevent pure-SQL filtering, pair coarse SQL keyset queries with bounded in-code refinement batches.
- **Applies if:** `sqlite`, `keyset-pagination`, `compose-lazycolumn`, `unicode-search`, `deduplication`
- **Excludes (not applicable if):** `immutable-sort-key`, `offset-pagination`, `full-text-icu`
- **Premise:** Results are fetched incrementally via a keyset cursor over a column users can edit, rendered in a UI list requiring unique item keys, or require non-ASCII case-insensitive / nested-child text matching on standard SQLite.
- **Alternatives:** Use SQLite FTS/ICU extensions if available for Unicode matching, or reload from the first page / snapshot version when a visible row's sort key is mutated.
- **Provenance & Caveats:** Retrospective git ledger Q-E4 (commits 857d9569, c01cbcf0, 81bd2d58). Moving from in-memory filtering to SQL keyset pagination kept Cyrillic/split-item matching in bounded Kotlin batches and immediately hit a LazyColumn duplicate-key crash when a date-edited row reappeared in a later page. Limitations: no automated tests for cursor deduplication appeared in these diffs, and the broader UX reversal from live search to explicit Find had unquantified latency thresholds.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:search-live-to-paged-find-reversal`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C15:v1 — [practice | candidate | agent_report]

- **Statement:** In shared caches (e.g., Redis) storing a two-level registry—an index key listing known member IDs alongside per-member keys whose liveness is tracked by per-member TTLs—do not assign the index key a TTL if it is only written when a new member is first inserted. Existing members will keep refreshing their own keys while the index key silently expires, blinding readers to live members. Either omit TTL on a bounded index key (filtering expired members via per-member keys) or refresh the index key's TTL on every member heartbeat.
- **Applies if:** `redis`, `cache-ttl`, `two-level-index`, `registry-key`, `heartbeat`
- **Excludes (not applicable if):** `unbounded-member-cardinality`, `eviction-prone-cache`
- **Premise:** A cache-backed directory uses a single index key to enumerate members whose individual freshness is maintained via separate per-member TTL keys.
- **Alternatives:** Refresh the index key's TTL on every member heartbeat write to keep bounded retention, or use a Redis sorted set (ZSET) scored by expiry timestamp.
- **Provenance & Caveats:** Retrospective git ledger V-E1 (voice_bot_core commit ff9de92b). Live host inspection showed the sip_trunks index key had lower remaining TTL (221s) than live per-trunk keys (528s/552s) because record_registration() only wrote _INDEX_KEY inside `if trunk not in known:`, leaving readers blind for 13 hours. Caveats: setting timeout=None assumes Redis will not evict _INDEX_KEY under memory pressure and that member cardinality stays bounded; refreshing TTL on every write is a valid alternative.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:sip-health-gate-ami-ttl`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C16:v1 — [practice | candidate | agent_report]

- **Statement:** When multiple processes perform read-modify-write merges on a shared JSON column in Django/ORM apps that run on SQLite (or SQLite now, Postgres later), do not rely on select_for_update() wrapped in a broad except Exception: select_for_update() is a no-op on SQLite, turning database-is-locked contention into silent dropped writes. Combine a cross-process mutex (e.g., Redis lock) with inner select_for_update() (protecting Postgres against cache-lock TTL expiry), omit the JSON column from callers' subsequent save(update_fields=...), and keep optimistic revision guards for state-machine turns.
- **Applies if:** `django`, `sqlite`, `postgres`, `select-for-update`, `cross-process-lock`, `json-column`
- **Excludes (not applicable if):** `state-machine-optimistic-rev`, `dedicated-scalar-columns`
- **Premise:** Out-of-band concurrent workers merge independent keys into a shared JSON column across processes on SQLite and/or Postgres.
- **Alternatives:** Move critical lifecycle timestamps/flags into dedicated columns, or use atomic DB-level JSON updates (Postgres jsonb_set) or SQLite BEGIN IMMEDIATE transactions.
- **Provenance & Caveats:** Retrospective git ledger V-E2 (single Family V incident spanning voice_bot_core 1f339442, 60d85a3e, bee31199 and derived host migration fotodetstvo-voice-bot 1276e2c0). A stale webhook overwrite erased live_call_finished_at; SQLite select_for_update() was a no-op under broad exception handling, requiring Redis mutex + inner select_for_update() + dropping session_data from finish_call update_fields. Caveats: callers ignoring boolean False still drop writes on LockAcquireTimeout/Redis outage; SQLite tests only spy on select_for_update without Postgres contention proof; lock owner-check and CACHE_KEY_PREFIX consistency were not visible in diffs.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:session-data-cross-process-lock`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C18:v1 — [practice | candidate | agent_report]

- **Statement:** When two asynchronous webhook/worker handlers must join independent artifacts into one downstream side effect, mutual-yield logic ('if the other artifact is absent, its handler will finish the join') combined with stale in-memory ORM objects creates a dead zone where both sides yield and the side effect never fires—even when single-worker serialization was intended. Refresh the relevant fields from DB after persisting state to narrow the race window, and add a bounded periodic idempotent reconciler over persisted incomplete rows (binding explicitly to the originating artifact/attempt ID).
- **Applies if:** `async-webhooks`, `mutual-yield-race`, `stale-orm-read`, `state-reconciler`, `idempotency`
- **Excludes (not applicable if):** `synchronous-request-response`, `atomic-db-state-lock`
- **Premise:** Two asynchronous external events arrive out of order and must join into an idempotent downstream side effect without assuming strict worker serialization.
- **Alternatives:** Coordinate both events through an atomic row-level database lock/state transition around (artifactA, artifactB, joined) if immediate latency matters more than periodic reconciliation.
- **Provenance & Caveats:** Retrospective git ledger V-E4 (fotodetstvo-voice-bot commits a77066a5, cda9d485, d6acce3f). After GF-69 added early-yield suppression and --concurrency=1, a live 2026-09-01 race still lost a recording when finalizer held a 3s-stale attempt while enrichment saved recording_url and yielded. Caveats: there is an unresolved tension explaining why --concurrency=1 did not prevent the 1s overlap in production (runtime topology not verifiable from git), and the reconciler's .order_by('-id').first() query risks attaching a later retried attempt's recording unless bound to the originating attempt ID.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:uis-recording-webhook-reconciler`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C24:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** When deciding whether to send external notifications (e.g., SMTP alerts) inside or after a database transaction, move notifications post-commit whenever a notification failure rolling back the transaction would undo a security-critical or safety-critical state transition (such as rolling back a virus-infected quarantine verdict to pending_scan, causing repeated scans and duplicate alerts). Treat this as a domain-dependent trade-off rather than a universal rule: workflows where missed alerts are worse than duplicates (e.g., deadline reminders) may deliberately keep sends in-transaction.
- **Applies if:** `transactions`, `post-commit`, `smtp-alerts`, `security-verdict`, `side-effects`
- **Excludes (not applicable if):** `at-least-once-deadline-alerts`, `outbox-pattern`
- **Premise:** A background worker persists a state transition and emits an external network notification (such as email) without a transactional outbox queue.
- **Alternatives:** Write the notification intent into a transactional outbox table inside the DB commit and dispatch asynchronously from a separate worker to decouple durability from delivery.
- **Provenance & Caveats:** Retrospective git ledger F-E6 (kenyaESG/backend commit 6838cb54; REVIEW.md section 9). Sending virus-found emails inside the scan transaction caused SMTP errors to roll back infected verdicts to pending_scan, whereas REVIEW.md explicitly contrasted deadlines.ts keeping reminder emails inside the transaction ('prefer duplicate over lost alert'). Recorded as hypothesis because the right boundary is domain-dependent and packages/db/src/files.ts body was truncated in round2_evidence (verified via files.int.test.ts and REVIEW.md).
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=F`, `episode_source=retro:F:evidence-scan-clamav-lifecycle`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)

## C26:v1 — [practice | candidate | agent_report]

- **Statement:** In PostgreSQL connection-pool transaction wrappers (e.g., withTenant), track active PoolClient instances in a WeakSet and throw before issuing BEGIN on nested reuse of the same connection: issuing a nested BEGIN/COMMIT on one pg PoolClient silently commits the outer transaction early. Also pass any ROLLBACK failure error to client.release(err) so the pool destroys the dirty connection instead of returning an in-transaction/broken client to subsequent callers.
- **Applies if:** `postgres`, `connection-pool`, `transaction-wrapper`, `nested-transaction`, `rollback-handling`
- **Excludes (not applicable if):** `explicit-savepoint-nesting`, `single-dedicated-connection`
- **Premise:** Application code wraps pooled PostgreSQL clients (e.g., node-postgres PoolClient) in a helper that manages BEGIN/SET LOCAL/COMMIT/ROLLBACK lifecycles.
- **Alternatives:** Support intentional nesting explicitly via SQL SAVEPOINT / RELEASE SAVEPOINT / ROLLBACK TO SAVEPOINT rather than issuing nested BEGIN/COMMIT.
- **Provenance & Caveats:** Retrospective git ledger F-E7 (kenyaESG/backend commits 87702272, 03014576, 074e84e1; pinned by tenancy.int.test.ts). Whole-system security review caught that nested withTenant() on one PoolClient silently committed the outer transaction early and that failed rollbacks could return broken clients to the pool; fixed via inTenant WeakSet and client.release(broken). Caveat: broader section-8 review dispositions in DECISIONS.md remain proposed/unconfirmed at HEAD.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:review-rls-tenancy-hardening`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)
