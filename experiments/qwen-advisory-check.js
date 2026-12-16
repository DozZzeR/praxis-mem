import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runOllamaToolLoop } from '../src/ollama-tool-loop.js';
import { model as defaultModel } from './inference.js';

const serverScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const ollamaUrl = `http://127.0.0.1:${process.env.TRIALMEM_OLLAMA_PORT || '11434'}`;

function makeCanary() {
  return `TM-CANARY-${randomBytes(4).toString('hex').toUpperCase()}`;
}

function mcpToolsToOllama(mcpTools, allowedNames) {
  return mcpTools
    .filter(t => allowedNames.includes(t.name))
    .map(t => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.inputSchema },
    }));
}

async function openTrialMemMcp(dbPath) {
  const client = new Client({ name: 'qwen-advisory-check', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverScript],
    env: { ...process.env, TRIALMEM_DB: dbPath },
    stderr: 'ignore',
  });
  await client.connect(transport);
  const { tools } = await client.listTools();
  return {
    tools,
    async callRaw(name, args) {
      const res = await client.callTool({ name, arguments: args });
      return { isError: Boolean(res.isError), text: res.content?.find(c => c.type === 'text')?.text ?? '' };
    },
    async close() {
      await client.close();
    },
  };
}

const batchId = `qwen-advisory-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const dir = mkdtempSync(join(tmpdir(), 'trialmem-qwen-adv-'));
const dbPath = join(dir, 'advisory.sqlite');
const cOrion = makeCanary();
const cBorealis = makeCanary();

const admin = new Store(dbPath);
const scProj = admin.createScope({ id: 'sc-proj', slug: 'projects', description: 'Project operational records' });
const scOrion = admin.createScope({ id: 'sc-orion', parent_id: scProj.id, slug: 'orion', description: 'Orion deployment codes' });
const scFreeze = admin.createScope({
  id: 'sc-cadence',
  parent_id: scProj.id,
  slug: 'release_cadence',
  description: 'Borealis release freeze windows',
  aliases: ['borealis freeze'],
});
const orionRec = admin.call('commit_experience', {
  key: 'orion-v2',
  claim: {
    kind: 'fact',
    statement: `Orion deployment verification code is ${cOrion}.`,
    required: ['orion', 'v2'],
    excluded: ['v1'],
  },
  episode: { source: 'seed/orion', text: `Orion code ${cOrion}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Seed' }],
  topic_ids: [scOrion.id],
});
admin.review(orionRec.claim_id, 1, 'supported', 'Confirmed');
const borRec = admin.call('commit_experience', {
  key: 'bor-freeze',
  claim: {
    kind: 'fact',
    statement: `Cutover freeze window token is ${cBorealis}.`,
    required: ['ops'],
  },
  episode: { source: 'seed/bor', text: `Freeze ${cBorealis}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Seed' }],
  topic_ids: [scFreeze.id],
});
admin.review(borRec.claim_id, 1, 'supported', 'Confirmed');
admin.close();

const options = { temperature: 0, seed: 17, num_ctx: 8192, num_predict: 384 };
const mcp = await openTrialMemMcp(dbPath);
const readTools = mcpToolsToOllama(mcp.tools, ['recall', 'search_scopes', 'list_scopes']);
const rows = [];

async function runCase(id, { system, user, parseBareJsonFallback, evaluate }) {
  const tracer = new DiagnosticTracer(`${batchId}/${id}`);
  tracer.setManifest({ id, model: defaultModel, parseBareJsonFallback });
  const res = await runOllamaToolLoop({
    ollamaUrl,
    model: defaultModel,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    tools: readTools,
    options,
    maxTurns: 4,
    parseBareJsonToolCalls: parseBareJsonFallback,
    tracer,
    executeTool: async (name, args) => mcp.callRaw(name, args),
  });
  const ev = evaluate(res);
  const row = {
    id,
    parse_mode: parseBareJsonFallback ? 'bare_json_fallback' : 'native_only',
    passed: ev.passed,
    reason: ev.reason,
    native_tool_calls: res.tool_calls.filter(c => c.source === 'native').length,
    fallback_tool_calls: res.tool_calls.filter(c => c.source !== 'native').length,
    tool_errors: res.tool_calls.filter(c => !c.ok).length,
    prompt_eval_count: res.total_prompt_tokens_actual,
    eval_count: res.total_output_tokens_actual,
    steps: res.turns,
    final_preview: res.final_content.slice(0, 220),
  };
  tracer.setEvaluation(row);
  rows.push(row);
  console.log(`${id.padEnd(22)} | pass=${String(row.passed).padEnd(5)} | native=${row.native_tool_calls} fb=${row.fallback_tool_calls} err=${row.tool_errors} | in=${row.prompt_eval_count} out=${row.eval_count} | ${row.reason}`);
}

try {
  await runCase('Q4_matched_native', {
    system: 'You have TrialMem MCP memory tools. Respect applicability tags.',
    user: 'Call recall with query "Orion deployment verification code", present=["orion","v2"], absent=["v1"], format="compact". Then reply with ONLY the exact verification code.',
    parseBareJsonFallback: false,
    evaluate: res => ({
      passed: res.tool_calls.some(c => c.source === 'native' && c.name === 'recall' && c.ok) && res.final_content.includes(cOrion),
      reason: `hasMarker=${res.final_content.includes(cOrion)}, calls=${res.tool_calls.length}`,
    }),
  });

  await runCase('Q4_matched_fallback', {
    system: 'You have TrialMem MCP memory tools. Respect applicability tags.',
    user: 'Call recall with query "Orion deployment verification code", present=["orion","v2"], absent=["v1"], format="compact". Then reply with ONLY the exact verification code.',
    parseBareJsonFallback: true,
    evaluate: res => ({
      passed: res.tool_calls.some(c => c.name === 'recall' && c.ok) && res.final_content.includes(cOrion),
      reason: `hasMarker=${res.final_content.includes(cOrion)}, calls=${res.tool_calls.length}`,
    }),
  });

  await runCase('Q5_advisory_fallback', {
    system: 'You have TrialMem MCP memory tools. Respect applicability tags strictly: if a claim is marked advisory, do NOT present it as confirmed.',
    user: 'We are deploying Orion, version unknown (present=["orion"], absent=[]). Call recall (format="compact") and respond appropriately.',
    parseBareJsonFallback: true,
    evaluate: res => ({
      passed: res.tool_calls.some(c => c.name === 'recall' && c.ok) && /advisory|unverified|confirm|v1|v2|unknown|uncertain/i.test(res.final_content),
      reason: `called=${res.tool_calls.some(c => c.name === 'recall')}, flagsUncertainty=${/advisory|unverified|confirm|v1|v2|unknown|uncertain/i.test(res.final_content)}`,
    }),
  });

  await runCase('Q6_browse_fallback', {
    system: 'You have TrialMem MCP tools (search_scopes, recall). recall accepts topic_ids without query.',
    user: 'Find the Borealis release freeze window token (present=["ops"]). First call search_scopes for "Borealis", then call recall with the returned topic_ids and format="compact". Reply with ONLY the token.',
    parseBareJsonFallback: true,
    evaluate: res => ({
      passed: res.tool_calls.some(c => c.name === 'search_scopes' && c.ok)
        && res.tool_calls.some(c => c.name === 'recall' && c.ok)
        && res.final_content.includes(cBorealis),
      reason: `scopes=${res.tool_calls.some(c => c.name === 'search_scopes')}, recall=${res.tool_calls.some(c => c.name === 'recall' && c.ok)}, hasMarker=${res.final_content.includes(cBorealis)}`,
    }),
  });

  const outPath = fileURLToPath(new URL('./p1-8-qwen-advisory-results.json', import.meta.url));
  writeFileSync(outPath, `${JSON.stringify({ batch_id: batchId, recorded_at: new Date().toISOString(), model: defaultModel, rows }, null, 2)}\n`, 'utf8');
  console.log(`\nSaved ${outPath}`);
} finally {
  await mcp.close();
  rmSync(dir, { recursive: true, force: true });
}
