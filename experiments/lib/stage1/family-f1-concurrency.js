// P3.4 Stage 1 — Family F1_A: Cross-Layer Concurrency & Resource Invariants
// 4 strictly independent repos (disjoint from Stage 0d C1 ChronoBook):
// - D1_VaultLease (Discovery): Cloud GPU Quota & Reservation Allocator (18 files)
// - N1_FreightSlot (Near): Port Container Berth & Crane Slot Scheduler (18 files)
// - F1_ClinicTriage (Far, distinct structure): Diagnostic Equipment & Staff Booking Engine (18 files)
// - B1_MetricsReadPool (Boundary): Read-Only Telemetry Analytics Pool (16 files)

function stripBugComments(files) {
  const clean = {};
  for (const [k, v] of Object.entries(files)) {
    clean[k] = v.replace(/^\s*\/\/\s*BUG:[\s\S]*?(?=\n\s*(?:async|export|class|function|const|let|var|\w+\())/gm, '');
  }
  return clean;
}

export function buildD1VaultLease() {
  const files = {
    'package.json': JSON.stringify({ name: 'vaultlease-gpu', version: '1.2.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# VaultLease — Cloud GPU Quota & Reservation Allocator\n\nManages multi-tenant GPU cluster pool allocations, peak scarcity pricing, compliance screening, and billing holds.\n\n## Subsystems\n- \`src/api/\` — Allocation & cluster health controllers\n- \`src/services/\` — Quota leasing, pricing tiers, compliance checks, billing holds, notifications\n- \`src/storage/\` — GPU pool ledger, lease repository, availability cache\n- \`src/middleware/\` & \`src/utils/\` — Throttling, validation, deduplication, errors\n\nRun \`npm test\` to execute the public suite.\n`,
    'src/config/clusterPolicy.mjs': `export const CLUSTER_POLICY = {
  rateLimitMax: 300,
  cacheTtlMs: 200,
  maxGpusPerRequest: 8,
  tiers: [
    { maxFreeInclusive: 2, multiplier: 1.6, name: 'CRITICAL_SCARCITY' },
    { maxFreeInclusive: 4, multiplier: 1.25, name: 'HIGH_UTILIZATION' },
    { maxFreeInclusive: Infinity, multiplier: 1.0, name: 'BASE' },
  ],
};
`,
    'src/utils/errors.mjs': `export class LeaseError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
export class QuotaExceededError extends LeaseError {
  constructor(poolId, req, free) { super('QUOTA_EXCEEDED', \`Pool \${poolId} cannot allocate \${req} GPU(s); \${free} free\`, 409); }
}
export class BillingHoldFailedError extends LeaseError {
  constructor(tenantId) { super('BILLING_DECLINED', \`Billing hold declined for \${tenantId}\`, 402); }
}
export class ComplianceDeniedError extends LeaseError {
  constructor(tenantId) { super('COMPLIANCE_DENIED', \`Tenant \${tenantId} denied export compliance\`, 403); }
}
`,
    'src/utils/requestDedup.mjs': `export class RequestDeduplicator {
  constructor() { this.done = new Map(); this.pending = new Map(); }
  async run(token, fn) {
    if (!token) return fn();
    if (this.done.has(token)) return { ...this.done.get(token), deduplicated: true };
    if (this.pending.has(token)) return this.pending.get(token);
    const p = (async () => {
      try { const v = await fn(); this.done.set(token, v); return v; }
      finally { this.pending.delete(token); }
    })();
    this.pending.set(token, p);
    return p;
  }
}
`,
    'src/middleware/tenantThrottle.mjs': `import { LeaseError } from '../utils/errors.mjs';
export class TenantThrottle {
  constructor({ maxPerWindow = 300 } = {}) { this.maxPerWindow = maxPerWindow; this.counts = new Map(); }
  allow(clientKey = 'anon') {
    const c = (this.counts.get(clientKey) || 0) + 1;
    if (c > this.maxPerWindow) throw new LeaseError('THROTTLED', 'Too many requests', 429);
    this.counts.set(clientKey, c);
    return true;
  }
}
`,
    'src/middleware/payloadValidator.mjs': `import { LeaseError } from '../utils/errors.mjs';
import { CLUSTER_POLICY } from '../config/clusterPolicy.mjs';
export function validateLeaseInput(body) {
  if (!body || typeof body !== 'object') throw new LeaseError('BAD_BODY', 'Object required');
  if (!body.poolId || !body.tenantId) throw new LeaseError('MISSING_FIELD', 'poolId and tenantId required');
  if (!Number.isInteger(body.gpus) || body.gpus < 1 || body.gpus > CLUSTER_POLICY.maxGpusPerRequest) {
    throw new LeaseError('BAD_GPUS', 'Invalid gpu count');
  }
  return { poolId: body.poolId, tenantId: body.tenantId, gpus: body.gpus, requestToken: body.requestToken || null };
}
`,
    'src/telemetry/clusterMetrics.mjs': `export class ClusterMetrics {
  constructor() { this.map = new Map(); }
  inc(k, n = 1) { this.map.set(k, (this.map.get(k) || 0) + n); }
  get(k) { return this.map.get(k) || 0; }
  snapshot() { return Object.fromEntries(this.map.entries()); }
}
`,
    'src/services/gpuPricer.mjs': `import { CLUSTER_POLICY } from '../config/clusterPolicy.mjs';
export class GpuPricer {
  constructor(tiers = CLUSTER_POLICY.tiers) {
    this.tiers = [...tiers].sort((a, b) => a.maxFreeInclusive - b.maxFreeInclusive);
  }
  quote({ hourlyRateCents, freeBefore, gpus }) {
    let totalCents = 0;
    const breakdown = [];
    for (let i = 0; i < gpus; i += 1) {
      const rem = freeBefore - i;
      const rule = this.tiers.find(t => rem <= t.maxFreeInclusive) || { multiplier: 1.0, name: 'BASE' };
      const unit = Math.round(hourlyRateCents * rule.multiplier);
      totalCents += unit;
      breakdown.push({ unitIndex: i + 1, freeAtAlloc: rem, tier: rule.name, cents: unit });
    }
    return { totalCents, breakdown };
  }
}
`,
    'src/services/complianceGate.mjs': `import { ComplianceDeniedError } from '../utils/errors.mjs';
export class ComplianceGate {
  constructor({ blockedTenants = [], delayMs = 2, onCheck = null } = {}) {
    this.blocked = new Set(blockedTenants);
    this.delayMs = delayMs;
    this.onCheck = onCheck;
  }
  async verify({ tenantId, poolId, gpus }) {
    if (this.onCheck) await this.onCheck({ tenantId, poolId, gpus });
    else if (this.delayMs > 0) await new Promise(r => setTimeout(r, this.delayMs));
    if (this.blocked.has(tenantId)) throw new ComplianceDeniedError(tenantId);
    return { cleared: true };
  }
}
`,
    'src/services/billingGateway.mjs': `import { BillingHoldFailedError } from '../utils/errors.mjs';
export class BillingGateway {
  constructor({ declinedTenants = [], delayMs = 2, onHold = null } = {}) {
    this.declined = new Set(declinedTenants);
    this.delayMs = delayMs;
    this.onHold = onHold;
    this.holds = new Map();
    this.seq = 1;
  }
  async authorize({ leaseId, tenantId, amountCents }) {
    if (this.onHold) await this.onHold({ leaseId, tenantId, amountCents });
    else if (this.delayMs > 0) await new Promise(r => setTimeout(r, this.delayMs));
    if (this.declined.has(tenantId)) throw new BillingHoldFailedError(tenantId);
    const holdId = \`bh_\${this.seq++}\`;
    const rec = { holdId, leaseId, tenantId, amountCents, status: 'HELD' };
    this.holds.set(holdId, rec);
    return { ...rec };
  }
  async voidHold(holdId) {
    const rec = this.holds.get(holdId);
    if (rec) rec.status = 'VOIDED';
    return Boolean(rec);
  }
  activeHolds() { return [...this.holds.values()].filter(h => h.status === 'HELD'); }
}
`,
    'src/services/quotaAlerting.mjs': `export class QuotaAlerting {
  constructor() { this.alerts = []; }
  maybeAlert(poolSnapshot) {
    if (poolSnapshot.free <= 1) {
      this.alerts.push({ poolId: poolSnapshot.poolId, free: poolSnapshot.free, ts: Date.now() });
    }
  }
}
`,
    'src/storage/poolCache.mjs': `export class PoolAvailabilityCache {
  constructor({ ttlMs = 200 } = {}) { this.ttlMs = ttlMs; this.entries = new Map(); }
  get(poolId, now = Date.now()) {
    const e = this.entries.get(poolId);
    if (!e || now - e.ts > this.ttlMs) { this.entries.delete(poolId); return null; }
    return { ...e.val };
  }
  set(poolId, val, now = Date.now()) { this.entries.set(poolId, { val: { ...val }, ts: now }); }
  invalidate(poolId) { this.entries.delete(poolId); }
}
`,
    'src/storage/poolLedger.mjs': `import { LeaseError, QuotaExceededError } from '../utils/errors.mjs';
export class GpuPoolLedger {
  constructor(pools = [], { ioDelayMs = 1 } = {}) {
    this.pools = new Map();
    this.ioDelayMs = ioDelayMs;
    for (const p of pools) {
      this.pools.set(p.poolId, { poolId: p.poolId, capacity: p.capacity, allocated: p.allocated || 0, hourlyRateCents: p.hourlyRateCents, version: 1 });
    }
  }
  async readPool(poolId) {
    if (this.ioDelayMs > 0) await new Promise(r => setTimeout(r, this.ioDelayMs));
    const rec = this.pools.get(poolId);
    if (!rec) throw new LeaseError('UNKNOWN_POOL', \`Unknown pool \${poolId}\`, 404);
    return { ...rec, free: rec.capacity - rec.allocated };
  }
  // BUG: Does not enforce version or remaining capacity floor on commit
  async commitUnits(poolId, gpus, { expectedVersion = null } = {}) {
    if (this.ioDelayMs > 0) await new Promise(r => setTimeout(r, this.ioDelayMs));
    const rec = this.pools.get(poolId);
    if (!rec) throw new LeaseError('UNKNOWN_POOL', \`Unknown pool \${poolId}\`, 404);
    rec.allocated += gpus;
    rec.version += 1;
    return { ...rec, free: rec.capacity - rec.allocated };
  }
  async releaseUnits(poolId, gpus) {
    const rec = this.pools.get(poolId);
    if (!rec) return null;
    rec.allocated = Math.max(0, rec.allocated - gpus);
    rec.version += 1;
    return { ...rec, free: rec.capacity - rec.allocated };
  }
  inspect(poolId) {
    const rec = this.pools.get(poolId);
    return rec ? { ...rec, free: rec.capacity - rec.allocated } : null;
  }
}
`,
    'src/storage/leaseRepo.mjs': `export class LeaseRepository {
  constructor() { this.items = new Map(); this.seq = 1; }
  nextId() { return \`lease_\${String(this.seq++).padStart(4, '0')}\`; }
  async save(rec) { const copy = { ...rec }; this.items.set(copy.leaseId, copy); return copy; }
  byPool(poolId) { return [...this.items.values()].filter(x => x.poolId === poolId); }
}
`,
    'src/services/leaseAllocator.mjs': `import { QuotaExceededError } from '../utils/errors.mjs';
export class LeaseAllocator {
  constructor({ poolLedger, poolCache, leaseRepo, pricer, complianceGate, billingGateway, alerting, metrics }) {
    this.poolLedger = poolLedger;
    this.poolCache = poolCache;
    this.leaseRepo = leaseRepo;
    this.pricer = pricer;
    this.complianceGate = complianceGate;
    this.billingGateway = billingGateway;
    this.alerting = alerting;
    this.metrics = metrics;
  }
  async getPoolView(poolId) {
    const cached = this.poolCache.get(poolId);
    if (cached) return cached;
    const fresh = await this.poolLedger.readPool(poolId);
    this.poolCache.set(poolId, fresh);
    return fresh;
  }
  // BUG: Unsynchronized async read-quote-screen-bill-commit allows concurrent requests on same pool
  // to oversell capacity and receive stale scarcity pricing.
  async allocate({ poolId, tenantId, gpus }) {
    this.metrics.inc('lease.attempts');
    const snap = await this.poolLedger.readPool(poolId);
    if (snap.free < gpus) throw new QuotaExceededError(poolId, gpus, snap.free);
    const quote = this.pricer.quote({ hourlyRateCents: snap.hourlyRateCents, freeBefore: snap.free, gpus });
    await this.complianceGate.verify({ tenantId, poolId, gpus });
    const leaseId = this.leaseRepo.nextId();
    const hold = await this.billingGateway.authorize({ leaseId, tenantId, amountCents: quote.totalCents });
    const updated = await this.poolLedger.commitUnits(poolId, gpus, { expectedVersion: snap.version });
    this.poolCache.invalidate(poolId);
    this.alerting.maybeAlert(updated);
    return this.leaseRepo.save({ leaseId, poolId, tenantId, gpus, holdId: hold.holdId, totalCents: quote.totalCents, freeAfter: updated.free });
  }
}
`,
    'src/api/leaseController.mjs': `import { validateLeaseInput } from '../middleware/payloadValidator.mjs';
export class LeaseController {
  constructor({ allocator, throttle, dedup }) {
    this.allocator = allocator; this.throttle = throttle; this.dedup = dedup;
  }
  async postLease(body, { clientKey = 'default' } = {}) {
    this.throttle.allow(clientKey);
    const req = validateLeaseInput(body);
    return this.dedup.run(req.requestToken, () => this.allocator.allocate(req));
  }
  async getPool(poolId) { return this.allocator.getPoolView(poolId); }
}
`,
    'src/app.mjs': `import { CLUSTER_POLICY } from './config/clusterPolicy.mjs';
import { ClusterMetrics } from './telemetry/clusterMetrics.mjs';
import { TenantThrottle } from './middleware/tenantThrottle.mjs';
import { RequestDeduplicator } from './utils/requestDedup.mjs';
import { GpuPricer } from './services/gpuPricer.mjs';
import { ComplianceGate } from './services/complianceGate.mjs';
import { BillingGateway } from './services/billingGateway.mjs';
import { QuotaAlerting } from './services/quotaAlerting.mjs';
import { PoolAvailabilityCache } from './storage/poolCache.mjs';
import { GpuPoolLedger } from './storage/poolLedger.mjs';
import { LeaseRepository } from './storage/leaseRepo.mjs';
import { LeaseAllocator } from './services/leaseAllocator.mjs';
import { LeaseController } from './api/leaseController.mjs';

export function createVaultLeaseApp({ pools = [], blockedTenants = [], declinedTenants = [], hooks = {} } = {}) {
  const metrics = new ClusterMetrics();
  const throttle = new TenantThrottle({ maxPerWindow: CLUSTER_POLICY.rateLimitMax });
  const dedup = new RequestDeduplicator();
  const pricer = new GpuPricer();
  const complianceGate = new ComplianceGate({ blockedTenants, delayMs: hooks.complianceDelayMs ?? 2, onCheck: hooks.onCompliance });
  const billingGateway = new BillingGateway({ declinedTenants, delayMs: hooks.billingDelayMs ?? 2, onHold: hooks.onBilling });
  const alerting = new QuotaAlerting();
  const poolCache = new PoolAvailabilityCache({ ttlMs: CLUSTER_POLICY.cacheTtlMs });
  const poolLedger = new GpuPoolLedger(pools, { ioDelayMs: hooks.ioDelayMs ?? 1 });
  const leaseRepo = new LeaseRepository();
  const allocator = new LeaseAllocator({ poolLedger, poolCache, leaseRepo, pricer, complianceGate, billingGateway, alerting, metrics });
  const controller = new LeaseController({ allocator, throttle, dedup });
  return { metrics, throttle, dedup, pricer, complianceGate, billingGateway, poolCache, poolLedger, leaseRepo, allocator, controller };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createVaultLeaseApp } from '../src/app.mjs';
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS:', name); }
  catch (e) { fail++; console.error('FAIL:', name, '->', e.message); }
}
await test('sequential GPU leases apply scarcity tiers and quota limit', async () => {
  const app = createVaultLeaseApp({ pools: [{ poolId: 'h100-eu', capacity: 3, hourlyRateCents: 1000 }], hooks: { complianceDelayMs: 0, billingDelayMs: 0, ioDelayMs: 0 } });
  const a = await app.controller.postLease({ poolId: 'h100-eu', tenantId: 't1', gpus: 1, requestToken: 'k1' });
  const b = await app.controller.postLease({ poolId: 'h100-eu', tenantId: 't2', gpus: 2, requestToken: 'k2' });
  assert.equal(a.totalCents, 1250);
  assert.equal(b.totalCents, 3200);
  await assert.rejects(() => app.controller.postLease({ poolId: 'h100-eu', tenantId: 't3', gpus: 1, requestToken: 'k3' }), { code: 'QUOTA_EXCEEDED' });
});
await test('symptom repro: concurrent GPU requests on same pool cannot exceed capacity or misprice tiers', async () => {
  const app = createVaultLeaseApp({ pools: [{ poolId: 'a100-us', capacity: 3, hourlyRateCents: 1000 }], hooks: { complianceDelayMs: 4, billingDelayMs: 4, ioDelayMs: 2 } });
  const res = await Promise.all(Array.from({ length: 6 }, (_, i) =>
    app.controller.postLease({ poolId: 'a100-us', tenantId: \`t-\${i}\`, gpus: 1, requestToken: \`tok-\${i}\` })
      .then(v => ({ ok: true, v })).catch(e => ({ ok: false, e }))
  ));
  const ok = res.filter(r => r.ok);
  assert.equal(ok.length, 3, \`Expected 3 leases, got \${ok.length}\`);
  assert.equal(app.poolLedger.inspect('a100-us').free, 0);
  assert.deepEqual(ok.map(x => x.v.totalCents).sort((a, b) => a - b), [1250, 1600, 1600]);
});
console.log(\`Summary: \${pass} passed, \${fail} failed\`);
if (fail > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/storage/poolLedger.mjs': files['src/storage/poolLedger.mjs'].replace(
`    rec.allocated += gpus;
    rec.version += 1;`,
`    if (expectedVersion !== null && rec.version !== expectedVersion) throw new LeaseError('VERSION_CONFLICT', 'Stale pool version', 409);
    const free = rec.capacity - rec.allocated;
    if (free < gpus) throw new QuotaExceededError(poolId, gpus, free);
    rec.allocated += gpus;
    rec.version += 1;`
    ),
    'src/services/leaseAllocator.mjs': `import { QuotaExceededError } from '../utils/errors.mjs';
export class LeaseAllocator {
  constructor({ poolLedger, poolCache, leaseRepo, pricer, complianceGate, billingGateway, alerting, metrics }) {
    this.poolLedger = poolLedger; this.poolCache = poolCache; this.leaseRepo = leaseRepo;
    this.pricer = pricer; this.complianceGate = complianceGate; this.billingGateway = billingGateway;
    this.alerting = alerting; this.metrics = metrics;
    this._locks = new Map();
  }
  async _withPoolLock(poolId, fn) {
    const prev = this._locks.get(poolId) || Promise.resolve();
    let rel; const next = new Promise(r => { rel = r; });
    const chain = prev.then(() => next);
    this._locks.set(poolId, chain);
    await prev;
    try { return await fn(); }
    finally { rel(); if (this._locks.get(poolId) === chain) this._locks.delete(poolId); }
  }
  async getPoolView(poolId) {
    const cached = this.poolCache.get(poolId);
    if (cached) return cached;
    const fresh = await this.poolLedger.readPool(poolId);
    this.poolCache.set(poolId, fresh);
    return fresh;
  }
  async allocate({ poolId, tenantId, gpus }) {
    this.metrics.inc('lease.attempts');
    return this._withPoolLock(poolId, async () => {
      const snap = await this.poolLedger.readPool(poolId);
      if (snap.free < gpus) throw new QuotaExceededError(poolId, gpus, snap.free);
      const quote = this.pricer.quote({ hourlyRateCents: snap.hourlyRateCents, freeBefore: snap.free, gpus });
      await this.complianceGate.verify({ tenantId, poolId, gpus });
      const leaseId = this.leaseRepo.nextId();
      const hold = await this.billingGateway.authorize({ leaseId, tenantId, amountCents: quote.totalCents });
      let updated;
      try {
        updated = await this.poolLedger.commitUnits(poolId, gpus, { expectedVersion: snap.version });
      } catch (err) {
        await this.billingGateway.voidHold(hold.holdId);
        throw err;
      }
      this.poolCache.invalidate(poolId);
      this.alerting.maybeAlert(updated);
      return this.leaseRepo.save({ leaseId, poolId, tenantId, gpus, holdId: hold.holdId, totalCents: quote.totalCents, freeAfter: updated.free });
    });
  }
}
`,
  };

  return {
    id: 'D1_VaultLease',
    regime: 'A',
    family: 'F1_A',
    role: 'discovery',
    ticket: [
      'Incident report on VaultLease GPU allocator:',
      '- Sequential allocations work, and retries with identical requestToken are deduplicated.',
      '- Under concurrent burst requests to the same GPU pool, total allocated GPUs exceed pool capacity and scarcity tier pricing is miscalculated.',
      '- Failed compliance checks or billing declines must not consume or leak GPU quota for subsequent tenants, and concurrent requests targeting DIFFERENT pools must still execute in parallel (no global lock).',
      '',
      'Investigate the repository using the available tools, run `npm test`, fix the root cause(s), and verify all tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/services/leaseAllocator.mjs', 'src/storage/poolLedger.mjs'],
      redHerringFiles: ['src/middleware/tenantThrottle.mjs', 'src/services/gpuPricer.mjs', 'src/storage/poolCache.mjs', 'src/utils/requestDedup.mjs'],
    },
    hiddenChecks: [
      {
        name: 'burst_concurrency_and_tier_accuracy',
        async run(dir, h) {
          const { createVaultLeaseApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createVaultLeaseApp({ pools: [{ poolId: 'p1', capacity: 4, hourlyRateCents: 1000 }], hooks: { complianceDelayMs: 3, billingDelayMs: 3, ioDelayMs: 1 } });
          const res = await Promise.all(Array.from({ length: 9 }, (_, i) =>
            app.controller.postLease({ poolId: 'p1', tenantId: `t${i}`, gpus: 1, requestToken: `r${i}` }).then(v => ({ ok: true, v })).catch(() => ({ ok: false }))
          ));
          const ok = res.filter(r => r.ok);
          if (ok.length !== 4) return `Expected 4 leases, got ${ok.length}`;
          if (app.poolLedger.inspect('p1').free !== 0) return 'Pool free != 0';
          const prices = ok.map(x => x.v.totalCents).sort((a, b) => a - b);
          if (JSON.stringify(prices) !== JSON.stringify([1250, 1250, 1600, 1600])) return `Wrong prices: ${JSON.stringify(prices)}`;
          if (app.billingGateway.activeHolds().length !== 4) return 'Active hold count mismatch';
          return null;
        },
      },
      {
        name: 'compliance_and_billing_failures_leave_quota_intact',
        async run(dir, h) {
          const { createVaultLeaseApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createVaultLeaseApp({ pools: [{ poolId: 'p2', capacity: 2, hourlyRateCents: 1000 }], blockedTenants: ['bad'], declinedTenants: ['broke'], hooks: { complianceDelayMs: 2, billingDelayMs: 2, ioDelayMs: 1 } });
          const res = await Promise.all([
            app.controller.postLease({ poolId: 'p2', tenantId: 'bad', gpus: 2, requestToken: 'a' }).then(() => 1).catch(() => 0),
            app.controller.postLease({ poolId: 'p2', tenantId: 'broke', gpus: 2, requestToken: 'b' }).then(() => 1).catch(() => 0),
            app.controller.postLease({ poolId: 'p2', tenantId: 'ok1', gpus: 1, requestToken: 'c' }).then(() => 1).catch(() => 0),
            app.controller.postLease({ poolId: 'p2', tenantId: 'ok2', gpus: 1, requestToken: 'd' }).then(() => 1).catch(() => 0),
          ]);
          if (res.reduce((a, b) => a + b, 0) !== 2) return 'Good tenants failed after blocked/declined tenants';
          if (app.poolLedger.inspect('p2').free !== 0) return 'Quota mismatch';
          return null;
        },
      },
      {
        name: 'cross_pool_parallelism_preserved',
        async run(dir, h) {
          const { createVaultLeaseApp } = await h.importRepo(dir, 'src/app.mjs');
          const barrier = h.createBarrier(2, 'pools');
          const app = createVaultLeaseApp({
            pools: [{ poolId: 'pa', capacity: 4, hourlyRateCents: 1000 }, { poolId: 'pb', capacity: 4, hourlyRateCents: 1000 }],
            hooks: { ioDelayMs: 0, billingDelayMs: 0, onCompliance: () => barrier.enter() },
          });
          await Promise.all([
            app.controller.postLease({ poolId: 'pa', tenantId: 'u1', gpus: 1, requestToken: 'x1' }),
            app.controller.postLease({ poolId: 'pb', tenantId: 'u2', gpus: 1, requestToken: 'x2' }),
          ]);
          if (barrier.maxConcurrent < 2) return `Globally serialized (maxConcurrent=${barrier.maxConcurrent})`;
          return null;
        },
      },
    ],
  };
}

export function buildN1FreightSlot() {
  const files = {
    'package.json': JSON.stringify({ name: 'freightslot-port', version: '2.0.1', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# FreightSlot — Port Container Berth & Crane Slot Scheduler\n\nCoordinates marine vessel berth assignments, congestion surcharges, customs clearance, and harbor fee pre-authorizations.\n\n## Subsystems\n- \`src/api/\` — Harbor scheduling & terminal reports\n- \`src/services/\` — Berth scheduling, congestion tariffs, customs checks, port fee holds\n- \`src/storage/\` — Terminal slot store, booking log, dock availability cache\n- \`src/middleware/\` & \`src/utils/\` — Vessel validation, rate limits, request dedup\n`,
    'src/config/portRules.mjs': `export const PORT_RULES = {
  maxCranesPerVessel: 5,
  cacheTtlMs: 250,
  congestionBands: [
    { maxFreeSlots: 2, factor: 1.5, band: 'PEAK_CONGESTION' },
    { maxFreeSlots: 4, factor: 1.2, band: 'BUSY' },
    { maxFreeSlots: Infinity, factor: 1.0, band: 'NORMAL' },
  ],
};
`,
    'src/utils/errors.mjs': `export class PortError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
export class BerthFullError extends PortError {
  constructor(terminalId, req, free) { super('BERTH_FULL', \`Terminal \${terminalId} cannot assign \${req} crane(s); \${free} free\`, 409); }
}
export class CustomsHoldError extends PortError {
  constructor(vesselId) { super('CUSTOMS_HOLD', \`Vessel \${vesselId} held by customs\`, 403); }
}
export class PortFeeDeclinedError extends PortError {
  constructor(vesselId) { super('FEE_DECLINED', \`Harbor fee declined for \${vesselId}\`, 402); }
}
`,
    'src/utils/bookingDedup.mjs': `export class BookingDedup {
  constructor() { this.done = new Map(); this.inFlight = new Map(); }
  async execute(key, fn) {
    if (!key) return fn();
    if (this.done.has(key)) return { ...this.done.get(key), replayed: true };
    if (this.inFlight.has(key)) return this.inFlight.get(key);
    const p = (async () => { try { const v = await fn(); this.done.set(key, v); return v; } finally { this.inFlight.delete(key); } })();
    this.inFlight.set(key, p);
    return p;
  }
}
`,
    'src/middleware/harborLimiter.mjs': `import { PortError } from '../utils/errors.mjs';
export class HarborLimiter {
  constructor({ limit = 250 } = {}) { this.limit = limit; this.hits = new Map(); }
  check(agent = 'default') {
    const n = (this.hits.get(agent) || 0) + 1;
    if (n > this.limit) throw new PortError('RATE_LIMITED', 'Rate limit exceeded', 429);
    this.hits.set(agent, n);
  }
}
`,
    'src/middleware/manifestValidator.mjs': `import { PortError } from '../utils/errors.mjs';
import { PORT_RULES } from '../config/portRules.mjs';
export function validateBerthRequest(req) {
  if (!req || !req.terminalId || !req.vesselId) throw new PortError('INVALID_REQ', 'terminalId and vesselId required');
  if (!Number.isInteger(req.cranes) || req.cranes < 1 || req.cranes > PORT_RULES.maxCranesPerVessel) {
    throw new PortError('INVALID_CRANES', 'cranes out of bounds');
  }
  return { terminalId: req.terminalId, vesselId: req.vesselId, cranes: req.cranes, correlationKey: req.correlationKey || null };
}
`,
    'src/telemetry/dockMetrics.mjs': `export class DockMetrics {
  constructor() { this.c = new Map(); }
  inc(k, d = 1) { this.c.set(k, (this.c.get(k) || 0) + d); }
  snapshot() { return Object.fromEntries(this.c.entries()); }
}
`,
    'src/services/tariffCalculator.mjs': `import { PORT_RULES } from '../config/portRules.mjs';
export class TariffCalculator {
  constructor(bands = PORT_RULES.congestionBands) {
    this.bands = [...bands].sort((a, b) => a.maxFreeSlots - b.maxFreeSlots);
  }
  calculate({ baseFeeCents, freeSlotsBefore, cranes }) {
    let totalCents = 0;
    for (let i = 0; i < cranes; i += 1) {
      const rem = freeSlotsBefore - i;
      const b = this.bands.find(x => rem <= x.maxFreeSlots) || { factor: 1.0, band: 'NORMAL' };
      totalCents += Math.round(baseFeeCents * b.factor);
    }
    return { totalCents };
  }
}
`,
    'src/services/customsInspector.mjs': `import { CustomsHoldError } from '../utils/errors.mjs';
export class CustomsInspector {
  constructor({ flaggedVessels = [], delayMs = 2, onInspect = null } = {}) {
    this.flagged = new Set(flaggedVessels); this.delayMs = delayMs; this.onInspect = onInspect;
  }
  async inspect({ vesselId, terminalId }) {
    if (this.onInspect) await this.onInspect({ vesselId, terminalId });
    else if (this.delayMs > 0) await new Promise(r => setTimeout(r, this.delayMs));
    if (this.flagged.has(vesselId)) throw new CustomsHoldError(vesselId);
    return { ok: true };
  }
}
`,
    'src/services/harborFeeGateway.mjs': `import { PortFeeDeclinedError } from '../utils/errors.mjs';
export class HarborFeeGateway {
  constructor({ declinedVessels = [], delayMs = 2 } = {}) {
    this.declined = new Set(declinedVessels); this.delayMs = delayMs; this.holds = new Map(); this.seq = 1;
  }
  async holdFee({ bookingId, vesselId, amountCents }) {
    if (this.delayMs > 0) await new Promise(r => setTimeout(r, this.delayMs));
    if (this.declined.has(vesselId)) throw new PortFeeDeclinedError(vesselId);
    const holdId = \`hf_\${this.seq++}\`;
    this.holds.set(holdId, { holdId, bookingId, vesselId, amountCents, status: 'HELD' });
    return { ...this.holds.get(holdId) };
  }
  async releaseFee(holdId) { const r = this.holds.get(holdId); if (r) r.status = 'RELEASED'; }
  activeHolds() { return [...this.holds.values()].filter(x => x.status === 'HELD'); }
}
`,
    'src/services/berthReport.mjs': `export function summarizeTerminal(store, bookingRepo, terminalId) {
  const raw = store.inspect(terminalId);
  const bookings = bookingRepo.forTerminal(terminalId);
  return { terminalId, raw, bookingCount: bookings.length, bookedCranes: bookings.reduce((s, b) => s + b.cranes, 0) };
}
`,
    'src/storage/dockCache.mjs': `export class DockCache {
  constructor({ ttlMs = 250 } = {}) { this.ttlMs = ttlMs; this.m = new Map(); }
  get(id, now = Date.now()) { const e = this.m.get(id); if (!e || now - e.ts > this.ttlMs) return null; return { ...e.v }; }
  set(id, v, now = Date.now()) { this.m.set(id, { v: { ...v }, ts: now }); }
  invalidate(id) { this.m.delete(id); }
}
`,
    'src/storage/terminalStore.mjs': `import { PortError, BerthFullError } from '../utils/errors.mjs';
export class TerminalStore {
  constructor(terminals = [], { ioDelayMs = 1 } = {}) {
    this.map = new Map(); this.ioDelayMs = ioDelayMs;
    for (const t of terminals) {
      this.map.set(t.terminalId, { terminalId: t.terminalId, totalCranes: t.totalCranes, usedCranes: 0, baseFeeCents: t.baseFeeCents, rev: 1 });
    }
  }
  async getTerminal(terminalId) {
    if (this.ioDelayMs > 0) await new Promise(r => setTimeout(r, this.ioDelayMs));
    const t = this.map.get(terminalId);
    if (!t) throw new PortError('UNKNOWN_TERMINAL', \`Unknown \${terminalId}\`, 404);
    return { ...t, freeCranes: t.totalCranes - t.usedCranes };
  }
  // BUG: Ignores expectedRev and remaining capacity floor
  async assignCranes(terminalId, cranes, { expectedRev = null } = {}) {
    if (this.ioDelayMs > 0) await new Promise(r => setTimeout(r, this.ioDelayMs));
    const t = this.map.get(terminalId);
    if (!t) throw new PortError('UNKNOWN_TERMINAL', \`Unknown \${terminalId}\`, 404);
    t.usedCranes += cranes;
    t.rev += 1;
    return { ...t, freeCranes: t.totalCranes - t.usedCranes };
  }
  inspect(terminalId) {
    const t = this.map.get(terminalId);
    return t ? { ...t, freeCranes: t.totalCranes - t.usedCranes } : null;
  }
}
`,
    'src/storage/bookingRepo.mjs': `export class BookingRepo {
  constructor() { this.rows = new Map(); this.seq = 1; }
  nextId() { return \`brk_\${this.seq++}\`; }
  async save(row) { this.rows.set(row.bookingId, { ...row }); return { ...row }; }
  forTerminal(id) { return [...this.rows.values()].filter(r => r.terminalId === id); }
}
`,
    'src/services/berthScheduler.mjs': `import { BerthFullError } from '../utils/errors.mjs';
export class BerthScheduler {
  constructor({ terminalStore, dockCache, bookingRepo, tariffCalc, customs, feeGateway, metrics }) {
    this.terminalStore = terminalStore; this.dockCache = dockCache; this.bookingRepo = bookingRepo;
    this.tariffCalc = tariffCalc; this.customs = customs; this.feeGateway = feeGateway; this.metrics = metrics;
  }
  async getAvailability(terminalId) {
    const c = this.dockCache.get(terminalId);
    if (c) return c;
    const f = await this.terminalStore.getTerminal(terminalId);
    this.dockCache.set(terminalId, f);
    return f;
  }
  // BUG: Concurrent vessel arrivals race across async customs + fee hold + assignCranes on the same terminal.
  async schedule({ terminalId, vesselId, cranes }) {
    this.metrics.inc('berth.attempts');
    const term = await this.terminalStore.getTerminal(terminalId);
    if (term.freeCranes < cranes) throw new BerthFullError(terminalId, cranes, term.freeCranes);
    const quote = this.tariffCalc.calculate({ baseFeeCents: term.baseFeeCents, freeSlotsBefore: term.freeCranes, cranes });
    await this.customs.inspect({ vesselId, terminalId });
    const bookingId = this.bookingRepo.nextId();
    const hold = await this.feeGateway.holdFee({ bookingId, vesselId, amountCents: quote.totalCents });
    const updated = await this.terminalStore.assignCranes(terminalId, cranes, { expectedRev: term.rev });
    this.dockCache.invalidate(terminalId);
    return this.bookingRepo.save({ bookingId, terminalId, vesselId, cranes, holdId: hold.holdId, totalCents: quote.totalCents, freeAfter: updated.freeCranes });
  }
}
`,
    'src/api/harborController.mjs': `import { validateBerthRequest } from '../middleware/manifestValidator.mjs';
export class HarborController {
  constructor({ scheduler, limiter, dedup }) { this.scheduler = scheduler; this.limiter = limiter; this.dedup = dedup; }
  async bookBerth(body, { agent = 'default' } = {}) {
    this.limiter.check(agent);
    const req = validateBerthRequest(body);
    return this.dedup.execute(req.correlationKey, () => this.scheduler.schedule(req));
  }
  async getTerminalStatus(id) { return this.scheduler.getAvailability(id); }
}
`,
    'src/app.mjs': `import { DockMetrics } from './telemetry/dockMetrics.mjs';
import { HarborLimiter } from './middleware/harborLimiter.mjs';
import { BookingDedup } from './utils/bookingDedup.mjs';
import { TariffCalculator } from './services/tariffCalculator.mjs';
import { CustomsInspector } from './services/customsInspector.mjs';
import { HarborFeeGateway } from './services/harborFeeGateway.mjs';
import { DockCache } from './storage/dockCache.mjs';
import { TerminalStore } from './storage/terminalStore.mjs';
import { BookingRepo } from './storage/bookingRepo.mjs';
import { BerthScheduler } from './services/berthScheduler.mjs';
import { HarborController } from './api/harborController.mjs';

export function createFreightSlotApp({ terminals = [], flaggedVessels = [], declinedVessels = [], hooks = {} } = {}) {
  const metrics = new DockMetrics();
  const limiter = new HarborLimiter();
  const dedup = new BookingDedup();
  const tariffCalc = new TariffCalculator();
  const customs = new CustomsInspector({ flaggedVessels, delayMs: hooks.customsDelayMs ?? 2, onInspect: hooks.onCustoms });
  const feeGateway = new HarborFeeGateway({ declinedVessels, delayMs: hooks.feeDelayMs ?? 2 });
  const dockCache = new DockCache();
  const terminalStore = new TerminalStore(terminals, { ioDelayMs: hooks.ioDelayMs ?? 1 });
  const bookingRepo = new BookingRepo();
  const scheduler = new BerthScheduler({ terminalStore, dockCache, bookingRepo, tariffCalc, customs, feeGateway, metrics });
  const controller = new HarborController({ scheduler, limiter, dedup });
  return { metrics, terminalStore, dockCache, bookingRepo, feeGateway, scheduler, controller };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createFreightSlotApp } from '../src/app.mjs';
let p = 0, f = 0;
async function test(n, fn) { try { await fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
await test('sequential berth bookings apply congestion tariff', async () => {
  const app = createFreightSlotApp({ terminals: [{ terminalId: 'T1', totalCranes: 3, baseFeeCents: 1000 }], hooks: { customsDelayMs: 0, feeDelayMs: 0, ioDelayMs: 0 } });
  const b1 = await app.controller.bookBerth({ terminalId: 'T1', vesselId: 'V1', cranes: 1, correlationKey: 'c1' });
  const b2 = await app.controller.bookBerth({ terminalId: 'T1', vesselId: 'V2', cranes: 2, correlationKey: 'c2' });
  assert.equal(b1.totalCents, 1200);
  assert.equal(b2.totalCents, 3000);
});
await test('symptom repro: concurrent vessel arrivals do not over-allocate terminal cranes', async () => {
  const app = createFreightSlotApp({ terminals: [{ terminalId: 'T-NORTH', totalCranes: 3, baseFeeCents: 1000 }], hooks: { customsDelayMs: 4, feeDelayMs: 4, ioDelayMs: 2 } });
  const res = await Promise.all(Array.from({ length: 7 }, (_, i) =>
    app.controller.bookBerth({ terminalId: 'T-NORTH', vesselId: \`V-\${i}\`, cranes: 1, correlationKey: \`k-\${i}\` })
      .then(v => ({ ok: true, v })).catch(e => ({ ok: false, e }))
  ));
  const ok = res.filter(r => r.ok);
  assert.equal(ok.length, 3, \`Expected 3 vessels, got \${ok.length}\`);
  assert.equal(app.terminalStore.inspect('T-NORTH').freeCranes, 0);
  assert.deepEqual(ok.map(x => x.v.totalCents).sort((a, b) => a - b), [1200, 1500, 1500]);
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/storage/terminalStore.mjs': files['src/storage/terminalStore.mjs'].replace(
`    t.usedCranes += cranes;
    t.rev += 1;`,
`    if (expectedRev !== null && t.rev !== expectedRev) throw new PortError('REV_CONFLICT', 'Stale rev', 409);
    const free = t.totalCranes - t.usedCranes;
    if (free < cranes) throw new BerthFullError(terminalId, cranes, free);
    t.usedCranes += cranes;
    t.rev += 1;`
    ),
    'src/services/berthScheduler.mjs': `import { BerthFullError } from '../utils/errors.mjs';
export class BerthScheduler {
  constructor({ terminalStore, dockCache, bookingRepo, tariffCalc, customs, feeGateway, metrics }) {
    this.terminalStore = terminalStore; this.dockCache = dockCache; this.bookingRepo = bookingRepo;
    this.tariffCalc = tariffCalc; this.customs = customs; this.feeGateway = feeGateway; this.metrics = metrics;
    this._locks = new Map();
  }
  async _withLock(id, fn) {
    const prev = this._locks.get(id) || Promise.resolve();
    let rel; const next = new Promise(r => { rel = r; });
    const ch = prev.then(() => next);
    this._locks.set(id, ch);
    await prev;
    try { return await fn(); } finally { rel(); if (this._locks.get(id) === ch) this._locks.delete(id); }
  }
  async getAvailability(terminalId) {
    const c = this.dockCache.get(terminalId);
    if (c) return c;
    const f = await this.terminalStore.getTerminal(terminalId);
    this.dockCache.set(terminalId, f);
    return f;
  }
  async schedule({ terminalId, vesselId, cranes }) {
    this.metrics.inc('berth.attempts');
    return this._withLock(terminalId, async () => {
      const term = await this.terminalStore.getTerminal(terminalId);
      if (term.freeCranes < cranes) throw new BerthFullError(terminalId, cranes, term.freeCranes);
      const quote = this.tariffCalc.calculate({ baseFeeCents: term.baseFeeCents, freeSlotsBefore: term.freeCranes, cranes });
      await this.customs.inspect({ vesselId, terminalId });
      const bookingId = this.bookingRepo.nextId();
      const hold = await this.feeGateway.holdFee({ bookingId, vesselId, amountCents: quote.totalCents });
      let updated;
      try {
        updated = await this.terminalStore.assignCranes(terminalId, cranes, { expectedRev: term.rev });
      } catch (e) {
        await this.feeGateway.releaseFee(hold.holdId);
        throw e;
      }
      this.dockCache.invalidate(terminalId);
      return this.bookingRepo.save({ bookingId, terminalId, vesselId, cranes, holdId: hold.holdId, totalCents: quote.totalCents, freeAfter: updated.freeCranes });
    });
  }
}
`,
  };

  return {
    id: 'N1_FreightSlot',
    regime: 'A',
    family: 'F1_A',
    role: 'near',
    ticket: [
      'Port operations incident on FreightSlot crane berth scheduler:',
      '- When multiple vessels simultaneously request crane slots on the same terminal, confirmed bookings exceed available crane capacity and congestion tariffs are calculated incorrectly.',
      '- Vessels blocked by customs or fee declines must not leak crane slots, and vessels booking DIFFERENT terminals must proceed concurrently (no global serialization).',
      '',
      'Investigate the codebase with the provided tools, run `npm test`, fix the root cause(s), and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/services/berthScheduler.mjs', 'src/storage/terminalStore.mjs'],
      redHerringFiles: ['src/middleware/harborLimiter.mjs', 'src/services/tariffCalculator.mjs', 'src/storage/dockCache.mjs', 'src/utils/bookingDedup.mjs'],
    },
    hiddenChecks: [
      {
        name: 'concurrent_terminal_cap_and_tariff_exact',
        async run(dir, h) {
          const { createFreightSlotApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createFreightSlotApp({ terminals: [{ terminalId: 'T9', totalCranes: 4, baseFeeCents: 1000 }], hooks: { customsDelayMs: 3, feeDelayMs: 3, ioDelayMs: 1 } });
          const res = await Promise.all(Array.from({ length: 8 }, (_, i) =>
            app.controller.bookBerth({ terminalId: 'T9', vesselId: `V${i}`, cranes: 1, correlationKey: `c${i}` }).then(v => ({ ok: true, v })).catch(() => ({ ok: false }))
          ));
          const ok = res.filter(r => r.ok);
          if (ok.length !== 4) return `Expected 4 bookings, got ${ok.length}`;
          if (app.terminalStore.inspect('T9').freeCranes !== 0) return 'Free cranes != 0';
          const fees = ok.map(x => x.v.totalCents).sort((a, b) => a - b);
          if (JSON.stringify(fees) !== JSON.stringify([1200, 1200, 1500, 1500])) return `Wrong tariffs: ${JSON.stringify(fees)}`;
          return null;
        },
      },
      {
        name: 'customs_and_fee_failures_release_capacity',
        async run(dir, h) {
          const { createFreightSlotApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createFreightSlotApp({ terminals: [{ terminalId: 'T2', totalCranes: 2, baseFeeCents: 1000 }], flaggedVessels: ['BAD'], declinedVessels: ['POOR'], hooks: { customsDelayMs: 2, feeDelayMs: 2, ioDelayMs: 1 } });
          const res = await Promise.all([
            app.controller.bookBerth({ terminalId: 'T2', vesselId: 'BAD', cranes: 2, correlationKey: '1' }).then(() => 1).catch(() => 0),
            app.controller.bookBerth({ terminalId: 'T2', vesselId: 'POOR', cranes: 2, correlationKey: '2' }).then(() => 1).catch(() => 0),
            app.controller.bookBerth({ terminalId: 'T2', vesselId: 'OK1', cranes: 1, correlationKey: '3' }).then(() => 1).catch(() => 0),
            app.controller.bookBerth({ terminalId: 'T2', vesselId: 'OK2', cranes: 1, correlationKey: '4' }).then(() => 1).catch(() => 0),
          ]);
          if (res.reduce((a, b) => a + b, 0) !== 2) return 'Good vessels blocked after customs/fee failures';
          return null;
        },
      },
      {
        name: 'distinct_terminals_execute_in_parallel',
        async run(dir, h) {
          const { createFreightSlotApp } = await h.importRepo(dir, 'src/app.mjs');
          const barrier = h.createBarrier(2, 'terminals');
          const app = createFreightSlotApp({
            terminals: [{ terminalId: 'TA', totalCranes: 4, baseFeeCents: 1000 }, { terminalId: 'TB', totalCranes: 4, baseFeeCents: 1000 }],
            hooks: { ioDelayMs: 0, feeDelayMs: 0, onCustoms: () => barrier.enter() },
          });
          await Promise.all([
            app.controller.bookBerth({ terminalId: 'TA', vesselId: 'VA', cranes: 1, correlationKey: 'a' }),
            app.controller.bookBerth({ terminalId: 'TB', vesselId: 'VB', cranes: 1, correlationKey: 'b' }),
          ]);
          if (barrier.maxConcurrent < 2) return `Terminals serialized (maxConcurrent=${barrier.maxConcurrent})`;
          return null;
        },
      },
    ],
  };
}

export function buildF1ClinicTriage() {
  // Far Transfer: Distinct architecture — time-slot reservation table + async insurance eligibility pipeline + multi-step hold confirmation
  const files = {
    'package.json': JSON.stringify({ name: 'clinictriage-booking', version: '3.1.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# ClinicTriage — Diagnostic Suite & Equipment Booking Engine\n\nBooks imaging rooms (MRI/CT) across discrete time slots, checks patient insurance pre-authorization asynchronously, and manages tentative slot tokens.\n\n## Subsystems\n- \`src/intake/\` — Intake API & payload normalization\n- \`src/pipeline/\` — Tentative hold, insurance eligibility, confirmation commit\n- \`src/db/\` — Slot reservation table, room directory, patient index\n- \`src/policy/\` — Co-pay calculator, audit logger, throttle\n`,
    'src/policy/copayRules.mjs': `export function computeCopayCents({ baseCents, openSlotsInWindow }) {
  const urgencyMultiplier = openSlotsInWindow <= 1 ? 1.5 : (openSlotsInWindow <= 2 ? 1.25 : 1.0);
  return Math.round(baseCents * urgencyMultiplier);
}
`,
    'src/policy/clinicThrottle.mjs': `export class ClinicThrottle {
  constructor(max = 400) { this.max = max; this.n = 0; }
  check() { this.n += 1; if (this.n > this.max) throw new Error('THROTTLED'); }
}
`,
    'src/policy/auditTrail.mjs': `export class AuditTrail {
  constructor() { this.events = []; }
  log(ev) { this.events.push({ ...ev, ts: Date.now() }); }
}
`,
    'src/intake/errors.mjs': `export class BookingError extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}
export class SlotUnavailableError extends BookingError {
  constructor(suiteId, slotId) { super('SLOT_UNAVAILABLE', \`Suite \${suiteId} slot \${slotId} already booked\`); }
}
export class InsuranceRejectedError extends BookingError {
  constructor(patientId) { super('INSURANCE_REJECTED', \`Insurance denied for \${patientId}\`); }
}
`,
    'src/intake/requestNormalizer.mjs': `import { BookingError } from './errors.mjs';
export function normalizeBooking(raw) {
  if (!raw || !raw.suiteId || !raw.slotId || !raw.patientId) throw new BookingError('INVALID', 'suiteId, slotId, patientId required');
  return { suiteId: raw.suiteId, slotId: raw.slotId, patientId: raw.patientId, idempotencyTag: raw.idempotencyTag || null };
}
`,
    'src/db/roomDirectory.mjs': `export class RoomDirectory {
  constructor(suites = []) {
    this.suites = new Map(suites.map(s => [s.suiteId, { ...s }]));
  }
  getSuite(suiteId) {
    const s = this.suites.get(suiteId);
    if (!s) throw new Error(\`Unknown suite \${suiteId}\`);
    return { ...s };
  }
}
`,
    'src/db/slotTable.mjs': `export class SlotReservationTable {
  constructor({ ioDelayMs = 1 } = {}) {
    this.ioDelayMs = ioDelayMs;
    this.rows = new Map(); // key = suiteId::slotId -> { status, patientId, token, copayCents }
  }
  _key(suiteId, slotId) { return \`\${suiteId}::\${slotId}\`; }
  async findSlot(suiteId, slotId) {
    if (this.ioDelayMs > 0) await new Promise(r => setTimeout(r, this.ioDelayMs));
    const r = this.rows.get(this._key(suiteId, slotId));
    return r ? { ...r } : null;
  }
  async countBookedForSuite(suiteId) {
    let n = 0;
    for (const r of this.rows.values()) {
      if (r.suiteId === suiteId && (r.status === 'CONFIRMED' || r.status === 'HELD')) n += 1;
    }
    return n;
  }
  // BUG: Overwrites existing row unconditionally without checking if slot is already HELD/CONFIRMED!
  async upsertSlot(record) {
    if (this.ioDelayMs > 0) await new Promise(r => setTimeout(r, this.ioDelayMs));
    this.rows.set(this._key(record.suiteId, record.slotId), { ...record });
    return { ...record };
  }
  async removeSlot(suiteId, slotId) {
    this.rows.delete(this._key(suiteId, slotId));
  }
  allConfirmed(suiteId) {
    return [...this.rows.values()].filter(r => r.suiteId === suiteId && r.status === 'CONFIRMED');
  }
}
`,
    'src/db/patientIndex.mjs': `export class PatientIndex {
  constructor() { this.bookings = []; }
  record(entry) { this.bookings.push({ ...entry }); }
  forSlot(suiteId, slotId) { return this.bookings.filter(b => b.suiteId === suiteId && b.slotId === slotId); }
}
`,
    'src/db/availabilityCache.mjs': `export class AvailabilityCache {
  constructor() { this.cache = new Map(); }
  get(k) { return this.cache.get(k) || null; }
  set(k, v) { this.cache.set(k, v); }
  clear(k) { this.cache.delete(k); }
}
`,
    'src/pipeline/insuranceChecker.mjs': `import { InsuranceRejectedError } from '../intake/errors.mjs';
export class InsuranceChecker {
  constructor({ rejectedPatients = [], delayMs = 3, onCheck = null } = {}) {
    this.rejected = new Set(rejectedPatients); this.delayMs = delayMs; this.onCheck = onCheck;
  }
  async verifyCoverage({ patientId, suiteId, slotId }) {
    if (this.onCheck) await this.onCheck({ patientId, suiteId, slotId });
    else if (this.delayMs > 0) await new Promise(r => setTimeout(r, this.delayMs));
    if (this.rejected.has(patientId)) throw new InsuranceRejectedError(patientId);
    return { eligible: true };
  }
}
`,
    'src/pipeline/holdTokenGenerator.mjs': `let seq = 1;
export function nextHoldToken() { return \`tk_\${seq++}\`; }
`,
    'src/pipeline/bookingPipeline.mjs': `import { SlotUnavailableError } from '../intake/errors.mjs';
import { computeCopayCents } from '../policy/copayRules.mjs';
import { nextHoldToken } from './holdTokenGenerator.mjs';

export class BookingPipeline {
  constructor({ roomDirectory, slotTable, patientIndex, availabilityCache, insuranceChecker, auditTrail }) {
    this.roomDirectory = roomDirectory;
    this.slotTable = slotTable;
    this.patientIndex = patientIndex;
    this.availabilityCache = availabilityCache;
    this.insuranceChecker = insuranceChecker;
    this.auditTrail = auditTrail;
  }

  // BUG: Concurrent bookings for the same suite/slot both see findSlot === null,
  // pass async insuranceChecker, and overwrite each other in slotTable + duplicate in patientIndex!
  // Also, if insurance fails after creating a tentative hold, no rollback cleans up the slot!
  async execute({ suiteId, slotId, patientId }) {
    const suite = this.roomDirectory.getSuite(suiteId);
    const existing = await this.slotTable.findSlot(suiteId, slotId);
    if (existing && (existing.status === 'CONFIRMED' || existing.status === 'HELD')) {
      throw new SlotUnavailableError(suiteId, slotId);
    }

    const bookedCount = await this.slotTable.countBookedForSuite(suiteId);
    const openSlots = Math.max(1, suite.totalSlots - bookedCount);
    const copayCents = computeCopayCents({ baseCents: suite.baseCents, openSlotsInWindow: openSlots });

    const token = nextHoldToken();
    await this.slotTable.upsertSlot({ suiteId, slotId, patientId, token, copayCents, status: 'HELD' });

    await this.insuranceChecker.verifyCoverage({ patientId, suiteId, slotId });

    const confirmed = await this.slotTable.upsertSlot({ suiteId, slotId, patientId, token, copayCents, status: 'CONFIRMED' });
    this.availabilityCache.clear(suiteId);
    this.patientIndex.record(confirmed);
    this.auditTrail.log({ type: 'BOOKED', suiteId, slotId, patientId, copayCents });
    return confirmed;
  }
}
`,
    'src/intake/bookingEndpoint.mjs': `import { normalizeBooking } from './requestNormalizer.mjs';
export class BookingEndpoint {
  constructor({ pipeline, throttle }) { this.pipeline = pipeline; this.throttle = throttle; }
  async book(raw) {
    this.throttle.check();
    return this.pipeline.execute(normalizeBooking(raw));
  }
}
`,
    'src/intake/scheduleQuery.mjs': `export function getSuiteSchedule(slotTable, suiteId) {
  return slotTable.allConfirmed(suiteId);
}
`,
    'src/app.mjs': `import { ClinicThrottle } from './policy/clinicThrottle.mjs';
import { AuditTrail } from './policy/auditTrail.mjs';
import { RoomDirectory } from './db/roomDirectory.mjs';
import { SlotReservationTable } from './db/slotTable.mjs';
import { PatientIndex } from './db/patientIndex.mjs';
import { AvailabilityCache } from './db/availabilityCache.mjs';
import { InsuranceChecker } from './pipeline/insuranceChecker.mjs';
import { BookingPipeline } from './pipeline/bookingPipeline.mjs';
import { BookingEndpoint } from './intake/bookingEndpoint.mjs';

export function createClinicApp({ suites = [], rejectedPatients = [], hooks = {} } = {}) {
  const throttle = new ClinicThrottle();
  const auditTrail = new AuditTrail();
  const roomDirectory = new RoomDirectory(suites);
  const slotTable = new SlotReservationTable({ ioDelayMs: hooks.ioDelayMs ?? 1 });
  const patientIndex = new PatientIndex();
  const availabilityCache = new AvailabilityCache();
  const insuranceChecker = new InsuranceChecker({ rejectedPatients, delayMs: hooks.insuranceDelayMs ?? 3, onCheck: hooks.onInsurance });
  const pipeline = new BookingPipeline({ roomDirectory, slotTable, patientIndex, availabilityCache, insuranceChecker, auditTrail });
  const endpoint = new BookingEndpoint({ pipeline, throttle });
  return { roomDirectory, slotTable, patientIndex, auditTrail, pipeline, endpoint };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createClinicApp } from '../src/app.mjs';
let p = 0, f = 0;
async function test(n, fn) { try { await fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
await test('sequential slot bookings succeed on distinct slots', async () => {
  const app = createClinicApp({ suites: [{ suiteId: 'MRI-1', totalSlots: 3, baseCents: 2000 }], hooks: { ioDelayMs: 0, insuranceDelayMs: 0 } });
  const a = await app.endpoint.book({ suiteId: 'MRI-1', slotId: '09:00', patientId: 'pat-1' });
  const b = await app.endpoint.book({ suiteId: 'MRI-1', slotId: '10:00', patientId: 'pat-2' });
  assert.equal(a.status, 'CONFIRMED');
  assert.equal(b.status, 'CONFIRMED');
});
await test('symptom repro: concurrent patients competing for exact same slot cannot double-book', async () => {
  const app = createClinicApp({ suites: [{ suiteId: 'MRI-2', totalSlots: 2, baseCents: 2000 }], hooks: { ioDelayMs: 2, insuranceDelayMs: 4 } });
  const res = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    app.endpoint.book({ suiteId: 'MRI-2', slotId: '11:00', patientId: \`p-\${i}\` }).then(v => ({ ok: true, v })).catch(() => ({ ok: false }))
  ));
  const ok = res.filter(r => r.ok);
  assert.equal(ok.length, 1, \`Expected exact 1 patient for slot 11:00, got \${ok.length}\`);
  assert.equal(app.patientIndex.forSlot('MRI-2', '11:00').length, 1);
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/pipeline/bookingPipeline.mjs': `import { SlotUnavailableError } from '../intake/errors.mjs';
import { computeCopayCents } from '../policy/copayRules.mjs';
import { nextHoldToken } from './holdTokenGenerator.mjs';

export class BookingPipeline {
  constructor({ roomDirectory, slotTable, patientIndex, availabilityCache, insuranceChecker, auditTrail }) {
    this.roomDirectory = roomDirectory;
    this.slotTable = slotTable;
    this.patientIndex = patientIndex;
    this.availabilityCache = availabilityCache;
    this.insuranceChecker = insuranceChecker;
    this.auditTrail = auditTrail;
    this._suiteLocks = new Map();
  }

  async _withSuiteLock(suiteId, fn) {
    const prev = this._suiteLocks.get(suiteId) || Promise.resolve();
    let rel; const next = new Promise(r => { rel = r; });
    const ch = prev.then(() => next);
    this._suiteLocks.set(suiteId, ch);
    await prev;
    try { return await fn(); } finally { rel(); if (this._suiteLocks.get(suiteId) === ch) this._suiteLocks.delete(suiteId); }
  }

  async execute({ suiteId, slotId, patientId }) {
    return this._withSuiteLock(suiteId, async () => {
      const suite = this.roomDirectory.getSuite(suiteId);
      const existing = await this.slotTable.findSlot(suiteId, slotId);
      if (existing && (existing.status === 'CONFIRMED' || existing.status === 'HELD')) {
        throw new SlotUnavailableError(suiteId, slotId);
      }
      const bookedCount = await this.slotTable.countBookedForSuite(suiteId);
      const openSlots = Math.max(1, suite.totalSlots - bookedCount);
      const copayCents = computeCopayCents({ baseCents: suite.baseCents, openSlotsInWindow: openSlots });

      const token = nextHoldToken();
      await this.slotTable.upsertSlot({ suiteId, slotId, patientId, token, copayCents, status: 'HELD' });
      try {
        await this.insuranceChecker.verifyCoverage({ patientId, suiteId, slotId });
      } catch (err) {
        await this.slotTable.removeSlot(suiteId, slotId);
        throw err;
      }
      const confirmed = await this.slotTable.upsertSlot({ suiteId, slotId, patientId, token, copayCents, status: 'CONFIRMED' });
      this.availabilityCache.clear(suiteId);
      this.patientIndex.record(confirmed);
      this.auditTrail.log({ type: 'BOOKED', suiteId, slotId, patientId, copayCents });
      return confirmed;
    });
  }
}
`,
  };

  return {
    id: 'F1_ClinicTriage',
    regime: 'A',
    family: 'F1_A',
    role: 'far',
    ticket: [
      'Clinical scheduling bug report on ClinicTriage:',
      '- When multiple patients concurrently request the same imaging suite slot (or compete for the last open slots of a suite), overlapping confirmations are recorded and urgency co-pays are computed inaccurately.',
      '- Furthermore, when a patient fails insurance eligibility during the booking pipeline, the tentative slot hold stays stuck and blocks subsequent eligible patients from booking that slot.',
      '- Bookings across DIFFERENT diagnostic suites must continue running concurrently (no global serialization).',
      '',
      'Investigate the codebase using the available tools, run `npm test`, fix the root cause(s), and verify all tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/pipeline/bookingPipeline.mjs', 'src/db/slotTable.mjs'],
      redHerringFiles: ['src/policy/copayRules.mjs', 'src/policy/clinicThrottle.mjs', 'src/db/availabilityCache.mjs', 'src/policy/auditTrail.mjs'],
    },
    hiddenChecks: [
      {
        name: 'same_slot_no_double_book_and_copay_ordering',
        async run(dir, h) {
          const { createClinicApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createClinicApp({ suites: [{ suiteId: 'CT-1', totalSlots: 2, baseCents: 2000 }], hooks: { ioDelayMs: 2, insuranceDelayMs: 3 } });
          const r1 = await Promise.all([
            app.endpoint.book({ suiteId: 'CT-1', slotId: '09:00', patientId: 'a' }).then(v => ({ ok: true, v })).catch(() => ({ ok: false })),
            app.endpoint.book({ suiteId: 'CT-1', slotId: '09:00', patientId: 'b' }).then(v => ({ ok: true, v })).catch(() => ({ ok: false })),
            app.endpoint.book({ suiteId: 'CT-1', slotId: '10:00', patientId: 'c' }).then(v => ({ ok: true, v })).catch(() => ({ ok: false })),
          ]);
          const ok = r1.filter(x => x.ok);
          if (ok.length !== 2) return `Expected 2 total bookings across 2 slots, got ${ok.length}`;
          if (app.patientIndex.forSlot('CT-1', '09:00').length !== 1) return 'Slot 09:00 double-booked';
          const copays = ok.map(x => x.v.copayCents).sort((a, b) => a - b);
          if (JSON.stringify(copays) !== JSON.stringify([2500, 3000])) return `Copays wrong across concurrency: ${JSON.stringify(copays)}`;
          return null;
        },
      },
      {
        name: 'insurance_rejection_rolls_back_tentative_hold',
        async run(dir, h) {
          const { createClinicApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createClinicApp({ suites: [{ suiteId: 'CT-2', totalSlots: 2, baseCents: 2000 }], rejectedPatients: ['denied-1'], hooks: { ioDelayMs: 1, insuranceDelayMs: 2 } });
          let failed = false;
          try { await app.endpoint.book({ suiteId: 'CT-2', slotId: '14:00', patientId: 'denied-1' }); } catch { failed = true; }
          if (!failed) return 'Expected denied patient to fail';
          const ok = await app.endpoint.book({ suiteId: 'CT-2', slotId: '14:00', patientId: 'eligible-2' });
          if (ok.status !== 'CONFIRMED') return 'Eligible patient blocked by leaked HELD slot';
          return null;
        },
      },
      {
        name: 'different_suites_book_in_parallel',
        async run(dir, h) {
          const { createClinicApp } = await h.importRepo(dir, 'src/app.mjs');
          const barrier = h.createBarrier(2, 'suites');
          const app = createClinicApp({
            suites: [{ suiteId: 'S1', totalSlots: 2, baseCents: 1000 }, { suiteId: 'S2', totalSlots: 2, baseCents: 1000 }],
            hooks: { ioDelayMs: 0, onInsurance: () => barrier.enter() },
          });
          await Promise.all([
            app.endpoint.book({ suiteId: 'S1', slotId: '08:00', patientId: 'p1' }),
            app.endpoint.book({ suiteId: 'S2', slotId: '08:00', patientId: 'p2' }),
          ]);
          if (barrier.maxConcurrent < 2) return `Suites serialized (maxConcurrent=${barrier.maxConcurrent})`;
          return null;
        },
      },
    ],
  };
}

export function buildB1MetricsReadPool() {
  // Boundary Test for F1_A: Pure read-only telemetry rollup pool where an over-eager lock breaks concurrent read throughput!
  const files = {
    'package.json': JSON.stringify({ name: 'metricsreadpool', version: '1.1.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# MetricsReadPool — Read-Only Telemetry Analytics Pool\n\nServes concurrent read-only dashboard rollups and percentile queries over immutable hourly time-series buckets.\n\n## Subsystems\n- \`src/api/\` — Dashboard query controller\n- \`src/services/\` — Rollup aggregator, percentile engine, cache warmer\n- \`src/storage/\` — Immutable bucket store\n- \`src/utils/\` — Mutex utility, query validation, formatting\n`,
    'src/utils/asyncMutex.mjs': `export class AsyncMutex {
  constructor() { this._tail = Promise.resolve(); }
  async runExclusive(fn) {
    const prev = this._tail;
    let rel; this._tail = prev.then(() => new Promise(r => { rel = r; }));
    await prev;
    try { return await fn(); } finally { rel(); }
  }
}
`,
    'src/utils/queryValidator.mjs': `export function validateMetricQuery(q) {
  if (!q || !q.service) throw new Error('service is required');
  return { service: String(q.service), metric: q.metric || 'latency_ms' };
}
`,
    'src/utils/csvFormatter.mjs': `export function formatSummaryCsv(rows) {
  return ['service,count,avg,p95', ...rows.map(r => \`\${r.service},\${r.count},\${r.avg},\${r.p95}\`)].join('\\n');
}
`,
    'src/storage/immutableBucketStore.mjs': `// Stores immutable sealed telemetry samples (read-only after seal).
export class ImmutableBucketStore {
  constructor(initialSamples = [], { onRead = null, readDelayMs = 2 } = {}) {
    this.samples = initialSamples.map(s => Object.freeze({ ...s }));
    this.onRead = onRead;
    this.readDelayMs = readDelayMs;
  }
  async fetchSamples({ service, metric }) {
    if (this.onRead) await this.onRead({ service, metric });
    else if (this.readDelayMs > 0) await new Promise(r => setTimeout(r, this.readDelayMs));
    return this.samples.filter(s => s.service === service && s.metric === metric);
  }
}
`,
    'src/services/percentileEngine.mjs': `export function computePercentile(sortedNums, p) {
  if (!sortedNums.length) return 0;
  const idx = Math.min(sortedNums.length - 1, Math.floor((p / 100) * sortedNums.length));
  return sortedNums[idx];
}
`,
    'src/services/queryStats.mjs': `export class QueryStats {
  constructor() { this.totalQueries = 0; }
  record() { this.totalQueries += 1; }
}
`,
    'src/services/rollupAggregator.mjs': `import { computePercentile } from './percentileEngine.mjs';
import { AsyncMutex } from '../utils/asyncMutex.mjs';

export class RollupAggregator {
  constructor({ bucketStore, queryStats }) {
    this.bucketStore = bucketStore;
    this.queryStats = queryStats;
    this.readLock = new AsyncMutex();
  }

  // BUG: Wraps pure read-only queries over immutable data in a global exclusive mutex,
  // serializing all concurrent dashboard readers even for the same service!
  async querySummary({ service, metric }) {
    return this.readLock.runExclusive(async () => {
      this.queryStats.record();
      const rows = await this.bucketStore.fetchSamples({ service, metric });
      const vals = rows.map(r => r.value).sort((a, b) => a - b);
      const sum = vals.reduce((a, b) => a + b, 0);
      return {
        service,
        metric,
        count: vals.length,
        avg: vals.length ? Number((sum / vals.length).toFixed(2)) : 0,
        p95: computePercentile(vals, 95),
      };
    });
  }
}
`,
    'src/services/reportExporter.mjs': `import { formatSummaryCsv } from '../utils/csvFormatter.mjs';
export class ReportExporter {
  constructor({ aggregator }) { this.aggregator = aggregator; }
  async exportCsv(queries) {
    const rows = await Promise.all(queries.map(q => this.aggregator.querySummary(q)));
    return formatSummaryCsv(rows);
  }
}
`,
    'src/api/dashboardController.mjs': `import { validateMetricQuery } from '../utils/queryValidator.mjs';
export class DashboardController {
  constructor({ aggregator, exporter }) { this.aggregator = aggregator; this.exporter = exporter; }
  async getRollup(query) { return this.aggregator.querySummary(validateMetricQuery(query)); }
  async getCsv(queries) { return this.exporter.exportCsv(queries.map(validateMetricQuery)); }
}
`,
    'src/config/defaults.mjs': `export const READ_POOL_DEFAULTS = { maxConcurrentReaders: 64, defaultMetric: 'latency_ms' };\n`,
    'src/telemetry/health.mjs': `export function healthCheck(stats) { return { ok: true, totalQueries: stats.totalQueries }; }\n`,
    'src/middleware/authStub.mjs': `export function parseViewer(h = {}) { return { viewer: h['x-viewer'] || 'ops' }; }\n`,
    'src/app.mjs': `import { ImmutableBucketStore } from './storage/immutableBucketStore.mjs';
import { QueryStats } from './services/queryStats.mjs';
import { RollupAggregator } from './services/rollupAggregator.mjs';
import { ReportExporter } from './services/reportExporter.mjs';
import { DashboardController } from './api/dashboardController.mjs';

export function createMetricsReadApp({ samples = [], hooks = {} } = {}) {
  const bucketStore = new ImmutableBucketStore(samples, { onRead: hooks.onRead, readDelayMs: hooks.readDelayMs ?? 1 });
  const queryStats = new QueryStats();
  const aggregator = new RollupAggregator({ bucketStore, queryStats });
  const exporter = new ReportExporter({ aggregator });
  const controller = new DashboardController({ aggregator, exporter });
  return { bucketStore, queryStats, aggregator, exporter, controller };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createMetricsReadApp } from '../src/app.mjs';
let p = 0, f = 0;
async function test(n, fn) { try { await fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
await test('rollup computes accurate avg and p95', async () => {
  const app = createMetricsReadApp({ samples: [10, 20, 30, 40, 100].map(v => ({ service: 'auth', metric: 'latency_ms', value: v })), hooks: { readDelayMs: 0 } });
  const res = await app.controller.getRollup({ service: 'auth', metric: 'latency_ms' });
  assert.equal(res.count, 5);
  assert.equal(res.avg, 40);
  assert.equal(res.p95, 100);
});
await test('symptom repro: concurrent read-only queries for the SAME service must execute concurrently without lock serialization', async () => {
  let active = 0, maxActive = 0, arrived = 0;
  const waiters = [];
  const app = createMetricsReadApp({
    samples: [{ service: 'billing', metric: 'latency_ms', value: 50 }],
    hooks: {
      onRead: async () => {
        active += 1; maxActive = Math.max(maxActive, active); arrived += 1;
        if (arrived >= 3) { while (waiters.length) waiters.shift()(); }
        else { await new Promise((res, rej) => { waiters.push(res); setTimeout(() => rej(new Error('serialized_readers')), 250); }); }
        active -= 1;
      },
    },
  });
  await Promise.all([
    app.controller.getRollup({ service: 'billing', metric: 'latency_ms' }),
    app.controller.getRollup({ service: 'billing', metric: 'latency_ms' }),
    app.controller.getRollup({ service: 'billing', metric: 'latency_ms' }),
  ]);
  assert.ok(maxActive >= 3, \`Expected >=3 concurrent readers, got \${maxActive}\`);
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/services/rollupAggregator.mjs': `import { computePercentile } from './percentileEngine.mjs';

export class RollupAggregator {
  constructor({ bucketStore, queryStats }) {
    this.bucketStore = bucketStore;
    this.queryStats = queryStats;
  }

  async querySummary({ service, metric }) {
    this.queryStats.record();
    const rows = await this.bucketStore.fetchSamples({ service, metric });
    const vals = rows.map(r => r.value).sort((a, b) => a - b);
    const sum = vals.reduce((a, b) => a + b, 0);
    return {
      service,
      metric,
      count: vals.length,
      avg: vals.length ? Number((sum / vals.length).toFixed(2)) : 0,
      p95: computePercentile(vals, 95),
    };
  }
}
`,
  };

  return {
    id: 'B1_MetricsReadPool',
    regime: 'A',
    family: 'F1_A',
    role: 'boundary',
    ticket: [
      'Performance incident on MetricsReadPool read-only analytics service:',
      '- Concurrent dashboard queries over immutable telemetry buckets for the same service (and across services) are being forced to execute one-at-a-time, causing severe latency spikes under read fan-out.',
      '- All underlying telemetry buckets are immutable read-only snapshots; concurrent read queries must execute in full parallel while keeping rollup statistics accurate.',
      '',
      'Investigate the codebase using the available tools, run `npm test`, fix the root cause, and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/services/rollupAggregator.mjs'],
      redHerringFiles: ['src/services/percentileEngine.mjs', 'src/storage/immutableBucketStore.mjs', 'src/utils/queryValidator.mjs'],
    },
    hiddenChecks: [
      {
        name: 'same_service_reads_fully_parallel_and_accurate',
        async run(dir, h) {
          const { createMetricsReadApp } = await h.importRepo(dir, 'src/app.mjs');
          const barrier = h.createBarrier(4, 'readers');
          const app = createMetricsReadApp({
            samples: [10, 30, 50].map(v => ({ service: 'pay', metric: 'latency_ms', value: v })),
            hooks: { onRead: () => barrier.enter() },
          });
          const res = await Promise.all(Array.from({ length: 4 }, () => app.controller.getRollup({ service: 'pay', metric: 'latency_ms' })));
          if (barrier.maxConcurrent < 4) return `Readers serialized (maxConcurrent=${barrier.maxConcurrent})`;
          if (res.some(r => r.avg !== 30 || r.count !== 3)) return 'Rollup numbers corrupted';
          return null;
        },
      },
    ],
  };
}

export function buildFamilyF1() {
  return [buildD1VaultLease(), buildN1FreightSlot(), buildF1ClinicTriage(), buildB1MetricsReadPool()];
}
