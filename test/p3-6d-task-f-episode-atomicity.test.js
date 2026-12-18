import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { CognitiveFacade } from '../src/cognitive.js';
import { resolveAgentContext } from '../src/identity.js';

function setup(t) {
  const s = new Store(':memory:');
  t.after(() => s.close());
  return s;
}

test('TaskF-F1: unset TRIALMEM_EPISODE_SOURCE conservatively collapses to 1 root (no fake independence), while distinct session sources produce distinct roots', t => {
  const s = setup(t);
  const retriever = new HybridRetriever(s, null);

  // Two sessions WITHOUT TRIALMEM_EPISODE_SOURCE configured -> both fall back to 'agent_report' -> 1 root (no false inflation!)
  const ctxUnset1 = resolveAgentContext({ TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: 'agent-1' });
  const ctxUnset2 = resolveAgentContext({ TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: 'agent-1' });
  const cog1 = new CognitiveFacade(s, retriever, ctxUnset1);
  const cog2 = new CognitiveFacade(s, retriever, ctxUnset2);

  cog1.remember({ text: 'Always flush buffers before closing file handles.', kind: 'practice', why: 'Session A observation' });
  cog2.revise({ id: 'C1:v1', text: 'Always flush and fsync buffers before closing file handles.', reason: 'Session B refinement' });

  const inspUnset = s.inspect('C1');
  assert.equal(inspUnset.provenance.lineage.distinct_episode_roots, 1, 'Without explicit episodeSource, system must NOT fabricate independent roots');

  // Two distinct configured sessions -> 2 distinct roots; repeated writes within same session stay 1 root
  const ctxSessA = resolveAgentContext({
    TRIALMEM_MCP_PROFILE: 'minimal',
    TRIALMEM_DEFAULT_AGENT_ID: 'agent-1',
    TRIALMEM_EPISODE_SOURCE: 'session:2026-12-18-task-1',
  });
  const ctxSessB = resolveAgentContext({
    TRIALMEM_MCP_PROFILE: 'minimal',
    TRIALMEM_DEFAULT_AGENT_ID: 'agent-1',
    TRIALMEM_EPISODE_SOURCE: 'session:2026-12-18-task-2',
  });
  const cogA = new CognitiveFacade(s, retriever, ctxSessA);
  const cogB = new CognitiveFacade(s, retriever, ctxSessB);

  cogA.remember({ text: 'Check connection health before returning pooled client.', kind: 'practice', why: 'Task 1 obs 1' });
  cogA.revise({ id: 'C2:v1', text: 'Destroy broken pooled client if rollback throws.', reason: 'Task 1 refinement' });
  assert.equal(s.inspect('C2').provenance.lineage.distinct_episode_roots, 1, 'Repeated reflections in one session stay 1 root');

  cogB.revise({ id: 'C2:v2', text: 'Destroy broken pooled client if rollback throws and guard nested BEGIN.', reason: 'Task 2 independent incident' });
  assert.equal(s.inspect('C2').provenance.lineage.distinct_episode_roots, 2, 'Distinct session sources record 2 independent roots');
});

test('TaskF-F2: CognitiveFacade.revise() is atomic — failed revise (CAS conflict / rollback) leaves ZERO orphan episodes while standalone observations remain supported', t => {
  const s = setup(t);
  const retriever = new HybridRetriever(s, null);
  const ctx = resolveAgentContext({
    TRIALMEM_MCP_PROFILE: 'minimal',
    TRIALMEM_DEFAULT_AGENT_ID: 'agent-1',
    TRIALMEM_EPISODE_SOURCE: 'session:atomic-check',
  });
  const cog = new CognitiveFacade(s, retriever, ctx);

  cog.remember({ text: 'Initial rule for retry jitter.', kind: 'practice', why: 'Initial obs' });
  const epCountBefore = s.db.prepare('SELECT count(*) AS n FROM episode').get().n;
  assert.equal(epCountBefore, 1);

  // Simulate a concurrent revision arriving RIGHT BEFORE propose_revision executes (TOCTOU CAS race!)
  // or invalid propose_revision failure after CognitiveFacade reads head.
  const origCall = s.call.bind(s);
  let bumped = false;
  s.call = (tool, input, meta) => {
    if (tool === 'propose_revision' && !bumped) {
      bumped = true;
      // Concurrent writer advances C1 from v1 -> v2 right before this revise commits!
      origCall('add_evidence', {
        key: 'concurrent-writer-bump',
        claim_id: 'C1',
        expected_revision: 1,
        episode: { source: 'session:other', text: 'Concurrent write bumped version to v2' },
        polarity: 'pro',
        why: 'Concurrent bump',
        context: { present: [], absent: [] },
      });
    }
    return origCall(tool, input, meta);
  };

  assert.throws(
    () => cog.revise({
      id: 'C1',
      text: 'Stale revision that will hit CAS revision_conflict',
      reason: 'Should roll back episode atomically',
    }),
    /revision_conflict/,
  );

  // Restore s.call
  s.call = origCall;

  // Only the initial episode (1) + the legitimate concurrent writer's episode (1) = 2 should exist.
  // ZERO orphan episodes from the failed revise!
  const episodes = s.db.prepare('SELECT text FROM episode ORDER BY rowid').all();
  assert.equal(
    episodes.some(e => e.text.includes('Should roll back episode atomically')),
    false,
    `Failed CognitiveFacade.revise() leaked an orphan episode: ${JSON.stringify(episodes)}`,
  );
  assert.equal(episodes.length, 2);

  // Standalone intentional observation via commit_experience remains 100% supported
  const standalone = s.call('commit_experience', {
    key: 'intentional-obs-1',
    episode: { source: 'session:manual', text: 'Standalone observation intentionally recorded without a claim' },
  });
  assert.ok(standalone.episode);
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM episode').get().n, 3);
});
