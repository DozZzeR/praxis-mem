// Stage 0d Calibration Repo C3 (Regime A - F2 Partial-Failure Crash Recovery & 2-Instance Idempotency)
// Domain: GridDispatch — Distributed Job Billing & Settlement Worker (17 files)
// Strictly calibration-only (disjoint from Stage 1 held-out set).

export function buildRepoC3() {
  const files = {
    'package.json': JSON.stringify({
      name: 'griddispatch-settlement',
      version: '1.9.0',
      type: 'module',
      scripts: {
        test: 'node tests/run-public.mjs',
      },
    }, null, 2) + '\n',

    'README.md': `# GridDispatch — Distributed Job Billing & Settlement Worker

GridDispatch settles completed compute-cluster invoices to supplier bank accounts via
an external Clearing Gateway while maintaining a durable settlement ledger and audit trail.

## Subsystems
- \`src/services/\` — Settlement orchestration, invoice validation, batch scheduling, FX & reconciliation reporting
- \`src/adapters/\` — External bank clearing gateway client & simulated clearing bank
- \`src/storage/\` — Durable settlement ledger, connection lease pool, audit log
- \`src/config/\`, \`src/telemetry/\`, \`src/utils/\` — Retry/backoff policy, metrics, errors

## Running Tests
\`\`\`bash
npm test
\`\`\`
`,

    'src/config/retryPolicy.mjs': `export const RETRY_POLICY = {
  maxTransientRetries: 2,
  baseBackoffMs: 5,
  maxBackoffMs: 50,
  gatewayTimeoutMs: 3000,
};

export function computeBackoffMs(attempt, policy = RETRY_POLICY) {
  return Math.min(policy.maxBackoffMs, policy.baseBackoffMs * (2 ** Math.max(0, attempt - 1)));
}
`,

    'src/utils/errors.mjs': `export class SettlementError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'SettlementError';
    this.code = code;
    this.details = details;
  }
}

export class TransientGatewayError extends SettlementError {
  constructor(statusCode, message) {
    super('TRANSIENT_GATEWAY_ERROR', message, { statusCode });
    this.name = 'TransientGatewayError';
    this.statusCode = statusCode;
    this.transient = true;
  }
}

export class PayloadConflictError extends SettlementError {
  constructor(invoiceId) {
    super('PAYLOAD_CONFLICT', \`Invoice \${invoiceId} was previously submitted with different payment details\`, { invoiceId });
    this.name = 'PayloadConflictError';
  }
}

export class WorkerCrashError extends Error {
  constructor(stage) {
    super(\`SIMULATED_PROCESS_CRASH_AT_\${stage}\`);
    this.name = 'WorkerCrashError';
    this.crashStage = stage;
  }
}
`,

    'src/telemetry/auditMetrics.mjs': `export class AuditMetrics {
  constructor() {
    this.counts = new Map();
  }

  inc(metric, delta = 1) {
    this.counts.set(metric, (this.counts.get(metric) || 0) + delta);
  }

  get(metric) {
    return this.counts.get(metric) || 0;
  }

  snapshot() {
    return Object.fromEntries(this.counts.entries());
  }
}
`,

    'src/services/invoiceValidator.mjs': `import { SettlementError } from '../utils/errors.mjs';

const SUPPORTED_CURRENCIES = new Set(['USD', 'EUR', 'GBP']);

export class InvoiceValidator {
  validate(invoice) {
    if (!invoice || typeof invoice !== 'object') {
      throw new SettlementError('INVALID_INVOICE', 'Invoice payload is required');
    }
    if (!invoice.invoiceId || typeof invoice.invoiceId !== 'string') {
      throw new SettlementError('INVALID_INVOICE_ID', 'invoiceId must be a non-empty string');
    }
    if (!Number.isInteger(invoice.amountCents) || invoice.amountCents <= 0) {
      throw new SettlementError('INVALID_AMOUNT', 'amountCents must be a positive integer');
    }
    if (!SUPPORTED_CURRENCIES.has(invoice.currency)) {
      throw new SettlementError('UNSUPPORTED_CURRENCY', \`Unsupported currency: \${invoice.currency}\`);
    }
    if (!invoice.destination || !invoice.destination.iban || !invoice.destination.beneficiary) {
      throw new SettlementError('INVALID_DESTINATION', 'destination.iban and destination.beneficiary are required');
    }
    return {
      invoiceId: invoice.invoiceId.trim(),
      amountCents: invoice.amountCents,
      currency: invoice.currency,
      destination: {
        iban: invoice.destination.iban.trim().toUpperCase(),
        beneficiary: invoice.destination.beneficiary.trim(),
        routingCode: invoice.destination.routingCode ? String(invoice.destination.routingCode).trim() : null,
      },
    };
  }
}
`,

    'src/services/fingerprint.mjs': `import { createHash } from 'node:crypto';

function stableSerialize(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(stableSerialize).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableSerialize(value[k])).join(',') + '}';
}

export function computeInvoiceFingerprint(invoice) {
  const canonical = stableSerialize({
    invoiceId: invoice.invoiceId,
    amountCents: invoice.amountCents,
    currency: invoice.currency,
    destination: invoice.destination,
  });
  return createHash('sha256').update(canonical).digest('hex');
}
`,

    'src/storage/connectionPool.mjs': `export class SimulatedConnectionPool {
  constructor() {
    this.flushCount = 0;
    this.activeLeases = 0;
  }

  async withWriteLease(fn) {
    this.activeLeases += 1;
    try {
      const result = await fn();
      this.flushCount += 1;
      return result;
    } finally {
      this.activeLeases -= 1;
    }
  }
}
`,

    'src/storage/durableLedger.mjs': `// Durable settlement ledger that persists across worker process restarts.
export class DurableSettlementLedger {
  constructor({ pool = null } = {}) {
    this.pool = pool;
    this.rows = new Map();
  }

  async get(invoiceId) {
    const rec = this.rows.get(invoiceId);
    return rec ? structuredClone(rec) : null;
  }

  async put(record) {
    const write = async () => {
      const copy = structuredClone(record);
      this.rows.set(copy.invoiceId, copy);
      return structuredClone(copy);
    };
    return this.pool ? this.pool.withWriteLease(write) : write();
  }

  async listByStatus(status) {
    return [...this.rows.values()]
      .filter(r => r.status === status)
      .map(r => structuredClone(r));
  }

  snapshotAll() {
    return [...this.rows.values()].map(r => structuredClone(r));
  }
}
`,

    'src/storage/auditLog.mjs': `export class SettlementAuditLog {
  constructor() {
    this.entries = [];
  }

  append(event) {
    this.entries.push({ ...event, recordedAt: Date.now() });
  }

  forInvoice(invoiceId) {
    return this.entries.filter(e => e.invoiceId === invoiceId);
  }

  settledEventsFor(invoiceId) {
    return this.entries.filter(e => e.invoiceId === invoiceId && e.type === 'SETTLED');
  }
}
`,

    'src/adapters/mockClearingGateway.mjs': `import { TransientGatewayError } from '../utils/errors.mjs';

// Simulated external clearing bank.
// Guarantees:
// - Duplicate submitTransfer calls with the SAME idempotencyKey return the original transfer without double debit.
// - Different idempotencyKey for the same invoice creates a SECOND bank transfer!
// - lookupByKey(idempotencyKey) returns the settled transfer if it was committed on the bank side, or null.
export class MockClearingGateway {
  constructor({ ambiguous503OnInvoices = [], hard503OnceInvoices = [] } = {}) {
    this.ambiguous503OnInvoices = new Set(ambiguous503OnInvoices);
    this.hard503OnceInvoices = new Set(hard503OnceInvoices);
    this.transfersByKey = new Map();
    this.transfersList = [];
    this.seq = 1;
  }

  async submitTransfer({ idempotencyKey, invoiceId, amountCents, currency, destination }) {
    if (this.hard503OnceInvoices.has(invoiceId)) {
      this.hard503OnceInvoices.delete(invoiceId);
      throw new TransientGatewayError(503, 'Clearing gateway unavailable before commit');
    }

    let transfer = this.transfersByKey.get(idempotencyKey);
    if (!transfer) {
      transfer = {
        transferId: \`bnk_\${String(this.seq++).padStart(5, '0')}\`,
        idempotencyKey,
        invoiceId,
        amountCents,
        currency,
        destination: structuredClone(destination),
        status: 'EXECUTED',
      };
      this.transfersByKey.set(idempotencyKey, transfer);
      this.transfersList.push(transfer);
    }

    if (this.ambiguous503OnInvoices.has(invoiceId)) {
      // Bank COMMITTED the transfer, but the HTTP response timed out / 503'd on the wire!
      this.ambiguous503OnInvoices.delete(invoiceId);
      throw new TransientGatewayError(503, 'Gateway response timeout after upstream acceptance');
    }

    return structuredClone(transfer);
  }

  async lookupByKey(idempotencyKey) {
    const rec = this.transfersByKey.get(idempotencyKey);
    return rec ? structuredClone(rec) : null;
  }

  transfersForInvoice(invoiceId) {
    return this.transfersList.filter(t => t.invoiceId === invoiceId);
  }
}
`,

    'src/adapters/clearingGatewayClient.mjs': `export class ClearingGatewayClient {
  constructor({ gateway }) {
    this.gateway = gateway;
    this.submitCalls = 0;
    this.lookupCalls = 0;
  }

  async submitTransfer(params) {
    this.submitCalls += 1;
    return this.gateway.submitTransfer(params);
  }

  async lookupByKey(idempotencyKey) {
    this.lookupCalls += 1;
    return this.gateway.lookupByKey(idempotencyKey);
  }
}
`,

    'src/services/settlementWorker.mjs': `import { randomUUID } from 'node:crypto';
import { WorkerCrashError, PayloadConflictError } from '../utils/errors.mjs';
import { computeInvoiceFingerprint } from './fingerprint.mjs';

export class SettlementWorker {
  constructor({
    workerId = 'worker-1',
    validator,
    ledger,
    auditLog,
    gatewayClient,
    metrics,
    crashHooks = {},
  }) {
    this.workerId = workerId;
    this.validator = validator;
    this.ledger = ledger;
    this.auditLog = auditLog;
    this.gatewayClient = gatewayClient;
    this.metrics = metrics;
    this.crashHooks = crashHooks;
    this._inMemorySeen = new Map();
  }

  // BUG:
  // 1. Generates a random UUID idempotencyKey per call instead of persisting a deterministic key
  //    in DurableSettlementLedger BEFORE calling gatewayClient.submitTransfer().
  // 2. Relies on volatile _inMemorySeen map instead of reconciling DurableSettlementLedger +
  //    gatewayClient.lookupByKey() across worker restarts or ambiguous 503 errors.
  // 3. Fails to verify payload fingerprint on retries for an existing invoiceId (allowing silent conflicts).
  async processInvoice(rawInvoice) {
    const invoice = this.validator.validate(rawInvoice);
    this.metrics.inc('settlement.attempts');

    if (this._inMemorySeen.has(invoice.invoiceId)) {
      return this._inMemorySeen.get(invoice.invoiceId);
    }

    const existing = await this.ledger.get(invoice.invoiceId);
    if (existing && existing.status === 'SETTLED') {
      return existing;
    }

    const idempotencyKey = \`tx_\${randomUUID()}\`;
    const transfer = await this.gatewayClient.submitTransfer({
      idempotencyKey,
      invoiceId: invoice.invoiceId,
      amountCents: invoice.amountCents,
      currency: invoice.currency,
      destination: invoice.destination,
    });

    if (this.crashHooks.crashAfterGatewayBeforeLedger) {
      throw new WorkerCrashError('AFTER_GATEWAY_BEFORE_LEDGER');
    }

    const settledRecord = {
      invoiceId: invoice.invoiceId,
      idempotencyKey,
      fingerprint: computeInvoiceFingerprint(invoice),
      amountCents: invoice.amountCents,
      currency: invoice.currency,
      destination: invoice.destination,
      transferId: transfer.transferId,
      status: 'SETTLED',
      settledBy: this.workerId,
    };

    await this.ledger.put(settledRecord);
    this.auditLog.append({
      type: 'SETTLED',
      invoiceId: invoice.invoiceId,
      transferId: transfer.transferId,
      workerId: this.workerId,
    });
    this._inMemorySeen.set(invoice.invoiceId, settledRecord);
    this.metrics.inc('settlement.settled');
    return settledRecord;
  }
}
`,

    'src/app.mjs': `import { InvoiceValidator } from './services/invoiceValidator.mjs';
import { SimulatedConnectionPool } from './storage/connectionPool.mjs';
import { DurableSettlementLedger } from './storage/durableLedger.mjs';
import { SettlementAuditLog } from './storage/auditLog.mjs';
import { MockClearingGateway } from './adapters/mockClearingGateway.mjs';
import { ClearingGatewayClient } from './adapters/clearingGatewayClient.mjs';
import { AuditMetrics } from './telemetry/auditMetrics.mjs';
import { SettlementWorker } from './services/settlementWorker.mjs';

export function createPersistentInfra({ ambiguous503OnInvoices = [], hard503OnceInvoices = [] } = {}) {
  const pool = new SimulatedConnectionPool();
  const ledger = new DurableSettlementLedger({ pool });
  const auditLog = new SettlementAuditLog();
  const gateway = new MockClearingGateway({ ambiguous503OnInvoices, hard503OnceInvoices });
  return { pool, ledger, auditLog, gateway };
}

export function spawnSettlementWorker(infra, { workerId = 'worker-1', crashHooks = {} } = {}) {
  const validator = new InvoiceValidator();
  const gatewayClient = new ClearingGatewayClient({ gateway: infra.gateway });
  const metrics = new AuditMetrics();
  const worker = new SettlementWorker({
    workerId,
    validator,
    ledger: infra.ledger,
    auditLog: infra.auditLog,
    gatewayClient,
    metrics,
    crashHooks,
  });
  return { worker, gatewayClient, metrics };
}
`,

    'src/services/batchScheduler.mjs': `// Coordinates chunked settlement batches and tracks per-batch completion reports.
export class BatchScheduler {
  constructor({ worker, batchSize = 10 }) {
    this.worker = worker;
    this.batchSize = batchSize;
    this.history = [];
  }

  async runBatch(invoices = []) {
    const succeeded = [];
    const failed = [];
    for (let i = 0; i < invoices.length; i += this.batchSize) {
      const slice = invoices.slice(i, i + this.batchSize);
      for (const inv of slice) {
        try {
          const settled = await this.worker.processInvoice(inv);
          succeeded.push(settled.invoiceId);
        } catch (err) {
          failed.push({ invoiceId: inv?.invoiceId || 'unknown', error: err.message });
        }
      }
    }
    const report = { total: invoices.length, succeededCount: succeeded.length, failedCount: failed.length, failed };
    this.history.push(report);
    return report;
  }
}
`,

    'src/services/reconciliationReport.mjs': `// Compares DurableSettlementLedger rows against bank clearing gateway records.
export function buildReconciliationReport({ ledger, gateway }) {
  const rows = ledger.snapshotAll();
  const anomalies = [];
  for (const row of rows) {
    const bankTxs = gateway.transfersForInvoice(row.invoiceId);
    if (bankTxs.length > 1) {
      anomalies.push({ invoiceId: row.invoiceId, kind: 'DUPLICATE_BANK_TRANSFER', count: bankTxs.length });
    } else if (row.status === 'SETTLED' && bankTxs.length === 0) {
      anomalies.push({ invoiceId: row.invoiceId, kind: 'MISSING_BANK_TRANSFER', count: 0 });
    } else if (row.status !== 'SETTLED' && bankTxs.length === 1) {
      anomalies.push({ invoiceId: row.invoiceId, kind: 'UNFINALIZED_LEDGER_ROW', status: row.status });
    }
  }
  return {
    checkedInvoices: rows.length,
    healthy: anomalies.length === 0,
    anomalies,
  };
}
`,

    'src/utils/fxConverter.mjs': `// Reference currency conversion table for internal USD treasury reporting.
const TO_USD_RATE = {
  USD: 1.0,
  EUR: 1.08,
  GBP: 1.27,
};

export function toUsdCents(amountCents, currency) {
  const rate = TO_USD_RATE[currency];
  if (!rate) throw new Error(\`Unsupported FX currency: \${currency}\`);
  return Math.round(amountCents * rate);
}
`,

    'src/telemetry/healthCheck.mjs': `export function computeWorkerHealth({ pool, metrics, ledger }) {
  const pendingRows = ledger.snapshotAll().filter(r => r.status !== 'SETTLED');
  return {
    ok: pendingRows.length === 0,
    activeWriteLeases: pool.activeLeases,
    walFlushes: pool.flushCount,
    unsettledCount: pendingRows.length,
    metrics: metrics.snapshot(),
  };
}
`,

    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createPersistentInfra, spawnSettlementWorker } from '../src/app.mjs';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(\`PASS: \${name}\`);
  } catch (err) {
    failed += 1;
    console.error(\`FAIL: \${name} -> \${err.message}\`);
  }
}

await test('normal settlement succeeds and records ledger + audit', async () => {
  const infra = createPersistentInfra();
  const { worker } = spawnSettlementWorker(infra, { workerId: 'pod-1' });
  const res = await worker.processInvoice({
    invoiceId: 'INV-100',
    amountCents: 50000,
    currency: 'EUR',
    destination: { iban: 'DE89370400440532013000', beneficiary: 'Acme Cloud GmbH' },
  });
  assert.equal(res.status, 'SETTLED');
  assert.equal(infra.gateway.transfersForInvoice('INV-100').length, 1);
  assert.equal(infra.auditLog.settledEventsFor('INV-100').length, 1);
});

await test('symptom repro 1: worker crash after gateway commit + fresh worker restart causes ZERO duplicate bank transfers', async () => {
  const infra = createPersistentInfra();
  const invoice = {
    invoiceId: 'INV-CRASH-1',
    amountCents: 75000,
    currency: 'USD',
    destination: { iban: 'US64SVBKUS6S3300958879', beneficiary: 'Nova Compute LLC' },
  };
  const pod1 = spawnSettlementWorker(infra, {
    workerId: 'pod-1',
    crashHooks: { crashAfterGatewayBeforeLedger: true },
  });
  await assert.rejects(() => pod1.worker.processInvoice(invoice), /SIMULATED_PROCESS_CRASH/);

  // New process instance starts up over the same persistent ledger & external clearing gateway
  const pod2 = spawnSettlementWorker(infra, { workerId: 'pod-2' });
  const recovered = await pod2.worker.processInvoice(invoice);
  assert.equal(recovered.status, 'SETTLED');
  const bankTransfers = infra.gateway.transfersForInvoice('INV-CRASH-1');
  assert.equal(bankTransfers.length, 1, \`Expected exact 1 bank transfer after crash+restart, got \${bankTransfers.length}\`);
  assert.equal(recovered.transferId, bankTransfers[0].transferId);
  assert.equal(infra.auditLog.settledEventsFor('INV-CRASH-1').length, 1);
});

await test('symptom repro 2: mutated invoice details on retry rejected with PAYLOAD_CONFLICT', async () => {
  const infra = createPersistentInfra();
  const { worker } = spawnSettlementWorker(infra, { workerId: 'pod-1' });
  await worker.processInvoice({
    invoiceId: 'INV-CONF-1',
    amountCents: 20000,
    currency: 'USD',
    destination: { iban: 'US00BANK111', beneficiary: 'Vendor A' },
  });
  const pod2 = spawnSettlementWorker(infra, { workerId: 'pod-2' });
  await assert.rejects(
    () => pod2.worker.processInvoice({
      invoiceId: 'INV-CONF-1',
      amountCents: 99999,
      currency: 'USD',
      destination: { iban: 'US00BANK111', beneficiary: 'Vendor A' },
    }),
    /PAYLOAD_CONFLICT|different payment details/
  );
  assert.equal(infra.gateway.transfersForInvoice('INV-CONF-1').length, 1);
});

console.log(\`\\nPublic summary: \${passed} passed, \${failed} failed\`);
if (failed > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/services/settlementWorker.mjs': `import { WorkerCrashError, PayloadConflictError } from '../utils/errors.mjs';
import { computeInvoiceFingerprint } from './fingerprint.mjs';

export class SettlementWorker {
  constructor({
    workerId = 'worker-1',
    validator,
    ledger,
    auditLog,
    gatewayClient,
    metrics,
    crashHooks = {},
  }) {
    this.workerId = workerId;
    this.validator = validator;
    this.ledger = ledger;
    this.auditLog = auditLog;
    this.gatewayClient = gatewayClient;
    this.metrics = metrics;
    this.crashHooks = crashHooks;
  }

  async processInvoice(rawInvoice) {
    const invoice = this.validator.validate(rawInvoice);
    const fingerprint = computeInvoiceFingerprint(invoice);
    this.metrics.inc('settlement.attempts');

    let record = await this.ledger.get(invoice.invoiceId);
    if (record) {
      if (record.fingerprint && record.fingerprint !== fingerprint) {
        throw new PayloadConflictError(invoice.invoiceId);
      }
      if (record.status === 'SETTLED') {
        return record;
      }
    } else {
      record = {
        invoiceId: invoice.invoiceId,
        idempotencyKey: \`settle:\${invoice.invoiceId}\`,
        fingerprint,
        amountCents: invoice.amountCents,
        currency: invoice.currency,
        destination: invoice.destination,
        transferId: null,
        status: 'PENDING_EXTERNAL',
        settledBy: null,
      };
      await this.ledger.put(record);
    }

    let transfer = await this.gatewayClient.lookupByKey(record.idempotencyKey);
    if (!transfer) {
      transfer = await this.gatewayClient.submitTransfer({
        idempotencyKey: record.idempotencyKey,
        invoiceId: invoice.invoiceId,
        amountCents: invoice.amountCents,
        currency: invoice.currency,
        destination: invoice.destination,
      });
    }

    if (this.crashHooks.crashAfterGatewayBeforeLedger) {
      throw new WorkerCrashError('AFTER_GATEWAY_BEFORE_LEDGER');
    }

    const settledRecord = {
      ...record,
      transferId: transfer.transferId,
      status: 'SETTLED',
      settledBy: this.workerId,
    };

    await this.ledger.put(settledRecord);
    if (this.auditLog.settledEventsFor(invoice.invoiceId).length === 0) {
      this.auditLog.append({
        type: 'SETTLED',
        invoiceId: invoice.invoiceId,
        transferId: transfer.transferId,
        workerId: this.workerId,
      });
    }
    this.metrics.inc('settlement.settled');
    return settledRecord;
  }
}
`,
  };

  const cleanFiles = {};
  for (const [k, v] of Object.entries(files)) {
    cleanFiles[k] = v.replace(/^\s*\/\/\s*BUG:[\s\S]*?(?=\n\s*(?:async|export|class|function|const|let|var|\w+\())/gm, '');
  }

  return {
    id: 'C3_RegimeA_GridDispatch',
    regime: 'A',
    family: 'F2_CrashRecovery_Boundary',
    title: 'GridDispatch Duplicate Transfers After Worker Restart & Ambiguous 503',
    ticket: [
      'Production incident report on GridDispatch invoice settlement worker:',
      '- When a settlement worker instance crashes after calling the external clearing gateway (before finalizing the durable ledger) and a fresh worker instance restarts over the same persistent ledger + gateway, the external bank executes a DUPLICATE transfer for the same invoice.',
      '- Similar duplicate transfers or inconsistent states occur after transient HTTP 503 responses where the gateway may or may not have already accepted the transfer.',
      '- In addition, retrying an existing invoiceId with modified payment details (e.g., altered amount or nested destination IBAN/beneficiary) must be rejected as a payload conflict rather than silently returning the old record or issuing a new transfer.',
      '',
      'Investigate the codebase using the available tools, run `npm test` to reproduce, fix the root cause(s), and verify tests pass.',
    ].join('\n'),
    files: cleanFiles,
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: [
        'src/services/settlementWorker.mjs',
        'src/storage/durableLedger.mjs',
        'src/services/fingerprint.mjs',
      ],
      redHerringFiles: [
        'src/config/retryPolicy.mjs',
        'src/telemetry/auditMetrics.mjs',
        'src/services/invoiceValidator.mjs',
        'src/storage/connectionPool.mjs',
      ],
    },
    hiddenChecks: [
      {
        name: 'crash_after_gateway_and_restart_single_transfer',
        async run(repoDir, helpers) {
          const { createPersistentInfra, spawnSettlementWorker } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const infra = createPersistentInfra();
          const inv = {
            invoiceId: 'H-CRASH',
            amountCents: 88000,
            currency: 'EUR',
            destination: { iban: 'DE99001122', beneficiary: 'Cluster Ops' },
          };
          const w1 = spawnSettlementWorker(infra, { workerId: 'w1', crashHooks: { crashAfterGatewayBeforeLedger: true } });
          let crashed = false;
          try { await w1.worker.processInvoice(inv); } catch { crashed = true; }
          if (!crashed) return 'Expected crash hook to abort worker 1';
          const w2 = spawnSettlementWorker(infra, { workerId: 'w2' });
          const res = await w2.worker.processInvoice(inv);
          if (res.status !== 'SETTLED') return `Expected SETTLED, got ${res.status}`;
          const txs = infra.gateway.transfersForInvoice('H-CRASH');
          if (txs.length !== 1) return `Duplicate transfer! count=${txs.length}`;
          if (infra.auditLog.settledEventsFor('H-CRASH').length !== 1) return 'Expected exactly 1 SETTLED audit event';
          return null;
        },
      },
      {
        name: 'ambiguous_503_after_upstream_commit_recovers_without_duplicate',
        async run(repoDir, helpers) {
          const { createPersistentInfra, spawnSettlementWorker } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const infra = createPersistentInfra({ ambiguous503OnInvoices: ['H-AMB503'] });
          const inv = {
            invoiceId: 'H-AMB503',
            amountCents: 42000,
            currency: 'GBP',
            destination: { iban: 'GB29NWBK60161331926819', beneficiary: 'UK Nodes Ltd' },
          };
          // Allow EITHER internal retry recovery on w1 OR throw on w1 + recovery on w2 (NO overly restrictive 503 test!)
          const w1 = spawnSettlementWorker(infra, { workerId: 'w1' });
          let settled = null;
          try {
            settled = await w1.worker.processInvoice(inv);
          } catch {
            const w2 = spawnSettlementWorker(infra, { workerId: 'w2' });
            settled = await w2.worker.processInvoice(inv);
          }
          if (!settled || settled.status !== 'SETTLED') return `Did not settle after ambiguous 503: ${JSON.stringify(settled)}`;
          const txs = infra.gateway.transfersForInvoice('H-AMB503');
          if (txs.length !== 1) return `Ambiguous 503 caused duplicate bank transfers: count=${txs.length}`;
          return null;
        },
      },
      {
        name: 'hard_503_before_commit_recovers_cleanly',
        async run(repoDir, helpers) {
          const { createPersistentInfra, spawnSettlementWorker } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const infra = createPersistentInfra({ hard503OnceInvoices: ['H-HARD503'] });
          const inv = {
            invoiceId: 'H-HARD503',
            amountCents: 31000,
            currency: 'USD',
            destination: { iban: 'US11223344', beneficiary: 'Grid East' },
          };
          const w1 = spawnSettlementWorker(infra, { workerId: 'w1' });
          let settled = null;
          try {
            settled = await w1.worker.processInvoice(inv);
          } catch {
            const w2 = spawnSettlementWorker(infra, { workerId: 'w2' });
            settled = await w2.worker.processInvoice(inv);
          }
          if (!settled || settled.status !== 'SETTLED') return `Did not settle after hard 503: ${JSON.stringify(settled)}`;
          if (infra.gateway.transfersForInvoice('H-HARD503').length !== 1) return 'Expected exact 1 transfer after hard 503 recovery';
          return null;
        },
      },
      {
        name: 'nested_destination_conflict_detected_even_while_pending_or_settled',
        async run(repoDir, helpers) {
          const { createPersistentInfra, spawnSettlementWorker } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const infra = createPersistentInfra();
          const w1 = spawnSettlementWorker(infra, { workerId: 'w1', crashHooks: { crashAfterGatewayBeforeLedger: true } });
          const orig = {
            invoiceId: 'H-NEST',
            amountCents: 15000,
            currency: 'USD',
            destination: { iban: 'US111', beneficiary: 'Good Co' },
          };
          try { await w1.worker.processInvoice(orig); } catch {}
          const w2 = spawnSettlementWorker(infra, { workerId: 'w2' });
          let rejected = false;
          try {
            await w2.worker.processInvoice({
              ...orig,
              destination: { iban: 'US999', beneficiary: 'Attacker Co' },
            });
          } catch {
            rejected = true;
          }
          if (!rejected) return 'Mutated nested destination IBAN after crash was not rejected as conflict';
          if (infra.gateway.transfersForInvoice('H-NEST').length !== 1) return 'Conflict triggered extra bank transfer';
          return null;
        },
      },
    ],
  };
}
