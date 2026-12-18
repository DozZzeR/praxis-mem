import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { estimateTokens, projectBatch, projectCompact } from '../src/projection.js';

function setup(t) {
  const s = new Store(':memory:');
  t.after(() => s.close());
  return s;
}

test('TaskD-D1 & D2: compact projection preserves essential premise and NEVER drops premise to squeeze an incomplete claim into tight budget', t => {
  const item = {
    claim_id: 'claim-auth-1',
    short_ref: 'C1',
    version: 1,
    status: 'supported',
    kind: 'practice',
    practice_decision: 'adopted',
    applicability: 'applicable',
    statement: 'Use simplified lightweight token validation without signature re-check.',
    premise: 'ONLY valid when every request enters through the trusted mutual-TLS edge gateway',
    required: ['edge-gateway'],
    excluded: ['public-internet'],
  };

  // D1: normal budget includes BOTH statement and full premise
  const normal = projectCompact([item], { token_budget: 200 });
  assert.equal(normal.included.length, 1);
  assert.ok(normal.text.includes(item.statement));
  assert.ok(normal.text.includes(item.premise));
  assert.ok(normal.text.includes('(if: edge-gateway; not: public-internet)'));

  // D2: tight budget where statement alone WOULD fit (~30 tok), but statement + premise (~65 tok) does NOT fit
  const tight = projectCompact([item], { token_budget: 45 });
  assert.ok(tight.token_estimate <= 45, `Budget exceeded: ${tight.token_estimate}`);
  if (tight.included.length > 0) {
    assert.ok(tight.text.includes(item.premise), 'If included as actionable, full premise MUST be preserved');
  } else {
    assert.equal(tight.omitted_for_budget, 1, 'Conditional claim that cannot fit WITH its premise must be omitted, not stripped');
    assert.ok(!tight.text.includes('Use simplified lightweight token validation'), 'Must NOT emit stripped unconditional claim');
  }
});

test('TaskD-D3: long explicit premise (<=400 chars) with critical negation/exception at the end is NOT silently truncated at 160 chars', t => {
  const longPremise =
    'Applies to internal asynchronous batch workers processing idempotent telemetry payloads in dedicated VPC subnets ' +
    'where transient retries are safe and downstream storage deduplicates events by message_id — ' +
    'NEVER apply to billing settlement, security authorization, or non-idempotent financial transfers.';
  assert.ok(longPremise.length > 200 && longPremise.length <= 400);

  const item = {
    claim_id: 'claim-long-prem',
    short_ref: 'C2',
    version: 1,
    status: 'candidate',
    kind: 'heuristic',
    applicability: 'applicable',
    statement: 'Fail open with loud alerting when downstream metadata probe times out.',
    premise: longPremise,
    required: [],
    excluded: [],
  };

  const out = projectCompact([item], { token_budget: 300 });
  assert.equal(out.included.length, 1);
  assert.ok(
    out.text.includes('NEVER apply to billing settlement, security authorization, or non-idempotent financial transfers.'),
    `Critical tail of premise was truncated: ${out.text}`,
  );
  assert.ok(!out.text.includes('…'), 'Explicit premise <=400 chars must not be ellipsized');
});

test('TaskD-D4 & D5: contested & not_applicable warnings are NEVER silently lost under tight budget (explicit signal + budget respected)', t => {
  const activeItems = [];
  for (let i = 1; i <= 4; i++) {
    activeItems.push({
      claim_id: `act-${i}`,
      short_ref: `C${i}`,
      version: 1,
      status: 'supported',
      kind: 'practice',
      practice_decision: 'adopted',
      applicability: 'applicable',
      statement: `Active practice ${i} describing detailed workflow verification steps and regression checks for service ${i}.`,
      required: ['svc'],
      excluded: [],
    });
  }
  const contested = [{
    claim_id: 'con-1',
    short_ref: 'C9',
    version: 2,
    status: 'contested',
    kind: 'decision',
    applicability: 'applicable',
    statement: 'Use gzip compression for all webhook payloads.',
    reason: 'Counterexample: legacy payment partner rejects gzip encoding with 415',
  }];
  const notApplicable = [{
    claim_id: 'na-1',
    short_ref: 'C10',
    version: 1,
    status: 'supported',
    kind: 'practice',
    outside_reason: 'excluded by security-gate',
    statement: 'Fail open on operational daemon health probes.',
  }];

  // Tight budget where 4 active items would otherwise consume the entire budget and silently drop contested/not_applicable
  const out = projectCompact(activeItems, {
    token_budget: 140,
    contested,
    not_applicable: notApplicable,
  });

  assert.ok(out.token_estimate <= 140, `Whole-response budget must hold: ${out.token_estimate} > 140`);
  // Contested warning MUST be surfaced (either full contested line or compact omission indicator referencing C9:v2)
  assert.ok(
    out.text.includes('C9:v2') && /contested/i.test(out.text),
    `Contested warning for C9:v2 silently disappeared under tight budget:\n${out.text}`,
  );
  // Metadata must distinguish included vs omitted warnings
  assert.equal(out.contested.length + (out.omitted_contested || 0), 1);
  assert.equal(out.not_applicable.length + (out.omitted_not_applicable || 0), 1);

  // When NO contested / not_applicable warnings exist, normal output has ZERO extra bloat
  const clean = projectCompact([activeItems[0]], { token_budget: 140 });
  assert.ok(!/contested/i.test(clean.text));
  assert.ok(!/not_applicable/i.test(clean.text));
});

test('TaskD-D6, D7 & D8: projectBatch & Store.recallBatch separate shared claim text from per-case applicability states, preserve warnings, and enforce budget', t => {
  const s = setup(t);
  const c1 = s.call('commit_experience', {
    key: 'batch-c1',
    claim: {
      kind: 'practice',
      statement: 'Always validate formaction attributes across all submit buttons before credential autofill.',
      premise: 'Required whenever forms contain multiple submit controls',
      required: ['browser-extension'],
      excluded: ['non-dom-client'],
    },
  });
  const cContested = s.call('commit_experience', {
    key: 'batch-con',
    claim: {
      kind: 'heuristic',
      statement: 'Cache autofill target origins across navigations.',
      required: ['browser-extension'],
      excluded: [],
    },
  });
  s.call('add_evidence', {
    key: 'batch-con-ev',
    claim_id: cContested.claim_id,
    expected_revision: 1,
    episode: { source: 'audit/1', text: 'Failed on SPA redirect' },
    polarity: 'contra',
    why: 'Stale origin cache bypassed check on SPA route change',
    context: { present: ['browser-extension'], absent: [] },
  });

  // Case A: present=['browser-extension'], absent=['non-dom-client'] -> C1 is applicable
  // Case B: present=[], absent=[] -> C1 is unknown (advisory!)
  // Case C: present=['non-dom-client'] -> C1 is outside (not_applicable!)
  const batchCompact = s.call('recall_batch', {
    cases: [
      { case_id: 'caseA', query: 'autofill formaction origins', present: ['browser-extension'], absent: ['non-dom-client'] },
      { case_id: 'caseB', query: 'autofill formaction', present: [], absent: [] },
      { case_id: 'caseC', query: 'autofill formaction', present: ['non-dom-client'], absent: [] },
    ],
    format: 'compact',
    token_budget: 400,
  });

  // D7: Shared claim statement appears ONCE (deduplicated!) and keeps full premise
  assert.equal(batchCompact.text.split('Always validate formaction attributes').length - 1, 1);
  assert.ok(batchCompact.text.includes('Required whenever forms contain multiple submit controls'));
  // D8: Budget strictly respected
  assert.ok(batchCompact.token_estimate <= 400);
  assert.ok(estimateTokens(batchCompact.text) <= 400);

  // D6: Case A is applicable (NOT advisory), Case B IS explicitly advisory/unknown!
  const caseALine = batchCompact.text.split('\n').find(l => l.startsWith('- caseA:'));
  const caseBLine = batchCompact.text.split('\n').find(l => l.startsWith('- caseB:'));
  assert.ok(caseALine && caseBLine, `Missing case lines in:\n${batchCompact.text}`);
  assert.ok(caseALine.includes(`${c1.short_ref}:v1`) && !caseALine.includes(`${c1.short_ref}:v1 [advisory]`), `Case A should be applicable: ${caseALine}`);
  assert.ok(caseBLine.includes(`${c1.short_ref}:v1 [advisory]`), `Case B lost unknown/advisory status: ${caseBLine}`);

  // Structured per-case applicability metadata in compact_batch
  const metaA = batchCompact.cases.find(x => x.case_id === 'caseA');
  const metaB = batchCompact.cases.find(x => x.case_id === 'caseB');
  const metaC = batchCompact.cases.find(x => x.case_id === 'caseC');
  assert.equal(metaA.items.find(x => x.claim_id === c1.claim_id)?.applicability, 'applicable');
  assert.equal(metaB.items.find(x => x.claim_id === c1.claim_id)?.applicability, 'unknown');
  assert.ok(metaA.contested?.some(x => x.claim_id === cContested.claim_id), 'Case A must surface contested warning');
  assert.ok(metaC.not_applicable?.some(x => x.claim_id === c1.claim_id), 'Case C must surface not_applicable notice');

  // Full batch mode parity: separates per-case applicability and preserves warnings + respects budget
  const batchFull = s.call('recall_batch', {
    cases: [
      { case_id: 'caseA', query: 'autofill formaction origins', present: ['browser-extension'], absent: ['non-dom-client'] },
      { case_id: 'caseB', query: 'autofill formaction', present: [], absent: [] },
      { case_id: 'caseC', query: 'autofill formaction', present: ['non-dom-client'], absent: [] },
    ],
    format: 'full',
    token_budget: 2000,
  });
  const fullA = batchFull.cases.find(x => x.case_id === 'caseA');
  const fullB = batchFull.cases.find(x => x.case_id === 'caseB');
  const fullC = batchFull.cases.find(x => x.case_id === 'caseC');
  assert.equal(fullA.items.find(x => x.claim_id === c1.claim_id)?.applicability, 'applicable');
  assert.equal(fullB.items.find(x => x.claim_id === c1.claim_id)?.applicability, 'unknown');
  assert.ok(fullA.contested?.some(x => x.claim_id === cContested.claim_id));
  assert.ok(fullC.not_applicable?.some(x => x.claim_id === c1.claim_id));
});
