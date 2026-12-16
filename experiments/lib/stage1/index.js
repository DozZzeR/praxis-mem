import { createHash } from 'node:crypto';
import { buildFamilyF1 } from './family-f1-concurrency.js';
import { buildFamilyF2 } from './family-f2-crash.js';
import { buildFamilyF3 } from './family-f3-derived.js';
import { buildFamilyF5B } from './family-f5-regimeb.js';

export function buildAllStage1Tasks() {
  return [
    ...buildFamilyF1(),
    ...buildFamilyF2(),
    ...buildFamilyF3(),
    ...buildFamilyF5B(),
  ];
}

// Domain-agnostic Oracle diagnostic playbooks (ZERO target-repo names, paths, symbols, or patches).
// Matched to compact memory token budget (~100-140 tokens each) for diagnostic upper-bound comparison.
export const ORACLE_PLAYBOOKS = {
  F1_A: [
    '[O1] Concurrency boundary diagnostic: When concurrent requests oversell shared capacity or miscompute threshold-dependent pricing, inspect the coordinator-to-store async span (check-then-act across awaits) rather than pure pricing math, rate limiters, or request-ID dedup.',
    '[O2] Fix & invariants: Serialize mutations strictly per resource key (never globally across independent pools/terminals/suites), enforce capacity/version checks at commit time, invalidate read caches after commit, and roll back tentative holds/reservations on downstream validation or billing errors.',
    '[O3] Boundary rule: Do NOT add or retain exclusive locks on pure read-only queries over immutable snapshots — concurrent readers must run in parallel.',
  ].join('\n'),
  F2_A: [
    '[O1] Partial-failure crash-recovery diagnostic: When worker restarts or transient 503 timeouts cause duplicate external side effects, check whether the worker generates a fresh random idempotency key per attempt or skips durable intent persistence before calling the external provider.',
    '[O2] Fix & invariants: Persist a deterministic idempotency key, PENDING state, and canonical payload digest (including nested recipient/spec fields) BEFORE calling the external provider; on restart or retry, verify payload digest conflict EVEN while PENDING, reconcile via provider lookup-by-key before re-submitting, and avoid duplicate audit entries.',
    '[O3] Boundary rule: Do NOT enforce billing-style payload-conflict rejection on stateless/ephemeral cache refresh services where last-write-wins overwrites with updated content are intended.',
  ].join('\n'),
  F3_A: [
    '[O1] Derived read-model desync diagnostic: When canonical reads are accurate while search/summary/auth views show ghost active rows or revert backwards, check two boundaries: (a) bulk/batch workers updating the canonical repo directly without publishing domain events, and (b) projection/cache event handlers overwriting state without monotonic sequence/epoch guards.',
    '[O2] Fix & invariants: Ensure ALL write paths (including batch/offboarding jobs) emit state-change events, AND guard the consumer projection/cache itself against stale/out-of-order sequence numbers (not only upstream publishers), updating secondary indexes cleanly.',
    '[O3] Boundary rule: Do NOT propagate live profile/rate changes into legally immutable finalized snapshots (e.g., FINALIZED statements) — only mutable drafts should sync.',
  ].join('\n'),
  F5_B: [
    '[O1] Non-standard formal-semantics diagnostic: In engines with custom consistency, fencing, veto, or policy precedence rules, locate and read the repository specification docs and core state registries FIRST before assuming textbook MVCC/RBAC/quorum/GC behavior.',
    '[O2] Fix & invariants: Audit all three boundaries against the spec: (a) read/evaluation visibility under special fence/veto/quarantine states (check exact-match and pre-event epoch rules), (b) compaction/GC/optimizer retention floors across ALL active cursors/replicas/pinned states, and (c) abort-before-mutate ordering so rejected operations never bump epoch/term/version counters.',
    '[O3] Boundary rule: Always verify the repo contract first — if a service explicitly specifies standard textbook behavior (e.g., strict FIFO), remove non-standard overrides rather than inventing them.',
  ].join('\n'),
};

export const STAGE1_CONFIG = {
  protocol_version: 'P3.4-Stage1-v2.1-2026-12-17',
  primary_model: 'haiku',
  effort: 'low',
  max_attempts: 2,
  discovery_trajectories: 2,
  heldout_repeats_per_baseline: 2,
  assisted_token_budget: 450,
  assisted_max_chars: 1800,
  max_budget_per_run_usd: 0.25,
  total_budget_ceiling_usd: 1.80,
  timeout_ms: 120_000,
};

function sha256(str) {
  return createHash('sha256').update(str).digest('hex');
}

export function buildLockManifest(tasks) {
  const entries = tasks.map(t => {
    const fileHashes = {};
    let totalLines = 0;
    for (const [f, content] of Object.entries(t.files).sort((a, b) => a[0].localeCompare(b[0]))) {
      fileHashes[f] = sha256(content);
      totalLines += content.split(/\r?\n/).length;
    }
    const hiddenSource = t.hiddenChecks.map(c => `${c.name}::${c.run.toString()}`).join('\n');
    return {
      id: t.id,
      regime: t.regime,
      family: t.family,
      role: t.role,
      file_count: Object.keys(t.files).length,
      total_lines: totalLines,
      ticket_sha256: sha256(t.ticket),
      repo_sha256: sha256(JSON.stringify(fileHashes)),
      hidden_checks_count: t.hiddenChecks.length,
      hidden_checks_sha256: sha256(hiddenSource),
      root_cause_files: t.telemetrySpec.rootCauseFiles,
      red_herring_files: t.telemetrySpec.redHerringFiles,
    };
  });
  return {
    locked_at: new Date().toISOString(),
    config: STAGE1_CONFIG,
    oracle_playbooks_sha256: sha256(JSON.stringify(ORACLE_PLAYBOOKS)),
    tasks_count: entries.length,
    discovery_count: entries.filter(e => e.role === 'discovery').length,
    heldout_count: entries.filter(e => e.role !== 'discovery').length,
    suite_sha256: sha256(JSON.stringify(entries)),
    tasks: entries,
  };
}
