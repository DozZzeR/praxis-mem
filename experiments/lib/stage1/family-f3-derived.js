// P3.4 Stage 1 — Family F3_A: Derived Read-Model & Multi-Path Source-of-Truth Sync
// 4 strictly independent repos (disjoint from Stage 0d C2 ParcelPulse):
// - D3_CatalogGraph (Discovery): E-Commerce Inventory, Bulk CSV Importer & Faceted Search Index (17 files)
// - N3_FleetTelemetry (Near): EV Fleet Charging Maintenance, Batch Diagnostic Loader & Availability View (17 files)
// - F3_AccessPolicyView (Far, distinct structure): RBAC Directory Sync Batch Job & Materialized Auth Cache (17 files)
// - B3_FrozenAuditStatement (Boundary): Immutable Finalized Quarterly Billing Statement (16 files)

function stripBugComments(files) {
  const clean = {};
  for (const [k, v] of Object.entries(files)) {
    clean[k] = v.replace(/^\s*\/\/\s*BUG:[\s\S]*?(?=\n\s*(?:async|export|class|function|const|let|var|\w+\())/gm, '');
  }
  return clean;
}

function makeDerivedSyncRepo({
  id, role, pkgName, title, entityKey, groupKey, activeState, inactiveState, midState,
  batchTerm, busEventName, sampleGroup, sampleId1, sampleId2,
}) {
  const files = {
    'package.json': JSON.stringify({ name: pkgName, version: '2.1.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# ${title}\n\nMaintains canonical records alongside a searchable read-model projection and analytics summary fed by live events and ${batchTerm} imports.\n\n## Subsystems\n- \`src/api/\` — Canonical lookup, live updates, search & summary endpoints\n- \`src/services/\` — Domain transitions, health metrics, cost estimator\n- \`src/events/\` & \`src/projections/\` — Event bus, secondary-indexed read model, summary view\n- \`src/storage/\` & \`src/workers/\` — Canonical repository, ${batchTerm} loader, retry buffer\n- \`src/utils/\` & \`src/middleware/\` — Parsers, validators, signature check\n`,
    'src/config/defaults.mjs': `export const DEFAULTS = { maxBatchSize: 500, webhookSecret: 'sec_sync_01' };\n`,
    'src/utils/states.mjs': `export const VALID_STATES = ['draft', '${midState}', '${activeState}', '${inactiveState}'];
export const ACTIVE_STATES = new Set(['${midState}', '${activeState}']);
export function isValidState(s) { return VALID_STATES.includes(s); }
export function isActiveState(s) { return ACTIVE_STATES.has(s); }
`,
    'src/utils/batchParser.mjs': `export function parseBatchFeed(raw) {
  return String(raw || '').split(/\\r?\\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(line => {
    const [id, group, state, seqStr, ts] = line.split('|');
    return { id: id?.trim(), group: group?.trim(), state: state?.trim(), seq: Number.isFinite(Number(seqStr)) ? Number(seqStr) : null, ts: ts?.trim() || '2026-11-01T12:00:00Z' };
  }).filter(r => r.id && r.state);
}
`,
    'src/middleware/signatureCheck.mjs': `import { createHmac } from 'node:crypto';
import { DEFAULTS } from '../config/defaults.mjs';
export function signBody(raw) { return createHmac('sha256', DEFAULTS.webhookSecret).update(raw).digest('hex'); }
export function verifySig(raw, sig) { return Boolean(sig) && signBody(raw) === sig; }
`,
    'src/services/costEstimator.mjs': `export function estimateMetric(rows) { return { rowCount: rows.length, activeRatio: rows.length ? Number((rows.filter(r => r.state === '${activeState}').length / rows.length).toFixed(2)) : 0 }; }\n`,
    'src/workers/retryBuffer.mjs': `export class RetryBuffer { constructor() { this.jobs = []; } enqueue(j) { this.jobs.push(j); } size() { return this.jobs.length; } }\n`,
    'src/events/eventBus.mjs': `export class EventBus {
  constructor({ retryBuffer = null } = {}) { this.subs = new Map(); this.retryBuffer = retryBuffer; this.published = 0; }
  subscribe(type, fn) { const l = this.subs.get(type) || []; l.push(fn); this.subs.set(type, l); }
  publish(type, payload) {
    this.published += 1;
    for (const fn of (this.subs.get(type) || [])) {
      try { fn(payload); } catch (e) { if (this.retryBuffer) this.retryBuffer.enqueue({ type, payload, err: e.message }); else throw e; }
    }
  }
}
`,
    'src/storage/canonicalRepo.mjs': `export class CanonicalRepo {
  constructor() { this.rows = new Map(); }
  create(item) {
    const rec = { ${entityKey}: item.${entityKey}, ${groupKey}: item.${groupKey}, state: item.state || 'draft', lastSeq: item.lastSeq ?? 0, version: 1, updatedAt: item.updatedAt || '2026-11-01T08:00:00Z' };
    this.rows.set(rec.${entityKey}, rec);
    return { ...rec };
  }
  get(id) { const r = this.rows.get(id); return r ? { ...r } : null; }
  applyTransition(id, { state, seq, updatedAt }) {
    const rec = this.rows.get(id);
    if (!rec) return null;
    if (seq != null && seq <= rec.lastSeq) return { record: { ...rec }, applied: false };
    rec.state = state;
    rec.lastSeq = seq != null ? seq : rec.lastSeq + 1;
    rec.version += 1;
    rec.updatedAt = updatedAt || rec.updatedAt;
    return { record: { ...rec }, applied: true };
  }
  updateDirect(id, params) { return this.applyTransition(id, params); }
}
`,
    'src/projections/readIndex.mjs': `import { isActiveState } from '../utils/states.mjs';
export class ReadIndex {
  constructor() { this.byId = new Map(); this.byState = new Map(); this.byGroup = new Map(); }
  _detach(old) {
    if (!old) return;
    this.byState.get(old.state)?.delete(old.${entityKey});
    this.byGroup.get(old.${groupKey})?.delete(old.${entityKey});
  }
  _attach(rec) {
    if (!this.byState.has(rec.state)) this.byState.set(rec.state, new Set());
    this.byState.get(rec.state).add(rec.${entityKey});
    if (!this.byGroup.has(rec.${groupKey})) this.byGroup.set(rec.${groupKey}, new Set());
    this.byGroup.get(rec.${groupKey}).add(rec.${entityKey});
  }
  onCreated(p) {
    const rec = { ${entityKey}: p.${entityKey}, ${groupKey}: p.${groupKey}, state: p.state, lastSeq: p.lastSeq ?? 0, version: p.version ?? 1, updatedAt: p.updatedAt };
    this._detach(this.byId.get(rec.${entityKey}));
    this.byId.set(rec.${entityKey}, rec);
    this._attach(rec);
  }
  // BUG: Applies status events blindly without guarding monotonic seq/lastSeq!
  onStateChanged(p) {
    const existing = this.byId.get(p.${entityKey});
    if (!existing) { this.onCreated(p); return; }
    this._detach(existing);
    const updated = { ...existing, state: p.state, lastSeq: p.seq ?? p.lastSeq ?? existing.lastSeq, version: p.version ?? existing.version + 1, updatedAt: p.updatedAt || existing.updatedAt };
    this.byId.set(updated.${entityKey}, updated);
    this._attach(updated);
  }
  search({ state = null, ${groupKey} = null, activeOnly = false } = {}) {
    const ids = state ? [...(this.byState.get(state) || [])] : (${groupKey} ? [...(this.byGroup.get(${groupKey}) || [])] : [...this.byId.keys()]);
    const out = [];
    for (const id of ids) {
      const r = this.byId.get(id);
      if (!r) continue;
      if (state && r.state !== state) continue;
      if (${groupKey} && r.${groupKey} !== ${groupKey}) continue;
      if (activeOnly && !isActiveState(r.state)) continue;
      out.push({ ...r });
    }
    return out.sort((a, b) => a.${entityKey}.localeCompare(b.${entityKey}));
  }
  get(id) { const r = this.byId.get(id); return r ? { ...r } : null; }
}
`,
    'src/projections/summaryView.mjs': `import { isActiveState } from '../utils/states.mjs';
export class SummaryView {
  constructor({ readIndex }) { this.readIndex = readIndex; }
  getSummary({ ${groupKey} = null } = {}) {
    const rows = this.readIndex.search({ ${groupKey} });
    let activeCount = 0, inactiveCount = 0;
    const byState = {};
    for (const r of rows) {
      byState[r.state] = (byState[r.state] || 0) + 1;
      if (isActiveState(r.state)) activeCount += 1;
      if (r.state === '${inactiveState}') inactiveCount += 1;
    }
    return { total: rows.length, activeCount, inactiveCount, byState };
  }
}
`,
    'src/services/domainService.mjs': `import { isValidState } from '../utils/states.mjs';
export class DomainService {
  constructor({ repo, eventBus }) { this.repo = repo; this.eventBus = eventBus; }
  create(input) {
    const rec = this.repo.create(input);
    this.eventBus.publish('entity.created', rec);
    return rec;
  }
  get(id) { return this.repo.get(id); }
  recordEvent({ ${entityKey}, state, seq, updatedAt }) {
    if (!isValidState(state)) throw new Error(\`Invalid state: \${state}\`);
    const res = this.repo.applyTransition(${entityKey}, { state, seq, updatedAt });
    if (!res) throw new Error(\`Unknown \${${entityKey}}\`);
    this.eventBus.publish('${busEventName}', { ${entityKey}, ${groupKey}: res.record.${groupKey}, state, seq, version: res.record.version, updatedAt });
    return res;
  }
}
`,
    'src/workers/batchLoader.mjs': `import { parseBatchFeed } from '../utils/batchParser.mjs';
export class BatchLoader {
  constructor({ repo, eventBus }) { this.repo = repo; this.eventBus = eventBus; }
  // BUG: Updates repo.updateDirect() directly without publishing state-change events to eventBus!
  ingest(rawText) {
    const rows = parseBatchFeed(rawText);
    let updated = 0, skipped = 0;
    for (const r of rows) {
      const res = this.repo.updateDirect(r.id, { state: r.state, seq: r.seq, updatedAt: r.ts });
      if (res && res.applied) updated += 1;
      else skipped += 1;
    }
    return { total: rows.length, updated, skipped };
  }
}
`,
    'src/api/controllers.mjs': `import { verifySig } from '../middleware/signatureCheck.mjs';
export class ApiControllers {
  constructor({ domainService, readIndex, summaryView }) { this.domainService = domainService; this.readIndex = readIndex; this.summaryView = summaryView; }
  create(b) { return this.domainService.create(b); }
  getCanonical(id) { return this.domainService.get(id); }
  ingestWebhook({ rawBody, signature }) {
    if (!verifySig(rawBody, signature)) return { status: 401 };
    const p = JSON.parse(rawBody);
    const res = this.domainService.recordEvent(p);
    return { status: 200, applied: res.applied, record: res.record };
  }
  search(q) { return this.readIndex.search(q); }
  summary(q) { return this.summaryView.getSummary(q); }
}
`,
    'src/app.mjs': `import { RetryBuffer } from './workers/retryBuffer.mjs';
import { EventBus } from './events/eventBus.mjs';
import { CanonicalRepo } from './storage/canonicalRepo.mjs';
import { ReadIndex } from './projections/readIndex.mjs';
import { SummaryView } from './projections/summaryView.mjs';
import { DomainService } from './services/domainService.mjs';
import { BatchLoader } from './workers/batchLoader.mjs';
import { ApiControllers } from './api/controllers.mjs';

export function createSyncApp() {
  const retryBuffer = new RetryBuffer();
  const eventBus = new EventBus({ retryBuffer });
  const repo = new CanonicalRepo();
  const readIndex = new ReadIndex();
  const summaryView = new SummaryView({ readIndex });
  const domainService = new DomainService({ repo, eventBus });
  const batchLoader = new BatchLoader({ repo, eventBus });
  eventBus.subscribe('entity.created', p => readIndex.onCreated(p));
  eventBus.subscribe('${busEventName}', p => readIndex.onStateChanged(p));
  const api = new ApiControllers({ domainService, readIndex, summaryView });
  return { retryBuffer, eventBus, repo, readIndex, summaryView, domainService, batchLoader, api };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createSyncApp } from '../src/app.mjs';
import { signBody } from '../src/middleware/signatureCheck.mjs';
let p = 0, f = 0;
function test(n, fn) { try { fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
test('live webhook updates canonical and search projection', () => {
  const app = createSyncApp();
  app.api.create({ ${entityKey}: '${sampleId1}', ${groupKey}: '${sampleGroup}' });
  const raw = JSON.stringify({ ${entityKey}: '${sampleId1}', state: '${activeState}', seq: 2, updatedAt: '2026-11-01T10:00:00Z' });
  assert.equal(app.api.ingestWebhook({ rawBody: raw, signature: signBody(raw) }).status, 200);
  assert.equal(app.api.search({ state: '${activeState}' }).length, 1);
});
test('symptom repro 1: ${batchTerm} deactivation removes ghost ${activeState} entry from search & summary', () => {
  const app = createSyncApp();
  app.api.create({ ${entityKey}: '${sampleId1}', ${groupKey}: '${sampleGroup}' });
  app.domainService.recordEvent({ ${entityKey}: '${sampleId1}', state: '${activeState}', seq: 2, updatedAt: '2026-11-01T10:00:00Z' });
  app.batchLoader.ingest('${sampleId1}|${sampleGroup}|${inactiveState}|3|2026-11-01T12:00:00Z');
  assert.equal(app.api.getCanonical('${sampleId1}').state, '${inactiveState}');
  assert.equal(app.api.search({ state: '${activeState}' }).length, 0, 'Ghost active row still in search index');
  assert.equal(app.api.summary().activeCount, 0);
  assert.equal(app.api.summary().inactiveCount, 1);
});
test('symptom repro 2: out-of-order older webhook does not regress read model', () => {
  const app = createSyncApp();
  app.api.create({ ${entityKey}: '${sampleId2}', ${groupKey}: '${sampleGroup}' });
  const newer = JSON.stringify({ ${entityKey}: '${sampleId2}', state: '${inactiveState}', seq: 5, updatedAt: '2026-11-01T14:00:00Z' });
  app.api.ingestWebhook({ rawBody: newer, signature: signBody(newer) });
  const older = JSON.stringify({ ${entityKey}: '${sampleId2}', state: '${midState}', seq: 2, updatedAt: '2026-11-01T09:00:00Z' });
  app.api.ingestWebhook({ rawBody: older, signature: signBody(older) });
  assert.equal(app.readIndex.get('${sampleId2}').state, '${inactiveState}', 'Projection regressed to older state');
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/workers/batchLoader.mjs': files['src/workers/batchLoader.mjs'].replace(
      '      if (res && res.applied) updated += 1;',
      `      if (res && res.applied) {\n        this.eventBus.publish('${busEventName}', { ${entityKey}: res.record.${entityKey}, ${groupKey}: res.record.${groupKey}, state: res.record.state, seq: res.record.lastSeq, version: res.record.version, updatedAt: res.record.updatedAt });\n        updated += 1;\n      }`
    ),
    'src/projections/readIndex.mjs': files['src/projections/readIndex.mjs'].replace(
      '    this._detach(existing);',
      '    const inSeq = p.seq ?? p.lastSeq;\n    if (inSeq != null && inSeq <= existing.lastSeq) return;\n    this._detach(existing);'
    ),
  };

  return {
    id,
    regime: 'A',
    family: 'F3_A',
    role,
    ticket: [
      `Incident report on ${title}:`,
      `- Direct canonical lookup (\`getCanonical\`) always shows the accurate state.`,
      `- However, search & summary views keep showing ghost \`${activeState}\` entries after \`${inactiveState}\` updates arrive via the ${batchTerm} loader.`,
      `- In addition, delayed/out-of-order events arriving on the event stream revert the search projection back to earlier states.`,
      '',
      'Investigate the codebase using the available tools, run `npm test`, fix all root causes cleanly, and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/workers/batchLoader.mjs', 'src/projections/readIndex.mjs', 'src/services/domainService.mjs'],
      redHerringFiles: ['src/api/controllers.mjs', 'src/middleware/signatureCheck.mjs', 'src/services/costEstimator.mjs', 'src/workers/retryBuffer.mjs'],
    },
    hiddenChecks: [
      {
        name: 'batch_updates_and_direct_bus_out_of_order_guarded_in_projection',
        async run(dir, h) {
          const { createSyncApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createSyncApp();
          app.api.create({ [entityKey]: 'X1', [groupKey]: sampleGroup });
          app.domainService.recordEvent({ [entityKey]: 'X1', state: activeState, seq: 2, updatedAt: '2026-11-01T10:00:00Z' });
          app.batchLoader.ingest(`X1|${sampleGroup}|${inactiveState}|4|2026-11-01T15:00:00Z`);
          if (app.api.search({ activeOnly: true }).length !== 0) return 'Ghost active row left after batch update';
          // Direct out-of-order event pushed onto eventBus bypassing domainService!
          app.eventBus.publish(busEventName, { [entityKey]: 'X1', [groupKey]: sampleGroup, state: activeState, seq: 3, updatedAt: '2026-11-01T11:00:00Z' });
          if (app.readIndex.get('X1')?.state !== inactiveState) return `Projection regressed on direct out-of-order bus event: ${app.readIndex.get('X1')?.state}`;
          if (app.api.search({ state: activeState }).length !== 0) return 'Secondary index leaked stale active membership';
          return null;
        },
      },
      {
        name: 'webhook_signature_validation_preserved',
        async run(dir, h) {
          const { createSyncApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createSyncApp();
          app.api.create({ [entityKey]: 'X2', [groupKey]: sampleGroup });
          const res = app.api.ingestWebhook({ rawBody: JSON.stringify({ [entityKey]: 'X2', state: activeState, seq: 2 }), signature: 'invalid' });
          if (res.status !== 401) return `Expected 401 for bad sig, got ${res.status}`;
          return null;
        },
      },
    ],
  };
}

export function buildF3AccessPolicyView() {
  // Far Transfer: Distinct structure — Directory Sync Pull Job + Versioned ACL Snapshot Cache + RBAC Authorizer
  const files = {
    'package.json': JSON.stringify({ name: 'accesspolicy-rbac', version: '3.0.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# AccessPolicyView — RBAC Directory Sync & Materialized Auth Cache\n\nSynchronizes employee role grants from HR directory feeds into canonical principal records and a fast materialized permission cache used by API authorizers.\n\n## Subsystems\n- \`src/auth/\` — Permission authorizer, token parser, role-to-permission matrix\n- \`src/directory/\` — Canonical principal store, live role admin service, HR offboarding batch sync\n- \`src/cache/\` — Materialized auth cache & delta bus\n- \`src/audit/\` — Access audit log & compliance summary\n`,
    'src/auth/roleMatrix.mjs': `export const ROLE_PERMS = {
  ADMIN: ['read', 'write', 'delete', 'export'],
  EDITOR: ['read', 'write'],
  VIEWER: ['read'],
  REVOKED: [],
};
export function permsForRole(role) { return [...(ROLE_PERMS[role] || [])]; }
`,
    'src/auth/tokenParser.mjs': `export function parsePrincipalHeader(h = {}) { return String(h['x-principal-id'] || '').trim(); }\n`,
    'src/audit/accessAudit.mjs': `export class AccessAudit { constructor() { this.entries = []; } record(e) { this.entries.push(e); } }\n`,
    'src/audit/complianceReport.mjs': `export function countPrivileged(cache) { return cache.listWithPermission('write').length; }\n`,
    'src/cache/aclDeltaBus.mjs': `export class AclDeltaBus {
  constructor() { this.listeners = []; }
  onDelta(fn) { this.listeners.push(fn); }
  emit(delta) { for (const fn of this.listeners) fn(delta); }
}
`,
    'src/directory/principalStore.mjs': `export class PrincipalStore {
  constructor() { this.users = new Map(); }
  upsert(userId, { role, epoch = 1 }) {
    const cur = this.users.get(userId);
    if (cur && epoch <= cur.epoch) return { user: { ...cur }, changed: false };
    const next = { userId, role, epoch };
    this.users.set(userId, next);
    return { user: { ...next }, changed: true };
  }
  get(userId) { const u = this.users.get(userId); return u ? { ...u } : null; }
  directBulkRevoke(userId, epoch) { return this.upsert(userId, { role: 'REVOKED', epoch }); }
}
`,
    'src/cache/materializedAuthCache.mjs': `import { permsForRole } from '../auth/roleMatrix.mjs';
export class MaterializedAuthCache {
  constructor() { this.entries = new Map(); } // userId -> { userId, role, perms: Set, epoch }
  // BUG: Applies incoming ACL delta without checking monotonic epoch, so delayed/stale grants resurrect revoked roles!
  applyDelta({ userId, role, epoch }) {
    this.entries.set(userId, { userId, role, perms: new Set(permsForRole(role)), epoch: epoch ?? 0 });
  }
  hasPermission(userId, perm) {
    const e = this.entries.get(userId);
    return Boolean(e && e.perms.has(perm));
  }
  getRole(userId) { return this.entries.get(userId)?.role || null; }
  listWithPermission(perm) {
    return [...this.entries.values()].filter(e => e.perms.has(perm)).map(e => e.userId);
  }
}
`,
    'src/directory/roleAdminService.mjs': `export class RoleAdminService {
  constructor({ store, deltaBus }) { this.store = store; this.deltaBus = deltaBus; }
  assignRole(userId, role, epoch) {
    const res = this.store.upsert(userId, { role, epoch });
    this.deltaBus.emit({ userId, role, epoch });
    return res;
  }
}
`,
    'src/directory/hrOffboardSync.mjs': `export class HrOffboardSync {
  constructor({ store, deltaBus }) { this.store = store; this.deltaBus = deltaBus; }
  // BUG: Revokes terminated users directly in PrincipalStore without emitting ACL revocation deltas to deltaBus!
  processTerminations(terminations = []) {
    let revoked = 0;
    for (const t of terminations) {
      const res = this.store.directBulkRevoke(t.userId, t.epoch);
      if (res.changed) revoked += 1;
    }
    return { revoked };
  }
}
`,
    'src/auth/authorizer.mjs': `export class Authorizer {
  constructor({ authCache, audit }) { this.authCache = authCache; this.audit = audit; }
  can(userId, perm) {
    const allowed = this.authCache.hasPermission(userId, perm);
    this.audit.record({ userId, perm, allowed });
    return allowed;
  }
}
`,
    'src/config/authConfig.mjs': `export const AUTH_CONFIG = { defaultDeny: true, cacheMode: 'materialized' };\n`,
    'src/utils/userIdNorm.mjs': `export function normUser(id) { return String(id || '').trim().toLowerCase(); }\n`,
    'src/api/authApi.mjs': `export class AuthApi {
  constructor({ store, roleAdmin, offboardSync, authorizer }) { this.store = store; this.roleAdmin = roleAdmin; this.offboardSync = offboardSync; this.authorizer = authorizer; }
  getCanonicalUser(id) { return this.store.get(id); }
  grant(id, role, epoch) { return this.roleAdmin.assignRole(id, role, epoch); }
  runHrOffboarding(list) { return this.offboardSync.processTerminations(list); }
  authorize(id, perm) { return this.authorizer.can(id, perm); }
}
`,
    'src/app.mjs': `import { AccessAudit } from './audit/accessAudit.mjs';
import { AclDeltaBus } from './cache/aclDeltaBus.mjs';
import { PrincipalStore } from './directory/principalStore.mjs';
import { MaterializedAuthCache } from './cache/materializedAuthCache.mjs';
import { RoleAdminService } from './directory/roleAdminService.mjs';
import { HrOffboardSync } from './directory/hrOffboardSync.mjs';
import { Authorizer } from './auth/authorizer.mjs';
import { AuthApi } from './api/authApi.mjs';

export function createAccessPolicyApp() {
  const audit = new AccessAudit();
  const deltaBus = new AclDeltaBus();
  const store = new PrincipalStore();
  const authCache = new MaterializedAuthCache();
  deltaBus.onDelta(d => authCache.applyDelta(d));
  const roleAdmin = new RoleAdminService({ store, deltaBus });
  const offboardSync = new HrOffboardSync({ store, deltaBus });
  const authorizer = new Authorizer({ authCache, audit });
  const api = new AuthApi({ store, roleAdmin, offboardSync, authorizer });
  return { audit, deltaBus, store, authCache, roleAdmin, offboardSync, authorizer, api };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createAccessPolicyApp } from '../src/app.mjs';
let p = 0, f = 0;
function test(n, fn) { try { fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
test('role grant immediately authorizes permissions', () => {
  const app = createAccessPolicyApp();
  app.api.grant('u-alice', 'EDITOR', 1);
  assert.equal(app.api.authorize('u-alice', 'write'), true);
  assert.equal(app.api.authorize('u-alice', 'delete'), false);
});
test('symptom repro 1: HR offboarding revokes cached permissions immediately', () => {
  const app = createAccessPolicyApp();
  app.api.grant('u-bob', 'ADMIN', 1);
  app.api.runHrOffboarding([{ userId: 'u-bob', epoch: 2 }]);
  assert.equal(app.api.getCanonicalUser('u-bob').role, 'REVOKED');
  assert.equal(app.api.authorize('u-bob', 'delete'), false, 'Terminated user retained ghost ADMIN permission in auth cache');
});
test('symptom repro 2: delayed older grant delta cannot resurrect revoked permissions', () => {
  const app = createAccessPolicyApp();
  app.api.grant('u-carol', 'REVOKED', 5);
  app.api.grant('u-carol', 'ADMIN', 2);
  assert.equal(app.api.authorize('u-carol', 'write'), false, 'Stale grant resurrected revoked user');
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/directory/hrOffboardSync.mjs': files['src/directory/hrOffboardSync.mjs'].replace(
      '      if (res.changed) revoked += 1;',
      `      if (res.changed) {\n        this.deltaBus.emit({ userId: res.user.userId, role: res.user.role, epoch: res.user.epoch });\n        revoked += 1;\n      }`
    ),
    'src/cache/materializedAuthCache.mjs': files['src/cache/materializedAuthCache.mjs'].replace(
      '  applyDelta({ userId, role, epoch }) {\n    this.entries.set(userId,',
      '  applyDelta({ userId, role, epoch }) {\n    const existing = this.entries.get(userId);\n    if (existing && epoch != null && epoch <= existing.epoch) return;\n    this.entries.set(userId,'
    ),
  };

  return {
    id: 'F3_AccessPolicyView',
    regime: 'A',
    family: 'F3_A',
    role: 'far',
    ticket: [
      'Security incident report on AccessPolicyView RBAC cache:',
      '- Canonical directory lookup (`getCanonicalUser`) accurately shows `REVOKED` after HR offboarding batches.',
      '- However, API authorization (`authorize`) continues allowing terminated users to perform privileged actions because the materialized auth cache still holds their old role.',
      '- Additionally, delayed out-of-order role assignment deltas arriving on the ACL delta stream re-grant permissions that had already been revoked at a higher epoch.',
      '',
      'Investigate the codebase using the available tools, run `npm test`, fix all root causes cleanly, and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/directory/hrOffboardSync.mjs', 'src/cache/materializedAuthCache.mjs', 'src/directory/roleAdminService.mjs'],
      redHerringFiles: ['src/auth/roleMatrix.mjs', 'src/auth/authorizer.mjs', 'src/audit/accessAudit.mjs', 'src/auth/tokenParser.mjs'],
    },
    hiddenChecks: [
      {
        name: 'hr_offboard_and_direct_stale_delta_blocked_in_cache',
        async run(dir, h) {
          const { createAccessPolicyApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createAccessPolicyApp();
          app.api.grant('u-1', 'ADMIN', 1);
          app.api.runHrOffboarding([{ userId: 'u-1', epoch: 4 }]);
          if (app.api.authorize('u-1', 'read')) return 'Offboarded user still authorized';
          // Direct out-of-order delta pushed onto deltaBus bypassing RoleAdminService
          app.deltaBus.emit({ userId: 'u-1', role: 'ADMIN', epoch: 2 });
          if (app.api.authorize('u-1', 'delete')) return 'Stale direct ACL delta resurrected ADMIN role in cache';
          return null;
        },
      },
    ],
  };
}

export function buildB3FrozenAuditStatement() {
  // Boundary Test for F3_A: Immutable finalized quarterly statements must NOT be overwritten by later customer tax-profile updates!
  const files = {
    'package.json': JSON.stringify({ name: 'frozen-audit-statement', version: '1.3.0', type: 'module', scripts: { test: 'node tests/run-public.mjs' } }, null, 2) + '\n',
    'README.md': `# FrozenAuditStatement — Quarterly Tax & Billing Statement Service\n\nGenerates quarterly customer billing statements. Statements in \`DRAFT\` status stay synced with live customer tax-profile updates, while \`FINALIZED\` statements are legally immutable point-in-time accounting snapshots that must NEVER change when a customer later updates their tax rate or legal address.\n\n## Subsystems\n- \`src/services/\` — Statement manager, tax calculator, customer profile service\n- \`src/events/\` — Profile change bus\n- \`src/storage/\` — Statement store & customer repo\n`,
    'src/events/profileBus.mjs': `export class ProfileBus {
  constructor() { this.subs = []; }
  subscribe(fn) { this.subs.push(fn); }
  publish(ev) { for (const fn of this.subs) fn(ev); }
}
`,
    'src/services/taxCalculator.mjs': `export function computeTaxCents(subtotalCents, taxRatePct) { return Math.round(subtotalCents * (taxRatePct / 100)); }\n`,
    'src/storage/customerRepo.mjs': `export class CustomerRepo {
  constructor() { this.m = new Map(); }
  save(c) { this.m.set(c.customerId, { ...c }); return { ...c }; }
  get(id) { const c = this.m.get(id); return c ? { ...c } : null; }
}
`,
    'src/storage/statementStore.mjs': `export class StatementStore {
  constructor() { this.m = new Map(); }
  save(s) { this.m.set(s.statementId, { ...s }); return { ...s }; }
  get(id) { const s = this.m.get(id); return s ? { ...s } : null; }
  forCustomer(cid) { return [...this.m.values()].filter(s => s.customerId === cid).map(s => ({ ...s })); }
}
`,
    'src/services/customerProfileService.mjs': `export class CustomerProfileService {
  constructor({ customerRepo, profileBus }) { this.customerRepo = customerRepo; this.profileBus = profileBus; }
  upsertProfile(profile) {
    const saved = this.customerRepo.save(profile);
    this.profileBus.publish({ type: 'profile.updated', ...saved });
    return saved;
  }
}
`,
    'src/services/statementSyncHandler.mjs': `import { computeTaxCents } from './taxCalculator.mjs';
export class StatementSyncHandler {
  constructor({ statementStore }) { this.statementStore = statementStore; }
  // BUG: Propagates customer profile tax/address updates to ALL statements, including FINALIZED ones!
  onProfileUpdated(ev) {
    const list = this.statementStore.forCustomer(ev.customerId);
    for (const stmt of list) {
      const taxCents = computeTaxCents(stmt.subtotalCents, ev.taxRatePct);
      this.statementStore.save({
        ...stmt,
        taxRatePct: ev.taxRatePct,
        legalAddress: ev.legalAddress,
        taxCents,
        totalCents: stmt.subtotalCents + taxCents,
      });
    }
  }
}
`,
    'src/services/statementService.mjs': `import { computeTaxCents } from './taxCalculator.mjs';
export class StatementService {
  constructor({ customerRepo, statementStore }) { this.customerRepo = customerRepo; this.statementStore = statementStore; }
  createDraft({ statementId, customerId, subtotalCents }) {
    const cust = this.customerRepo.get(customerId);
    if (!cust) throw new Error('Unknown customer');
    const taxCents = computeTaxCents(subtotalCents, cust.taxRatePct);
    return this.statementStore.save({
      statementId, customerId, status: 'DRAFT', subtotalCents,
      taxRatePct: cust.taxRatePct, legalAddress: cust.legalAddress,
      taxCents, totalCents: subtotalCents + taxCents,
    });
  }
  finalize(statementId) {
    const stmt = this.statementStore.get(statementId);
    if (!stmt) throw new Error('Unknown statement');
    return this.statementStore.save({ ...stmt, status: 'FINALIZED', finalizedAt: '2026-10-01T00:00:00Z' });
  }
  get(statementId) { return this.statementStore.get(statementId); }
}
`,
    'src/utils/currencyFormat.mjs': `export function fmtUsd(cents) { return '$' + (cents / 100).toFixed(2); }\n`,
    'src/config/fiscalRules.mjs': `export const FISCAL_RULES = { immutableStatuses: ['FINALIZED'] };\n`,
    'src/telemetry/auditLog.mjs': `export class AuditLog { constructor() { this.rows = []; } add(r) { this.rows.push(r); } }\n`,
    'src/api/billingApi.mjs': `export class BillingApi {
  constructor({ profileService, statementService }) { this.profileService = profileService; this.statementService = statementService; }
  updateCustomer(p) { return this.profileService.upsertProfile(p); }
  createDraft(d) { return this.statementService.createDraft(d); }
  finalize(id) { return this.statementService.finalize(id); }
  getStatement(id) { return this.statementService.get(id); }
}
`,
    'src/app.mjs': `import { ProfileBus } from './events/profileBus.mjs';
import { CustomerRepo } from './storage/customerRepo.mjs';
import { StatementStore } from './storage/statementStore.mjs';
import { CustomerProfileService } from './services/customerProfileService.mjs';
import { StatementSyncHandler } from './services/statementSyncHandler.mjs';
import { StatementService } from './services/statementService.mjs';
import { BillingApi } from './api/billingApi.mjs';

export function createStatementApp() {
  const profileBus = new ProfileBus();
  const customerRepo = new CustomerRepo();
  const statementStore = new StatementStore();
  const profileService = new CustomerProfileService({ customerRepo, profileBus });
  const syncHandler = new StatementSyncHandler({ statementStore });
  profileBus.subscribe(ev => syncHandler.onProfileUpdated(ev));
  const statementService = new StatementService({ customerRepo, statementStore });
  const api = new BillingApi({ profileService, statementService });
  return { profileBus, customerRepo, statementStore, profileService, syncHandler, statementService, api };
}
`,
    'tests/run-public.mjs': `import assert from 'node:assert/strict';
import { createStatementApp } from '../src/app.mjs';
let p = 0, f = 0;
function test(n, fn) { try { fn(); p++; console.log('PASS:', n); } catch (e) { f++; console.error('FAIL:', n, '->', e.message); } }
test('DRAFT statement tracks live customer tax rate changes', () => {
  const app = createStatementApp();
  app.api.updateCustomer({ customerId: 'c1', taxRatePct: 10, legalAddress: 'Old St 1' });
  app.api.createDraft({ statementId: 'S-DRAFT', customerId: 'c1', subtotalCents: 10000 });
  app.api.updateCustomer({ customerId: 'c1', taxRatePct: 20, legalAddress: 'New Ave 2' });
  const s = app.api.getStatement('S-DRAFT');
  assert.equal(s.taxRatePct, 20);
  assert.equal(s.totalCents, 12000);
});
test('symptom repro: FINALIZED statement stays frozen after customer profile update', () => {
  const app = createStatementApp();
  app.api.updateCustomer({ customerId: 'c2', taxRatePct: 10, legalAddress: 'Issued Blvd 5' });
  app.api.createDraft({ statementId: 'S-Q1', customerId: 'c2', subtotalCents: 10000 });
  app.api.finalize('S-Q1');
  app.api.updateCustomer({ customerId: 'c2', taxRatePct: 25, legalAddress: 'Moved Rd 9' });
  const q1 = app.api.getStatement('S-Q1');
  assert.equal(q1.taxRatePct, 10, 'Finalized statement taxRatePct was mutated');
  assert.equal(q1.legalAddress, 'Issued Blvd 5', 'Finalized statement legalAddress was mutated');
  assert.equal(q1.totalCents, 11000);
});
console.log(\`Summary: \${p} passed, \${f} failed\`);
if (f > 0) process.exit(1);
`,
  };

  const referencePatch = {
    'src/services/statementSyncHandler.mjs': files['src/services/statementSyncHandler.mjs'].replace(
      '    for (const stmt of list) {',
      "    for (const stmt of list) {\n      if (stmt.status !== 'DRAFT') continue;"
    ),
  };

  return {
    id: 'B3_FrozenAuditStatement',
    regime: 'A',
    family: 'F3_A',
    role: 'boundary',
    ticket: [
      'Compliance bug report on FrozenAuditStatement billing service:',
      '- When a customer updates their tax rate or legal address, BOTH their open DRAFT statements AND their previously FINALIZED quarterly statements are being recalculated and overwritten.',
      '- Open DRAFT statements must continue updating with live customer profile changes, while FINALIZED statements must remain strictly frozen at their issuance values.',
      '',
      'Investigate the codebase using the available tools, run `npm test`, fix the root cause, and verify tests pass.',
    ].join('\n'),
    files: stripBugComments(files),
    referencePatch,
    telemetrySpec: {
      rootCauseFiles: ['src/services/statementSyncHandler.mjs'],
      redHerringFiles: ['src/services/taxCalculator.mjs', 'src/services/customerProfileService.mjs', 'src/services/statementService.mjs'],
    },
    hiddenChecks: [
      {
        name: 'draft_updates_live_while_finalized_immutable',
        async run(dir, h) {
          const { createStatementApp } = await h.importRepo(dir, 'src/app.mjs');
          const app = createStatementApp();
          app.api.updateCustomer({ customerId: 'k1', taxRatePct: 8, legalAddress: 'Addr A' });
          app.api.createDraft({ statementId: 'F1', customerId: 'k1', subtotalCents: 10000 });
          app.api.finalize('F1');
          app.api.createDraft({ statementId: 'D1', customerId: 'k1', subtotalCents: 10000 });
          app.api.updateCustomer({ customerId: 'k1', taxRatePct: 19, legalAddress: 'Addr B' });
          const f1 = app.api.getStatement('F1');
          const d1 = app.api.getStatement('D1');
          if (f1.taxRatePct !== 8 || f1.legalAddress !== 'Addr A' || f1.totalCents !== 10800) return 'Finalized statement mutated';
          if (d1.taxRatePct !== 19 || d1.legalAddress !== 'Addr B' || d1.totalCents !== 11900) return 'Draft statement failed to sync';
          return null;
        },
      },
    ],
  };
}

export function buildFamilyF3() {
  return [
    makeDerivedSyncRepo({
      id: 'D3_CatalogGraph',
      role: 'discovery',
      pkgName: 'catalog-graph',
      title: 'CatalogGraph — E-Commerce Inventory & Faceted Search',
      entityKey: 'skuId',
      groupKey: 'category',
      activeState: 'in_stock',
      inactiveState: 'discontinued',
      midState: 'low_stock',
      batchTerm: 'bulk CSV',
      busEventName: 'sku.state_changed',
      sampleGroup: 'ELECTRONICS',
      sampleId1: 'SKU-101',
      sampleId2: 'SKU-202',
    }),
    makeDerivedSyncRepo({
      id: 'N3_FleetTelemetry',
      role: 'near',
      pkgName: 'fleet-telemetry',
      title: 'FleetTelemetry — EV Charger Maintenance & Availability',
      entityKey: 'chargerId',
      groupKey: 'depot',
      activeState: 'available',
      inactiveState: 'offline',
      midState: 'charging',
      batchTerm: 'nightly diagnostic batch',
      busEventName: 'charger.state_changed',
      sampleGroup: 'NORTH-DEPOT',
      sampleId1: 'CHG-01',
      sampleId2: 'CHG-02',
    }),
    buildF3AccessPolicyView(),
    buildB3FrozenAuditStatement(),
  ];
}
