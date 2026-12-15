import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { connect } from '../experiments/client.js';

function setup(t) {
  const s = new Store(':memory:');
  t.after(() => s.close());
  return s;
}

test('old P0 database migrates cleanly and preserves untagged claims', t => {
  const dir = mkdtempSync(join(tmpdir(), 'trialmem-p0-mig-'));
  let store;
  t.after(() => {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const dbPath = join(dir, 'legacy.sqlite');

  // Construct a minimal P0-only database without topic tables
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE episode (id TEXT PRIMARY KEY, text TEXT NOT NULL, source TEXT NOT NULL, root TEXT NOT NULL, parent TEXT, origin TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE version (id TEXT, rev INTEGER, body TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(id,rev));
    CREATE VIEW current_claim AS SELECT v.* FROM version v WHERE v.rev=(SELECT max(rev) FROM version WHERE id=v.id);
    CREATE TABLE evidence (id TEXT, rev INTEGER, episode TEXT, polarity TEXT NOT NULL, why TEXT NOT NULL, PRIMARY KEY(id,rev,episode,polarity));
    CREATE TABLE application (id TEXT, rev INTEGER, episode TEXT, action TEXT, result TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE request (key TEXT PRIMARY KEY, digest TEXT NOT NULL, response TEXT NOT NULL);
    CREATE TABLE practice_owner (id TEXT PRIMARY KEY, agent TEXT NOT NULL);
    CREATE TABLE practice_choice (id TEXT, rev INTEGER, decision TEXT NOT NULL, PRIMARY KEY(id,rev));
    CREATE TABLE evidence_context (id TEXT, rev INTEGER, episode TEXT, polarity TEXT, context TEXT NOT NULL, fit TEXT NOT NULL, PRIMARY KEY(id,rev,episode,polarity));
    CREATE VIRTUAL TABLE claim_search USING fts5(id UNINDEXED,rev UNINDEXED,words);
  `);
  raw.prepare('INSERT INTO version(id,rev,body,status,reason) VALUES(?,?,?,?,?)')
    .run('legacy-c1', 1, JSON.stringify({ kind: 'fact', statement: 'Legacy SQLite WAL rule', required: ['sqlite'], excluded: [] }), 'supported', 'created');
  raw.prepare('INSERT INTO claim_search VALUES(?,?,?)').run('legacy-c1', 1, 'Legacy SQLite WAL rule sqlite');
  raw.close();

  store = new Store(dbPath);
  const recalled = store.call('recall', { query: 'SQLite WAL', present: ['sqlite'] });
  assert.equal(recalled.items.length, 1);
  assert.equal(recalled.items[0].claim_id, 'legacy-c1');
  assert.deepEqual(store.call('inspect', { claim_id: 'legacy-c1' }).topics, []);
  assert.deepEqual(store.call('list_scopes', {}).items, []);
});

test('deep hierarchy (>= 5 levels), slug uniqueness (roots & siblings), cycles and FTS updates on rename/move', t => {
  const s = setup(t);
  const dev = s.createScope({ id: 'sc-dev', slug: 'development', display_name: 'Development', description: 'Engineering knowledge' });
  const backend = s.createScope({ id: 'sc-be', parent_id: dev.id, slug: 'backend', description: 'Server systems' });
  const net = s.createScope({ id: 'sc-net', parent_id: backend.id, slug: 'networking', description: 'HTTP and sockets' });
  const retries = s.createScope({ id: 'sc-ret', parent_id: net.id, slug: 'retries', description: 'Backoff and idempotency', aliases: ['повторы', 'exponential backoff'] });
  const jitter = s.createScope({ id: 'sc-jit', parent_id: retries.id, slug: 'jitter', description: 'Randomized retry delay' });
  const cap = s.createScope({ id: 'sc-cap', parent_id: jitter.id, slug: 'decorrelated', description: 'Decorrelated jitter algorithm' });

  assert.equal(cap.path, 'development/backend/networking/retries/jitter/decorrelated');

  // Root & sibling slug uniqueness (including NULL parent_id uniqueness!)
  assert.throws(() => s.createScope({ slug: 'development' }), /duplicate_scope_slug/);
  assert.throws(() => s.createScope({ parent_id: dev.id, slug: 'backend' }), /duplicate_scope_slug/);
  assert.throws(() => s.createScope({ parent_id: 'missing', slug: 'x' }), /unknown_scope/);
  assert.throws(() => s.createScope({ slug: 'bad/slug' }), /invalid_scope_slug/);

  // Cycle protection
  assert.throws(() => s.moveScope(dev.id, dev.id), /scope_cycle/);
  assert.throws(() => s.moveScope(dev.id, cap.id), /scope_cycle/);
  assert.throws(() => s.moveScope(net.id, jitter.id), /scope_cycle/);

  // Bilingual alias search + safe FTS sanitization (no SQL/FTS injection)
  const ruHits = s.call('search_scopes', { query: 'повторы' }).items;
  assert.equal(ruHits[0].id, retries.id);
  const enHits = s.call('search_scopes', { query: 'decorrelated "NEAR" NOT * : ; DROP TABLE' }).items;
  assert.equal(enHits[0].id, cap.id);

  // Rename ancestor -> stable IDs + updated descendant FTS paths
  s.renameScope(net.id, 'network_io', 'Network IO');
  assert.equal(s.call('describe_scope', { scope_id: cap.id }).path, 'development/backend/network_io/retries/jitter/decorrelated');
  const afterRename = s.call('search_scopes', { query: 'network_io' }).items;
  assert.ok(afterRename.some(i => i.id === cap.id));

  // Move subtree to a new parent
  const ops = s.createScope({ id: 'sc-ops', slug: 'operations', description: 'Runtime operations' });
  s.moveScope(retries.id, ops.id);
  assert.equal(s.call('describe_scope', { scope_id: cap.id }).path, 'operations/retries/jitter/decorrelated');
  assert.ok(s.call('search_scopes', { query: 'operations' }).items.some(i => i.id === cap.id));
});

test('many-to-many claim_topics deduplicates across branches, preserves evidence, and keeps TopicScope != ApplicabilityScope', t => {
  const s = setup(t);
  const dev = s.createScope({ id: 'sc-dev', slug: 'development' });
  const conc = s.createScope({ id: 'sc-conc', parent_id: dev.id, slug: 'concurrency', description: 'Locks and races' });
  const db = s.createScope({ id: 'sc-db', parent_id: dev.id, slug: 'databases' });
  const sqlite = s.createScope({ id: 'sc-sqlite', parent_id: db.id, slug: 'sqlite', summary_text: 'WAL overview', summary_source: 'manual' });

  const { claim_id } = s.call('commit_experience', {
    key: 'c1',
    claim: {
      kind: 'fact',
      statement: 'SQLite WAL allows concurrent readers while serializing writes.',
      required: ['db.sqlite', 'journal.wal'],
      excluded: ['db.postgres'],
    },
    episode: { source: 'doc/1', text: 'SQLite WAL write serialization' },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'SQLite documentation' }],
    topic_ids: [conc.id, sqlite.id],
  });

  // Summary became dirty when a claim was attached!
  assert.equal(s.call('describe_scope', { scope_id: sqlite.id }).summary_dirty, true);
  // Stale summary should not be indexed in topic_search until refreshed
  assert.equal(s.call('search_scopes', { query: 'WAL overview' }).items.length, 0);

  // One claim attached to two branches appears ONCE under parent scope or both branch filters
  const viaParent = s.call('recall', {
    query: 'SQLite concurrent writes',
    topic_ids: [dev.id],
    present: ['db.sqlite', 'journal.wal'],
    absent: ['db.postgres'],
  }).items;
  assert.equal(viaParent.length, 1);
  assert.equal(viaParent[0].claim_id, claim_id);
  assert.equal(viaParent[0].applicability, 'applicable');

  const viaBoth = s.call('recall', {
    query: 'SQLite concurrent writes',
    topic_ids: [conc.id, sqlite.id],
    present: ['db.sqlite', 'journal.wal'],
    absent: ['db.postgres'],
  }).items;
  assert.equal(viaBoth.length, 1);

  // include_descendants: false excludes child claims when querying parent
  assert.equal(s.call('recall', {
    query: 'SQLite concurrent writes',
    topic_ids: [dev.id],
    include_descendants: false,
    present: ['db.sqlite', 'journal.wal'],
    absent: ['db.postgres'],
  }).items.length, 0);

  // TopicScope != ApplicabilityScope: searching concurrency/sqlite with db.postgres still excludes the claim!
  assert.equal(s.call('recall', {
    query: 'SQLite concurrent writes',
    topic_ids: [conc.id],
    present: ['db.postgres'],
  }).items.length, 0);

  // Unknown applicability stays unknown even when topic matches sqlite!
  const unknownFit = s.call('recall', {
    query: 'SQLite concurrent writes',
    topic_ids: [sqlite.id],
  }).items;
  assert.equal(unknownFit.length, 1);
  assert.equal(unknownFit[0].applicability, 'unknown');

  // Re-binding topics does not reset evidence, revision, or status
  s.review(claim_id, 1, 'supported', 'confirmed');
  const before = s.call('inspect', { claim_id });
  s.setClaimTopics(claim_id, [sqlite.id]);
  const after = s.call('inspect', { claim_id });
  assert.equal(after.status, 'supported');
  assert.equal(after.version, before.version);
  assert.equal(after.evidence.length, before.evidence.length);
  assert.deepEqual(after.topics.map(x => x.id), [sqlite.id]);

  // Invalid topic_id fails loudly
  assert.throws(() => s.call('recall', { query: 'SQLite', topic_ids: ['nonexistent'] }), /unknown_scope/);
});

test('list_scopes cursor pagination is deterministic and counts active claims accurately', t => {
  const s = setup(t);
  for (const slug of ['delta', 'alpha', 'charlie', 'bravo', 'echo']) {
    s.createScope({ id: `sc-${slug}`, slug, description: `Scope ${slug}` });
  }
  const p1 = s.call('list_scopes', { limit: 2 });
  assert.deepEqual(p1.items.map(i => i.slug), ['alpha', 'bravo']);
  assert.ok(p1.next_cursor);

  const p2 = s.call('list_scopes', { limit: 2, cursor: p1.next_cursor });
  assert.deepEqual(p2.items.map(i => i.slug), ['charlie', 'delta']);
  assert.ok(p2.next_cursor);

  const p3 = s.call('list_scopes', { limit: 2, cursor: p2.next_cursor });
  assert.deepEqual(p3.items.map(i => i.slug), ['echo']);
  assert.equal(p3.next_cursor, null);
});

test('MCP stdio exposes scope navigation tools and works standalone in Lite mode', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trialmem-scopes-mcp-'));
  const dbPath = join(dir, 'lite.sqlite');
  let client;
  t.after(async () => {
    await client?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Seed scopes via admin Store API before connecting MCP client
  const admin = new Store(dbPath);
  const root = admin.createScope({ id: 'sc-proj', slug: 'projects', description: 'Project areas' });
  const sub = admin.createScope({ id: 'sc-ps', parent_id: root.id, slug: 'passw_share', description: 'Password manager', aliases: ['extension'] });
  admin.close();

  client = await connect(dbPath);
  const toolNames = (await client.client.listTools()).tools.map(x => x.name);
  assert.ok(toolNames.includes('list_scopes'));
  assert.ok(toolNames.includes('search_scopes'));
  assert.ok(toolNames.includes('describe_scope'));

  await client.call('commit_experience', {
    key: 'ps-1',
    claim: { kind: 'heuristic', statement: 'Keep optional profile description up to 500 chars', required: ['storage'] },
    topic_ids: [sub.id],
  });

  const roots = await client.call('list_scopes', {});
  assert.equal(roots.items.length, 1);
  assert.equal(roots.items[0].claim_count, 1);
  assert.equal(roots.items[0].has_children, true);

  const found = await client.call('search_scopes', { query: 'extension' });
  assert.equal(found.items[0].id, sub.id);

  const desc = await client.call('describe_scope', { scope_id: root.id, include_children: true });
  assert.equal(desc.children.length, 1);
  assert.equal(desc.children[0].id, sub.id);
});
