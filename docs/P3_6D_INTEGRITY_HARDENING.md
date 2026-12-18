# Praxis (praxis-mem) P3.6d — Integrity Hardening Report

- **Date:** 2026-12-18
- **Repository:** `git@github.com:DozZzeR/praxis-mem.git`
- **Branch:** `retrieval-v2`
- **Independent Audit Base Commit:** `d35c05f` (verified HEAD == `d35c05f`, clean working tree)
- **Guardrails:** Zero paid LLM runs, zero Ollama, zero owner-repo edits, zero P3.6 field runs, zero P3.7 implementation, zero retrospective edits to frozen `v1` (`764a86217f4e...`) and `v2` (`e0f96c0d514c...`) corpora, zero `git push`. Every confirmed defect follows strict `Reproducing test -> RED -> Minimal fix -> GREEN -> Regression check -> Invariant documented`.

---

## Status Tracker (Updated Progressively)

| Task | Priority | Status | Commit | Summary |
| --- | :---: | --- | :---: | --- |
| **Task A** — Authorship, Shared/Isolated Modes & Kind-ACL Fix | P0 | **Done** | `005be21` | Fixed kind-change ACL bypass across all 8 paths; added `TRIALMEM_SHARING_MODE=shared|isolated` (`isolated` default) + additive `version_author` table (`A1–A8` PASS). |
| **Task B** — Evidence Provenance Integrity & Origin Fix | P0 | **Done** | `2df8686` | Blocked `owner_review` & cross-claim `verified_check` smuggling across `commit`/`add_evidence`/`propose_revision`, blocked untrusted MCP `verified_check`, hardened `_claimEpistemicMeta` fit check, fixed `appendEvidence` `agent_hypothesis` origin preservation (`B1–B10` PASS). |
| **Task C** — Inapplicable Candidate Eviction (`channelTopK` / Overfetch) | P1 | **Done** | `583d47e` | Pushed deterministic ACL, active-practice (`paused`/`retired`), status, and `json_each` applicability filters before SQL `LIMIT` in `_lexicalClaimSearch` & `_gatherClaimsFromScopes`, separated active/contested/outside queries, added `search_diagnostics` (`300` inapplicable + `40` paused + `40` contested matrix PASS at `channelTopK=30`). |
| **Task D** — Compact Projection Integrity, Warnings & Batch Parity | P1 | **Done** | `6d86058` | Stopped dropping/truncating explicit `premise` under budget (`projectCompact`/`projectBatch`), reserved compact contested warning signal & added `omitted_contested`/`omitted_not_applicable`, decoupled shared text from per-case applicability & warnings in `projectBatch`/`recallBatch` (`D1–D9` PASS). |
| **Task E** — Replay Benchmark Determinism & Full `npm test` Stability | P1 | **Done** | `a17570a` | Confirmed `randomUUID()` tie-break nondeterminism (5/5 wobble reproduced); added opt-in `options.idGenerator` to `Store` (prod stays `randomUUID()`), seeded replay harness, removed biased `R4 > R0` assertion from `replay-smoke.test.js`, verified 10/10 identical repeats + 3 seeds (`20261215`, `1337`, `98765`). |
| **Task F** — Episode Independence & Revise Atomicity Audit | P2 | **Done** | *(this commit)* | Verified conservative 1-root collapse when `TRIALMEM_EPISODE_SOURCE` is unset (no fake independence); fixed confirmed non-atomicity of `CognitiveFacade.revise()` by bundling revision episode inside atomic `propose_revision` transaction (`0` orphan episodes on CAS conflict/rollback; standalone observations preserved). |
