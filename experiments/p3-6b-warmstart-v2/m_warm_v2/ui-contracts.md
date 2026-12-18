# UI & Authoring Contracts (`ui-contracts`)

> Cross-screen display consistency, user-facing action promises vs backend triggers, reveal-before-edit flows, and terminology stability.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_v2` (`t_warm_v2.sqlite`, engine `7572813`, consolidation order `Q -> P -> V -> F`). Contains identical atomic claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C7:v1 — [practice | candidate | agent_report]

- **Statement:** Avoid duplicating derived classification logic across ad-hoc DAO queries, screens, and exports; independent heuristics drift (e.g., list showing Mixed while details show Unsorted). Route every view and export through a single domain resolver backed by the same aggregation function used by analytics.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when a derived entity classification or summary label is shown across list, detail, and export views alongside analytics
- **Provenance & Caveats:** Observed in dev.keslorod.quickexpense commit 45b164d3: Home labeled any categorized split Mixed via ExpenseDao.splitSortedIds() while TransactionDetailsScreen showed Unsorted. Fixed by deleting splitSortedIds() and routing Home, Details, and ExportWorker through CategoryDisplay.effectiveCategoryOf backed by StatisticsAggregation.buildCategoryFragments.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:split-parent-category-semantics`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C8:v1 — [heuristic | candidate | agent_report]

- **Statement:** In split/hierarchical editors where a parent classification serves as fallback for unallocated remainders or untyped children, do not clear or hide the parent field as soon as one child diverges—users lose track of where the remainder counts. Keep it visible with an explicit remainder label until allocation is complete and all children are classified.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when a parent record's classification acts as fallback/inheritance for unallocated remainders or untyped child items in a split editor
- **Alternatives:** Separate whole-entity classification from remainder fallback into an explicit remainder/unallocated row instead of overloading one parent field.
- **Provenance & Caveats:** Observed in dev.keslorod.quickexpense (1ba15b34 -> reversed in 9dc00937 after closed testing): clearing and hiding the parent category picker on split divergence caused testers to lose track of unallocated amounts. Fixed in QuickAddScreen and SplitItemRow.UnallocatedRow by retaining the field as 'Category of the rest' until splitRestCents <= 0 and all top-level splits have categories.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:split-parent-category-semantics`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C18:v1 — [heuristic | candidate | agent_report]

- **Statement:** When sensitive fields (e.g., full login URLs) are excluded from list summaries, return them inside the explicit reveal payload and gate inline editing behind reveal rather than offering write-only 'leave blank to preserve' inputs backed by client sentinel flags (e.g., preserveUrl); this eliminates sentinel workarounds and drift with derived fields.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when an entity contains sensitive fields excluded from list summaries that users must still view and edit
- **Alternatives:** Retain an optional explicit host/domain field alongside URL when non-HTTP credentials (e.g., SSH or database hosts) are a primary use case.
- **Provenance & Caveats:** Observed in passw_share/repo (d34e19bd -> 3235fdf4 -> 3f536dcb, EditSecretForm.tsx, VaultPopup.tsx, SecretList.tsx): returning url on POST /secrets/:id/reveal enabled a unified closed -> secret -> details -> inline edit flow across extension and web, removing the separate Domain field, preserveUrl sentinel, and unrevealed edit buttons. Caveat: deriving domain solely from HTTP URLs required https:// hydration for legacy domain-only entries and may have edge cases for non-HTTP credentials.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=P`, `episode_source=retro:P:secret-url-domain-and-reveal-edit`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C19:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** When user-facing labels and client route prefixes intentionally differ from legacy internal symbol names or design mockups (especially with scoped exceptions such as personal vs shared containers), multi-client UIs repeatedly oscillate across sessions. Centralize canonical labels and route prefixes in a shared module backed by a tracked glossary or lint check.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when user-facing domain terms or route prefixes intentionally differ from legacy internal symbol names or have scoped exceptions across multiple clients
- **Provenance & Caveats:** Observed in passw_share/repo across four flips in 36 hours (b18e628c -> c33e88ad -> 934a98f3 -> 5e6f61a8 -> 28f15f8b, culminating in a 31-file revert back to 'Project' /projects/:id with only personal 'My Vault' at /vault), while internal symbols still used Vault*. Hypothesis because docs/screens was untracked and 28f15f8b was penultimate before HEAD with no post-fix stability window observed.
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=P`, `episode_source=retro:P:project-vs-vault-terminology-oscillation`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)

## C28:v1 — [practice | candidate | agent_report]

- **Statement:** Bind compliance and backend side effects (e.g., DNC opt-out) to structured outcome codes or explicit action flags across every outreach channel rather than parsing reply text, and pair them with an authoring-time linter reading the same single-sourced config to catch copy promising unexecuted actions—accounting for all supported locales if using text patterns.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when user-facing copy in a dialogue or workflow authoring system is editable independently of structured outcome codes that trigger backend side effects (e.g., opt-out, cancellation, escalation)
- **Alternatives:** Make opt-out or side-effect execution a first-class boolean/action field with a dedicated authoring UI toggle rather than an implicit convention over string outcome slugs.
- **Provenance & Caveats:** Observed in Family V (single coordinated fix across voice_bot_demo 9a8fb5ac/f6ddfd09 and voice_bot_core eedf1949): a live scenario promised list removal on a non-DNC ending without setting opted_out_at; fixed by binding Telegram/WhatsApp opt-out to settings.DNC_END_REASONS and adding Studio WARNING lint removal_promised_but_not_honoured reading the same setting. Caveat: _REMOVAL_PROMISE_RE was Russian-only (misses added locales) and fallback tuples remained duplicated.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:dnc-promise-end-reason-lint`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)
