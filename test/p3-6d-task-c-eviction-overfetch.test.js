import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { InMemorySemanticProvider } from '../src/provider.js';

function setup(t, opts = {}) {
  const s = new Store(':memory:', opts);
  t.after(() => s.close());
  return s;
}

test('TaskC-1 & C2: 30 and 300 lexically strong inapplicable claims must NOT evict 1 weaker applicable claim (default channelTopK=30)', async t => {
  for (const count of [30, 300]) {
    const s = setup(t);
    for (let i = 0; i < count; i++) {
      s.call('commit_experience', {
        key: `out-${count}-${i}`,
        claim: {
          kind: 'fact',
          statement: `Quartz diamond titanium quartz diamond titanium strong match #${i}.`,
          required: ['outside'],
          excluded: [],
        },
      });
    }
    const target = s.call('commit_experience', {
      key: `app-${count}`,
      claim: {
        kind: 'fact',
        statement: 'General mineral inventory checklist mentioning quartz once among many unrelated notes.',
        required: [],
        excluded: [],
      },
    });

    const retriever = new HybridRetriever(s, null);
    assert.equal(retriever.config.channelTopK, 30, 'Must NOT fix eviction by inflating default channelTopK');
    const res = await retriever.recall({
      query: 'quartz diamond titanium',
      present: [],
      absent: ['outside'],
      format: 'compact',
      limit: 5,
    });

    assert.ok(
      res.included.some(i => i.claim_id === target.claim_id),
      `With ${count} inapplicable claims, applicable target must still be found (got ${res.included.length} included)`,
    );
    assert.ok(res.not_applicable.length > 0, 'Diagnostic not_applicable notices for direct outside hits must still surface');
  }
});

test('TaskC-3 & C4: 40 paused/retired practices or 40 contested claims must NOT evict active applicable claim', async t => {
  // 1. 40 paused practices + 1 active
  const s1 = setup(t);
  for (let i = 0; i < 40; i++) {
    const p = s1.call('commit_experience', {
      key: `pau-${i}`,
      agent_id: 'agent-a',
      claim: {
        kind: 'practice',
        statement: `Cobalt tungsten alloy cobalt tungsten alloy paused practice #${i}.`,
        required: [],
        excluded: [],
      },
    });
    s1.call('set_practice', {
      key: `pau-set-${i}`,
      claim_id: p.claim_id,
      expected_revision: 1,
      agent_id: 'agent-a',
      decision: i % 2 === 0 ? 'paused' : 'retired',
      reason: 'disabled',
    });
  }
  const active1 = s1.call('commit_experience', {
    key: 'act-1',
    claim: {
      kind: 'fact',
      statement: 'Checklist note referencing cobalt once in passing.',
      required: [],
      excluded: [],
    },
  });
  const res1 = await new HybridRetriever(s1, null).recall({
    agent_id: 'agent-a',
    query: 'cobalt tungsten alloy',
    present: [],
    absent: [],
    format: 'compact',
    limit: 5,
  });
  assert.ok(res1.included.some(i => i.claim_id === active1.claim_id), 'Paused/retired practices must not evict active claim');

  // 2. 40 contested claims + 1 active
  const s2 = setup(t);
  for (let i = 0; i < 40; i++) {
    const c = s2.call('commit_experience', {
      key: `con-${i}`,
      claim: {
        kind: 'heuristic',
        statement: `Obsidian basalt granite obsidian basalt granite contested heuristic #${i}.`,
        required: [],
        excluded: [],
      },
    });
    s2.call('add_evidence', {
      key: `con-ev-${i}`,
      claim_id: c.claim_id,
      expected_revision: 1,
      episode: { source: `ep/c-${i}`, text: 'counterexample' },
      polarity: 'contra',
      why: 'failed in prod',
      context: { present: [], absent: [] },
    });
  }
  const active2 = s2.call('commit_experience', {
    key: 'act-2',
    claim: {
      kind: 'fact',
      statement: 'Active engineering note referencing obsidian once.',
      required: [],
      excluded: [],
    },
  });
  const res2 = await new HybridRetriever(s2, null).recall({
    query: 'obsidian basalt granite',
    present: [],
    absent: [],
    format: 'compact',
    limit: 5,
  });
  assert.ok(res2.included.some(i => i.claim_id === active2.claim_id), 'Contested claims must not evict active claim');
  assert.ok(res2.contested.length > 0, 'Contested warning must still be surfaced separately');
});

test('TaskC-5..C9: ACL isolation, zero-applicable empty result, advisory unknown preservation, explicit scope & scope_gather, and degraded/saturated semantic diagnostics', async t => {
  const traces = [];
  const s = setup(t, { traceSink: ev => traces.push(ev) });
  const scA = s.createScope({ id: 'sc-a', slug: 'minerals', description: 'Mineral rules and alloys' });
  const scB = s.createScope({ id: 'sc-b', slug: 'other', description: 'Other scope' });

  // 40 outside claims in scA + 40 private agent-a claims in scA + 1 unknown-advisory claim in scA + 1 claim in scB
  for (let i = 0; i < 40; i++) {
    s.call('commit_experience', {
      key: `sc-out-${i}`,
      claim: { kind: 'fact', statement: `Sapphire emerald ruby sapphire #${i}.`, required: ['legacy-v1'], excluded: [] },
      topic_ids: [scA.id],
    });
    s.call('commit_experience', {
      key: `sc-priv-${i}`,
      agent_id: 'agent-a',
      claim: { kind: 'practice', statement: `Private sapphire emerald secret #${i}.`, required: [], excluded: [] },
      topic_ids: [scA.id],
    });
  }
  const advTarget = s.call('commit_experience', {
    key: 'sc-adv',
    claim: { kind: 'heuristic', statement: 'Notes mentioning sapphire once with conditional caveat.', required: ['v2-opt'], excluded: [] },
    topic_ids: [scA.id],
  });
  // Unrelated scope B claim that must not leak into explicit scope A
  s.call('commit_experience', {
    key: 'sc-b-claim',
    claim: { kind: 'fact', statement: 'Sapphire emerald ruby in scope B.', required: [], excluded: [] },
    topic_ids: [scB.id],
  });

  // Degraded semantic provider: Lite continues functioning cleanly
  const brokenSem = new InMemorySemanticProvider({ failMode: 'search' });
  const retriever = new HybridRetriever(s, brokenSem);

  // Agent B queries scA with absent=['legacy-v1']: finds advTarget as advisory, zero ACL leaks, zero scB leaks
  const res = await retriever.recall({
    agent_id: 'agent-b',
    query: 'sapphire emerald ruby',
    topic_ids: [scA.id],
    present: [],
    absent: ['legacy-v1'],
    format: 'compact',
    limit: 5,
  });
  assert.equal(res.degraded, true);
  assert.deepEqual(res.included.map(i => i.claim_id), [advTarget.claim_id]);
  assert.equal(res.included[0].applicability, 'unknown');
  assert.ok(res.text.includes('advisory'));
  assert.doesNotMatch(res.text, /Private sapphire/);
  assert.doesNotMatch(res.text, /scope B/);

  // Zero applicable knowledge when absent=['legacy-v1', 'v2-opt']: returns empty included, no fabricated result
  const emptyRes = await retriever.recall({
    agent_id: 'agent-b',
    query: 'sapphire emerald ruby',
    topic_ids: [scA.id],
    present: [],
    absent: ['legacy-v1', 'v2-opt'],
    format: 'compact',
    limit: 5,
  });
  assert.equal(emptyRes.included.length, 0);
  assert.ok(emptyRes.not_applicable.length > 0);

  // Scope-gather rescue (vocabulary mismatch query matching scA description "alloys"): not starved by 40 outside claims!
  const scopeRescue = s.call('commit_experience', {
    key: 'sc-rescue',
    claim: { kind: 'fact', statement: 'Verify furnace calibration before casting.', required: ['foundry'], excluded: [] },
    topic_ids: [scA.id],
  });
  const rescueRes = await new HybridRetriever(s, null).recall({
    agent_id: 'agent-b',
    query: 'alloys',
    present: ['foundry'],
    absent: ['legacy-v1'],
    format: 'compact',
    limit: 5,
  });
  assert.ok(rescueRes.included.some(i => i.claim_id === scopeRescue.claim_id), '_gatherClaimsFromScopes must not be starved by 40 outside claims');

  // Saturated semantic provider diagnostic signal when all semantic hits are filtered out
  const sem = new InMemorySemanticProvider();
  await s.indexSync.flush(sem);
  const semRetriever = new HybridRetriever(s, sem, { channelTopK: 10 });
  await semRetriever.recall({
    agent_id: 'agent-b',
    query: 'sapphire emerald ruby',
    topic_ids: [scA.id],
    present: [],
    absent: ['legacy-v1', 'v2-opt'],
    format: 'compact',
    limit: 5,
  });
  const lastTrace = traces.at(-1);
  assert.ok(lastTrace?.search_diagnostics, 'Trace must include search_diagnostics metadata');
  assert.equal(lastTrace.search_diagnostics.semantic_saturated, true, 'Trace must flag when semantic provider hit channelTopK and post-filtering dropped candidates');
});
