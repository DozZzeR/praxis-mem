# Authorization & Security Boundaries (`auth-security`)

> RBAC, multi-tenant RLS, privilege separation, browser/extension security guards, and identity namespaces.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_v2` (`t_warm_v2.sqlite`, engine `7572813`, consolidation order `Q -> P -> V -> F`). Contains identical atomic claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C12:v1 — [practice | candidate | agent_report]

- **Statement:** On endpoints accepting large import payloads (e.g., multi-megabyte JSON archives), run authorization prechecks and rate limits in a pre-parsing hook before reading or parsing the request body so unauthorized callers cannot force heavy parsing work. Return uniform 403 responses for non-members and unknown container IDs to avoid existence leaks.
- **Applies if:** `http-api`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when exposing endpoints that accept large request bodies (e.g., multi-megabyte backup or bulk imports)
- **Provenance & Caveats:** Observed in passw_share/repo (aff32d14 -> 105afe10 -> 20f6839b, routes/backups.ts and backups.test.ts): initial backup routes returned {export:false,import:false} for non-members and parsed up to 16 MiB bodies before authorization; hardened by running backups.precheck() and rate limits in Fastify's preParsing hook and returning uniform FORBIDDEN.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:backup-authz-and-dedup`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C13:v1 — [practice | candidate | agent_report]

- **Statement:** Never grant enduring privileged rights (such as backup export/restore) solely from an immutable createdBy column without verifying current active admin/owner membership. After ownership transfer or role removal, historical creators retain unintended access unless membership is checked first and post-transfer rights require explicit delegation.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when authorizing privileged actions on shared or transferable resources that record a creator ID
- **Provenance & Caveats:** Observed in passw_share/repo (aff32d14 -> 105afe10, backup-service.ts rights() and docker/OPERATIONS.md): initial implementation granted project backup rights to createdBy regardless of current role; fixed so active project_admin membership is required first and creator provenance grants nothing after transfer or removal.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:backup-authz-and-dedup`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C14:v1 — [practice | candidate | agent_report]

- **Statement:** When guarding browser-extension autofill overlays against clickjacking with IntersectionObserver v2, observe only while the menu is open (unobserve on close, ignore hidden callbacks), model 3 states (ready, settling, covered) with a non-destructive retry notice while settling, and run the guard before early-return branches such as 2-step username-only fill.
- **Applies if:** `browser-extension`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when guarding credential autofill overlays against clickjacking with IntersectionObserver v2
- **Provenance & Caveats:** Observed in passw_share/repo (8f4ba620 -> 5aafd2dc -> 3232d6c8, apps/extension/src/content/overlay.ts): a binary visibility check falsely locked clicks during the 400 ms settling window, permanent observation polluted state across opens, and placing menuVisibility() after the username-only branch left 2-step username autofill unguarded. Caveat: jsdom unit tests cannot verify real browser IntersectionObserver v2 timing.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:extension-autofill-and-sw-lock`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C15:v1 — [practice | candidate | agent_report]

- **Statement:** Before programmatic credential autofill, checking only form[action] is bypassable because submit buttons or inputs with a formaction attribute override the submission URL, and checking only the input's own visibility misses hidden ancestors. Validate ancestor visibility plus both form[action] and every form control's formaction against same-origin and HTTPS-downgrade rules.
- **Applies if:** `browser`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when validating HTML form submission targets and input visibility before programmatic credential autofill
- **Provenance & Caveats:** Observed in passw_share/repo (20f6839b -> 3232d6c8, apps/extension/src/content/form-detector.ts and content.test.ts): ancestor hidden checks and form[action] validation were added in 20f6839b, but a review in 3232d6c8 found cross-origin submit-button formaction bypassed verifyFormTarget() until all form.elements formaction attributes were checked.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:extension-autofill-and-sw-lock`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C16:v1 — [practice | candidate | agent_report]

- **Statement:** When an MV3 browser extension keeps vault encryption keys RAM-only in the service worker (locking on ~30 s idle restarts), worker termination drops the key while persisted session metadata survives, leaving stale active-user state or unguarded auth mutations. On startup with a null RAM key, immediately lock/clear stale sessions, mask active-user reads, and reject auth mutations.
- **Applies if:** `browser-extension`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when an MV3 browser extension keeps vault encryption keys RAM-only in the service worker rather than persisting them across idle restarts
- **Alternatives:** If UX requires surviving idle MV3 SW restarts under the app's threat model, persist a session-scoped key in chrome.storage.session instead of keeping keys strictly RAM-only.
- **Provenance & Caveats:** Observed in passw_share/repo (8f4ba620 -> 20f6839b, vault-lock.ts and api-client.ts): after main deliberately dropped chrome.storage.session key mirroring to keep master-password vaults locked across SW restarts, 20f6839b added stale-session lockNow() cleanup when ramKey is null, masked activeUser, and rejected login/connect with LOCKED.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:extension-autofill-and-sw-lock`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C17:v1 — [practice | candidate | agent_report]

- **Statement:** Avoid identifying authorization-exempt service accounts solely via string or email-domain conventions in a shared users table; prefer a non-forgeable typed account-type column. If a reserved namespace (e.g., an email domain) grants an authorization exemption, reject that namespace across every human creation, invitation, and email-change entry point.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when human users and service/synthetic accounts share an identity store and authorization special-cases service accounts
- **Alternatives:** Store an immutable persisted principal_type ('human' | 'service_agent') column checked by core authorization instead of inferring service-account status from email domain.
- **Provenance & Caveats:** Observed in passw_share/repo (8006a7ca -> 934a98f3, auth-service.ts and auth.test.ts): core exempted agent service accounts from active project-membership checks via AGENT_EMAIL_DOMAIN, requiring AuthService.invite() to reject human invitations on that domain with 400. Caveat: core access.ts was truncated in extract, and other paths (e.g., bootstrap admin or email-based addProjectMember) were not verified in diffs.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:rbac-project-only-and-agent-domain-boundary`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C30:v1 — [heuristic | candidate | agent_report]

- **Statement:** When a user can hold multiple non-hierarchical links to the same tenant (e.g., internal member plus external consultant), avoid collapsing them via an arbitrary strongest-role-wins ranking that creates tie-breaker bugs and hides conflicting duties. Model authorization as a union of roles plus explicit separation-of-duties deny-overrides, keeping role-group predicates in the domain layer rather than string prefixes.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** `strict-role-hierarchy`
- **Premise:** when a user can hold multiple independent, non-hierarchical access links to the same tenant or resource
- **Provenance & Caveats:** Observed in Family F (kenyaESG/backend 74f44d60 -> 82845998 -> f1a7b3a8, DECISIONS 2.2-2.3): Stryker mutation testing exposed input-order bias and an arbitrary group_owner vs company_admin STRENGTH tie-breaker; replaced with rolesOf()+canAny() union plus a company-side self-review ban (and REVIEW.md later caught a fragile r.startsWith('consultant_') check). Caveat: domain access.ts/identity.ts hunks in f1a7b3a8 were truncated in extract, and owner clarification on multi-hat users co-drove the reversal.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:role-union-no-self-review`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C37:v1 — [practice | candidate | agent_report]

- **Statement:** In PostgreSQL multi-tenant RLS, do not trust session-variable equality (app.company_id) alone: verify active user membership and write-role predicates inside RLS via SECURITY DEFINER helpers, revoke fail-open ALTER DEFAULT PRIVILEGES and direct auth/session table access, and count both used and unused tokens in issuance rate limits to prevent ask-use-ask loops.
- **Applies if:** `postgres`, `rls`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when enforcing multi-tenant isolation and write permissions via PostgreSQL Row-Level Security and session variables
- **Provenance & Caveats:** Observed in Family F (kenyaESG/backend 87702272 -> 202dab08, REVIEW.md & 0011_rls_membership.sql, auth/routes.ts, auth.int.test.ts): security review exposed forged app.company_id RLS bypass, fail-open default privileges, missing write-role RLS checks, and login-link rate limits counting only unused links. Caveat: DECISIONS.md §8 entries remain proposed/pending owner confirmation, and tail of 0011 SQL was truncated in extract.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:review-rls-tenancy-hardening`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)
