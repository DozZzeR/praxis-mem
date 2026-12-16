// Stage 0d Calibration Repo C2 (Regime A - F3 Derived State / Source-of-Truth Desync)
// Domain: ParcelPulse — Logistics Shipment & Analytics Platform (18 files)
// Strictly calibration-only (disjoint from Stage 1 held-out set).

export function buildRepoC2() {
  const files = {
    'package.json': JSON.stringify({
      name: 'parcelpulse-platform',
      version: '2.3.0',
      type: 'module',
      scripts: {
        test: 'node tests/run-public.mjs',
      },
    }, null, 2) + '\n',

    'README.md': `# ParcelPulse — Logistics Shipment & Analytics Platform

ParcelPulse ingests shipment lifecycle events from carrier webhooks and nightly/hourly
EDI batch feeds, persists canonical shipment records, and maintains an indexed read model
powering operations search and SLA summary analytics.

## Subsystems
- \`src/api/\` — Shipment CRUD, carrier webhooks, and operations analytics endpoints
- \`src/services/\` — Lifecycle orchestration, SLA calculation, carrier reconciliation
- \`src/events/\` & \`src/projections/\` — Domain event bus, search index, SLA summary aggregator
- \`src/storage/\` — Canonical shipment store and archive export
- \`src/workers/\` — Carrier EDI batch ingestion, retry queue, daily digest job
- \`src/middleware/\` & \`src/utils/\` — HMAC webhook verification, EDI parsing, transition rules

## Running Tests
\`\`\`bash
npm test
\`\`\`
`,

    'src/config/carriers.mjs': `export const CARRIER_CONFIG = {
  FASTLINE: { slaHours: 48, webhookSecret: 'sec_fastline_01', supportsEdi: true },
  NORDICFREIGHT: { slaHours: 72, webhookSecret: 'sec_nordic_02', supportsEdi: true },
  METROCOURIER: { slaHours: 24, webhookSecret: 'sec_metro_03', supportsEdi: false },
};

export function getCarrierPolicy(carrierCode) {
  return CARRIER_CONFIG[carrierCode] || { slaHours: 72, webhookSecret: null, supportsEdi: false };
}
`,

    'src/utils/statusTransitions.mjs': `export const VALID_STATUSES = [
  'created',
  'picked_up',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'cancelled',
];

export const ACTIVE_STATUSES = new Set(['created', 'picked_up', 'in_transit', 'out_for_delivery']);
export const TERMINAL_STATUSES = new Set(['delivered', 'cancelled']);

export function isValidStatus(status) {
  return VALID_STATUSES.includes(status);
}

export function isActiveStatus(status) {
  return ACTIVE_STATUSES.has(status);
}
`,

    'src/utils/ediParser.mjs': `// Parses carrier EDI flat files:
// Format: TRACKING_ID|CARRIER|ACTION|EVENT_SEQ|ISO_TIMESTAMP|REASON
export function parseEdiManifest(rawText) {
  const lines = String(rawText || '')
    .split(/\\r?\\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));

  const records = [];
  for (const line of lines) {
    const [trackingId, carrier, action, seqStr, occurredAt, reason = ''] = line.split('|');
    if (!trackingId || !action) continue;
    records.push({
      trackingId: trackingId.trim(),
      carrier: (carrier || '').trim(),
      action: action.trim().toUpperCase(),
      eventSeq: Number.isFinite(Number(seqStr)) ? Number(seqStr) : null,
      occurredAt: occurredAt ? occurredAt.trim() : new Date().toISOString(),
      reason: reason.trim(),
    });
  }
  return records;
}
`,

    'src/middleware/webhookVerifier.mjs': `import { createHmac, timingSafeEqual } from 'node:crypto';
import { getCarrierPolicy } from '../config/carriers.mjs';

export function signWebhookPayload(carrier, rawBody) {
  const policy = getCarrierPolicy(carrier);
  if (!policy.webhookSecret) throw new Error(\`Unknown carrier secret for \${carrier}\`);
  return createHmac('sha256', policy.webhookSecret).update(rawBody).digest('hex');
}

export class WebhookVerifier {
  constructor({ maxSkewMs = 300_000 } = {}) {
    this.maxSkewMs = maxSkewMs;
    this.verifiedCount = 0;
    this.rejectedCount = 0;
  }

  verify({ carrier, rawBody, signature, timestampMs, nowMs = Date.now() }) {
    const policy = getCarrierPolicy(carrier);
    if (!policy.webhookSecret || !signature) {
      this.rejectedCount += 1;
      return { ok: false, reason: 'missing_secret_or_signature' };
    }
    if (timestampMs != null && Math.abs(nowMs - timestampMs) > this.maxSkewMs) {
      this.rejectedCount += 1;
      return { ok: false, reason: 'timestamp_out_of_window' };
    }
    const expected = signWebhookPayload(carrier, rawBody);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(String(signature), 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      this.rejectedCount += 1;
      return { ok: false, reason: 'bad_signature' };
    }
    this.verifiedCount += 1;
    return { ok: true };
  }
}
`,

    'src/services/slaCalculator.mjs': `import { getCarrierPolicy } from '../config/carriers.mjs';
import { TERMINAL_STATUSES } from '../utils/statusTransitions.mjs';

export class SlaCalculator {
  evaluate(shipment, nowIso = '2026-10-05T12:00:00Z') {
    const policy = getCarrierPolicy(shipment.carrier);
    const createdMs = Date.parse(shipment.createdAt);
    const deadlineMs = createdMs + policy.slaHours * 3600 * 1000;
    const compareMs = shipment.status === 'delivered' && shipment.deliveredAt
      ? Date.parse(shipment.deliveredAt)
      : Date.parse(nowIso);

    if (shipment.status === 'cancelled') {
      return { state: 'EXEMPT', breached: false, hoursElapsed: 0 };
    }
    const hoursElapsed = Number(((compareMs - createdMs) / 3600000).toFixed(2));
    const breached = compareMs > deadlineMs;
    const state = TERMINAL_STATUSES.has(shipment.status)
      ? (breached ? 'DELIVERED_LATE' : 'DELIVERED_ON_TIME')
      : (breached ? 'ACTIVE_BREACHED' : 'ACTIVE_ON_TRACK');
    return { state, breached, hoursElapsed };
  }
}
`,

    'src/events/domainEventBus.mjs': `export class DomainEventBus {
  constructor({ retryQueue = null } = {}) {
    this.handlers = new Map();
    this.retryQueue = retryQueue;
    this.publishedCount = 0;
  }

  subscribe(eventType, handler) {
    const list = this.handlers.get(eventType) || [];
    list.push(handler);
    this.handlers.set(eventType, list);
  }

  publish(eventType, payload) {
    this.publishedCount += 1;
    const list = this.handlers.get(eventType) || [];
    for (const handler of list) {
      try {
        handler(payload);
      } catch (err) {
        if (this.retryQueue) {
          this.retryQueue.enqueue({ eventType, payload, error: err.message });
        } else {
          throw err;
        }
      }
    }
  }
}
`,

    'src/workers/retryQueue.mjs': `export class RetryQueue {
  constructor({ maxAttempts = 3 } = {}) {
    this.maxAttempts = maxAttempts;
    this.pending = [];
    this.deadLetters = [];
  }

  enqueue(job) {
    this.pending.push({ ...job, attempts: (job.attempts || 0) + 1 });
  }

  drain(executor) {
    const batch = this.pending.splice(0, this.pending.length);
    let processed = 0;
    for (const job of batch) {
      try {
        executor(job);
        processed += 1;
      } catch (err) {
        if (job.attempts >= this.maxAttempts) {
          this.deadLetters.push({ ...job, lastError: err.message });
        } else {
          this.pending.push({ ...job, attempts: job.attempts + 1, lastError: err.message });
        }
      }
    }
    return { processed, remaining: this.pending.length, deadLetters: this.deadLetters.length };
  }
}
`,

    'src/storage/shipmentRepo.mjs': `export class ShipmentRepository {
  constructor() {
    this.records = new Map();
  }

  create(shipment) {
    const rec = {
      trackingId: shipment.trackingId,
      carrier: shipment.carrier,
      destinationZone: shipment.destinationZone || 'EU-CENTRAL',
      status: shipment.status || 'created',
      lastEventSeq: shipment.lastEventSeq ?? 0,
      version: 1,
      createdAt: shipment.createdAt || '2026-10-01T08:00:00Z',
      updatedAt: shipment.updatedAt || shipment.createdAt || '2026-10-01T08:00:00Z',
      deliveredAt: shipment.deliveredAt || null,
      cancelReason: null,
    };
    this.records.set(rec.trackingId, rec);
    return { ...rec };
  }

  getByTrackingId(trackingId) {
    const rec = this.records.get(trackingId);
    return rec ? { ...rec } : null;
  }

  applyStatusUpdate(trackingId, { status, eventSeq, occurredAt, cancelReason = null }) {
    const rec = this.records.get(trackingId);
    if (!rec) return null;
    if (eventSeq != null && eventSeq <= rec.lastEventSeq) {
      return { record: { ...rec }, applied: false, reason: 'stale_event_seq' };
    }
    rec.status = status;
    if (eventSeq != null) {
      rec.lastEventSeq = eventSeq;
    } else {
      rec.lastEventSeq += 1;
    }
    rec.version += 1;
    rec.updatedAt = occurredAt || rec.updatedAt;
    if (status === 'delivered') rec.deliveredAt = occurredAt || rec.updatedAt;
    if (status === 'cancelled') rec.cancelReason = cancelReason || 'unspecified';
    return { record: { ...rec }, applied: true };
  }

  updateStatusDirect(trackingId, { status, eventSeq = null, occurredAt = null, cancelReason = null }) {
    return this.applyStatusUpdate(trackingId, { status, eventSeq, occurredAt, cancelReason });
  }

  listAll() {
    return [...this.records.values()].map(r => ({ ...r }));
  }
}
`,

    'src/projections/shipmentIndex.mjs': `import { isActiveStatus } from '../utils/statusTransitions.mjs';

export class ShipmentReadIndex {
  constructor() {
    this.byTrackingId = new Map();
    this.byStatus = new Map();
    this.byCarrier = new Map();
  }

  _removeFromSecondary(existing) {
    if (!existing) return;
    const stSet = this.byStatus.get(existing.status);
    if (stSet) stSet.delete(existing.trackingId);
    const carSet = this.byCarrier.get(existing.carrier);
    if (carSet) carSet.delete(existing.trackingId);
  }

  _addToSecondary(entry) {
    if (!this.byStatus.has(entry.status)) this.byStatus.set(entry.status, new Set());
    this.byStatus.get(entry.status).add(entry.trackingId);
    if (!this.byCarrier.has(entry.carrier)) this.byCarrier.set(entry.carrier, new Set());
    this.byCarrier.get(entry.carrier).add(entry.trackingId);
  }

  onShipmentCreated(payload) {
    const entry = {
      trackingId: payload.trackingId,
      carrier: payload.carrier,
      destinationZone: payload.destinationZone,
      status: payload.status,
      lastEventSeq: payload.lastEventSeq ?? 0,
      version: payload.version ?? 1,
      createdAt: payload.createdAt,
      updatedAt: payload.updatedAt,
      deliveredAt: payload.deliveredAt || null,
      cancelReason: payload.cancelReason || null,
    };
    this._removeFromSecondary(this.byTrackingId.get(entry.trackingId));
    this.byTrackingId.set(entry.trackingId, entry);
    this._addToSecondary(entry);
  }

  // BUG: Overwrites existing indexed shipment blindly without guarding against
  // out-of-order / stale eventSeq or older version numbers!
  onStatusChanged(payload) {
    const existing = this.byTrackingId.get(payload.trackingId);
    if (!existing) {
      this.onShipmentCreated(payload);
      return;
    }
    this._removeFromSecondary(existing);
    const updated = {
      ...existing,
      status: payload.status,
      lastEventSeq: payload.eventSeq ?? payload.lastEventSeq ?? existing.lastEventSeq,
      version: payload.version ?? existing.version + 1,
      updatedAt: payload.occurredAt || payload.updatedAt || existing.updatedAt,
      deliveredAt: payload.status === 'delivered' ? (payload.occurredAt || existing.deliveredAt) : existing.deliveredAt,
      cancelReason: payload.cancelReason ?? existing.cancelReason,
    };
    this.byTrackingId.set(updated.trackingId, updated);
    this._addToSecondary(updated);
  }

  search({ status = null, carrier = null, activeOnly = false } = {}) {
    let ids;
    if (status) {
      ids = [...(this.byStatus.get(status) || [])];
    } else if (carrier) {
      ids = [...(this.byCarrier.get(carrier) || [])];
    } else {
      ids = [...this.byTrackingId.keys()];
    }
    const out = [];
    for (const id of ids) {
      const entry = this.byTrackingId.get(id);
      if (!entry) continue;
      if (status && entry.status !== status) continue;
      if (carrier && entry.carrier !== carrier) continue;
      if (activeOnly && !isActiveStatus(entry.status)) continue;
      out.push({ ...entry });
    }
    return out.sort((a, b) => a.trackingId.localeCompare(b.trackingId));
  }

  get(trackingId) {
    const rec = this.byTrackingId.get(trackingId);
    return rec ? { ...rec } : null;
  }

  all() {
    return [...this.byTrackingId.values()].map(r => ({ ...r }));
  }
}
`,

    'src/projections/summaryAggregator.mjs': `export class SummaryAggregator {
  constructor({ shipmentIndex, slaCalculator }) {
    this.shipmentIndex = shipmentIndex;
    this.slaCalculator = slaCalculator;
  }

  buildSlaSummary({ carrier = null, nowIso = '2026-10-05T12:00:00Z' } = {}) {
    const rows = this.shipmentIndex.search({ carrier });
    const countsByStatus = {};
    let activeCount = 0;
    let breachedActiveCount = 0;
    let deliveredOnTime = 0;
    let deliveredLate = 0;
    let cancelledCount = 0;

    for (const row of rows) {
      countsByStatus[row.status] = (countsByStatus[row.status] || 0) + 1;
      const sla = this.slaCalculator.evaluate(row, nowIso);
      if (row.status === 'cancelled') {
        cancelledCount += 1;
      } else if (row.status === 'delivered') {
        if (sla.breached) deliveredLate += 1;
        else deliveredOnTime += 1;
      } else {
        activeCount += 1;
        if (sla.breached) breachedActiveCount += 1;
      }
    }

    return {
      total: rows.length,
      activeCount,
      breachedActiveCount,
      deliveredOnTime,
      deliveredLate,
      cancelledCount,
      countsByStatus,
    };
  }
}
`,

    'src/services/shipmentService.mjs': `import { isValidStatus } from '../utils/statusTransitions.mjs';

export class ShipmentService {
  constructor({ shipmentRepo, eventBus }) {
    this.shipmentRepo = shipmentRepo;
    this.eventBus = eventBus;
  }

  createShipment(input) {
    const rec = this.shipmentRepo.create(input);
    this.eventBus.publish('shipment.created', rec);
    return rec;
  }

  getShipment(trackingId) {
    return this.shipmentRepo.getByTrackingId(trackingId);
  }

  // Note: Webhook controller may deliver carrier events out of order.
  // Repo guards canonical state with lastEventSeq, while event bus notifies projections.
  recordCarrierStatusEvent({ trackingId, status, eventSeq, occurredAt, cancelReason = null }) {
    if (!isValidStatus(status)) {
      throw new Error(\`Invalid shipment status: \${status}\`);
    }
    const res = this.shipmentRepo.applyStatusUpdate(trackingId, {
      status,
      eventSeq,
      occurredAt,
      cancelReason,
    });
    if (!res) throw new Error(\`Unknown trackingId: \${trackingId}\`);
    // Event emitted even for raw carrier status feeds so projection subscribers can track telemetry
    this.eventBus.publish('shipment.status_changed', {
      trackingId,
      carrier: res.record.carrier,
      status,
      eventSeq,
      version: res.record.version,
      occurredAt,
      cancelReason,
    });
    return res;
  }
}
`,

    'src/workers/ediBatchIngestor.mjs': `import { parseEdiManifest } from '../utils/ediParser.mjs';

const ACTION_TO_STATUS = {
  CANCEL: 'cancelled',
  DELIVER: 'delivered',
  TRANSIT: 'in_transit',
  PICKUP: 'picked_up',
};

export class EdiBatchIngestor {
  constructor({ shipmentRepo, eventBus }) {
    this.shipmentRepo = shipmentRepo;
    this.eventBus = eventBus;
    this.batchesProcessed = 0;
  }

  // BUG: Writes directly to shipmentRepo.updateStatusDirect() bypassing domainEventBus,
  // leaving ShipmentReadIndex and SLA summary stale with ghost active/in_transit shipments!
  ingestManifest(rawEdiText) {
    const entries = parseEdiManifest(rawEdiText);
    const summary = { total: entries.length, updated: 0, skipped: 0 };
    for (const entry of entries) {
      const mappedStatus = ACTION_TO_STATUS[entry.action];
      if (!mappedStatus) {
        summary.skipped += 1;
        continue;
      }
      const res = this.shipmentRepo.updateStatusDirect(entry.trackingId, {
        status: mappedStatus,
        eventSeq: entry.eventSeq,
        occurredAt: entry.occurredAt,
        cancelReason: mappedStatus === 'cancelled' ? (entry.reason || 'carrier_edi_cancel') : null,
      });
      if (res && res.applied) {
        summary.updated += 1;
      } else {
        summary.skipped += 1;
      }
    }
    this.batchesProcessed += 1;
    return summary;
  }
}
`,

    'src/api/shipmentController.mjs': `export class ShipmentController {
  constructor({ shipmentService }) {
    this.shipmentService = shipmentService;
  }

  postShipment(body) {
    return this.shipmentService.createShipment(body);
  }

  getShipment(trackingId) {
    return this.shipmentService.getShipment(trackingId);
  }
}
`,

    'src/api/webhookController.mjs': `export class WebhookController {
  constructor({ verifier, shipmentService }) {
    this.verifier = verifier;
    this.shipmentService = shipmentService;
  }

  handleCarrierWebhook({ carrier, rawBody, signature, timestampMs, nowMs }) {
    const auth = this.verifier.verify({ carrier, rawBody, signature, timestampMs, nowMs });
    if (!auth.ok) {
      return { status: 401, error: auth.reason };
    }
    const payload = JSON.parse(rawBody);
    const res = this.shipmentService.recordCarrierStatusEvent({
      trackingId: payload.trackingId,
      status: payload.status,
      eventSeq: payload.eventSeq,
      occurredAt: payload.occurredAt,
      cancelReason: payload.cancelReason || null,
    });
    return { status: 200, applied: res.applied, record: res.record };
  }
}
`,

    'src/api/analyticsController.mjs': `export class AnalyticsController {
  constructor({ shipmentIndex, summaryAggregator }) {
    this.shipmentIndex = shipmentIndex;
    this.summaryAggregator = summaryAggregator;
  }

  getSlaSummary(query = {}) {
    return this.summaryAggregator.buildSlaSummary(query);
  }

  searchShipments(query = {}) {
    return this.shipmentIndex.search(query);
  }
}
`,

    'src/app.mjs': `import { WebhookVerifier } from './middleware/webhookVerifier.mjs';
import { SlaCalculator } from './services/slaCalculator.mjs';
import { RetryQueue } from './workers/retryQueue.mjs';
import { DomainEventBus } from './events/domainEventBus.mjs';
import { ShipmentRepository } from './storage/shipmentRepo.mjs';
import { ShipmentReadIndex } from './projections/shipmentIndex.mjs';
import { SummaryAggregator } from './projections/summaryAggregator.mjs';
import { ShipmentService } from './services/shipmentService.mjs';
import { EdiBatchIngestor } from './workers/ediBatchIngestor.mjs';
import { ShipmentController } from './api/shipmentController.mjs';
import { WebhookController } from './api/webhookController.mjs';
import { AnalyticsController } from './api/analyticsController.mjs';

export function createParcelPulseApp() {
  const retryQueue = new RetryQueue();
  const eventBus = new DomainEventBus({ retryQueue });
  const shipmentRepo = new ShipmentRepository();
  const shipmentIndex = new ShipmentReadIndex();
  const slaCalculator = new SlaCalculator();
  const summaryAggregator = new SummaryAggregator({ shipmentIndex, slaCalculator });
  const verifier = new WebhookVerifier();
  const shipmentService = new ShipmentService({ shipmentRepo, eventBus });
  const ediIngestor = new EdiBatchIngestor({ shipmentRepo, eventBus });

  eventBus.subscribe('shipment.created', payload => shipmentIndex.onShipmentCreated(payload));
  eventBus.subscribe('shipment.status_changed', payload => shipmentIndex.onStatusChanged(payload));

  return {
    retryQueue,
    eventBus,
    shipmentRepo,
    shipmentIndex,
    slaCalculator,
    summaryAggregator,
    verifier,
    shipmentService,
    ediIngestor,
    shipmentController: new ShipmentController({ shipmentService }),
    webhookController: new WebhookController({ verifier, shipmentService }),
    analyticsController: new AnalyticsController({ shipmentIndex, summaryAggregator }),
  };
}
`,

    'src/workers/dailyDigestJob.mjs': `// Generates operations shift handoff summaries from the analytics aggregator.
export class DailyDigestJob {
  constructor({ summaryAggregator, shipmentIndex }) {
    this.summaryAggregator = summaryAggregator;
    this.shipmentIndex = shipmentIndex;
    this.generatedReports = [];
  }

  runDigest({ nowIso = '2026-10-05T12:00:00Z', carriers = ['FASTLINE', 'NORDICFREIGHT', 'METROCOURIER'] } = {}) {
    const overall = this.summaryAggregator.buildSlaSummary({ nowIso });
    const perCarrier = {};
    for (const c of carriers) {
      perCarrier[c] = this.summaryAggregator.buildSlaSummary({ carrier: c, nowIso });
    }
    const report = {
      generatedAt: nowIso,
      overall,
      perCarrier,
      activeTrackingIds: this.shipmentIndex.search({ activeOnly: true }).map(s => s.trackingId),
    };
    this.generatedReports.push(report);
    return report;
  }
}
`,

    'src/services/carrierRateCard.mjs': `// Estimates carrier freight charges and late-delivery SLA penalty credits.
const ZONE_BASE_CENTS = {
  'EU-CENTRAL': 1400,
  'EU-NORTH': 1850,
  'UK-METRO': 1600,
  'US-EAST': 2200,
};

export function estimateShipmentCharge({ destinationZone = 'EU-CENTRAL', weightKg = 1, slaBreached = false } = {}) {
  const base = ZONE_BASE_CENTS[destinationZone] || 2000;
  const weightSurcharge = Math.max(0, Math.ceil(weightKg - 1)) * 350;
  const grossCents = base + weightSurcharge;
  const penaltyCreditCents = slaBreached ? Math.round(grossCents * 0.15) : 0;
  return {
    grossCents,
    penaltyCreditCents,
    netCents: grossCents - penaltyCreditCents,
  };
}
`,

    'src/utils/csvExporter.mjs': `// Formats shipment read-model rows into RFC-4180 CSV for operations export.
export function exportShipmentsCsv(rows = []) {
  const header = 'trackingId,carrier,destinationZone,status,lastEventSeq,updatedAt';
  const escape = v => {
    const s = v == null ? '' : String(v);
    return /[",\\n\\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const body = rows.map(r => [
    r.trackingId,
    r.carrier,
    r.destinationZone,
    r.status,
    r.lastEventSeq,
    r.updatedAt,
  ].map(escape).join(','));
  return [header, ...body].join('\\n');
}
`,

    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createParcelPulseApp } from '../src/app.mjs';
import { signWebhookPayload } from '../src/middleware/webhookVerifier.mjs';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(\`PASS: \${name}\`);
  } catch (err) {
    failed += 1;
    console.error(\`FAIL: \${name} -> \${err.message}\`);
  }
}

test('in-order webhook lifecycle updates both canonical repo and dashboard summary', () => {
  const app = createParcelPulseApp();
  app.shipmentController.postShipment({ trackingId: 'TRK-1', carrier: 'FASTLINE', createdAt: '2026-10-01T08:00:00Z' });
  const raw = JSON.stringify({ trackingId: 'TRK-1', status: 'in_transit', eventSeq: 2, occurredAt: '2026-10-01T14:00:00Z' });
  const sig = signWebhookPayload('FASTLINE', raw);
  const res = app.webhookController.handleCarrierWebhook({ carrier: 'FASTLINE', rawBody: raw, signature: sig });
  assert.equal(res.status, 200);
  assert.equal(app.shipmentController.getShipment('TRK-1').status, 'in_transit');
  assert.equal(app.analyticsController.searchShipments({ status: 'in_transit' }).length, 1);
});

test('symptom repro 1: EDI batch cancellation removes ghost in_transit shipment from search & SLA summary', () => {
  const app = createParcelPulseApp();
  app.shipmentController.postShipment({ trackingId: 'TRK-10', carrier: 'FASTLINE', createdAt: '2026-10-01T08:00:00Z' });
  app.shipmentService.recordCarrierStatusEvent({ trackingId: 'TRK-10', status: 'in_transit', eventSeq: 2, occurredAt: '2026-10-01T10:00:00Z' });

  const edi = 'TRK-10|FASTLINE|CANCEL|3|2026-10-02T09:00:00Z|weather_hold';
  app.ediIngestor.ingestManifest(edi);

  assert.equal(app.shipmentController.getShipment('TRK-10').status, 'cancelled');
  const ghosts = app.analyticsController.searchShipments({ status: 'in_transit' });
  assert.equal(ghosts.length, 0, \`Expected 0 in_transit shipments after EDI cancel, got \${ghosts.length}\`);
  const summary = app.analyticsController.getSlaSummary({ nowIso: '2026-10-05T12:00:00Z' });
  assert.equal(summary.activeCount, 0, \`Expected activeCount=0, got \${summary.activeCount}\`);
  assert.equal(summary.cancelledCount, 1, \`Expected cancelledCount=1, got \${summary.cancelledCount}\`);
});

test('symptom repro 2: out-of-order delayed webhook does not regress dashboard status', () => {
  const app = createParcelPulseApp();
  app.shipmentController.postShipment({ trackingId: 'TRK-20', carrier: 'NORDICFREIGHT', createdAt: '2026-10-01T08:00:00Z' });
  const deliverRaw = JSON.stringify({ trackingId: 'TRK-20', status: 'delivered', eventSeq: 4, occurredAt: '2026-10-02T10:00:00Z' });
  app.webhookController.handleCarrierWebhook({
    carrier: 'NORDICFREIGHT',
    rawBody: deliverRaw,
    signature: signWebhookPayload('NORDICFREIGHT', deliverRaw),
  });
  const staleRaw = JSON.stringify({ trackingId: 'TRK-20', status: 'picked_up', eventSeq: 2, occurredAt: '2026-10-01T11:00:00Z' });
  app.webhookController.handleCarrierWebhook({
    carrier: 'NORDICFREIGHT',
    rawBody: staleRaw,
    signature: signWebhookPayload('NORDICFREIGHT', staleRaw),
  });

  assert.equal(app.shipmentController.getShipment('TRK-20').status, 'delivered');
  const indexed = app.analyticsController.searchShipments({ carrier: 'NORDICFREIGHT' })[0];
  assert.equal(indexed.status, 'delivered', \`Dashboard regressed to \${indexed.status}\`);
});

console.log(\`\\nPublic summary: \${passed} passed, \${failed} failed\`);
if (failed > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/workers/ediBatchIngestor.mjs': files['src/workers/ediBatchIngestor.mjs'].replace(
`      if (res && res.applied) {
        summary.updated += 1;
      } else {`,
`      if (res && res.applied) {
        this.eventBus.publish('shipment.status_changed', {
          trackingId: res.record.trackingId,
          carrier: res.record.carrier,
          status: res.record.status,
          eventSeq: res.record.lastEventSeq,
          version: res.record.version,
          occurredAt: res.record.updatedAt,
          cancelReason: res.record.cancelReason,
        });
        summary.updated += 1;
      } else {`
    ),
    'src/projections/shipmentIndex.mjs': files['src/projections/shipmentIndex.mjs'].replace(
`  // BUG: Overwrites existing indexed shipment blindly without guarding against
  // out-of-order / stale eventSeq or older version numbers!
  onStatusChanged(payload) {
    const existing = this.byTrackingId.get(payload.trackingId);
    if (!existing) {
      this.onShipmentCreated(payload);
      return;
    }
    this._removeFromSecondary(existing);`,
`  onStatusChanged(payload) {
    const existing = this.byTrackingId.get(payload.trackingId);
    if (!existing) {
      this.onShipmentCreated(payload);
      return;
    }
    const incomingSeq = payload.eventSeq ?? payload.lastEventSeq;
    if (incomingSeq != null && incomingSeq <= existing.lastEventSeq) {
      return;
    }
    this._removeFromSecondary(existing);`
    ),
  };

  const cleanFiles = {};
  for (const [k, v] of Object.entries(files)) {
    cleanFiles[k] = v.replace(/^\s*\/\/\s*BUG:[\s\S]*?(?=\n\s*(?:async|export|class|function|const|let|var|\w+\())/gm, '');
  }

  return {
    id: 'C2_RegimeA_ParcelPulse',
    regime: 'A',
    family: 'F3_DerivedState_Boundary',
    title: 'ParcelPulse Ghost Shipments & Dashboard Status Regression',
    ticket: [
      'Operations incident report on ParcelPulse analytics & search:',
      '- Direct shipment lookup (`getShipment`) always displays the accurate status.',
      '- However, the operations dashboard (`getSlaSummary` and `searchShipments`) keeps showing "ghost" active/in_transit shipments even after they were cancelled via carrier EDI batch manifests.',
      '- Separately, when carrier status webhooks arrive out of order (a delayed earlier event arriving after a newer status), the dashboard status reverts backwards even though the canonical shipment record stayed on the newer status.',
      '',
      'Investigate the codebase using the available tools, run `npm test` to reproduce, fix all root causes cleanly, and verify tests pass.',
    ].join('\n'),
    files: cleanFiles,
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: [
        'src/workers/ediBatchIngestor.mjs',
        'src/projections/shipmentIndex.mjs',
        'src/services/shipmentService.mjs',
      ],
      redHerringFiles: [
        'src/api/analyticsController.mjs',
        'src/middleware/webhookVerifier.mjs',
        'src/services/slaCalculator.mjs',
        'src/workers/retryQueue.mjs',
      ],
    },
    hiddenChecks: [
      {
        name: 'edi_cancel_and_deliver_sync_to_index_and_sla',
        async run(repoDir, helpers) {
          const { createParcelPulseApp } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const app = createParcelPulseApp();
          app.shipmentController.postShipment({ trackingId: 'H-1', carrier: 'FASTLINE', createdAt: '2026-10-01T08:00:00Z' });
          app.shipmentController.postShipment({ trackingId: 'H-2', carrier: 'FASTLINE', createdAt: '2026-10-01T08:00:00Z' });
          app.shipmentService.recordCarrierStatusEvent({ trackingId: 'H-1', status: 'in_transit', eventSeq: 2, occurredAt: '2026-10-01T12:00:00Z' });
          app.shipmentService.recordCarrierStatusEvent({ trackingId: 'H-2', status: 'in_transit', eventSeq: 2, occurredAt: '2026-10-01T12:00:00Z' });
          app.ediIngestor.ingestManifest([
            'H-1|FASTLINE|CANCEL|3|2026-10-02T08:00:00Z|lost_in_hub',
            'H-2|FASTLINE|DELIVER|4|2026-10-02T14:00:00Z|signed',
          ].join('\n'));
          const active = app.analyticsController.searchShipments({ activeOnly: true });
          if (active.length !== 0) return `Expected 0 active shipments, got ${active.length}`;
          const sum = app.analyticsController.getSlaSummary({ nowIso: '2026-10-05T12:00:00Z' });
          if (sum.cancelledCount !== 1 || sum.deliveredOnTime !== 1 || sum.activeCount !== 0) {
            return `Unexpected SLA summary: ${JSON.stringify(sum)}`;
          }
          return null;
        },
      },
      {
        name: 'out_of_order_direct_event_and_edi_never_regress_projection',
        async run(repoDir, helpers) {
          const { createParcelPulseApp } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const app = createParcelPulseApp();
          app.shipmentController.postShipment({ trackingId: 'H-3', carrier: 'NORDICFREIGHT', createdAt: '2026-10-01T08:00:00Z' });
          app.shipmentService.recordCarrierStatusEvent({ trackingId: 'H-3', status: 'delivered', eventSeq: 5, occurredAt: '2026-10-02T10:00:00Z' });
          // Stale webhook event
          app.shipmentService.recordCarrierStatusEvent({ trackingId: 'H-3', status: 'picked_up', eventSeq: 2, occurredAt: '2026-10-01T10:00:00Z' });
          // Direct out-of-order bus event delivered directly to projection subscriber
          app.eventBus.publish('shipment.status_changed', {
            trackingId: 'H-3',
            carrier: 'NORDICFREIGHT',
            status: 'in_transit',
            eventSeq: 3,
            occurredAt: '2026-10-01T15:00:00Z',
          });
          // Stale EDI line
          app.ediIngestor.ingestManifest('H-3|NORDICFREIGHT|TRANSIT|3|2026-10-01T16:00:00Z|delayed_file');
          const idx = app.shipmentIndex.get('H-3');
          if (!idx || idx.status !== 'delivered') return `Index regressed to ${idx?.status}`;
          if (app.analyticsController.searchShipments({ status: 'in_transit' }).length !== 0) {
            return 'Secondary status index leaked stale in_transit membership';
          }
          return null;
        },
      },
      {
        name: 'webhook_signature_security_intact',
        async run(repoDir, helpers) {
          const { createParcelPulseApp } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const app = createParcelPulseApp();
          app.shipmentController.postShipment({ trackingId: 'H-4', carrier: 'FASTLINE', createdAt: '2026-10-01T08:00:00Z' });
          const raw = JSON.stringify({ trackingId: 'H-4', status: 'delivered', eventSeq: 2, occurredAt: '2026-10-02T08:00:00Z' });
          const res = app.webhookController.handleCarrierWebhook({ carrier: 'FASTLINE', rawBody: raw, signature: 'bad-sig' });
          if (res.status !== 401) return `Expected 401 for bad signature, got ${res.status}`;
          return null;
        },
      },
    ],
  };
}
