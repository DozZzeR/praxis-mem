# Authorization & Security Boundaries (`auth-security`)

> RBAC, multi-tenant RLS, privilege separation, browser/extension security guards, and identity namespaces.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_transfer` (`t_warm_transfer.sqlite`, engine `705b3db`, consolidation order `Q -> P -> V -> F`). Contains identical claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C9:v1 — [practice | candidate | agent_report]

- **Statement:** On HTTP backup/import endpoints accepting large structured payloads (e.g., multi-MiB JSON), run authorization and rate-limit checks in a pre-parsing hook before body parsing so unauthorized callers cannot trigger expensive parsing work. Gate container backup/restore rights on active admin membership (plus explicit delegation if required) rather than historical creator metadata (createdBy), which can become stale after ownership transfer or removal, and return uniform 403 responses to non-members to avoid leaking container existence.
- **Applies if:** `http-import`, `pre-parsing`, `rbac`, `rate-limiting`, `delegated-admin`
- **Excludes (not applicable if):** `tiny-payload-endpoint`, `public-read-only`
- **Premise:** An HTTP endpoint accepts large upload bodies for privileged export/import and container ownership or admin membership can change over time.
- **Alternatives:** Enforce authz and payload limits at an API gateway or reverse proxy ahead of the application server.
- **Provenance & Caveats:** Retrospective git ledger P-E1 (backup hunks of commits aff32d14, 105afe10, 20f6839b, d34e19bd; note 20f6839b and d34e19bd are multi-concern commits). Initial implementation granted backup rights via createdBy regardless of active role, returned {export:false,import:false} instead of 403 for non-members, and ran checks after body parsing; hardening moved precheck() into Fastify preParsing before 16 MiB JSON parsing and required active project_admin role first. Progression may partly reflect staged WIP checkpointing.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:backup-authz-and-dedup`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C10:v1 — [practice | candidate | agent_report]

- **Statement:** When implementing browser-extension credential autofill guards, handle three edge cases together: (1) observe overlay visibility with IntersectionObserver v2 only while the menu is open (unobserving on close) and model three states (ready / settling / covered) so clicks during the initial settling window keep options intact instead of triggering false-positive covered lockouts; (2) run the visibility guard before every fill branch, including early-return 2-step username-only fills; and (3) validate element-level formaction on every form.elements control alongside form[action] and hidden ancestors.
- **Applies if:** `browser-extension`, `autofill`, `clickjacking`, `intersection-observer-v2`, `formaction`
- **Excludes (not applicable if):** `non-dom-client`, `same-origin-first-party-form`
- **Premise:** A browser extension injects an autofill overlay into arbitrary web pages and validates target forms against clickjacking and cross-origin/protocol-downgrade exfiltration.
- **Alternatives:** Restrict credential autofill exclusively to browser-native popup/action UI rather than in-page overlays when clickjacking risk outweighs convenience.
- **Provenance & Caveats:** Retrospective git ledger P-E3 (extension content-script hunks of commits 8f4ba620, 20f6839b, 5aafd2dc, 3232d6c8; note 20f6839b/5aafd2dc/3232d6c8 are shared multi-concern commits). Binary visibility checks falsely locked out clicks during the 400 ms settling window, permanent observation polluted state while hidden, 2-step username fill bypassed the visibility check, and submit-button formaction bypassed form[action] validation. Caveat: jsdom lacks IntersectionObserver v2 isVisible, so real-browser occlusion timing is not directly proved by unit tests alone.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:extension-autofill-and-sw-lock`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C11:v1 — [practice | candidate | agent_report]

- **Statement:** When a Chrome MV3 browser extension intentionally keeps encryption keys RAM-only inside the service worker (rather than mirroring keys to chrome.storage.session), treat idle service-worker restarts as a hard lock boundary: whenever the in-memory key is null while persisted session metadata still exists, immediately run lock/stale-session cleanup, mask active-user state, and reject authenticated mutations with a locked error until the user unlocks again.
- **Applies if:** `chrome-mv3`, `service-worker`, `ram-only-key`, `session-lock`, `browser-extension`
- **Excludes (not applicable if):** `storage-session-key-persistence`, `persistent-background-page`
- **Premise:** The extension's threat model deliberately forbids persisting unlocked vault keys to chrome.storage.session across MV3 service-worker idle suspensions.
- **Alternatives:** Mirror an extractable session key into chrome.storage.session if the threat model permits surviving ~30 s MV3 service-worker restarts within a browser session.
- **Provenance & Caveats:** Retrospective git ledger P-E3 (extension background hunks of commits 63233c3f, 8f4ba620, 20f6839b; note 20f6839b is a shared multi-concern commit). After merge 8f4ba620 deliberately dropped chrome.storage.session key persistence to preserve RAM-only locking on SW restart, 20f6839b had to add stale-session lockNow() cleanup when ramKey is null, mask activeUser, and reject auth mutations while locked. Caveat: full vault-lock.ts diff inside merge 8f4ba620 was not printed beyond stat lines, and real-world UX friction is unmeasured.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:extension-autofill-and-sw-lock`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C12:v1 — [practice | candidate | agent_report]

- **Statement:** When multi-tenant authorization rules exempt synthetic or service-account principals based on a string identifier convention (such as a reserved email domain) inside a shared user table, explicitly reserve and reject that identifier namespace across every human account-provisioning, invitation, and membership entry point—or replace the string convention with a non-forgeable typed principal-kind column so human accounts cannot acquire service-account authorization bypasses.
- **Applies if:** `rbac`, `multi-tenant`, `service-accounts`, `identity-namespace`, `invite-validation`
- **Excludes (not applicable if):** `typed-principal-column`, `isolated-service-account-table`
- **Premise:** Human users and synthetic/service accounts coexist in a shared users table and core authorization identifies service accounts via an identifier pattern (e.g., email domain).
- **Alternatives:** Store principal_type (human vs service_account) in an immutable database column set only by privileged service-account creation APIs.
- **Provenance & Caveats:** Retrospective git ledger P-E4 (RBAC hunks of commits 8006a7ca, 934a98f3; note 934a98f3 is shared with P-E6). Because core exempted agent service accounts from active project-membership checks by email domain, AuthService.invite() had to reject invitations ending in AGENT_EMAIL_DOMAIN (HTTP 400). Caveats: core access.ts was past diff truncation (verified via auth-service.ts comments and auth.test.ts), and other user-creation/email-add paths (e.g., bootstrap or addProjectMember by email) were not fully observable in extracted diffs.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:rbac-project-only-and-agent-domain-boundary`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C21:v1 — [practice | candidate | agent_report]

- **Statement:** In multi-tenant RBAC systems where one user can hold multiple independent relationship links to the same tenant (e.g., internal org role, holding-group owner, external consultant/auditor) without a strict linear hierarchy, model authorization as a union of all active roles (roles[] + canAny) combined with explicit deny-overrides for separation of duties (such as forbidding self-review when holding any company-side role), rather than collapsing links via a strongest-role-wins ranking. Keep role-category predicates in the domain layer rather than ad-hoc API string-prefix checks.
- **Applies if:** `rbac`, `multi-tenant`, `role-union`, `separation-of-duties`, `deny-override`
- **Excludes (not applicable if):** `single-role-per-tenant`, `strict-linear-hierarchy`
- **Premise:** Users can simultaneously hold multiple independent tenant access links whose permissions overlap non-hierarchically or require separation-of-duties bans.
- **Alternatives:** Require users to explicitly switch active role context per session if simultaneous permission union violates audit attribution requirements.
- **Provenance & Caveats:** Retrospective git ledger F-E4 (kenyaESG/backend commits 74f44d60, 82845998, f1a7b3a8; DECISIONS.md 2.2-2.3). A STRENGTH ranking produced test-order bias and a Stryker tie-breaker survivor (group_owner vs company_admin) before owner clarification reversed it to roles[] union + self-review ban. Caveats: API code later slipped in a fragile r.startsWith('consultant_') heuristic (caught in REVIEW.md chunk 3), consultant_managed rights remained an open question at HEAD, and domain access.ts/identity.ts diffs in f1a7b3a8 were truncated.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:role-union-no-self-review`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C25:v1 — [practice | candidate | agent_report]

- **Statement:** In PostgreSQL multi-tenant RLS architectures using session-local settings (set_config), verify user tenant membership and write-role predicates inside RLS policies via SECURITY DEFINER helpers rather than trusting app.company_id equality alone, and revoke fail-open ALTER DEFAULT PRIVILEGES so new tables default closed. Whenever tightening RLS blocks cross-tenant reads, check whether write-only external actors appending to a hash-chained audit journal can still obtain the prior chain tip (e.g., via a narrow SECURITY DEFINER last-hash helper) so appends do not see prev_hash = null and fork the chain.
- **Applies if:** `postgres`, `rls`, `multi-tenant`, `security-definer`, `hash-chain-audit`
- **Excludes (not applicable if):** `single-tenant-db`, `read-write-same-tenant`
- **Premise:** PostgreSQL RLS provides database-layer tenant isolation alongside application checks, and external cross-tenant actors may have append-only audit journal permissions.
- **Alternatives:** Route cross-tenant audit appends through a dedicated SECURITY DEFINER append_event() procedure that computes prev_hash atomically under a per-tenant lock.
- **Provenance & Caveats:** Retrospective git ledger F-E7 (kenyaESG/backend commits 87702272, 202dab08, 074e84e1). Despite ~100% domain Stryker and block-scoped LLM mutation testing, a whole-system read-only security review caught forged-context RLS, fail-open default privileges, and missing write-role policies; tightening RLS then surfaced a cross-firm hash-chain split fixed via app_journal_last_hash(). Caveats: section-8 DECISIONS.md entries (1.5, 8.3, 8.4) remain unconfirmed pending owner approval, RLS bypass was defense-in-depth, and migration 0011/events.ts diffs were partially truncated.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:review-rls-tenancy-hardening`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)
