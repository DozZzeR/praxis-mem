import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.js';

const serverScript = fileURLToPath(new URL('../src/server.js', import.meta.url));

async function openServer(env) {
  const client = new Client({ name: 'test-p31', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverScript],
    env: { ...process.env, ...env },
    stderr: 'ignore',
  });
  await client.connect(transport);
  return {
    client,
    async listTools() {
      return (await client.listTools()).tools;
    },
    async call(name, args = {}) {
      const res = await client.callTool({ name, arguments: args });
      return { isError: Boolean(res.isError), text: res.content?.find(c => c.type === 'text')?.text ?? '' };
    },
    async close() {
      await client.close();
    },
  };
}

test('P3.1.1 trusted server identity: own practices survive restart, other agent isolated, spoofing rejected', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trialmem-p31-id-'));
  const dbPath = join(dir, 'id.sqlite');
  const openClients = [];
  t.after(async () => {
    for (const c of openClients) {
      try { await c.close(); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  });

  // Seed one shared scope
  const seed = new Store(dbPath);
  seed.createScope({ id: 'sc-dev', slug: 'development', description: 'Engineering conventions' });
  seed.close();

  // 1. Agent A in minimal profile saves a private practice and a shared fact without passing agent_id
  let srvA = await openServer({ TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: 'agent-a' });
  openClients.push(srvA);

  const remPractice = await srvA.call('remember', {
    text: 'Always verify null vs omitted fields before writing API patch handlers.',
    kind: 'practice',
    applies: ['api'],
    topic: 'development',
    why: 'Learned after patch bug',
  });
  assert.equal(remPractice.isError, false, remPractice.text);
  assert.match(remPractice.text, /\[C1:v1, candidate\]/);

  const remShared = await srvA.call('remember', {
    text: 'Service health endpoint is GET /healthz.',
    kind: 'fact',
    applies: ['api'],
    topic: 'development',
  });
  assert.equal(remShared.isError, false, remShared.text);
  assert.match(remShared.text, /\[C2:v1, candidate\]/);

  // Close & restart server for Agent A (simulating fresh session after restart)
  await srvA.close();
  openClients.pop();

  // 2. After restart, Agent A retrieves its own practice cleanly WITHOUT passing agent_id
  const srvA2 = await openServer({ TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: 'agent-a' });
  openClients.push(srvA2);
  const recA = await srvA2.call('recall', { query: 'null omitted patch handlers', present: ['api'] });
  assert.equal(recA.isError, false);
  assert.match(recA.text, /C1:v1/);
  assert.match(recA.text, /verify null vs omitted/);

  // Scope list for Agent A shows claims=2 (both practice + shared fact)
  const scopesA = await srvA2.call('recall', {});
  assert.match(scopesA.text, /claims=2/);
  await srvA2.close();
  openClients.pop();

  // 3. Agent B on the SAME DB sees shared fact C2, NEVER sees Agent A's private practice C1!
  const srvB = await openServer({ TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: 'agent-b' });
  openClients.push(srvB);
  const recB = await srvB.call('recall', { query: 'null omitted patch handlers', present: ['api'] });
  assert.equal(recB.isError, false);
  assert.doesNotMatch(recB.text, /C1:v1|verify null vs omitted/);

  const recBShared = await srvB.call('recall', { query: 'health endpoint', present: ['api'] });
  assert.match(recBShared.text, /healthz/);

  // Agent B scope count shows ONLY 1 claim (shared fact), NOT Agent A's private practice!
  const scopesB = await srvB.call('recall', {});
  assert.match(scopesB.text, /claims=1/);

  // Agent B cannot inspect or revise Agent A's private practice by short ref C1
  const inspB = await srvB.call('inspect', { id: 'C1' });
  assert.equal(inspB.isError, true);
  assert.match(inspB.text, /practice_access_denied/);

  const revB = await srvB.call('revise', { id: 'C1', reason: 'Attempt tamper', text: 'Tampered' });
  assert.equal(revB.isError, true);
  assert.match(revB.text, /practice_access_denied/);
  await srvB.close();
  openClients.pop();

  // 4. Full profile spoofing test: Agent B trying to pass agent_id="agent-a" is REJECTED across tools
  const srvBFull = await openServer({ TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'full', TRIALMEM_DEFAULT_AGENT_ID: 'agent-b' });
  openClients.push(srvBFull);
  const spoofRecall = await srvBFull.call('recall', { query: 'patch', agent_id: 'agent-a', present: ['api'] });
  assert.equal(spoofRecall.isError, true);
  assert.match(spoofRecall.text, /agent_identity_override_forbidden/);

  const spoofProfile = await srvBFull.call('get_profile', { agent_id: 'agent-a', present: ['api'] });
  assert.equal(spoofProfile.isError, true);
  assert.match(spoofProfile.text, /agent_identity_override_forbidden/);

  // Full profile consistent visibility: list_scopes, search_scopes, recall, review_queue all hide C1 from Agent B
  const lsB = JSON.parse((await srvBFull.call('list_scopes', {})).text);
  assert.equal(lsB.items[0].claim_count, 1);
  const rqB = JSON.parse((await srvBFull.call('review_queue', {})).text);
  assert.equal(rqB.length, 1);
  assert.match(rqB[0].statement, /healthz/);
  await srvBFull.close();
  openClients.pop();
});

test('P3.1.2-P3.1.5 cognitive profiles, compact schema size, revision history, and scope ergonomics', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trialmem-p31-cog-'));
  const dbPath = join(dir, 'cog.sqlite');
  const openClients = [];
  t.after(async () => {
    for (const c of openClients) {
      try { await c.close(); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  });

  // Seed multi-branch scope hierarchy including an ambiguous alias/slug
  const seed = new Store(dbPath);
  const scDev = seed.createScope({ id: 'sc-dev', slug: 'development', description: 'Engineering topics' });
  seed.createScope({ id: 'sc-api-a', parent_id: scDev.id, slug: 'api', description: 'Internal API guidelines', aliases: ['rest'] });
  const scOps = seed.createScope({ id: 'sc-ops', slug: 'operations', description: 'Ops runbooks' });
  seed.createScope({ id: 'sc-api-b', parent_id: scOps.id, slug: 'api', description: 'Gateway API operations' });
  seed.createScope({ id: 'sc-vault', parent_id: scOps.id, slug: 'cold_vault', description: 'Pelican archive retention', aliases: ['pelican archive'] });
  seed.close();

  // 1. Check read-only profile exposes ONLY 2 tiny tools and blocks writes
  const ro = await openServer({ TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'read-only', TRIALMEM_DEFAULT_AGENT_ID: 'agent-x' });
  openClients.push(ro);
  const roTools = await ro.listTools();
  assert.deepEqual(roTools.map(x => x.name).sort(), ['inspect', 'recall']);
  assert.ok(Buffer.byteLength(JSON.stringify(roTools), 'utf8') < 1000, 'read-only schema should be < 1000 bytes');
  const roWrite = await ro.call('remember', { text: 'Should fail' });
  assert.equal(roWrite.isError, true);
  assert.match(roWrite.text, /unknown_tool/);
  await ro.close();
  openClients.pop();

  // 2. Check minimal profile exposes ONLY 4 tiny tools (< 2200 bytes)
  const min = await openServer({ TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: 'agent-x' });
  openClients.push(min);
  const minTools = await min.listTools();
  assert.deepEqual(minTools.map(x => x.name).sort(), ['inspect', 'recall', 'remember', 'revise']);
  const minBytes = Buffer.byteLength(JSON.stringify(minTools), 'utf8');
  assert.ok(minBytes < 2200, `minimal schema should be < 2200 bytes, got ${minBytes}`);

  // 3. Remember with natural path "development/api" and alias "pelican archive"
  const r1 = await min.call('remember', {
    text: 'V1 retryable codes are 429, 502, 503, 504.',
    kind: 'fact',
    applies: ['vortex', 'v1'],
    excludes: ['v2'],
    topic: 'development/api',
    why: 'Observed from v1 integration test',
  });
  assert.equal(r1.isError, false, r1.text);
  assert.match(r1.text, /\[C1:v1, candidate\]/);
  assert.match(r1.text, /development\/api/);

  const r2 = await min.call('remember', {
    text: 'Immutable retention is 420 days with WORM lock.',
    kind: 'fact',
    applies: ['ops'],
    topic: 'pelican archive',
  });
  assert.equal(r2.isError, false, r2.text);
  assert.match(r2.text, /operations\/cold_vault/);

  // 4. Natural scope resolution: alias works, path works, ambiguous slug lists candidates, unknown strict scope errors (does NOT leak global!)
  const byAlias = await min.call('recall', { scope: 'pelican archive', present: ['ops'] });
  assert.equal(byAlias.isError, false);
  assert.match(byAlias.text, /420 days/);

  const ambig = await min.call('recall', { scope: 'api' });
  assert.equal(ambig.isError, false);
  assert.match(ambig.text, /Ambiguous scope/);
  assert.match(ambig.text, /development\/api/);
  assert.match(ambig.text, /operations\/api/);

  const unknownStrict = await min.call('recall', { scope: 'nonexistent-xyz' });
  assert.equal(unknownStrict.isError, true);
  assert.match(unknownStrict.text, /unknown_scope/);
  assert.doesNotMatch(unknownStrict.text, /420 days/);

  // 5. Revise with version pinning + full history preservation
  const rev1 = await min.call('revise', {
    id: 'C1:v1',
    reason: 'Post-incident policy: drop 502 from v1 retryable codes',
    text: 'V1 retryable codes are ONLY 429, 503, 504 (not 502).',
  });
  assert.equal(rev1.isError, false, rev1.text);
  assert.match(rev1.text, /Revised \[C1:v2, candidate\]/);

  // Stale pinned ref C1:v1 MUST fail with revision_conflict
  const staleRev = await min.call('revise', {
    id: 'C1:v1',
    reason: 'Stale edit attempt',
    text: 'Should be rejected',
  });
  assert.equal(staleRev.isError, true);
  assert.match(staleRev.text, /revision_conflict/);

  // Inspect preserves exact historical v1 snapshot and v2 snapshot with provenance
  const inspV1 = JSON.parse((await min.call('inspect', { id: 'C1:v1' })).text);
  assert.equal(inspV1.version, 1);
  assert.equal(inspV1.current, false);
  assert.match(inspV1.statement, /502/);
  assert.equal(inspV1.evidence[0].origin, 'agent_report');

  const inspV2 = JSON.parse((await min.call('inspect', { id: 'C1' })).text);
  assert.equal(inspV2.version, 2);
  assert.equal(inspV2.status, 'candidate'); // never self-promoted to supported!
  assert.equal(inspV2.history.length, 2);

  // Contest removes claim from actionable recall bullets and surfaces a non-actionable contested warning (P3.4d)
  const contestRes = await min.call('revise', { id: 'C1:v2', action: 'contest', reason: 'Counterexample observed' });
  assert.equal(contestRes.isError, false, contestRes.text);
  assert.match(contestRes.text, /Contested \[C1:v3, contested\]/);

  const afterContest = await min.call('recall', { query: 'retryable codes', present: ['vortex', 'v1'], absent: ['v2'] });
  assert.doesNotMatch(afterContest.text, /^- \[C1:/m);
  assert.match(afterContest.text, /! \[C1:v3, contested\]/);
  await min.close();
  openClients.pop();

  // 6. Full profile: soft topic_hints ignores unknown hint gracefully without throwing, while strict topic_ids still throws!
  const full = await openServer({ TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'full', TRIALMEM_DEFAULT_FORMAT: 'compact' });
  openClients.push(full);
  const softHintOk = await full.call('recall', { query: 'WORM lock retention', present: ['ops'], topic_hints: ['unknown-soft-hint'] });
  assert.equal(softHintOk.isError, false, softHintOk.text);
  assert.match(softHintOk.text, /420 days/);

  const strictIdFail = await full.call('recall', { query: 'WORM', topic_ids: ['unknown-strict-id'] });
  assert.equal(strictIdFail.isError, true);
  assert.match(strictIdFail.text, /unknown_scope/);
  await full.close();
  openClients.pop();
});
