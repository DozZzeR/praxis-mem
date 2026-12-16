import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';

const serverScript = fileURLToPath(new URL('../src/server.js', import.meta.url));

function setup(t) {
  const s = new Store(':memory:');
  t.after(() => s.close());
  return s;
}

test('recall allows omitted or empty query ONLY with non-empty valid topic_ids; rejects topic_hints alone or empty input', async t => {
  const s = setup(t);
  const scA = s.createScope({ id: 'sc-a', slug: 'alpha', description: 'Alpha area' });
  const scB = s.createScope({ id: 'sc-b', slug: 'beta', description: 'Beta area' });

  const cSup = s.call('commit_experience', {
    key: 'c1',
    claim: { kind: 'fact', statement: 'Alpha supported rule', required: ['alpha'], excluded: ['blocked'] },
    topic_ids: [scA.id],
  });
  s.review(cSup.claim_id, 1, 'supported', 'confirmed');

  const cCand = s.call('commit_experience', {
    key: 'c2',
    claim: { kind: 'fact', statement: 'Alpha candidate rule', required: ['alpha'] },
    topic_ids: [scA.id],
  });
  const cUnknown = s.call('commit_experience', {
    key: 'c3',
    claim: { kind: 'fact', statement: 'Alpha v2-only rule', required: ['alpha', 'v2'] },
    topic_ids: [scA.id],
  });
  const cRefuted = s.call('commit_experience', {
    key: 'c4',
    claim: { kind: 'fact', statement: 'Alpha refuted rule', required: ['alpha'] },
    topic_ids: [scA.id],
  });
  s.review(cRefuted.claim_id, 1, 'refuted', 'wrong');
  const cOutside = s.call('commit_experience', {
    key: 'c5',
    claim: { kind: 'fact', statement: 'Alpha excluded rule', required: ['alpha'], excluded: ['prod'] },
    topic_ids: [scA.id],
  });
  // Unrelated branch B must NEVER leak into query-less browse of A
  s.call('commit_experience', {
    key: 'c6',
    claim: { kind: 'fact', statement: 'Beta secret rule', required: ['alpha'] },
    topic_ids: [scB.id],
  });

  // Reject empty input, whitespace-only query without topic_ids, and topic_hints alone
  assert.throws(() => s.call('recall', {}), /Provide a non-empty query or non-empty topic_ids/);
  assert.throws(() => s.call('recall', { query: '   ' }), /Provide a non-empty query or non-empty topic_ids/);
  assert.throws(() => s.call('recall', { topic_hints: [scA.id] }), /Provide a non-empty query or non-empty topic_ids/);
  assert.throws(() => s.call('recall', { topic_ids: ['sc-nonexistent'] }), /unknown_scope/);

  // Query-less scoped browse in Lite Store: applicable supported -> applicable candidate -> unknown advisory; refuted/outside/branch B excluded
  const lite = s.call('recall', {
    topic_ids: [scA.id],
    present: ['alpha', 'prod'],
    absent: ['blocked'],
    format: 'compact',
    limit: 10,
  });
  assert.deepEqual(lite.included.map(i => i.claim_id), [cSup.claim_id, cCand.claim_id, cUnknown.claim_id]);
  assert.ok(lite.text.includes(`[${cUnknown.short_ref}:v1, candidate, advisory]`));
  assert.ok(!lite.text.includes('Beta secret'));
  assert.ok(!lite.text.includes('refuted'));
  assert.ok(!lite.text.includes('excluded'));

  // Deterministic pagination via offset + limit
  const page1 = s.call('recall', { topic_ids: [scA.id], present: ['alpha', 'prod'], absent: ['blocked'], limit: 2, offset: 0 });
  const page2 = s.call('recall', { topic_ids: [scA.id], present: ['alpha', 'prod'], absent: ['blocked'], limit: 2, offset: 2 });
  assert.deepEqual(page1.items.map(i => i.claim_id), [cSup.claim_id, cCand.claim_id]);
  assert.deepEqual(page2.items.map(i => i.claim_id), [cUnknown.claim_id]);

  // Same behavior in HybridRetriever (scoped_browse mode, never expands via global fallback)
  const retriever = new HybridRetriever(s, null);
  const hybrid = await retriever.recall({
    topic_ids: [scA.id],
    present: ['alpha', 'prod'],
    absent: ['blocked'],
    format: 'compact',
    limit: 10,
  });
  assert.equal(hybrid.mode, 'scoped_browse');
  assert.deepEqual(hybrid.included.map(i => i.claim_id), [cSup.claim_id, cCand.claim_id, cUnknown.claim_id]);
});

test('short ref inspect preserves exact historical revision snapshot and MCP audit log records tool calls', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trialmem-p180-'));
  const dbPath = join(dir, 'audit.sqlite');
  const logPath = join(dir, 'mcp-audit.jsonl');
  let client;
  t.after(async () => {
    await client?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const admin = new Store(dbPath);
  const sc = admin.createScope({ id: 'sc-ops', slug: 'ops', description: 'Operations runbooks' });
  const created = admin.call('commit_experience', {
    key: 'ops-1',
    claim: { kind: 'fact', statement: 'Original v1 runbook rule', required: ['ops'] },
    episode: { source: 'ep/1', text: 'v1 text' },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'initial' }],
    topic_ids: [sc.id],
  });
  const ep2 = admin.call('commit_experience', { key: 'ops-ep2', episode: { source: 'ep/2', text: 'v2 text' } }).episode;
  admin.call('propose_revision', {
    key: 'ops-rev2',
    claim_id: created.short_ref,
    expected_revision: 1,
    reason: 'updated rule',
    claim: { kind: 'fact', statement: 'Updated v2 runbook rule', required: ['ops'], excluded: [] },
    evidence: [{ episode: ep2, polarity: 'pro', why: 'updated' }],
  });
  admin.close();

  client = new Client({ name: 'p180-test', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverScript],
    env: {
      ...process.env,
      TRIALMEM_DB: dbPath,
      TRIALMEM_MCP_LOG_FILE: logPath,
      TRIALMEM_SESSION_ID: 'sess-p180',
    },
    stderr: 'ignore',
  });
  await client.connect(transport);

  // Query-less recall over real MCP
  const browse = await client.callTool({
    name: 'recall',
    arguments: { topic_ids: [sc.id], present: ['ops'], format: 'compact', token_budget: 256 },
  });
  assert.equal(browse.isError, undefined);
  assert.ok(browse.content[0].text.includes(`[${created.short_ref}:v2, candidate] Updated v2 runbook rule`));

  // Historical snapshot via short ref MUST return v1, NOT silently substitute v2!
  const snapV1 = JSON.parse((await client.callTool({
    name: 'inspect',
    arguments: { claim_id: created.short_ref, version: 1 },
  })).content[0].text);
  assert.equal(snapV1.version, 1);
  assert.equal(snapV1.current, false);
  assert.equal(snapV1.statement, 'Original v1 runbook rule');

  // Verify independent server-side MCP audit log recorded both calls with session_id
  const lines = readFileSync(logPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].session_id, 'sess-p180');
  assert.equal(lines[0].tool, 'recall');
  assert.equal(lines[0].isError, false);
  assert.equal(lines[1].tool, 'inspect');
});
