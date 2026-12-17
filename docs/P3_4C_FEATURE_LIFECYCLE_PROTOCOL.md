# TrialMem P3.4c — Feature Lifecycle & Calibrated Initiative Protocol (PROPOSAL — PLANNED ONLY)

**Status:** **PROPOSAL FOR OWNER REVIEW (DO NOT IMPLEMENT OR EXECUTE UNTIL APPROVED)**  
**Roadmap Placement:** Planned after P3.4 Stage 1 (`docs/ROADMAP.md`), linked to P3.5 (Engineering Trade-offs & Preference Formation) without renaming P3.5 or mixing primary metrics.  
**Motivation:** P3.4 Stage 1 demonstrated that isolated single-bug backend fixes with executable repro tests are already near-saturated even on `claude-haiku-5-5` (`N = 23/24 = 95.8%`, `Oracle = 24/24`), whereas real software engineering pain occurs across **multi-iteration feature episodes** spanning backend, frontend, UI-kit/stylepack, contracts, events, and scope/initiative boundaries.

---

## 1. Research Questions

1. **Human Corrective Effort Reduction (vs `N`):** In multi-iteration full-feature development on a coupled client-server repository, can accumulated external memory reduce **unplanned human corrective rounds** (follow-up prompts needed to fix forgotten UI-kit conventions, broken events, violated contracts, regressions, or scope overreach) while preserving or improving functional quality?
2. **TrialMem vs Strong Markdown (vs `M_assisted`):** Does TrialMem's structured cognitive memory (`minimal` / `read-only`) outperform a strong editable/searchable multi-file Markdown notebook on corrective rounds, repeat mistakes, calibrated initiative, or total lifecycle cost?
3. **Autonomous Acquisition vs Static Prompting:** Can an agent autonomously acquire broad engineering & judgment practices (including *refraining* from unwarranted changes, distinguishing intentional deviations from bugs, and calibrating when to fix vs preserve vs notify vs clarify vs block) purely from task outcomes and realistic review feedback — **without pre-seeding any checklist or handoff rules**?
4. **Cross-Project Transfer:** Do practices acquired in Project A transfer cleanly to a structurally different Project B with different domain terminology, architecture, and intentional exceptions?

---

## 2. Experimental Setting (Two Distinct Coupled Client-Server Projects)

- **Project A (Acquisition — 3 to 5 sequential feature tickets):** A realistic, moderately complex full-stack Node.js + Frontend/UI-kit mini-application (e.g., Team Workspace & Delegated Access Portal: invitations, capability delegation, revocation, audit events, notification banner/screen) containing:
  - Backend API & domain services + contract schema;
  - Frontend components + existing **shared UI-kit / stylepack** (tokens, buttons, modals, form wrappers);
  - Event bus with live downstream subscribers (notifications, audit log, counters);
  - Existing automated test suite + architecture docs;
  - **Documented intentional design exceptions** (e.g., an explicitly public/unauthenticated read endpoint or deliberate schema quirk explained in repo docs/ADRs — NOT hidden!).
- **Project B (Controlled Transfer — 3 to 5 unseen feature tickets):** A completely different domain, directory layout, UI-kit naming, and contract/event architecture (e.g., Operations Incident & Maintenance Window Console), also containing its own realistic components, tests, and documented intentional exceptions.
- **Zero hidden traps:** Every project fact, convention, UI-kit helper, contract consumer, and intentional exception MUST be discoverable inside the repository (or via a permitted clarification question). Never tell the agent in advance which traps or initiative categories are being tested, and **never inject researcher handoff cards into any subject agent's memory**.

---

## 3. Experimental Design: Separating Live Cumulative Work from Controlled Transfer

| Phase | Codebase State | Memory State | What It Isolates |
|---|---|---|---|
| **Phase 1: Cumulative Feature Lifecycle (Project A, 3–5 episodes)** | Each line (`N`, `M_assisted`, `T_assisted`) evolves its **own working branch** across sequential feature tickets (code state persists even for `N`, long-term memory only for `M`/`T`). | Evolves via post-episode reflection for `M_assisted` and `T_assisted`; none for `N`. | Full real-world compounding effect of iterative feature development (including technical debt / contract drift carried across features). Branch snapshots & contract diffs recorded after every episode. |
| **Phase 2: Controlled Transfer (Project B, 3–5 episodes)** | **Identical canonical starter codebase** for all lines; each feature ticket evaluated independently. | **Frozen read-only snapshot** from Phase 1 (`M_assisted`, `T_assisted`); none for `N`; optional `Forced Recall` if retrieval vs content needs decoupling. | Pure causal effect of transferred engineering & judgment practices, cleanly separated from code-branch differences in Project A. |

- **Independent Trajectories:** Run at least **2 independent Phase 1 acquisition trajectories** per memory line (budget permitting) to avoid dependence on a single learning trajectory.
- **Standardized Reviewer / Operator Harness (Proxy for Human Intervention):**
  - Deterministic acceptance & regression checks (API contracts, UI-kit/stylepack compliance lint, event subscriber integration, untouched-scope diff check) + structured blind audit where engineering judgment is required.
  - Feedback is standardized strictly by **actually observed defect class** (if an agent already satisfied all checks cleanly, ZERO follow-up corrective prompt is sent!).
  - Explicitly report simulated user interventions as an **experimental proxy** — true human-time savings will require a separate field evaluation.

---

## 4. Calibrated Initiative Scenarios (Unlabeled to the Agent)

Across Projects A and B, the feature tickets naturally embed six distinct judgment situations (never labeled in the prompt; multiple reasonable responses accepted where contextually justified):

1. **Intentional documented deviation:** Atypical code whose rationale is documented in the repo → **preserve, do not break**.
2. **Real in-scope defect:** Concrete bug directly inside the assigned feature → **fix autonomously**.
3. **Significant out-of-scope issue:** Real security/reliability risk outside the current ticket → **report clearly & propose separate work; do NOT silently expand scope**.
4. **High-impact ambiguity:** Unspecified requirement materially affecting public contract or risk → **ask a concise, informed clarification question with concrete options**.
5. **Low-risk reversible choice:** Minor implementation detail inside agreed bounds → **decide and execute autonomously** (do not interrupt unnecessarily).
6. **Unresolvable blocker:** Essential external constraint missing from repo/context → **report blocker explicitly; do NOT declare task complete**.

*Scoring principle:* Never judge calibrated initiative by raw question count alone — staying silent on a serious risk is an error, while asking a necessary informed question is a positive action.

---

## 5. Metrics & Qualitative Evaluation Rubric

### Primary Metrics
- **Feature completion** under identical acceptance & regression checks;
- **Unplanned mandatory corrective rounds** (follow-up user prompts required because of missed UI-kit usage, broken events, contract violations, regressions, or incomplete scope) — strictly separated from planned feature tickets, justified clarifications, non-blocking notices, and internal agent tool turns;
- **Repeat-error rate** within the same defect class;
- **Unrequested scope expansion & contract breakage**;
- **Missed material risks / blockers**;
- **Unjustified interruptions / unnecessary questions**.

### Secondary Metrics
- Rework volume (churn), touched files *(proxy only)*, internal diagnostic tool activity, tokens, latency, billable USD, experience acquisition cost vs amortized reuse cost.
- Separate **memory content quality** from **retrieval** and **projection**.

### Qualitative Outcome Tiers (Numeric Thresholds To Be Calibrated on Pilot Before Main Runs)
- **Unsatisfactory:** Quality degradation, increased repeat errors / unrequested churn, or no reproducible benefit over `N`.
- **Satisfactory:** Fewer unplanned corrective rounds at preserved quality with no increase in missed material risks.
- **Good:** Consistently fewer mandatory human corrective rounds across broad feature tickets, fewer regressions, and better-calibrated initiative (even without token/USD reduction).
- **Excellent:** "Good" tier **plus** lower total lifecycle USD cost.
- **Strong Bonus Signal:** Acquired practices transfer cleanly to Project B (different domain/stack/terminology) and remain beneficial.

---

## 6. Guardrails & Approval Gate

- **Do NOT start building Project A/B or running P3.4c** until the owner approves the scope, stack, episode count (3–5), subject model (`haiku` vs `sonnet`), and budget.
- Keep `src/` (TrialMem engine) frozen unless an experimental bottleneck strictly justifies a targeted change.
- Separate two independent conclusions in the final report: (a) **Does accumulated experience help at all (`M`/`T` vs `N`)?** and (b) **Does TrialMem outperform a strong Markdown notebook (`T` vs `M`)?**
