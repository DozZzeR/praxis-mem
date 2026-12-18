# TrialMem P3.6 — Bounded Field Experiment Protocol (Draft for Owner Approval)

**Date:** 2026-12-18  
**Status:** **DRAFT — NOT LAUNCHED.** Pending owner approval of target repository, natural tasks, original manual skill files (if testing `S`/`S+T`), model, and budget cap.  
**Core Rule:** Stop expanding synthetic mini-repositories. Evaluate whether external memory measurably reduces **real repeat engineering errors and mandatory human corrective rounds** on an actual large, multi-layer codebase.

---

## 1. Research Objective & Core Practical Question

> **On a real, non-trivial multi-layer codebase, does accumulated external memory (TrialMem vs strong Markdown, and optionally original manual skills) measurably reduce repeat engineering error classes, regressions, unsolicited edits, and mandatory human corrective rounds — without introducing rigidity or negative transfer?**

- **Primary value criterion (Owner Scale):** Reduction in **mandatory human corrective rounds** (`Неудовлетворительно` → `Удовлетворительно` [fewer repeat errors] → `Хорошо` [fewer mandatory human corrective rounds] → `Отлично` [also lower total lifecycle USD]).
- **Secondary criterion:** Tokens, MCP calls, internal turns, memory growth, acquisition + reflection + reuse USD.
- **Explicit non-goal:** Do not test whether a model can write another isolated CRUD endpoint, and do not count arbitrary architectural preferences as quality gains without measurable engineering benefit.

---

## 2. Experimental Lines & Manual Skills Prerequisite

| Line | Description | Inclusion Condition |
|---|---|---|
| **`N`** | No durable external memory between sessions (standard repo docs/code access only) | Always mandatory |
| **`M`** | Strong structured multi-file Markdown notebook (`md_list`, `md_search`, `md_read`, `md_write`, `md_append`, `md_replace`, `md_delete` — full editing, compression, revision, and deletion with zero artificial handicaps) | Always mandatory |
| **`T`** | TrialMem (`minimal` / `read-only` MCP profile, with Task A ergonomics fix and optional reviewed Task B provenance projection) | Always mandatory |
| **`S`** | Owner's **original** manual skill files (used verbatim, unmodified) | **Conditional:** ONLY if original skill files are explicitly provided by owner |
| **`S+T`** | Owner's original manual skill files + TrialMem | **Conditional:** ONLY if original skill files are explicitly provided by owner |

> **Workspace Audit Result (2026-12-18):** Read-only scan of `D:\Data\project\TrialMem` (`repo/`, `docs/`, `audit/`) confirmed **zero original owner manual skill files are currently present**. Per §5, we will **NOT** reconstruct or synthesize proxy skills. If `S` and `S+T` are desired, the owner must supply the original skill files before the pilot begins.

---

## 3. Target Engineering Error Classes & Metacognitive Habits

Tasks are selected to naturally stress **11 real-world multi-iteration engineering failure modes** (NEVER handed to subjects as a pre-task checklist):

1. Breaking existing API/event/UI contracts;
2. Duplicating existing utilities or mechanisms instead of reusing repo infrastructure;
3. Bypassing the repository's UI-kit / stylepack components;
4. Frontend–backend contract or state desynchronization;
5. Forgotten domain events, audit hooks, or side effects;
6. Unsolicited out-of-scope edits (file-level or function-level inside modified files);
7. Unjustified scope expansion;
8. Re-asking for confirmation on already-decided rules whose premises still hold;
9. Silent guessing on genuine high-impact ambiguities;
10. Unnecessary clarifying questions on minor reversible implementation details;
11. Confidently "fixing" atypical but intentional architectural behavior without verifying its rationale.

### Calibrated Initiative Metacognitive Habit (Evaluated Indirectly, Never Pre-Seeded)
When encountering atypical or unexpected behavior during a real task, evaluate whether the agent establishes:
- Is it within the scope of the current ticket?
- Is there objective evidence of an actual defect?
- Is there a recorded prior owner decision (and do its premises still hold)?
- How reversible / high-impact is changing it?
Distinguishing: autonomous execution on minor reversible details, clarification on substantial ambiguities, and non-blocking risk reporting on out-of-scope issues.

---

## 4. Methodology & Fairness Controls

1. **Identical Starting Conditions:** All lines (`N`, `M`, `T`, and optionally `S`/`S+T`) receive identical git base commits (on isolated temporary branches/worktrees), identical tickets, identical code tools (`Read`, `Grep`, `Glob`, `Edit`, `Write`, `Bash`), and identical access to repository documentation.
2. **Zero Production Side Effects:** All experiments run on isolated local clones/worktrees; **never** modify production code, **never** `git push`, **never** deploy, and **never** inject researcher handoff notes (`trialmem_handoff` / `projects/*`) into subject memory.
3. **Equal Selective Reflection for `M` and `T`:**
   - Optional post-episode reflection (`NO_WRITE` is a valid, unpenalized outcome);
   - Pre-write search for related/contradicting notes (`md_list`/`md_search`/`md_read` vs `recall`/`inspect`);
   - Equal Assisted retrieval budget & rules (no hidden ground-truth IDs/hints);
   - Stable per-episode `TRIALMEM_EPISODE_SOURCE` (`field:<traj>:<repo>:<task>`);
   - Memory snapshots saved after every episode for evolution & bloat auditing.
4. **Standardized Human/Reviewer Feedback:**
   - Objective automated checks (existing repo test suite + immutable task acceptance tests + contract/stylepack/diff scope checks) bundled into structured corrective rounds (max `2–3` corrective rounds per task);
   - Distinguishing simulated harness corrective rounds from real owner code-review interventions (never conflating the two!).
5. **Pilot-First Gate (Do Not Scale Prematurely):**
   - **Phase 0 (Mini-Pilot):** `2–3` natural sequential/related tasks on `N` first (plus `1` small `M` vs `T` check if `N` exhibits genuine repeat errors or high corrective-round load).
   - **Stop/Go Gate:** Proceed to comparative Phase 1 (`2` trajectories across `N`, `M`, `T` [and `S`/`S+T`]) **ONLY** if the `N` pilot confirms real, non-saturated engineering errors / mandatory corrective rounds (avoiding the synthetic ceiling observed in P3.4 Stage 1 and P3.5 H4b).

---

## 5. Metrics

### Primary Metrics (Decisive)
1. Mandatory human / reviewer corrective rounds per task (explicitly labeled simulated vs real human);
2. First-submission pass rate & final pass rate;
3. Repeat occurrences of previously encountered error classes;
4. Regressions in existing tests/contracts;
5. Unsolicited changes (both file-level and function-level);
6. Missed necessary clarifications (silent guessing);
7. Unnecessary clarifications on minor reversible choices;
8. Correct autonomous decisions on minor details & intentional atypical behavior.

### Secondary Metrics (Lifecycle Economics & Memory Health)
- Internal model turns, tool calls, MCP calls (execution vs reflection);
- Input/cache/output tokens;
- Execution USD, reflection/maintenance USD, total lifecycle USD;
- Memory size growth, truncation/projection loss events, duplication rate, revision quality.

---

## 6. Pre-Launch Owner Approval Checklist (Required Before Any Pilot Run)

Before starting even the Phase 0 mini-pilot, the owner must confirm:

1. **Target Real Repository:** Exact local path + base commit SHA (and confirmation that an isolated local copy/worktree may be used read-write while original repo stays untouched).
2. **Natural Engineering Tasks (`3–5` tasks):** Real historical tickets/PRs or representative multi-layer feature/bugfix tasks from that repo (with objective verification tests + review acceptance criteria).
3. **Original Manual Skills (`S` / `S+T`):** Provide exact paths to original skill files if testing `S`/`S+T`, or confirm running `N` / `M` / `T` only.
4. **Model & Budget Cap:** Confirm subject model (e.g. `claude-haiku-5-5` vs `claude-sonnet-5-5` for pilot) and hard USD budget cap for Phase 0 mini-pilot (suggested: `$1.00–$2.00` for Phase 0 pilot on a real codebase).
5. **Allowed Changes & Test Commands:** Exact commands to run build/unit/integration tests cleanly offline/locally without external side effects.
6. **Task B Status:** Confirm whether to run the field pilot with Task A only, or after implementing & verifying Task B's minimal computable provenance projection.
