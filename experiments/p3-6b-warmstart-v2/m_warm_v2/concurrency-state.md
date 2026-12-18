# Concurrency, Locking & State (`concurrency-state`)

> Cross-process locking, transaction boundaries, async webhook races, state reconciliation, caching and TTLs.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_v2` (`t_warm_v2.sqlite`, engine `7572813`, consolidation order `Q -> P -> V -> F`). Contains identical atomic claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C6:v1 — [practice | candidate | agent_report]

- **Statement:** When paginating records ordered by a mutable sort key (e.g., editable timestamp) into a keyed UI list, editing an item so it crosses the cursor boundary causes it to reappear on a later page and trigger duplicate-key crashes or state corruption. Deduplicate appended pages by stable entity ID against already-loaded items.
- **Applies if:** `pagination`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when appending paginated results ordered by a mutable sort key into a keyed list UI
- **Provenance & Caveats:** Observed in dev.keslorod.quickexpense commit 81bd2d58 (32 minutes after introducing SearchCursor(createdAt, id) pagination in c01cbcf0): editing an expense to an earlier date caused it to reappear in a subsequent keyset page and crash Compose LazyColumn with duplicate keys, fixed via HashSet deduplication by expenseId in AdvancedSearchViewModel. Caveat: no automated test was added for this fix in the diff.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:search-live-to-paged-find-reversal`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C21:v1 — [practice | candidate | agent_report]

- **Statement:** In a two-level cache registry combining an index/membership key with per-item TTL keys, never assign a TTL to the index key while updating it only when a new member appears—the index silently expires while live per-item keys keep refreshing. Either refresh the index key's TTL on every item write or omit its TTL (for bounded keyspaces) and tolerate eviction.
- **Applies if:** `cache`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when maintaining a two-level cache registry consisting of an index/membership key alongside per-item keys with TTLs
- **Alternatives:** Refresh the index key's TTL on every per-item heartbeat/write (or use a Redis sorted set / hash with explicit pruning) when the keyspace is unbounded or retention must expire.
- **Provenance & Caveats:** Observed in Family V (voice_bot_core: ff9de92b, engine/sip_state.py): live measurement showed _INDEX_KEY (sip_trunks) expiring at 221s while per-trunk keys remained live at 528s/552s, leaving may_dial() blind for 13 hours because _INDEX_KEY was only written inside `if trunk not in known:`. Fixed via cache.set(..., None) pinned by test_the_trunk_index_does_not_expire. Caveat: timeout=None assumes bounded keys and no Redis eviction.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:sip-health-gate-ami-ttl`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C22:v1 — [fact | candidate | agent_report]

- **Statement:** SELECT ... FOR UPDATE (e.g., Django select_for_update()) is a silent no-op on SQLite: concurrent cross-process writers race and fail with 'database is locked', and wrapping it in broad exception-swallowing fallback code (with ignored return values) silently drops updates. Serialize cross-process SQLite writes with an external mutex, BEGIN IMMEDIATE, or atomic column updates.
- **Applies if:** `sqlite`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when performing concurrent cross-process read-modify-write updates on SQLite through an ORM
- **Alternatives:** Move critical lifecycle flags out of a shared JSON blob into dedicated columns or use SQLite BEGIN IMMEDIATE transactions.
- **Provenance & Caveats:** Observed in Family V (voice_bot_core 1f339442 -> 60d85a3e, coordinated with fotodetstvo-voice-bot 1276e2c0): merge_session_data() wrapped select_for_update() in broad except Exception returning False; because select_for_update() is a no-op on SQLite and callers ignored the boolean return, contention silently risked dropped writes until wrapped in cross-process Redis mutex engine.locks.serialized().
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:session-data-cross-process-lock`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C23:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** A TTL-based cache or distributed mutex alone has a safety hole if a stalled writer outlives the lock TTL while still inside a database transaction. Layer a transaction-scoped row lock (e.g., select_for_update() on row-locking DBs) inside the outer mutex—or avoid whole-blob read-modify-write by using dedicated columns or atomic SQL updates.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when protecting database read-modify-write transactions with a TTL-based cache or distributed mutex
- **Alternatives:** Use dedicated database columns or atomic SQL/JSONB updates (e.g., Postgres jsonb_set) with optimistic revision checks instead of whole-column read-modify-write.
- **Provenance & Caveats:** Derived in Family V (voice_bot_core: 60d85a3e -> bee31199, dialogs/session_data.py): after switching merge_session_data() to Redis serialized(ttl=10), select_for_update() was restored inside it to close the TTL-expiry hole on Postgres. Marked hypothesis because tests ran on SQLite spying only on QuerySet.select_for_update without empirically testing Postgres blocking, and serialized() owner-checked release was not visible in the diff.
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=V`, `episode_source=retro:V:session-data-cross-process-lock`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)

## C24:v1 — [practice | candidate | agent_report]

- **Statement:** When a transactional helper merges keys into a shared JSON column in the database, update the caller's in-memory attribute AND strip that JSON column from any subsequent save(update_fields=...) on the parent ORM object; otherwise the later save overwrites concurrently merged keys with a stale in-memory snapshot.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when an out-of-band helper atomically merges keys into a shared ORM JSON/blob column while the caller still holds the parent model instance
- **Provenance & Caveats:** Observed in Family V (single coordinated incident: voice_bot_core 1f339442 and fotodetstvo-voice-bot 1276e2c0): a stale Celery webhook overwrite previously erased live_call_finished_at and blocked a line for 15 minutes; migrating finish_call required both updating the caller's in-memory session_data (for subsequent CRM reports) and removing 'session_data' from finish_call's trailing update_fields.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:session-data-cross-process-lock`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C27:v1 — [practice | candidate | agent_report]

- **Statement:** When two async webhook handlers each check partial state and yield assuming the other will finish the join, stale in-memory reads create a mutual-yield dead zone where neither acts—even with single-worker serialization. Refresh state right before the check, and add a periodic idempotent reconciler over persisted incomplete rows bound to the exact attempt/event ID.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when two asynchronous event or webhook handlers must join independent state updates before executing a downstream side effect
- **Alternatives:** Use a row-level database lock and explicit state-machine transition around both fields to complete the join immediately on whichever event arrives second.
- **Provenance & Caveats:** Observed in Family V (fotodetstvo-voice-bot: a77066a5/cda9d485 GF-69 -> d6acce3f GF-96): despite premature-link suppression and Celery --concurrency=1, a live 2026-09-01 1-second overlap caused enrichment to yield (no report_comment_ids yet) and finalizer to hold a 3s-stale attempt (no recording_url), leaving the recording unattached. Fixed via refresh_from_db() plus periodic attach_missing_recordings_task. Caveat: querying latest attempt (.order_by('-id').first()) rather than exact attempt ID risks mis-binding on retries.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:uis-recording-webhook-reconciler`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C34:v1 — [practice | candidate | agent_report]

- **Statement:** When uploading blobs to object storage before recording metadata in a state-gated DB table, re-check the parent entity's mutable state under a row lock inside the insert transaction (returning 409 on state transition), delete the uploaded object on any non-success outcome, and backstop with a periodic orphan cleanup job for older blobs left behind by crashes.
- **Applies if:** `object-storage`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when uploading blobs to object storage before inserting metadata rows into a state-gated database record
- **Provenance & Caveats:** Observed in Family F (kenyaESG/backend f60a30ed, apps/api/src/files.ts, apps/worker/src/main.ts, files.int.test.ts): closed the upload-vs-period-transition race by locking the period row before insert (returning 409 period_changed if no longer draft), deleting the S3 object whenever outcome.code !== 201, and adding a 24h nightly files.cleanup orphan sweep.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:evidence-scan-clamav-lifecycle`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C35:v1 — [heuristic | candidate | agent_report]

- **Statement:** Send external notifications (e.g., SMTP virus-found alerts) after committing security-critical DB state transitions so transient delivery failures do not roll back quarantine verdicts into repeated re-scan and duplicate-alert loops. Reserve in-transaction notifications (or use a transactional outbox) for workflows where losing an alert is worse than sending duplicates.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** `prefer-duplicate-over-lost-alert`
- **Premise:** when a database transaction commits a security-critical state transition (e.g., malware quarantine) that also triggers an external notification (e.g., SMTP email)
- **Alternatives:** Use a transactional outbox table when both durable state transition and guaranteed at-least-once notification delivery are required.
- **Provenance & Caveats:** Observed in Family F (kenyaESG/backend 6838cb54, REVIEW.md §9, files.int.test.ts): sending virus alerts inside the scan transaction caused SMTP errors to roll back infected status to pending_scan, fixed by committing quarantine first (plus FILES_SCAN_LOCK singleton). Explicitly bounded because REVIEW.md §9 notes deadlines.ts:115 intentionally kept reminder emails inside transactions ('prefer duplicate over lost alert'). Caveat: packages/db/src/files.ts diff body was truncated in extract.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:evidence-scan-clamav-lifecycle`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C38:v1 — [practice | candidate | agent_report]

- **Statement:** Guard pooled SQL transaction wrappers against nested calls on the same connection (track active clients in a WeakSet and throw before issuing BEGIN), otherwise an inner COMMIT silently commits the outer transaction early. If ROLLBACK throws, discard/destroy the broken connection via client.release(err) instead of returning it to the pool in a dirty state.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when wrapping pooled SQL database connections in a helper that manages BEGIN/COMMIT/ROLLBACK transactions
- **Alternatives:** Support explicit nested SAVEPOINT semantics if nested transactional helpers are intentionally required.
- **Provenance & Caveats:** Observed in Family F (kenyaESG/backend 03014576, packages/db/src/tenant.ts and tenancy.int.test.ts): security review caught that nested withTenant() on one PoolClient silently committed outer transactions early and failed rollbacks risked returning poisoned clients; fixed via inTenant WeakSet guard and client.release(broken).
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:review-rls-tenancy-hardening`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)
