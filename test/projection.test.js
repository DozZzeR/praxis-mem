import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { estimateTokens } from '../src/projection.js';
import { connect } from '../experiments/client.js';

function setup(t, opts = {}) {
  const s = new Store(':memory:', opts);
  t.after(() => s.close());
  return s;
}

test('compact recall preserves conditions, status, advisory uncertainty, exact version ID, and shrinks response vs full', t => {
  const s = setup(t);
  const c1 = s.call('commit_experience', {
    key: 'c1',
    claim: {
      kind: 'fact',
      statement: 'SQLite WAL allows concurrent readers while serializing writes.',
      required: ['sqlite', 'wal'],
      excluded: ['postgres'],
    },
    episode: { source: 'doc/sqlite', text: 'SQLite WAL write serialization' },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Official docs' }],
  });
  s.review(c1.claim_id, 1, 'supported', 'Verified in local tests');

  const c2 = s.call('commit_experience', {
    key: 'c2',
    claim: {
      kind: 'practice',
      statement: 'Reproduce SQLite lost updates with a concurrent test first.',
      required: ['sqlite'],
      excluded: [],
    },
    adopt_practice: false,
  });

  const full = s.call('recall', {
    query: 'SQLite concurrent',
    present: ['sqlite', 'wal'],
    absent: ['postgres'],
    format: 'full',
  });
  const compact = s.call('recall', {
    query: 'SQLite concurrent',
    present: ['sqlite', 'wal'],
    absent: ['postgres'],
    format: 'compact',
    token_budget: 256,
  });

  assert.equal(full.items.length, 2);
  assert.equal(compact.included.length, 2);
  // Supported claim at version 2 has exact version ref and required/excluded conditions
  assert.ok(compact.text.includes(`[${c1.claim_id}:v2]`));
  assert.ok(compact.text.includes('(if: sqlite, wal; not: postgres)'));
  // Trial practice preserves trial marker
  assert.ok(compact.text.includes(`[${c2.claim_id}:v1, trial]`));
  assert.ok(compact.text.includes('(if: sqlite)'));

  // Compact is substantially smaller than full JSON
  const fullChars = JSON.stringify(full).length;
  assert.ok(compact.response_chars < fullChars * 0.5, `Expected compact (${compact.response_chars}) < 50% of full (${fullChars})`);
  assert.ok(compact.token_estimate <= 256);

  // Unknown applicability is explicitly marked advisory, never hidden
  const advisory = s.call('recall', {
    query: 'SQLite concurrent',
    present: ['sqlite'],
    absent: [],
    format: 'compact',
  });
  assert.ok(advisory.text.includes(`[${c1.claim_id}:v2, advisory]`));
});

test('compact recall enforces strict whole-response budget without truncating conditions, and empty recall returns empty text', t => {
  const s = setup(t);
  for (let i = 0; i < 6; i++) {
    s.call('commit_experience', {
      key: `k${i}`,
      claim: {
        kind: 'heuristic',
        statement: `Worker retry strategy number ${i} requires bounded jitter and idempotency checks.`,
        required: [`svc-${i}`, 'retries'],
        excluded: ['fire-and-forget'],
      },
    });
  }

  const tight = s.call('recall', {
    query: 'Worker retry strategy',
    present: ['retries'],
    absent: ['fire-and-forget'],
    format: 'compact',
    limit: 10,
    token_budget: 80,
  });
  assert.ok(tight.token_estimate <= 80);
  assert.ok(tight.included.length >= 1 && tight.included.length < 6);
  assert.ok(tight.omitted_for_budget > 0);
  // Every emitted bullet line must still retain its full condition clause (no mid-line slicing)
  for (const line of tight.text.split('\n').filter(l => l.startsWith('- ['))) {
    assert.ok(line.includes('(if: '), `Expected full condition in line: ${line}`);
    assert.ok(line.includes('not: fire-and-forget)'));
  }

  // Empty recall returns clean empty string (no ritual reflection instructions)
  const empty = s.call('recall', { query: 'completely unrelated xyzzy', format: 'compact' });
  assert.equal(empty.text, '');
  assert.equal(empty.included.length, 0);
  assert.equal(empty.token_estimate, 0);
});

test('recall_batch deduplicates repeated claims across multiple cases into one shared dictionary', t => {
  const s = setup(t);
  const toolbar = s.call('commit_experience', {
    key: 'toolbar',
    claim: { kind: 'heuristic', statement: 'v2 wraps toolbar strictly below 260 px.', required: ['toolbar', 'v2'] },
  });
  const comment = s.call('commit_experience', {
    key: 'comment',
    claim: { kind: 'heuristic', statement: 'v2 clears blank comments with JSON null.', required: ['comment', 'v2'] },
  });

  const cases = [
    { case_id: 'c1', query: 'toolbar', present: ['toolbar', 'v2'] },
    { case_id: 'c2', query: 'toolbar', present: ['toolbar', 'v2'] },
    { case_id: 'c3', query: 'toolbar', present: ['toolbar', 'v2'] },
    { case_id: 'c4', query: 'toolbar', present: ['toolbar', 'v2'] },
    { case_id: 'c5', query: 'comment', present: ['comment', 'v2'] },
    { case_id: 'c6', query: 'comment', present: ['comment', 'v2'] },
    { case_id: 'c7', query: 'comment', present: ['comment', 'v2'] },
    { case_id: 'c8', query: 'comment', present: ['comment', 'v2'] },
  ];

  const batch = s.call('recall_batch', { cases, format: 'compact', token_budget: 512 });
  assert.equal(batch.unique_claims, 2);
  assert.equal(batch.cases.length, 8);
  assert.equal(batch.text.split('v2 wraps toolbar strictly below 260 px.').length - 1, 1);
  assert.equal(batch.text.split('v2 clears blank comments with JSON null.').length - 1, 1);
  assert.ok(batch.text.includes(`- c1: ${toolbar.claim_id}:v1`));
  assert.ok(batch.text.includes(`- c8: ${comment.claim_id}:v1`));
  assert.ok(estimateTokens(batch.text) <= 512);
});

test('opt-in trace sink records recall_id, exclusions, timings, serialized response, and null usage', t => {
  const events = [];
  const s = setup(t, { traceSink: e => events.push(e) });
  s.call('commit_experience', {
    key: 'keep',
    claim: { kind: 'fact', statement: 'Cache invalidation uses version stamps.', required: ['cache'] },
  });
  s.call('commit_experience', {
    key: 'outside',
    claim: { kind: 'fact', statement: 'Cache eviction uses LRU.', required: ['cache'], excluded: ['redis'] },
  });

  s.call('recall', {
    query: 'Cache',
    present: ['cache', 'redis'],
    format: 'compact',
    token_budget: 128,
  });

  assert.equal(events.length, 1);
  const tr = events[0];
  assert.ok(tr.recall_id);
  assert.equal(tr.mode, 'lite');
  assert.equal(tr.format, 'compact');
  assert.equal(tr.usage, null);
  assert.equal(tr.selected.length, 1);
  assert.equal(tr.excluded.length, 1);
  assert.equal(tr.excluded[0].reason, 'outside_applicability');
  assert.equal(tr.token_estimate, estimateTokens(tr.serialized_response));
  assert.equal(typeof tr.timings_ms.total, 'number');
});

test('MCP stdio compact recall emits single plain-text payload without JSON/structuredContent duplication', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trialmem-compact-mcp-'));
  let client;
  t.after(async () => {
    await client?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  client = await connect(join(dir, 'compact.sqlite'));
  const { claim_id } = await client.call('commit_experience', {
    key: 'm1',
    claim: { kind: 'fact', statement: 'Explicit clearing uses JSON null in v2.', required: ['api-v2'] },
    episode: { source: 'spec/v2', text: 'Use JSON null to clear fields' },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'API v2 spec' }],
  });

  const raw = await client.client.callTool({
    name: 'recall',
    arguments: { query: 'clearing JSON null', present: ['api-v2'], format: 'compact', token_budget: 128 },
  });
  assert.equal(raw.isError, undefined);
  assert.equal(raw.structuredContent, undefined);
  assert.equal(raw.content.length, 1);
  const text = raw.content[0].text;
  assert.ok(text.startsWith(`- [${claim_id}:v1, candidate]`));
  assert.ok(!text.trim().startsWith('{'), 'Compact MCP output must be plain text, not JSON-wrapped');

  // Inspect still works with exact claim_id & version from the compact output
  const inspected = await client.call('inspect', { claim_id, version: 1 });
  assert.equal(inspected.evidence.length, 1);
  assert.equal(inspected.statement, 'Explicit clearing uses JSON null in v2.');
});
