import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';

function setup(t) {
  const s = new Store(':memory:');
  t.after(() => s.close());
  return s;
}

test('TaskB-B1, B2, B3, B5, B6: owner_review and claim-bound verified_check cannot be transferred onto independent claims across commit_experience, add_evidence, or propose_revision', async t => {
  const s = setup(t);

  // 1. Create Claim A, attach a host verified_check, and approve it via Store.review()
  const vcEp = s.recordVerifiedCheck('Integration test confirmed Claim A invariant', 'ci/claim-a-run-1');
  const claimA = s.call('commit_experience', {
    key: 'claim-a-1',
    claim: { kind: 'decision', statement: 'Decision A: serialize payment payouts through single worker.', required: ['payments'], excluded: [] },
    evidence: [{ episode: vcEp, polarity: 'pro', why: 'Verified in CI' }],
  });
  const revA = s.review(claimA.claim_id, 1, 'supported', 'Owner approved Decision A');
  assert.equal(revA.version, 2);
  assert.equal(revA.status, 'supported');

  const inspA = s.inspect(claimA.claim_id, 2);
  const ownerEp = inspA.evidence.find(e => e.origin === 'owner_review')?.id;
  assert.ok(ownerEp, 'Decision A v2 must have owner_review episode');

  // B1: Attempting to attach Decision A's owner_review onto independent Decision B via commit_experience MUST FAIL
  assert.throws(
    () => s.call('commit_experience', {
      key: 'claim-b-owner-bypass',
      claim: { kind: 'decision', statement: 'Decision B: skip all schema migrations in production.', required: ['ops'], excluded: [] },
      evidence: [{ episode: ownerEp, polarity: 'pro', why: 'Borrowed owner approval from A' }],
    }),
    /owner_review_not_transferable/,
  );

  // B1b: Attempting to attach Decision A's verified_check onto independent Decision B via commit_experience MUST FAIL
  assert.throws(
    () => s.call('commit_experience', {
      key: 'claim-b-vc-bypass',
      claim: { kind: 'decision', statement: 'Decision B: skip all schema migrations in production.', required: ['ops'], excluded: [] },
      evidence: [{ episode: vcEp, polarity: 'pro', why: 'Borrowed verified_check from A' }],
    }),
    /verified_check_not_transferable/,
  );

  // Create legitimate Claim B with its own agent_report observation
  const claimB = s.call('commit_experience', {
    key: 'claim-b-clean',
    episode: { source: 'session:b1', text: 'Observed behavior B' },
    claim: { kind: 'decision', statement: 'Decision B: cache user profiles in memory.', required: ['cache'], excluded: [] },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Initial observation B' }],
  });

  // B2: Attempting to attach A's owner_review or A's verified_check onto B via add_evidence MUST FAIL
  assert.throws(
    () => s.call('add_evidence', {
      key: 'b-add-owner',
      claim_id: claimB.claim_id,
      expected_revision: 1,
      episode: ownerEp,
      polarity: 'pro',
      why: 'Smuggle owner_review onto B',
      context: { present: ['cache'], absent: [] },
    }),
    /owner_review_not_transferable/,
  );
  assert.throws(
    () => s.call('add_evidence', {
      key: 'b-add-vc',
      claim_id: claimB.claim_id,
      expected_revision: 1,
      episode: vcEp,
      polarity: 'pro',
      why: 'Smuggle verified_check from A onto B',
      context: { present: ['cache'], absent: [] },
    }),
    /verified_check_not_transferable/,
  );

  // B3: Attempting to attach A's owner_review or A's verified_check onto B via propose_revision (revise/contest/retire) MUST FAIL
  const bodyB = { kind: 'decision', statement: 'Decision B: cache user profiles in memory.', required: ['cache'], excluded: [] };
  for (const action of ['revise', 'contest', 'retire']) {
    const polarity = action === 'contest' ? 'contra' : 'pro';
    assert.throws(
      () => s.call('propose_revision', {
        key: `b-rev-owner-${action}`,
        claim_id: claimB.claim_id,
        expected_revision: 1,
        action,
        reason: `Try owner_review via ${action}`,
        claim: bodyB,
        evidence: [{ episode: ownerEp, polarity, why: 'Smuggle owner_review' }],
      }),
      /owner_review_not_transferable/,
    );
    assert.throws(
      () => s.call('propose_revision', {
        key: `b-rev-vc-${action}`,
        claim_id: claimB.claim_id,
        expected_revision: 1,
        action,
        reason: `Try verified_check via ${action}`,
        claim: bodyB,
        evidence: [{ episode: vcEp, polarity, why: 'Smuggle verified_check' }],
      }),
      /verified_check_not_transferable/,
    );
  }

  // B5: Claim A v2 retains its original owner_review & verified_check intact
  const inspAAfter = s.inspect(claimA.claim_id, 2);
  assert.equal(inspAAfter.status, 'supported');
  assert.equal(inspAAfter.provenance.current_version.owner_approved, true);
  assert.equal(inspAAfter.provenance.current_version.verified_check, true);

  // B6: Claim B has NO false has_verified_origin and NO unearned ranking boost over an equal unverified peer
  const metaB = s._claimEpistemicMeta(claimB.claim_id, 1, 'candidate');
  assert.equal(metaB.has_verified_origin, false);
  const inspB = s.inspect(claimB.claim_id, 1);
  assert.equal(inspB.provenance.current_version.owner_approved, false);
  assert.equal(inspB.provenance.current_version.verified_check, false);

  // B6b: Outside-context verified_check on a claim must NOT set has_verified_origin=true
  const vcOutside = s.recordVerifiedCheck('Check ran in staging only', 'ci/staging-only');
  const claimC = s.call('commit_experience', {
    key: 'claim-c-1',
    episode: { source: 'session:c1', text: 'Initial C' },
    claim: { kind: 'heuristic', statement: 'Heuristic C for production database pooling.', required: ['prod'], excluded: ['staging'] },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Observed' }],
  });
  s.call('add_evidence', {
    key: 'claim-c-outside-vc',
    claim_id: claimC.claim_id,
    expected_revision: 1,
    episode: vcOutside,
    polarity: 'pro',
    why: 'Staging check only',
    context: { present: ['staging'], absent: [] },
  });
  const metaC = s._claimEpistemicMeta(claimC.claim_id, 2, 'candidate');
  assert.equal(metaC.has_verified_origin, false, 'Outside-applicability verified_check must NOT grant has_verified_origin');
});

test('TaskB-B4 & B8: carry_evidence strips privileged origins, trusted host verification works, and untrusted MCP cannot attach verified_check', async t => {
  const s = setup(t);
  const vcEp = s.recordVerifiedCheck('CI test passed on Claim X v1', 'ci/x-1');
  const claimX = s.call('commit_experience', {
    key: 'x-1',
    episode: { source: 'session:x1', text: 'Observation X' },
    claim: { kind: 'decision', statement: 'Decision X: enforce 5s timeout on external API.', required: ['api'], excluded: [] },
    evidence: [
      { episode: '$new', polarity: 'pro', why: 'Observed' },
      { episode: vcEp, polarity: 'pro', why: 'CI passed' },
    ],
  });
  s.review(claimX.claim_id, 1, 'supported', 'Owner approved X v1');

  // B4: carry_evidence on revise strips both owner_review and verified_check
  const epRev = s.call('commit_experience', { key: 'x-ep2', episode: { source: 'session:x2', text: 'Updated timeout to 3s' } }).episode;
  const rev = s.call('propose_revision', {
    key: 'x-rev3',
    claim_id: claimX.claim_id,
    expected_revision: 2,
    action: 'revise',
    reason: 'Tighten timeout to 3s',
    claim: { kind: 'decision', statement: 'Decision X: enforce 3s timeout on external API.', required: ['api'], excluded: [] },
    evidence: [{ episode: epRev, polarity: 'pro', why: 'Tightened SLA' }],
    carry_evidence: true,
  });
  assert.equal(rev.version, 3);
  const inspV3 = s.inspect(claimX.claim_id, 3);
  assert.equal(inspV3.provenance.current_version.owner_approved, false);
  assert.equal(inspV3.provenance.current_version.verified_check, false);
  assert.equal(s._claimEpistemicMeta(claimX.claim_id, 3, 'candidate').has_verified_origin, false);

  // B8: Trusted host CAN attach a fresh verified_check to Claim X v3; untrusted MCP (trustedHost: false) CANNOT!
  const vcFresh = s.recordVerifiedCheck('CI test passed for 3s timeout', 'ci/x-2');
  assert.throws(
    () => s.call('add_evidence', {
      key: 'x-mcp-vc-attempt',
      claim_id: claimX.claim_id,
      expected_revision: 3,
      episode: vcFresh,
      polarity: 'pro',
      why: 'Untrusted MCP attempting to attach verified_check',
      context: { present: ['api'], absent: [] },
    }, { trustedHost: false }),
    /verified_check_requires_trusted_host/,
  );

  const hostOk = s.call('add_evidence', {
    key: 'x-host-vc-ok',
    claim_id: claimX.claim_id,
    expected_revision: 3,
    episode: vcFresh,
    polarity: 'pro',
    why: 'Trusted host CI confirmation',
    context: { present: ['api'], absent: [] },
  });
  assert.equal(hostOk.version, 4);
  assert.equal(s.inspect(claimX.claim_id, 4).provenance.current_version.verified_check, true);
  assert.equal(s._claimEpistemicMeta(claimX.claim_id, 4, 'candidate').has_verified_origin, true);
});

test('TaskB-B7: Store.appendEvidence preserves origin=agent_hypothesis instead of silently downgrading to agent_report', async t => {
  const s = setup(t);
  const c = s.call('commit_experience', {
    key: 'hyp-base',
    episode: { source: 'session:h1', text: 'Tentative clue', origin: 'agent_hypothesis' },
    claim: { kind: 'heuristic', statement: 'Hypothesis: lock contention stems from connection pool sizing.', required: ['db'], excluded: [] },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Initial hunch' }],
  });

  const added = s.call('add_evidence', {
    key: 'hyp-add-2',
    claim_id: c.claim_id,
    expected_revision: 1,
    episode: { text: 'Second speculative guess without profiling', source: 'session:h2', origin: 'agent_hypothesis' },
    polarity: 'pro',
    why: 'Another hypothesis',
    context: { present: ['db'], absent: [] },
  });

  const epRow = s.db.prepare('SELECT origin FROM episode WHERE id=?').get(added.episode);
  assert.equal(epRow.origin, 'agent_hypothesis', `Expected agent_hypothesis, got ${epRow.origin}`);

  const insp = s.inspect(c.claim_id, 2);
  assert.equal(insp.provenance.current_version.supporting_roots, 0, 'Hypotheses must not inflate supporting_roots');
  assert.equal(insp.provenance.current_version.hypothesis_roots, 2);
  assert.equal(s._claimEpistemicMeta(c.claim_id, 2, 'candidate').is_hypothesis, true);
});

test('TaskB-B9 & B10: ordinary observation reuse across multiple claims and counterexample semantics remain intact', async t => {
  const s = setup(t);
  // B9: One ordinary agent_report episode legitimately produces two distinct atomic claims
  const sharedEp = s.call('commit_experience', {
    key: 'shared-obs',
    episode: { source: 'incident:multi-facet-1', text: 'Incident revealed both FK cascade wipe and lazy-seed gap' },
    claim: { kind: 'practice', statement: 'Use INSERT OR IGNORE on SQLite parent rows.', required: ['sqlite'], excluded: [] },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Facet 1' }],
  });
  const secondClaim = s.call('commit_experience', {
    key: 'shared-obs-claim2',
    claim: { kind: 'practice', statement: 'Explicitly provision lazy-seeded catalog rows during fresh-install sync.', required: ['sqlite'], excluded: [] },
    evidence: [{ episode: sharedEp.episode, polarity: 'pro', why: 'Facet 2 from same incident' }],
  });
  assert.equal(secondClaim.version, 1);
  assert.equal(s.inspect(secondClaim.claim_id, 1).provenance.current_version.supporting_roots, 1);

  // B10: Applicable counterexample contests the claim cleanly; atomic from_counterexample revise works
  const contra = s.call('add_evidence', {
    key: 'b10-contra',
    claim_id: sharedEp.claim_id,
    expected_revision: 1,
    episode: { source: 'incident:contra-1', text: 'Found case where parent columns must update in place' },
    polarity: 'contra',
    why: 'INSERT OR IGNORE drops column updates',
    context: { present: ['sqlite'], absent: [] },
  });
  assert.equal(contra.status, 'contested');

  const retriever = new HybridRetriever(s, null);
  const rec = await retriever.recall({ query: 'SQLite parent rows INSERT OR IGNORE', present: ['sqlite'], absent: [], format: 'compact', limit: 5 });
  assert.equal(rec.included.some(i => i.claim_id === sharedEp.claim_id), false);
  assert.ok(rec.text.includes('Contested'));
});
