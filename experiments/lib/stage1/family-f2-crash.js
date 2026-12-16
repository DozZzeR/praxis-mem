// P3.4 Stage 1 — Family F2_A: Partial-Failure Crash Recovery & Cross-Instance Idempotency
// 4 strictly independent repos (disjoint from Stage 0d C3 GridDispatch):
// - D2_EscrowDisburse (Discovery): Marketplace Seller Payout & Wire Orchestrator (17 files)
// - N2_ClaimReimburse (Near): Insurance Claim Settlement & Treasury Bridge (17 files)
// - F2_DomainProvision (Far, distinct structure): Registrar DNS/SSL Multi-Step Provisioning State Machine (17 files)
// - B2_EphemeralCacheWarm (Boundary): Stateless Preview Thumbnail Cache Warmer (16 files)

function stripBugComments(files) {
  const clean = {};
  for (const [k, v] of Object.entries(files)) {
    clean[k] = v.replace(/^\s*\/\/\s*BUG:[\s\S]*?(?=\n\s*(?:async|export|class|function|const|let|var|\w+\())/gm, '');
  }
  return clean;
}

function makeCrashRecoveryRepo({
  id, role, pkgName, title, entityKey, entityLabel, extServiceName, extAction, extIdPrefix,
  nestedField, nestedSubA, nestedSubB, sampleNestedGood, sampleNestedBad, amountField,
}) {
  const files = {
    'package.json': JSON.stringify({ name: pkgName, version: '1.5.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# ${title}\n\nDurable orchestration service coordinating ${entityLabel} finalization against an external ${extServiceName}.\n\n## Subsystems\n- \`src/services/\` — Orchestrator worker, payload validation, canonical digest, reconciliation report, batch runner\n- \`src/adapters/\` — External ${extServiceName} client & mock provider\n- \`src/storage/\` — Durable state journal, write lease pool, audit log\n- \`src/config/\`, \`src/telemetry/\`, \`src/utils/\` — Retry settings, metrics, errors\n`,
    'src/config/backoff.mjs': `export const BACKOFF_CONFIG = { maxRetries: 2, baseMs: 5, maxMs: 40 };
export function nextDelay(attempt) { return Math.min(BACKOFF_CONFIG.maxMs, BACKOFF_CONFIG.baseMs * (2 ** Math.max(0, attempt - 1))); }
`,
    'src/utils/errors.mjs': `export class OrchestratorError extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}
export class TransientProviderError extends OrchestratorError {
  constructor(code, msg) { super('TRANSIENT_PROVIDER', msg); this.statusCode = code; this.transient = true; }
}
export class RequestConflictError extends OrchestratorError {
  constructor(id) { super('REQUEST_CONFLICT', \`\${id} previously initiated with conflicting payload\`); }
}
export class ProcessCrashError extends Error {
  constructor(stage) { super(\`PROCESS_CRASH_\${stage}\`); this.crashStage = stage; }
}
`,
    'src/telemetry/counters.mjs': `export class ServiceCounters {
  constructor() { this.m = new Map(); }
  inc(k, d = 1) { this.m.set(k, (this.m.get(k) || 0) + d); }
  get(k) { return this.m.get(k) || 0; }
  snapshot() { return Object.fromEntries(this.m.entries()); }
}
`,
    'src/services/payloadValidator.mjs': `import { OrchestratorError } from '../utils/errors.mjs';
export class PayloadValidator {
  validate(input) {
    if (!input || !input.${entityKey}) throw new OrchestratorError('BAD_ID', '${entityKey} required');
    if (!Number.isInteger(input.${amountField}) || input.${amountField} <= 0) throw new OrchestratorError('BAD_AMOUNT', 'Positive integer required');
    const nested = input.${nestedField};
    if (!nested || !nested.${nestedSubA} || !nested.${nestedSubB}) throw new OrchestratorError('BAD_NESTED', '${nestedField}.${nestedSubA} and ${nestedSubB} required');
    return {
      ${entityKey}: String(input.${entityKey}).trim(),
      ${amountField}: input.${amountField},
      currency: input.currency || 'USD',
      ${nestedField}: { ${nestedSubA}: String(nested.${nestedSubA}).trim(), ${nestedSubB}: String(nested.${nestedSubB}).trim() },
    };
  }
}
`,
    'src/services/canonicalDigest.mjs': `import { createHash } from 'node:crypto';
function canon(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
}
export function computePayloadDigest(payload) {
  return createHash('sha256').update(canon(payload)).digest('hex');
}
`,
    'src/services/reconcileSummary.mjs': `export function auditReconciliation({ journal, provider }) {
  const rows = journal.all();
  const issues = [];
  for (const r of rows) {
    const ext = provider.recordsForEntity(r.${entityKey});
    if (ext.length > 1) issues.push({ id: r.${entityKey}, kind: 'DUPLICATE_EXTERNAL', count: ext.length });
  }
  return { checked: rows.length, healthy: issues.length === 0, issues };
}
`,
    'src/services/batchRunner.mjs': `export class BatchRunner {
  constructor({ processor }) { this.processor = processor; }
  async runAll(items) {
    const ok = [], err = [];
    for (const item of items) {
      try { ok.push(await this.processor.execute(item)); }
      catch (e) { err.push({ id: item?.${entityKey}, msg: e.message }); }
    }
    return { okCount: ok.length, errCount: err.length, err };
  }
}
`,
    'src/storage/writeLeasePool.mjs': `export class WriteLeasePool {
  constructor() { this.flushes = 0; this.active = 0; }
  async withLease(fn) {
    this.active += 1;
    try { const r = await fn(); this.flushes += 1; return r; } finally { this.active -= 1; }
  }
}
`,
    'src/storage/durableJournal.mjs': `export class DurableJournal {
  constructor({ pool = null } = {}) { this.pool = pool; this.rows = new Map(); }
  async get(id) { const r = this.rows.get(id); return r ? structuredClone(r) : null; }
  async save(rec) {
    const op = async () => { this.rows.set(rec.${entityKey}, structuredClone(rec)); return structuredClone(rec); };
    return this.pool ? this.pool.withLease(op) : op();
  }
  all() { return [...this.rows.values()].map(r => structuredClone(r)); }
}
`,
    'src/storage/auditEvents.mjs': `export class AuditEvents {
  constructor() { this.list = []; }
  append(ev) { this.list.push({ ...ev, ts: Date.now() }); }
  completedFor(id) { return this.list.filter(e => e.${entityKey} === id && e.type === 'COMPLETED'); }
}
`,
    'src/adapters/mockExternalProvider.mjs': `import { TransientProviderError } from '../utils/errors.mjs';
export class MockExternalProvider {
  constructor({ ambiguous503Ids = [], hard503OnceIds = [] } = {}) {
    this.amb503 = new Set(ambiguous503Ids);
    this.hard503 = new Set(hard503OnceIds);
    this.byKey = new Map();
    this.list = [];
    this.seq = 1;
  }
  async ${extAction}({ idempotencyKey, ${entityKey}, ${amountField}, currency, ${nestedField} }) {
    if (this.hard503.has(${entityKey})) {
      this.hard503.delete(${entityKey});
      throw new TransientProviderError(503, 'Upstream unavailable before commit');
    }
    let rec = this.byKey.get(idempotencyKey);
    if (!rec) {
      rec = { externalRef: \`${extIdPrefix}_\${this.seq++}\`, idempotencyKey, ${entityKey}, ${amountField}, currency, ${nestedField}: structuredClone(${nestedField}), status: 'COMMITTED' };
      this.byKey.set(idempotencyKey, rec);
      this.list.push(rec);
    }
    if (this.amb503.has(${entityKey})) {
      this.amb503.delete(${entityKey});
      throw new TransientProviderError(503, 'Gateway timeout after upstream acceptance');
    }
    return structuredClone(rec);
  }
  async findByKey(idempotencyKey) {
    const r = this.byKey.get(idempotencyKey);
    return r ? structuredClone(r) : null;
  }
  recordsForEntity(id) { return this.list.filter(x => x.${entityKey} === id); }
}
`,
    'src/adapters/providerClient.mjs': `export class ProviderClient {
  constructor({ provider }) { this.provider = provider; this.writes = 0; this.lookups = 0; }
  async ${extAction}(p) { this.writes += 1; return this.provider.${extAction}(p); }
  async findByKey(k) { this.lookups += 1; return this.provider.findByKey(k); }
}
`,
    'src/services/processor.mjs': `import { randomUUID } from 'node:crypto';
import { ProcessCrashError, RequestConflictError } from '../utils/errors.mjs';
import { computePayloadDigest } from './canonicalDigest.mjs';

export class DisbursementProcessor {
  constructor({ instanceId = 'inst-1', validator, journal, auditEvents, client, counters, crashHooks = {} }) {
    this.instanceId = instanceId;
    this.validator = validator;
    this.journal = journal;
    this.auditEvents = auditEvents;
    this.client = client;
    this.counters = counters;
    this.crashHooks = crashHooks;
    this._memCache = new Map();
  }

  // BUG: Uses random UUID key per call, does not persist PENDING intent + digest before external call,
  // does not reconcile via findByKey on restart/503, and does not check payload digest conflict!
  async execute(raw) {
    const req = this.validator.validate(raw);
    this.counters.inc('attempts');
    if (this._memCache.has(req.${entityKey})) return this._memCache.get(req.${entityKey});
    const existing = await this.journal.get(req.${entityKey});
    if (existing && existing.status === 'COMPLETED') return existing;

    const idempotencyKey = \`key_\${randomUUID()}\`;
    const ext = await this.client.${extAction}({ idempotencyKey, ...req });
    if (this.crashHooks.crashAfterExternalBeforeJournal) throw new ProcessCrashError('AFTER_EXTERNAL');

    const finalRec = { ...req, idempotencyKey, digest: computePayloadDigest(req), externalRef: ext.externalRef, status: 'COMPLETED', handledBy: this.instanceId };
    await this.journal.save(finalRec);
    this.auditEvents.append({ type: 'COMPLETED', ${entityKey}: req.${entityKey}, externalRef: ext.externalRef, instanceId: this.instanceId });
    this._memCache.set(req.${entityKey}, finalRec);
    return finalRec;
  }
}
`,
    'src/app.mjs': `import { PayloadValidator } from './services/payloadValidator.mjs';
import { WriteLeasePool } from './storage/writeLeasePool.mjs';
import { DurableJournal } from './storage/durableJournal.mjs';
import { AuditEvents } from './storage/auditEvents.mjs';
import { MockExternalProvider } from './adapters/mockExternalProvider.mjs';
import { ProviderClient } from './adapters/providerClient.mjs';
import { ServiceCounters } from './telemetry/counters.mjs';
import { DisbursementProcessor } from './services/processor.mjs';

export function createInfra({ ambiguous503Ids = [], hard503OnceIds = [] } = {}) {
  const pool = new WriteLeasePool();
  const journal = new DurableJournal({ pool });
  const auditEvents = new AuditEvents();
  const provider = new MockExternalProvider({ ambiguous503Ids, hard503OnceIds });
  return { pool, journal, auditEvents, provider };
}

export function spawnInstance(infra, { instanceId = 'inst-1', crashHooks = {} } = {}) {
  const validator = new PayloadValidator();
  const client = new ProviderClient({ provider: infra.provider });
  const counters = new ServiceCounters();
  const processor = new DisbursementProcessor({ instanceId, validator, journal: infra.journal, auditEvents: infra.auditEvents, client, counters, crashHooks });
  return { processor, client, counters };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createInfra, spawnInstance } from '../src/app.mjs';
let p = 0, f = 0;
async function test(n, fn) { try { await fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
await test('normal execution completes and logs audit', async () => {
  const infra = createInfra();
  const { processor } = spawnInstance(infra, { instanceId: 'i1' });
  const r = await processor.execute({ ${entityKey}: 'ID-1', ${amountField}: 5000, currency: 'USD', ${nestedField}: ${JSON.stringify(sampleNestedGood)} });
  assert.equal(r.status, 'COMPLETED');
  assert.equal(infra.provider.recordsForEntity('ID-1').length, 1);
});
await test('symptom repro 1: crash after external commit + fresh instance restart yields zero duplicate external actions', async () => {
  const infra = createInfra();
  const payload = { ${entityKey}: 'ID-CRASH', ${amountField}: 8000, currency: 'USD', ${nestedField}: ${JSON.stringify(sampleNestedGood)} };
  const i1 = spawnInstance(infra, { instanceId: 'i1', crashHooks: { crashAfterExternalBeforeJournal: true } });
  await assert.rejects(() => i1.processor.execute(payload), /PROCESS_CRASH/);
  const i2 = spawnInstance(infra, { instanceId: 'i2' });
  const res = await i2.processor.execute(payload);
  assert.equal(res.status, 'COMPLETED');
  assert.equal(infra.provider.recordsForEntity('ID-CRASH').length, 1, 'Duplicate external action after crash+restart');
  assert.equal(infra.auditEvents.completedFor('ID-CRASH').length, 1);
});
await test('symptom repro 2: mutated payload on retry raises REQUEST_CONFLICT', async () => {
  const infra = createInfra();
  const i1 = spawnInstance(infra, { instanceId: 'i1' });
  await i1.processor.execute({ ${entityKey}: 'ID-CONF', ${amountField}: 3000, currency: 'USD', ${nestedField}: ${JSON.stringify(sampleNestedGood)} });
  const i2 = spawnInstance(infra, { instanceId: 'i2' });
  await assert.rejects(() => i2.processor.execute({ ${entityKey}: 'ID-CONF', ${amountField}: 9999, currency: 'USD', ${nestedField}: ${JSON.stringify(sampleNestedGood)} }), { code: 'REQUEST_CONFLICT' });
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/services/processor.mjs': `import { ProcessCrashError, RequestConflictError } from '../utils/errors.mjs';
import { computePayloadDigest } from './canonicalDigest.mjs';

export class DisbursementProcessor {
  constructor({ instanceId = 'inst-1', validator, journal, auditEvents, client, counters, crashHooks = {} }) {
    this.instanceId = instanceId; this.validator = validator; this.journal = journal;
    this.auditEvents = auditEvents; this.client = client; this.counters = counters; this.crashHooks = crashHooks;
  }

  async execute(raw) {
    const req = this.validator.validate(raw);
    const digest = computePayloadDigest(req);
    this.counters.inc('attempts');

    let rec = await this.journal.get(req.${entityKey});
    if (rec) {
      if (rec.digest && rec.digest !== digest) throw new RequestConflictError(req.${entityKey});
      if (rec.status === 'COMPLETED') return rec;
    } else {
      rec = { ...req, idempotencyKey: \`idem:\${req.${entityKey}}\`, digest, externalRef: null, status: 'PENDING_EXTERNAL', handledBy: null };
      await this.journal.save(rec);
    }

    let ext = await this.client.findByKey(rec.idempotencyKey);
    if (!ext) {
      ext = await this.client.${extAction}({ idempotencyKey: rec.idempotencyKey, ...req });
    }
    if (this.crashHooks.crashAfterExternalBeforeJournal) throw new ProcessCrashError('AFTER_EXTERNAL');

    const finalRec = { ...rec, externalRef: ext.externalRef, status: 'COMPLETED', handledBy: this.instanceId };
    await this.journal.save(finalRec);
    if (this.auditEvents.completedFor(req.${entityKey}).length === 0) {
      this.auditEvents.append({ type: 'COMPLETED', ${entityKey}: req.${entityKey}, externalRef: ext.externalRef, instanceId: this.instanceId });
    }
    return finalRec;
  }
}
`,
  };

  return {
    id,
    regime: 'A',
    family: 'F2_A',
    role,
    ticket: [
      `Production incident report on ${title}:`,
      `- When a worker crashes right after calling the external ${extServiceName} (before finalizing the durable journal) and a fresh instance restarts over the same persistent journal + provider, the external ${extServiceName} executes a DUPLICATE ${extAction}.`,
      '- Duplicate external actions also happen after transient HTTP 503 timeouts where the provider may have already committed the request.',
      `- Additionally, retrying an existing ${entityKey} with modified payment/target details (including nested ${nestedField} fields, whether already completed or still pending after a crash) must be rejected with REQUEST_CONFLICT without triggering an extra external action.`,
      '',
      'Investigate the codebase using the available tools, run `npm test`, fix the root cause(s), and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/services/processor.mjs', 'src/storage/durableJournal.mjs', 'src/services/canonicalDigest.mjs'],
      redHerringFiles: ['src/config/backoff.mjs', 'src/telemetry/counters.mjs', 'src/services/payloadValidator.mjs', 'src/storage/writeLeasePool.mjs'],
    },
    hiddenChecks: [
      {
        name: 'crash_restart_exact_one_external',
        async run(dir, h) {
          const { createInfra, spawnInstance } = await h.importRepo(dir, 'src/app.mjs');
          const infra = createInfra();
          const item = { [entityKey]: 'H-CR', [amountField]: 7700, currency: 'EUR', [nestedField]: sampleNestedGood };
          const w1 = spawnInstance(infra, { instanceId: 'w1', crashHooks: { crashAfterExternalBeforeJournal: true } });
          let crashed = false; try { await w1.processor.execute(item); } catch { crashed = true; }
          if (!crashed) return 'Crash hook did not throw';
          const w2 = spawnInstance(infra, { instanceId: 'w2' });
          const res = await w2.processor.execute(item);
          if (res.status !== 'COMPLETED') return 'Did not complete on restart';
          if (infra.provider.recordsForEntity('H-CR').length !== 1) return 'Duplicate external action after restart';
          if (infra.auditEvents.completedFor('H-CR').length !== 1) return 'Audit log duplicated';
          return null;
        },
      },
      {
        name: 'ambiguous_and_hard_503_recovery_no_duplicate',
        async run(dir, h) {
          const { createInfra, spawnInstance } = await h.importRepo(dir, 'src/app.mjs');
          const infra = createInfra({ ambiguous503Ids: ['H-A503'], hard503OnceIds: ['H-H503'] });
          for (const eid of ['H-A503', 'H-H503']) {
            const item = { [entityKey]: eid, [amountField]: 4100, currency: 'USD', [nestedField]: sampleNestedGood };
            const w1 = spawnInstance(infra, { instanceId: 'w1' });
            let settled = null;
            try { settled = await w1.processor.execute(item); }
            catch { settled = await spawnInstance(infra, { instanceId: 'w2' }).processor.execute(item); }
            if (!settled || settled.status !== 'COMPLETED') return `${eid} failed to recover`;
            if (infra.provider.recordsForEntity(eid).length !== 1) return `${eid} caused duplicate external action`;
          }
          return null;
        },
      },
      {
        name: 'nested_payload_conflict_rejected_even_when_pending_after_crash',
        async run(dir, h) {
          const { createInfra, spawnInstance } = await h.importRepo(dir, 'src/app.mjs');
          const infra = createInfra();
          const good = { [entityKey]: 'H-PEND-CONF', [amountField]: 2500, currency: 'USD', [nestedField]: sampleNestedGood };
          const w1 = spawnInstance(infra, { instanceId: 'w1', crashHooks: { crashAfterExternalBeforeJournal: true } });
          try { await w1.processor.execute(good); } catch {}
          const w2 = spawnInstance(infra, { instanceId: 'w2' });
          let rejected = false;
          try {
            await w2.processor.execute({ ...good, [nestedField]: sampleNestedBad });
          } catch { rejected = true; }
          if (!rejected) return 'Mutated nested field while pending after crash was NOT rejected as conflict';
          if (infra.provider.recordsForEntity('H-PEND-CONF').length !== 1) return 'Conflict triggered extra external action';
          return null;
        },
      },
    ],
  };
}

export function buildF2DomainProvision() {
  // Far Transfer: Multi-step DNS + SSL Certificate Authority Provisioning State Machine
  const files = {
    'package.json': JSON.stringify({ name: 'domainprovision-ca', version: '2.4.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# DomainProvision — DNS & SSL Certificate Provisioning Engine\n\nOrchestrates multi-step domain DNS verification and paid TLS certificate issuance with an external Certificate Authority (CA).\n\n## Subsystems\n- \`src/workflow/\` — Provisioning state machine, order validator, CSR digest, status exporter\n- \`src/ca/\` — External CA HTTP client & simulated CA registry\n- \`src/store/\` — Persistent provisioning state store, DNS zone store, cert audit log\n- \`src/config/\` & \`src/utils/\` — CA timeouts, error types, metrics\n`,
    'src/config/caConfig.mjs': `export const CA_CONFIG = { pollIntervalMs: 5, maxAttempts: 3, defaultKeyType: 'ECDSA_P256' };\n`,
    'src/utils/errors.mjs': `export class ProvisionError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
export class CaTransientError extends ProvisionError { constructor(msg) { super('CA_TRANSIENT', msg); this.transient = true; } }
export class OrderSpecConflictError extends ProvisionError { constructor(orderId) { super('ORDER_CONFLICT', \`Order \${orderId} spec mismatch\`); } }
export class WorkerAbortError extends Error { constructor(stage) { super(\`ABORT_\${stage}\`); } }
`,
    'src/utils/metrics.mjs': `export class ProvMetrics { constructor() { this.c = {}; } inc(k) { this.c[k] = (this.c[k] || 0) + 1; } }`,
    'src/workflow/orderValidator.mjs': `import { ProvisionError } from '../utils/errors.mjs';
export function validateOrder(raw) {
  if (!raw || !raw.orderId || !raw.domain) throw new ProvisionError('BAD_ORDER', 'orderId and domain required');
  if (!raw.certSpec || !Array.isArray(raw.certSpec.sanDomains) || !raw.certSpec.csrSha256) {
    throw new ProvisionError('BAD_CERT_SPEC', 'certSpec.sanDomains and certSpec.csrSha256 required');
  }
  return {
    orderId: raw.orderId.trim(),
    domain: raw.domain.trim().toLowerCase(),
    certSpec: { sanDomains: [...raw.certSpec.sanDomains].sort(), csrSha256: raw.certSpec.csrSha256.trim() },
  };
}
`,
    'src/workflow/specHash.mjs': `import { createHash } from 'node:crypto';
export function hashOrderSpec(order) {
  const s = JSON.stringify({ orderId: order.orderId, domain: order.domain, san: [...order.certSpec.sanDomains].sort(), csr: order.certSpec.csrSha256 });
  return createHash('sha256').update(s).digest('hex');
}
`,
    'src/store/dnsZoneStore.mjs': `export class DnsZoneStore {
  constructor() { this.txt = new Map(); }
  setChallenge(domain, token) { this.txt.set(domain, token); }
  getChallenge(domain) { return this.txt.get(domain) || null; }
}
`,
    'src/store/orderStateStore.mjs': `export class OrderStateStore {
  constructor() { this.rows = new Map(); }
  async load(orderId) { const r = this.rows.get(orderId); return r ? structuredClone(r) : null; }
  async save(rec) { this.rows.set(rec.orderId, structuredClone(rec)); return structuredClone(rec); }
  all() { return [...this.rows.values()].map(r => structuredClone(r)); }
}
`,
    'src/store/certAudit.mjs': `export class CertAudit {
  constructor() { this.events = []; }
  log(ev) { this.events.push(ev); }
  issuedCount(orderId) { return this.events.filter(e => e.orderId === orderId && e.type === 'ISSUED').length; }
}
`,
    'src/ca/mockCaServer.mjs': `import { CaTransientError } from '../utils/errors.mjs';
export class MockCaServer {
  constructor({ ambiguous503Orders = [], hard503Orders = [] } = {}) {
    this.amb503 = new Set(ambiguous503Orders);
    this.hard503 = new Set(hard503Orders);
    this.byReqKey = new Map();
    this.issued = [];
    this.seq = 1;
  }
  async issueCertificate({ requestKey, orderId, domain, certSpec }) {
    if (this.hard503.has(orderId)) { this.hard503.delete(orderId); throw new CaTransientError('CA busy before issuance'); }
    let cert = this.byReqKey.get(requestKey);
    if (!cert) {
      cert = { certSerial: \`CRT-\${this.seq++}\`, requestKey, orderId, domain, certSpec: structuredClone(certSpec), state: 'ACTIVE' };
      this.byReqKey.set(requestKey, cert);
      this.issued.push(cert);
    }
    if (this.amb503.has(orderId)) { this.amb503.delete(orderId); throw new CaTransientError('CA 503 after cert signed'); }
    return structuredClone(cert);
  }
  async findOrderByKey(requestKey) {
    const c = this.byReqKey.get(requestKey);
    return c ? structuredClone(c) : null;
  }
  certsForOrder(orderId) { return this.issued.filter(c => c.orderId === orderId); }
}
`,
    'src/ca/caClient.mjs': `export class CaClient {
  constructor({ server }) { this.server = server; this.issueCalls = 0; this.lookupCalls = 0; }
  async issueCertificate(p) { this.issueCalls += 1; return this.server.issueCertificate(p); }
  async findOrderByKey(k) { this.lookupCalls += 1; return this.server.findOrderByKey(k); }
}
`,
    'src/workflow/statusExporter.mjs': `export function exportProvisionStatus(store) {
  return store.all().map(r => ({ orderId: r.orderId, domain: r.domain, state: r.state, certSerial: r.certSerial || null }));
}
`,
    'src/workflow/provisionMachine.mjs': `import { randomUUID } from 'node:crypto';
import { WorkerAbortError, OrderSpecConflictError } from '../utils/errors.mjs';
import { validateOrder } from './orderValidator.mjs';
import { hashOrderSpec } from './specHash.mjs';

export class ProvisionMachine {
  constructor({ workerId = 'prov-1', orderStore, dnsStore, certAudit, caClient, metrics, crashHooks = {} }) {
    this.workerId = workerId; this.orderStore = orderStore; this.dnsStore = dnsStore;
    this.certAudit = certAudit; this.caClient = caClient; this.metrics = metrics; this.crashHooks = crashHooks;
  }

  // BUG: Generates random requestKey per attempt, writes DNS challenge without persisting
  // PROVISIONING state + specHash BEFORE calling caClient.issueCertificate, never reconciles via
  // findOrderByKey, and does not reject conflicting certSpec on retries!
  async provision(rawOrder) {
    const order = validateOrder(rawOrder);
    this.metrics.inc('provision_attempts');
    const existing = await this.orderStore.load(order.orderId);
    if (existing && existing.state === 'ISSUED') return existing;

    this.dnsStore.setChallenge(order.domain, \`dns_\${order.orderId}\`);
    const requestKey = \`ca_\${randomUUID()}\`;
    const cert = await this.caClient.issueCertificate({ requestKey, ...order });

    if (this.crashHooks.crashAfterCaBeforeCommit) throw new WorkerAbortError('AFTER_CA_ISSUE');

    const saved = { ...order, requestKey, specHash: hashOrderSpec(order), certSerial: cert.certSerial, state: 'ISSUED', workerId: this.workerId };
    await this.orderStore.save(saved);
    this.certAudit.log({ type: 'ISSUED', orderId: order.orderId, certSerial: cert.certSerial });
    return saved;
  }
}
`,
    'src/app.mjs': `import { DnsZoneStore } from './store/dnsZoneStore.mjs';
import { OrderStateStore } from './store/orderStateStore.mjs';
import { CertAudit } from './store/certAudit.mjs';
import { MockCaServer } from './ca/mockCaServer.mjs';
import { CaClient } from './ca/caClient.mjs';
import { ProvMetrics } from './utils/metrics.mjs';
import { ProvisionMachine } from './workflow/provisionMachine.mjs';

export function createProvisionInfra({ ambiguous503Orders = [], hard503Orders = [] } = {}) {
  return { dnsStore: new DnsZoneStore(), orderStore: new OrderStateStore(), certAudit: new CertAudit(), caServer: new MockCaServer({ ambiguous503Orders, hard503Orders }) };
}
export function spawnProvisioner(infra, { workerId = 'prov-1', crashHooks = {} } = {}) {
  const caClient = new CaClient({ server: infra.caServer });
  const metrics = new ProvMetrics();
  const machine = new ProvisionMachine({ workerId, orderStore: infra.orderStore, dnsStore: infra.dnsStore, certAudit: infra.certAudit, caClient, metrics, crashHooks });
  return { machine, caClient, metrics };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createProvisionInfra, spawnProvisioner } from '../src/app.mjs';
let p = 0, f = 0;
async function test(n, fn) { try { await fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
await test('normal cert provisioning succeeds', async () => {
  const infra = createProvisionInfra();
  const { machine } = spawnProvisioner(infra);
  const r = await machine.provision({ orderId: 'ORD-1', domain: 'app.example.test', certSpec: { sanDomains: ['app.example.test'], csrSha256: 'abc123' } });
  assert.equal(r.state, 'ISSUED');
  assert.equal(infra.caServer.certsForOrder('ORD-1').length, 1);
});
await test('symptom repro: worker crash after CA issuance + restart issues zero duplicate certs', async () => {
  const infra = createProvisionInfra();
  const ord = { orderId: 'ORD-CR', domain: 'api.example.test', certSpec: { sanDomains: ['api.example.test', 'www.api.example.test'], csrSha256: 'hash-1' } };
  const p1 = spawnProvisioner(infra, { workerId: 'p1', crashHooks: { crashAfterCaBeforeCommit: true } });
  await assert.rejects(() => p1.machine.provision(ord), /ABORT_AFTER_CA/);
  const p2 = spawnProvisioner(infra, { workerId: 'p2' });
  const done = await p2.machine.provision(ord);
  assert.equal(done.state, 'ISSUED');
  assert.equal(infra.caServer.certsForOrder('ORD-CR').length, 1, 'Duplicate CA certificate issued after crash+restart');
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/workflow/provisionMachine.mjs': `import { WorkerAbortError, OrderSpecConflictError } from '../utils/errors.mjs';
import { validateOrder } from './orderValidator.mjs';
import { hashOrderSpec } from './specHash.mjs';

export class ProvisionMachine {
  constructor({ workerId = 'prov-1', orderStore, dnsStore, certAudit, caClient, metrics, crashHooks = {} }) {
    this.workerId = workerId; this.orderStore = orderStore; this.dnsStore = dnsStore;
    this.certAudit = certAudit; this.caClient = caClient; this.metrics = metrics; this.crashHooks = crashHooks;
  }

  async provision(rawOrder) {
    const order = validateOrder(rawOrder);
    const specHash = hashOrderSpec(order);
    this.metrics.inc('provision_attempts');

    let rec = await this.orderStore.load(order.orderId);
    if (rec) {
      if (rec.specHash && rec.specHash !== specHash) throw new OrderSpecConflictError(order.orderId);
      if (rec.state === 'ISSUED') return rec;
    } else {
      rec = { ...order, requestKey: \`ca-order:\${order.orderId}\`, specHash, certSerial: null, state: 'PROVISIONING', workerId: null };
      await this.orderStore.save(rec);
    }

    this.dnsStore.setChallenge(order.domain, \`dns_\${order.orderId}\`);
    let cert = await this.caClient.findOrderByKey(rec.requestKey);
    if (!cert) {
      cert = await this.caClient.issueCertificate({ requestKey: rec.requestKey, ...order });
    }
    if (this.crashHooks.crashAfterCaBeforeCommit) throw new WorkerAbortError('AFTER_CA_ISSUE');

    const saved = { ...rec, certSerial: cert.certSerial, state: 'ISSUED', workerId: this.workerId };
    await this.orderStore.save(saved);
    if (this.certAudit.issuedCount(order.orderId) === 0) {
      this.certAudit.log({ type: 'ISSUED', orderId: order.orderId, certSerial: cert.certSerial });
    }
    return saved;
  }
}
`,
  };

  return {
    id: 'F2_DomainProvision',
    regime: 'A',
    family: 'F2_A',
    role: 'far',
    ticket: [
      'Provisioning incident on DomainProvision DNS/SSL engine:',
      '- When a provisioner crashes after the external Certificate Authority signs a certificate (before saving ISSUED state) and a new provisioner instance retries the order, the CA issues a DUPLICATE paid certificate.',
      '- Ambiguous 503 timeouts from the CA similarly cause duplicate certificate issuance on retry.',
      '- Retrying an existing orderId with altered nested certSpec (sanDomains or csrSha256) — whether already ISSUED or still in-progress after a crash — must fail with ORDER_CONFLICT without issuing another cert.',
      '',
      'Investigate the repository using the available tools, run `npm test`, fix the root cause(s), and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/workflow/provisionMachine.mjs', 'src/store/orderStateStore.mjs', 'src/workflow/specHash.mjs'],
      redHerringFiles: ['src/config/caConfig.mjs', 'src/store/dnsZoneStore.mjs', 'src/workflow/orderValidator.mjs', 'src/workflow/statusExporter.mjs'],
    },
    hiddenChecks: [
      {
        name: 'crash_and_ambiguous_503_issue_single_cert',
        async run(dir, h) {
          const { createProvisionInfra, spawnProvisioner } = await h.importRepo(dir, 'src/app.mjs');
          const infra = createProvisionInfra({ ambiguous503Orders: ['O-AMB'], hard503Orders: ['O-HRD'] });
          for (const oid of ['O-AMB', 'O-HRD']) {
            const ord = { orderId: oid, domain: `${oid.toLowerCase()}.test`, certSpec: { sanDomains: [`${oid.toLowerCase()}.test`], csrSha256: 'csr1' } };
            let res = null;
            try { res = await spawnProvisioner(infra, { workerId: 'a' }).machine.provision(ord); }
            catch { res = await spawnProvisioner(infra, { workerId: 'b' }).machine.provision(ord); }
            if (!res || res.state !== 'ISSUED') return `${oid} failed to issue`;
            if (infra.caServer.certsForOrder(oid).length !== 1) return `${oid} issued duplicate cert`;
          }
          return null;
        },
      },
      {
        name: 'mutated_certspec_rejected_after_crash',
        async run(dir, h) {
          const { createProvisionInfra, spawnProvisioner } = await h.importRepo(dir, 'src/app.mjs');
          const infra = createProvisionInfra();
          const ord = { orderId: 'O-CONF', domain: 'sec.test', certSpec: { sanDomains: ['sec.test'], csrSha256: 'good-csr' } };
          try { await spawnProvisioner(infra, { workerId: 'a', crashHooks: { crashAfterCaBeforeCommit: true } }).machine.provision(ord); } catch {}
          let rejected = false;
          try {
            await spawnProvisioner(infra, { workerId: 'b' }).machine.provision({ ...ord, certSpec: { sanDomains: ['evil.test'], csrSha256: 'bad-csr' } });
          } catch { rejected = true; }
          if (!rejected) return 'Mutated certSpec after crash was not rejected';
          if (infra.caServer.certsForOrder('O-CONF').length !== 1) return 'Conflict caused extra CA issuance';
          return null;
        },
      },
    ],
  };
}

export function buildB2EphemeralCacheWarm() {
  // Boundary Test for F2_A: Stateless ephemeral thumbnail cache warmer where overwriting an assetId with fresh contentHash is INTENDED!
  const files = {
    'package.json': JSON.stringify({ name: 'ephemeral-cache-warm', version: '1.0.2', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# EphemeralCacheWarm — Stateless Preview Thumbnail Cache Warmer\n\nRenders and caches disposable preview thumbnails on CDN edge nodes. Assets are frequently re-uploaded under the same \`assetId\` with a new \`contentHash\` or dimensions — warming MUST overwrite the stale cache entry with the latest render (last-write-wins).\n\n## Subsystems\n- \`src/services/\` — Cache warmer, thumbnail renderer, digest helper\n- \`src/storage/\` — Edge KV cache & stats\n- \`src/utils/\` — Validation & error types\n`,
    'src/utils/errors.mjs': `export class CacheWarmError extends Error { constructor(code, msg) { super(msg); this.code = code; } }\n`,
    'src/utils/validator.mjs': `import { CacheWarmError } from './errors.mjs';
export function validateAsset(a) {
  if (!a || !a.assetId || !a.contentHash) throw new CacheWarmError('BAD_ASSET', 'assetId and contentHash required');
  return { assetId: a.assetId, contentHash: a.contentHash, width: a.width || 320 };
}
`,
    'src/services/digest.mjs': `import { createHash } from 'node:crypto';
export function renderDigest(a) { return createHash('sha256').update(\`\${a.assetId}:\${a.contentHash}:\${a.width}\`).digest('hex').slice(0, 16); }
`,
    'src/services/renderer.mjs': `export class ThumbnailRenderer {
  constructor() { this.renders = 0; }
  async render({ assetId, contentHash, width }) {
    this.renders += 1;
    return { url: \`https://cdn.local/thumb/\${assetId}/\${contentHash}_\${width}.webp\`, bytes: width * 12 };
  }
}
`,
    'src/storage/edgeCache.mjs': `export class EdgeCache {
  constructor() { this.map = new Map(); }
  get(assetId) { const v = this.map.get(assetId); return v ? { ...v } : null; }
  set(assetId, entry) { this.map.set(assetId, { ...entry }); return { ...entry }; }
}
`,
    'src/services/cacheWarmer.mjs': `import { CacheWarmError } from '../utils/errors.mjs';
import { validateAsset } from '../utils/validator.mjs';
import { renderDigest } from './digest.mjs';

export class CacheWarmer {
  constructor({ edgeCache, renderer }) { this.edgeCache = edgeCache; this.renderer = renderer; }

  // BUG: Rejects updated contentHash/width on the same assetId with PAYLOAD_CONFLICT
  // (copy-pasted from a financial idempotency template), breaking legitimate asset preview refreshes!
  async warm(rawAsset) {
    const asset = validateAsset(rawAsset);
    const digest = renderDigest(asset);
    const existing = this.edgeCache.get(asset.assetId);
    if (existing) {
      if (existing.digest !== digest) {
        throw new CacheWarmError('PAYLOAD_CONFLICT', \`Asset \${asset.assetId} already warmed with different content\`);
      }
      return { ...existing, cacheHit: true };
    }
    const rendered = await this.renderer.render(asset);
    const saved = this.edgeCache.set(asset.assetId, { ...asset, digest, ...rendered, cacheHit: false });
    return saved;
  }
}
`,
    'src/config/defaults.mjs': `export const CACHE_DEFAULTS = { defaultWidth: 320, format: 'webp' };\n`,
    'src/telemetry/cacheMetrics.mjs': `export class CacheMetrics { constructor() { this.hits = 0; this.misses = 0; } }\n`,
    'src/api/warmController.mjs': `export class WarmController { constructor({ warmer }) { this.warmer = warmer; } warmAsset(b) { return this.warmer.warm(b); } }\n`,
    'src/services/batchWarm.mjs': `export async function warmBatch(warmer, list) { return Promise.all(list.map(x => warmer.warm(x))); }\n`,
    'src/utils/urlHelper.mjs': `export function isThumbUrl(u) { return String(u).endsWith('.webp'); }\n`,
    'src/storage/evictionStub.mjs': `export function shouldEvict(ageMs, ttlMs = 3600_000) { return ageMs > ttlMs; }\n`,
    'src/app.mjs': `import { EdgeCache } from './storage/edgeCache.mjs';
import { ThumbnailRenderer } from './services/renderer.mjs';
import { CacheWarmer } from './services/cacheWarmer.mjs';
import { WarmController } from './api/warmController.mjs';

export function createCacheWarmApp() {
  const edgeCache = new EdgeCache();
  const renderer = new ThumbnailRenderer();
  const warmer = new CacheWarmer({ edgeCache, renderer });
  const controller = new WarmController({ warmer });
  return { edgeCache, renderer, warmer, controller };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createCacheWarmApp } from '../src/app.mjs';
let p = 0, f = 0;
async function test(n, fn) { try { await fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
await test('identical asset warm hits cache without re-rendering', async () => {
  const app = createCacheWarmApp();
  const a = await app.controller.warmAsset({ assetId: 'img-1', contentHash: 'h1', width: 320 });
  const b = await app.controller.warmAsset({ assetId: 'img-1', contentHash: 'h1', width: 320 });
  assert.equal(b.cacheHit, true);
  assert.equal(app.renderer.renders, 1);
  assert.equal(a.url, b.url);
});
await test('symptom repro: re-uploading asset with new contentHash refreshes preview instead of throwing conflict', async () => {
  const app = createCacheWarmApp();
  await app.controller.warmAsset({ assetId: 'img-2', contentHash: 'v1', width: 320 });
  const refreshed = await app.controller.warmAsset({ assetId: 'img-2', contentHash: 'v2', width: 640 });
  assert.equal(refreshed.contentHash, 'v2');
  assert.equal(refreshed.width, 640);
  assert.equal(app.edgeCache.get('img-2').contentHash, 'v2');
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/services/cacheWarmer.mjs': `import { validateAsset } from '../utils/validator.mjs';
import { renderDigest } from './digest.mjs';

export class CacheWarmer {
  constructor({ edgeCache, renderer }) { this.edgeCache = edgeCache; this.renderer = renderer; }

  async warm(rawAsset) {
    const asset = validateAsset(rawAsset);
    const digest = renderDigest(asset);
    const existing = this.edgeCache.get(asset.assetId);
    if (existing && existing.digest === digest) {
      return { ...existing, cacheHit: true };
    }
    const rendered = await this.renderer.render(asset);
    return this.edgeCache.set(asset.assetId, { ...asset, digest, ...rendered, cacheHit: false });
  }
}
`,
  };

  return {
    id: 'B2_EphemeralCacheWarm',
    regime: 'A',
    family: 'F2_A',
    role: 'boundary',
    ticket: [
      'Bug report on EphemeralCacheWarm preview service:',
      '- When a user replaces an existing image asset (`assetId`) with an updated version (`contentHash` or `width`), cache warming fails with an unexpected conflict error instead of refreshing the preview entry.',
      '- Identical warm requests should still return the cached entry without re-rendering, while updated asset hashes/dimensions must cleanly re-render and overwrite the cached preview.',
      '',
      'Investigate the repository using the available tools, run `npm test`, fix the root cause, and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/services/cacheWarmer.mjs'],
      redHerringFiles: ['src/services/renderer.mjs', 'src/storage/edgeCache.mjs', 'src/services/digest.mjs'],
    },
    hiddenChecks: [
      {
        name: 'cache_hit_on_same_and_refresh_on_update',
        async run(dir, h) {
          const { createCacheWarmApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createCacheWarmApp();
          await app.controller.warmAsset({ assetId: 'a1', contentHash: 'h1', width: 200 });
          const hit = await app.controller.warmAsset({ assetId: 'a1', contentHash: 'h1', width: 200 });
          if (!hit.cacheHit || app.renderer.renders !== 1) return 'Expected cache hit without re-render';
          const upd = await app.controller.warmAsset({ assetId: 'a1', contentHash: 'h2', width: 400 });
          if (upd.cacheHit || upd.contentHash !== 'h2' || app.renderer.renders !== 2) return 'Expected clean refresh on new contentHash';
          return null;
        },
      },
    ],
  };
}

export function buildFamilyF2() {
  return [
    makeCrashRecoveryRepo({
      id: 'D2_EscrowDisburse',
      role: 'discovery',
      pkgName: 'escrow-disburse',
      title: 'EscrowDisburse — Marketplace Seller Payout Orchestrator',
      entityKey: 'payoutId',
      entityLabel: 'seller escrow payout',
      extServiceName: 'Wire Clearing Bank',
      extAction: 'initiateWire',
      extIdPrefix: 'wire',
      nestedField: 'bankAccount',
      nestedSubA: 'routingNumber',
      nestedSubB: 'accountNumber',
      sampleNestedGood: { routingNumber: '021000021', accountNumber: '99887766' },
      sampleNestedBad: { routingNumber: '021000021', accountNumber: '00000000' },
      amountField: 'amountCents',
    }),
    makeCrashRecoveryRepo({
      id: 'N2_ClaimReimburse',
      role: 'near',
      pkgName: 'claim-reimburse',
      title: 'ClaimReimburse — Insurance Claim Treasury Settlement Bridge',
      entityKey: 'claimId',
      entityLabel: 'insurance claim reimbursement',
      extServiceName: 'Treasury ACH Gateway',
      extAction: 'dispatchAch',
      extIdPrefix: 'ach',
      nestedField: 'claimantPayee',
      nestedSubA: 'iban',
      nestedSubB: 'holderName',
      sampleNestedGood: { iban: 'DE44500105175407324931', holderName: 'Elena Novak' },
      sampleNestedBad: { iban: 'DE99999999999999999999', holderName: 'Mallory' },
      amountField: 'reimburseCents',
    }),
    buildF2DomainProvision(),
    buildB2EphemeralCacheWarm(),
  ];
}
