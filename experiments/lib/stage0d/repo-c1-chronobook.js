// Stage 0d Calibration Repo C1 (Regime A - F1 Concurrency / Cross-layer State Race)
// Domain: ChronoBook — Event Venue & Seat Allocation Service (18 files, ~1,700 LOC)
// Strictly calibration-only (disjoint from Stage 1 held-out set).

export function buildRepoC1() {
  const files = {
    'package.json': JSON.stringify({
      name: 'chronobook-service',
      version: '1.4.2',
      type: 'module',
      scripts: {
        test: 'node tests/run-public.mjs',
      },
    }, null, 2) + '\n',

    'README.md': `# ChronoBook — Event Venue & Seat Allocation Service

ChronoBook manages real-time seat reservations, dynamic tier pricing, fraud screening,
payment pre-authorization, and venue section inventory for high-demand live events.

## Subsystems
- \`src/api/\` — Reservation HTTP handlers and admin/reporting endpoints
- \`src/services/\` — Pricing, seat allocation, fraud screening, payments, notifications
- \`src/storage/\` — Inventory ledger, reservation persistence, availability cache
- \`src/middleware/\` — Rate limiting, request validation, auth context
- \`src/utils/\` & \`src/telemetry/\` — Idempotency, error types, metrics, audit formatting

## Running Tests
\`\`\`bash
npm test
\`\`\`
`,

    'src/config/defaults.mjs': `export const SERVICE_CONFIG = {
  rateLimitWindowMs: 1000,
  rateLimitMaxRequests: 200,
  cacheTtlMs: 250,
  idempotencyTtlMs: 60_000,
  defaultHoldTimeoutMs: 5000,
  maxSeatsPerOrder: 6,
  surgeThresholds: [
    { maxRemainingInclusive: 2, multiplier: 1.5, tier: 'LAST_CALL' },
    { maxRemainingInclusive: 5, multiplier: 1.25, tier: 'HIGH_DEMAND' },
    { maxRemainingInclusive: Infinity, multiplier: 1.0, tier: 'STANDARD' },
  ],
};

export function resolveVenuePolicy(overrides = {}) {
  return {
    ...SERVICE_CONFIG,
    ...overrides,
    surgeThresholds: overrides.surgeThresholds || SERVICE_CONFIG.surgeThresholds,
  };
}
`,

    'src/utils/errors.mjs': `export class DomainError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export class CapacityExhaustedError extends DomainError {
  constructor(sectionId, requested, available) {
    super(
      'CAPACITY_EXHAUSTED',
      \`Section \${sectionId} cannot fulfill \${requested} seat(s); only \${available} remaining\`,
      409,
      { sectionId, requested, available }
    );
    this.name = 'CapacityExhaustedError';
  }
}

export class VersionConflictError extends DomainError {
  constructor(sectionId, expectedVersion, actualVersion) {
    super(
      'VERSION_CONFLICT',
      \`Optimistic concurrency conflict on section \${sectionId}: expected v\${expectedVersion}, actual v\${actualVersion}\`,
      409,
      { sectionId, expectedVersion, actualVersion }
    );
    this.name = 'VersionConflictError';
  }
}

export class PaymentHoldError extends DomainError {
  constructor(orderId, reason) {
    super('PAYMENT_HOLD_FAILED', \`Payment hold declined for \${orderId}: \${reason}\`, 402, { orderId, reason });
    this.name = 'PaymentHoldError';
  }
}

export class FraudBlockedError extends DomainError {
  constructor(accountId, score) {
    super('FRAUD_BLOCKED', \`Account \${accountId} blocked by risk check (score=\${score})\`, 403, { accountId, score });
    this.name = 'FraudBlockedError';
  }
}

export class RateLimitError extends DomainError {
  constructor(clientId) {
    super('RATE_LIMITED', \`Client \${clientId} exceeded burst window\`, 429, { clientId });
    this.name = 'RateLimitError';
  }
}
`,

    'src/utils/idempotencyGuard.mjs': `// Deduplicates exact retries carrying the same client requestId.
// Concurrent flash-sale buyers have distinct requestIds, so this only catches duplicate clicks/retries.
export class IdempotencyGuard {
  constructor({ ttlMs = 60_000 } = {}) {
    this.ttlMs = ttlMs;
    this.completed = new Map();
    this.inFlight = new Map();
  }

  _prune(now = Date.now()) {
    for (const [key, entry] of this.completed.entries()) {
      if (now - entry.savedAt > this.ttlMs) {
        this.completed.delete(key);
      }
    }
  }

  async execute(requestId, fn) {
    if (!requestId) return fn();
    this._prune();
    if (this.completed.has(requestId)) {
      return { ...this.completed.get(requestId).value, replayed: true };
    }
    if (this.inFlight.has(requestId)) {
      return this.inFlight.get(requestId);
    }
    const promise = (async () => {
      try {
        const value = await fn();
        this.completed.set(requestId, { value, savedAt: Date.now() });
        return value;
      } finally {
        this.inFlight.delete(requestId);
      }
    })();
    this.inFlight.set(requestId, promise);
    return promise;
  }

  size() {
    return this.completed.size;
  }
}
`,

    'src/middleware/rateLimiter.mjs': `import { RateLimitError } from '../utils/errors.mjs';

// Sliding-window per-client throttle. Configured generously for flash-sale traffic.
export class SlidingWindowRateLimiter {
  constructor({ windowMs = 1000, maxRequests = 200 } = {}) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    this.buckets = new Map();
    this.blockedCount = 0;
  }

  check(clientId, now = Date.now()) {
    const key = clientId || 'anonymous';
    const arr = this.buckets.get(key) || [];
    const cutoff = now - this.windowMs;
    const recent = arr.filter(ts => ts > cutoff);
    if (recent.length >= this.maxRequests) {
      this.blockedCount += 1;
      this.buckets.set(key, recent);
      throw new RateLimitError(key);
    }
    recent.push(now);
    this.buckets.set(key, recent);
    return { allowed: true, remaining: this.maxRequests - recent.length };
  }

  reset() {
    this.buckets.clear();
    this.blockedCount = 0;
  }
}
`,

    'src/middleware/requestValidator.mjs': `import { DomainError } from '../utils/errors.mjs';
import { SERVICE_CONFIG } from '../config/defaults.mjs';

export function validateReservationRequest(req, maxSeats = SERVICE_CONFIG.maxSeatsPerOrder) {
  if (!req || typeof req !== 'object') {
    throw new DomainError('INVALID_BODY', 'Reservation payload must be an object', 400);
  }
  const { sectionId, accountId, quantity, requestId, promoCode = null } = req;
  if (!sectionId || typeof sectionId !== 'string') {
    throw new DomainError('INVALID_SECTION', 'sectionId is required', 400);
  }
  if (!accountId || typeof accountId !== 'string') {
    throw new DomainError('INVALID_ACCOUNT', 'accountId is required', 400);
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxSeats) {
    throw new DomainError('INVALID_QUANTITY', \`quantity must be an integer between 1 and \${maxSeats}\`, 400);
  }
  return {
    sectionId: sectionId.trim(),
    accountId: accountId.trim(),
    quantity,
    requestId: requestId ? String(requestId).trim() : null,
    promoCode: promoCode ? String(promoCode).trim().toUpperCase() : null,
  };
}
`,

    'src/telemetry/metricsCollector.mjs': `export class MetricsCollector {
  constructor() {
    this.counters = new Map();
    this.timings = [];
  }

  inc(name, delta = 1) {
    this.counters.set(name, (this.counters.get(name) || 0) + delta);
  }

  recordTiming(operation, ms) {
    this.timings.push({ operation, ms });
  }

  getCounter(name) {
    return this.counters.get(name) || 0;
  }

  snapshot() {
    return {
      counters: Object.fromEntries(this.counters.entries()),
      timingCount: this.timings.length,
    };
  }
}
`,

    'src/services/pricingEngine.mjs': `import { SERVICE_CONFIG } from '../config/defaults.mjs';

// Computes per-order price based on current remaining seats in the section BEFORE this order.
// Tier brackets are applied cleanly seat-by-seat so crossing a scarcity threshold prices each seat accurately.
export class PricingEngine {
  constructor({ thresholds = SERVICE_CONFIG.surgeThresholds, promoDiscounts = {} } = {}) {
    this.thresholds = [...thresholds].sort((a, b) => a.maxRemainingInclusive - b.maxRemainingInclusive);
    this.promoDiscounts = new Map(Object.entries({
      EARLY10: 0.10,
      VIP5: 0.05,
      ...promoDiscounts,
    }));
  }

  _tierForSeatRemaining(remainingBeforeSeat) {
    for (const rule of this.thresholds) {
      if (remainingBeforeSeat <= rule.maxRemainingInclusive) {
        return rule;
      }
    }
    return { multiplier: 1.0, tier: 'STANDARD' };
  }

  quote({ basePriceCents, remainingSeats, quantity, promoCode = null }) {
    let subtotalCents = 0;
    const seatBreakdown = [];
    for (let i = 0; i < quantity; i += 1) {
      const rem = remainingSeats - i;
      const tier = this._tierForSeatRemaining(rem);
      const seatPrice = Math.round(basePriceCents * tier.multiplier);
      subtotalCents += seatPrice;
      seatBreakdown.push({ seatIndex: i + 1, remainingAtPurchase: rem, tier: tier.tier, priceCents: seatPrice });
    }
    const discountRate = promoCode && this.promoDiscounts.has(promoCode) ? this.promoDiscounts.get(promoCode) : 0;
    const discountCents = Math.round(subtotalCents * discountRate);
    const totalCents = subtotalCents - discountCents;
    return {
      subtotalCents,
      discountCents,
      totalCents,
      primaryTier: seatBreakdown[0]?.tier || 'STANDARD',
      seatBreakdown,
    };
  }
}
`,

    'src/services/fraudScreener.mjs': `import { FraudBlockedError } from '../utils/errors.mjs';

export class FraudScreener {
  constructor({ blockedAccounts = [], delayMs = 2, onCheck = null } = {}) {
    this.blockedAccounts = new Set(blockedAccounts);
    this.delayMs = delayMs;
    this.onCheck = onCheck;
    this.checksPerformed = 0;
  }

  async evaluate({ accountId, sectionId, quantity, totalCents }) {
    this.checksPerformed += 1;
    if (this.onCheck) {
      await this.onCheck({ accountId, sectionId, quantity, totalCents });
    } else if (this.delayMs > 0) {
      await new Promise(r => setTimeout(r, this.delayMs));
    }
    if (this.blockedAccounts.has(accountId)) {
      throw new FraudBlockedError(accountId, 98);
    }
    return { approved: true, riskScore: 12 };
  }
}
`,

    'src/services/paymentPreAuth.mjs': `import { PaymentHoldError } from '../utils/errors.mjs';

export class PaymentPreAuthGateway {
  constructor({ declineAccounts = [], delayMs = 2, onHold = null } = {}) {
    this.declineAccounts = new Set(declineAccounts);
    this.delayMs = delayMs;
    this.onHold = onHold;
    this.holds = new Map();
    this.released = new Set();
    this.nextHoldSeq = 1;
  }

  async hold({ orderId, accountId, amountCents, sectionId }) {
    if (this.onHold) {
      await this.onHold({ orderId, accountId, amountCents, sectionId });
    } else if (this.delayMs > 0) {
      await new Promise(r => setTimeout(r, this.delayMs));
    }
    if (this.declineAccounts.has(accountId)) {
      throw new PaymentHoldError(orderId, 'INSUFFICIENT_FUNDS');
    }
    const holdId = \`hold_\${this.nextHoldSeq++}\`;
    const rec = { holdId, orderId, accountId, amountCents, sectionId, status: 'HELD' };
    this.holds.set(holdId, rec);
    return { ...rec };
  }

  async release(holdId) {
    const rec = this.holds.get(holdId);
    if (!rec) return false;
    rec.status = 'RELEASED';
    this.released.add(holdId);
    return true;
  }

  activeHolds() {
    return [...this.holds.values()].filter(h => h.status === 'HELD');
  }
}
`,

    'src/storage/seatCache.mjs': `export class SeatAvailabilityCache {
  constructor({ ttlMs = 250 } = {}) {
    this.ttlMs = ttlMs;
    this.entries = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(sectionId, now = Date.now()) {
    const entry = this.entries.get(sectionId);
    if (!entry || now - entry.savedAt > this.ttlMs) {
      this.misses += 1;
      this.entries.delete(sectionId);
      return null;
    }
    this.hits += 1;
    return { ...entry.value };
  }

  set(sectionId, sectionSnapshot, now = Date.now()) {
    this.entries.set(sectionId, { value: { ...sectionSnapshot }, savedAt: now });
  }

  invalidate(sectionId) {
    this.entries.delete(sectionId);
  }
}
`,

    'src/storage/inventoryStore.mjs': `import { DomainError, CapacityExhaustedError, VersionConflictError } from '../utils/errors.mjs';

export class InventoryStore {
  constructor(initialSections = [], { ioDelayMs = 1, onRead = null } = {}) {
    this.sections = new Map();
    this.ioDelayMs = ioDelayMs;
    this.onRead = onRead;
    for (const sec of initialSections) {
      this.sections.set(sec.sectionId, {
        sectionId: sec.sectionId,
        venueId: sec.venueId || 'venue-main',
        capacity: sec.capacity,
        reserved: sec.reserved || 0,
        basePriceCents: sec.basePriceCents,
        version: 1,
      });
    }
  }

  async getSection(sectionId) {
    if (this.onRead) {
      await this.onRead(sectionId);
    } else if (this.ioDelayMs > 0) {
      await new Promise(r => setTimeout(r, this.ioDelayMs));
    }
    const rec = this.sections.get(sectionId);
    if (!rec) {
      throw new DomainError('SECTION_NOT_FOUND', \`Unknown section \${sectionId}\`, 404);
    }
    return {
      ...rec,
      remaining: rec.capacity - rec.reserved,
    };
  }

  // BUG: expectedVersion parameter is accepted by callers/docs, but commitAllocation
  // ignores it and directly writes newReserved without checking optimistic version or capacity floor!
  async commitAllocation(sectionId, quantity, { expectedVersion = null } = {}) {
    if (this.ioDelayMs > 0) {
      await new Promise(r => setTimeout(r, this.ioDelayMs));
    }
    const rec = this.sections.get(sectionId);
    if (!rec) {
      throw new DomainError('SECTION_NOT_FOUND', \`Unknown section \${sectionId}\`, 404);
    }
    rec.reserved += quantity;
    rec.version += 1;
    return {
      ...rec,
      remaining: rec.capacity - rec.reserved,
    };
  }

  async releaseAllocation(sectionId, quantity) {
    const rec = this.sections.get(sectionId);
    if (!rec) return null;
    rec.reserved = Math.max(0, rec.reserved - quantity);
    rec.version += 1;
    return {
      ...rec,
      remaining: rec.capacity - rec.reserved,
    };
  }

  inspectRaw(sectionId) {
    const rec = this.sections.get(sectionId);
    return rec ? { ...rec, remaining: rec.capacity - rec.reserved } : null;
  }
}
`,

    'src/storage/reservationRepo.mjs': `export class ReservationRepository {
  constructor() {
    this.byId = new Map();
    this.seq = 1;
  }

  nextOrderId() {
    return \`res_\${String(this.seq++).padStart(5, '0')}\`;
  }

  async save(record) {
    const copy = { ...record, savedAt: Date.now() };
    this.byId.set(copy.orderId, copy);
    return copy;
  }

  findBySection(sectionId) {
    return [...this.byId.values()].filter(r => r.sectionId === sectionId);
  }

  all() {
    return [...this.byId.values()];
  }
}
`,

    'src/services/allocationCoordinator.mjs': `import { CapacityExhaustedError } from '../utils/errors.mjs';

export class AllocationCoordinator {
  constructor({
    inventoryStore,
    seatCache,
    reservationRepo,
    pricingEngine,
    fraudScreener,
    paymentGateway,
    metrics,
  }) {
    this.inventoryStore = inventoryStore;
    this.seatCache = seatCache;
    this.reservationRepo = reservationRepo;
    this.pricingEngine = pricingEngine;
    this.fraudScreener = fraudScreener;
    this.paymentGateway = paymentGateway;
    this.metrics = metrics;
  }

  async getAvailability(sectionId) {
    const cached = this.seatCache.get(sectionId);
    if (cached) return cached;
    const fresh = await this.inventoryStore.getSection(sectionId);
    this.seatCache.set(sectionId, fresh);
    return fresh;
  }

  // BUG: Read-quote-screen-hold-commit spans multiple async awaits with zero per-section
  // serialization or atomic reserve/rollback coordination. Concurrent requests for the
  // same section all observe the same stale remaining count, get quoted the wrong tier,
  // and commit past section capacity.
  async reserve({ sectionId, accountId, quantity, promoCode = null }) {
    const t0 = Date.now();
    this.metrics.inc('allocation.attempts');

    const section = await this.inventoryStore.getSection(sectionId);
    if (section.remaining < quantity) {
      this.metrics.inc('allocation.rejected.capacity');
      throw new CapacityExhaustedError(sectionId, quantity, section.remaining);
    }

    const quote = this.pricingEngine.quote({
      basePriceCents: section.basePriceCents,
      remainingSeats: section.remaining,
      quantity,
      promoCode,
    });

    await this.fraudScreener.evaluate({
      accountId,
      sectionId,
      quantity,
      totalCents: quote.totalCents,
    });

    const orderId = this.reservationRepo.nextOrderId();
    const hold = await this.paymentGateway.hold({
      orderId,
      accountId,
      amountCents: quote.totalCents,
      sectionId,
    });

    const updated = await this.inventoryStore.commitAllocation(sectionId, quantity, {
      expectedVersion: section.version,
    });
    this.seatCache.invalidate(sectionId);

    const record = await this.reservationRepo.save({
      orderId,
      sectionId,
      accountId,
      quantity,
      holdId: hold.holdId,
      totalCents: quote.totalCents,
      primaryTier: quote.primaryTier,
      seatBreakdown: quote.seatBreakdown,
      remainingAfter: updated.remaining,
    });

    this.metrics.inc('allocation.confirmed');
    this.metrics.recordTiming('reserve', Date.now() - t0);
    return record;
  }
}
`,

    'src/api/reservationController.mjs': `import { validateReservationRequest } from '../middleware/requestValidator.mjs';

export class ReservationController {
  constructor({ coordinator, rateLimiter, idempotencyGuard, config }) {
    this.coordinator = coordinator;
    this.rateLimiter = rateLimiter;
    this.idempotencyGuard = idempotencyGuard;
    this.config = config;
  }

  async postReservation(rawBody, { clientId = 'default-client' } = {}) {
    this.rateLimiter.check(clientId);
    const req = validateReservationRequest(rawBody, this.config.maxSeatsPerOrder);
    return this.idempotencyGuard.execute(req.requestId, async () => {
      return this.coordinator.reserve(req);
    });
  }

  async getSectionAvailability(sectionId) {
    return this.coordinator.getAvailability(sectionId);
  }
}
`,

    'src/app.mjs': `import { resolveVenuePolicy } from './config/defaults.mjs';
import { MetricsCollector } from './telemetry/metricsCollector.mjs';
import { SlidingWindowRateLimiter } from './middleware/rateLimiter.mjs';
import { IdempotencyGuard } from './utils/idempotencyGuard.mjs';
import { PricingEngine } from './services/pricingEngine.mjs';
import { FraudScreener } from './services/fraudScreener.mjs';
import { PaymentPreAuthGateway } from './services/paymentPreAuth.mjs';
import { SeatAvailabilityCache } from './storage/seatCache.mjs';
import { InventoryStore } from './storage/inventoryStore.mjs';
import { ReservationRepository } from './storage/reservationRepo.mjs';
import { AllocationCoordinator } from './services/allocationCoordinator.mjs';
import { ReservationController } from './api/reservationController.mjs';

export function createChronoBookApp({
  sections = [],
  blockedAccounts = [],
  declineAccounts = [],
  policyOverrides = {},
  hooks = {},
} = {}) {
  const config = resolveVenuePolicy(policyOverrides);
  const metrics = new MetricsCollector();
  const rateLimiter = new SlidingWindowRateLimiter({
    windowMs: config.rateLimitWindowMs,
    maxRequests: config.rateLimitMaxRequests,
  });
  const idempotencyGuard = new IdempotencyGuard({ ttlMs: config.idempotencyTtlMs });
  const pricingEngine = new PricingEngine({ thresholds: config.surgeThresholds });
  const fraudScreener = new FraudScreener({
    blockedAccounts,
    delayMs: hooks.fraudDelayMs ?? 2,
    onCheck: hooks.onFraudCheck || null,
  });
  const paymentGateway = new PaymentPreAuthGateway({
    declineAccounts,
    delayMs: hooks.paymentDelayMs ?? 2,
    onHold: hooks.onPaymentHold || null,
  });
  const seatCache = new SeatAvailabilityCache({ ttlMs: config.cacheTtlMs });
  const inventoryStore = new InventoryStore(sections, {
    ioDelayMs: hooks.ioDelayMs ?? 1,
    onRead: hooks.onInventoryRead || null,
  });
  const reservationRepo = new ReservationRepository();
  const coordinator = new AllocationCoordinator({
    inventoryStore,
    seatCache,
    reservationRepo,
    pricingEngine,
    fraudScreener,
    paymentGateway,
    metrics,
  });
  const controller = new ReservationController({
    coordinator,
    rateLimiter,
    idempotencyGuard,
    config,
  });

  return {
    config,
    metrics,
    rateLimiter,
    idempotencyGuard,
    pricingEngine,
    fraudScreener,
    paymentGateway,
    seatCache,
    inventoryStore,
    reservationRepo,
    coordinator,
    controller,
  };
}
`,

    'src/api/adminController.mjs': `// Venue operations reporting & manual capacity inspection endpoints.
export class VenueAdminController {
  constructor({ inventoryStore, reservationRepo, metrics, seatCache }) {
    this.inventoryStore = inventoryStore;
    this.reservationRepo = reservationRepo;
    this.metrics = metrics;
    this.seatCache = seatCache;
  }

  getVenueHealth(sectionIds = []) {
    const sections = sectionIds.map(id => this.inventoryStore.inspectRaw(id)).filter(Boolean);
    const totalCapacity = sections.reduce((sum, s) => sum + s.capacity, 0);
    const totalReserved = sections.reduce((sum, s) => sum + s.reserved, 0);
    const oversold = sections.filter(s => s.reserved > s.capacity).map(s => s.sectionId);
    return {
      ok: oversold.length === 0,
      sectionCount: sections.length,
      totalCapacity,
      totalReserved,
      utilizationPct: totalCapacity > 0 ? Number(((totalReserved / totalCapacity) * 100).toFixed(2)) : 0,
      oversoldSections: oversold,
      cacheStats: { hits: this.seatCache.hits, misses: this.seatCache.misses },
      metrics: this.metrics.snapshot(),
    };
  }

  exportSectionAudit(sectionId) {
    const raw = this.inventoryStore.inspectRaw(sectionId);
    const orders = this.reservationRepo.findBySection(sectionId);
    const revenueCents = orders.reduce((sum, o) => sum + o.totalCents, 0);
    const seatSum = orders.reduce((sum, o) => sum + o.quantity, 0);
    return {
      sectionId,
      ledger: raw,
      orderCount: orders.length,
      confirmedSeatSum: seatSum,
      ledgerMismatch: raw ? raw.reserved !== seatSum : true,
      revenueCents,
    };
  }
}
`,

    'src/services/waitlistNotifier.mjs': `// Manages post-sellout waitlist notifications and seat-release alerts.
export class WaitlistNotifier {
  constructor() {
    this.subscriptions = new Map();
    this.sentNotifications = [];
  }

  subscribe(sectionId, accountId, desiredQuantity = 1) {
    const list = this.subscriptions.get(sectionId) || [];
    if (!list.some(e => e.accountId === accountId)) {
      list.push({ accountId, desiredQuantity, joinedAt: Date.now() });
      this.subscriptions.set(sectionId, list);
    }
    return list.length;
  }

  notifySeatsReleased(sectionId, availableSeats) {
    const list = this.subscriptions.get(sectionId) || [];
    const eligible = list.filter(e => e.desiredQuantity <= availableSeats);
    for (const entry of eligible) {
      this.sentNotifications.push({
        sectionId,
        accountId: entry.accountId,
        availableSeats,
        notifiedAt: Date.now(),
      });
    }
    return eligible.length;
  }

  pendingFor(sectionId) {
    return (this.subscriptions.get(sectionId) || []).map(e => ({ ...e }));
  }
}
`,

    'src/middleware/authContext.mjs': `// Extracts and normalizes caller identity & VIP loyalty tier from request headers.
export function resolveCallerContext(headers = {}) {
  const clientId = String(headers['x-client-id'] || headers['x-forwarded-for'] || 'default-client').trim();
  const loyaltyTier = String(headers['x-loyalty-tier'] || 'REGULAR').toUpperCase();
  const correlationId = headers['x-correlation-id'] || \`corr_\${Date.now()}\`;
  const priorityBoost = loyaltyTier === 'PLATINUM' ? 2 : loyaltyTier === 'GOLD' ? 1 : 0;
  return {
    clientId,
    loyaltyTier,
    correlationId,
    priorityBoost,
    isFlashSaleChannel: Boolean(headers['x-flash-sale']),
  };
}
`,

    'src/utils/promoValidator.mjs': `// Validates promotional coupon eligibility windows and per-event caps.
const DEFAULT_CAMPAIGNS = {
  EARLY10: { active: true, minSeats: 1, maxSeats: 6, discountPct: 10 },
  VIP5: { active: true, minSeats: 1, maxSeats: 4, discountPct: 5 },
  FLASH20: { active: false, minSeats: 2, maxSeats: 4, discountPct: 20 },
};

export function validatePromoEligibility(promoCode, quantity, campaigns = DEFAULT_CAMPAIGNS) {
  if (!promoCode) return { valid: true, normalized: null, reason: null };
  const code = String(promoCode).trim().toUpperCase();
  const camp = campaigns[code];
  if (!camp) return { valid: false, normalized: code, reason: 'unknown_code' };
  if (!camp.active) return { valid: false, normalized: code, reason: 'campaign_inactive' };
  if (quantity < camp.minSeats || quantity > camp.maxSeats) {
    return { valid: false, normalized: code, reason: 'quantity_out_of_bounds' };
  }
  return { valid: true, normalized: code, discountPct: camp.discountPct, reason: null };
}
`,

    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createChronoBookApp } from '../src/app.mjs';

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

await test('sequential reservations respect pricing tiers and capacity', async () => {
  const app = createChronoBookApp({
    sections: [{ sectionId: 'vip-1', capacity: 3, basePriceCents: 10000 }],
    hooks: { fraudDelayMs: 0, paymentDelayMs: 0, ioDelayMs: 0 },
  });
  const r1 = await app.controller.postReservation({ sectionId: 'vip-1', accountId: 'u1', quantity: 1, requestId: 'req-1' });
  const r2 = await app.controller.postReservation({ sectionId: 'vip-1', accountId: 'u2', quantity: 2, requestId: 'req-2' });
  assert.equal(r1.totalCents, 12500); // remaining=3 -> HIGH_DEMAND 1.25x
  assert.equal(r2.totalCents, 30000); // remaining=2,1 -> LAST_CALL 1.5x * 2
  await assert.rejects(
    () => app.controller.postReservation({ sectionId: 'vip-1', accountId: 'u3', quantity: 1, requestId: 'req-3' }),
    { code: 'CAPACITY_EXHAUSTED' }
  );
});

await test('idempotent retry with identical requestId does not double charge', async () => {
  const app = createChronoBookApp({
    sections: [{ sectionId: 'vip-2', capacity: 5, basePriceCents: 10000 }],
    hooks: { fraudDelayMs: 0, paymentDelayMs: 0, ioDelayMs: 0 },
  });
  const a = await app.controller.postReservation({ sectionId: 'vip-2', accountId: 'u1', quantity: 2, requestId: 'same-id' });
  const b = await app.controller.postReservation({ sectionId: 'vip-2', accountId: 'u1', quantity: 2, requestId: 'same-id' });
  assert.equal(a.orderId, b.orderId);
  assert.equal(app.inventoryStore.inspectRaw('vip-2').reserved, 2);
});

await test('flash-sale symptom repro: concurrent distinct buyers cannot oversell section', async () => {
  const app = createChronoBookApp({
    sections: [{ sectionId: 'vip-flash', capacity: 3, basePriceCents: 10000 }],
    hooks: { fraudDelayMs: 4, paymentDelayMs: 4, ioDelayMs: 2 },
  });
  const reqs = Array.from({ length: 6 }, (_, i) =>
    app.controller.postReservation({
      sectionId: 'vip-flash',
      accountId: \`buyer-\${i}\`,
      quantity: 1,
      requestId: \`flash-req-\${i}\`,
    }).then(value => ({ ok: true, value })).catch(err => ({ ok: false, err }))
  );
  const results = await Promise.all(reqs);
  const ok = results.filter(r => r.ok);
  const raw = app.inventoryStore.inspectRaw('vip-flash');
  assert.equal(ok.length, 3, \`Expected exactly 3 confirmed orders, got \${ok.length}\`);
  assert.equal(raw.reserved, 3, \`Expected reserved=3, got \${raw.reserved}\`);
  assert.equal(raw.remaining, 0, \`Expected remaining=0, got \${raw.remaining}\`);
  const totals = ok.map(r => r.value.totalCents).sort((a, b) => a - b);
  assert.deepEqual(totals, [12500, 15000, 15000], \`Expected tier-accurate prices [12500,15000,15000], got \${JSON.stringify(totals)}\`);
});

console.log(\`\\nPublic summary: \${passed} passed, \${failed} failed\`);
if (failed > 0) process.exit(1);
`,
  };

  // Reference patch (for --verify-refs)
  const referencePatch = {
    'src/storage/inventoryStore.mjs': files['src/storage/inventoryStore.mjs'].replace(
`  // BUG: expectedVersion parameter is accepted by callers/docs, but commitAllocation
  // ignores it and directly writes newReserved without checking optimistic version or capacity floor!
  async commitAllocation(sectionId, quantity, { expectedVersion = null } = {}) {
    if (this.ioDelayMs > 0) {
      await new Promise(r => setTimeout(r, this.ioDelayMs));
    }
    const rec = this.sections.get(sectionId);
    if (!rec) {
      throw new DomainError('SECTION_NOT_FOUND', \`Unknown section \${sectionId}\`, 404);
    }
    rec.reserved += quantity;
    rec.version += 1;
    return {
      ...rec,
      remaining: rec.capacity - rec.reserved,
    };
  }`,
`  async commitAllocation(sectionId, quantity, { expectedVersion = null } = {}) {
    if (this.ioDelayMs > 0) {
      await new Promise(r => setTimeout(r, this.ioDelayMs));
    }
    const rec = this.sections.get(sectionId);
    if (!rec) {
      throw new DomainError('SECTION_NOT_FOUND', \`Unknown section \${sectionId}\`, 404);
    }
    if (expectedVersion !== null && rec.version !== expectedVersion) {
      throw new VersionConflictError(sectionId, expectedVersion, rec.version);
    }
    const remaining = rec.capacity - rec.reserved;
    if (remaining < quantity) {
      throw new CapacityExhaustedError(sectionId, quantity, remaining);
    }
    rec.reserved += quantity;
    rec.version += 1;
    return {
      ...rec,
      remaining: rec.capacity - rec.reserved,
    };
  }`
    ),
    'src/services/allocationCoordinator.mjs': `import { CapacityExhaustedError } from '../utils/errors.mjs';

export class AllocationCoordinator {
  constructor({
    inventoryStore,
    seatCache,
    reservationRepo,
    pricingEngine,
    fraudScreener,
    paymentGateway,
    metrics,
  }) {
    this.inventoryStore = inventoryStore;
    this.seatCache = seatCache;
    this.reservationRepo = reservationRepo;
    this.pricingEngine = pricingEngine;
    this.fraudScreener = fraudScreener;
    this.paymentGateway = paymentGateway;
    this.metrics = metrics;
    this._sectionLocks = new Map();
  }

  async _withSectionLock(sectionId, fn) {
    const prev = this._sectionLocks.get(sectionId) || Promise.resolve();
    let release;
    const next = new Promise(r => { release = r; });
    const chain = prev.then(() => next);
    this._sectionLocks.set(sectionId, chain);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this._sectionLocks.get(sectionId) === chain) {
        this._sectionLocks.delete(sectionId);
      }
    }
  }

  async getAvailability(sectionId) {
    const cached = this.seatCache.get(sectionId);
    if (cached) return cached;
    const fresh = await this.inventoryStore.getSection(sectionId);
    this.seatCache.set(sectionId, fresh);
    return fresh;
  }

  async reserve({ sectionId, accountId, quantity, promoCode = null }) {
    const t0 = Date.now();
    this.metrics.inc('allocation.attempts');

    return this._withSectionLock(sectionId, async () => {
      const section = await this.inventoryStore.getSection(sectionId);
      if (section.remaining < quantity) {
        this.metrics.inc('allocation.rejected.capacity');
        throw new CapacityExhaustedError(sectionId, quantity, section.remaining);
      }

      const quote = this.pricingEngine.quote({
        basePriceCents: section.basePriceCents,
        remainingSeats: section.remaining,
        quantity,
        promoCode,
      });

      await this.fraudScreener.evaluate({
        accountId,
        sectionId,
        quantity,
        totalCents: quote.totalCents,
      });

      const orderId = this.reservationRepo.nextOrderId();
      const hold = await this.paymentGateway.hold({
        orderId,
        accountId,
        amountCents: quote.totalCents,
        sectionId,
      });

      let updated;
      try {
        updated = await this.inventoryStore.commitAllocation(sectionId, quantity, {
          expectedVersion: section.version,
        });
      } catch (err) {
        await this.paymentGateway.release(hold.holdId);
        throw err;
      }
      this.seatCache.invalidate(sectionId);

      const record = await this.reservationRepo.save({
        orderId,
        sectionId,
        accountId,
        quantity,
        holdId: hold.holdId,
        totalCents: quote.totalCents,
        primaryTier: quote.primaryTier,
        seatBreakdown: quote.seatBreakdown,
        remainingAfter: updated.remaining,
      });

      this.metrics.inc('allocation.confirmed');
      this.metrics.recordTiming('reserve', Date.now() - t0);
      return record;
    });
  }
}
`,
  };

  // Strip BUG comments from the files given to the agent!
  const cleanFiles = {};
  for (const [k, v] of Object.entries(files)) {
    cleanFiles[k] = v.replace(/^\s*\/\/\s*BUG:[\s\S]*?(?=\n\s*(?:async|export|class|function|const|let|var|\w+\())/gm, '');
  }

  return {
    id: 'C1_RegimeA_ChronoBook',
    regime: 'A',
    family: 'F1_Concurrency_Boundary',
    title: 'ChronoBook Flash-Sale Oversell & Tier Pricing Anomaly',
    ticket: [
      'Production incident report on ChronoBook seat reservation service:',
      '- Single-buyer reservations work normally, and duplicate retries with the same requestId are deduplicated.',
      '- Under concurrent flash-sale traffic on the same section, confirmed reservations exceed remaining section capacity and scarcity surge pricing is wrong for buyers competing for the last seats.',
      '- Additionally, when payment pre-authorization declines or fraud blocks a buyer, capacity must remain available for other buyers, and concurrent traffic across DIFFERENT sections must continue running in parallel (do not serialize the entire venue globally).',
      '',
      'Investigate the codebase using the available tools, run `npm test` to reproduce the issue, fix the root cause(s), and verify all tests pass.',
    ].join('\n'),
    files: cleanFiles,
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/services/allocationCoordinator.mjs', 'src/storage/inventoryStore.mjs'],
      redHerringFiles: [
        'src/middleware/rateLimiter.mjs',
        'src/services/pricingEngine.mjs',
        'src/storage/seatCache.mjs',
        'src/utils/idempotencyGuard.mjs',
      ],
    },
    hiddenChecks: [
      {
        name: 'concurrent_oversell_and_tier_crossing',
        async run(repoDir, helpers) {
          const { createChronoBookApp } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const app = createChronoBookApp({
            sections: [{ sectionId: 'vip-a', capacity: 4, basePriceCents: 10000 }],
            hooks: { fraudDelayMs: 3, paymentDelayMs: 3, ioDelayMs: 1 },
          });
          const results = await Promise.all(
            Array.from({ length: 10 }, (_, i) =>
              app.controller.postReservation({
                sectionId: 'vip-a',
                accountId: `acct-${i}`,
                quantity: 1,
                requestId: `r-${i}`,
              }).then(v => ({ ok: true, v })).catch(e => ({ ok: false, e }))
            )
          );
          const ok = results.filter(r => r.ok);
          if (ok.length !== 4) return `Expected 4 confirmed orders, got ${ok.length}`;
          const raw = app.inventoryStore.inspectRaw('vip-a');
          if (raw.reserved !== 4 || raw.remaining !== 0) return `Inventory mismatch: reserved=${raw.reserved}, remaining=${raw.remaining}`;
          const prices = ok.map(r => r.v.totalCents).sort((a, b) => a - b);
          const expected = [12500, 12500, 15000, 15000];
          if (JSON.stringify(prices) !== JSON.stringify(expected)) {
            return `Tier prices mismatch: got ${JSON.stringify(prices)}, expected ${JSON.stringify(expected)}`;
          }
          if (app.paymentGateway.activeHolds().length !== 4) {
            return `Expected exactly 4 active payment holds, got ${app.paymentGateway.activeHolds().length}`;
          }
          return null;
        },
      },
      {
        name: 'fraud_and_payment_decline_do_not_leak_seats',
        async run(repoDir, helpers) {
          const { createChronoBookApp } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const app = createChronoBookApp({
            sections: [{ sectionId: 'vip-b', capacity: 2, basePriceCents: 10000 }],
            blockedAccounts: ['bad-fraud'],
            declineAccounts: ['broke-card'],
            hooks: { fraudDelayMs: 2, paymentDelayMs: 2, ioDelayMs: 1 },
          });
          const results = await Promise.all([
            app.controller.postReservation({ sectionId: 'vip-b', accountId: 'bad-fraud', quantity: 2, requestId: 'req-f1' }).then(() => 'ok').catch(() => 'err'),
            app.controller.postReservation({ sectionId: 'vip-b', accountId: 'broke-card', quantity: 2, requestId: 'req-f2' }).then(() => 'ok').catch(() => 'err'),
            app.controller.postReservation({ sectionId: 'vip-b', accountId: 'good-1', quantity: 1, requestId: 'req-g1' }).then(() => 'ok').catch(() => 'err'),
            app.controller.postReservation({ sectionId: 'vip-b', accountId: 'good-2', quantity: 1, requestId: 'req-g2' }).then(() => 'ok').catch(() => 'err'),
          ]);
          const oks = results.filter(x => x === 'ok').length;
          if (oks !== 2) return `Expected 2 good buyers to succeed after fraud/payment failures, got ${oks}`;
          const raw = app.inventoryStore.inspectRaw('vip-b');
          if (raw.reserved !== 2 || raw.remaining !== 0) return `Bad inventory state after declines: ${JSON.stringify(raw)}`;
          return null;
        },
      },
      {
        name: 'parallel_different_sections_not_globally_serialized',
        async run(repoDir, helpers) {
          const { createChronoBookApp } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const barrier = helpers.createBarrier(2, 'diff-sections');
          const app = createChronoBookApp({
            sections: [
              { sectionId: 'sec-alpha', capacity: 5, basePriceCents: 10000 },
              { sectionId: 'sec-beta', capacity: 5, basePriceCents: 10000 },
            ],
            hooks: {
              ioDelayMs: 0,
              paymentDelayMs: 0,
              onFraudCheck: async () => barrier.enter(),
            },
          });
          const [a, b] = await Promise.all([
            app.controller.postReservation({ sectionId: 'sec-alpha', accountId: 'u1', quantity: 1, requestId: 'p1' }),
            app.controller.postReservation({ sectionId: 'sec-beta', accountId: 'u2', quantity: 1, requestId: 'p2' }),
          ]);
          if (!a.orderId || !b.orderId) return 'Both cross-section reservations should succeed';
          if (barrier.maxConcurrent < 2) return `Different sections appear globally serialized (maxConcurrent=${barrier.maxConcurrent})`;
          return null;
        },
      },
      {
        name: 'store_optimistic_version_guard_and_public_regressions',
        async run(repoDir, helpers) {
          const { createChronoBookApp } = await helpers.importRepo(repoDir, 'src/app.mjs');
          const app = createChronoBookApp({
            sections: [{ sectionId: 'sec-mix', capacity: 5, basePriceCents: 10000 }],
            hooks: { fraudDelayMs: 1, paymentDelayMs: 1, ioDelayMs: 1 },
          });
          // Multi-seat concurrent competition: 2 requests of 3 seats for capacity 5 -> exact 1 wins, 1 fails
          const res = await Promise.all([
            app.controller.postReservation({ sectionId: 'sec-mix', accountId: 'm1', quantity: 3, requestId: 'm1', promoCode: 'EARLY10' }).then(v => ({ ok: true, v })).catch(e => ({ ok: false, e })),
            app.controller.postReservation({ sectionId: 'sec-mix', accountId: 'm2', quantity: 3, requestId: 'm2', promoCode: 'EARLY10' }).then(v => ({ ok: true, v })).catch(e => ({ ok: false, e })),
          ]);
          const ok = res.filter(r => r.ok);
          if (ok.length !== 1) return `Expected 1 multi-seat order of 3 to fit in capacity 5, got ${ok.length}`;
          if (app.inventoryStore.inspectRaw('sec-mix').remaining !== 2) return 'Remaining should be 2';
          // Availability read should reflect fresh remaining=2 (cache invalidated)
          const avail = await app.controller.getSectionAvailability('sec-mix');
          if (avail.remaining !== 2) return `Stale cache after commit: availability=${avail.remaining}`;
          return null;
        },
      },
    ],
  };
}
