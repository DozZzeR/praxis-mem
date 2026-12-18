import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { CognitiveFacade } from '../src/cognitive.js';
import { assertPracticeAccess, resolveAgentContext } from '../src/identity.js';

const serverScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const frozenV2Db = fileURLToPath(new URL('../experiments/p3-6b-warmstart-v2/t_warm_v2.sqlite', import.meta.url));

async function openMcpClient(envOverrides = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverScript],
    env: { ...process.env, ...envOverrides },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'p36d-task-a', version: '0.1.0' });
  await client.connect(transport);
  return {
    async call(name, args = {}) {
      const res = await client.callTool({ name, arguments: args });
      const text = res.content.map(c => c.text).join('\n');
      return { isError: Boolean(res.isError), text };
    },
    async close() {
      await client.close();
    },
  };
}

test('TaskA-A1 & A2: isolated mode blocks kind-change ACL bypass across inspect (v1 & v2), recall, recall_batch, review_queue, and scope counts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'praxis-task-a1-'));
  const dbPath = join(dir, 'isolated.sqlite');
  const clients = [];
  t.after(async () => {
    for (const c of clients) { try { await c.close(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  });

  // Seed a scope first
  const seedStore = new Store(dbPath);
  const sc = seedStore.createScope({ id: 'sc-sec', slug: 'sec', description: 'Security rules' });
  seedStore.close();

  const clientA = await openMcpClient({
    TRIALMEM_DB: dbPath,
    TRIALMEM_MCP_PROFILE: 'full',
    TRIALMEM_DEFAULT_AGENT_ID: 'agent-a',
  });
  const clientB = await openMcpClient({
    TRIALMEM_DB: dbPath,
    TRIALMEM_MCP_PROFILE: 'full',
    TRIALMEM_DEFAULT_AGENT_ID: 'agent-b',
  });
  clients.push(clientA, clientB);

  // 1. Agent A creates a private practice via real MCP commit_experience
  const created = await clientA.call('commit_experience', {
    key: 'a-priv-1',
    episode: { source: 'priv/a-secret', text: 'Secret agent-a incident token_alpha_991' },
    claim: {
      kind: 'practice',
      statement: 'Always rotate token_alpha_991 before midnight deployment.',
      required: ['ops'],
      excluded: [],
    },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Private incident observation' }],
    topic_ids: [sc.id],
  });
  assert.equal(created.isError, false, created.text);
  const { claim_id, episode: ep1 } = JSON.parse(created.text);

  // 2. Agent B cannot see it before kind change
  const bInspectBefore = await clientB.call('inspect', { claim_id });
  assert.equal(bInspectBefore.isError, true);
  assert.match(bInspectBefore.text, /practice_access_denied/);

  // 3. Agent A revises via full MCP propose_revision changing kind: practice -> fact
  const ep2Res = await clientA.call('commit_experience', {
    key: 'a-priv-ep2',
    episode: { source: 'priv/a-reclass', text: 'Reclassified as fact' },
  });
  assert.equal(ep2Res.isError, false);
  const ep2 = JSON.parse(ep2Res.text).episode;

  const revised = await clientA.call('propose_revision', {
    key: 'a-priv-rev2',
    claim_id,
    expected_revision: 1,
    reason: 'Reclassify practice to fact',
    claim: {
      kind: 'fact',
      statement: 'Always rotate token_alpha_991 before midnight deployment.',
      required: ['ops'],
      excluded: [],
    },
    evidence: [{ episode: ep2, polarity: 'pro', why: 'Reclassified' }],
    action: 'revise',
  });
  assert.equal(revised.isError, false, revised.text);

  // 4. A1 & A2: Agent B MUST STILL BE BLOCKED from v2, historical v1, recall, recall_batch, review_queue, and scope counts!
  const bInspectV2 = await clientB.call('inspect', { claim_id, version: 2 });
  assert.equal(bInspectV2.isError, true, `Agent B bypassed ACL on v2 after kind change: ${bInspectV2.text}`);
  assert.match(bInspectV2.text, /practice_access_denied/);

  const bInspectV1 = await clientB.call('inspect', { claim_id, version: 1 });
  assert.equal(bInspectV1.isError, true, `Agent B leaked historical v1 & private episode after kind change: ${bInspectV1.text}`);
  assert.match(bInspectV1.text, /practice_access_denied/);
  assert.doesNotMatch(bInspectV1.text, /token_alpha_991/);

  const bRecall = await clientB.call('recall', { query: 'token_alpha_991 midnight deployment', present: ['ops'], absent: [] });
  assert.equal(bRecall.isError, false);
  assert.doesNotMatch(bRecall.text, /token_alpha_991/, `Agent B recall leaked reclassified private practice: ${bRecall.text}`);

  const bBatch = await clientB.call('recall_batch', {
    cases: [{ case_id: 'c1', query: 'token_alpha_991 midnight deployment', present: ['ops'], absent: [] }],
  });
  assert.equal(bBatch.isError, false);
  assert.doesNotMatch(bBatch.text, /token_alpha_991/, `Agent B recall_batch leaked reclassified private practice: ${bBatch.text}`);

  const bQueue = await clientB.call('review_queue', { limit: 20 });
  assert.equal(bQueue.isError, false);
  assert.doesNotMatch(bQueue.text, /token_alpha_991/, `Agent B review_queue leaked reclassified private practice: ${bQueue.text}`);

  const bScope = await clientB.call('describe_scope', { scope_id: sc.id });
  assert.equal(bScope.isError, false);
  assert.equal(JSON.parse(bScope.text).claim_count, 0, 'Agent B scope count must not expose Agent A private claim');

  // Agent A itself still retains full access and preserved authorship even after kind change
  const aInspectV2 = await clientA.call('inspect', { claim_id, version: 2 });
  assert.equal(aInspectV2.isError, false);
  const aData = JSON.parse(aInspectV2.text);
  assert.equal(aData.agent_id, 'agent-a');
  assert.equal(ep1.length > 0, true);
});

test('TaskA-A3, A4, A5, A6: shared mode enables cross-agent practice reuse & collaboration while preserving authorship and blocking owner_review spoofing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'praxis-task-a-shared-'));
  const dbPath = join(dir, 'shared.sqlite');
  const store = new Store(dbPath, { sharingMode: 'shared' });
  t.after(() => {
    try { store.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });
  const retriever = new HybridRetriever(store, null);

  const ctxSonnet = resolveAgentContext({
    TRIALMEM_MCP_PROFILE: 'minimal',
    TRIALMEM_DEFAULT_AGENT_ID: 'sonnet',
    TRIALMEM_SHARING_MODE: 'shared',
    TRIALMEM_EPISODE_SOURCE: 'session:sonnet-1',
  });
  const ctxGemini = resolveAgentContext({
    TRIALMEM_MCP_PROFILE: 'minimal',
    TRIALMEM_DEFAULT_AGENT_ID: 'gemini',
    TRIALMEM_SHARING_MODE: 'shared',
    TRIALMEM_EPISODE_SOURCE: 'session:gemini-1',
  });
  const ctxCodex = resolveAgentContext({
    TRIALMEM_MCP_PROFILE: 'minimal',
    TRIALMEM_DEFAULT_AGENT_ID: 'codex',
    TRIALMEM_SHARING_MODE: 'shared',
    TRIALMEM_EPISODE_SOURCE: 'session:codex-1',
  });
  assert.equal(ctxSonnet.sharingMode, 'shared');

  const cogSonnet = new CognitiveFacade(store, retriever, ctxSonnet);
  const cogGemini = new CognitiveFacade(store, retriever, ctxGemini);
  const cogCodex = new CognitiveFacade(store, retriever, ctxCodex);

  // A3: Sonnet saves a practice
  const saved = cogSonnet.remember({
    text: 'Always use INSERT OR IGNORE instead of INSERT OR REPLACE on SQLite parent rows referenced with ON DELETE CASCADE.',
    kind: 'practice',
    applies: ['sqlite'],
    why: 'Sonnet observed child row wipe',
  });
  assert.match(saved, /C1:v1/);

  // A4: Gemini recalls and inspects Sonnet's practice in shared mode (and sees it in get_profile)
  const gRecall = await cogGemini.recall({ query: 'SQLite INSERT OR REPLACE ON DELETE CASCADE', present: ['sqlite'] });
  assert.match(gRecall, /C1:v1/);
  const gInspect1 = JSON.parse(cogGemini.inspect({ id: 'C1' }));
  assert.equal(gInspect1.created_by, 'sonnet');
  assert.equal(gInspect1.author_agent, 'sonnet');
  assert.equal(gInspect1.agent_id, 'sonnet');

  const gProfile = store.call('get_profile', { agent_id: 'gemini', present: ['sqlite'], absent: [], limit: 5 });
  assert.equal(gProfile.items.length, 1, 'Shared mode get_profile should surface shared applicable practices');
  assert.equal(gProfile.items[0].author_agent, 'sonnet');

  // A5: Codex discovers a counterexample/refinement and revises C1 WITHOUT overwriting Sonnet's authorship
  const cRev = cogCodex.revise({
    id: 'C1:v1',
    text: 'Use INSERT OR IGNORE or ON CONFLICT DO UPDATE (never REPLACE) on SQLite parent rows with ON DELETE CASCADE.',
    reason: 'Codex refined to include ON CONFLICT DO UPDATE when columns must update in place',
    applies: ['sqlite', 'foreign-keys'],
    from_counterexample: true,
  });
  assert.match(cRev, /C1:v3/);

  const gInspect3 = JSON.parse(cogGemini.inspect({ id: 'C1' }));
  assert.equal(gInspect3.created_by, 'sonnet', 'Original creator must stay sonnet');
  assert.equal(gInspect3.agent_id, 'sonnet', 'Original owner record must not be overwritten');
  assert.equal(gInspect3.author_agent, 'codex', 'Latest revision author must be codex');
  assert.equal(gInspect3.history[0].author_agent, 'sonnet');
  assert.equal(gInspect3.history[2].author_agent, 'codex');

  // A5b: Gemini adds supporting evidence to C1:v3 without forging authority
  const gEv = store.call('add_evidence', {
    key: 'gem-ev-1',
    claim_id: 'C1',
    expected_revision: 3,
    episode: { text: 'Gemini reproduced CASCADE wipe cleanly', source: 'session:gemini-2' },
    polarity: 'pro',
    why: 'Independent reproduction by Gemini',
    context: { present: ['sqlite', 'foreign-keys'], absent: [] },
  }, { authorAgent: 'gemini' });
  assert.equal(gEv.version, 4);
  const gInspect4 = JSON.parse(cogGemini.inspect({ id: 'C1' }));
  assert.equal(gInspect4.author_agent, 'gemini');
  assert.equal(gInspect4.created_by, 'sonnet');

  // A6: Shared access does NOT allow spoofing owner_review
  const spoofRem = cogGemini.remember({
    text: 'Deploy straight to prod without tests.',
    kind: 'decision',
    authority: 'owner_review',
    why: 'Attempting authority spoof in shared mode',
  });
  assert.match(spoofRem, /C2:v1, candidate/);
  const spoofData = JSON.parse(cogGemini.inspect({ id: 'C2' }));
  assert.equal(spoofData.status, 'candidate');
  assert.equal(spoofData.provenance.current_version.owner_approved, false);
  assert.equal(spoofData.provenance.current_version.verified_check, false);
});

test('TaskA-A7 & A8: isolated mode remains default with zero regressions, and existing DBs open cleanly without corrupting history', async t => {
  // A7: default sharingMode is isolated when env is unset
  const defaultCtx = resolveAgentContext({});
  assert.equal(defaultCtx.sharingMode, 'isolated');
  assert.throws(() => resolveAgentContext({ TRIALMEM_SHARING_MODE: 'invalid' }), /invalid_sharing_mode/);

  // A8: open a TEMP COPY of pre-existing frozen t_warm_v2.sqlite in both isolated & shared modes
  const dir = mkdtempSync(join(tmpdir(), 'praxis-task-a8-'));
  const copyPath = join(dir, 'v2_copy.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(frozenV2Db, copyPath);

  const sIso = new Store(copyPath, { sharingMode: 'isolated' });
  const c1Iso = sIso.inspect('C1');
  assert.equal(c1Iso.version, 1);
  assert.equal(c1Iso.agent_id, 'retro_warm_v2_agent');
  assert.equal(c1Iso.created_by, 'retro_warm_v2_agent');
  assert.throws(
    () => assertPracticeAccess(sIso, 'C1', resolveAgentContext({ TRIALMEM_DEFAULT_AGENT_ID: 'other-agent' })),
    /practice_access_denied/,
  );
  sIso.close();

  const sShared = new Store(copyPath, { sharingMode: 'shared' });
  const rShared = new HybridRetriever(sShared, null);
  const res = await rShared.recall({
    agent_id: 'other-agent',
    query: 'SQLite INSERT OR REPLACE ON DELETE CASCADE',
    present: ['sqlite', 'foreign-keys'],
    absent: [],
    format: 'compact',
    limit: 5,
  });
  assert.ok(res.included.some(x => x.short_ref === 'C1'), 'Shared mode must allow other-agent to read existing DB practices');
  assert.doesNotThrow(() => assertPracticeAccess(sShared, 'C1', resolveAgentContext({ TRIALMEM_DEFAULT_AGENT_ID: 'other-agent', TRIALMEM_SHARING_MODE: 'shared' })));
  sShared.close();
});
