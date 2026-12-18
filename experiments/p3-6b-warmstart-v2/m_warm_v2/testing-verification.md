# Testing, Mutation & Review Verification (`testing-verification`)

> Deterministic race tests, test-double vs real-dependency drift, mutation testing limits, and verifying review findings against actual code.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_v2` (`t_warm_v2.sqlite`, engine `7572813`, consolidation order `Q -> P -> V -> F`). Contains identical atomic claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C31:v1 — [practice | candidate | agent_report]

- **Statement:** Do not rely on Promise.all alone to test PostgreSQL SELECT ... FOR UPDATE invariants: parallel calls can overlap in isolated (-t) runs yet miss overlap under full-file jitter, letting lock-removal mutants survive. Hold target rows in an external FOR UPDATE transaction, poll pg_stat_activity (wait_event_type='Lock') until expected waiters block, commit to release simultaneously, and confirm the mutant fails in a full-file run.
- **Applies if:** `postgres`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when writing integration tests to verify PostgreSQL SELECT ... FOR UPDATE row-locking invariants
- **Provenance & Caveats:** Observed in Family F (kenyaESG/backend 9f3d0523 -> a2e19a0e -> 2fc5c4c3 -> 2a18329c, auth.int.test.ts and WORKFLOW.md §3a): Promise.all failed to reliably kill the missing-FOR-UPDATE mutant (1ed330d5671d) in full-file runs until replaced with an external holder transaction + pg_stat_activity waiter barrier (later reused intra-lineage in f60a30ed). Caveat: global pg_stat_activity count assumes no unrelated concurrent lock waiters on the test DB.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:deterministic-race-test-lock`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C32:v1 — [practice | candidate | agent_report]

- **Statement:** Pair lightweight in-process fakes with at least one containerized smoke test against the real external dependency to catch protocol and signature drift (e.g., real ClamAV matching EICAR only at byte 0 vs a fake's substring match). For host-run tests where host antivirus intercepts real EICAR payloads, use a separate synthetic marker while keeping real EICAR in containerized smoke tests.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when external daemon or protocol integrations (e.g., virus scanners, object stores) are tested primarily against in-process fakes
- **Provenance & Caveats:** Observed in Family F (kenyaESG/backend 61240376, fake-clamd.ts, smoke.mjs, files.int.test.ts): wiring real ClamAV into make smoke revealed that prepending '%PDF-1.4\n' before EICAR returned clean under real ClamAV (despite fake-clamd's includes() passing) and Windows host AV blocked EICAR in host temp dirs. Fixed by aligning fake-clamd to startsWith and separating FAKE_VIRUS (host) from real EICAR (container smoke).
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:evidence-scan-clamav-lifecycle`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C36:v1 — [practice | candidate | agent_report]

- **Statement:** Always verify external or automated code-review recommendations against the implemented state machine and live callers before applying them: findings grounded in roadmap docs or outdated specs can contradict actual states (e.g., blocking 'draft' transitions when 'ready' does not exist) and break working flows if applied blindly.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when triaging external or automated code-review findings that reference design docs, roadmaps, or inferred invariants
- **Provenance & Caveats:** Observed in Family F (kenyaESG/backend 6838cb54, REVIEW.md Top-10 #10 & chunk 5 access.ts:157): reviewer recommended restricting report.request_review to 'ready'/'returned' per roadmap docs, but periods.ts only implemented draft/in_review/signed_off/submitted—implementer explicitly declined to avoid breaking review submission and escalated the spec discrepancy.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:evidence-scan-clamav-lifecycle`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C40:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** High unit/integration coverage and module-scoped mutation testing (e.g., Stryker or per-block LLM attacks) validate stated feature rules within existing trust assumptions, but miss cross-cutting architectural flaws such as fail-open default privileges, RLS trust assumptions, and nested transaction wrappers. Complement them with whole-system read-only security reviews.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when using unit/integration suites and module-scoped mutation testing to verify a multi-layer backend
- **Provenance & Caveats:** Hypothesized from Family F (kenyaESG/backend 87702272 -> 202dab08 -> 03014576 -> 074e84e1, REVIEW.md): despite ~100% Stryker mutation coverage on domain code and block-scoped make attack passes, an independent read-only whole-system review uncovered systemic DB/RLS, default-privilege, rate-limit, and PoolClient transaction flaws across layers.
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=F`, `episode_source=retro:F:review-rls-tenancy-hardening`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)
