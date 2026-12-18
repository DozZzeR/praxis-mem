# UI & Authoring Contracts (`ui-contracts`)

> Cross-screen display consistency, user-facing action promises vs backend triggers, reveal-before-edit flows, and terminology stability.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_transfer` (`t_warm_transfer.sqlite`, engine `705b3db`, consolidation order `Q -> P -> V -> F`). Contains identical claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C4:v1 — [practice | candidate | agent_report]

- **Statement:** When an entity's displayed classification (e.g., single category vs Mixed/Unsorted on split records) is derived from parent and child rows, compute it through one shared domain function backed by the same aggregation logic used for analytics, and reuse it across list, detail, and export views. Avoid ad-hoc per-screen DAO/SQL shortcuts (such as checking whether any child has a category), which silently diverge from analytics and produce conflicting labels across screens.
- **Applies if:** `derived-classification`, `cross-screen-consistency`, `analytics-alignment`, `split-records`
- **Excludes (not applicable if):** `stored-scalar-field`, `independent-view-semantics`
- **Premise:** Multiple views (list, detail, export) and analytics must agree on the effective classification derived from hierarchical or split records.
- **Alternatives:** Materialize the derived classification on write via a single domain reducer if list-query latency makes on-read aggregation prohibitively expensive.
- **Provenance & Caveats:** Retrospective git ledger Q-E5 (commit 45b164d3). A list-screen DAO shortcut (splitSortedIds) labeled any categorized split as Mixed while the detail screen showed Unsorted; centralizing effectiveCategoryOf on top of StatisticsAggregation.buildCategoryFragments aligned Home, Details, and CSV export. Note: no automated tests for effectiveCategoryOf appeared in the extracted diffs.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:split-parent-category-semantics`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C5:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** In hierarchical or split-allocation editors where a parent classification serves as the fallback for unallocated remainders or untyped child items, do not auto-clear and hide the parent field as soon as a child diverges. Keep it visible with an explicit remainder-role label (e.g., category of the rest) and hide it only when the total is fully allocated and every child item has an explicit classification, so users do not lose track of where unallocated amounts count.
- **Applies if:** `split-allocation`, `fallback-classification`, `form-visibility`, `ux-clarity`
- **Excludes (not applicable if):** `mandatory-full-allocation`, `separate-remainder-entity`
- **Premise:** A parent entity's classification doubles as the fallback bucket for unallocated remainders or untyped children in partial splits.
- **Alternatives:** Model the unallocated remainder as an explicit child line item with its own classification field instead of overloading the parent field.
- **Provenance & Caveats:** Retrospective git ledger Q-E5 (commits 1ba15b34, 9dc00937). Clearing and hiding the parent category on split divergence caused closed-test users to lose track of where unallocated money counted, prompting a reversal to retain and relabel the field. Recorded as hypothesis because this comes from one app's closed test without automated UI tests, and overloading parent categoryId for multiple roles may have contributed to the confusion.
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=Q`, `episode_source=retro:Q:split-parent-category-semantics`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)

## C13:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** When sensitive fields (such as full login URLs) are intentionally omitted from list summaries, return them inside the explicit reveal response and gate inline editing behind reveal (closed -> revealed -> inline edit) rather than using write-only edit forms with 'leave blank to keep existing' sentinel flags (e.g., preserveUrl). This enables clean read-modify-write editing without leaking sensitive fields into list metadata and lets derived summary metadata (like hostname/domain) be computed directly from the canonical field instead of maintained in a duplicate manual input.
- **Applies if:** `secret-manager`, `reveal-before-edit`, `sensitive-fields`, `derived-metadata`, `inline-edit`
- **Excludes (not applicable if):** `non-sensitive-list-fields`, `non-http-bare-host`
- **Premise:** List summaries intentionally withhold sensitive fields that users still need to edit, and summary metadata (such as autofill domain) can be derived from the canonical sensitive field.
- **Alternatives:** Keep an optional explicit host/target override field if the product must support non-HTTP secrets (e.g., SSH or database hosts) that lack a URL scheme.
- **Provenance & Caveats:** Retrospective git ledger P-E5 (commits d34e19bd baseline, 3235fdf4, 3f536dcb; note d34e19bd is shared with P-E1). Returning url on POST /secrets/:id/reveal and moving extension and web cards to closed -> revealed -> inline edit removed separate Domain inputs and client-side preserveUrl flags. Recorded as hypothesis because this reflects product/UX convergence across two clients of one secret manager, core vault.ts/SecretForm.tsx hunks were truncated in 3235fdf4, and non-HTTP bare-domain secrets (hydrated as https://) remain an unverified edge case.
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=P`, `episode_source=retro:P:secret-url-domain-and-reveal-edit`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)

## C19:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** In authorable dialogue or workflow systems where user-facing copy is freely editable independently of structured outcome codes that execute compliance side effects (e.g., DNC opt-out), bind runtime side effects strictly to structured outcome codes across every outbound channel (preventing copy edits from breaking compliance or cascade retries on other channels), and pair that with a static authoring linter reading the same single-sourced configured code list to warn when copy promises an action on a non-triggering outcome.
- **Applies if:** `authoring-contracts`, `compliance-opt-out`, `structured-outcomes`, `static-linter`, `multi-channel`
- **Excludes (not applicable if):** `first-class-action-toggle`, `hardcoded-copy`
- **Premise:** User-facing copy is edited by authors separately from string outcome labels that drive compliance or workflow side effects across one or more channels.
- **Alternatives:** Model mandatory side effects (like DNC opt-out) as a first-class boolean/action schema field with a dedicated authoring UI toggle rather than a string convention over outcome labels.
- **Provenance & Caveats:** Retrospective git ledger V-E7 (single Family V incident across voice_bot_demo 9a8fb5ac, f6ddfd09 and voice_bot_core eedf1949; coordinated halves of one fix, not independent confirmations). A live bot promised list removal without setting opted_out_at. Recorded as hypothesis because generalizing regex-based promise linting has real limits: eedf1949's _REMOVAL_PROMISE_RE only matches Russian phrasing (silently missing other languages), fallback DNC_END_REASONS tuples remain duplicated if hosts forget settings, adapter hunks were truncated in 9a8fb5ac, and cross-host adoption was not inspected.
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=V`, `episode_source=retro:V:dnc-promise-end-reason-lint`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)
