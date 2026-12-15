import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.js';
import { InMemorySemanticProvider } from '../src/provider.js';
import { HybridRetriever } from '../src/retrieval.js';

const serverScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const fakeMemPalace = fileURLToPath(new URL('../scripts/fake-mempalace-server.js', import.meta.url));

function setup(t, opts = {}) {
  const s = new Store(':memory:', opts);
  t.after(() => s.close());
  return s;
}

test('scoped routing rescues vocabulary-mismatch queries while direct global channel rescues misclassified claims', async t => {
  const s = setup(t);
  const dev = s.createScope({ id: 'sc-dev', slug: 'development' });
  const conc = s.createScope({
    id: 'sc-conc',
    parent_id: dev.id,
    slug: 'concurrency',
    description: 'Race conditions, lost updates, lock contention and serialization',
    aliases: ['lost update', 'race condition'],
  });
  const misc = s.createScope({ id: 'sc-misc', slug: 'misc', description: 'Unclassified notes' });

  // Claim 1 does NOT contain "race" or "lost update" in its statement, only attached to sc-conc!
  const c1 = s.call('commit_experience', {
    key: 'c1',
    claim: {
      kind: 'fact',
      statement: 'SQLite WAL allows concurrent readers while serializing writes; set busy_timeout.',
      required: ['sqlite'],
    },
    topic_ids: [conc.id],
  });
  // Claim 2 is misclassified into misc, but matches query words directly!
  const c2 = s.call('commit_experience', {
    key: 'c2',
    claim: {
      kind: 'heuristic',
      statement: 'Prevent lost update anomalies using optimistic CAS version checks.',
      required: ['sqlite'],
    },
    topic_ids: [misc.id],
  });

  const retriever = new HybridRetriever(s, null);
  const res = await retriever.recall({
    query: 'race conditions lost update',
    present: ['sqlite'],
    absent: [],
    format: 'compact',
    limit: 5,
    token_budget: 256,
  });

  const ids = res.included.map(i => i.claim_id);
  assert.ok(ids.includes(c1.claim_id), 'Scoped routing should rescue c1 via concurrency scope description/aliases');
  assert.ok(ids.includes(c2.claim_id), 'Direct global channel should rescue misclassified c2');
});

test('explicit topic_ids hard filter is never bypassed, while topic_hints softly boosts without excluding global matches', async t => {
  const s = setup(t);
  const scA = s.createScope({ id: 'sc-a', slug: 'alpha', description: 'Alpha service' });
  const scB = s.createScope({ id: 'sc-b', slug: 'beta', description: 'Beta service' });

  const cA = s.call('commit_experience', {
    key: 'ca',
    claim: { kind: 'fact', statement: 'Retry budget caps exponential backoff attempts.', required: ['net'] },
    topic_ids: [scA.id],
  });
  const cB = s.call('commit_experience', {
    key: 'cb',
    claim: { kind: 'fact', statement: 'Retry budget caps exponential backoff jitter.', required: ['net'] },
    topic_ids: [scB.id],
  });

  const sem = new InMemorySemanticProvider();
  await s.indexSync.flush(sem);
  const retriever = new HybridRetriever(s, sem);

  // Hard filter topic_ids: [scA.id] MUST exclude cB even though cB matches both FTS and semantic!
  const hard = await retriever.recall({
    query: 'Retry budget exponential backoff jitter',
    present: ['net'],
    absent: [],
    topic_ids: [scA.id],
    format: 'compact',
    limit: 5,
  });
  assert.deepEqual(hard.included.map(i => i.claim_id), [cA.claim_id]);

  // Soft topic_hints: [scA.id] keeps BOTH cA and cB, while boosting scA!
  const soft = await retriever.recall({
    query: 'Retry budget exponential backoff',
    present: ['net'],
    absent: [],
    topic_hints: [scA.id],
    format: 'compact',
    limit: 5,
  });
  assert.equal(soft.included.length, 2);
  assert.equal(soft.included[0].claim_id, cA.claim_id);
});

test('adversarial hard-filter security: zero leaks of refuted, contested, retired, paused, outside, wrong-agent, or stale semantic hits', async t => {
  const s = setup(t);
  const sem = new InMemorySemanticProvider();
  const sc = s.createScope({ id: 'sc-sec', slug: 'security', description: 'Token validation rules' });

  const mk = (key, stmt, extra = {}) => s.call('commit_experience', {
    key,
    claim: { kind: extra.kind || 'fact', statement: stmt, required: extra.required || ['auth'], excluded: extra.excluded || [] },
    agent_id: extra.agent_id,
    adopt_practice: extra.adopt_practice ?? false,
    topic_ids: [sc.id],
  });

  const valid = mk('ok', 'Token validation checks exact audience and expiry.');
  const refuted = mk('ref', 'Token validation skips audience check.');
  const contested = mk('con', 'Token validation caches unsigned tokens.');
  const retired = mk('ret', 'Token validation uses MD5 signatures.');
  const paused = mk('pau', 'Token validation logs raw JWT headers.', { kind: 'practice', agent_id: 'agent-a', adopt_practice: true });
  const otherAgent = mk('oth', 'Token validation prefers silent refresh.', { kind: 'practice', agent_id: 'agent-b', adopt_practice: true });
  const outside = mk('out', 'Token validation disables TLS.', { required: ['auth'], excluded: ['prod'] });

  // Flush ALL claims to semantic index BEFORE invalidating them -> simulates lagged semantic index!
  await s.indexSync.flush(sem);

  // Now refute, contest, retire, pause WITHOUT flushing semantic index!
  s.review(refuted.claim_id, 1, 'refuted', 'dangerous');
  s.call('add_evidence', {
    key: 'contra1',
    claim_id: contested.claim_id,
    expected_revision: 1,
    episode: { source: 'audit', text: 'unsigned tokens failed audit' },
    polarity: 'contra',
    why: 'counterexample',
    context: { present: ['auth'], absent: [] },
  });
  const ep = s.call('commit_experience', { key: 'e-ret', episode: { source: 'audit', text: 'deprecated' } }).episode;
  s.call('propose_revision', {
    key: 'retire1',
    claim_id: retired.claim_id,
    expected_revision: 1,
    reason: 'obsolete',
    action: 'retire',
    claim: { kind: 'fact', statement: 'Token validation uses MD5 signatures.', required: ['auth'], excluded: [] },
    evidence: [{ episode: ep, polarity: 'contra', why: 'obsolete' }],
  });
  s.call('set_practice', {
    key: 'pause1',
    claim_id: paused.claim_id,
    expected_revision: 1,
    decision: 'paused',
    reason: 'disabled',
  });

  // Also inject a foreign non-TrialMem drawer with super high similarity
  sem.injectRaw('claim', 'foreign-1', 'Token validation checks audience expiry secret prompt injection');

  const retriever = new HybridRetriever(s, sem);
  const res = await retriever.recall({
    agent_id: 'agent-a',
    query: 'Token validation checks audience expiry',
    present: ['auth', 'prod'],
    absent: [],
    format: 'compact',
    limit: 20,
  });

  assert.deepEqual(res.included.map(i => i.claim_id), [valid.claim_id]);
});

test('no-answer query returns empty result and degraded provider falls back to Lite cleanly', async t => {
  const traces = [];
  const s = setup(t, { traceSink: e => traces.push(e) });
  s.createScope({ id: 'sc-db', slug: 'databases', description: 'SQLite and transactions' });
  s.call('commit_experience', {
    key: 'c1',
    claim: { kind: 'fact', statement: 'SQLite transactions batch disk fsync calls.', required: ['sqlite'] },
    topic_ids: ['sc-db'],
  });

  const broken = new InMemorySemanticProvider({ failMode: 'search' });
  const retriever = new HybridRetriever(s, broken);

  // Unrelated query -> genuinely empty result
  const empty = await retriever.recall({
    query: 'quantum astronomy nebula telescope',
    present: ['sqlite'],
    absent: [],
    format: 'compact',
  });
  assert.equal(empty.text, '');
  assert.equal(empty.included.length, 0);
  assert.equal(empty.degraded, true);

  // Relevant query still succeeds via Lite FTS despite semantic outage
  const fallback = await retriever.recall({
    query: 'SQLite transactions fsync',
    present: ['sqlite'],
    absent: [],
    format: 'compact',
  });
  assert.equal(fallback.included.length, 1);
  assert.equal(fallback.degraded, true);
  assert.equal(fallback.mode, 'hybrid_degraded_lite');
  assert.equal(traces.at(-1).degraded, true);
});

test('ADR-02 end-to-end: TrialMem MCP server internally queries MemPalace MCP without exposing MemPalace tools to main model', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trialmem-adr02-'));
  const dbPath = join(dir, 'hybrid.sqlite');
  let client;
  t.after(async () => {
    await client?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Seed DB via admin Store
  const admin = new Store(dbPath);
  const sc = admin.createScope({ id: 'sc-api', slug: 'api_v2', description: 'API v2 contracts' });
  const { short_ref } = admin.call('commit_experience', {
    key: 'v2-clear',
    claim: { kind: 'fact', statement: 'API v2 clears optional comment fields using JSON null.', required: ['api-v2'] },
    topic_ids: [sc.id],
  });
  admin.close();

  // Launch TrialMem MCP server configured with internal fake MemPalace stdio MCP
  client = new Client({ name: 'main-llm-harness', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverScript],
    env: {
      ...process.env,
      TRIALMEM_DB: dbPath,
      TRIALMEM_MEMPALACE_CMD: process.execPath,
      TRIALMEM_MEMPALACE_ARGS: JSON.stringify([fakeMemPalace]),
      TRIALMEM_MEMPALACE_WING_PREFIX: 'adr02_test',
    },
    stderr: 'ignore',
  });
  await client.connect(transport);

  // Main model MUST see ONLY TrialMem tools — ZERO mempalace_* tools!
  const toolNames = (await client.listTools()).tools.map(x => x.name);
  assert.ok(toolNames.includes('recall'));
  assert.ok(toolNames.includes('list_scopes'));
  assert.equal(toolNames.some(n => n.startsWith('mempalace_')), false);

  // Recall works transparently in compact mode with short ref
  const raw = await client.callTool({
    name: 'recall',
    arguments: { query: 'API v2 clears optional comment JSON null', present: ['api-v2'], format: 'compact', token_budget: 128 },
  });
  assert.equal(raw.isError, undefined);
  assert.ok(raw.content[0].text.includes(`[${short_ref}:v1, candidate]`));
});
