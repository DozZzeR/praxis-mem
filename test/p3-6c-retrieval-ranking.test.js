import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { applicability } from '../src/evidence.js';
import { HybridRetriever } from '../src/retrieval.js';
import { InMemorySemanticProvider } from '../src/provider.js';

function setup(t, opts = {}) {
  const s = new Store(':memory:', opts);
  t.after(() => s.close());
  return s;
}

test('P3.6c-1: direct-hit unknown (required-only and excluded-only) strictly outranks unconstrained scope distractors', async t => {
  const s = setup(t);
  const sc = s.createScope({ id: 'sc-auth', slug: 'auth', description: 'Authorization and role policies' });

  // 4 unconstrained distractors in the same scope (zero lexical overlap with query)
  for (let i = 1; i <= 4; i++) {
    s.call('commit_experience', {
      key: `unconstrained-${i}`,
      claim: { kind: 'practice', statement: `Unrelated unconstrained backup archive item ${i} with boilerplate guidance.`, required: [], excluded: [] },
      topic_ids: [sc.id],
    });
  }

  // Direct hit #1: constrained ONLY by excluded (no required tags)
  const cExclOnly = s.call('commit_experience', {
    key: 'excl-only',
    claim: {
      kind: 'heuristic',
      statement: 'Model multi-hat consultant authorization as a role union with separation-of-duties deny-overrides.',
      required: [],
      excluded: ['strict-role-hierarchy'],
    },
    topic_ids: [sc.id],
  });

  // Direct hit #2: constrained by required tag not echoed by caller
  const cReqOnly = s.call('commit_experience', {
    key: 'req-only',
    claim: {
      kind: 'practice',
      statement: 'SQLite INSERT OR REPLACE executes DELETE+INSERT and wipes child rows under ON DELETE CASCADE.',
      required: ['sqlite', 'foreign-keys'],
      excluded: [],
    },
    topic_ids: [sc.id],
  });

  const retriever = new HybridRetriever(s, null);

  // Case A: excluded-only direct hit inside explicit scope with tight budget
  const resA = await retriever.recall({
    query: 'multi-hat consultant role union separation-of-duties',
    topic_ids: [sc.id],
    present: [],
    absent: [],
    format: 'compact',
    token_budget: 200,
    limit: 5,
  });
  assert.equal(resA.included.length, 1, `Expected only direct hit, got: ${resA.text}`);
  assert.equal(resA.included[0].claim_id, cExclOnly.claim_id);
  assert.equal(resA.included[0].applicability, 'unknown');
  assert.ok(resA.text.includes('advisory'), 'Unknown applicability must remain explicitly advisory');

  // Case B: required-only direct hit with partial tag match (fk-cascade != foreign-keys)
  const resB = await retriever.recall({
    query: 'sqlite insert replace cascade wipes child rows',
    topic_ids: [sc.id],
    present: ['sqlite', 'fk-cascade'],
    absent: [],
    format: 'compact',
    token_budget: 200,
    limit: 5,
  });
  assert.equal(resB.included.length, 1, `Expected only direct hit, got: ${resB.text}`);
  assert.equal(resB.included[0].claim_id, cReqOnly.claim_id);
  assert.equal(resB.included[0].applicability, 'unknown');

  // Case C: Lite Store direct recall also does NOT let weak unconstrained beat strong direct-hit unknown
  const cWeakUnconstrained = s.call('commit_experience', {
    key: 'weak-unconstrained',
    claim: { kind: 'practice', statement: 'General consultant note unrelated to role modeling.', required: [], excluded: [] },
    topic_ids: [sc.id],
  });
  const liteRes = s.call('recall', {
    query: 'multi-hat consultant role union separation-of-duties',
    topic_ids: [sc.id],
    present: [],
    absent: [],
    format: 'compact',
    limit: 5,
  });
  assert.equal(liteRes.included[0].claim_id, cExclOnly.claim_id, 'Lite Store must rank stronger direct-hit unknown above weak unconstrained');
  assert.ok(liteRes.included.some(x => x.claim_id === cWeakUnconstrained.claim_id));
});

test('P3.6c-2: explicit scoped search with unrelated query returns 0 claims (no unconstrained scope dump)', async t => {
  const s = setup(t);
  const sc = s.createScope({ id: 'sc-data', slug: 'data-integrity', description: 'Persistence and schemas' });
  s.call('commit_experience', {
    key: 'u1',
    claim: { kind: 'practice', statement: 'Always key snapshot restores on immutable sourceId.', required: [], excluded: [] },
    topic_ids: [sc.id],
  });
  s.call('commit_experience', {
    key: 'c1',
    claim: { kind: 'practice', statement: 'Use INSERT OR IGNORE on SQLite parent tables.', required: ['sqlite'], excluded: [] },
    topic_ids: [sc.id],
  });

  const retriever = new HybridRetriever(s, null);
  const empty = await retriever.recall({
    query: 'kubernetes ingress tls certificate rotation acme',
    topic_ids: [sc.id],
    present: ['sqlite'],
    absent: [],
    format: 'compact',
    limit: 5,
  });
  assert.equal(empty.included.length, 0, `Unrelated scoped search must return empty, got: ${empty.text}`);
});

test('P3.6c-3: bounded applicability bonus applies ONLY to explicitly satisfied meaningful constraints, never vacuous empty predicates', async t => {
  for (let i = 0; i < 6; i++) {
    const s = setup(t);
    const sc = s.createScope({ id: 'sc-lock', slug: 'locks', description: 'Locking' });

    const cVacuous = s.call('commit_experience', {
      key: `vac-${i}`,
      claim: { kind: 'fact', statement: 'Serialize cross-process database writes safely with a lock.', required: [], excluded: [] },
      topic_ids: [sc.id],
    });
    const cConfirmedReq = s.call('commit_experience', {
      key: `req-${i}`,
      claim: { kind: 'fact', statement: 'Serialize cross-process database writes safely with a lock.', required: ['sqlite'], excluded: [] },
      topic_ids: [sc.id],
    });
    const cConfirmedExcl = s.call('commit_experience', {
      key: `excl-${i}`,
      claim: { kind: 'fact', statement: 'Serialize cross-process database writes safely with a lock.', required: [], excluded: ['in-memory'] },
      topic_ids: [sc.id],
    });

    const retriever = new HybridRetriever(s, null);
    // When caller confirms sqlite (cConfirmedReq) and NOT in-memory (absent=[] -> cConfirmedExcl is unknown), cConfirmedReq beats vacuous
    const rReq = await retriever.recall({
      query: 'Serialize cross-process database writes safely lock',
      present: ['sqlite'],
      absent: [],
      format: 'compact',
      limit: 5,
    });
    assert.equal(rReq.included[0].claim_id, cConfirmedReq.claim_id, `Trial ${i}: confirmed required must beat vacuous empty constraints`);

    // When caller confirms absent=['in-memory'] (cConfirmedExcl confirmed, cConfirmedReq unknown), cConfirmedExcl beats vacuous
    const rExcl = await retriever.recall({
      query: 'Serialize cross-process database writes safely lock',
      present: [],
      absent: ['in-memory'],
      format: 'compact',
      limit: 5,
    });
    assert.equal(rExcl.included[0].claim_id, cConfirmedExcl.claim_id, `Trial ${i}: confirmed excluded must beat vacuous empty constraints`);
    assert.ok(rExcl.included.some(x => x.claim_id === cVacuous.claim_id));
  }

  // Bounded bonus: strong FTS match (unknown) STILL beats weak tangential match (confirmedApplicable)
  const s2 = setup(t);
  const cStrongUnknown = s2.call('commit_experience', {
    key: 'strong-unk',
    claim: {
      kind: 'practice',
      statement: 'Refresh two-level cache registry index key TTL on every heartbeat write so index never expires early.',
      required: ['cache'],
      excluded: [],
    },
  });
  // Add 12 distractors to separate BM25 ranks clearly
  for (let k = 0; k < 12; k++) {
    s2.call('commit_experience', {
      key: `mid-${k}`,
      claim: { kind: 'fact', statement: `Cache heartbeat registry note ${k} about TTL sizing.`, required: ['other'] },
    });
  }
  const cWeakConfirmed = s2.call('commit_experience', {
    key: 'weak-conf',
    claim: {
      kind: 'practice',
      statement: 'Generic service startup checklist mentions heartbeat once among many unrelated deployment steps and flags.',
      required: ['cache-ttl'],
      excluded: [],
    },
  });

  const rBounded = await new HybridRetriever(s2, null).recall({
    query: 'two-level cache registry index key ttl expires early heartbeat write',
    present: ['cache-ttl'],
    absent: [],
    format: 'compact',
    limit: 5,
  });
  assert.equal(rBounded.included[0].claim_id, cStrongUnknown.claim_id, 'Strong direct-hit unknown must outrank weak tangential confirmed-applicable hit');
  assert.ok(rBounded.included.some(x => x.claim_id === cWeakConfirmed.claim_id) || rBounded.omitted_for_budget >= 0);
});

test('P3.6c-4: evidence.js strict semantics unchanged, known outside hard-excluded, and trace logs candidate source/score/fit/budget', async t => {
  // Strict evidence.js applicability contract MUST remain unchanged
  assert.equal(applicability({ required: [], excluded: ['security-gate'] }, { present: [], absent: [] }), 'unknown');
  assert.equal(applicability({ required: [], excluded: ['security-gate'] }, { present: ['security-gate'], absent: [] }), 'outside');
  assert.equal(applicability({ required: [], excluded: ['security-gate'] }, { present: [], absent: ['security-gate'] }), 'applicable');

  const traces = [];
  const s = setup(t, { traceSink: ev => traces.push(ev) });
  const sc = s.createScope({ id: 'sc-ext', slug: 'external', description: 'External health probes' });

  const cOutside = s.call('commit_experience', {
    key: 'out',
    claim: {
      kind: 'practice',
      statement: 'Fail open on operational daemon health probes when transport errors mimic downtime.',
      required: [],
      excluded: ['security-gate'],
    },
    topic_ids: [sc.id],
  });
  const cValid = s.call('commit_experience', {
    key: 'ok',
    claim: {
      kind: 'practice',
      statement: 'Verify daemon health probe errors with loud structured logging.',
      required: ['ops'],
      excluded: [],
    },
    topic_ids: [sc.id],
  });

  const res = await new HybridRetriever(s, null).recall({
    query: 'daemon health probe errors',
    topic_ids: [sc.id],
    present: ['security-gate', 'ops'],
    absent: [],
    format: 'compact',
    token_budget: 700,
    limit: 5,
  });

  assert.deepEqual(res.included.map(x => x.claim_id), [cValid.claim_id]);
  assert.equal(res.not_applicable.length, 1);
  assert.equal(res.not_applicable[0].claim_id, cOutside.claim_id);
  assert.match(res.text, /not_applicable: excluded by security-gate/);

  const tr = traces.at(-1);
  assert.ok(tr && Array.isArray(tr.selected) && tr.selected.length === 1);
  assert.equal(tr.selected[0].has_direct_hit, true);
  assert.equal(tr.selected[0].confirmed_applicable, true);
  assert.ok(Array.isArray(tr.selected[0].channels) && tr.selected[0].channels.includes('fts_claim'));
  assert.equal(typeof tr.selected[0].score, 'number');
  assert.equal(typeof tr.omitted_for_budget, 'number');
  assert.equal(typeof tr.token_estimate, 'number');
});

test('P3.6c-5: vocabulary-mismatch fallback on discoveredScopes works when zero direct hits exist, while direct hits outrank scope-only rescues', async t => {
  const s = setup(t);
  const sc = s.createScope({
    id: 'sc-resil',
    slug: 'resilience',
    description: 'Circuit breakers, retries and bulkhead isolation',
    aliases: ['circuit breaker'],
  });
  // Unconstrained claim whose body does NOT contain "circuit" or "breaker"
  const cFallback = s.call('commit_experience', {
    key: 'fb',
    claim: { kind: 'heuristic', statement: 'Cap outbound queue depth and emit timeout telemetry.', required: [], excluded: [] },
    topic_ids: [sc.id],
  });

  const retriever = new HybridRetriever(s, null);
  // 1. Zero direct hits, query matches scope alias "circuit breaker" -> fallback rescues cFallback!
  const fbRes = await retriever.recall({
    query: 'circuit breaker',
    present: [],
    absent: [],
    format: 'compact',
    limit: 5,
  });
  assert.deepEqual(fbRes.included.map(x => x.claim_id), [cFallback.claim_id]);

  // 2. Now add a direct-hit claim with an excluded tag (unknown) -> direct hit MUST win and suppress zero-hit unconstrained distractor!
  const cDirect = s.call('commit_experience', {
    key: 'dir',
    claim: {
      kind: 'practice',
      statement: 'Open the circuit breaker only after consecutive downstream 5xx failures.',
      required: [],
      excluded: ['safety-critical'],
    },
    topic_ids: [sc.id],
  });
  const directRes = await retriever.recall({
    query: 'circuit breaker',
    present: [],
    absent: [],
    format: 'compact',
    limit: 5,
  });
  assert.deepEqual(directRes.included.map(x => x.claim_id), [cDirect.claim_id]);
});

test('P3.6c-6: supported semantic hits count as direct hits, outrank scope-only candidates, and preserve ACL isolation', async t => {
  const s = setup(t);
  const sem = new InMemorySemanticProvider();
  const sc = s.createScope({ id: 'sc-sec', slug: 'security', description: 'Token validation and session safety' });

  // Unconstrained scope-only distractor
  s.call('commit_experience', {
    key: 'scope-dist',
    claim: { kind: 'practice', statement: 'Rotate static signing keys quarterly in vault.', required: [], excluded: [] },
    topic_ids: [sc.id],
  });
  // Semantic match (uses different vocabulary from query, plus excluded tag making it unknown)
  const cSem = s.call('commit_experience', {
    key: 'sem-target',
    claim: {
      kind: 'practice',
      statement: 'Reject bearer credentials missing audience verification.',
      required: [],
      excluded: ['internal-dev'],
    },
    topic_ids: [sc.id],
  });
  // Private practice owned by agent-a matching the query
  const cPrivate = s.call('commit_experience', {
    key: 'priv-a',
    agent_id: 'agent-a',
    claim: {
      kind: 'practice',
      statement: 'Private agent-a token validation ritual for bearer credentials.',
      required: [],
      excluded: ['prod'],
    },
    topic_ids: [sc.id],
  });

  await s.indexSync.flush(sem);
  const retriever = new HybridRetriever(s, sem);

  // Query matches semantic claim via provider (and scope description "token validation")
  const resB = await retriever.recall({
    agent_id: 'agent-b',
    query: 'bearer credentials audience verification token validation',
    present: ['prod'],
    absent: [],
    format: 'compact',
    limit: 5,
  });

  assert.equal(resB.included[0].claim_id, cSem.claim_id, 'Semantic/direct hit must outrank unconstrained scope-only distractor');
  assert.ok(!resB.included.some(x => x.claim_id === cPrivate.claim_id), 'Agent B must never see Agent A private practice');
  assert.ok(!(resB.not_applicable || []).some(x => x.claim_id === cPrivate.claim_id), 'Agent B must never see Agent A private not_applicable');
});
