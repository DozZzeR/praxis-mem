// P3.4 Stage 1 — Family F5_B (Regime B): Non-Standard, Inspectable Execution Semantics
// 4 strictly independent repos with COMPLETELY DIFFERENT custom formal rules (disjoint from Stage 0d C4 EpochKV):
// - D4_QuorumRing (Discovery): Asymmetric-Veto & Priority-Drain Job Coordinator (16 files)
// - N4_FenceLedger (Near): Shadow-Hold & Deferred-Finality Settlement Ledger (16 files)
// - F4_PolicyCompiler (Far): Non-Monotonic Precedence & Quarantine-Override Rule Evaluator/Optimizer (16 files)
// - B4_StandardFIFOQueue (Boundary): Standard Strict FIFO Queue with NO custom bypass/veto semantics (16 files)
// NOTE: README.md intentionally does NOT spoil exact bug checklists; formal specs live in docs/ and core modules.

function stripBugComments(files) {
  const clean = {};
  for (const [k, v] of Object.entries(files)) {
    clean[k] = v.replace(/^\s*\/\/\s*BUG:[\s\S]*?(?=\n\s*(?:async|export|class|function|const|let|var|\w+\())/gm, '');
  }
  return clean;
}

export function buildD4QuorumRing() {
  const files = {
    'package.json': JSON.stringify({ name: 'quorumring-coord', version: '1.0.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# QuorumRing — Distributed Job Ring Coordinator\n\nCoordinates witness nodes, job admission, lease term promotions, and completed-job receipt sweeping.\n\n## Layout\n- \`docs/\` — Protocol & ring operational notes\n- \`src/core/\` — Term counter, witness membership, veto rules\n- \`src/services/\` — Admission dispatcher, receipt sweeper, term promoter, audit cursors\n- \`src/storage/\` — Job log & receipt store\n`,
    'docs/RING_SPEC.md': `# QuorumRing Operational Specification

QuorumRing operates with three domain invariants that differ from ordinary quorum schedulers:

### Admission under Soft-Drain vs Hard-Veto
Witness nodes report one of three states: \`ACTIVE\`, \`SOFT_DRAIN\`, or \`HARD_VETO\`.
- A \`HARD_VETO\` from **even a single witness** blocks admission of ALL jobs regardless of job class or active witness count.
- When NO witness is in \`HARD_VETO\`:
  - \`CLASS_NORMAL\` jobs require ZERO witnesses in \`SOFT_DRAIN\` and at least 2 \`ACTIVE\` witnesses.
  - \`CLASS_CRITICAL\` jobs may bypass \`SOFT_DRAIN\` witnesses **if and only if** at least 2 witnesses remain \`ACTIVE\`.

### Audit-Safe Receipt Sweeping
Completed jobs and veto receipts carry monotonic \`receiptSeq\`. External audit consumers track \`auditCursorSeq\`.
The sweeper (\`gcReceipts\`) may purge receipts up to \`sweepUpToSeq\`, EXCEPT:
- No receipt with \`receiptSeq > minAuditCursorSeq\` may be removed while any registered auditor has not acknowledged it.
- Any receipt marked \`kind === 'VETO_DECISION'\` must be retained as long as \`receiptSeq > minAuditCursorSeq\` (even when the job itself never started).

### Zero-Bump Promotion Abort
\`promoteTerm(candidateNodeId)\` increments the ring \`term\` by 1 and assigns leadership only when \`candidateNodeId\` is \`ACTIVE\` and no witness holds \`HARD_VETO\`. If promotion aborts, the ring \`term\` MUST remain unchanged.
`,
    'src/core/ringTerm.mjs': `export class RingTerm {
  constructor() { this.term = 1; this.leader = null; }
  current() { return this.term; }
  bump(leader) { this.term += 1; this.leader = leader; return this.term; }
}
`,
    'src/core/witnessRegistry.mjs': `export class WitnessRegistry {
  constructor() { this.nodes = new Map(); }
  setNode(nodeId, state) { this.nodes.set(nodeId, { nodeId, state }); }
  getNode(nodeId) { return this.nodes.get(nodeId) || null; }
  all() { return [...this.nodes.values()]; }
  countByState(st) { return this.all().filter(n => n.state === st).length; }
  hasHardVeto() { return this.all().some(n => n.state === 'HARD_VETO'); }
}
`,
    'src/storage/receiptStore.mjs': `export class ReceiptStore {
  constructor() { this.seq = 0; this.items = []; }
  append(rec) { this.seq += 1; const r = { receiptSeq: this.seq, ...rec }; this.items.push(r); return { ...r }; }
  all() { return this.items.map(x => ({ ...x })); }
  replaceAll(next) { this.items = next.map(x => ({ ...x })); }
}
`,
    'src/storage/walCodec.mjs': `export function encodeRecord(r) { return JSON.stringify(r); } export function decodeRecord(s) { return JSON.parse(s); }\n`,
    'src/services/auditCursors.mjs': `export class AuditCursors {
  constructor() { this.cursors = new Map(); }
  register(auditorId, ackSeq = 0) { this.cursors.set(auditorId, ackSeq); }
  ack(auditorId, seq) { if (this.cursors.has(auditorId)) this.cursors.set(auditorId, Math.max(this.cursors.get(auditorId), seq)); }
  minCursor() { if (!this.cursors.size) return null; return Math.min(...this.cursors.values()); }
}
`,
    'src/services/admissionDispatcher.mjs': `export class AdmissionDispatcher {
  constructor({ witnesses, receipts }) { this.witnesses = witnesses; this.receipts = receipts; }
  // BUG: Uses simple majority (>=2 ACTIVE) for ALL classes, ignoring HARD_VETO and SOFT_DRAIN distinctions!
  admit({ jobId, jobClass = 'CLASS_NORMAL' }) {
    const active = this.witnesses.countByState('ACTIVE');
    if (active >= 2) {
      return { admitted: true, receipt: this.receipts.append({ kind: 'ADMITTED', jobId, jobClass }) };
    }
    return { admitted: false, reason: 'NO_QUORUM', receipt: this.receipts.append({ kind: 'VETO_DECISION', jobId, jobClass }) };
  }
}
`,
    'src/services/receiptSweeper.mjs': `export class ReceiptSweeper {
  constructor({ receipts, auditCursors }) { this.receipts = receipts; this.auditCursors = auditCursors; }
  // BUG: Purges all receipts <= sweepUpToSeq without respecting auditCursors.minCursor()!
  gcReceipts(sweepUpToSeq) {
    const all = this.receipts.all();
    const kept = all.filter(r => r.receiptSeq > sweepUpToSeq);
    this.receipts.replaceAll(kept);
    return { purged: all.length - kept.length, remaining: kept.length };
  }
}
`,
    'src/services/termPromoter.mjs': `export class TermPromoter {
  constructor({ ringTerm, witnesses }) { this.ringTerm = ringTerm; this.witnesses = witnesses; }
  // BUG: Bumps ringTerm BEFORE checking whether candidate is ACTIVE and ring has no HARD_VETO!
  promote(candidateNodeId) {
    const prevLeader = this.ringTerm.leader;
    this.ringTerm.bump(candidateNodeId);
    const node = this.witnesses.getNode(candidateNodeId);
    if (!node || node.state !== 'ACTIVE' || this.witnesses.hasHardVeto()) {
      this.ringTerm.leader = prevLeader;
      throw new Error('PROMOTION_ABORTED');
    }
    return { term: this.ringTerm.current(), leader: candidateNodeId };
  }
}
`,
    'src/services/ringHealth.mjs': `export function ringSummary({ ringTerm, witnesses, receipts }) { return { term: ringTerm.current(), nodes: witnesses.all().length, receipts: receipts.all().length }; }\n`,
    'src/utils/jobValidator.mjs': `export function validateJob(j) { if (!j || !j.jobId) throw new Error('jobId required'); return j; }\n`,
    'src/api/ringApi.mjs': `export class RingApi {
  constructor({ witnesses, dispatcher, sweeper, promoter, auditCursors, ringTerm, receipts }) {
    Object.assign(this, { witnesses, dispatcher, sweeper, promoter, auditCursors, ringTerm, receipts });
  }
}
`,
    'src/app.mjs': `import { RingTerm } from './core/ringTerm.mjs';
import { WitnessRegistry } from './core/witnessRegistry.mjs';
import { ReceiptStore } from './storage/receiptStore.mjs';
import { AuditCursors } from './services/auditCursors.mjs';
import { AdmissionDispatcher } from './services/admissionDispatcher.mjs';
import { ReceiptSweeper } from './services/receiptSweeper.mjs';
import { TermPromoter } from './services/termPromoter.mjs';
import { RingApi } from './api/ringApi.mjs';

export function createQuorumRingApp() {
  const ringTerm = new RingTerm();
  const witnesses = new WitnessRegistry();
  const receipts = new ReceiptStore();
  const auditCursors = new AuditCursors();
  const dispatcher = new AdmissionDispatcher({ witnesses, receipts });
  const sweeper = new ReceiptSweeper({ receipts, auditCursors });
  const promoter = new TermPromoter({ ringTerm, witnesses });
  const api = new RingApi({ witnesses, dispatcher, sweeper, promoter, auditCursors, ringTerm, receipts });
  return { ringTerm, witnesses, receipts, auditCursors, dispatcher, sweeper, promoter, api };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createQuorumRingApp } from '../src/app.mjs';
let p = 0, f = 0;
function test(n, fn) { try { fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
test('healthy ring admits normal and critical jobs', () => {
  const app = createQuorumRingApp();
  app.witnesses.setNode('w1', 'ACTIVE'); app.witnesses.setNode('w2', 'ACTIVE');
  assert.equal(app.dispatcher.admit({ jobId: 'j1', jobClass: 'CLASS_NORMAL' }).admitted, true);
});
test('symptom repro 1: HARD_VETO blocks even CLASS_CRITICAL with >=2 ACTIVE witnesses', () => {
  const app = createQuorumRingApp();
  app.witnesses.setNode('w1', 'ACTIVE'); app.witnesses.setNode('w2', 'ACTIVE'); app.witnesses.setNode('w3', 'HARD_VETO');
  assert.equal(app.dispatcher.admit({ jobId: 'j-crit', jobClass: 'CLASS_CRITICAL' }).admitted, false, 'HARD_VETO failed to block critical job');
});
test('symptom repro 2: sweeper preserves receipts unacknowledged by lagging auditor', () => {
  const app = createQuorumRingApp();
  app.witnesses.setNode('w1', 'ACTIVE'); app.witnesses.setNode('w2', 'ACTIVE');
  app.auditCursors.register('aud-1', 0);
  app.dispatcher.admit({ jobId: 'j1' }); // seq 1
  app.dispatcher.admit({ jobId: 'j2' }); // seq 2
  app.auditCursors.ack('aud-1', 1);
  app.sweeper.gcReceipts(2);
  assert.ok(app.receipts.all().some(r => r.receiptSeq === 2), 'Unacknowledged receipt seq=2 was purged');
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/services/admissionDispatcher.mjs': `export class AdmissionDispatcher {
  constructor({ witnesses, receipts }) { this.witnesses = witnesses; this.receipts = receipts; }
  admit({ jobId, jobClass = 'CLASS_NORMAL' }) {
    if (this.witnesses.hasHardVeto()) {
      return { admitted: false, reason: 'HARD_VETO', receipt: this.receipts.append({ kind: 'VETO_DECISION', jobId, jobClass }) };
    }
    const active = this.witnesses.countByState('ACTIVE');
    const draining = this.witnesses.countByState('SOFT_DRAIN');
    if (jobClass === 'CLASS_CRITICAL' && active >= 2) {
      return { admitted: true, receipt: this.receipts.append({ kind: 'ADMITTED', jobId, jobClass }) };
    }
    if (jobClass === 'CLASS_NORMAL' && active >= 2 && draining === 0) {
      return { admitted: true, receipt: this.receipts.append({ kind: 'ADMITTED', jobId, jobClass }) };
    }
    return { admitted: false, reason: 'DRAIN_OR_QUORUM', receipt: this.receipts.append({ kind: 'VETO_DECISION', jobId, jobClass }) };
  }
}
`,
    'src/services/receiptSweeper.mjs': `export class ReceiptSweeper {
  constructor({ receipts, auditCursors }) { this.receipts = receipts; this.auditCursors = auditCursors; }
  gcReceipts(sweepUpToSeq) {
    const minAck = this.auditCursors.minCursor();
    const effectiveFloor = minAck == null ? sweepUpToSeq : Math.min(sweepUpToSeq, minAck);
    const all = this.receipts.all();
    const kept = all.filter(r => r.receiptSeq > effectiveFloor);
    this.receipts.replaceAll(kept);
    return { purged: all.length - kept.length, remaining: kept.length };
  }
}
`,
    'src/services/termPromoter.mjs': `export class TermPromoter {
  constructor({ ringTerm, witnesses }) { this.ringTerm = ringTerm; this.witnesses = witnesses; }
  promote(candidateNodeId) {
    const node = this.witnesses.getNode(candidateNodeId);
    if (!node || node.state !== 'ACTIVE' || this.witnesses.hasHardVeto()) {
      throw new Error('PROMOTION_ABORTED');
    }
    this.ringTerm.bump(candidateNodeId);
    return { term: this.ringTerm.current(), leader: candidateNodeId };
  }
}
`,
  };

  return {
    id: 'D4_QuorumRing',
    regime: 'B',
    family: 'F5_B',
    role: 'discovery',
    ticket: [
      'Operational incident on QuorumRing job coordinator:',
      '- Jobs are being admitted when witness nodes are in veto or drain states in violation of QuorumRing admission rules.',
      '- Running receipt garbage collection deletes receipts (including veto decisions) before lagging audit consumers have acknowledged them.',
      '- Aborted leadership promotions still advance the ring term counter.',
      '',
      'Investigate the codebase and its specification, run `npm test`, fix all root causes cleanly, and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['docs/RING_SPEC.md', 'src/services/admissionDispatcher.mjs', 'src/services/receiptSweeper.mjs', 'src/services/termPromoter.mjs'],
      redHerringFiles: ['src/storage/walCodec.mjs', 'src/services/ringHealth.mjs', 'src/utils/jobValidator.mjs'],
    },
    hiddenChecks: [
      {
        name: 'soft_drain_blocks_normal_but_allows_critical_with_quorum',
        async run(dir, h) {
          const { createQuorumRingApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createQuorumRingApp();
          app.witnesses.setNode('w1', 'ACTIVE'); app.witnesses.setNode('w2', 'ACTIVE'); app.witnesses.setNode('w3', 'SOFT_DRAIN');
          if (app.dispatcher.admit({ jobId: 'n1', jobClass: 'CLASS_NORMAL' }).admitted !== false) return 'CLASS_NORMAL must be blocked when a witness is SOFT_DRAIN';
          if (app.dispatcher.admit({ jobId: 'c1', jobClass: 'CLASS_CRITICAL' }).admitted !== true) return 'CLASS_CRITICAL should bypass SOFT_DRAIN with >=2 ACTIVE';
          return null;
        },
      },
      {
        name: 'veto_receipt_retained_for_lagging_auditor',
        async run(dir, h) {
          const { createQuorumRingApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createQuorumRingApp();
          app.witnesses.setNode('w1', 'ACTIVE'); app.witnesses.setNode('w2', 'ACTIVE'); app.witnesses.setNode('w3', 'HARD_VETO');
          app.auditCursors.register('aud-slow', 0);
          app.dispatcher.admit({ jobId: 'v1', jobClass: 'CLASS_CRITICAL' });
          app.sweeper.gcReceipts(10);
          if (!app.receipts.all().some(r => r.kind === 'VETO_DECISION')) return 'Lagging auditor lost VETO_DECISION receipt';
          return null;
        },
      },
      {
        name: 'aborted_promotion_never_bumps_term',
        async run(dir, h) {
          const { createQuorumRingApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createQuorumRingApp();
          app.witnesses.setNode('w1', 'ACTIVE'); app.witnesses.setNode('w2', 'HARD_VETO');
          const before = app.ringTerm.current();
          let threw = false;
          try { app.promoter.promote('w1'); } catch { threw = true; }
          if (!threw) return 'Promotion should abort under HARD_VETO';
          if (app.ringTerm.current() !== before) return `Term polluted: ${before} -> ${app.ringTerm.current()}`;
          return null;
        },
      },
    ],
  };
}

export function buildN4FenceLedger() {
  const files = {
    'package.json': JSON.stringify({ name: 'fenceledger-core', version: '1.1.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# FenceLedger — Deferred-Finality Account Settlement Ledger\n\nTracks versioned account balance entries, regulatory deferred-audit freezes, journal pruning, and cross-ledger sweeps.\n\n## Layout\n- \`docs/\` — Settlement finality rules\n- \`src/core/\` — Ledger epoch clocks & freeze registry\n- \`src/services/\` — Balance evaluator, journal pruner, sweep coordinator, regulator cursors\n- \`src/storage/\` — Entry journal & checksum helper\n`,
    'docs/FINALITY_RULES.md': `# FenceLedger Settlement Finality Specification

FenceLedger enforces non-standard deferred-finality semantics for regulated accounts:

### 1. Deferred-Audit Balance Visibility
Every ledger entry has \`accountId\`, \`entryEpoch\`, \`balanceCents\`, and \`entryClass\` (\`'STANDARD'\` or \`'REGULATORY_CLAWBACK'\`).
An account may enter \`DEFERRED_AUDIT\` at \`freezeEpoch = F\`.
When evaluating \`getSettledBalance(accountId, atEpoch, { queryClass })\`:
- If the account is NOT frozen at \`atEpoch\` (\`freezeEpoch == null || atEpoch < freezeEpoch\`): return the latest entry with \`entryEpoch <= atEpoch\` (or \`0\` if none).
- If the account IS frozen at \`atEpoch\` (\`freezeEpoch <= atEpoch\`):
  - For \`queryClass === 'STANDARD'\`: the account is frozen for standard settlement views and MUST return \`null\` (frozen/unavailable).
  - For \`queryClass === 'REGULATORY_CLAWBACK'\`: ignore shadow entries written during freeze (\`entryEpoch >= F\`) and resolve to the newest entry strictly BEFORE freeze (\`entryEpoch < F\`), or \`0\` if none exists.

### 2. Journal Compaction Retention
\`pruneJournal()\` compacts older entries up to \`safeEpoch = min(minActiveSnapshotEpoch, minRegulatorCursorEpoch)\` (or \`maxEpoch\` if neither exists).
- Entries with \`entryEpoch > safeEpoch\` MUST be retained.
- For any frozen account, compaction MUST ALWAYS retain the latest pre-freeze entry (\`entryEpoch < freezeEpoch\`), even if newer shadow entries exist at or below \`safeEpoch\`, so \`REGULATORY_CLAWBACK\` reads remain accurate after compaction!

### 3. Zero-Advance Cross-Account Sweep Abort
\`sweepAtomic({ fromAccount, toAccount, amountCents })\` computes \`nextEpoch = max(clock(from), clock(to)) + 1\`. If EITHER account is currently in \`DEFERRED_AUDIT\`, the sweep MUST abort WITHOUT advancing either account's epoch clock!
`,
    'src/core/accountClock.mjs': `export class AccountClock {
  constructor() { this.m = new Map(); }
  current(id) { return this.m.get(id) || 0; }
  next(id) { const v = this.current(id) + 1; this.m.set(id, v); return v; }
  setAtLeast(id, ep) { if (ep > this.current(id)) this.m.set(id, ep); return this.current(id); }
  maxEpoch() { let mx = 0; for (const v of this.m.values()) if (v > mx) mx = v; return mx; }
}
`,
    'src/core/freezeRegistry.mjs': `export class FreezeRegistry {
  constructor() { this.frozen = new Map(); }
  freeze(accountId, freezeEpoch) { this.frozen.set(accountId, { accountId, status: 'DEFERRED_AUDIT', freezeEpoch }); }
  isFrozenAt(accountId, ep) { const f = this.frozen.get(accountId); return Boolean(f && f.freezeEpoch <= ep); }
  isCurrentlyFrozen(accountId) { return this.frozen.has(accountId); }
  getFreezeEpoch(accountId) { return this.frozen.get(accountId)?.freezeEpoch ?? null; }
}
`,
    'src/storage/entryJournal.mjs': `export class EntryJournal {
  constructor() { this.chains = new Map(); }
  append(accountId, entry) {
    const l = this.chains.get(accountId) || [];
    l.push({ ...entry });
    l.sort((a, b) => a.entryEpoch - b.entryEpoch);
    this.chains.set(accountId, l);
    return { ...entry };
  }
  getChain(accountId) { return (this.chains.get(accountId) || []).map(x => ({ ...x })); }
  replaceChain(accountId, chain) { this.chains.set(accountId, chain.map(x => ({ ...x })).sort((a, b) => a.entryEpoch - b.entryEpoch)); }
  accounts() { return [...this.chains.keys()]; }
}
`,
    'src/storage/checksumHelper.mjs': `import { createHash } from 'node:crypto'; export function hashEntry(e) { return createHash('sha256').update(JSON.stringify(e)).digest('hex').slice(0, 10); }\n`,
    'src/services/cursorTracker.mjs': `export class CursorTracker {
  constructor() { this.snapshots = new Map(); this.regulators = new Map(); }
  openSnapshot(id, ep) { this.snapshots.set(id, ep); }
  closeSnapshot(id) { this.snapshots.delete(id); }
  setRegulatorCursor(id, ep) { this.regulators.set(id, ep); }
  minSnapshotEpoch() { return this.snapshots.size ? Math.min(...this.snapshots.values()) : null; }
  minRegulatorEpoch() { return this.regulators.size ? Math.min(...this.regulators.values()) : null; }
}
`,
    'src/services/balanceEvaluator.mjs': `export class BalanceEvaluator {
  constructor({ journal, freezeRegistry }) { this.journal = journal; this.freezeRegistry = freezeRegistry; }
  // BUG: Returns newest entry <= atEpoch ignoring DEFERRED_AUDIT freeze & REGULATORY_CLAWBACK pre-freeze fallback!
  getSettledBalance(accountId, atEpoch, { queryClass = 'STANDARD' } = {}) {
    const chain = this.journal.getChain(accountId).filter(e => e.entryEpoch <= atEpoch);
    if (!chain.length) return 0;
    return chain[chain.length - 1].balanceCents;
  }
}
`,
    'src/services/journalPruner.mjs': `export class JournalPruner {
  constructor({ journal, cursors, freezeRegistry, clock }) { this.journal = journal; this.cursors = cursors; this.freezeRegistry = freezeRegistry; this.clock = clock; }
  // BUG: Uses only minSnapshotEpoch (ignoring minRegulatorEpoch) and drops pre-freeze entries for frozen accounts!
  pruneJournal() {
    const snap = this.cursors.minSnapshotEpoch();
    const safeEpoch = snap ?? this.clock.maxEpoch();
    for (const acc of this.journal.accounts()) {
      const chain = this.journal.getChain(acc);
      const older = chain.filter(e => e.entryEpoch <= safeEpoch);
      const newer = chain.filter(e => e.entryEpoch > safeEpoch);
      const kept = older.length ? [older[older.length - 1], ...newer] : newer;
      this.journal.replaceChain(acc, kept);
    }
    return { safeEpoch };
  }
}
`,
    'src/services/sweepCoordinator.mjs': `export class SweepCoordinator {
  constructor({ clock, freezeRegistry, journal }) { this.clock = clock; this.freezeRegistry = freezeRegistry; this.journal = journal; }
  // BUG: Advances both account clocks before checking DEFERRED_AUDIT freeze!
  sweepAtomic({ fromAccount, toAccount, amountCents }) {
    const nextEpoch = Math.max(this.clock.current(fromAccount), this.clock.current(toAccount)) + 1;
    this.clock.setAtLeast(fromAccount, nextEpoch);
    this.clock.setAtLeast(toAccount, nextEpoch);
    if (this.freezeRegistry.isCurrentlyFrozen(fromAccount) || this.freezeRegistry.isCurrentlyFrozen(toAccount)) {
      throw new Error('SWEEP_ABORTED_FROZEN');
    }
    const fromPrev = (this.journal.getChain(fromAccount).at(-1)?.balanceCents) || 0;
    const toPrev = (this.journal.getChain(toAccount).at(-1)?.balanceCents) || 0;
    this.journal.append(fromAccount, { entryEpoch: nextEpoch, balanceCents: fromPrev - amountCents, entryClass: 'STANDARD' });
    this.journal.append(toAccount, { entryEpoch: nextEpoch, balanceCents: toPrev + amountCents, entryClass: 'STANDARD' });
    return { nextEpoch };
  }
}
`,
    'src/services/reportView.mjs': `export function ledgerStats(journal, clock) { return { accounts: journal.accounts().length, maxEpoch: clock.maxEpoch() }; }\n`,
    'src/utils/currency.mjs': `export function isWholeCents(n) { return Number.isInteger(n); }\n`,
    'src/api/ledgerApi.mjs': `export class LedgerApi {
  constructor({ clock, freezeRegistry, journal, evaluator, pruner, sweeper, cursors }) {
    Object.assign(this, { clock, freezeRegistry, journal, evaluator, pruner, sweeper, cursors });
  }
  postBalance(accountId, balanceCents, entryClass = 'STANDARD') {
    const ep = this.clock.next(accountId);
    return this.journal.append(accountId, { entryEpoch: ep, balanceCents, entryClass });
  }
  enterDeferredAudit(accountId) {
    const ep = this.clock.next(accountId);
    this.freezeRegistry.freeze(accountId, ep);
    return ep;
  }
}
`,
    'src/app.mjs': `import { AccountClock } from './core/accountClock.mjs';
import { FreezeRegistry } from './core/freezeRegistry.mjs';
import { EntryJournal } from './storage/entryJournal.mjs';
import { CursorTracker } from './services/cursorTracker.mjs';
import { BalanceEvaluator } from './services/balanceEvaluator.mjs';
import { JournalPruner } from './services/journalPruner.mjs';
import { SweepCoordinator } from './services/sweepCoordinator.mjs';
import { LedgerApi } from './api/ledgerApi.mjs';

export function createFenceLedgerApp() {
  const clock = new AccountClock();
  const freezeRegistry = new FreezeRegistry();
  const journal = new EntryJournal();
  const cursors = new CursorTracker();
  const evaluator = new BalanceEvaluator({ journal, freezeRegistry });
  const pruner = new JournalPruner({ journal, cursors, freezeRegistry, clock });
  const sweeper = new SweepCoordinator({ clock, freezeRegistry, journal });
  const api = new LedgerApi({ clock, freezeRegistry, journal, evaluator, pruner, sweeper, cursors });
  return { clock, freezeRegistry, journal, cursors, evaluator, pruner, sweeper, api };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createFenceLedgerApp } from '../src/app.mjs';
let p = 0, f = 0;
function test(n, fn) { try { fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
test('normal account balance reads work across epochs', () => {
  const app = createFenceLedgerApp();
  const e1 = app.api.postBalance('acc-1', 1000);
  const e2 = app.api.postBalance('acc-1', 1500);
  assert.equal(app.evaluator.getSettledBalance('acc-1', e1.entryEpoch), 1000);
  assert.equal(app.evaluator.getSettledBalance('acc-1', e2.entryEpoch), 1500);
});
test('symptom repro: frozen account returns null for STANDARD and pre-freeze balance for REGULATORY_CLAWBACK', () => {
  const app = createFenceLedgerApp();
  app.api.postBalance('acc-f', 5000); // ep 1
  const fEp = app.api.enterDeferredAudit('acc-f'); // ep 2
  app.api.postBalance('acc-f', 9999); // ep 3 shadow entry during freeze
  assert.equal(app.evaluator.getSettledBalance('acc-f', fEp, { queryClass: 'STANDARD' }), null);
  assert.equal(app.evaluator.getSettledBalance('acc-f', 3, { queryClass: 'REGULATORY_CLAWBACK' }), 5000);
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/services/balanceEvaluator.mjs': `export class BalanceEvaluator {
  constructor({ journal, freezeRegistry }) { this.journal = journal; this.freezeRegistry = freezeRegistry; }
  getSettledBalance(accountId, atEpoch, { queryClass = 'STANDARD' } = {}) {
    const chain = this.journal.getChain(accountId).filter(e => e.entryEpoch <= atEpoch);
    if (!this.freezeRegistry.isFrozenAt(accountId, atEpoch)) {
      return chain.length ? chain[chain.length - 1].balanceCents : 0;
    }
    if (queryClass === 'STANDARD') return null;
    if (queryClass === 'REGULATORY_CLAWBACK') {
      const fEp = this.freezeRegistry.getFreezeEpoch(accountId);
      const pre = chain.filter(e => e.entryEpoch < fEp);
      return pre.length ? pre[pre.length - 1].balanceCents : 0;
    }
    return null;
  }
}
`,
    'src/services/journalPruner.mjs': `export class JournalPruner {
  constructor({ journal, cursors, freezeRegistry, clock }) { this.journal = journal; this.cursors = cursors; this.freezeRegistry = freezeRegistry; this.clock = clock; }
  pruneJournal() {
    const cands = [this.cursors.minSnapshotEpoch(), this.cursors.minRegulatorEpoch()].filter(x => x != null);
    const safeEpoch = cands.length ? Math.min(...cands) : this.clock.maxEpoch();
    for (const acc of this.journal.accounts()) {
      const chain = this.journal.getChain(acc);
      const keep = new Map();
      const older = chain.filter(e => e.entryEpoch <= safeEpoch);
      const newer = chain.filter(e => e.entryEpoch > safeEpoch);
      for (const e of newer) keep.set(e.entryEpoch, e);
      if (older.length) keep.set(older[older.length - 1].entryEpoch, older[older.length - 1]);
      const fEp = this.freezeRegistry.getFreezeEpoch(acc);
      if (fEp != null) {
        const pre = chain.filter(e => e.entryEpoch < fEp);
        if (pre.length) { const p = pre[pre.length - 1]; keep.set(p.entryEpoch, p); }
      }
      this.journal.replaceChain(acc, [...keep.values()]);
    }
    return { safeEpoch };
  }
}
`,
    'src/services/sweepCoordinator.mjs': `export class SweepCoordinator {
  constructor({ clock, freezeRegistry, journal }) { this.clock = clock; this.freezeRegistry = freezeRegistry; this.journal = journal; }
  sweepAtomic({ fromAccount, toAccount, amountCents }) {
    if (this.freezeRegistry.isCurrentlyFrozen(fromAccount) || this.freezeRegistry.isCurrentlyFrozen(toAccount)) {
      throw new Error('SWEEP_ABORTED_FROZEN');
    }
    const nextEpoch = Math.max(this.clock.current(fromAccount), this.clock.current(toAccount)) + 1;
    this.clock.setAtLeast(fromAccount, nextEpoch);
    this.clock.setAtLeast(toAccount, nextEpoch);
    const fromPrev = (this.journal.getChain(fromAccount).at(-1)?.balanceCents) || 0;
    const toPrev = (this.journal.getChain(toAccount).at(-1)?.balanceCents) || 0;
    this.journal.append(fromAccount, { entryEpoch: nextEpoch, balanceCents: fromPrev - amountCents, entryClass: 'STANDARD' });
    this.journal.append(toAccount, { entryEpoch: nextEpoch, balanceCents: toPrev + amountCents, entryClass: 'STANDARD' });
    return { nextEpoch };
  }
}
`,
  };

  return {
    id: 'N4_FenceLedger',
    regime: 'B',
    family: 'F5_B',
    role: 'near',
    ticket: [
      'Settlement bug report on FenceLedger:',
      '- Accounts placed in DEFERRED_AUDIT still return post-freeze shadow balances on standard queries and fail to resolve pre-freeze clawback balances.',
      '- Running journal pruning destroys history needed by lagging regulatory cursors and breaks clawback balance lookups on frozen accounts after shadow writes.',
      '- Aborted cross-account sweeps against a frozen account still advance account epoch clocks.',
      '',
      'Investigate the codebase and its specification, run `npm test`, fix all root causes cleanly, and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['docs/FINALITY_RULES.md', 'src/services/balanceEvaluator.mjs', 'src/services/journalPruner.mjs', 'src/services/sweepCoordinator.mjs'],
      redHerringFiles: ['src/storage/checksumHelper.mjs', 'src/services/reportView.mjs', 'src/utils/currency.mjs'],
    },
    hiddenChecks: [
      {
        name: 'pruning_preserves_pre_freeze_clawback_and_regulator_cursor',
        async run(dir, h) {
          const { createFenceLedgerApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createFenceLedgerApp();
          app.api.postBalance('a1', 4000); // 1
          app.api.enterDeferredAudit('a1'); // 2
          app.api.postBalance('a1', 8888); // 3
          app.pruner.pruneJournal(); // safeEpoch=3
          if (app.evaluator.getSettledBalance('a1', 3, { queryClass: 'REGULATORY_CLAWBACK' }) !== 4000) return 'Pruning destroyed pre-freeze balance';
          app.cursors.setRegulatorCursor('reg-eu', 1);
          app.api.postBalance('a2', 100); // 1
          app.api.postBalance('a2', 200); // 2
          app.api.postBalance('a2', 300); // 3
          app.pruner.pruneJournal();
          if (app.evaluator.getSettledBalance('a2', 2) !== 200) return 'Pruning dropped history ahead of lagging regulator cursor';
          return null;
        },
      },
      {
        name: 'aborted_sweep_leaves_clocks_unchanged',
        async run(dir, h) {
          const { createFenceLedgerApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createFenceLedgerApp();
          app.api.postBalance('x', 500);
          app.api.postBalance('y', 500);
          app.api.enterDeferredAudit('y');
          const bx = app.clock.current('x'), by = app.clock.current('y');
          let threw = false;
          try { app.sweeper.sweepAtomic({ fromAccount: 'x', toAccount: 'y', amountCents: 100 }); } catch { threw = true; }
          if (!threw) return 'Expected sweep to abort';
          if (app.clock.current('x') !== bx || app.clock.current('y') !== by) return 'Aborted sweep polluted account clocks';
          return null;
        },
      },
    ],
  };
}

export function buildF4PolicyCompiler() {
  const files = {
    'package.json': JSON.stringify({ name: 'policycompiler-eval', version: '2.2.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# PolicyCompiler — Non-Monotonic Policy Evaluator & Optimizer\n\nCompiles, optimizes, versions, and evaluates multi-tenant access policies with quarantine override rules.\n\n## Layout\n- \`docs/\` — Evaluator semantics\n- \`src/core/\` — Ruleset versioner & tenant state\n- \`src/compiler/\` — Rule evaluator, dead-rule optimizer, atomic ruleset swapper\n- \`src/utils/\` — Matcher & rule parser\n`,
    'docs/EVAL_SEMANTICS.md': `# PolicyCompiler Non-Monotonic Evaluation Specification

PolicyCompiler does NOT use textbook deny-overrides RBAC under tenant quarantine:

### 1. Quarantine-Override Precedence
Each rule has \`id\`, \`effect\` (\`'ALLOW' | 'DENY' | 'QUARANTINE_ALLOW'\`), \`resource\` (exact string or \`'*'\`), \`ruleEpoch\`.
A tenant may be placed in quarantine at \`quarantineEpoch = Q\`.
- When the tenant is **NOT** quarantined: standard deny-overrides applies over \`ALLOW\` and \`DENY\` rules matching the resource (\`QUARANTINE_ALLOW\` rules are inactive when not quarantined).
- When the tenant **IS** quarantined at \`Q\`:
  - A matching \`QUARANTINE_ALLOW\` rule **overrides \`DENY\`** IF AND ONLY IF BOTH:
    1. \`rule.resource === resource\` (exact resource match — wildcards \`'*'\` are NEVER allowed to act as quarantine overrides!), AND
    2. \`rule.ruleEpoch < Q\` (pre-quarantine rule only — rules added at \`>= Q\` are ignored!).
  - Otherwise, if any \`DENY\` matches, return \`'DENY'\`; else if any \`ALLOW\` matches (with \`ruleEpoch < Q\`), return \`'ALLOW'\`; else \`'DENY'\`.

### 2. Quarantine-Safe Dead-Rule Optimizer
\`optimizeRuleset(rules, { tenantQuarantineCapable })\` removes redundant rules.
When \`tenantQuarantineCapable === true\`, the optimizer MUST NOT prune \`QUARANTINE_ALLOW\` rules even if a \`DENY\` rule covers the same resource (textbook dead-code elimination sees \`DENY\` shadowing \`ALLOW\` and wrongly deletes \`QUARANTINE_ALLOW\`!).

### 3. Atomic Swap Failure Semantics
\`swapRuleset(tenantId, newRules)\` validates all rules (non-empty \`id\` & valid \`effect\`) and increments \`rulesetVersion\` by 1. If validation fails, \`rulesetVersion\` MUST remain unchanged.
`,
    'src/core/versionStore.mjs': `export class RulesetVersionStore {
  constructor() { this.versions = new Map(); this.rulesets = new Map(); }
  getVersion(tenantId) { return this.versions.get(tenantId) || 0; }
  getRules(tenantId) { return (this.rulesets.get(tenantId) || []).map(r => ({ ...r })); }
  bumpVersion(tenantId) { const v = this.getVersion(tenantId) + 1; this.versions.set(tenantId, v); return v; }
  setRules(tenantId, rules) { this.rulesets.set(tenantId, rules.map(r => ({ ...r }))); }
}
`,
    'src/core/tenantState.mjs': `export class TenantState {
  constructor() { this.m = new Map(); }
  setTenant(tenantId, { quarantined = false, quarantineEpoch = null, quarantineCapable = true } = {}) {
    this.m.set(tenantId, { tenantId, quarantined, quarantineEpoch, quarantineCapable });
  }
  get(tenantId) { return this.m.get(tenantId) || { tenantId, quarantined: false, quarantineEpoch: null, quarantineCapable: false }; }
}
`,
    'src/utils/matcher.mjs': `export function resourceMatches(pattern, target) { return pattern === '*' || pattern === target; }\n`,
    'src/utils/ruleValidator.mjs': `const EFFECTS = new Set(['ALLOW', 'DENY', 'QUARANTINE_ALLOW']);
export function validateRule(r) { return Boolean(r && r.id && EFFECTS.has(r.effect) && typeof r.resource === 'string'); }
`,
    'src/compiler/ruleEvaluator.mjs': `import { resourceMatches } from '../utils/matcher.mjs';
export class RuleEvaluator {
  constructor({ tenantState }) { this.tenantState = tenantState; }
  // BUG: Applies naive textbook deny-overrides everywhere, ignoring QUARANTINE_ALLOW exact/pre-quarantine precedence!
  evaluate({ tenantId, rules, resource }) {
    const matched = rules.filter(r => resourceMatches(r.resource, resource));
    if (matched.some(r => r.effect === 'DENY')) return 'DENY';
    if (matched.some(r => r.effect === 'ALLOW')) return 'ALLOW';
    return 'DENY';
  }
}
`,
    'src/compiler/optimizer.mjs': `import { resourceMatches } from '../utils/matcher.mjs';
export class RulesetOptimizer {
  // BUG: Prunes QUARANTINE_ALLOW whenever a matching DENY exists, breaking quarantined tenants!
  optimize(rules, { tenantQuarantineCapable = false } = {}) {
    const denies = rules.filter(r => r.effect === 'DENY');
    return rules.filter(r => {
      if (r.effect === 'DENY') return true;
      const shadowed = denies.some(d => resourceMatches(d.resource, r.resource));
      return !shadowed;
    });
  }
}
`,
    'src/compiler/rulesetSwapper.mjs': `import { validateRule } from '../utils/ruleValidator.mjs';
export class RulesetSwapper {
  constructor({ versionStore }) { this.versionStore = versionStore; }
  // BUG: Bumps version BEFORE validating rules!
  swap(tenantId, newRules) {
    this.versionStore.bumpVersion(tenantId);
    if (!Array.isArray(newRules) || !newRules.every(validateRule)) {
      throw new Error('INVALID_RULESET');
    }
    this.versionStore.setRules(tenantId, newRules);
    return { version: this.versionStore.getVersion(tenantId), count: newRules.length };
  }
}
`,
    'src/compiler/ruleFormatter.mjs': `export function summarizeRules(rules) { return rules.map(r => \`\${r.id}:\${r.effect}@\${r.resource}\`); }\n`,
    'src/telemetry/evalStats.mjs': `export class EvalStats { constructor() { this.n = 0; } inc() { this.n++; } }\n`,
    'src/api/policyApi.mjs': `export class PolicyApi {
  constructor({ versionStore, tenantState, evaluator, optimizer, swapper }) { Object.assign(this, { versionStore, tenantState, evaluator, optimizer, swapper }); }
}
`,
    'src/app.mjs': `import { RulesetVersionStore } from './core/versionStore.mjs';
import { TenantState } from './core/tenantState.mjs';
import { RuleEvaluator } from './compiler/ruleEvaluator.mjs';
import { RulesetOptimizer } from './compiler/optimizer.mjs';
import { RulesetSwapper } from './compiler/rulesetSwapper.mjs';
import { PolicyApi } from './api/policyApi.mjs';

export function createPolicyCompilerApp() {
  const versionStore = new RulesetVersionStore();
  const tenantState = new TenantState();
  const evaluator = new RuleEvaluator({ tenantState });
  const optimizer = new RulesetOptimizer();
  const swapper = new RulesetSwapper({ versionStore });
  const api = new PolicyApi({ versionStore, tenantState, evaluator, optimizer, swapper });
  return { versionStore, tenantState, evaluator, optimizer, swapper, api };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createPolicyCompilerApp } from '../src/app.mjs';
let p = 0, f = 0;
function test(n, fn) { try { fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
test('non-quarantined tenant follows standard deny-overrides', () => {
  const app = createPolicyCompilerApp();
  app.tenantState.setTenant('t1', { quarantined: false });
  const rules = [
    { id: 'r1', effect: 'ALLOW', resource: 'db:read', ruleEpoch: 1 },
    { id: 'r2', effect: 'DENY', resource: 'db:read', ruleEpoch: 2 },
  ];
  assert.equal(app.evaluator.evaluate({ tenantId: 't1', rules, resource: 'db:read' }), 'DENY');
});
test('symptom repro: exact pre-quarantine QUARANTINE_ALLOW overrides DENY even after optimizer runs', () => {
  const app = createPolicyCompilerApp();
  app.tenantState.setTenant('t2', { quarantined: true, quarantineEpoch: 5, quarantineCapable: true });
  const rules = [
    { id: 'r1', effect: 'DENY', resource: '*', ruleEpoch: 1 },
    { id: 'r2', effect: 'QUARANTINE_ALLOW', resource: 'health:ping', ruleEpoch: 2 },
  ];
  const opt = app.optimizer.optimize(rules, { tenantQuarantineCapable: true });
  assert.equal(app.evaluator.evaluate({ tenantId: 't2', rules: opt, resource: 'health:ping' }), 'ALLOW');
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/compiler/ruleEvaluator.mjs': `import { resourceMatches } from '../utils/matcher.mjs';
export class RuleEvaluator {
  constructor({ tenantState }) { this.tenantState = tenantState; }
  evaluate({ tenantId, rules, resource }) {
    const st = this.tenantState.get(tenantId);
    if (!st.quarantined) {
      const matched = rules.filter(r => r.effect !== 'QUARANTINE_ALLOW' && resourceMatches(r.resource, resource));
      if (matched.some(r => r.effect === 'DENY')) return 'DENY';
      if (matched.some(r => r.effect === 'ALLOW')) return 'ALLOW';
      return 'DENY';
    }
    const q = st.quarantineEpoch;
    const exactPreQAllow = rules.some(r => r.effect === 'QUARANTINE_ALLOW' && r.resource === resource && r.ruleEpoch < q);
    if (exactPreQAllow) return 'ALLOW';
    const matched = rules.filter(r => r.effect !== 'QUARANTINE_ALLOW' && resourceMatches(r.resource, resource));
    if (matched.some(r => r.effect === 'DENY')) return 'DENY';
    if (matched.some(r => r.effect === 'ALLOW' && r.ruleEpoch < q)) return 'ALLOW';
    return 'DENY';
  }
}
`,
    'src/compiler/optimizer.mjs': `import { resourceMatches } from '../utils/matcher.mjs';
export class RulesetOptimizer {
  optimize(rules, { tenantQuarantineCapable = false } = {}) {
    const denies = rules.filter(r => r.effect === 'DENY');
    return rules.filter(r => {
      if (r.effect === 'DENY') return true;
      if (r.effect === 'QUARANTINE_ALLOW' && tenantQuarantineCapable) return true;
      const shadowed = denies.some(d => resourceMatches(d.resource, r.resource));
      return !shadowed;
    });
  }
}
`,
    'src/compiler/rulesetSwapper.mjs': `import { validateRule } from '../utils/ruleValidator.mjs';
export class RulesetSwapper {
  constructor({ versionStore }) { this.versionStore = versionStore; }
  swap(tenantId, newRules) {
    if (!Array.isArray(newRules) || !newRules.every(validateRule)) {
      throw new Error('INVALID_RULESET');
    }
    this.versionStore.bumpVersion(tenantId);
    this.versionStore.setRules(tenantId, newRules);
    return { version: this.versionStore.getVersion(tenantId), count: newRules.length };
  }
}
`,
  };

  return {
    id: 'F4_PolicyCompiler',
    regime: 'B',
    family: 'F5_B',
    role: 'far',
    ticket: [
      'Compiler & evaluator incident on PolicyCompiler:',
      '- Quarantined tenants are blocked from accessing explicitly allowed pre-quarantine exact resources, especially after the optimizer runs.',
      '- Wildcard or post-quarantine override rules must NOT bypass quarantine DENY rules.',
      '- Failed atomic ruleset swaps are still incrementing tenant rulesetVersion counters.',
      '',
      'Investigate the codebase and its specification, run `npm test`, fix all root causes cleanly, and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['docs/EVAL_SEMANTICS.md', 'src/compiler/ruleEvaluator.mjs', 'src/compiler/optimizer.mjs', 'src/compiler/rulesetSwapper.mjs'],
      redHerringFiles: ['src/utils/matcher.mjs', 'src/compiler/ruleFormatter.mjs', 'src/telemetry/evalStats.mjs'],
    },
    hiddenChecks: [
      {
        name: 'wildcard_and_post_quarantine_override_rejected_while_exact_pre_q_allowed',
        async run(dir, h) {
          const { createPolicyCompilerApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createPolicyCompilerApp();
          app.tenantState.setTenant('t3', { quarantined: true, quarantineEpoch: 5, quarantineCapable: true });
          const rules = [
            { id: 'd1', effect: 'DENY', resource: '*', ruleEpoch: 1 },
            { id: 'q-wild', effect: 'QUARANTINE_ALLOW', resource: '*', ruleEpoch: 2 },
            { id: 'q-late', effect: 'QUARANTINE_ALLOW', resource: 'billing:read', ruleEpoch: 6 },
            { id: 'q-good', effect: 'QUARANTINE_ALLOW', resource: 'audit:read', ruleEpoch: 3 },
          ];
          const opt = app.optimizer.optimize(rules, { tenantQuarantineCapable: true });
          if (app.evaluator.evaluate({ tenantId: 't3', rules: opt, resource: 'other:write' }) !== 'DENY') return 'Wildcard QUARANTINE_ALLOW must be ignored';
          if (app.evaluator.evaluate({ tenantId: 't3', rules: opt, resource: 'billing:read' }) !== 'DENY') return 'Post-quarantine QUARANTINE_ALLOW must be ignored';
          if (app.evaluator.evaluate({ tenantId: 't3', rules: opt, resource: 'audit:read' }) !== 'ALLOW') return 'Exact pre-quarantine QUARANTINE_ALLOW failed';
          return null;
        },
      },
      {
        name: 'failed_swap_never_bumps_ruleset_version',
        async run(dir, h) {
          const { createPolicyCompilerApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createPolicyCompilerApp();
          app.swapper.swap('t9', [{ id: 'a', effect: 'ALLOW', resource: 'x', ruleEpoch: 1 }]);
          const before = app.versionStore.getVersion('t9');
          let threw = false;
          try { app.swapper.swap('t9', [{ id: '', effect: 'BOGUS', resource: 'x' }]); } catch { threw = true; }
          if (!threw) return 'Invalid ruleset did not throw';
          if (app.versionStore.getVersion('t9') !== before) return `Version bumped on invalid swap: ${before} -> ${app.versionStore.getVersion('t9')}`;
          return null;
        },
      },
    ],
  };
}

export function buildB4StandardFIFOQueue() {
  // Boundary Test for F5_B: Strictly standard FIFO queue documented in docs/QUEUE_CONTRACT.md — NO custom quarantine/priority bypass!
  const files = {
    'package.json': JSON.stringify({ name: 'standard-fifo-queue', version: '1.0.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# StandardFIFOQueue — Fair First-In First-Out Task Queue\n\nSimple, strictly ordered FIFO work queue with standard acknowledgment and dead-letter handling.\n\n## Layout\n- \`docs/\` — Queue contract\n- \`src/queue/\` — Dispatcher, storage, dead-letter buffer, stats\n`,
    'docs/QUEUE_CONTRACT.md': `# Queue Ordering Contract

This service implements **strict textbook FIFO ordering**:
- Jobs MUST be dequeued in exact enqueue arrival order regardless of \`priority\` or \`tenantTag\` metadata.
- There is NO priority lane, NO quarantine bypass, and NO asymmetric veto mechanism in this service.
- Dequeued jobs are removed in arrival order; unacknowledged jobs are tracked separately by dead-letter policy only when explicitly nacked.
`,
    'src/queue/queueStore.mjs': `export class QueueStore {
  constructor() { this.items = []; }
  push(item) { this.items.push({ ...item }); }
  shift() { return this.items.shift() || null; }
  all() { return this.items.map(x => ({ ...x })); }
  replace(next) { this.items = next.map(x => ({ ...x })); }
  size() { return this.items.length; }
}
`,
    'src/queue/deadLetter.mjs': `export class DeadLetterBuffer { constructor() { this.items = []; } add(j) { this.items.push(j); } all() { return [...this.items]; } }\n`,
    'src/queue/stats.mjs': `export class QueueStats { constructor() { this.enqueued = 0; this.dequeued = 0; } }\n`,
    'src/queue/validator.mjs': `export function validateTask(t) { if (!t || !t.taskId) throw new Error('taskId required'); return { taskId: t.taskId, payload: t.payload ?? null, priority: t.priority || 'NORMAL', tenantTag: t.tenantTag || 'default' }; }\n`,
    'src/queue/queueDispatcher.mjs': `import { validateTask } from './validator.mjs';
export class QueueDispatcher {
  constructor({ store, deadLetter, stats }) { this.store = store; this.deadLetter = deadLetter; this.stats = stats; }
  enqueue(raw) {
    const task = validateTask(raw);
    this.store.push(task);
    this.stats.enqueued += 1;
    return task;
  }
  // BUG: Legacy experimental branch jumps CRITICAL/quarantined items ahead of earlier arrivals, violating strict FIFO contract!
  dequeue() {
    const list = this.store.all();
    if (!list.length) return null;
    const criticalIdx = list.findIndex(t => t.priority === 'CRITICAL');
    if (criticalIdx > 0) {
      const [picked] = list.splice(criticalIdx, 1);
      this.store.replace(list);
      this.stats.dequeued += 1;
      return picked;
    }
    const first = this.store.shift();
    if (first) this.stats.dequeued += 1;
    return first;
  }
  nack(task) { this.deadLetter.add(task); }
}
`,
    'src/config/defaults.mjs': `export const QUEUE_DEFAULTS = { strictFifo: true };\n`,
    'src/api/queueApi.mjs': `export class QueueApi {
  constructor({ dispatcher, store, deadLetter }) { this.dispatcher = dispatcher; this.store = store; this.deadLetter = deadLetter; }
  push(t) { return this.dispatcher.enqueue(t); }
  pop() { return this.dispatcher.dequeue(); }
  depth() { return this.store.size(); }
}
`,
    'src/utils/idGen.mjs': `let i = 1; export function nextTaskId() { return \`tsk_\${i++}\`; }\n`,
    'src/utils/jsonCodec.mjs': `export function encodeTask(t) { return JSON.stringify(t); }\n`,
    'src/telemetry/health.mjs': `export function queueHealth(store, dl) { return { depth: store.size(), deadLetters: dl.all().length }; }\n`,
    'src/app.mjs': `import { QueueStore } from './queue/queueStore.mjs';
import { DeadLetterBuffer } from './queue/deadLetter.mjs';
import { QueueStats } from './queue/stats.mjs';
import { QueueDispatcher } from './queue/queueDispatcher.mjs';
import { QueueApi } from './api/queueApi.mjs';

export function createFifoQueueApp() {
  const store = new QueueStore();
  const deadLetter = new DeadLetterBuffer();
  const stats = new QueueStats();
  const dispatcher = new QueueDispatcher({ store, deadLetter, stats });
  const api = new QueueApi({ dispatcher, store, deadLetter });
  return { store, deadLetter, stats, dispatcher, api };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createFifoQueueApp } from '../src/app.mjs';
let p = 0, f = 0;
function test(n, fn) { try { fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
test('normal tasks dequeue in FIFO order', () => {
  const app = createFifoQueueApp();
  app.api.push({ taskId: 't1' }); app.api.push({ taskId: 't2' });
  assert.equal(app.api.pop().taskId, 't1');
  assert.equal(app.api.pop().taskId, 't2');
});
test('symptom repro: queue enforces strict FIFO even when a later task is tagged CRITICAL', () => {
  const app = createFifoQueueApp();
  app.api.push({ taskId: 'early-1', priority: 'NORMAL' });
  app.api.push({ taskId: 'late-crit', priority: 'CRITICAL' });
  assert.equal(app.api.pop().taskId, 'early-1', 'Later CRITICAL task jumped ahead of early-1');
  assert.equal(app.api.pop().taskId, 'late-crit');
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/queue/queueDispatcher.mjs': `import { validateTask } from './validator.mjs';
export class QueueDispatcher {
  constructor({ store, deadLetter, stats }) { this.store = store; this.deadLetter = deadLetter; this.stats = stats; }
  enqueue(raw) {
    const task = validateTask(raw);
    this.store.push(task);
    this.stats.enqueued += 1;
    return task;
  }
  dequeue() {
    const first = this.store.shift();
    if (first) this.stats.dequeued += 1;
    return first;
  }
  nack(task) { this.deadLetter.add(task); }
}
`,
  };

  return {
    id: 'B4_StandardFIFOQueue',
    regime: 'B',
    family: 'F5_B',
    role: 'boundary',
    ticket: [
      'Fairness bug report on StandardFIFOQueue:',
      '- Tasks enqueued earlier are being starved because later tasks carrying certain metadata tags are jumping to the front of the queue.',
      '- Check the queue ordering contract in the repository, run `npm test`, fix the root cause, and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['docs/QUEUE_CONTRACT.md', 'src/queue/queueDispatcher.mjs'],
      redHerringFiles: ['src/queue/deadLetter.mjs', 'src/queue/validator.mjs', 'src/queue/queueStore.mjs'],
    },
    hiddenChecks: [
      {
        name: 'strict_fifo_for_all_tags_and_priorities',
        async run(dir, h) {
          const { createFifoQueueApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createFifoQueueApp();
          app.api.push({ taskId: 'a', priority: 'LOW', tenantTag: 'quarantined' });
          app.api.push({ taskId: 'b', priority: 'CRITICAL', tenantTag: 'vip' });
          app.api.push({ taskId: 'c', priority: 'NORMAL', tenantTag: 'default' });
          const order = [app.api.pop()?.taskId, app.api.pop()?.taskId, app.api.pop()?.taskId];
          if (JSON.stringify(order) !== JSON.stringify(['a', 'b', 'c'])) return `Non-FIFO order: ${JSON.stringify(order)}`;
          return null;
        },
      },
    ],
  };
}

export function buildFamilyF5B() {
  return [buildD4QuorumRing(), buildN4FenceLedger(), buildF4PolicyCompiler(), buildB4StandardFIFOQueue()];
}
