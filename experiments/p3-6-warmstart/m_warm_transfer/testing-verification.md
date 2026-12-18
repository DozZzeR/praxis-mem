# Testing, Mutation & Review Verification (`testing-verification`)

> Deterministic race tests, test-double vs real-dependency drift, mutation testing limits, and verifying review findings against actual code.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_transfer` (`t_warm_transfer.sqlite`, engine `705b3db`, consolidation order `Q -> P -> V -> F`). Contains identical claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C22:v1 — [practice | candidate | agent_report]

- **Statement:** Do not rely on naive Promise.all parallel requests to test PostgreSQL row-level locking (SELECT ... FOR UPDATE): timing-based tests can pass/fail in isolated single-test (-t) runs yet miss overlap under full-file scheduling jitter, letting a lock-removed mutant survive. Instead, hold the target rows in an external FOR UPDATE transaction, fire the competing requests, poll pg_stat_activity until wait_event_type = 'Lock' reaches the expected waiter count, commit to release them simultaneously, and verify the test fails on a lock-removed mutant in a full-file run.
- **Applies if:** `postgres`, `race-testing`, `for-update`, `pg-stat-activity`, `mutation-testing`
- **Excludes (not applicable if):** `shared-noisy-test-db`, `sqlite-tests`
- **Premise:** Integration tests run against an isolated PostgreSQL test database to verify row-lock serialization invariants (e.g., last-admin guard or status-transition race).
- **Alternatives:** Inject an explicit in-process barrier/latch hook around the transaction critical section if pg_stat_activity cannot be isolated from concurrent test activity.
- **Provenance & Caveats:** Retrospective git ledger F-E5 (kenyaESG/backend commits 9f3d0523, a2e19a0e, 2fc5c4c3, 2a18329c; later reuse in f60a30ed is intra-lineage reuse, not independent confirmation). A Promise.all race test failed 3/3 in isolated runs against a dropped-FOR-UPDATE mutant yet let the mutant survive in full-file runs until replaced by an external lock-holder + pg_stat_activity barrier. Caveats: querying pg_stat_activity by datname assumes no unrelated locked query runs concurrently, and 3/3 full-file results are commit-message self-reports.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:deterministic-race-test-lock`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C23:v1 — [practice | candidate | agent_report]

- **Statement:** When integrating external scanners or daemons behind lightweight test doubles, pair host-side fakes with at least one containerized real-dependency smoke test and exact-string protocol parsing: fakes can mask behavioral drift (such as ClamAV matching EICAR only at byte 0 vs fake includes(), host AV quarantining EICAR in temp dirs, or loose suffix checks like endsWith('OK') accepting 'stream: NOT OK'). Separately, always verify external code-review findings against the implemented state machine before applying them, as roadmap-grounded advice can break live transitions.
- **Applies if:** `test-doubles`, `smoke-tests`, `clamav`, `protocol-parsing`, `code-review-verification`
- **Excludes (not applicable if):** `pure-unit-logic`, `in-memory-domain`
- **Premise:** Unit/integration suites mock an external binary/protocol (such as clamd INSTREAM) or evaluate review recommendations authored against design/roadmap documentation.
- **Alternatives:** Run the real dependency in CI via testcontainers when startup time and RAM allow, using synthetic non-AV-triggering tokens (e.g., FAKE_VIRUS) only for host-OS runs.
- **Provenance & Caveats:** Retrospective git ledger F-E6 (kenyaESG/backend commits 61240376, 5a898859, 6838cb54). Real ClamAV smoke testing invalidated fake-clamd's substring EICAR match (prepending '%PDF-1.4\n' returned clean) and hit Windows host-AV quarantine; mutation testing caught weak 2-byte JPEG checks and endsWith('OK') matching 'stream: NOT OK'; and REVIEW #10's suggestion to block 'draft' on report.request_review was explicitly rejected because periods.ts only models draft/in_review/signed_off/submitted. Caveats: EICAR offset-0 is a special synthetic signature; storage.ts/files.ts diffs were truncated.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:evidence-scan-clamav-lifecycle`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)
