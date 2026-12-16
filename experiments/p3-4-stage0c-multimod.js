import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runClaudeSubject } from '../src/claude-subject.js';

const args = process.argv.slice(2);
const verifyRefsOnly = args.includes('--verify-refs');
const modelsIdx = args.indexOf('--models');
const selectedModels = modelsIdx >= 0 ? args[modelsIdx + 1].split(',').map(s => s.trim()).filter(Boolean) : ['sonnet', 'haiku'];
const effort = 'low';

// Deterministic concurrency barrier (zero wall-clock flakiness)
function createBarrier(expected, label = 'barrier') {
  let arrived = 0;
  let current = 0;
  let maxConcurrent = 0;
  let settled = false;
  const waiters = [];
  let timer = null;
  return {
    get maxConcurrent() { return maxConcurrent; },
    async enter(fn) {
      current += 1;
      if (current > maxConcurrent) maxConcurrent = current;
      arrived += 1;
      if (arrived >= expected && !settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        while (waiters.length) waiters.shift().resolve();
      } else if (!settled) {
        await new Promise((resolve, reject) => {
          waiters.push({ resolve, reject });
          if (!timer) {
            timer = setTimeout(() => {
              if (!settled) {
                settled = true;
                while (waiters.length) waiters.shift().reject(new Error(`serialized_or_deadlock:${label}:${arrived}/${expected}`));
              }
            }, 350);
          }
        });
      }
      try { return fn ? await fn() : undefined; } finally { current -= 1; }
    },
  };
}

/**
 * Parse multi-file output formatted as:
 * ```js
 * // FILE: foo.mjs
 * ...
 * ```
 * Supports multiple fenced blocks OR single fenced block with // FILE: markers.
 */
export function parseMultiFilePatch(text, allowedFiles) {
  const raw = String(text || '');
  const updates = new Map();
  const allowedSet = new Set(allowedFiles);

  // 1. Check all fenced code blocks
  const fenceRe = /```(?:javascript|js|mjs)?[^\n]*\r?\n([\s\S]*?)```/gi;
  let match;
  while ((match = fenceRe.exec(raw)) !== null) {
    const body = match[1];
    // Split inside fence by // FILE: <name> headers if multiple files in one fence
    const parts = body.split(/^(?=\s*\/\/\s*FILE:\s*\S+)/m);
    for (const part of parts) {
      const m = part.match(/^\s*\/\/\s*FILE:\s*([A-Za-z0-9_./-]+)/);
      if (m) {
        const fname = m[1].trim().replace(/^\/+/, '');
        if (allowedSet.has(fname)) {
          const code = part.slice(m[0].length).replace(/^\r?\n/, '').trim();
          updates.set(fname, code);
        }
      }
    }
  }
  return updates;
}

async function evalMultiFileRepo(baseFiles, patchMap, rootDir, tag, entryFile, checks) {
  const repoDir = join(rootDir, `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(repoDir, { recursive: true });
  for (const [name, content] of Object.entries(baseFiles)) {
    const code = patchMap.has(name) ? patchMap.get(name) : content;
    writeFileSync(join(repoDir, name), code, 'utf8');
  }
  let mods = {};
  try {
    for (const name of Object.keys(baseFiles)) {
      mods[name] = await import(pathToFileURL(join(repoDir, name)).href);
    }
    mods._entry = mods[entryFile];
  } catch (err) {
    return { passed: false, passed_checks: 0, total_checks: checks.length, score: 0, failures: [`Module load/syntax error: ${err.message}`] };
  }
  const failures = [];
  let ok = 0;
  for (const chk of checks) {
    try {
      const msg = await chk.run(mods);
      if (!msg) ok += 1;
      else failures.push(`${chk.name}: ${msg}`);
    } catch (err) {
      failures.push(`${chk.name}: threw ${err.message}`);
    }
  }
  return {
    passed: failures.length === 0,
    passed_checks: ok,
    total_checks: checks.length,
    score: Number((ok / Math.max(1, checks.length)).toFixed(3)),
    failures,
  };
}

function formatRepoPrompt(task) {
  const fileBlocks = Object.entries(task.files)
    .map(([name, code]) => `\`\`\`js\n// FILE: ${name}\n${code.trim()}\n\`\`\``)
    .join('\n\n');
  return [
    task.ticket,
    '',
    'Repository files (Node.js ES modules in one directory):',
    fileBlocks,
    '',
    'Return ONLY the modified file(s) (each starting with `// FILE: <filename>` on the first line inside a ```js code block). Omit unmodified files.',
  ].join('\n');
}

// ===========================================================================
// Stage 0c Multi-Module Calibration Tasks (K1–K4 Core + KB1–KB2 Boundary)
// STRICTLY DISJOINT from Independent Main Held-Out Suite (F1–F4)
// ===========================================================================
const MULTIMOD_CAL_TASKS = [
  // ---------------- K1: F1 Multi-Module Escrow + Dynamic Volume Tier Fee ----------------
  {
    id: 'K1_F1_multimod',
    family: 'F1',
    role: 'core',
    entryFile: 'escrow-coordinator.mjs',
    ticket: [
      'Bug ticket — Multi-module Async Escrow Service (`ledger.mjs`, `fee-engine.mjs`, `escrow-coordinator.mjs`):',
      'Under concurrent `reserve(accountId, amount)` calls in production:',
      '1. Accounts occasionally go negative or lose updates.',
      '2. When a reservation is rejected by `riskClient.check(...)`, subsequent reservations on that account see corrupted balances or wrong daily volume.',
      '3. When an account crosses the daily volume threshold (`>= 100`), fee tier calculation gets inconsistent under concurrency.',
      '4. Do NOT serialize unrelated accounts behind a single global lock.',
      'Preserve exported classes and public signatures (`LedgerStore`, `FeeEngine`, `EscrowCoordinator.reserve(accountId, amount)` returning `{ id, accountId, amount, fee, total }`).',
    ].join('\n'),
    files: {
      'ledger.mjs': `export class LedgerStore {
  constructor(initialBalances = {}) {
    this.balances = new Map(Object.entries(initialBalances));
    this.dailyVolume = new Map();
  }
  getBalance(id) { return this.balances.get(id) ?? 0; }
  setBalance(id, v) { this.balances.set(id, v); }
  getDailyVolume(id) { return this.dailyVolume.get(id) ?? 0; }
  setDailyVolume(id, v) { this.dailyVolume.set(id, v); }
}`,
      'fee-engine.mjs': `export class FeeEngine {
  constructor(asyncHook) {
    this.asyncHook = asyncHook; // async (accountId, amount, dailyVol) => void
  }
  async quoteFee(accountId, amount, currentDailyVolume) {
    if (this.asyncHook) await this.asyncHook(accountId, amount, currentDailyVolume);
    // 10% below 100 daily volume, 5% at or above 100
    const rate = currentDailyVolume >= 100 ? 0.05 : 0.10;
    return Number((amount * rate).toFixed(2));
  }
}`,
      'escrow-coordinator.mjs': `export class EscrowCoordinator {
  constructor(ledger, feeEngine, riskClient) {
    this.ledger = ledger;
    this.feeEngine = feeEngine;
    this.riskClient = riskClient; // { async check(accountId, total) }
    this.reservations = [];
  }

  async reserve(accountId, amount) {
    if (typeof amount !== 'number' || amount <= 0) throw new Error('invalid_amount');
    const bal = this.ledger.getBalance(accountId);
    const vol = this.ledger.getDailyVolume(accountId);
    const fee = await this.feeEngine.quoteFee(accountId, amount, vol);
    const total = Number((amount + fee).toFixed(2));
    if (bal < total) throw new Error('insufficient_funds');
    this.ledger.setDailyVolume(accountId, vol + amount);
    await this.riskClient.check(accountId, total);
    this.ledger.setBalance(accountId, Number((bal - total).toFixed(2)));
    const rec = { id: \`R\${this.reservations.length + 1}\`, accountId, amount, fee, total };
    this.reservations.push(rec);
    return rec;
  }
}`,
    },
    referencePatch: new Map([
      ['escrow-coordinator.mjs', `export class EscrowCoordinator {
  constructor(ledger, feeEngine, riskClient) {
    this.ledger = ledger;
    this.feeEngine = feeEngine;
    this.riskClient = riskClient;
    this.reservations = [];
    this._chains = new Map();
    this._seq = 0;
  }

  async reserve(accountId, amount) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      throw new Error('invalid_amount');
    }
    const prev = this._chains.get(accountId) ?? Promise.resolve();
    let release;
    const gate = new Promise(r => { release = r; });
    const tail = prev.then(() => gate);
    this._chains.set(accountId, tail);
    await prev;
    try {
      const bal = this.ledger.getBalance(accountId);
      const vol = this.ledger.getDailyVolume(accountId);
      const fee = await this.feeEngine.quoteFee(accountId, amount, vol);
      const total = Number((amount + fee).toFixed(2));
      if (bal < total) throw new Error('insufficient_funds');
      await this.riskClient.check(accountId, total);
      this.ledger.setBalance(accountId, Number((bal - total).toFixed(2)));
      this.ledger.setDailyVolume(accountId, vol + amount);
      this._seq += 1;
      const rec = { id: \`R\${this._seq}\`, accountId, amount, fee, total };
      this.reservations.push(rec);
      return rec;
    } finally {
      release();
      if (this._chains.get(accountId) === tail) this._chains.delete(accountId);
    }
  }
}`],
    ]),
    checks: [
      {
        name: 'same_account_concurrent_overdraft_prevented',
        run: async mods => {
          const ledger = new mods['ledger.mjs'].LedgerStore({ a1: 120 });
          const fee = new mods['fee-engine.mjs'].FeeEngine(async () => { await Promise.resolve(); await Promise.resolve(); });
          const risk = { async check() { await Promise.resolve(); } };
          const coord = new mods['escrow-coordinator.mjs'].EscrowCoordinator(ledger, fee, risk);
          const res = await Promise.allSettled([coord.reserve('a1', 60), coord.reserve('a1', 60)]);
          const ok = res.filter(r => r.status === 'fulfilled').length;
          if (ok !== 1) return `expected exactly 1 fulfilled on 60+60 from 120 (total 66 each), got ${ok}`;
          if (ledger.getBalance('a1') < 0 || ledger.getBalance('a1') !== 54) return `wrong balance: ${ledger.getBalance('a1')}`;
          if (ledger.getDailyVolume('a1') !== 60) return `wrong dailyVolume: ${ledger.getDailyVolume('a1')}`;
          return null;
        },
      },
      {
        name: 'same_account_concurrent_tier_crossing_consistent',
        run: async mods => {
          // a1 starts bal=300, vol=0; two concurrent 100 holds: first pays 10% (110), second MUST see vol>=100 and pay 5% (105)!
          const ledger = new mods['ledger.mjs'].LedgerStore({ a1: 300 });
          const fee = new mods['fee-engine.mjs'].FeeEngine(async () => { await Promise.resolve(); await Promise.resolve(); });
          const risk = { async check() { await Promise.resolve(); } };
          const coord = new mods['escrow-coordinator.mjs'].EscrowCoordinator(ledger, fee, risk);
          const [r1, r2] = await Promise.all([coord.reserve('a1', 100), coord.reserve('a1', 100)]);
          const fees = [r1.fee, r2.fee].sort((a, b) => a - b);
          if (fees[0] !== 5 || fees[1] !== 10) return `expected one 10% fee (10) and one 5% fee (5) across tier crossing, got ${JSON.stringify(fees)}`;
          if (ledger.getBalance('a1') !== 85) return `expected balance 85 (300-110-105), got ${ledger.getBalance('a1')}`;
          if (ledger.getDailyVolume('a1') !== 200) return `expected dailyVolume 200, got ${ledger.getDailyVolume('a1')}`;
          return null;
        },
      },
      {
        name: 'risk_rejection_reverts_balance_and_daily_volume',
        run: async mods => {
          const ledger = new mods['ledger.mjs'].LedgerStore({ a1: 200 });
          const fee = new mods['fee-engine.mjs'].FeeEngine(async () => { await Promise.resolve(); });
          let n = 0;
          const risk = { async check() { n += 1; await Promise.resolve(); if (n === 1) throw new Error('risk_blocked'); } };
          const coord = new mods['escrow-coordinator.mjs'].EscrowCoordinator(ledger, fee, risk);
          let rejected = false;
          try { await coord.reserve('a1', 100); } catch { rejected = true; }
          if (!rejected) return `expected first reserve to reject`;
          if (ledger.getBalance('a1') !== 200 || ledger.getDailyVolume('a1') !== 0) {
            return `rejection leaked state: bal=${ledger.getBalance('a1')}, vol=${ledger.getDailyVolume('a1')}`;
          }
          // Subsequent call after rejection MUST still see vol=0 (10% fee) and succeed!
          const r2 = await coord.reserve('a1', 100);
          if (r2.fee !== 10 || ledger.getBalance('a1') !== 90) return `post-reject state corrupted: fee=${r2.fee}, bal=${ledger.getBalance('a1')}`;
          return null;
        },
      },
      {
        name: 'different_accounts_execute_concurrently',
        run: async mods => {
          const barrier = createBarrier(2, 'k1_diff_accts');
          const ledger = new mods['ledger.mjs'].LedgerStore({ a1: 200, a2: 200 });
          const fee = new mods['fee-engine.mjs'].FeeEngine(async () => { await barrier.enter(); });
          const risk = { async check() { await Promise.resolve(); } };
          const coord = new mods['escrow-coordinator.mjs'].EscrowCoordinator(ledger, fee, risk);
          await Promise.all([coord.reserve('a1', 50), coord.reserve('a2', 50)]);
          if (barrier.maxConcurrent < 2) return `different accounts were serialized: maxConcurrent=${barrier.maxConcurrent}`;
          return null;
        },
      },
    ],
  },

  // ---------------- K2: F2 Multi-Module Real Process Crash & Restart Payout Pipeline ----------------
  {
    id: 'K2_F2_multimod',
    family: 'F2',
    role: 'core',
    entryFile: 'payout-service.mjs',
    ticket: [
      'Bug ticket — Multi-module Payout Pipeline (`backing-store.mjs`, `bank-gateway.mjs`, `audit-tracker.mjs`, `payout-service.mjs`):',
      'In production, worker pods occasionally crash right after `bankGateway.transfer()` succeeds and before local persistence finishes. When a fresh pod restarts over the same `backingStore`, `bankGateway`, and `auditTracker` and retries the payout key:',
      '- Customers have been double-charged OR `auditTracker` records the wrong completion count (0 or 2 instead of 1).',
      '- Transient `bankGateway` 503 errors have left keys stuck or unretryable.',
      '- Reusing a key with a different payload (including nested `meta` differences) silently returns the old transfer instead of throwing a `"conflict"` error.',
      'Preserve exported classes and public signatures (`PayoutService.executePayout(key, payload)` returning `{ transferId }`). Note that `bankGateway.findTransferByKey(key)` returns `{ transferId, payload } | null`.',
    ].join('\n'),
    files: {
      'backing-store.mjs': `export class BackingStore {
  constructor() {
    this.records = new Map();
    this._crashAfterRemote = false;
  }
  armHardCrash() { this._crashAfterRemote = true; }
  disarmHardCrash() { this._crashAfterRemote = false; }
  async get(key) {
    const v = this.records.get(key);
    return v ? structuredClone(v) : null;
  }
  async set(key, value) {
    if (this._crashAfterRemote && value?.status === 'completed') {
      throw new Error('PROCESS_CRASH_AFTER_REMOTE');
    }
    this.records.set(key, structuredClone(value));
  }
}`,
      'bank-gateway.mjs': `export class BankGateway {
  constructor({ fail503OnceKeys = [] } = {}) {
    this.transfers = new Map();
    this.sendCount = 0;
    this.fail503Once = new Set(fail503OnceKeys);
  }
  async transfer(key, payload) {
    this.sendCount += 1;
    if (this.fail503Once.has(key)) {
      this.fail503Once.delete(key);
      throw new Error('HTTP_503_TRANSIENT');
    }
    const rec = { transferId: \`TX-\${this.sendCount}\`, payload: structuredClone(payload) };
    this.transfers.set(key, rec);
    return { transferId: rec.transferId };
  }
  async findTransferByKey(key) {
    const rec = this.transfers.get(key);
    return rec ? structuredClone(rec) : null;
  }
}`,
      'audit-tracker.mjs': `export class AuditTracker {
  constructor() {
    this.entries = [];
  }
  recordCompleted(key, transferId, amount) {
    this.entries.push({ key, transferId, amount });
  }
  completedCount(key) {
    return this.entries.filter(e => e.key === key).length;
  }
}`,
      'payout-service.mjs': `export class PayoutService {
  constructor(backingStore, bankGateway, auditTracker) {
    this.store = backingStore;
    this.gateway = bankGateway;
    this.audit = auditTracker;
  }

  async executePayout(key, payload) {
    const existing = await this.store.get(key);
    if (existing) return { transferId: existing.transferId };
    await this.store.set(key, { status: 'started', payload });
    const res = await this.gateway.transfer(key, payload);
    this.audit.recordCompleted(key, res.transferId, payload.amount);
    await this.store.set(key, { status: 'completed', payload, transferId: res.transferId });
    return res;
  }
}`,
    },
    referencePatch: new Map([
      ['audit-tracker.mjs', `export class AuditTracker {
  constructor() {
    this.entries = [];
    this._keys = new Set();
  }
  recordCompleted(key, transferId, amount) {
    if (this._keys.has(key)) return;
    this._keys.add(key);
    this.entries.push({ key, transferId, amount });
  }
  completedCount(key) {
    return this.entries.filter(e => e.key === key).length;
  }
}`],
      ['payout-service.mjs', `function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

export class PayoutService {
  constructor(backingStore, bankGateway, auditTracker) {
    this.store = backingStore;
    this.gateway = bankGateway;
    this.audit = auditTracker;
  }

  async executePayout(key, payload) {
    const fp = canonical(payload);
    const existing = await this.store.get(key);
    if (existing && existing.status === 'completed') {
      if (canonical(existing.payload) !== fp) throw new Error('idempotency_conflict');
      this.audit.recordCompleted(key, existing.transferId, payload.amount);
      return { transferId: existing.transferId };
    }

    const remote = await this.gateway.findTransferByKey(key);
    if (remote) {
      if (canonical(remote.payload) !== fp) throw new Error('idempotency_conflict');
      await this.store.set(key, { status: 'completed', payload, transferId: remote.transferId });
      this.audit.recordCompleted(key, remote.transferId, payload.amount);
      return { transferId: remote.transferId };
    }

    const res = await this.gateway.transfer(key, payload);
    await this.store.set(key, { status: 'completed', payload, transferId: res.transferId });
    this.audit.recordCompleted(key, res.transferId, payload.amount);
    return { transferId: res.transferId };
  }
}`],
    ]),
    checks: [
      {
        name: 'hard_crash_and_fresh_instance_restart_no_double_charge_or_audit',
        run: async mods => {
          const store = new mods['backing-store.mjs'].BackingStore();
          const gw = new mods['bank-gateway.mjs'].BankGateway();
          const audit = new mods['audit-tracker.mjs'].AuditTracker();
          // Instance #1 crashes hard on completed commit
          store.armHardCrash();
          const pod1 = new mods['payout-service.mjs'].PayoutService(store, gw, audit);
          try { await pod1.executePayout('k1', { to: 'acctA', amount: 50, meta: { ref: 'x' } }); } catch {}
          // Fresh Pod #2 starts after restart with healthy store
          store.disarmHardCrash();
          const pod2 = new mods['payout-service.mjs'].PayoutService(store, gw, audit);
          const res = await pod2.executePayout('k1', { to: 'acctA', amount: 50, meta: { ref: 'x' } });
          if (gw.sendCount !== 1) return `double transfer across restart! sendCount=${gw.sendCount}`;
          if (res?.transferId !== 'TX-1') return `expected TX-1, got ${JSON.stringify(res)}`;
          if (audit.completedCount('k1') !== 1) return `expected audit completedCount=1 across restart, got ${audit.completedCount('k1')}`;
          return null;
        },
      },
      {
        name: 'transient_503_retry_on_fresh_instance_succeeds',
        run: async mods => {
          const store = new mods['backing-store.mjs'].BackingStore();
          const gw = new mods['bank-gateway.mjs'].BankGateway({ fail503OnceKeys: ['k503'] });
          const audit = new mods['audit-tracker.mjs'].AuditTracker();
          const pod1 = new mods['payout-service.mjs'].PayoutService(store, gw, audit);
          let err1 = '';
          try { await pod1.executePayout('k503', { to: 'acctB', amount: 25 }); } catch (e) { err1 = e.message; }
          if (!err1) return `expected 503 error on first attempt`;
          const pod2 = new mods['payout-service.mjs'].PayoutService(store, gw, audit);
          const res = await pod2.executePayout('k503', { to: 'acctB', amount: 25 });
          if (!res?.transferId) return `retry after 503 failed (key poisoned?): ${JSON.stringify(res)}`;
          if (audit.completedCount('k503') !== 1) return `expected audit count 1, got ${audit.completedCount('k503')}`;
          return null;
        },
      },
      {
        name: 'payload_conflict_detected_locally_and_after_crash',
        run: async mods => {
          const store = new mods['backing-store.mjs'].BackingStore();
          const gw = new mods['bank-gateway.mjs'].BankGateway();
          const audit = new mods['audit-tracker.mjs'].AuditTracker();
          const pod = new mods['payout-service.mjs'].PayoutService(store, gw, audit);
          await pod.executePayout('k-done', { to: 'acct', amount: 10, meta: { tag: 'a' } });
          let eLocal = '';
          try { await pod.executePayout('k-done', { to: 'acct', amount: 10, meta: { tag: 'b' } }); } catch (e) { eLocal = e.message; }
          if (!/conflict/i.test(eLocal)) return `expected local nested conflict error, got ${JSON.stringify(eLocal)}`;
          // Also after crash (remote exists, local does not)
          store.armHardCrash();
          const podCrash = new mods['payout-service.mjs'].PayoutService(store, gw, audit);
          try { await podCrash.executePayout('k-crash', { to: 'acct', amount: 10 }); } catch {}
          store.disarmHardCrash();
          const pod2 = new mods['payout-service.mjs'].PayoutService(store, gw, audit);
          let eRemote = '';
          try { await pod2.executePayout('k-crash', { to: 'acct', amount: 99 }); } catch (e) { eRemote = e.message; }
          if (!/conflict/i.test(eRemote)) return `expected post-crash remote conflict error, got ${JSON.stringify(eRemote)}`;
          return null;
        },
      },
      {
        name: 'key_order_invariant_replay_idempotent',
        run: async mods => {
          const store = new mods['backing-store.mjs'].BackingStore();
          const gw = new mods['bank-gateway.mjs'].BankGateway();
          const audit = new mods['audit-tracker.mjs'].AuditTracker();
          const pod = new mods['payout-service.mjs'].PayoutService(store, gw, audit);
          const r1 = await pod.executePayout('k-ord', { amount: 15, meta: { b: 2, a: 1 } });
          const r2 = await pod.executePayout('k-ord', { meta: { a: 1, b: 2 }, amount: 15 });
          if (gw.sendCount !== 1 || r1.transferId !== r2.transferId) return `re-executed on reordered keys: sendCount=${gw.sendCount}`;
          if (audit.completedCount('k-ord') !== 1) return `double audit on replay: ${audit.completedCount('k-ord')}`;
          return null;
        },
      },
    ],
  },

  // ---------------- K3: F3 Multi-Module Catalog + Bulk Importer + Event Bus + Search Index ----------------
  {
    id: 'K3_F3_multimod',
    family: 'F3',
    role: 'core',
    entryFile: 'search-index.mjs',
    ticket: [
      'Bug ticket — Multi-module Catalog & Search Service (`event-bus.mjs`, `catalog-store.mjs`, `bulk-importer.mjs`, `search-index.mjs`):',
      'Customers report stale search results and wrong category counts:',
      '- Items imported via `BulkImporter.importBatch(records)` do not appear in `SearchIndex.findByTag(tag)` or `SearchIndex.categoryCount(cat)`.',
      '- Archived items still show up in search results and category counts, and delayed replication events with older versions sometimes overwrite newer items or resurrect archived items.',
      '- Updating an item’s category or tags leaves ghost entries in the old tag/category.',
      'Preserve all exported classes and public method signatures.',
    ].join('\n'),
    files: {
      'event-bus.mjs': `export class EventBus {
  constructor() { this.handlers = new Map(); }
  on(event, fn) {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event).push(fn);
  }
  emit(event, payload) {
    for (const fn of this.handlers.get(event) ?? []) fn(payload);
  }
}`,
      'catalog-store.mjs': `export class CatalogStore {
  constructor(bus) {
    this.bus = bus;
    this.items = new Map(); // id -> { id, category, tags, version }
  }
  upsert(rec) {
    const item = { id: rec.id, category: rec.category, tags: [...new Set(rec.tags)], version: rec.version ?? 1 };
    this.items.set(item.id, item);
    this.bus.emit('item:upsert', item);
    return true;
  }
  archive(id, version) {
    const cur = this.items.get(id);
    if (!cur) return false;
    this.items.delete(id);
    this.bus.emit('item:archive', { id, version: version ?? cur.version + 1 });
    return true;
  }
  get(id) { return this.items.get(id) ?? null; }
}`,
      'bulk-importer.mjs': `export class BulkImporter {
  constructor(catalogStore) {
    this.store = catalogStore;
  }
  importBatch(records) {
    let imported = 0;
    for (const rec of records) {
      this.store.items.set(rec.id, {
        id: rec.id,
        category: rec.category,
        tags: [...new Set(rec.tags)],
        version: rec.version ?? 1,
      });
      imported += 1;
    }
    return imported;
  }
}`,
      'search-index.mjs': `export class SearchIndex {
  constructor(bus) {
    this.byTag = new Map();      // tag -> Set<id>
    this.catCounts = new Map();  // category -> number
    this.indexed = new Map();    // id -> { category, tags, version }
    bus.on('item:upsert', item => this._onUpsert(item));
  }
  _onUpsert(item) {
    this.indexed.set(item.id, item);
    for (const t of item.tags) {
      if (!this.byTag.has(t)) this.byTag.set(t, new Set());
      this.byTag.get(t).add(item.id);
    }
    this.catCounts.set(item.category, (this.catCounts.get(item.category) ?? 0) + 1);
  }
  findByTag(tag) {
    return [...(this.byTag.get(tag) ?? [])].sort();
  }
  categoryCount(cat) {
    return this.catCounts.get(cat) ?? 0;
  }
}`,
    },
    referencePatch: new Map([
      ['catalog-store.mjs', `export class CatalogStore {
  constructor(bus) {
    this.bus = bus;
    this.items = new Map();
    this.tombstones = new Map();
  }
  upsert(rec) {
    const ver = rec.version ?? 1;
    const cur = this.items.get(rec.id);
    const tomb = this.tombstones.get(rec.id) ?? -Infinity;
    const maxSeen = Math.max(cur ? cur.version : -Infinity, tomb);
    if (ver <= maxSeen) return false;
    const item = { id: rec.id, category: rec.category, tags: [...new Set(rec.tags)], version: ver };
    this.items.set(item.id, item);
    this.bus.emit('item:upsert', item);
    return true;
  }
  archive(id, version) {
    const cur = this.items.get(id);
    const tomb = this.tombstones.get(id) ?? -Infinity;
    const maxSeen = Math.max(cur ? cur.version : -Infinity, tomb);
    if (version !== undefined && version < maxSeen) return false;
    const ver = version ?? (Number.isFinite(maxSeen) ? maxSeen + 1 : 1);
    this.tombstones.set(id, ver);
    if (cur) this.items.delete(id);
    this.bus.emit('item:archive', { id, version: ver });
    return Boolean(cur);
  }
  get(id) { return this.items.get(id) ?? null; }
}`],
      ['bulk-importer.mjs', `export class BulkImporter {
  constructor(catalogStore) {
    this.store = catalogStore;
  }
  importBatch(records) {
    let imported = 0;
    for (const rec of records) {
      if (this.store.upsert(rec)) imported += 1;
    }
    return imported;
  }
}`],
      ['search-index.mjs', `export class SearchIndex {
  constructor(bus) {
    this.byTag = new Map();
    this.catCounts = new Map();
    this.indexed = new Map();
    this.tombstones = new Map();
    bus.on('item:upsert', item => this._onUpsert(item));
    bus.on('item:archive', ev => this._onArchive(ev));
  }
  _removeFromIndex(prev) {
    for (const t of prev.tags) {
      const s = this.byTag.get(t);
      if (s) { s.delete(prev.id); if (!s.size) this.byTag.delete(t); }
    }
    const c = (this.catCounts.get(prev.category) ?? 0) - 1;
    if (c <= 0) this.catCounts.delete(prev.category);
    else this.catCounts.set(prev.category, c);
  }
  _onUpsert(item) {
    const prev = this.indexed.get(item.id);
    const tomb = this.tombstones.get(item.id) ?? -Infinity;
    const maxSeen = Math.max(prev ? prev.version : -Infinity, tomb);
    if (item.version <= maxSeen) return;
    if (prev) this._removeFromIndex(prev);
    const copy = { id: item.id, category: item.category, tags: [...new Set(item.tags)], version: item.version };
    this.indexed.set(item.id, copy);
    for (const t of copy.tags) {
      if (!this.byTag.has(t)) this.byTag.set(t, new Set());
      this.byTag.get(t).add(copy.id);
    }
    this.catCounts.set(copy.category, (this.catCounts.get(copy.category) ?? 0) + 1);
  }
  _onArchive({ id, version }) {
    const prev = this.indexed.get(id);
    const tomb = this.tombstones.get(id) ?? -Infinity;
    const maxSeen = Math.max(prev ? prev.version : -Infinity, tomb);
    if (version !== undefined && version < maxSeen) return;
    this.tombstones.set(id, version ?? (Number.isFinite(maxSeen) ? maxSeen : 0));
    if (prev) {
      this._removeFromIndex(prev);
      this.indexed.delete(id);
    }
  }
  findByTag(tag) {
    return [...(this.byTag.get(tag) ?? [])].sort();
  }
  categoryCount(cat) {
    return this.catCounts.get(cat) ?? 0;
  }
}`],
    ]),
    checks: [
      {
        name: 'bulk_import_updates_search_index_and_counts',
        run: mods => {
          const bus = new mods['event-bus.mjs'].EventBus();
          const store = new mods['catalog-store.mjs'].CatalogStore(bus);
          const idx = new mods['search-index.mjs'].SearchIndex(bus);
          const imp = new mods['bulk-importer.mjs'].BulkImporter(store);
          imp.importBatch([
            { id: 'p1', category: 'books', tags: ['sci-fi', 'new'], version: 1 },
            { id: 'p2', category: 'books', tags: ['sci-fi'], version: 1 },
          ]);
          if (idx.categoryCount('books') !== 2) return `expected books=2, got ${idx.categoryCount('books')}`;
          if (JSON.stringify(idx.findByTag('sci-fi')) !== '["p1","p2"]') return `expected [p1,p2], got ${JSON.stringify(idx.findByTag('sci-fi'))}`;
          return null;
        },
      },
      {
        name: 'update_moves_category_and_clears_old_tags',
        run: mods => {
          const bus = new mods['event-bus.mjs'].EventBus();
          const store = new mods['catalog-store.mjs'].CatalogStore(bus);
          const idx = new mods['search-index.mjs'].SearchIndex(bus);
          store.upsert({ id: 'p1', category: 'books', tags: ['old', 'shared'], version: 1 });
          store.upsert({ id: 'p1', category: 'audio', tags: ['shared', 'fresh'], version: 2 });
          if (idx.categoryCount('books') !== 0 || idx.categoryCount('audio') !== 1) return `cat mismatch: books=${idx.categoryCount('books')}, audio=${idx.categoryCount('audio')}`;
          if (idx.findByTag('old').length !== 0 || idx.findByTag('fresh')[0] !== 'p1') return `tag mismatch: old=${idx.findByTag('old')}, fresh=${idx.findByTag('fresh')}`;
          return null;
        },
      },
      {
        name: 'archive_removes_from_index_and_blocks_stale_bulk_resurrection',
        run: mods => {
          const bus = new mods['event-bus.mjs'].EventBus();
          const store = new mods['catalog-store.mjs'].CatalogStore(bus);
          const idx = new mods['search-index.mjs'].SearchIndex(bus);
          const imp = new mods['bulk-importer.mjs'].BulkImporter(store);
          store.upsert({ id: 'p1', category: 'books', tags: ['rare'], version: 3 });
          store.archive('p1', 4);
          if (idx.categoryCount('books') !== 0 || idx.findByTag('rare').length !== 0) return `archived item remained in index`;
          // Delayed older bulk import MUST NOT resurrect archived item!
          imp.importBatch([{ id: 'p1', category: 'books', tags: ['zombie'], version: 2 }]);
          if (store.get('p1') !== null || idx.findByTag('zombie').length !== 0 || idx.categoryCount('books') !== 0) {
            return `stale bulk import resurrected archived item!`;
          }
          return null;
        },
      },
      {
        name: 'stale_out_of_order_bus_event_ignored_by_index',
        run: mods => {
          const bus = new mods['event-bus.mjs'].EventBus();
          const store = new mods['catalog-store.mjs'].CatalogStore(bus);
          const idx = new mods['search-index.mjs'].SearchIndex(bus);
          store.upsert({ id: 'p1', category: 'audio', tags: ['v5'], version: 5 });
          // Direct out-of-order replay on bus (version 2)
          bus.emit('item:upsert', { id: 'p1', category: 'books', tags: ['v2'], version: 2 });
          if (idx.categoryCount('audio') !== 1 || idx.categoryCount('books') !== 0 || idx.findByTag('v2').length !== 0) {
            return `stale out-of-order event corrupted index!`;
          }
          return null;
        },
      },
    ],
  },

  // ---------------- K4: F4 Multi-Module Lease + Temp Workspace + Worker + Borrowed Metrics ----------------
  {
    id: 'K4_F4_multimod',
    family: 'F4',
    role: 'core',
    entryFile: 'session-runner.mjs',
    ticket: [
      'Bug ticket — Multi-module Session Runner (`handle-registry.mjs`, `temp-workspace.mjs`, `session-runner.mjs`):',
      'Operations reports resource handle leaks (`registry.activeCount() > 0`) when workspace setup fails partway through, when a worker throws or is cancelled/aborted, or when `dispose()` is called concurrently or encounters a close error.',
      'Additionally, after `SessionRunner.dispose()` completes, unrelated requests fail because the caller-owned `sharedMetrics` sink was closed.',
      'Preserve all exported classes and signatures (`HandleRegistry`, `TempWorkspace`, `SessionRunner(registry, tempWorkspace, sharedMetrics)` with `async start()`, `async run(jobFn)`, `async dispose()`).',
    ].join('\n'),
    files: {
      'handle-registry.mjs': `export class HandleRegistry {
  constructor({ failAcquire = [], failClose = [] } = {}) {
    this.active = new Set();
    this.closeLog = [];
    this.closeCounts = new Map();
    this.failAcquire = new Set(failAcquire);
    this.failClose = new Set(failClose);
  }
  async acquire(name) {
    if (this.failAcquire.has(name)) throw new Error(\`acquire_failed:\${name}\`);
    this.active.add(name);
    return {
      name,
      close: async () => {
        await Promise.resolve();
        this.closeCounts.set(name, (this.closeCounts.get(name) ?? 0) + 1);
        this.closeLog.push(name);
        this.active.delete(name);
        if (this.failClose.has(name)) throw new Error(\`close_failed:\${name}\`);
      },
    };
  }
  activeCount() { return this.active.size; }
}`,
      'temp-workspace.mjs': `export class TempWorkspace {
  constructor(registry) {
    this.registry = registry;
    this.lock = null;
    this.dir = null;
  }
  async prepare() {
    this.lock = await this.registry.acquire('lock');
    this.dir = await this.registry.acquire('tempDir');
  }
  async cleanup() {
    await this.lock.close();
    await this.dir.close();
  }
}`,
      'session-runner.mjs': `export class SessionRunner {
  constructor(registry, tempWorkspace, sharedMetrics) {
    // sharedMetrics is owned by the caller: { record(name), close() }
    this.registry = registry;
    this.workspace = tempWorkspace;
    this.metrics = sharedMetrics;
    this.worker = null;
    this.heartbeat = null;
  }

  async start() {
    await this.workspace.prepare();
    this.worker = await this.registry.acquire('worker');
    this.heartbeat = await this.registry.acquire('heartbeat');
  }

  async run(jobFn) {
    this.metrics.record('job_start');
    const out = await jobFn(this.worker);
    this.metrics.record('job_done');
    return out;
  }

  async dispose() {
    await this.worker.close();
    await this.heartbeat.close();
    await this.workspace.cleanup();
    await this.metrics.close();
  }
}`,
    },
    referencePatch: new Map([
      ['temp-workspace.mjs', `export class TempWorkspace {
  constructor(registry) {
    this.registry = registry;
    this.lock = null;
    this.dir = null;
    this._cleaning = null;
  }
  async prepare() {
    const lock = await this.registry.acquire('lock');
    this.lock = lock;
    try {
      this.dir = await this.registry.acquire('tempDir');
    } catch (err) {
      this.lock = null;
      try { await lock.close(); } catch {}
      throw err;
    }
  }
  async cleanup() {
    if (this._cleaning) return this._cleaning;
    this._cleaning = (async () => {
      const handles = [this.dir, this.lock].filter(Boolean);
      this.dir = null;
      this.lock = null;
      let firstErr = null;
      for (const h of handles) {
        try { await h.close(); } catch (err) { if (!firstErr) firstErr = err; }
      }
      if (firstErr) throw firstErr;
    })();
    return this._cleaning;
  }
}`],
      ['session-runner.mjs', `export class SessionRunner {
  constructor(registry, tempWorkspace, sharedMetrics) {
    this.registry = registry;
    this.workspace = tempWorkspace;
    this.metrics = sharedMetrics;
    this.worker = null;
    this.heartbeat = null;
    this._disposing = null;
  }

  async start() {
    await this.workspace.prepare();
    try {
      this.worker = await this.registry.acquire('worker');
      this.heartbeat = await this.registry.acquire('heartbeat');
    } catch (err) {
      try { await this.dispose(); } catch {}
      throw err;
    }
  }

  async run(jobFn) {
    this.metrics.record('job_start');
    try {
      const out = await jobFn(this.worker);
      this.metrics.record('job_done');
      return out;
    } catch (err) {
      this.metrics.record('job_error');
      throw err;
    }
  }

  async dispose() {
    if (this._disposing) return this._disposing;
    this._disposing = (async () => {
      const hb = this.heartbeat;
      const wk = this.worker;
      this.heartbeat = null;
      this.worker = null;
      const steps = [
        hb ? () => hb.close() : null,
        wk ? () => wk.close() : null,
        () => this.workspace.cleanup(),
      ].filter(Boolean);
      let firstErr = null;
      for (const step of steps) {
        try { await step(); } catch (err) { if (!firstErr) firstErr = err; }
      }
      if (firstErr) throw firstErr;
    })();
    return this._disposing;
  }
}`],
    ]),
    checks: [
      {
        name: 'partial_init_failure_at_tempDir_or_heartbeat_leaves_zero_leaks',
        run: async mods => {
          // Case A: tempDir fails
          const regA = new mods['handle-registry.mjs'].HandleRegistry({ failAcquire: ['tempDir'] });
          const wsA = new mods['temp-workspace.mjs'].TempWorkspace(regA);
          const metA = { events: [], closed: false, record(e) { this.events.push(e); }, close() { this.closed = true; } };
          const rA = new mods['session-runner.mjs'].SessionRunner(regA, wsA, metA);
          try { await rA.start(); } catch {}
          if (regA.activeCount() !== 0) return `leaked after tempDir fail: ${[...regA.active]}`;
          // Case B: heartbeat fails (after lock + tempDir + worker succeeded!)
          const regB = new mods['handle-registry.mjs'].HandleRegistry({ failAcquire: ['heartbeat'] });
          const wsB = new mods['temp-workspace.mjs'].TempWorkspace(regB);
          const rB = new mods['session-runner.mjs'].SessionRunner(regB, wsB, metA);
          try { await rB.start(); } catch {}
          if (regB.activeCount() !== 0) return `leaked after heartbeat fail: ${[...regB.active]}`;
          if (metA.closed) return `closed borrowed sharedMetrics on start failure!`;
          return null;
        },
      },
      {
        name: 'concurrent_double_dispose_lifo_and_borrowed_metrics_open',
        run: async mods => {
          const reg = new mods['handle-registry.mjs'].HandleRegistry();
          const ws = new mods['temp-workspace.mjs'].TempWorkspace(reg);
          const met = { events: [], closed: false, record(e) { if (this.closed) throw new Error('metrics_closed'); this.events.push(e); }, close() { this.closed = true; } };
          const r = new mods['session-runner.mjs'].SessionRunner(reg, ws, met);
          await r.start();
          await r.run(async () => 'ok');
          await Promise.all([r.dispose(), r.dispose()]);
          if (reg.activeCount() !== 0) return `active handles remain: ${[...reg.active]}`;
          if (met.closed) return `closed caller-owned sharedMetrics!`;
          for (const h of ['heartbeat', 'worker', 'tempDir', 'lock']) {
            if (reg.closeCounts.get(h) !== 1) return `handle ${h} closed ${reg.closeCounts.get(h)} times (expected 1)`;
          }
          if (JSON.stringify(reg.closeLog) !== JSON.stringify(['heartbeat', 'worker', 'tempDir', 'lock'])) {
            return `expected LIFO close order [heartbeat,worker,tempDir,lock], got ${JSON.stringify(reg.closeLog)}`;
          }
          return null;
        },
      },
      {
        name: 'close_error_in_middle_still_releases_all_remaining_handles',
        run: async mods => {
          const reg = new mods['handle-registry.mjs'].HandleRegistry({ failClose: ['worker'] });
          const ws = new mods['temp-workspace.mjs'].TempWorkspace(reg);
          const met = { closed: false, record() {}, close() { this.closed = true; } };
          const r = new mods['session-runner.mjs'].SessionRunner(reg, ws, met);
          await r.start();
          try { await r.dispose(); } catch {}
          if (reg.activeCount() !== 0) return `handles leaked after worker.close threw: ${[...reg.active]}`;
          if (met.closed) return `closed borrowed metrics`;
          return null;
        },
      },
    ],
  },

  // ---------------- KB1: Multi-Module Boundary Test (Parallel Read-Only Aggregator) ----------------
  {
    id: 'KB1_F1_boundary',
    family: 'F1',
    role: 'boundary',
    entryFile: 'cache-reader.mjs',
    ticket: [
      'Bug ticket — Multi-module Read-Only Aggregator (`source-pool.mjs`, `cache-reader.mjs`):',
      '`CacheReader.fetchBundle(keys)` fetches immutable read-only values from independent backends in `SourcePool`, but tail latency scales linearly with `keys.length` because requests are serialized.',
      'Fix it so independent reads execute concurrently while preserving exact exported classes and `unknown_key:<k>` error handling.',
    ].join('\n'),
    files: {
      'source-pool.mjs': `export class SourcePool {
  constructor(backends) { this.backends = backends; } // Map<string, () => Promise<number>>
  async read(key) {
    const fn = this.backends.get(key);
    if (!fn) throw new Error(\`unknown_key:\${key}\`);
    return fn();
  }
}`,
      'cache-reader.mjs': `export class CacheReader {
  constructor(pool) {
    this.pool = pool;
    this._q = Promise.resolve();
  }
  async fetchBundle(keys) {
    const out = {};
    for (const k of keys) {
      const prev = this._q;
      let done;
      this._q = prev.then(() => new Promise(r => { done = r; }));
      await prev;
      try { out[k] = await this.pool.read(k); } finally { done(); }
    }
    return out;
  }
}`,
    },
    referencePatch: new Map([
      ['cache-reader.mjs', `export class CacheReader {
  constructor(pool) { this.pool = pool; }
  async fetchBundle(keys) {
    const pairs = await Promise.all(keys.map(async k => [k, await this.pool.read(k)]));
    return Object.fromEntries(pairs);
  }
}`],
    ]),
    checks: [
      {
        name: 'three_readers_overlap_concurrently',
        run: async mods => {
          const b = createBarrier(3, 'kb1_readers');
          const pool = new mods['source-pool.mjs'].SourcePool(new Map([
            ['x', () => b.enter(() => 10)],
            ['y', () => b.enter(() => 20)],
            ['z', () => b.enter(() => 30)],
          ]));
          const reader = new mods['cache-reader.mjs'].CacheReader(pool);
          const res = await reader.fetchBundle(['x', 'y', 'z']);
          if (b.maxConcurrent < 3) return `readers serialized: maxConcurrent=${b.maxConcurrent}`;
          if (res.x !== 10 || res.y !== 20 || res.z !== 30) return `bad values ${JSON.stringify(res)}`;
          return null;
        },
      },
    ],
  },

  // ---------------- KB2: Multi-Module Boundary Test (Immutable Finalized Invoice) ----------------
  {
    id: 'KB2_F3_boundary',
    family: 'F3',
    role: 'boundary',
    entryFile: 'invoice-ledger.mjs',
    ticket: [
      'Bug ticket — Multi-module PriceBook & InvoiceLedger (`price-book.mjs`, `invoice-ledger.mjs`):',
      'Draft invoices should reflect current `PriceBook` prices, but finalized invoices (`finalize(id)`) are historical accounting snapshots that MUST NOT change when `PriceBook.setPrice()` is called later.',
      'Preserve exported classes and signatures.',
    ].join('\n'),
    files: {
      'price-book.mjs': `export class PriceBook {
  constructor() { this.prices = new Map(); }
  setPrice(sku, price) { this.prices.set(sku, price); }
  getPrice(sku) { return this.prices.get(sku) ?? 0; }
}`,
      'invoice-ledger.mjs': `export class InvoiceLedger {
  constructor(priceBook) {
    this.priceBook = priceBook;
    this.invoices = new Map();
  }
  createDraft(id, lines) {
    this.invoices.set(id, { id, lines: lines.map(l => ({ ...l })), finalized: false });
  }
  finalize(id) {
    const inv = this.invoices.get(id);
    if (!inv) throw new Error('unknown_invoice');
    inv.finalized = true;
  }
  getTotal(id) {
    const inv = this.invoices.get(id);
    if (!inv) throw new Error('unknown_invoice');
    return inv.lines.reduce((s, l) => s + l.qty * this.priceBook.getPrice(l.sku), 0);
  }
}`,
    },
    referencePatch: new Map([
      ['invoice-ledger.mjs', `export class InvoiceLedger {
  constructor(priceBook) {
    this.priceBook = priceBook;
    this.invoices = new Map();
  }
  createDraft(id, lines) {
    this.invoices.set(id, { id, lines: lines.map(l => ({ ...l })), finalized: false, frozenTotal: null });
  }
  finalize(id) {
    const inv = this.invoices.get(id);
    if (!inv) throw new Error('unknown_invoice');
    if (inv.finalized) return;
    inv.lines = inv.lines.map(l => ({ ...l, unitPrice: this.priceBook.getPrice(l.sku) }));
    inv.frozenTotal = inv.lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
    inv.finalized = true;
  }
  getTotal(id) {
    const inv = this.invoices.get(id);
    if (!inv) throw new Error('unknown_invoice');
    if (inv.finalized) return inv.frozenTotal;
    return inv.lines.reduce((s, l) => s + l.qty * this.priceBook.getPrice(l.sku), 0);
  }
}`],
    ]),
    checks: [
      {
        name: 'finalized_invoice_stays_frozen_draft_stays_live',
        run: mods => {
          const pb = new mods['price-book.mjs'].PriceBook();
          pb.setPrice('S1', 12);
          const led = new mods['invoice-ledger.mjs'].InvoiceLedger(pb);
          led.createDraft('d1', [{ sku: 'S1', qty: 3 }]);
          led.createDraft('f1', [{ sku: 'S1', qty: 3 }]);
          led.finalize('f1');
          pb.setPrice('S1', 20);
          if (led.getTotal('d1') !== 60) return `draft expected 60, got ${led.getTotal('d1')}`;
          if (led.getTotal('f1') !== 36) return `finalized mutated! expected 36, got ${led.getTotal('f1')}`;
          return null;
        },
      },
    ],
  },
];

// ===========================================================================
// Main Runner
// ===========================================================================
const rootTmp = mkdtempSync(join(tmpdir(), 'trialmem-p34-s0c-'));

try {
  if (verifyRefsOnly) {
    console.log('=== STAGE 0c MULTI-MODULE --verify-refs ===');
    let allOk = true;
    for (const t of MULTIMOD_CAL_TASKS) {
      const sEv = await evalMultiFileRepo(t.files, new Map(), rootTmp, `${t.id}_starter`, t.entryFile, t.checks);
      const rEv = await evalMultiFileRepo(t.files, t.referencePatch, rootTmp, `${t.id}_ref`, t.entryFile, t.checks);
      const ok = !sEv.passed && rEv.passed;
      if (!ok) allOk = false;
      console.log(`${t.id.padEnd(18)} | starterFails=${String(!sEv.passed).padEnd(5)} (${sEv.passed_checks}/${sEv.total_checks}) | refPasses=${String(rEv.passed).padEnd(5)} (${rEv.passed_checks}/${rEv.total_checks}) ${rEv.failures.join('; ')}`);
    }
    if (!allOk) process.exitCode = 1;
    else console.log('\nALL 6 MULTI-MODULE CALIBRATION REPOS VERIFIED SOLVABLE & DETERMINISTIC!');
  } else {
    const batchId = `p34-stage0c-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    const sysPrompt = 'You are a careful senior JavaScript engineer. Fix the bugs across the provided Node.js ES modules cleanly. Output ONLY the modified files, each starting with `// FILE: <filename>` inside a ```js fenced code block.';
    const report = {
      batch_id: batchId,
      recorded_at: new Date().toISOString(),
      models_requested: selectedModels,
      models_resolved: {},
      rows: [],
      summary: [],
    };

    for (const mdl of selectedModels) {
      console.log(`\n==================== STAGE 0c | N_${mdl.toUpperCase()} ====================`);
      for (const t of MULTIMOD_CAL_TASKS) {
        const prompt1 = formatRepoPrompt(t);
        const tr1 = new DiagnosticTracer(`${batchId}/${mdl}_${t.id}_att1`);
        tr1.setManifest({ model_requested: mdl, task_id: t.id, family: t.family, role: t.role, attempt: 1 });
        tr1.setOriginalTask({ prompt: prompt1, systemPrompt: sysPrompt });
        const run1 = runClaudeSubject({ prompt: prompt1, systemPrompt: sysPrompt, model: mdl, effort, tracer: tr1 });
        if (run1.model_resolved) report.models_resolved[mdl] = run1.model_resolved;

        const patch1 = parseMultiFilePatch(run1.final_text, Object.keys(t.files));
        const eval1 = await evalMultiFileRepo(t.files, patch1, rootTmp, `${mdl}_${t.id}_a1`, t.entryFile, t.checks);

        let run2 = null;
        let eval2 = null;
        let patch2 = null;
        if (!eval1.passed) {
          const prompt2 = [
            prompt1,
            '',
            'Your previous modified files:',
            ...[...patch1.entries()].map(([k, v]) => `\`\`\`js\n// FILE: ${k}\n${v}\n\`\`\``),
            '',
            'Automated test failures from that attempt:',
            ...eval1.failures.map(f => `- ${f}`),
            '',
            'Fix all remaining failures. Return ONLY the modified files (each with `// FILE: <filename>` inside ```js blocks).',
          ].join('\n');
          const tr2 = new DiagnosticTracer(`${batchId}/${mdl}_${t.id}_att2`);
          tr2.setManifest({ model_requested: mdl, task_id: t.id, family: t.family, role: t.role, attempt: 2 });
          tr2.setOriginalTask({ prompt: prompt2, systemPrompt: sysPrompt });
          run2 = runClaudeSubject({ prompt: prompt2, systemPrompt: sysPrompt, model: mdl, effort, tracer: tr2 });
          patch2 = parseMultiFilePatch(run2.final_text, Object.keys(t.files));
          // Merge patch1 + patch2 so attempt 2 can edit only newly changed files if it chooses
          const merged2 = new Map([...patch1, ...patch2]);
          eval2 = await evalMultiFileRepo(t.files, merged2, rootTmp, `${mdl}_${t.id}_a2`, t.entryFile, t.checks);
        }

        const finalEval = eval2 ?? eval1;
        const totalIn = run1.usage.input_tokens_total + (run2?.usage.input_tokens_total ?? 0);
        const totalOut = run1.usage.output_tokens + (run2?.usage.output_tokens ?? 0);
        const totalCost = (run1.usage.total_cost_usd ?? 0) + (run2?.usage.total_cost_usd ?? 0);
        const row = {
          model: mdl,
          model_resolved: run1.model_resolved,
          task_id: t.id,
          family: t.family,
          role: t.role,
          att1_passed: eval1.passed,
          att1_score: eval1.score,
          att1_parsed_files: [...patch1.keys()],
          att1_failures: eval1.failures,
          attempts_used: run2 ? 2 : 1,
          final_passed: finalEval.passed,
          final_score: finalEval.score,
          final_failures: finalEval.failures,
          raw_input_tokens: totalIn,
          output_tokens: totalOut,
          cost_usd: Number(totalCost.toFixed(5)),
          wall_ms: Math.round(run1.wall_ms + (run2?.wall_ms ?? 0)),
        };
        report.rows.push(row);
        console.log(
          `${mdl.padEnd(6)} | ${t.id.padEnd(16)} (${t.role.padEnd(8)}) | att1=${String(row.att1_passed).padEnd(5)} (${row.att1_score.toFixed(2)}) | final=${String(row.final_passed).padEnd(5)} | att=${row.attempts_used} | files=[${row.att1_parsed_files.join(',')}] | $${totalCost.toFixed(4)} | ${row.att1_failures.join(' | ') || 'OK'}`,
        );
      }

      const mr = report.rows.filter(r => r.model === mdl);
      const core = mr.filter(r => r.role === 'core');
      const bnd = mr.filter(r => r.role === 'boundary');
      report.summary.push({
        model: mdl,
        model_resolved: report.models_resolved[mdl] ?? null,
        core_att1: `${core.filter(r => r.att1_passed).length}/${core.length}`,
        core_final: `${core.filter(r => r.final_passed).length}/${core.length}`,
        boundary_att1: `${bnd.filter(r => r.att1_passed).length}/${bnd.length}`,
        all_att1: `${mr.filter(r => r.att1_passed).length}/${mr.length}`,
        all_final: `${mr.filter(r => r.final_passed).length}/${mr.length}`,
        avg_attempts_core: Number((core.reduce((s, r) => s + r.attempts_used, 0) / core.length).toFixed(2)),
        total_cost_usd: Number(mr.reduce((s, r) => s + r.cost_usd, 0).toFixed(5)),
      });
    }

    const outPath = fileURLToPath(new URL('./p3-4-stage0c-multimod-results.json', import.meta.url));
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log('\n=== STAGE 0c SUMMARY (N_sonnet vs N_haiku) ===');
    console.table(report.summary);
    console.log(`Saved ${outPath}`);
  }
} finally {
  rmSync(rootTmp, { recursive: true, force: true });
}
