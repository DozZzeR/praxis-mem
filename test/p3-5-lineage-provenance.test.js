// P3.5 Task B — Deterministic Unit & Integration Tests for Lineage & Provenance on `revise`
// Incorporates all 8 owner mandatory requirements + Lumen's independent review refinements:
//   - Parent counterexample targets old proposition (contested snapshot), NOT the corrected child (and no false positive on child)
//   - Pure read-time computable projection over version/evidence/episode (0 new tables, carry_evidence stays false by default)
//   - Historical inspect strictly excludes future revisions' evidence
//   - Positive, trusted, exact-version, applicable checks for owner_approved & verified_check (refuted owner_review != approved)
//   - Hypothesis roots never count as corroboration; mixed polarity per root allowed (non-disjoint)
//   - ACL, CAS/rollback, carry_evidence non-inheritance, recall non-promotion, and measured schema byte budgets

import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { CognitiveFacade, getCognitiveToolsForProfile } from '../src/cognitive.js';

function makeStore(t) {
  const s = new Store(':memory:');
  t.after(() => s.close());
  return s;
}

function makeCog(store, { agentId = 'agent-a', episodeSource = 'ep:default' } = {}) {
  return new CognitiveFacade(store, new HybridRetriever(store, null), {
    agentId,
    profile: 'minimal',
    episodeSource,
  });
}

test('TaskB-1: repeated reflections on the same episode source leave 1 lineage root (no root inflation)', async t => {
  const s = makeStore(t);
  const cog = makeCog(s, { episodeSource: 'field:traj1:projA:ep1' });
  await cog.call('remember', { text: 'Initial observation on API contract.', kind: 'practice', applies: ['api'] });
  await cog.call('revise', { id: 'C1:v1', text: 'Refined wording from same episode.', reason: 'Clarified wording' });
  await cog.call('revise', { id: 'C1:v2', text: 'Second refinement from same episode.', reason: 'Tightened wording' });

  const insp = JSON.parse(await cog.call('inspect', { id: 'C1' }));
  assert.equal(insp.version, 3);
  assert.equal(insp.recorded_roots, 1);
  assert.equal(insp.provenance.lineage.distinct_episode_roots, 1);
  assert.equal(insp.provenance.lineage.supporting_roots, 1);
  assert.equal(insp.provenance.current_version.supporting_roots, 1);
});

test('TaskB-2: two independent episodes preserved in lineage across sequential revise (default carry_evidence=false)', async t => {
  const s = makeStore(t);
  const cogEp1 = makeCog(s, { episodeSource: 'field:traj1:OrderPricing:ep1' });
  const cogEp2 = makeCog(s, { episodeSource: 'field:traj1:AccessMatrix:ep2' });
  const cogEp3 = makeCog(s, { episodeSource: 'field:traj1:EventIngest:ep3' });

  await cogEp1.call('remember', { text: 'Separate pricing rules into modules.', kind: 'practice', applies: ['service'] });
  await cogEp2.call('revise', { id: 'C1:v1', text: 'Separate policy and formatting into modules.', reason: 'Confirmed in AccessMatrix' });
  await cogEp3.call('revise', { id: 'C1:v2', text: 'Separate multi-stage concerns into modules.', reason: 'Confirmed in EventIngest' });

  const inspV3 = JSON.parse(await cogEp3.call('inspect', { id: 'C1' }));
  assert.equal(inspV3.version, 3);
  // Default carry_evidence is FALSE -> current version only has ep3's own evidence (1 root)
  assert.equal(inspV3.recorded_roots, 1);
  assert.equal(inspV3.provenance.current_version.evidence_count, 1);
  assert.equal(inspV3.provenance.current_version.supporting_roots, 1);
  // Full lineage projection recovers all 3 independent developmental episodes!
  assert.equal(inspV3.provenance.lineage.distinct_episode_roots, 3);
  assert.equal(inspV3.provenance.lineage.supporting_roots, 3);
  assert.equal(inspV3.provenance.lineage.historical_counterexample_roots, 0);
});

test('TaskB-3: historical inspect preserves v1 snapshot and strictly excludes future v2/v3 evidence', async t => {
  const s = makeStore(t);
  const cog1 = makeCog(s, { episodeSource: 'ep:1' });
  const cog2 = makeCog(s, { episodeSource: 'ep:2' });
  await cog1.call('remember', { text: 'Original v1 rule.', kind: 'heuristic' });
  await cog2.call('revise', { id: 'C1:v1', text: 'Updated v2 rule.', reason: 'Second episode' });

  const inspV1 = JSON.parse(await cog1.call('inspect', { id: 'C1:v1' }));
  assert.equal(inspV1.version, 1);
  assert.equal(inspV1.current, false);
  assert.equal(inspV1.statement, 'Original v1 rule.');
  assert.equal(inspV1.provenance.lineage.distinct_episode_roots, 1, 'Historical v1 MUST NOT include future ep:2 root');
  assert.equal(inspV1.provenance.lineage.supporting_roots, 1);

  const inspV2 = JSON.parse(await cog2.call('inspect', { id: 'C1:v2' }));
  assert.equal(inspV2.provenance.lineage.distinct_episode_roots, 2);
});

test('TaskB-4: revision does NOT inherit owner approval or verified_check; refuted owner_review is NOT approved', async t => {
  const s = makeStore(t);
  const vcEp = s.recordVerifiedCheck('Integration test passed on v1', 'ci:run-100');
  const c = s.call('commit_experience', {
    key: 'tb4-v1',
    claim: { kind: 'decision', statement: 'Use zstd level 9 for archives.', required: ['archives'], excluded: [] },
    evidence: [{ episode: vcEp, polarity: 'pro', why: 'Verified by CI run-100' }],
  });
  const revSup = s.review(c.claim_id, 1, 'supported', 'Approved by owner on v1');

  const inspSup = s.inspect(c.claim_id, revSup.version);
  assert.equal(inspSup.provenance.current_version.owner_approved, true);
  assert.equal(inspSup.provenance.current_version.verified_check, true);
  assert.deepEqual(inspSup.provenance.lineage.historical_owner_approved_versions, [2]);
  assert.deepEqual(inspSup.provenance.lineage.historical_verified_versions, [1, 2]);

  // Revise WITH carry_evidence=true -> v3 MUST NOT inherit owner_approved or verified_check!
  const cog = makeCog(s, { episodeSource: 'ep:revise-zstd' });
  await cog.call('revise', {
    id: `${c.short_ref}:v${revSup.version}`,
    text: 'Use zstd level 6 for archives.',
    reason: 'Lower CPU cost proposal',
    carry_evidence: true,
  });
  const inspV3 = s.inspect(c.claim_id);
  assert.equal(inspV3.status, 'candidate');
  assert.equal(inspV3.provenance.current_version.owner_approved, false);
  assert.equal(inspV3.provenance.current_version.verified_check, false);
  // Historical record still shows v2 was owner-approved
  assert.deepEqual(inspV3.provenance.lineage.historical_owner_approved_versions, [2]);

  // Refuted owner_review (contra) MUST NEVER set owner_approved = true!
  const revRef = s.review(c.claim_id, inspV3.version, 'refuted', 'Owner rejected level 6');
  const inspRef = s.inspect(c.claim_id, revRef.version);
  assert.equal(inspRef.status, 'refuted');
  assert.equal(inspRef.provenance.current_version.owner_approved, false);
  assert.deepEqual(inspRef.provenance.lineage.historical_owner_approved_versions, [2]);
});

test('TaskB-5: counterexample targets parent proposition (contested snapshot), NOT corrected child (no false pro or contra on child)', async t => {
  const s = makeStore(t);
  const cog1 = makeCog(s, { episodeSource: 'ep:OrderPricing' });
  const cog2 = makeCog(s, { episodeSource: 'ep:MicroCliCounter' });

  await cog1.call('remember', { text: 'Always split modules under src/.', kind: 'practice', applies: ['node'] });

  // Atomic counterexample revision via from_counterexample: true
  const res = await cog2.call('revise', {
    id: 'C1:v1',
    text: 'Split evolving multi-consumer modules under src/; keep standalone bin/ CLI scripts single-file.',
    excludes: ['bin/cli'],
    reason: 'MicroCliFormatter counterexample: multi-file CLI broke copy-paste portability',
    from_counterexample: true,
  });
  assert.match(res, /Revised \[C1:v3, candidate\]/);

  // Inspect v1 (original): untouched
  const inspV1 = JSON.parse(await cog1.call('inspect', { id: 'C1:v1' }));
  assert.equal(inspV1.status, 'candidate');
  assert.equal(inspV1.evidence.length, 1);

  // Inspect v2 (intermediate contested snapshot): holds OLD proposition + contra counterexample link!
  const inspV2 = JSON.parse(await cog2.call('inspect', { id: 'C1:v2' }));
  assert.equal(inspV2.status, 'contested');
  assert.equal(inspV2.statement, 'Always split modules under src/.');
  assert.equal(inspV2.evidence.some(e => e.polarity === 'contra'), true);
  assert.equal(inspV2.provenance.current_version.counterexample_roots, 1);

  // Inspect v3 (corrected child): NOT marked contradicted AND NOT given fake positive evidence!
  const inspV3 = JSON.parse(await cog2.call('inspect', { id: 'C1:v3' }));
  assert.equal(inspV3.status, 'candidate');
  assert.equal(inspV3.provenance.current_version.counterexample_roots, 0, 'Corrected child must NOT be marked contradicted by parent counterexample');
  assert.equal(inspV3.provenance.current_version.supporting_roots, 0, 'Corrected child must NOT get automatic positive evidence from counterexample');
  assert.equal(inspV3.provenance.lineage.historical_counterexample_roots, 1, 'Lineage preserves parent counterexample');
  assert.equal(inspV3.provenance.lineage.supporting_roots, 1, 'Counterexample is NOT counted as supporting root');
  assert.equal(inspV3.provenance.lineage.distinct_episode_roots, 2, 'Both OrderPricing and MicroCliCounter appear in developmental lineage');
});

test('TaskB-6: hypothesis root is not corroboration and agent cannot spoof authority/provenance', async t => {
  const s = makeStore(t);
  const cog = makeCog(s, { episodeSource: 'ep:guess-1' });
  await cog.call('remember', {
    text: 'Maybe DNS caching causes timeouts.',
    kind: 'heuristic',
    basis: 'hypothesis',
    authority: 'Owner Approved Verified Check',
  });
  const insp = JSON.parse(await cog.call('inspect', { id: 'C1' }));
  assert.equal(insp.provenance.current_version.supporting_roots, 0, 'Hypothesis must NOT count as supporting root');
  assert.equal(insp.provenance.current_version.hypothesis_roots, 1);
  assert.equal(insp.provenance.lineage.distinct_episode_roots, 0, 'Unverified hypothesis must NOT inflate empirical lineage roots');
  assert.equal(insp.provenance.lineage.hypothesis_roots, 1);
  assert.equal(insp.provenance.current_version.owner_approved, false, 'authority string cannot spoof owner_approved');
  assert.equal(insp.provenance.current_version.verified_check, false, 'authority string cannot spoof verified_check');
});

test('TaskB-7: mixed polarity per root (non-disjoint) and local qualification preserves general applicability', async t => {
  const s = makeStore(t);
  const cogSame = makeCog(s, { episodeSource: 'ep:shared-project' });
  await cogSame.call('remember', { text: 'Use streaming parser for logs.', kind: 'practice', applies: ['logs'] });
  // Same root later provides a counterexample narrowing boundary -> root is in BOTH supporting & counterexample lineage sets!
  await cogSame.call('revise', {
    id: 'C1:v1',
    text: 'Use streaming parser for large logs; small in-memory fixtures may parse directly.',
    applies: ['logs'],
    excludes: ['tiny-fixture'],
    reason: 'Same project showed tiny fixture overhead',
    from_counterexample: true,
  });

  const insp = JSON.parse(await cogSame.call('inspect', { id: 'C1' }));
  assert.equal(insp.provenance.lineage.supporting_roots, 1);
  assert.equal(insp.provenance.lineage.historical_counterexample_roots, 1);
  assert.equal(insp.provenance.lineage.mixed_polarity_roots, 1);
  assert.equal(insp.provenance.lineage.distinct_episode_roots, 1);

  // General applicability outside 'tiny-fixture' remains intact; excluded inside 'tiny-fixture'
  const hitGeneral = await cogSame.call('recall', { query: 'streaming parser logs', present: ['logs'] });
  assert.match(hitGeneral, /C1:v3/);
  const hitExcluded = await cogSame.call('recall', { query: 'streaming parser logs', present: ['logs', 'tiny-fixture'] });
  assert.doesNotMatch(hitExcluded, /^- \[C1:/m);
  assert.match(hitExcluded, /~ \[C1:v3, not_applicable/);
});

test('TaskB-8: ACL isolation, CAS/rollback, non-promotion of recall, and measured schema budgets', async t => {
  const s = makeStore(t);
  const cogA = makeCog(s, { agentId: 'agent-a', episodeSource: 'ep:a1' });
  const cogB = makeCog(s, { agentId: 'agent-b', episodeSource: 'ep:b1' });

  await cogA.call('remember', { text: 'Private agent-a modular rule.', kind: 'practice', applies: ['service'] });
  // ACL: agent-b cannot inspect or counterexample-revise agent-a's private practice
  await assert.rejects(() => cogB.call('inspect', { id: 'C1' }), /practice_access_denied/);
  await assert.rejects(
    () => cogB.call('revise', { id: 'C1:v1', text: 'Hijack', reason: 'Nope', from_counterexample: true }),
    /practice_access_denied/,
  );

  // CAS: stale pinned version fails atomically without leaving dangling contested version!
  await cogA.call('revise', { id: 'C1:v1', text: 'Updated v2.', reason: 'v2' });
  await assert.rejects(
    () => cogA.call('revise', { id: 'C1:v1', text: 'Stale', reason: 'stale', from_counterexample: true }),
    /revision_conflict/,
  );
  assert.equal(JSON.parse(await cogA.call('inspect', { id: 'C1' })).version, 2);

  // Non-promotion: high lineage_roots still stays status='candidate' and never outranks verified supported claim
  const cogA2 = makeCog(s, { agentId: 'agent-a', episodeSource: 'ep:a2' });
  const cogA3 = makeCog(s, { agentId: 'agent-a', episodeSource: 'ep:a3' });
  await cogA2.call('revise', { id: 'C1:v2', text: 'Updated v3 modular rule.', reason: 'ep2' });
  await cogA3.call('revise', { id: 'C1:v3', text: 'Updated v4 modular rule.', reason: 'ep3' });
  const insp = JSON.parse(await cogA3.call('inspect', { id: 'C1' }));
  assert.equal(insp.status, 'candidate');
  assert.equal(insp.provenance.lineage.distinct_episode_roots, 3);

  // Measured exact schema budgets
  const minBytes = Buffer.byteLength(JSON.stringify(getCognitiveToolsForProfile('minimal')), 'utf8');
  const roBytes = Buffer.byteLength(JSON.stringify(getCognitiveToolsForProfile('read-only')), 'utf8');
  assert.ok(minBytes < 2200, `minimal schema must stay < 2200B, got ${minBytes}`);
  assert.ok(roBytes < 1000, `read-only schema must stay < 1000B, got ${roBytes}`);
});

test('TaskB-9: carry_evidence=true combined with from_counterexample=true is rejected without partial writes', async t => {
  const s = makeStore(t);
  const cog1 = makeCog(s, { episodeSource: 'ep:orig-1' });
  const cog2 = makeCog(s, { episodeSource: 'ep:counter-2' });

  await cog1.call('remember', { text: 'Always enable WAL mode on SQLite.', kind: 'practice', applies: ['sqlite'] });

  // Via CognitiveFacade: ambiguous combination MUST throw rather than silently copying old pro onto narrowed child
  await assert.rejects(
    () => cog2.call('revise', {
      id: 'C1:v1',
      text: 'Enable WAL mode on local disk SQLite; keep DELETE mode on read-only/network filesystems.',
      applies: ['sqlite'],
      excludes: ['network-fs'],
      reason: 'NFS counterexample',
      from_counterexample: true,
      carry_evidence: true,
    }),
    /carry_evidence_with_counterexample_forbidden/,
  );

  // Claim must remain completely untouched at v1 (zero dangling contested snapshot!)
  const afterCog = JSON.parse(await cog1.call('inspect', { id: 'C1' }));
  assert.equal(afterCog.version, 1);
  assert.equal(afterCog.status, 'candidate');
  assert.equal(afterCog.history.length, 1);

  // Via direct Store API: same guard must hold
  const contraEp = s.call('commit_experience', {
    key: 'tb9-contra-ep',
    episode: { source: 'ep:counter-2', text: 'NFS lock failed under WAL' },
  }).episode;
  assert.throws(
    () => s.call('propose_revision', {
      key: 'tb9-rev',
      claim_id: afterCog.claim_id,
      expected_revision: 1,
      action: 'revise',
      reason: 'NFS counterexample',
      claim: { kind: 'practice', statement: 'Narrowed rule.', required: ['sqlite'], excluded: ['network-fs'] },
      evidence: [{ episode: contraEp, polarity: 'contra', why: 'NFS failure' }],
      from_counterexample: true,
      carry_evidence: true,
    }),
    /carry_evidence_with_counterexample_forbidden/,
  );
  assert.equal(s.inspect('C1').version, 1);
});

test('TaskB-10: add_evidence after atomic contest->revise targets corrected child, never inherits authority, and blocks owner_review smuggling', async t => {
  const s = makeStore(t);
  const cog1 = makeCog(s, { episodeSource: 'ep:initial-1' });
  const cog2 = makeCog(s, { episodeSource: 'ep:counter-2' });

  await cog1.call('remember', { text: 'Always fail-closed on health probes.', kind: 'practice', applies: ['probes'] });
  const c1Id = JSON.parse(await cog1.call('inspect', { id: 'C1' })).claim_id;

  // Owner approves v1 -> creates v2 (supported, owner_review)
  const v2 = s.review(c1Id, 1, 'supported', 'Owner approved v1');
  assert.equal(v2.version, 2);
  assert.equal(v2.status, 'supported');
  const ownerEpId = s.inspect(c1Id, 2).evidence.find(e => e.origin === 'owner_review').id;

  // Atomic counterexample revise on v2 -> v3 (contested, old body, contra) + v4 (candidate, narrowed body, links=[])
  const revOut = await cog2.call('revise', {
    id: 'C1:v2',
    text: 'Fail-open on operational availability probes when probe errors mimic outages; keep security gates fail-closed.',
    applies: ['probes'],
    excludes: ['security-gate'],
    reason: 'AMI outage counterexample',
    from_counterexample: true,
  });
  assert.match(revOut, /Revised \[C1:v4, candidate\]/);

  // Fresh add_evidence on v4 attaches ONLY to the corrected child (v5), stays candidate, never inherits v2 owner approval
  const fresh = s.call('add_evidence', {
    key: 'tb10-add-fresh',
    claim_id: c1Id,
    expected_revision: 4,
    episode: { source: 'ep:confirm-3', text: 'Confirmed narrowed probe rule in production service' },
    context: { present: ['probes'], absent: ['security-gate'] },
    polarity: 'pro',
    why: 'Corroborated narrowed rule',
  });
  assert.equal(fresh.version, 5);
  assert.equal(fresh.status, 'candidate', 'add_evidence after counterexample-revise must NOT auto-upgrade via historical v2 owner_review');

  const inspV5 = s.inspect(c1Id, 5);
  assert.equal(inspV5.provenance.current_version.evidence_count, 1);
  assert.equal(inspV5.provenance.current_version.supporting_roots, 1);
  assert.equal(inspV5.provenance.current_version.counterexample_roots, 0);
  assert.equal(inspV5.provenance.current_version.owner_approved, false);
  assert.equal(inspV5.provenance.current_version.verified_check, false);
  assert.deepEqual(inspV5.provenance.lineage.historical_owner_approved_versions, [2]);
  assert.equal(inspV5.provenance.lineage.historical_counterexample_roots, 1);
  assert.equal(inspV5.provenance.lineage.distinct_episode_roots, 3);

  // Attempting to smuggle v2's historical owner_review episode onto v5 via add_evidence MUST be rejected!
  assert.throws(
    () => s.call('add_evidence', {
      key: 'tb10-smuggle-owner',
      claim_id: c1Id,
      expected_revision: 5,
      episode: ownerEpId,
      context: { present: ['probes'], absent: ['security-gate'] },
      polarity: 'pro',
      why: 'Attempt to smuggle v2 owner_review onto rewritten child',
    }),
    /owner_review_not_transferable/,
  );

  // Explicit fresh verified_check attached to v5 -> v6 marks verified_check ONLY on v6 (not v4/v5) and stays candidate
  const vcEp = s.recordVerifiedCheck('Integration probe test verified fail-open on AMI error', 'ci:probe-check-42');
  const v6 = s.call('add_evidence', {
    key: 'tb10-add-vc',
    claim_id: c1Id,
    expected_revision: 5,
    episode: vcEp,
    context: { present: ['probes'], absent: ['security-gate'] },
    polarity: 'pro',
    why: 'Explicit CI verification of narrowed child',
  });
  assert.equal(v6.version, 6);
  assert.equal(v6.status, 'candidate');
  assert.equal(s.inspect(c1Id, 6).provenance.current_version.verified_check, true);
  assert.equal(s.inspect(c1Id, 6).provenance.current_version.owner_approved, false);
  assert.equal(s.inspect(c1Id, 5).provenance.current_version.verified_check, false);
  assert.equal(s.inspect(c1Id, 4).provenance.current_version.verified_check, false);
});

test('TaskB-11: atomic rollback of BOTH v+1 contested and v+2 candidate on mid-transaction failure and CAS conflict', async t => {
  const s = makeStore(t);
  const c = s.call('commit_experience', {
    key: 'tb11-init',
    episode: { source: 'ep:init', text: 'Initial observation' },
    claim: { kind: 'heuristic', statement: 'Initial claim.', required: ['a'], excluded: [] },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Initial' }],
  });
  const contraEp = s.call('commit_experience', {
    key: 'tb11-contra',
    episode: { source: 'ep:contra', text: 'Counterexample' },
  }).episode;

  // Trigger failure AFTER both v+1 (contested) and v+2 (candidate) rows are inserted by passing unknown topic_ids
  assert.throws(
    () => s.call('propose_revision', {
      key: 'tb11-fail-topic',
      claim_id: c.claim_id,
      expected_revision: 1,
      action: 'revise',
      reason: 'Counterexample with bad topic',
      claim: { kind: 'heuristic', statement: 'Revised claim.', required: ['a'], excluded: ['b'] },
      evidence: [{ episode: contraEp, polarity: 'contra', why: 'Counterexample' }],
      from_counterexample: true,
      topic_ids: ['nonexistent-topic-id-should-rollback'],
    }),
    /unknown_scope|unknown_topic|FOREIGN KEY/i,
  );

  // BOTH v2 (contested) AND v3 (candidate) MUST have been rolled back cleanly!
  const afterRollback = s.inspect(c.claim_id);
  assert.equal(afterRollback.version, 1, 'Failed two-step counterexample revision must leave zero dangling v2 contested snapshot');
  assert.equal(afterRollback.status, 'candidate');
  assert.equal(afterRollback.history.length, 1);

  // Direct store CAS conflict on stale expected_revision also fails cleanly
  assert.throws(
    () => s.call('propose_revision', {
      key: 'tb11-stale-cas',
      claim_id: c.claim_id,
      expected_revision: 99,
      action: 'revise',
      reason: 'Stale',
      claim: { kind: 'heuristic', statement: 'Stale.', required: ['a'], excluded: [] },
      evidence: [{ episode: contraEp, polarity: 'contra', why: 'Stale' }],
      from_counterexample: true,
    }),
    /revision_conflict/,
  );
  assert.equal(s.inspect(c.claim_id).version, 1);
});

test('TaskB-12: compact recall delivers whole claims intact under 700-token budget without mid-claim truncation', async t => {
  const s = makeStore(t);
  const cog = makeCog(s, { episodeSource: 'ep:budget-check' });
  const longStmt = idx => `Rule ${idx}: ` + 'Detailed causal mechanism and safe verification boundary for multi-tenant SQLite and Postgres concurrency handling. '.repeat(4);

  for (let i = 1; i <= 5; i++) {
    await cog.call('remember', {
      text: longStmt(i).slice(0, 520),
      kind: 'practice',
      basis: i === 2 ? 'hypothesis' : 'observation',
      applies: ['sqlite', 'postgres', `tag-${i}`],
      excludes: ['single-thread'],
      premise: 'Applies whenever concurrent workers access shared persistent rows across transactions.',
    });
  }

  const out = await cog.call('recall', { query: 'SQLite Postgres concurrency handling', limit: 10 });
  const lines = out.split('\n');
  const claimLines = lines.filter(l => l.startsWith('- [C'));
  assert.ok(claimLines.length >= 2, `Expected at least 2 complete claims in compact recall, got ${claimLines.length}`);
  for (const cl of claimLines) {
    assert.match(cl, /\(if: sqlite, postgres, tag-\d+; not: single-thread\)$/, `Every delivered claim must end cleanly with full applicability conditions, got: ${cl}`);
    assert.match(cl, /(\{unverified\}|hypothesis)/, `Every delivered candidate claim must preserve epistemic status markers, got: ${cl}`);
  }
  assert.match(out, /\[\+\d+ omitted by budget; use inspect or increase budget\]/, 'Overflowing claims must be omitted whole with explicit budget notice, never cut mid-claim');
});
