import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import {
  InMemorySemanticProvider,
  MemPalaceProvider,
  computeContentHash,
  encodeMarker,
  parseMarker,
} from '../src/provider.js';

const fakeServer = fileURLToPath(new URL('../scripts/fake-mempalace-server.js', import.meta.url));

function setup(t) {
  const s = new Store(':memory:');
  t.after(() => s.close());
  return s;
}

test('TMIDX1 marker encoding/parsing rejects foreign or malformed text', () => {
  const hash = computeContentHash('sample');
  const marker = encodeMarker({ kind: 'claim', id: 'claim/42|a', revision: 3, contentHash: hash });
  const parsed = parseMarker(`${marker}\nsample text`);
  assert.deepEqual(parsed, { kind: 'claim', id: 'claim/42|a', revision: 3, hashPrefix: hash.slice(0, 8) });
  assert.equal(parseMarker('Random user note without marker'), null);
  assert.equal(parseMarker('TMIDX1|badkind|1|1|abcdef01'), null);
  assert.equal(parseMarker('TMIDX1|claim|1|0|abcdef01'), null);
  assert.equal(parseMarker('TMIDX1|claim|1|1|nothex!!'), null);
});

test('MemPalaceProvider round-trips add, update, search, delete, topic changes, and rebuild over real stdio MCP', async t => {
  const s = setup(t);
  const provider = new MemPalaceProvider({
    transport: 'stdio',
    command: process.execPath,
    args: [fakeServer],
    wingPrefix: 'tm_test_iso',
    timeoutMs: 4000,
  });
  t.after(() => provider.close());

  const scope = s.createScope({
    id: 'sc-sqlite',
    slug: 'sqlite',
    description: 'SQLite WAL concurrency behavior',
    aliases: ['embedded sql'],
  });
  const { claim_id } = s.call('commit_experience', {
    key: 'c1',
    claim: {
      kind: 'fact',
      statement: 'SQLite WAL allows concurrent readers while serializing writes.',
      required: ['sqlite'],
    },
    topic_ids: [scope.id],
  });

  // 1. Initial sync flushes both claim and scope
  const flush1 = await s.indexSync.flush(provider);
  assert.equal(flush1.succeeded, 2);
  assert.equal(flush1.failed, 0);
  assert.equal(s.indexSync.status(provider).pending, 0);
  assert.equal(s.indexSync.status(provider).mapped_claims, 1);
  assert.equal(s.indexSync.status(provider).mapped_scopes, 1);

  // 2. Search returns marker-validated hits for both claims and scopes
  const claimSearch = await provider.search('SQLite WAL concurrent writes', { kind: 'claim', limit: 5 });
  assert.equal(claimSearch.degraded, false);
  const validClaims = s.indexSync.validateHits(claimSearch.hits);
  assert.equal(validClaims.valid.length, 1);
  assert.equal(validClaims.valid[0].id, claim_id);
  assert.equal(validClaims.valid[0].revision, 1);

  const scopeSearch = await provider.search('embedded sql concurrency', { kind: 'scope', limit: 5 });
  const validScopes = s.indexSync.validateHits(scopeSearch.hits);
  assert.equal(validScopes.valid.length, 1);
  assert.equal(validScopes.valid[0].id, scope.id);

  // 3. Revise claim -> stale gating rejects old rev BEFORE sync, then sync updates in place
  s.call('propose_revision', {
    key: 'r2',
    claim_id,
    expected_revision: 1,
    reason: 'clarify busy_timeout',
    claim: {
      kind: 'fact',
      statement: 'SQLite WAL serializes writes; set busy_timeout to avoid immediate SQLITE_BUSY.',
      required: ['sqlite'],
    },
    evidence: [{
      episode: s.call('commit_experience', { key: 'e2', episode: { source: 'test/2', text: 'busy_timeout fixed contention' } }).episode,
      polarity: 'pro',
      why: 'observed',
    }],
  });

  // Before flush, remote index still holds rev 1 -> validateHits MUST reject stale rev 1!
  const beforeSync = await provider.search('SQLite WAL concurrent', { kind: 'claim', limit: 5 });
  const gatedStale = s.indexSync.validateHits(beforeSync.hits);
  assert.equal(gatedStale.valid.length, 0);
  assert.ok(gatedStale.rejected.some(r => r.reason === 'stale_revision'));

  // Flush updates remote drawer to rev 2
  const flush2 = await s.indexSync.flush(provider);
  assert.equal(flush2.succeeded, 1);
  const afterSync = await provider.search('SQLite busy_timeout contention', { kind: 'claim', limit: 5 });
  const gatedFresh = s.indexSync.validateHits(afterSync.hits);
  assert.equal(gatedFresh.valid.length, 1);
  assert.equal(gatedFresh.valid[0].revision, 2);

  // 4. Refute claim -> immediately gated out EVEN BEFORE flush, then removed on flush
  s.review(claim_id, 2, 'refuted', 'superseded');
  const beforeDel = await provider.search('SQLite busy_timeout', { kind: 'claim', limit: 5 });
  assert.equal(s.indexSync.validateHits(beforeDel.hits).valid.length, 0);
  await s.indexSync.flush(provider);
  assert.equal(s.indexSync.status(provider).mapped_claims, 0);
  assert.equal((await provider.listEntries('claim')).length, 0);

  // 5. Topic rename updates remote scope; rebuild restores cleanly without touching foreign drawers
  s.renameScope(scope.id, 'sqlite_wal', 'SQLite WAL');
  const reb = await s.indexSync.rebuild(provider);
  assert.equal(reb.succeeded, 1);
  assert.equal(s.indexSync.status(provider).mapped_scopes, 1);
});

test('coalescing, crash recovery between remote write and mapping, two rapid revisions, lease lock, and foreign drawer safety', async t => {
  const s = setup(t);
  const provider = new InMemorySemanticProvider();

  // Seed a foreign non-TrialMem drawer in the same provider space
  provider.injectRaw('claim', 'foreign-drawer-999', 'Personal diary note unrelated to TrialMem');

  const { claim_id } = s.call('commit_experience', {
    key: 'c1',
    claim: { kind: 'fact', statement: 'Version one rule about retries', required: ['net'] },
  });
  // Coalesce rev 1 -> rev 2 before first flush
  const ep = s.call('commit_experience', { key: 'ep', episode: { source: 's', text: 'v2' } }).episode;
  s.call('propose_revision', {
    key: 'r2',
    claim_id,
    expected_revision: 1,
    reason: 'update',
    claim: { kind: 'fact', statement: 'Version two rule about exponential backoff', required: ['net'] },
    evidence: [{ episode: ep, polarity: 'pro', why: 'better' }],
  });

  // Simulate crash: remote already received rev 1 drawer before mapping was written!
  const orphanEntry = { kind: 'claim', id: claim_id, revision: 1, text: 'Version one rule about retries', contentHash: computeContentHash('old') };
  await provider.upsert(orphanEntry);
  assert.equal((await provider.listEntries('claim')).length, 2); // foreign + orphan

  // Flush reconciles orphan in place (no duplicate drawer created!) and writes rev 2
  const res = await s.indexSync.flush(provider);
  assert.equal(res.succeeded, 1);
  const remoteAfter = await provider.listEntries('claim');
  assert.equal(remoteAfter.length, 2); // still foreign + 1 reconciled claim drawer!
  assert.equal(remoteAfter.filter(e => e.marker?.id === claim_id).length, 1);
  assert.equal(remoteAfter.find(e => e.marker?.id === claim_id).marker.revision, 2);

  // Concurrent worker lease guard
  assert.equal(s.indexSync.acquireLease('worker-A', 60000), true);
  const lockedRes = await s.indexSync.flush(provider, { leaseOwner: 'worker-B' });
  assert.equal(lockedRes.skipped_locked, true);
  s.indexSync.releaseLease('worker-A');

  // Two rapid revisions in flight: rev 3 arrives while rev 2 is mid-upsert -> outbox MUST NOT be cleared!
  const origUpsert = provider.upsert.bind(provider);
  let injectedRevision = false;
  provider.upsert = async (entry, existingId) => {
    const out = await origUpsert(entry, existingId);
    if (!injectedRevision) {
      injectedRevision = true;
      s.call('propose_revision', {
        key: 'r4',
        claim_id,
        expected_revision: 3,
        reason: 'concurrent rev4',
        claim: { kind: 'fact', statement: 'Version four latest backoff rule', required: ['net'] },
        evidence: [{ episode: ep, polarity: 'pro', why: 'latest' }],
      });
    }
    return out;
  };
  s.call('propose_revision', {
    key: 'r3',
    claim_id,
    expected_revision: 2,
    reason: 'rev3',
    claim: { kind: 'fact', statement: 'Version three intermediate rule', required: ['net'] },
    evidence: [{ episode: ep, polarity: 'pro', why: 'mid' }],
  });
  await s.indexSync.flush(provider);
  // Outbox still has rev 4 pending!
  assert.equal(s.indexSync.status(provider).pending, 1);
  await s.indexSync.flush(provider);
  assert.equal(s.indexSync.status(provider).pending, 0);
  const mapped = s.db.prepare("SELECT revision FROM index_mapping WHERE kind='claim' AND object_id=?").get(claim_id);
  assert.equal(mapped.revision, 4);

  // Rebuild skips foreign drawer and never deletes it!
  const reb = await s.indexSync.rebuild(provider);
  assert.equal(reb.skipped_foreign, 1);
  assert.ok(provider.entries.has('foreign-drawer-999'));
});

test('provider outage/timeout opens circuit breaker and preserves Lite functionality', async t => {
  const s = setup(t);
  s.call('commit_experience', {
    key: 'c1',
    claim: { kind: 'fact', statement: 'Local SQLite FTS continues working when semantic backend fails.', required: ['local'] },
  });

  const slowProvider = new MemPalaceProvider({
    transport: 'stdio',
    command: process.execPath,
    args: [fakeServer],
    env: { FAKE_MEMPALACE_FAIL_TOOL: 'mempalace_search' },
    timeoutMs: 4000,
    maxFailures: 2,
    cooldownMs: 60000,
  });
  t.after(() => slowProvider.close());

  const r1 = await slowProvider.search('SQLite FTS', { kind: 'claim' });
  assert.equal(r1.degraded, true);
  const r2 = await slowProvider.search('SQLite FTS', { kind: 'claim' });
  assert.equal(r2.degraded, true);
  assert.equal(slowProvider.isCircuitOpen(), true);
  const r3 = await slowProvider.search('SQLite FTS', { kind: 'claim' });
  assert.equal(r3.degraded, true);
  assert.equal(r3.error, 'circuit_open');

  // Lite recall remains completely unaffected!
  const lite = s.call('recall', { query: 'SQLite FTS', present: ['local'], format: 'compact' });
  assert.equal(lite.included.length, 1);
});
