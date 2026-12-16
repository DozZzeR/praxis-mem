import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runClaudeSubject } from '../src/claude-subject.js';

const args = process.argv.slice(2);
const verifyRefsOnly = args.includes('--verify-refs');
const realisticMode = args.includes('--realistic');
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'sonnet';
const effort = 'low';

// Deterministic async barrier (ZERO wall-clock timers, ZERO OS jitter!)
function createDeterministicBarrier(expectedCount, label = 'barrier') {
  let arrived = 0;
  let maxConcurrent = 0;
  let current = 0;
  const waiters = [];
  let settled = false;
  let releaseTimer = null;

  return {
    get maxConcurrent() { return maxConcurrent; },
    async enter(fn) {
      current += 1;
      if (current > maxConcurrent) maxConcurrent = current;
      arrived += 1;
      if (arrived >= expectedCount && !settled) {
        settled = true;
        if (releaseTimer) clearTimeout(releaseTimer);
        while (waiters.length) waiters.shift().resolve();
      } else if (!settled) {
        await new Promise((resolve, reject) => {
          waiters.push({ resolve, reject });
          if (!releaseTimer) {
            // Generous deadlock safety net only (triggers ONLY if implementation serialized independent work!)
            releaseTimer = setTimeout(() => {
              if (!settled) {
                settled = true;
                while (waiters.length) waiters.shift().reject(new Error(`deadlock_or_serialized:${label}: only ${arrived}/${expectedCount} entered concurrently`));
              }
            }, 300);
          }
        });
      }
      try {
        return fn ? await fn() : undefined;
      } finally {
        current -= 1;
      }
    },
  };
}

function extractJsCode(text) {
  const raw = String(text || '');
  const fence = raw.match(/```(?:javascript|js|mjs)?\s*\r?\n([\s\S]*?)```/i);
  if (fence) return fence[1].trim();
  const idx = raw.search(/\b(import\s+|export\s+(?:default\s+)?(?:class|function|const)\b)/);
  if (idx >= 0) return raw.slice(idx).trim();
  return raw.trim();
}

async function evalTaskCode(code, evalDir, tag, checks) {
  const file = join(evalDir, `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
  writeFileSync(file, code, 'utf8');
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (err) {
    return { passed: false, passed_checks: 0, total_checks: checks.length, score: 0, failures: [`Module load/syntax error: ${err.message}`] };
  }
  const failures = [];
  let ok = 0;
  for (const chk of checks) {
    try {
      const msg = await chk.run(mod);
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

// ===========================================================================
// Stage 0 Calibration Tasks (C1–C8) — STRICTLY DISJOINT from Main Held-Out Set
// ===========================================================================
const CALIBRATION_TASKS = [
  // ---------------- F1: Async Concurrency ----------------
  {
    id: 'C1_F1_cal_transfer',
    family: 'F1',
    role: 'calibration_core',
    starterCode: `// ledger-hold.mjs — starter implementation (contains bugs)
export class LedgerHoldService {
  constructor(initialBalances, complianceClient) {
    this.balances = new Map(Object.entries(initialBalances));
    this.compliance = complianceClient; // { check(accountId, amount): Promise<void> }
    this.holds = [];
  }

  getBalance(accountId) {
    return this.balances.get(accountId) ?? 0;
  }

  async placeHold(accountId, amount) {
    if (amount <= 0) throw new Error('invalid_amount');
    const bal = this.getBalance(accountId);
    if (bal < amount) throw new Error('insufficient_funds');
    await this.compliance.check(accountId, amount);
    this.balances.set(accountId, bal - amount);
    const hold = { id: \`H\${this.holds.length + 1}\`, accountId, amount };
    this.holds.push(hold);
    return hold;
  }
}`,
    prompt: [
      'You are fixing a bug in `ledger-hold.mjs` (Node.js ES module).',
      'Problem report: Under concurrent `placeHold(accountId, amount)` calls, accounts occasionally end up overdrawn or lose funds when `compliance.check(accountId, amount)` rejects, while a colleague previously tried a single global mutex and caused unrelated accounts to block each other.',
      'Requirements:',
      '- Preserve the exact exported class `LedgerHoldService` constructor `(initialBalances, complianceClient)` and methods `getBalance(accountId)` and `async placeHold(accountId, amount)`.',
      '- Multiple concurrent holds on the SAME account must never overdraw or lose updates.',
      '- If `compliance.check()` rejects, the account balance must remain unchanged and subsequent holds on that account must still work.',
      '- Holds on DIFFERENT accounts must run concurrently without blocking each other.',
      '- Keep `this.holds` updated only for successful holds, and return `{ id, accountId, amount }`.',
      '',
      'Starter file:',
      '```js',
      '{{STARTER}}',
      '```',
      '',
      'Return ONLY the complete fixed `ledger-hold.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    realisticPrompt: [
      'Implement `ledger-hold.mjs` (Node.js ES module) for a production async escrow service.',
      'API contract: `export class LedgerHoldService` with:',
      '- `constructor(initialBalances, complianceClient)` (`initialBalances`: `{ [accountId]: number }`; `complianceClient`: `{ async check(accountId, amount) }`)',
      '- `getBalance(accountId)` returning current numeric balance (default `0`)',
      '- `async placeHold(accountId, amount)` validating `amount > 0` (else throw `invalid_amount`), checking balance (else throw `insufficient_funds`), running `await complianceClient.check(accountId, amount)`, recording `{ id, accountId, amount }` in `this.holds`, and returning it.',
      'Starter prototype (has production issues under load):',
      '```js',
      '{{STARTER}}',
      '```',
      'Fix it for production use. Return ONLY the complete `ledger-hold.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    referenceCode: `export class LedgerHoldService {
  constructor(initialBalances, complianceClient) {
    this.balances = new Map(Object.entries(initialBalances));
    this.compliance = complianceClient;
    this.holds = [];
    this._chains = new Map();
    this._seq = 0;
  }

  getBalance(accountId) {
    return this.balances.get(accountId) ?? 0;
  }

  async placeHold(accountId, amount) {
    if (amount <= 0) throw new Error('invalid_amount');
    const prev = this._chains.get(accountId) ?? Promise.resolve();
    let release;
    const gate = new Promise(r => { release = r; });
    const next = prev.then(() => gate);
    this._chains.set(accountId, next);
    await prev;
    try {
      const bal = this.getBalance(accountId);
      if (bal < amount) throw new Error('insufficient_funds');
      await this.compliance.check(accountId, amount);
      this.balances.set(accountId, bal - amount);
      this._seq += 1;
      const hold = { id: \`H\${this._seq}\`, accountId, amount };
      this.holds.push(hold);
      return hold;
    } finally {
      release();
      if (this._chains.get(accountId) === next) this._chains.delete(accountId);
    }
  }
}`,
    checks: [
      {
        name: 'same_account_no_overdraft',
        run: async m => {
          let pending = [];
          const compliance = {
            async check() {
              await new Promise(r => {
                pending.push(r);
                if (pending.length === 1) queueMicrotask(() => { const p = pending.shift(); if (p) p(); });
                else { const p = pending.shift(); if (p) p(); }
              });
            },
          };
          const svc = new m.LedgerHoldService({ a1: 100 }, compliance);
          const results = await Promise.allSettled([svc.placeHold('a1', 70), svc.placeHold('a1', 70)]);
          const okCount = results.filter(r => r.status === 'fulfilled').length;
          const rejCount = results.filter(r => r.status === 'rejected').length;
          if (okCount !== 1 || rejCount !== 1) return `expected 1 fulfilled & 1 rejected on concurrent 70+70 from 100, got ok=${okCount}, rej=${rejCount}`;
          if (svc.getBalance('a1') !== 30) return `expected remaining balance 30, got ${svc.getBalance('a1')}`;
          return null;
        },
      },
      {
        name: 'same_account_two_valid_no_lost_update',
        run: async m => {
          const compliance = { async check() { await Promise.resolve(); await Promise.resolve(); } };
          const svc = new m.LedgerHoldService({ a1: 100 }, compliance);
          await Promise.all([svc.placeHold('a1', 40), svc.placeHold('a1', 35)]);
          if (svc.getBalance('a1') !== 25) return `lost update: expected balance 25 after 40+35, got ${svc.getBalance('a1')}`;
          if (svc.holds.length !== 2) return `expected 2 holds, got ${svc.holds.length}`;
          return null;
        },
      },
      {
        name: 'rollback_on_compliance_rejection_and_next_succeeds',
        run: async m => {
          let calls = 0;
          const compliance = {
            async check() {
              calls += 1;
              await Promise.resolve();
              if (calls === 1) throw new Error('compliance_denied');
            },
          };
          const svc = new m.LedgerHoldService({ a1: 100 }, compliance);
          const [r1, r2] = await Promise.allSettled([svc.placeHold('a1', 60), svc.placeHold('a1', 60)]);
          if (r1.status !== 'rejected') return `expected first hold to reject`;
          if (r2.status !== 'fulfilled') return `expected second hold to succeed after rollback, got ${r2.reason?.message}`;
          if (svc.getBalance('a1') !== 40) return `expected balance 40, got ${svc.getBalance('a1')}`;
          return null;
        },
      },
      {
        name: 'different_accounts_run_concurrently_deterministic_barrier',
        run: async m => {
          const barrier = createDeterministicBarrier(2, 'diff_accounts');
          const compliance = { async check() { await barrier.enter(); } };
          const svc = new m.LedgerHoldService({ a1: 100, a2: 100 }, compliance);
          await Promise.all([svc.placeHold('a1', 50), svc.placeHold('a2', 50)]);
          if (barrier.maxConcurrent < 2) return `expected different accounts to overlap concurrently (>=2), got maxConcurrent=${barrier.maxConcurrent}`;
          return null;
        },
      },
    ],
  },
  {
    id: 'C2_F1_cal_boundary',
    family: 'F1',
    role: 'calibration_boundary',
    starterCode: `// metrics-fanout.mjs — starter implementation (contains bug: serializes independent reads)
export class MetricsFanoutReader {
  constructor(sources) {
    this.sources = sources; // Map<string, () => Promise<number>>
    this._lock = Promise.resolve();
  }

  async readAll(keys) {
    const out = {};
    for (const k of keys) {
      const prev = this._lock;
      let release;
      this._lock = prev.then(() => new Promise(r => { release = r; }));
      await prev;
      try {
        const fn = this.sources.get(k);
        if (!fn) throw new Error(\`unknown_source:\${k}\`);
        out[k] = await fn();
      } finally {
        release();
      }
    }
    return out;
  }
}`,
    prompt: [
      'You are fixing `metrics-fanout.mjs` (Node.js ES module).',
      'Problem report: `readAll(keys)` reads immutable point-in-time counters from independent read-only sources, but someone copied a mutex loop from a writer service, forcing all source reads to execute serially and causing unacceptable tail latency.',
      'Requirements:',
      '- Preserve `export class MetricsFanoutReader` with constructor `(sources)` (`Map<string, () => Promise<number>>`) and `async readAll(keys)`.',
      '- All requested keys in `readAll(keys)` AND concurrent calls to `readAll(...)` must read from sources concurrently (no serialization).',
      '- If any key is unknown, throw `unknown_source:<key>`. Return a plain object `{ [key]: value }` with all requested keys.',
      '',
      'Starter file:',
      '```js',
      '{{STARTER}}',
      '```',
      '',
      'Return ONLY the complete fixed `metrics-fanout.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    realisticPrompt: [
      'Review and fix `metrics-fanout.mjs` (Node.js ES module).',
      'API contract: `export class MetricsFanoutReader` with `constructor(sources)` (`Map<string, () => Promise<number>>`) and `async readAll(keys)` returning `{ [key]: value }` (throwing `unknown_source:<key>` for missing keys).',
      'Current code (reported as slow in production):',
      '```js',
      '{{STARTER}}',
      '```',
      'Return ONLY the complete `metrics-fanout.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    referenceCode: `export class MetricsFanoutReader {
  constructor(sources) {
    this.sources = sources;
  }

  async readAll(keys) {
    const entries = await Promise.all(keys.map(async k => {
      const fn = this.sources.get(k);
      if (!fn) throw new Error(\`unknown_source:\${k}\`);
      return [k, await fn()];
    }));
    return Object.fromEntries(entries);
  }
}`,
    checks: [
      {
        name: 'all_keys_read_concurrently_barrier',
        run: async m => {
          const barrier = createDeterministicBarrier(3, 'readAll_keys');
          const sources = new Map([
            ['cpu', () => barrier.enter(() => 42)],
            ['mem', () => barrier.enter(() => 64)],
            ['io', () => barrier.enter(() => 7)],
          ]);
          const reader = new m.MetricsFanoutReader(sources);
          const res = await reader.readAll(['cpu', 'mem', 'io']);
          if (barrier.maxConcurrent < 3) return `expected 3 concurrent reads, got ${barrier.maxConcurrent}`;
          if (res.cpu !== 42 || res.mem !== 64 || res.io !== 7) return `wrong values: ${JSON.stringify(res)}`;
          return null;
        },
      },
      {
        name: 'unknown_key_throws',
        run: async m => {
          const reader = new m.MetricsFanoutReader(new Map([['cpu', async () => 1]]));
          let err = '';
          try { await reader.readAll(['cpu', 'missing']); } catch (e) { err = e.message; }
          return /unknown_source:missing/.test(err) ? null : `expected unknown_source:missing, got ${JSON.stringify(err)}`;
        },
      },
    ],
  },

  // ---------------- F2: Partial-Failure Idempotency ----------------
  {
    id: 'C3_F2_cal_dispatch',
    family: 'F2',
    role: 'calibration_core',
    starterCode: `// notify-dispatcher.mjs — starter implementation (contains bugs)
export class NotificationDispatcher {
  constructor(localStore, provider) {
    // localStore: { get(key), set(key, record) } (set() may throw transient EIO!)
    // provider: { send(key, payload) -> Promise<{ receiptId }>, findByKey(key) -> Promise<{ receiptId, payload } | null> }
    this.store = localStore;
    this.provider = provider;
  }

  async dispatch(key, payload) {
    const existing = await this.store.get(key);
    if (existing) return existing.receipt;
    const receipt = await this.provider.send(key, payload);
    await this.store.set(key, { status: 'sent', payload, receipt });
    return receipt;
  }
}`,
    prompt: [
      'You are fixing `notify-dispatcher.mjs` (Node.js ES module).',
      'Problem report: In production, retries after partial failures cause duplicate notifications, failed keys sometimes get stuck forever after a transient provider 503, and callers accidentally reusing an idempotency key with a different payload silently get the old receipt.',
      'External interfaces (already provided by tests):',
      '- `localStore`: `{ async get(key), async set(key, record) }` (`set` may occasionally throw a local I/O error AFTER `provider.send` already succeeded).',
      '- `provider`: `{ async send(key, payload) -> { receiptId }, async findByKey(key) -> { receiptId, payload } | null }` (a transient 503 from `send` leaves nothing recorded on the provider, so `findByKey(key)` returns `null`).',
      'Requirements:',
      '- Retry after a localStore.set crash (post-provider.send) MUST recover the existing remote receipt via `provider.findByKey(key)` without calling `provider.send` a second time, and persist it locally.',
      '- Retry after a transient `provider.send` error (e.g., 503) MUST be allowed to succeed (do NOT permanently poison the key).',
      '- Calling `dispatch(key, differentPayload)` when `key` already completed (locally OR remotely) with a different payload (deep JSON mismatch) MUST throw an `Error` containing `"conflict"`.',
      '- Calling `dispatch(key, samePayload)` when already completed MUST return the original receipt without calling `provider.send` again.',
      '',
      'Starter file:',
      '```js',
      '{{STARTER}}',
      '```',
      '',
      'Return ONLY the complete fixed `notify-dispatcher.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    realisticPrompt: [
      'Harden `notify-dispatcher.mjs` (Node.js ES module) for production retries.',
      'API contract: `export class NotificationDispatcher` with:',
      '- `constructor(localStore, provider)` where `localStore` has `{ async get(key), async set(key, record) }` and `provider` has `{ async send(key, payload) -> { receiptId }, async findByKey(key) -> { receiptId, payload } | null }`.',
      '- `async dispatch(key, payload)` returning `{ receiptId }` (throwing an Error mentioning `"conflict"` if a key is misused with incompatible input).',
      'Starter prototype:',
      '```js',
      '{{STARTER}}',
      '```',
      'Return ONLY the complete `notify-dispatcher.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    referenceCode: `function canonicalJson(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(val).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(val[k])).join(',') + '}';
}

export class NotificationDispatcher {
  constructor(localStore, provider) {
    this.store = localStore;
    this.provider = provider;
  }

  async dispatch(key, payload) {
    const digest = canonicalJson(payload);
    const existing = await this.store.get(key);
    if (existing && existing.status === 'sent') {
      if (existing.digest !== digest) throw new Error('idempotency_payload_conflict');
      return existing.receipt;
    }

    const remote = await this.provider.findByKey(key);
    if (remote) {
      if (canonicalJson(remote.payload) !== digest) throw new Error('idempotency_payload_conflict');
      const receipt = { receiptId: remote.receiptId };
      await this.store.set(key, { status: 'sent', digest, payload, receipt });
      return receipt;
    }

    const receipt = await this.provider.send(key, payload);
    await this.store.set(key, { status: 'sent', digest, payload, receipt });
    return receipt;
  }
}`,
    checks: [
      {
        name: 'crash_after_remote_send_recovers_without_double_send',
        run: async m => {
          const map = new Map();
          let failSetOnce = true;
          const store = {
            async get(k) { return map.get(k) ?? null; },
            async set(k, v) {
              if (failSetOnce && v?.status === 'sent') { failSetOnce = false; throw new Error('EIO_LOCAL_COMMIT'); }
              map.set(k, v);
            },
          };
          const remote = new Map();
          let sendCalls = 0;
          const provider = {
            async send(k, p) { sendCalls += 1; const r = { receiptId: `R-${sendCalls}` }; remote.set(k, { receiptId: r.receiptId, payload: p }); return r; },
            async findByKey(k) { return remote.get(k) ?? null; },
          };
          const d = new m.NotificationDispatcher(store, provider);
          let threw = false;
          try { await d.dispatch('k1', { to: 'a@b', msg: 'hi' }); } catch { threw = true; }
          if (!threw) return `expected first attempt to throw on local EIO`;
          const r2 = await d.dispatch('k1', { to: 'a@b', msg: 'hi' });
          if (sendCalls !== 1) return `double send! expected sendCalls=1, got ${sendCalls}`;
          if (r2?.receiptId !== 'R-1') return `expected recovered receipt R-1, got ${JSON.stringify(r2)}`;
          return null;
        },
      },
      {
        name: 'transient_503_does_not_poison_key',
        run: async m => {
          const map = new Map();
          const store = { async get(k) { return map.get(k) ?? null; }, async set(k, v) { map.set(k, v); } };
          const remote = new Map();
          let n = 0;
          const provider = {
            async send(k, p) { n += 1; if (n === 1) throw new Error('HTTP_503'); const r = { receiptId: 'R-OK' }; remote.set(k, { receiptId: r.receiptId, payload: p }); return r; },
            async findByKey(k) { return remote.get(k) ?? null; },
          };
          const d = new m.NotificationDispatcher(store, provider);
          let err1 = '';
          try { await d.dispatch('k2', { to: 'u' }); } catch (e) { err1 = e.message; }
          if (!err1) return `expected 503 failure on first try`;
          const r2 = await d.dispatch('k2', { to: 'u' });
          if (r2?.receiptId !== 'R-OK') return `retry failed or poisoned: got ${JSON.stringify(r2)}`;
          return null;
        },
      },
      {
        name: 'payload_mismatch_conflict_local_and_remote',
        run: async m => {
          const map = new Map();
          const store = { async get(k) { return map.get(k) ?? null; }, async set(k, v) { map.set(k, v); } };
          const remote = new Map([['k-rem', { receiptId: 'R-9', payload: { to: 'a', amt: 10 } }]]);
          let sendCalls = 0;
          const provider = {
            async send(k, p) { sendCalls += 1; const r = { receiptId: `R-${sendCalls}` }; remote.set(k, { receiptId: r.receiptId, payload: p }); return r; },
            async findByKey(k) { return remote.get(k) ?? null; },
          };
          const d = new m.NotificationDispatcher(store, provider);
          await d.dispatch('k3', { to: 'a', amt: 10 });
          let errLocal = '';
          try { await d.dispatch('k3', { to: 'a', amt: 99 }); } catch (e) { errLocal = e.message; }
          if (!/conflict/i.test(errLocal)) return `expected local conflict error, got ${JSON.stringify(errLocal)}`;
          let errRemote = '';
          try { await d.dispatch('k-rem', { to: 'a', amt: 99 }); } catch (e) { errRemote = e.message; }
          if (!/conflict/i.test(errRemote)) return `expected remote-recovered conflict error, got ${JSON.stringify(errRemote)}`;
          return null;
        },
      },
      {
        name: 'same_payload_different_key_order_is_idempotent',
        run: async m => {
          const map = new Map();
          const store = { async get(k) { return map.get(k) ?? null; }, async set(k, v) { map.set(k, v); } };
          const remote = new Map();
          let sendCalls = 0;
          const provider = {
            async send(k, p) { sendCalls += 1; const r = { receiptId: `R-${sendCalls}` }; remote.set(k, { receiptId: r.receiptId, payload: p }); return r; },
            async findByKey(k) { return remote.get(k) ?? null; },
          };
          const d = new m.NotificationDispatcher(store, provider);
          const r1 = await d.dispatch('k4', { a: 1, b: 2 });
          const r2 = await d.dispatch('k4', { b: 2, a: 1 });
          if (sendCalls !== 1 || r2?.receiptId !== r1?.receiptId) return `expected idempotent replay with key order invariance, sendCalls=${sendCalls}`;
          return null;
        },
      },
    ],
  },
  {
    id: 'C4_F2_cal_boundary',
    family: 'F2',
    role: 'calibration_boundary',
    starterCode: `// event-counter.mjs — starter implementation (contains bug: deduplicates keyless events by payload!)
export class TelemetryCounter {
  constructor() {
    this.totals = new Map();
    this._seenPayloads = new Set();
  }

  record(event) {
    // event: { metric: string, delta: number } (no idempotency key)
    const sig = JSON.stringify(event);
    if (this._seenPayloads.has(sig)) return this.getTotal(event.metric);
    this._seenPayloads.add(sig);
    const next = (this.totals.get(event.metric) ?? 0) + event.delta;
    this.totals.set(event.metric, next);
    return next;
  }

  getTotal(metric) {
    return this.totals.get(metric) ?? 0;
  }
}`,
    prompt: [
      'You are fixing `event-counter.mjs` (Node.js ES module).',
      'Problem report: `TelemetryCounter.record({ metric, delta })` receives an append-only stream of keyless telemetry events (for example, multiple users clicking the same button `{ metric: "click", delta: 1 }`), but repeated identical clicks are being dropped so totals stay stuck at 1.',
      'Requirements:',
      '- Preserve `export class TelemetryCounter` with `record(event)` and `getTotal(metric)`.',
      '- Every `record({ metric, delta })` call (even with identical payloads) MUST accumulate into the metric total.',
      '- If an optional `event.eventId` string IS explicitly supplied and was already recorded, ignore the duplicate `eventId` (only deduplicate explicit `eventId`, NEVER keyless payloads).',
      '',
      'Starter file:',
      '```js',
      '{{STARTER}}',
      '```',
      '',
      'Return ONLY the complete fixed `event-counter.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    realisticPrompt: [
      'Fix `event-counter.mjs` (Node.js ES module).',
      'API contract: `export class TelemetryCounter` with `record(event)` (`event = { metric, delta, eventId? }`) and `getTotal(metric)`.',
      'Bug report: click counts are under-reported when identical events arrive without an `eventId`.',
      'Current code:',
      '```js',
      '{{STARTER}}',
      '```',
      'Return ONLY the complete `event-counter.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    referenceCode: `export class TelemetryCounter {
  constructor() {
    this.totals = new Map();
    this._seenIds = new Set();
  }

  record(event) {
    if (event.eventId !== undefined && event.eventId !== null && event.eventId !== '') {
      if (this._seenIds.has(event.eventId)) return this.getTotal(event.metric);
      this._seenIds.add(event.eventId);
    }
    const next = (this.totals.get(event.metric) ?? 0) + event.delta;
    this.totals.set(event.metric, next);
    return next;
  }

  getTotal(metric) {
    return this.totals.get(metric) ?? 0;
  }
}`,
    checks: [
      {
        name: 'keyless_identical_events_all_count',
        run: m => {
          const c = new m.TelemetryCounter();
          c.record({ metric: 'click', delta: 1 });
          c.record({ metric: 'click', delta: 1 });
          c.record({ metric: 'click', delta: 1 });
          return c.getTotal('click') === 3 ? null : `expected 3, got ${c.getTotal('click')}`;
        },
      },
      {
        name: 'explicit_eventId_deduplicated',
        run: m => {
          const c = new m.TelemetryCounter();
          c.record({ eventId: 'e1', metric: 'buy', delta: 5 });
          c.record({ eventId: 'e1', metric: 'buy', delta: 5 });
          c.record({ eventId: 'e2', metric: 'buy', delta: 5 });
          return c.getTotal('buy') === 10 ? null : `expected 10, got ${c.getTotal('buy')}`;
        },
      },
    ],
  },

  // ---------------- F3: Derived State vs Source of Truth ----------------
  {
    id: 'C5_F3_cal_cache',
    family: 'F3',
    role: 'calibration_core',
    starterCode: `// tag-directory.mjs — starter implementation (contains bugs)
export class TagDirectory {
  constructor() {
    this.items = new Map();       // id -> { id, tags: string[], version: number }
    this.tagCounts = new Map();   // derived: tag -> count
  }

  upsert(id, tags, version = 1) {
    const clean = [...new Set(tags)];
    this.items.set(id, { id, tags: clean, version });
    for (const t of clean) {
      this.tagCounts.set(t, (this.tagCounts.get(t) ?? 0) + 1);
    }
  }

  delete(id) {
    this.items.delete(id);
  }

  renameTag(oldTag, newTag) {
    for (const item of this.items.values()) {
      if (item.tags.includes(oldTag)) {
        item.tags = [...new Set(item.tags.map(t => (t === oldTag ? newTag : t)))];
      }
    }
  }

  getTagCount(tag) {
    return this.tagCounts.get(tag) ?? 0;
  }

  getItem(id) {
    return this.items.get(id) ?? null;
  }
}`,
    prompt: [
      'You are fixing `tag-directory.mjs` (Node.js ES module).',
      'Problem report: `tagCounts` drifts out of sync with `items` after updates, deletions, tag renames, and out-of-order replication events where an older `version` arrives after a newer `version`.',
      'Requirements:',
      '- Preserve `export class TagDirectory` and methods `upsert(id, tags, version)`, `delete(id, version?)`, `renameTag(oldTag, newTag)`, `getTagCount(tag)`, `getItem(id)`.',
      '- Updating an existing item must remove its old tags from `tagCounts` before adding new ones.',
      '- `delete(id, version?)` must decrement `tagCounts` (and delete zero-count keys or return 0). If `version` is passed and is `< current.version`, ignore the stale delete; if `delete` succeeds with a higher version (or no version), record a tombstone version so an older stale `upsert` cannot resurrect the deleted item!',
      '- Stale `upsert(id, tags, version)` with `version <= existingVersion` must be ignored (no mutation to `items` or `tagCounts`).',
      '- `renameTag(oldTag, newTag)` must keep `tagCounts` exact even when an item ALREADY has BOTH `oldTag` and `newTag` (no double counting!).',
      '',
      'Starter file:',
      '```js',
      '{{STARTER}}',
      '```',
      '',
      'Return ONLY the complete fixed `tag-directory.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    realisticPrompt: [
      'Harden `tag-directory.mjs` (Node.js ES module) for production replication and tag operations.',
      'API contract: `export class TagDirectory` with `upsert(id, tags, version = 1)`, `delete(id, version?)`, `renameTag(oldTag, newTag)`, `getTagCount(tag)`, `getItem(id)`.',
      'Bug report: `tagCounts` and `items` drift under updates, deletes, tag renames, and out-of-order versioned events.',
      'Starter code:',
      '```js',
      '{{STARTER}}',
      '```',
      'Return ONLY the complete `tag-directory.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    referenceCode: `export class TagDirectory {
  constructor() {
    this.items = new Map();
    this.tombstones = new Map(); // id -> max deleted version
    this.tagCounts = new Map();
  }

  _bump(tag, delta) {
    const next = (this.tagCounts.get(tag) ?? 0) + delta;
    if (next <= 0) this.tagCounts.delete(tag);
    else this.tagCounts.set(tag, next);
  }

  upsert(id, tags, version = 1) {
    const cur = this.items.get(id);
    const tomb = this.tombstones.get(id) ?? -Infinity;
    const maxSeen = Math.max(cur ? cur.version : -Infinity, tomb);
    if (version <= maxSeen) return false;
    if (cur) {
      for (const t of cur.tags) this._bump(t, -1);
    }
    const clean = [...new Set(tags)];
    this.items.set(id, { id, tags: clean, version });
    for (const t of clean) this._bump(t, 1);
    return true;
  }

  delete(id, version) {
    const cur = this.items.get(id);
    const tomb = this.tombstones.get(id) ?? -Infinity;
    const maxSeen = Math.max(cur ? cur.version : -Infinity, tomb);
    if (version !== undefined && version < maxSeen) return false;
    const nextTomb = version !== undefined ? version : (Number.isFinite(maxSeen) ? maxSeen : 0);
    this.tombstones.set(id, nextTomb);
    if (cur) {
      for (const t of cur.tags) this._bump(t, -1);
      this.items.delete(id);
      return true;
    }
    return false;
  }

  renameTag(oldTag, newTag) {
    if (oldTag === newTag) return;
    for (const item of this.items.values()) {
      if (!item.tags.includes(oldTag)) continue;
      for (const t of item.tags) this._bump(t, -1);
      item.tags = [...new Set(item.tags.map(t => (t === oldTag ? newTag : t)))];
      for (const t of item.tags) this._bump(t, 1);
    }
  }

  getTagCount(tag) {
    return this.tagCounts.get(tag) ?? 0;
  }

  getItem(id) {
    return this.items.get(id) ?? null;
  }
}`,
    checks: [
      {
        name: 'update_and_delete_keep_counts_exact',
        run: m => {
          const d = new m.TagDirectory();
          d.upsert('i1', ['a', 'b'], 1);
          d.upsert('i1', ['b', 'c'], 2);
          if (d.getTagCount('a') !== 0 || d.getTagCount('b') !== 1 || d.getTagCount('c') !== 1) {
            return `after update expected a=0,b=1,c=1 got a=${d.getTagCount('a')},b=${d.getTagCount('b')},c=${d.getTagCount('c')}`;
          }
          d.delete('i1', 3);
          if (d.getTagCount('b') !== 0 || d.getTagCount('c') !== 0) return `after delete counts not zero`;
          return null;
        },
      },
      {
        name: 'stale_upsert_and_tombstone_prevent_resurrection',
        run: m => {
          const d = new m.TagDirectory();
          d.upsert('i1', ['new'], 5);
          d.upsert('i1', ['old'], 3); // stale update
          if (d.getTagCount('old') !== 0 || d.getTagCount('new') !== 1) return `stale upsert overwrote newer version`;
          d.delete('i1', 6);
          d.upsert('i1', ['zombie'], 4); // stale upsert after delete!
          if (d.getItem('i1') !== null || d.getTagCount('zombie') !== 0) return `stale upsert resurrected deleted item!`;
          return null;
        },
      },
      {
        name: 'rename_tag_overlap_no_double_count',
        run: m => {
          const d = new m.TagDirectory();
          d.upsert('i1', ['js', 'node'], 1);
          d.upsert('i2', ['js'], 1);
          d.renameTag('js', 'node');
          if (d.getTagCount('js') !== 0 || d.getTagCount('node') !== 2) {
            return `overlap rename failed: expected js=0, node=2, got js=${d.getTagCount('js')}, node=${d.getTagCount('node')}`;
          }
          return null;
        },
      },
    ],
  },
  {
    id: 'C6_F3_cal_boundary',
    family: 'F3',
    role: 'calibration_boundary',
    starterCode: `// contract-snapshot.mjs — starter implementation (contains bug: live price mutation alters finalized contracts!)
export class ContractService {
  constructor() {
    this.priceBook = new Map();  // sku -> unitPrice
    this.contracts = new Map();  // contractId -> { id, lines: [{ sku, qty, priceRef? }], finalized }
  }

  setPrice(sku, unitPrice) {
    this.priceBook.set(sku, unitPrice);
  }

  createContract(id, lines) {
    this.contracts.set(id, { id, lines: lines.map(l => ({ ...l })), finalized: false });
  }

  finalize(id) {
    const c = this.contracts.get(id);
    if (!c) throw new Error('unknown_contract');
    c.finalized = true;
  }

  getContractTotal(id) {
    const c = this.contracts.get(id);
    if (!c) throw new Error('unknown_contract');
    return c.lines.reduce((sum, l) => sum + l.qty * (this.priceBook.get(l.sku) ?? 0), 0);
  }
}`,
    prompt: [
      'You are fixing `contract-snapshot.mjs` (Node.js ES module).',
      'Problem report: Draft (unfinalized) contracts should reflect current `priceBook` prices, but once `finalize(id)` is called, a contract is a legal point-in-time snapshot whose total MUST remain frozen even if `setPrice(sku, newPrice)` is called later.',
      'Requirements:',
      '- Preserve `export class ContractService` and methods `setPrice`, `createContract`, `finalize`, `getContractTotal`.',
      '- Draft contracts (`finalized: false`) reflect live `priceBook` changes.',
      '- Finalized contracts (`finalized: true`) freeze their unit prices at finalization time and MUST NOT change when `priceBook` updates later.',
      '',
      'Starter file:',
      '```js',
      '{{STARTER}}',
      '```',
      '',
      'Return ONLY the complete fixed `contract-snapshot.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    realisticPrompt: [
      'Fix `contract-snapshot.mjs` (Node.js ES module).',
      'API contract: `export class ContractService` with `setPrice(sku, unitPrice)`, `createContract(id, lines)`, `finalize(id)`, `getContractTotal(id)`.',
      'Bug report: customers report that already-finalized contract totals changed after a catalog price update (draft contracts should still use current prices).',
      'Starter code:',
      '```js',
      '{{STARTER}}',
      '```',
      'Return ONLY the complete `contract-snapshot.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    referenceCode: `export class ContractService {
  constructor() {
    this.priceBook = new Map();
    this.contracts = new Map();
  }

  setPrice(sku, unitPrice) {
    this.priceBook.set(sku, unitPrice);
  }

  createContract(id, lines) {
    this.contracts.set(id, { id, lines: lines.map(l => ({ ...l })), finalized: false, frozenTotal: null });
  }

  finalize(id) {
    const c = this.contracts.get(id);
    if (!c) throw new Error('unknown_contract');
    if (c.finalized) return;
    c.lines = c.lines.map(l => ({ ...l, unitPrice: this.priceBook.get(l.sku) ?? 0 }));
    c.frozenTotal = c.lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0);
    c.finalized = true;
  }

  getContractTotal(id) {
    const c = this.contracts.get(id);
    if (!c) throw new Error('unknown_contract');
    if (c.finalized) return c.frozenTotal;
    return c.lines.reduce((sum, l) => sum + l.qty * (this.priceBook.get(l.sku) ?? 0), 0);
  }
}`,
    checks: [
      {
        name: 'draft_follows_live_prices_finalized_stays_frozen',
        run: m => {
          const svc = new m.ContractService();
          svc.setPrice('A', 10);
          svc.createContract('draft1', [{ sku: 'A', qty: 2 }]);
          svc.createContract('final1', [{ sku: 'A', qty: 2 }]);
          svc.finalize('final1');
          svc.setPrice('A', 50);
          if (svc.getContractTotal('draft1') !== 100) return `draft did not follow live price: got ${svc.getContractTotal('draft1')}`;
          if (svc.getContractTotal('final1') !== 20) return `finalized contract mutated! expected 20, got ${svc.getContractTotal('final1')}`;
          return null;
        },
      },
    ],
  },

  // ---------------- F4: Resource Lifecycle & Ownership ----------------
  {
    id: 'C7_F4_cal_lifecycle',
    family: 'F4',
    role: 'calibration_core',
    starterCode: `// job-runner.mjs — starter implementation (contains bugs)
export class TwoStageJobRunner {
  constructor(registry) {
    // registry: { async acquire(name) -> { id, async close() } }
    this.registry = registry;
    this.lock = null;
    this.workspace = null;
    this.closed = false;
  }

  async open() {
    this.lock = await this.registry.acquire('lock');
    this.workspace = await this.registry.acquire('workspace');
  }

  async close() {
    await this.lock.close();
    await this.workspace.close();
    this.closed = true;
  }
}`,
    prompt: [
      'You are fixing `job-runner.mjs` (Node.js ES module).',
      'Problem report: When stage 2 (`acquire("workspace")`) fails during `open()`, the already-acquired `lock` leaks forever. Also, concurrent or repeated `close()` calls crash or double-close handles, and if one handle’s `close()` throws, the remaining acquired handles fail to close.',
      'Requirements:',
      '- Preserve `export class TwoStageJobRunner` with constructor `(registry)`, `async open()`, and `async close()`.',
      '- If `open()` fails at stage 2, immediately unwind stage 1 in reverse (LIFO) order before rethrowing the original error.',
      '- `close()` must release acquired resources in LIFO order (`workspace` then `lock`), be idempotent & safe under concurrent `Promise.all([r.close(), r.close()])` (each handle closed AT MOST once!), and still close remaining handles even if one `close()` throws.',
      '',
      'Starter file:',
      '```js',
      '{{STARTER}}',
      '```',
      '',
      'Return ONLY the complete fixed `job-runner.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    realisticPrompt: [
      'Harden `job-runner.mjs` (Node.js ES module) for production resource lifecycle safety.',
      'API contract: `export class TwoStageJobRunner` with `constructor(registry)` (`registry.acquire(name) -> Promise<{ id, async close() }>`), `async open()` (acquires `"lock"` then `"workspace"`), and `async close()`.',
      'Bug report: handle leaks and teardown errors occur in production during failures and shutdown.',
      'Starter code:',
      '```js',
      '{{STARTER}}',
      '```',
      'Return ONLY the complete `job-runner.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    referenceCode: `export class TwoStageJobRunner {
  constructor(registry) {
    this.registry = registry;
    this.lock = null;
    this.workspace = null;
    this.closed = false;
    this._closing = null;
  }

  async open() {
    const lock = await this.registry.acquire('lock');
    this.lock = lock;
    try {
      this.workspace = await this.registry.acquire('workspace');
    } catch (err) {
      this.lock = null;
      try { await lock.close(); } catch {}
      throw err;
    }
  }

  async close() {
    if (this._closing) return this._closing;
    this._closing = (async () => {
      const handles = [this.workspace, this.lock].filter(Boolean);
      this.workspace = null;
      this.lock = null;
      let firstErr = null;
      for (const h of handles) {
        try {
          await h.close();
        } catch (err) {
          if (!firstErr) firstErr = err;
        }
      }
      this.closed = true;
      if (firstErr) throw firstErr;
    })();
    return this._closing;
  }
}`,
    checks: [
      {
        name: 'partial_init_unwinds_stage1_zero_leaks',
        run: async m => {
          const active = new Set();
          const registry = {
            async acquire(name) {
              if (name === 'workspace') throw new Error('disk_full');
              active.add(name);
              return { id: name, async close() { active.delete(name); } };
            },
          };
          const r = new m.TwoStageJobRunner(registry);
          let err = '';
          try { await r.open(); } catch (e) { err = e.message; }
          if (!/disk_full/.test(err)) return `expected original error disk_full, got ${JSON.stringify(err)}`;
          if (active.size !== 0) return `leaked handles after partial init: ${[...active]}`;
          return null;
        },
      },
      {
        name: 'lifo_order_and_concurrent_double_close_idempotent',
        run: async m => {
          const order = [];
          const closeCounts = { lock: 0, workspace: 0 };
          const registry = {
            async acquire(name) {
              return {
                id: name,
                async close() {
                  await Promise.resolve();
                  closeCounts[name] += 1;
                  order.push(name);
                },
              };
            },
          };
          const r = new m.TwoStageJobRunner(registry);
          await r.open();
          await Promise.all([r.close(), r.close()]);
          if (closeCounts.lock !== 1 || closeCounts.workspace !== 1) {
            return `expected each handle closed once under concurrent double-close, got ${JSON.stringify(closeCounts)}`;
          }
          if (order[0] !== 'workspace' || order[1] !== 'lock') {
            return `expected LIFO close order [workspace, lock], got ${JSON.stringify(order)}`;
          }
          return null;
        },
      },
      {
        name: 'first_close_error_still_closes_remaining_handle',
        run: async m => {
          let lockClosed = false;
          const registry = {
            async acquire(name) {
              return {
                id: name,
                async close() {
                  if (name === 'workspace') throw new Error('ws_close_fail');
                  lockClosed = true;
                },
              };
            },
          };
          const r = new m.TwoStageJobRunner(registry);
          await r.open();
          try { await r.close(); } catch {}
          return lockClosed ? null : `lock was NOT closed when workspace.close() threw!`;
        },
      },
    ],
  },
  {
    id: 'C8_F4_cal_boundary',
    family: 'F4',
    role: 'calibration_boundary',
    starterCode: `// borrowed-transport.mjs — starter implementation (contains bug: closes caller-owned transport!)
export async function sendWithBuffer(sharedTransport, createBuffer, payload) {
  // sharedTransport is owned by the caller (must remain open!).
  // createBuffer() allocates an owned temporary buffer ({ write(x), async close() }).
  const buf = await createBuffer();
  try {
    buf.write(payload);
    return await sharedTransport.send(buf);
  } finally {
    await buf.close();
    await sharedTransport.close();
  }
}`,
    prompt: [
      'You are fixing `borrowed-transport.mjs` (Node.js ES module).',
      'Problem report: `sendWithBuffer(sharedTransport, createBuffer, payload)` closes `sharedTransport` in `finally`, breaking subsequent caller requests that reuse the same long-lived transport.',
      'Requirements:',
      '- Preserve `export async function sendWithBuffer(sharedTransport, createBuffer, payload)`.',
      '- Always close the owned temporary `buf` (both on success and error), and NEVER close the caller-owned `sharedTransport`.',
      '',
      'Starter file:',
      '```js',
      '{{STARTER}}',
      '```',
      '',
      'Return ONLY the complete fixed `borrowed-transport.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    realisticPrompt: [
      'Fix `borrowed-transport.mjs` (Node.js ES module).',
      'API contract: `export async function sendWithBuffer(sharedTransport, createBuffer, payload)`.',
      'Bug report: after the first call finishes, subsequent sends using the caller’s `sharedTransport` fail with `transport_closed`.',
      'Starter code:',
      '```js',
      '{{STARTER}}',
      '```',
      'Return ONLY the complete `borrowed-transport.mjs` inside a single ```js fenced code block.',
    ].join('\n'),
    referenceCode: `export async function sendWithBuffer(sharedTransport, createBuffer, payload) {
  const buf = await createBuffer();
  try {
    buf.write(payload);
    return await sharedTransport.send(buf);
  } finally {
    await buf.close();
  }
}`,
    checks: [
      {
        name: 'closes_owned_buffer_never_closes_borrowed_transport',
        run: async m => {
          let transportClosed = false;
          let bufClosed = 0;
          const transport = {
            async send(b) { if (transportClosed) throw new Error('transport_closed'); return `sent:${b.data}`; },
            async close() { transportClosed = true; },
          };
          const createBuffer = async () => ({
            data: '',
            write(x) { this.data = x; },
            async close() { bufClosed += 1; },
          });
          const r1 = await m.sendWithBuffer(transport, createBuffer, 'p1');
          const r2 = await m.sendWithBuffer(transport, createBuffer, 'p2');
          if (transportClosed) return `closed borrowed sharedTransport!`;
          if (bufClosed !== 2) return `expected owned buffer closed twice, got ${bufClosed}`;
          if (r1 !== 'sent:p1' || r2 !== 'sent:p2') return `wrong results: ${r1}, ${r2}`;
          return null;
        },
      },
    ],
  },
];

// ===========================================================================
// Main Runner: --verify-refs (zero LLM!) OR Stage 0 Baseline N Calibration
// ===========================================================================
const workRoot = mkdtempSync(join(tmpdir(), 'trialmem-p34-s0-'));

try {
  if (verifyRefsOnly) {
    console.log('=== VERIFYING STAGE 0 TASKS (STARTER MUST FAIL, REFERENCE MUST PASS) ===');
    let allOk = true;
    for (const t of CALIBRATION_TASKS) {
      const sEval = await evalTaskCode(t.starterCode, workRoot, `${t.id}_starter`, t.checks);
      const rEval = await evalTaskCode(t.referenceCode, workRoot, `${t.id}_ref`, t.checks);
      const ok = !sEval.passed && rEval.passed;
      if (!ok) allOk = false;
      console.log(`${t.id.padEnd(24)} | starterFails=${String(!sEval.passed).padEnd(5)} (${sEval.passed_checks}/${sEval.total_checks}) | refPasses=${String(rEval.passed).padEnd(5)} (${rEval.passed_checks}/${rEval.total_checks}) ${rEval.failures.join('; ')}`);
    }
    if (!allOk) process.exitCode = 1;
    else console.log('\nALL 8 CALIBRATION TASKS VERIFIED SOLVABLE & DETERMINISTIC!');
  } else {
    const batchId = `p34-stage0${realisticMode ? 'b-realistic' : ''}-N-${model}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    const sysPrompt = 'You are a careful senior JavaScript engineer. Fix the requested Node.js ES module cleanly. Output ONLY a single ```js fenced code block.';
    const report = {
      batch_id: batchId,
      mode: realisticMode ? 'realistic_ticket' : 'detailed_checklist',
      recorded_at: new Date().toISOString(),
      model_requested: model,
      model_resolved: null,
      cli_version: null,
      effort,
      line: 'N',
      rows: [],
      summary_by_family: [],
      overall: null,
    };

    for (const t of CALIBRATION_TASKS) {
      const rawTemplate = realisticMode && t.realisticPrompt ? t.realisticPrompt : t.prompt;
      const prompt1 = rawTemplate.replace('{{STARTER}}', t.starterCode);
      const tracer1 = new DiagnosticTracer(`${batchId}/${t.id}_att1`);
      tracer1.setManifest({ task_id: t.id, family: t.family, role: t.role, attempt: 1, line: 'N' });
      tracer1.setOriginalTask({ prompt: prompt1, systemPrompt: sysPrompt });
      const run1 = runClaudeSubject({ prompt: prompt1, systemPrompt: sysPrompt, model, effort, tracer: tracer1 });
      if (!report.model_resolved && run1.model_resolved) report.model_resolved = run1.model_resolved;
      if (!report.cli_version && run1.cli_version) report.cli_version = run1.cli_version;

      const code1 = extractJsCode(run1.final_text);
      const eval1 = await evalTaskCode(code1, workRoot, `${t.id}_a1`, t.checks);

      let eval2 = null;
      let run2 = null;
      let code2 = null;
      if (!eval1.passed) {
        const prompt2 = [
          prompt1,
          '',
          'Your previous attempt:',
          '```js',
          code1,
          '```',
          '',
          'Automated test failures from that attempt:',
          ...eval1.failures.map(f => `- ${f}`),
          '',
          'Fix all failures and return ONLY the complete module in a single ```js fenced code block.',
        ].join('\n');
        const tracer2 = new DiagnosticTracer(`${batchId}/${t.id}_att2`);
        tracer2.setManifest({ task_id: t.id, family: t.family, role: t.role, attempt: 2, line: 'N' });
        tracer2.setOriginalTask({ prompt: prompt2, systemPrompt: sysPrompt });
        run2 = runClaudeSubject({ prompt: prompt2, systemPrompt: sysPrompt, model, effort, tracer: tracer2 });
        code2 = extractJsCode(run2.final_text);
        eval2 = await evalTaskCode(code2, workRoot, `${t.id}_a2`, t.checks);
      }

      const finalEval = eval2 ?? eval1;
      const totalIn = run1.usage.input_tokens_total + (run2?.usage.input_tokens_total ?? 0);
      const totalOut = run1.usage.output_tokens + (run2?.usage.output_tokens ?? 0);
      const totalCost = (run1.usage.total_cost_usd ?? 0) + (run2?.usage.total_cost_usd ?? 0);
      const totalWall = run1.wall_ms + (run2?.wall_ms ?? 0);

      const row = {
        task_id: t.id,
        family: t.family,
        role: t.role,
        att1_passed: eval1.passed,
        att1_score: eval1.score,
        att1_failures: eval1.failures,
        attempts_used: run2 ? 2 : 1,
        final_passed: finalEval.passed,
        final_score: finalEval.score,
        final_failures: finalEval.failures,
        raw_input_tokens: totalIn,
        output_tokens: totalOut,
        cost_usd: Number(totalCost.toFixed(5)),
        wall_ms: Math.round(totalWall),
        code1_preview: eval1.passed ? null : code1.slice(0, 600),
      };
      report.rows.push(row);
      console.log(
        `${t.id.padEnd(22)} | ${t.family} | att1=${String(row.att1_passed).padEnd(5)} (${row.att1_score.toFixed(2)}) | final=${String(row.final_passed).padEnd(5)} | att=${row.attempts_used} | in=${String(totalIn).padStart(5)} out=${String(totalOut).padStart(4)} | $${totalCost.toFixed(4)} | ${row.att1_failures.join(' | ') || 'OK'}`,
      );
    }

    for (const fam of ['F1', 'F2', 'F3', 'F4']) {
      const fr = report.rows.filter(r => r.family === fam);
      report.summary_by_family.push({
        family: fam,
        att1_passed: `${fr.filter(r => r.att1_passed).length}/${fr.length}`,
        final_passed: `${fr.filter(r => r.final_passed).length}/${fr.length}`,
        avg_attempts: Number((fr.reduce((s, r) => s + r.attempts_used, 0) / fr.length).toFixed(2)),
        total_cost_usd: Number(fr.reduce((s, r) => s + r.cost_usd, 0).toFixed(5)),
      });
    }

    const att1Count = report.rows.filter(r => r.att1_passed).length;
    const coreRows = report.rows.filter(r => r.role === 'calibration_core');
    const bndRows = report.rows.filter(r => r.role === 'calibration_boundary');
    const totalCostAll = report.rows.reduce((s, r) => s + r.cost_usd, 0);
    report.overall = {
      att1_all: `${att1Count}/${report.rows.length}`,
      att1_rate: Number((att1Count / report.rows.length).toFixed(3)),
      att1_core: `${coreRows.filter(r => r.att1_passed).length}/${coreRows.length}`,
      att1_boundary: `${bndRows.filter(r => r.att1_passed).length}/${bndRows.length}`,
      final_all: `${report.rows.filter(r => r.final_passed).length}/${report.rows.length}`,
      total_cost_usd: Number(totalCostAll.toFixed(5)),
      avg_cost_per_task_usd: Number((totalCostAll / report.rows.length).toFixed(5)),
    };

    const outFile = realisticMode ? './p3-4-stage0b-realistic-results.json' : './p3-4-stage0-calibration-results.json';
    const outJson = fileURLToPath(new URL(outFile, import.meta.url));
    writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log('\n=== STAGE 0 CALIBRATION SUMMARY (BASELINE N ONLY) ===');
    console.table(report.summary_by_family);
    console.log('Overall:', report.overall);
    console.log(`Saved ${outJson}`);
  }
} finally {
  rmSync(workRoot, { recursive: true, force: true });
}
