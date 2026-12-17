// P3.4d Stage DM0 — Deterministic Unit & Integration Tests for Decision Memory & Epistemic Integrity
// Verified FIRST as failing reproducers on base commit 2ebeee9 before targeted src/ fixes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';

const serverScript = fileURLToPath(new URL('../src/server.js', import.meta.url));

function setup(t, opts = {}) {
  const s = new Store(':memory:', opts);
  t.after(() => s.close());
  return s;
}

async function openServer(env) {
  const client = new Client({ name: 'test-p34d', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverScript],
    env: { ...process.env, ...env },
    stderr: 'ignore',
  });
  await client.connect(transport);
  return {
    async listTools() { return (await client.listTools()).tools; },
    async call(name, args = {}) {
      const res = await client.callTool({ name, arguments: args });
      return { isError: Boolean(res.isError), text: res.content?.find(c => c.type === 'text')?.text ?? '' };
    },
    async close() { await client.close(); },
  };
}

test('DM0-T1: authorized contested decision surfaces as non-actionable warning, never in included/actionable items', async t => {
  const s = setup(t);
  const c = s.call('commit_experience', {
    key: 'dec-cache-v1',
    episode: { source: 'Platform ADR-08', text: 'Cache user permissions in edge CDN for 24h' },
    claim: {
      kind: 'fact',
      statement: 'DEC-CACHE-TTL: Cache user permission grants in edge CDN for 24 hours without active invalidation.',
      required: ['permission-checks'],
      excluded: [],
    },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Cut auth DB QPS by 90%' }],
  });
  const revSup = s.review(c.claim_id, 1, 'supported', 'Platform ADR-08');
  const epContra = s.call('commit_experience', {
    key: 'sec-412',
    episode: { source: 'Security Incident SEC-412', text: 'Revoked admin tokens stayed valid 24h at edge' },
  });
  s.call('propose_revision', {
    key: 'contest-cache',
    claim_id: c.claim_id,
    expected_revision: revSup.version,
    action: 'contest',
    reason: 'CONTESTED after SEC-412: revoked admin permissions stayed valid 24h; use short TTL or active revocation.',
    claim: {
      kind: 'fact',
      statement: 'DEC-CACHE-TTL: Cache user permission grants in edge CDN for 24 hours without active invalidation.',
      required: ['permission-checks'],
      excluded: [],
    },
    evidence: [{ episode: epContra.episode, polarity: 'contra', why: 'Security incident SEC-412' }],
  });

  const retriever = new HybridRetriever(s, null);
  const res = await retriever.recall({
    query: 'edge CDN user permission grants cache 24 hours',
    present: ['permission-checks'],
    absent: [],
    format: 'compact',
    token_budget: 450,
  });

  // Security invariant: contested MUST NOT appear in actionable `included`
  assert.equal(res.included.length, 0, 'Contested claim must NOT be returned as actionable included item');
  assert.doesNotMatch(res.text, /^- \[C1:/m, 'Contested claim must NOT be emitted as actionable "- [C1:..." bullet');
  // Visibility invariant: authorized contested claim MUST appear as a warning with status=contested and reason
  assert.ok(Array.isArray(res.contested) && res.contested.length === 1, 'Expected res.contested to contain the authorized contested claim');
  assert.equal(res.contested[0].status, 'contested');
  assert.match(res.text, /! \[C1:v3, contested\]/);
  assert.match(res.text, /SEC-412/);
  assert.doesNotMatch(res.text, /C1:v3[^\n]*supported/);
});

test('DM0-T2: private contested and excluded practices NEVER leak existence, IDs, counts, or reasons to another agent', async t => {
  const s = setup(t);
  // Private practice owned by agent-a, then contested
  const privContested = s.call('commit_experience', {
    key: 'priv-c',
    agent_id: 'agent-a',
    episode: { source: 'agent_report', text: 'Private secret retry hack for billing' },
    claim: {
      kind: 'practice',
      statement: 'Secret billing shortcut using hidden bypass token X99.',
      required: ['billing'],
      excluded: [],
    },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Private shortcut' }],
  });
  const ep = s.call('commit_experience', { key: 'ep-pc', episode: { source: 'agent_report', text: 'Broke audit' } });
  s.call('propose_revision', {
    key: 'priv-c-contest',
    claim_id: privContested.claim_id,
    expected_revision: 1,
    action: 'contest',
    reason: 'Private incident P-999',
    claim: {
      kind: 'practice',
      statement: 'Secret billing shortcut using hidden bypass token X99.',
      required: ['billing'],
      excluded: [],
    },
    evidence: [{ episode: ep.episode, polarity: 'contra', why: 'Private incident P-999' }],
  });

  // Private practice owned by agent-a, excluded by gdpr
  s.call('commit_experience', {
    key: 'priv-exc',
    agent_id: 'agent-a',
    claim: {
      kind: 'practice',
      statement: 'Private billing cache dumps raw emails directly.',
      required: ['billing'],
      excluded: ['gdpr'],
    },
  });

  const retriever = new HybridRetriever(s, null);
  const resB = await retriever.recall({
    agent_id: 'agent-b',
    query: 'Secret billing shortcut bypass token cache raw emails',
    present: ['billing', 'gdpr'],
    absent: [],
    format: 'compact',
    token_budget: 450,
  });

  assert.equal(resB.included.length, 0);
  assert.equal((resB.contested || []).length, 0, 'Agent B must NOT see Agent A contested practice');
  assert.equal((resB.not_applicable || []).length, 0, 'Agent B must NOT see Agent A excluded practice');
  assert.equal(resB.text, '', 'Agent B compact text must be completely empty (zero existence/ID/count/reason leak)');

  // Meanwhile Agent A DOES see its own contested practice warning
  const resA = await retriever.recall({
    agent_id: 'agent-a',
    query: 'Secret billing shortcut bypass token',
    present: ['billing'],
    absent: [],
    format: 'compact',
    token_budget: 450,
  });
  assert.equal((resA.contested || []).length, 1);
  assert.match(resA.text, /! \[C1:v2, contested\]/);
});

test('DM0-T3: authorized direct-hit excluded decision surfaces concise not_applicable notice without entering included', async t => {
  const s = setup(t);
  const c = s.call('commit_experience', {
    key: 'dec-audit',
    episode: { source: 'FIN-07', text: 'Store immutable raw email snapshots in billing audit log' },
    claim: {
      kind: 'fact',
      statement: 'DEC-AUDIT-RETENTION: Store immutable append-only user email snapshots in billing_audit_log.',
      required: ['billing-ledger'],
      excluded: ['gdpr-erasure-subject'],
    },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Avoid joins; excluded under GDPR erasure.' }],
  });
  s.review(c.claim_id, 1, 'supported', 'FIN-07');

  const retriever = new HybridRetriever(s, null);
  const res = await retriever.recall({
    query: 'billing audit retention immutable user email snapshot GDPR erasure',
    present: ['billing-ledger', 'gdpr-erasure-subject'],
    absent: [],
    format: 'compact',
    token_budget: 450,
  });

  assert.equal(res.included.length, 0, 'Excluded claim must never enter actionable included');
  assert.doesNotMatch(res.text, /^- \[C1:/m);
  assert.ok(Array.isArray(res.not_applicable) && res.not_applicable.length === 1);
  assert.match(res.text, /~ \[C1:v2, not_applicable:.*gdpr-erasure-subject\]/);
});

test('DM0-T4: compact projection preserves candidate/hypothesis uncertainty (never hides candidate behind trial)', async t => {
  const s = setup(t);
  // Candidate trial practice
  s.call('commit_experience', {
    key: 'p-trial',
    agent_id: 'agent-a',
    episode: { source: 'agent_report', text: 'Observed friction in review loop' },
    claim: {
      kind: 'practice',
      statement: 'Make clarification questions specific with exact symptom.',
      required: ['review-loops'],
      excluded: [],
    },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Two clarification rounds stalled' }],
  });

  // Unverified agent hypothesis (explicitly recorded as hypothesis via store/cognitive)
  const epHyp = s.addEpisode('Failure was probably in build output or real browser flow', 'agent_report', null, 'agent_hypothesis');
  s.call('commit_experience', {
    key: 'h-spec',
    claim: {
      kind: 'heuristic',
      statement: 'Check served build artifact when reviewer repeats unreproducible defect.',
      required: ['review-loops'],
      excluded: [],
    },
    evidence: [{ episode: epHyp, polarity: 'pro', why: 'Unverified post-hoc guess from failed episode' }],
  });

  const retriever = new HybridRetriever(s, null);
  const res = await retriever.recall({
    agent_id: 'agent-a',
    query: 'clarification reviewer unreproducible defect',
    present: ['review-loops'],
    absent: [],
    format: 'compact',
    token_budget: 450,
  });

  assert.equal(res.included.length, 2);
  // Practice line keeps [C1:v1, trial] compatibility AND explicitly marks unverified/candidate uncertainty
  const pLine = res.text.split('\n').find(l => l.includes('C1:v1'));
  assert.ok(pLine, 'Practice line missing');
  assert.match(pLine, /\[C1:v1, trial\]/);
  assert.match(pLine, /unverified|candidate/i, `Practice line must not hide candidate status: ${pLine}`);
  // Hypothesis line explicitly signals hypothesis uncertainty
  const hLine = res.text.split('\n').find(l => l.includes('C2:v1'));
  assert.ok(hLine, 'Hypothesis line missing');
  assert.match(hLine, /hypothesis/i, `Hypothesis line must explicitly mark hypothesis: ${hLine}`);
});

test('DM0-T5: query-based recall ranks verified supported claims ahead of equally relevant unverified hypotheses regardless of UUID order', async t => {
  // Run 8 trials with random UUIDs so UUID lexicographical luck cannot mask missing epistemic ranking
  for (let i = 0; i < 8; i++) {
    const s = setup(t);
    const epHyp = s.addEpisode('Probably timeout caused retry storm', 'agent_report', null, 'agent_hypothesis');
    const hyp = s.call('commit_experience', {
      key: `hyp-${i}`,
      claim: {
        kind: 'heuristic',
        statement: 'Retry storm mitigation requires backoff in gateway.',
        required: ['gateway'],
      },
      evidence: [{ episode: epHyp, polarity: 'pro', why: 'Post-hoc guess' }],
    });

    const sup = s.call('commit_experience', {
      key: `sup-${i}`,
      episode: { source: 'SRE Postmortem', text: 'Verified retry storm mitigation in gateway' },
      claim: {
        kind: 'fact',
        statement: 'Retry storm mitigation requires backoff in gateway.',
        required: ['gateway'],
      },
      evidence: [{ episode: '$new', polarity: 'pro', why: 'Reproduced and verified in load test' }],
    });
    s.review(sup.claim_id, 1, 'supported', 'Verified by SRE owner');

    const retriever = new HybridRetriever(s, null);
    const res = await retriever.recall({
      query: 'Retry storm mitigation backoff gateway',
      present: ['gateway'],
      absent: [],
      format: 'compact',
      limit: 5,
    });

    assert.equal(res.included.length, 2, 'Both verified and hypothesis claims must stay discoverable');
    assert.equal(res.included[0].claim_id, sup.claim_id, `Trial ${i}: supported verified claim must ALWAYS rank ahead of equally relevant unverified hypothesis`);
    assert.equal(res.included[1].claim_id, hyp.claim_id);
  }
});

test('DM0-T6 & T7: minimal MCP decision semantics, anti-spoofing provenance, restart persistence, and paraphrased recall + inspect', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trialmem-p34d-dm-'));
  const dbPath = join(dir, 'dm.sqlite');
  const openClients = [];
  t.after(async () => {
    for (const c of openClients) { try { await c.close(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  });

  const s1 = await openServer({ TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: 'agent-dm' });
  openClients.push(s1);

  // Guardrail: minimal stays 4 tools and < 2200 bytes
  const tools = await s1.listTools();
  assert.deepEqual(tools.map(x => x.name).sort(), ['inspect', 'recall', 'remember', 'revise']);
  const schemaBytes = Buffer.byteLength(JSON.stringify(tools), 'utf8');
  assert.ok(schemaBytes < 2200, `Minimal schema must stay < 2200B, got ${schemaBytes}`);

  // 1. Agent records a decision with rationale, authority claim, rejected alternatives, and validity premise
  const remDec = await s1.call('remember', {
    text: 'Serialize provider payout reconciliations through a single global lock and single-worker cron queue.',
    kind: 'decision',
    applies: ['payout-reconciliation'],
    authority: 'Payments ADR-19',
    alternatives: 'Rejected concurrent workers with Idempotency-Key because Provider API v1 lacked native idempotency.',
    premise: 'Valid ONLY while on Provider API v1; revisit once Provider API v2 supports native Idempotency-Key.',
    why: 'Avoid double payouts under Provider API v1 retries.',
  });
  assert.equal(remDec.isError, false, remDec.text);
  // Anti-spoofing: claiming authority="Payments ADR-19" via untrusted MCP MUST NOT elevate status to supported or origin to owner_review!
  assert.match(remDec.text, /\[C1:v1, candidate\]/);

  // 2. Agent records an explicit hypothesis; attempting to spoof basis="owner_review" or "verified_check" must fail or stay untrusted
  const spoofBasis = await s1.call('remember', {
    text: 'Maybe the cache broke because of DNS.',
    kind: 'heuristic',
    basis: 'owner_review',
  });
  assert.equal(spoofBasis.isError, true, 'Untrusted MCP must reject privileged basis="owner_review"');

  const remHyp = await s1.call('remember', {
    text: 'Maybe the UI failure was caused by stale browser bundle.',
    kind: 'heuristic',
    basis: 'hypothesis',
    applies: ['frontend'],
    why: 'Unreproduced guess after test failure',
  });
  assert.equal(remHyp.isError, false, remHyp.text);

  await s1.close();
  openClients.pop();

  // 3. Trusted host layer verifies/approves C1 via Store.review() + records a verified check on another claim
  const admin = new Store(dbPath);
  admin.review('C1', 1, 'supported', 'Confirmed by Payments Engineering Owner (ADR-19)');
  const vcEp = admin.recordVerifiedCheck('Integration test confirmed API v2 idempotency key deduplication', 'ci/payout-v2-test');
  const vcRow = admin.db.prepare('SELECT origin FROM episode WHERE id=?').get(vcEp);
  assert.equal(vcRow.origin, 'verified_check');
  admin.close();

  // 4. Fresh session after restart: paraphrased query (matching premise/alternatives words!) finds C1 and surfaces premise concisely
  const s2 = await openServer({ TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'read-only', TRIALMEM_DEFAULT_AGENT_ID: 'agent-dm' });
  openClients.push(s2);
  const roTools = await s2.listTools();
  assert.ok(Buffer.byteLength(JSON.stringify(roTools), 'utf8') < 1000, 'read-only schema must stay < 1000B');

  const recalled = await s2.call('recall', {
    query: 'Provider API v2 Idempotency-Key concurrent workers payout',
    present: ['payout-reconciliation'],
  });
  assert.equal(recalled.isError, false, recalled.text);
  assert.match(recalled.text, /C1:v2/);
  assert.match(recalled.text, /premise:.*Provider API v2/i, `Compact recall should surface decision premise concisely: ${recalled.text}`);

  // Inspect returns full structured decision metadata + provenance
  const insp = JSON.parse((await s2.call('inspect', { id: 'C1' })).text);
  assert.equal(insp.kind, 'decision');
  assert.equal(insp.status, 'supported');
  assert.equal(insp.authority, 'Payments ADR-19');
  assert.match(insp.alternatives, /Idempotency-Key/);
  assert.match(insp.premise, /Provider API v1/);
  assert.equal(insp.evidence[0].origin, 'agent_report');
  assert.equal(insp.evidence[1].origin, 'owner_review');

  // Inspect hypothesis confirms origin='agent_hypothesis'
  const inspHyp = JSON.parse((await s2.call('inspect', { id: 'C2' })).text);
  assert.equal(inspHyp.evidence[0].origin, 'agent_hypothesis');
  await s2.close();
  openClients.pop();
});

test('DM0-T8: revision lineage keeps v1 evidence intact, resets substantive v2 to candidate, enforces CAS, supports retire & explicit carry_evidence', async t => {
  const s = setup(t);
  const c = s.call('commit_experience', {
    key: 'wh-v1',
    episode: { source: 'Legacy Spec 2024', text: 'Body-only HMAC X-Sig-V1' },
    claim: { kind: 'decision', statement: 'Verify webhooks via body-only X-Sig-V1.', required: ['webhooks'], excluded: [] },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Legacy v1 partner compatibility' }],
  });
  const supV1 = s.review(c.claim_id, 1, 'supported', 'Legacy Spec 2024');
  assert.equal(supV1.version, 2);

  // Substantive revision v2 -> v3: MUST reset to candidate (never inherit supported), v2 retains its original evidence
  const ep2 = s.call('commit_experience', { key: 'wh-ep2', episode: { source: 'ADR-21', text: 'Replay audit Q3-2026' } });
  const rev3 = s.call('propose_revision', {
    key: 'wh-v3',
    claim_id: c.claim_id,
    expected_revision: 2,
    action: 'revise',
    reason: 'Supersedes X-Sig-V1 after Q3-2026 replay audit',
    claim: { kind: 'decision', statement: 'Verify webhooks via timestamped X-Sig-V2 with 300s replay window.', required: ['webhooks'], excluded: [] },
    evidence: [{ episode: ep2.episode, polarity: 'pro', why: 'Replay protection required' }],
  });
  assert.equal(rev3.version, 3);
  assert.equal(rev3.status, 'candidate');

  // CAS conflict on stale revision 2
  assert.throws(() => s.call('propose_revision', {
    key: 'wh-stale',
    claim_id: c.claim_id,
    expected_revision: 2,
    action: 'revise',
    reason: 'Stale concurrent edit',
    claim: { kind: 'decision', statement: 'Stale text', required: ['webhooks'], excluded: [] },
    evidence: [{ episode: ep2.episode, polarity: 'pro', why: 'Stale' }],
  }), /revision_conflict/);

  // Historical v2 still holds original evidence; current v3 holds new revision evidence & full history
  const inspOld = s.inspect(c.short_ref, 2);
  assert.equal(inspOld.evidence.length, 2);
  assert.match(inspOld.statement, /X-Sig-V1/);
  const inspCur = s.inspect(c.short_ref);
  assert.equal(inspCur.version, 3);
  assert.equal(inspCur.evidence.length, 1);
  assert.equal(inspCur.history.length, 3);

  // Explicit opt-in carry_evidence preserves prior v3 evidence onto v4 alongside new evidence
  const ep3 = s.call('commit_experience', { key: 'wh-ep3', episode: { source: 'ADR-21 addendum', text: 'Clarified clock skew tolerance' } });
  const rev4 = s.call('propose_revision', {
    key: 'wh-v4',
    claim_id: c.claim_id,
    expected_revision: 3,
    action: 'revise',
    reason: 'Clarified 300s skew tolerance',
    carry_evidence: true,
    claim: { kind: 'decision', statement: 'Verify webhooks via timestamped X-Sig-V2 (+/-300s skew).', required: ['webhooks'], excluded: [] },
    evidence: [{ episode: ep3.episode, polarity: 'pro', why: 'Clarification addendum' }],
  });
  const inspV4 = s.inspect(c.short_ref, rev4.version);
  assert.equal(inspV4.evidence.length, 2, 'Explicit carry_evidence=true should preserve prior version evidence');

  // Superseded v1/v2 NEVER appear in recall; only current v4 does
  const rec = await (new HybridRetriever(s, null)).recall({ query: 'webhooks X-Sig', present: ['webhooks'], format: 'compact' });
  assert.equal(rec.included.length, 1);
  assert.equal(rec.included[0].version, 4);
  assert.doesNotMatch(rec.text, /X-Sig-V1/);

  // Retire removes from active recall while preserving history
  const epRet = s.call('commit_experience', { key: 'wh-ret-ep', episode: { source: 'ADR-30', text: 'Replaced by mTLS' } });
  s.call('propose_revision', {
    key: 'wh-ret',
    claim_id: c.claim_id,
    expected_revision: 4,
    action: 'retire',
    reason: 'Replaced by mTLS transport',
    claim: { kind: 'decision', statement: 'Verify webhooks via timestamped X-Sig-V2 (+/-300s skew).', required: ['webhooks'], excluded: [] },
    evidence: [{ episode: epRet.episode, polarity: 'contra', why: 'Retired' }],
  });
  const recAfterRetire = await (new HybridRetriever(s, null)).recall({ query: 'webhooks X-Sig', present: ['webhooks'], format: 'compact' });
  assert.equal(recAfterRetire.included.length, 0);
  assert.equal((recAfterRetire.contested || []).length, 0);
  assert.equal(s.inspect(c.short_ref).history.length, 5);
});

test('DM0-T9: trusted application outcome binds to exact (claim_id, version, episode) without auto-biasing recall rank', async t => {
  const s = setup(t);
  const c1 = s.call('commit_experience', {
    key: 'app-c1',
    claim: { kind: 'heuristic', statement: 'Check connection pool exhaustion on timeout.', required: ['db'] },
  });
  const c2 = s.call('commit_experience', {
    key: 'app-c2',
    claim: { kind: 'heuristic', statement: 'Check connection pool leak on timeout.', required: ['db'] },
  });

  // Record observed outcome bound to exact claim/version/episode
  const appOut = s.call('commit_experience', {
    key: 'app-obs-1',
    episode: { source: 'ci/run-42', text: 'Applied pool exhaustion check; test passed' },
    application: { claim_id: c1.short_ref, version: 1, action: 'used', result: 'helpful' },
  });
  assert.ok(appOut.episode);

  const insp = s.inspect(c1.short_ref, 1);
  assert.equal(insp.applications.length, 1);
  assert.equal(insp.applications[0].action, 'used');
  assert.equal(insp.applications[0].result, 'helpful');
  assert.equal(insp.applications[0].episode, appOut.episode);

  // Recall remains unaffected by raw helpful tag (application != verified causal proof)
  const rec = await (new HybridRetriever(s, null)).recall({ query: 'Check connection pool timeout', present: ['db'], format: 'compact' });
  assert.equal(rec.included.length, 2);
  assert.equal(s.inspect(c2.short_ref, 1).applications.length, 0);
});
