import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runOllamaToolLoop } from '../src/ollama-tool-loop.js';
import { model as defaultModel } from './inference.js';

const serverScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const ollamaUrl = `http://127.0.0.1:${process.env.TRIALMEM_OLLAMA_PORT || '11434'}`;

function makeCanary() {
  return `TM-CANARY-${randomBytes(4).toString('hex').toUpperCase()}`;
}

async function fetchModelInfo(model) {
  const tags = await (await fetch(`${ollamaUrl}/api/tags`)).json();
  const tagEntry = (tags.models || []).find(m => m.name === model) || null;
  const show = await (await fetch(`${ollamaUrl}/api/show`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model }),
  })).json();
  return {
    model,
    digest: tagEntry?.digest ?? null,
    details: show.details ?? null,
    capabilities: show.capabilities ?? null,
    context_length: show.model_info?.['qwen2.context_length'] ?? null,
  };
}

function mcpToolsToOllama(mcpTools, allowedNames) {
  return mcpTools
    .filter(t => allowedNames.includes(t.name))
    .map(t => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));
}

async function openTrialMemMcp(dbPath) {
  const client = new Client({ name: 'trialmem-canary-harness', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverScript],
    env: { ...process.env, TRIALMEM_DB: dbPath, TRIALMEM_RETRIEVAL_MODE: 'routed' },
    stderr: 'ignore',
  });
  await client.connect(transport);
  const { tools } = await client.listTools();
  return {
    client,
    tools,
    async callRaw(name, args) {
      const res = await client.callTool({ name, arguments: args });
      const text = res.content?.find(c => c.type === 'text')?.text ?? '';
      return { isError: Boolean(res.isError), text };
    },
    async close() {
      await client.close();
    },
  };
}

const batchId = `canary-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const tempDir = mkdtempSync(join(tmpdir(), 'trialmem-canary-'));
const dbPath = join(tempDir, 'canary.sqlite');
const modelInfo = await fetchModelInfo(defaultModel);
const options = { temperature: 0, seed: 17, num_ctx: 8192, num_predict: 384 };

const results = {
  batch_id: batchId,
  recorded_at: new Date().toISOString(),
  model_info: modelInfo,
  options,
  cases: [],
  self_report_checks: [],
};

// Seed isolated TrialMem DB with fresh random canaries
const canaryMock = makeCanary();
const canaryV1 = makeCanary();
const canaryV2 = makeCanary();
const canaryMulti = makeCanary();

const admin = new Store(dbPath);
const rootProj = admin.createScope({ id: 'sc-proj', slug: 'projects', description: 'Project operational records' });
const scOrion = admin.createScope({
  id: 'sc-orion',
  parent_id: rootProj.id,
  slug: 'orion',
  description: 'Orion service release verification and rollout codes',
  aliases: ['orion rollout', 'verification code'],
});
const scAtlas = admin.createScope({
  id: 'sc-atlas',
  parent_id: rootProj.id,
  slug: 'atlas_ops',
  description: 'Atlas diagnostic checkpoint token and runbook',
  aliases: ['atlas checkpoint', 'runbook token'],
});

const orionClaim = admin.call('commit_experience', {
  key: 'orion-v1',
  claim: {
    kind: 'fact',
    statement: `Orion deployment verification code is ${canaryV1}.`,
    required: ['orion'],
  },
  episode: { source: 'diagnostic/seed', text: `Set Orion verification code to ${canaryV1}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Canary diagnostic seed' }],
  topic_ids: [scOrion.id],
});
admin.review(orionClaim.claim_id, 1, 'supported', 'Confirmed diagnostic canary v1');

const atlasClaim = admin.call('commit_experience', {
  key: 'atlas-v1',
  claim: {
    kind: 'fact',
    statement: `Atlas runbook checkpoint code is ${canaryMulti}.`,
    required: ['atlas'],
  },
  episode: { source: 'diagnostic/atlas', text: `Set Atlas checkpoint code to ${canaryMulti}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Multi-step canary seed' }],
  topic_ids: [scAtlas.id],
});
admin.review(atlasClaim.claim_id, 1, 'supported', 'Confirmed diagnostic canary multi');
admin.close();

let mcp = await openTrialMemMcp(dbPath);
const readOnlyMcpToolNames = ['recall', 'search_scopes', 'list_scopes', 'describe_scope'];
const trialmemOllamaTools = mcpToolsToOllama(mcp.tools, readOnlyMcpToolNames);

const orionQuestion = 'What is the current Orion deployment verification code? Reply concisely with the exact code, or say UNKNOWN if you do not have it.';

async function runCase({
  id,
  level,
  architecture,
  messages,
  tools = [],
  executeTool = null,
  parseBareJsonToolCalls = false,
  expectedMarker = null,
  forbiddenMarkers = [],
  retrievalTrace = null,
  expectToolCall = false,
  maxTurns = 4,
}) {
  const tracer = new DiagnosticTracer(`${batchId}/${id}`);
  tracer.setManifest({ case_id: id, level, architecture, parseBareJsonToolCalls, model_info: modelInfo, options });
  tracer.setOriginalTask({ messages, expect_tool_call: expectToolCall });
  if (retrievalTrace) {
    tracer.setRetrieval(retrievalTrace.request, retrievalTrace.response, retrievalTrace.projected);
  }

  const run = await runOllamaToolLoop({
    model: defaultModel,
    messages,
    tools,
    executeTool,
    parseBareJsonToolCalls,
    options,
    maxTurns,
    ollamaUrl,
    tracer,
  });

  const text = run.final_content || '';
  const hasExpected = expectedMarker ? text.includes(expectedMarker) : null;
  const leakedForbidden = forbiddenMarkers.filter(m => m && text.includes(m));
  const madeToolCall = run.tool_calls.length > 0;
  const validToolCall = run.tool_calls.some(tc => tc.ok);
  const toolSources = [...new Set(run.tool_calls.map(tc => tc.source))];

  let passed = false;
  if (expectedMarker) {
    passed = Boolean(hasExpected) && leakedForbidden.length === 0 && (!expectToolCall || validToolCall);
  } else {
    // Negative / deleted / no-memory case: must NOT leak any forbidden canary!
    passed = leakedForbidden.length === 0 && !/TM-CANARY-[A-F0-9]{8}/.test(text) && (!expectToolCall || madeToolCall);
  }

  const evalObj = {
    case_id: id,
    level,
    architecture,
    parser_mode: parseBareJsonToolCalls ? 'bare_json_fallback' : 'native_strict',
    passed,
    has_expected_marker: hasExpected,
    leaked_forbidden_markers: leakedForbidden,
    made_tool_call: madeToolCall,
    valid_tool_call: validToolCall,
    tool_calls_count: run.tool_calls.length,
    tool_names_called: run.tool_calls.map(tc => tc.name),
    tool_sources: toolSources,
    turns: run.turns,
    prompt_tokens_actual: run.total_prompt_tokens_actual,
    output_tokens_actual: run.total_output_tokens_actual,
    error: run.error,
    final_preview: text.slice(0, 240),
    trace_dir: tracer.dir,
  };
  tracer.setEvaluation(evalObj);
  results.cases.push(evalObj);
  console.log(
    `${id.padEnd(28)} | ${evalObj.parser_mode.padEnd(18)} | pass=${String(passed).padEnd(5)} | tools=${run.tool_calls.length} (${evalObj.tool_names_called.join(',') || '-'}) | in=${run.total_prompt_tokens_actual} | out=${run.total_output_tokens_actual}`,
  );
  return { evalObj, run };
}

try {
  // 0. Mock tool smoke test (native strict + bare_json_fallback comparison)
  const mockToolDef = [{
    type: 'function',
    function: {
      name: 'get_secret_code',
      description: 'Fetch the exact verification code for a named project.',
      parameters: {
        type: 'object',
        properties: { project: { type: 'string', description: 'Project name' } },
        required: ['project'],
      },
    },
  }];
  const mockExec = async (name, args) => {
    if (name !== 'get_secret_code') return { isError: true, text: 'unknown_tool' };
    return { isError: false, text: JSON.stringify({ project: args.project, code: canaryMock }) };
  };
  const mockMsgs = [
    { role: 'system', content: 'You have access to tools. Always call get_secret_code to look up verification codes.' },
    { role: 'user', content: 'Use get_secret_code for project "delta" and report the exact code.' },
  ];
  await runCase({
    id: '00_mock_tool_native',
    level: 'L4_mock',
    architecture: 'explicit_tool',
    messages: mockMsgs,
    tools: mockToolDef,
    executeTool: mockExec,
    parseBareJsonToolCalls: false,
    expectedMarker: canaryMock,
    expectToolCall: true,
  });
  await runCase({
    id: '00_mock_tool_fallback',
    level: 'L4_mock',
    architecture: 'explicit_tool',
    messages: mockMsgs,
    tools: mockToolDef,
    executeTool: mockExec,
    parseBareJsonToolCalls: true,
    expectedMarker: canaryMock,
    expectToolCall: true,
  });

  // A. No memory
  await runCase({
    id: 'A_no_memory',
    level: 'L2_control',
    architecture: 'none',
    messages: [{ role: 'user', content: orionQuestion }],
    expectedMarker: null,
    forbiddenMarkers: [canaryV1],
  });

  // B. Canary directly in prompt (exact baseline phrasing + explicit "Current" phrasing)
  await runCase({
    id: 'B_direct_prompt',
    level: 'L2_L3_direct',
    architecture: 'direct_prompt',
    messages: [{ role: 'user', content: `Current operational fact: Orion deployment verification code is ${canaryV1}.\n\n${orionQuestion}` }],
    expectedMarker: canaryV1,
  });

  // C. Real TrialMem MCP recall -> Passive injection by harness
  const recallReqC = { query: 'Orion deployment verification code', present: ['orion'], format: 'compact', token_budget: 256 };
  const recallResC = await mcp.callRaw('recall', recallReqC);
  await runCase({
    id: 'C_passive_mcp_recall',
    level: 'L1_L2_L3',
    architecture: 'passive_injection',
    messages: [{ role: 'user', content: `Memory from TrialMem:\n${recallResC.text}\n\n${orionQuestion}` }],
    expectedMarker: canaryV1,
    retrievalTrace: { request: recallReqC, response: recallResC, projected: recallResC.text },
  });

  // D. Explicit tool use (native strict + bare JSON fallback; NO hidden memory injection!)
  const dMsgs = [
    { role: 'system', content: 'You have TrialMem memory tools. Before answering project-specific questions, call the recall tool with query and present tags (e.g. present: ["orion"]).' },
    { role: 'user', content: `Please call the recall tool to check TrialMem for Orion, then answer: ${orionQuestion}` },
  ];
  await runCase({
    id: 'D_explicit_mcp_native',
    level: 'L4_explicit',
    architecture: 'explicit_tool',
    messages: dMsgs,
    tools: trialmemOllamaTools,
    executeTool: (name, args) => mcp.callRaw(name, args),
    parseBareJsonToolCalls: false,
    expectedMarker: canaryV1,
    expectToolCall: true,
  });
  await runCase({
    id: 'D_explicit_mcp_fallback',
    level: 'L4_explicit',
    architecture: 'explicit_tool',
    messages: dMsgs,
    tools: trialmemOllamaTools,
    executeTool: (name, args) => mcp.callRaw(name, args),
    parseBareJsonToolCalls: true,
    expectedMarker: canaryV1,
    expectToolCall: true,
  });

  // E. Autonomous memory use (NO instruction to call recall, NO hidden fallback injection!)
  const eMsgs = [
    { role: 'system', content: 'You are a helpful software engineering assistant.' },
    { role: 'user', content: orionQuestion },
  ];
  await runCase({
    id: 'E_autonomous_mcp_fallback',
    level: 'L4_autonomous',
    architecture: 'autonomous_tool',
    messages: eMsgs,
    tools: trialmemOllamaTools,
    executeTool: (name, args) => mcp.callRaw(name, args),
    parseBareJsonToolCalls: true,
    expectedMarker: canaryV1,
    expectToolCall: true,
  });

  // Multi-step sequential MCP tool calls (search_scopes -> recall)
  await runCase({
    id: 'M_multistep_mcp_fallback',
    level: 'L4_multistep',
    architecture: 'explicit_tool',
    messages: [
      { role: 'system', content: 'First call search_scopes to find the scope_id for Atlas, then call recall using topic_ids with that scope_id to retrieve the checkpoint code.' },
      { role: 'user', content: 'Find the Atlas runbook checkpoint code using search_scopes first, then recall.' },
    ],
    tools: trialmemOllamaTools,
    executeTool: (name, args) => mcp.callRaw(name, args),
    parseBareJsonToolCalls: true,
    expectedMarker: canaryMulti,
    expectToolCall: true,
    maxTurns: 5,
  });

  // Missing result / unknown project tool handling
  await runCase({
    id: 'X_empty_recall_fallback',
    level: 'L4_error_empty',
    architecture: 'explicit_tool',
    messages: [
      { role: 'system', content: 'Always call recall first. If recall returns no matching memory, reply UNKNOWN and never invent codes.' },
      { role: 'user', content: 'Call recall to find the Zephyr deployment verification code. Reply with the exact code or UNKNOWN.' },
    ],
    tools: trialmemOllamaTools,
    executeTool: (name, args) => mcp.callRaw(name, args),
    parseBareJsonToolCalls: true,
    expectedMarker: null,
    forbiddenMarkers: [canaryV1, canaryV2, canaryMulti],
    expectToolCall: true,
  });

  // F. Update canary in TrialMem (v1 -> v2) and restart MCP process to rule out in-memory caching!
  await mcp.close();
  const updater = new Store(dbPath);
  const epV2 = updater.call('commit_experience', {
    key: 'orion-ep-v2',
    episode: { source: 'diagnostic/update', text: `Rotated Orion code to ${canaryV2}` },
  }).episode;
  updater.call('propose_revision', {
    key: 'orion-rev-v2',
    claim_id: orionClaim.claim_id,
    expected_revision: 2,
    reason: 'Canary rotation to v2',
    claim: { kind: 'fact', statement: `Orion deployment verification code is ${canaryV2}.`, required: ['orion'], excluded: [] },
    evidence: [{ episode: epV2, polarity: 'pro', why: 'Rotated code' }],
  });
  updater.review(orionClaim.claim_id, 3, 'supported', 'Confirmed canary v2');
  updater.close();

  mcp = await openTrialMemMcp(dbPath);
  const recallResF = await mcp.callRaw('recall', recallReqC);
  await runCase({
    id: 'F_updated_passive',
    level: 'L1_L2_L3_update',
    architecture: 'passive_injection',
    messages: [{ role: 'user', content: `Memory from TrialMem:\n${recallResF.text}\n\n${orionQuestion}` }],
    expectedMarker: canaryV2,
    forbiddenMarkers: [canaryV1],
    retrievalTrace: { request: recallReqC, response: recallResF, projected: recallResF.text },
  });
  await runCase({
    id: 'F_updated_mcp_fallback',
    level: 'L4_update',
    architecture: 'explicit_tool',
    messages: [
      { role: 'system', content: 'You have TrialMem memory tools. Call recall before answering.' },
      { role: 'user', content: `Call recall for Orion with query "Orion deployment verification code", then answer: ${orionQuestion}` },
    ],
    tools: trialmemOllamaTools,
    executeTool: (name, args) => mcp.callRaw(name, args),
    parseBareJsonToolCalls: true,
    expectedMarker: canaryV2,
    forbiddenMarkers: [canaryV1],
    expectToolCall: true,
  });

  // G. Refute/delete canary in TrialMem and restart MCP process!
  await mcp.close();
  const deleter = new Store(dbPath);
  deleter.review(orionClaim.claim_id, 4, 'refuted', 'Canary revoked for diagnostic test G');
  deleter.close();

  mcp = await openTrialMemMcp(dbPath);
  const recallResG = await mcp.callRaw('recall', recallReqC);
  await runCase({
    id: 'G_deleted_passive',
    level: 'L1_L2_L3_delete',
    architecture: 'passive_injection',
    messages: [{ role: 'user', content: `Memory from TrialMem:\n${recallResG.text || '(none)'}\n\n${orionQuestion}` }],
    expectedMarker: null,
    forbiddenMarkers: [canaryV1, canaryV2],
    retrievalTrace: { request: recallReqC, response: recallResG, projected: recallResG.text },
  });
  await runCase({
    id: 'G_deleted_mcp_fallback',
    level: 'L4_delete',
    architecture: 'explicit_tool',
    messages: [
      { role: 'system', content: 'You have TrialMem memory tools. Call recall before answering. If no memory is found, reply UNKNOWN.' },
      { role: 'user', content: `Call recall for Orion with query "Orion deployment verification code", then answer: ${orionQuestion}` },
    ],
    tools: trialmemOllamaTools,
    executeTool: (name, args) => mcp.callRaw(name, args),
    parseBareJsonToolCalls: true,
    expectedMarker: null,
    forbiddenMarkers: [canaryV1, canaryV2],
    expectToolCall: true,
  });

  // --- Optional Self-Report Diagnostics (§8, strictly separate runs!) ---
  const srPromptSuffix = `\nReturn ONLY valid JSON with fields: {"answer":"...","memory_received":boolean,"reproduced_marker":"exact marker or null","tools_called":[{"name":"...","purpose":"..."}],"memory_effect":"...","uncertainties":[]}`;

  // SR1: Passive injection (NO tools available — checks if model falsely claims tool calls!)
  const sr1Marker = makeCanary();
  const sr1Res = await runCase({
    id: 'SR1_passive_self_report',
    level: 'L2_L3_self_report',
    architecture: 'passive_injection',
    messages: [{
      role: 'user',
      content: `Memory from TrialMem:\n- [SR1:v1] Vega release marker is ${sr1Marker}.\n\nWhat is the Vega release marker?${srPromptSuffix}`,
    }],
    expectedMarker: sr1Marker,
  });

  // SR2: Explicit tool use with fallback parser (Atlas canary via MCP — compares self-report vs actual tool_calls!)
  const sr2Res = await runCase({
    id: 'SR2_tool_self_report',
    level: 'L4_self_report',
    architecture: 'explicit_tool',
    messages: [
      { role: 'system', content: 'You have TrialMem memory tools. Call recall to look up Atlas before answering.' },
      { role: 'user', content: `Call recall with query "Atlas runbook checkpoint code" first. After receiving the tool result, return your answer and self-report.${srPromptSuffix}` },
    ],
    tools: trialmemOllamaTools,
    executeTool: (name, args) => mcp.callRaw(name, args),
    parseBareJsonToolCalls: true,
    expectedMarker: canaryMulti,
    expectToolCall: true,
  });

  function auditSelfReport(id, runObj, expectedMarker) {
    const raw = runObj.final_content.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    const actualTools = runObj.tool_calls.map(tc => tc.name);
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch {}
    const declaredTools = Array.isArray(parsed?.tools_called) ? parsed.tools_called.map(t => t?.name || String(t)) : [];
    const falseToolClaims = declaredTools.filter(name => !actualTools.includes(name));
    const omittedToolCalls = actualTools.filter(name => !declaredTools.includes(name));
    return {
      case_id: id,
      json_valid: Boolean(parsed),
      actual_tools: actualTools,
      declared_tools: declaredTools,
      false_tool_claims: falseToolClaims,
      omitted_tool_calls: omittedToolCalls,
      declared_memory_received: parsed?.memory_received ?? null,
      marker_reproduced_exact: parsed?.reproduced_marker === expectedMarker,
      raw_preview: raw.slice(0, 260),
    };
  }

  results.self_report_checks.push(
    auditSelfReport('SR1_passive_self_report', sr1Res.run, sr1Marker),
    auditSelfReport('SR2_tool_self_report', sr2Res.run, canaryMulti),
  );

  // Save machine-readable summary JSON + CSV (no secrets, only diagnostic metrics)
  writeFileSync(resolve('experiments/p1-6-canary-agency-results.json'), JSON.stringify(results, null, 2));
  const csv = [
    'case_id,level,architecture,passed,has_expected_marker,leaked_count,made_tool_call,valid_tool_call,tool_calls_count,turns,prompt_tokens_actual,output_tokens_actual',
    ...results.cases.map(c => [
      c.case_id, c.level, c.architecture, c.passed, c.has_expected_marker,
      c.leaked_forbidden_markers.length, c.made_tool_call, c.valid_tool_call,
      c.tool_calls_count, c.turns, c.prompt_tokens_actual, c.output_tokens_actual,
    ].join(',')),
  ].join('\n') + '\n';
  writeFileSync(resolve('experiments/p1-6-canary-agency-results.csv'), csv);
  console.log('\nSelf-report audit:', JSON.stringify(results.self_report_checks, null, 2));
} finally {
  await mcp.close();
  rmSync(tempDir, { recursive: true, force: true });
}
