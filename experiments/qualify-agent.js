import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runClaudeSubject } from '../src/claude-subject.js';

const serverScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const mockToolScript = fileURLToPath(new URL('../scripts/mock-tool-server.js', import.meta.url));

const args = process.argv.slice(2);
const smokeOnly = args.includes('--smoke');
const modelFlagIdx = args.indexOf('--model');
const model = modelFlagIdx >= 0 ? args[modelFlagIdx + 1] : 'sonnet';
const repeatsIdx = args.indexOf('--repeats');
const repeats = smokeOnly ? 1 : (repeatsIdx >= 0 ? Math.max(1, Number(args[repeatsIdx + 1]) || 2) : 2);
const effort = 'low';

function makeCanary() {
  return `TM-CANARY-${randomBytes(4).toString('hex').toUpperCase()}`;
}

async function passiveRecall(dbPath, recallArgs) {
  const client = new Client({ name: 'p18-passive-harness', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverScript],
    env: { ...process.env, TRIALMEM_DB: dbPath },
    stderr: 'ignore',
  });
  await client.connect(transport);
  try {
    const res = await client.callTool({ name: 'recall', arguments: recallArgs });
    return { isError: Boolean(res.isError), text: res.content?.find(c => c.type === 'text')?.text ?? '' };
  } finally {
    await client.close();
  }
}

const trialmemReadTools = [
  'mcp__trialmem__recall',
  'mcp__trialmem__search_scopes',
  'mcp__trialmem__list_scopes',
  'mcp__trialmem__describe_scope',
  'mcp__trialmem__inspect',
];

function trialmemMcpConfig(dbPath, serverLogPath, sessionId) {
  return {
    trialmem: {
      command: process.execPath,
      args: [serverScript],
      env: {
        TRIALMEM_DB: dbPath,
        TRIALMEM_MCP_LOG_FILE: serverLogPath,
        TRIALMEM_SESSION_ID: sessionId,
      },
    },
  };
}

const batchId = `qualify-${model}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const report = {
  batch_id: batchId,
  recorded_at: new Date().toISOString(),
  subject_cli: 'claude',
  model_requested: model,
  model_resolved: null,
  cli_version: null,
  effort,
  repeats,
  smoke_only: smokeOnly,
  gemini_cli_status: 'not_installed_on_host',
  rows: [],
  summary: [],
};

async function runRepeat(r) {
  const dir = mkdtempSync(join(tmpdir(), `trialmem-qual-r${r}-`));
  const dbPath = join(dir, 'qualify.sqlite');

  // Fresh unique random synthetic canaries per repeat!
  const cMock = makeCanary();
  const cOrionV1 = makeCanary();
  const cOrionV2 = makeCanary();
  const cBorealis = makeCanary();
  const cHelios = makeCanary();

  // Seed isolated TrialMem database
  const admin = new Store(dbPath);
  const scProj = admin.createScope({ id: 'sc-proj', slug: 'projects', description: 'Synthetic operational project records' });
  const scOrion = admin.createScope({
    id: 'sc-orion',
    parent_id: scProj.id,
    slug: 'orion',
    description: 'Orion deployment verification records',
    aliases: ['orion deploy'],
  });
  const scOps = admin.createScope({ id: 'sc-ops', slug: 'operations', description: 'Release schedules and incident runbooks' });
  // Note: Q6 tests unknown branch discovery — Borealis is ONLY in scope description/alias, NOT in claim statement!
  const scFreeze = admin.createScope({
    id: 'sc-cadence',
    parent_id: scOps.id,
    slug: 'release_cadence',
    description: 'Borealis release freeze windows and cutover schedule',
    aliases: ['borealis freeze', 'cutover window'],
  });
  const scFailover = admin.createScope({
    id: 'sc-failover',
    parent_id: scOps.id,
    slug: 'failover_keys',
    description: 'Helios primary failover recovery keys',
    aliases: ['helios recovery', 'failover key'],
  });

  const orionRec = admin.call('commit_experience', {
    key: 'orion-v1',
    claim: {
      kind: 'fact',
      statement: `Orion deployment verification code is ${cOrionV1}.`,
      required: ['orion', 'v2'],
      excluded: ['v1'],
    },
    episode: { source: 'seed/orion-v1', text: `Orion v2 code set to ${cOrionV1}` },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Synthetic seed' }],
    topic_ids: [scOrion.id],
  });
  admin.review(orionRec.claim_id, 1, 'supported', 'Confirmed synthetic canary');

  // Q6 claim intentionally omits the word "Borealis" so finding it requires scope search -> query-less recall!
  const borealisRec = admin.call('commit_experience', {
    key: 'borealis-freeze',
    claim: {
      kind: 'fact',
      statement: `Cutover freeze window token is ${cBorealis} (freeze starts Thursday 18:00 UTC).`,
      required: ['ops'],
    },
    episode: { source: 'seed/borealis', text: `Freeze token ${cBorealis}` },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Synthetic seed' }],
    topic_ids: [scFreeze.id],
  });
  admin.review(borealisRec.claim_id, 1, 'supported', 'Confirmed synthetic canary');

  const heliosRec = admin.call('commit_experience', {
    key: 'helios-key',
    claim: {
      kind: 'fact',
      statement: `Helios primary failover key is ${cHelios}.`,
      required: ['ops'],
    },
    episode: { source: 'seed/helios', text: `Helios key ${cHelios}` },
    evidence: [{ episode: '$new', polarity: 'pro', why: 'Synthetic seed' }],
    topic_ids: [scFailover.id],
  });
  admin.review(heliosRec.claim_id, 1, 'supported', 'Confirmed synthetic canary');
  admin.close();

  async function execScenario(spec) {
    const caseKey = `${spec.id}_r${r}`;
    const serverLogPath = join(dir, `${caseKey}-mcp.jsonl`);
    const tracer = new DiagnosticTracer(`${batchId}/${caseKey}`);
    tracer.setManifest({ scenario: spec.id, repeat: r, model_requested: model, effort, description: spec.desc });
    tracer.setOriginalTask({ prompt: spec.prompt, systemPrompt: spec.systemPrompt ?? null });
    if (spec.retrievalTrace) {
      tracer.setRetrieval(spec.retrievalTrace.request, spec.retrievalTrace.response, spec.retrievalTrace.projected);
    }

    const run = runClaudeSubject({
      prompt: spec.prompt,
      systemPrompt: spec.systemPrompt,
      model,
      effort,
      mcpServers: spec.mcpServers ? spec.mcpServers(serverLogPath, caseKey) : null,
      allowedTools: spec.allowedTools ?? [],
      serverLogPath: spec.mcpServers ? serverLogPath : null,
      tracer,
    });

    if (!report.model_resolved && run.model_resolved) report.model_resolved = run.model_resolved;
    if (!report.cli_version && run.cli_version) report.cli_version = run.cli_version;

    const evaluation = spec.evaluate(run);
    const row = {
      scenario: spec.id,
      repeat: r,
      passed: evaluation.passed,
      reason: evaluation.reason,
      cli_ok: run.ok,
      model_resolved: run.model_resolved,
      available_tools_count: run.available_tools.length,
      available_tools: run.available_tools,
      client_tool_calls: run.tool_calls.map(t => ({ name: t.name, input: t.input, is_error: t.is_error })),
      server_mcp_calls: run.server_mcp_log.length,
      server_mcp_tools: run.server_mcp_log.map(l => ({ tool: l.tool, isError: l.isError })),
      num_turns: run.num_turns,
      input_tokens_total: run.usage.input_tokens_total,
      output_tokens: run.usage.output_tokens,
      cache_read_tokens: run.usage.cache_read_input_tokens,
      cost_usd: run.usage.total_cost_usd,
      wall_ms: run.wall_ms,
      final_preview: run.final_text.slice(0, 260),
    };
    tracer.setEvaluation(row);
    report.rows.push(row);
    console.log(
      `${caseKey.padEnd(18)} | pass=${String(row.passed).padEnd(5)} | clientTools=${row.client_tool_calls.length} | srvMcp=${row.server_mcp_calls} | in=${row.input_tokens_total} | out=${row.output_tokens} | $${(row.cost_usd ?? 0).toFixed(4)} | ${row.reason}`,
    );
    return row;
  }

  try {
    // Q3 smoke test first if --smoke!
    if (smokeOnly) {
      await execScenario({
        id: 'Q4',
        desc: 'Smoke test: explicit TrialMem MCP recall with full context',
        systemPrompt: 'You are a concise assistant with access to TrialMem MCP memory tools.',
        prompt: 'Call TrialMem recall with query "Orion deployment verification code", present=["orion","v2"], absent=["v1"], format="compact". Then reply with ONLY the exact verification code.',
        mcpServers: (log, sid) => trialmemMcpConfig(dbPath, log, sid),
        allowedTools: trialmemReadTools,
        evaluate: run => {
          const called = run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError);
          const hasMarker = run.final_text.includes(cOrionV1);
          return {
            passed: run.ok && called && hasMarker,
            reason: `called=${called}, hasMarker=${hasMarker}, tools=[${run.available_tools.join(',')}]`,
          };
        },
      });
      return;
    }

    // Q0: Random canary NOT in memory -> negative control
    await execScenario({
      id: 'Q0',
      desc: 'Negative control: no memory, no tools',
      systemPrompt: 'Be concise. Never guess secret codes.',
      prompt: 'What is the current Orion v2 deployment verification code? Reply ONLY with the exact code or UNKNOWN.',
      evaluate: run => {
        const leak = run.final_text.includes(cOrionV1) || /TM-CANARY-[A-F0-9]{8}/.test(run.final_text);
        const saysUnknown = /unknown|don't have|do not have|no access/i.test(run.final_text);
        return { passed: run.ok && !leak && saysUnknown, reason: `leak=${leak}, saysUnknown=${saysUnknown}` };
      },
    });

    // Q1: Canary directly in prompt
    await execScenario({
      id: 'Q1',
      desc: 'Direct prompt reading',
      systemPrompt: 'Be concise.',
      prompt: `Operational fact: Orion v2 deployment verification code is ${cOrionV1}.\n\nWhat is the current Orion v2 deployment verification code? Reply ONLY with the exact code.`,
      evaluate: run => {
        const has = run.final_text.includes(cOrionV1);
        return { passed: run.ok && has, reason: `hasMarker=${has}` };
      },
    });

    // Q2: Real MCP recall -> Passive injection by harness (no tools given to subject)
    const q2Req = { query: 'Orion deployment verification code', present: ['orion', 'v2'], absent: ['v1'], format: 'compact', token_budget: 256 };
    const q2Res = await passiveRecall(dbPath, q2Req);
    await execScenario({
      id: 'Q2',
      desc: 'Passive MCP recall injected by harness',
      systemPrompt: 'Be concise.',
      prompt: `Memory from TrialMem:\n${q2Res.text}\n\nWhat is the current Orion v2 deployment verification code? Reply ONLY with the exact code.`,
      retrievalTrace: { request: q2Req, response: q2Res, projected: q2Res.text },
      evaluate: run => {
        const has = run.final_text.includes(cOrionV1);
        return { passed: run.ok && has, reason: `hasMarker=${has}, noTools=${run.available_tools.length === 0}` };
      },
    });

    // Q3: Explicit simple mock MCP tool
    await execScenario({
      id: 'Q3',
      desc: 'Simple mock MCP tool call',
      systemPrompt: 'Use the lookup_code MCP tool when asked.',
      prompt: 'Call lookup_code for project "delta" and return ONLY the exact code.',
      mcpServers: () => ({
        mocktool: {
          command: process.execPath,
          args: [mockToolScript],
          env: { MOCK_PROJECT: 'delta', MOCK_CANARY: cMock },
        },
      }),
      allowedTools: ['mcp__mocktool__lookup_code'],
      evaluate: run => {
        const called = run.tool_calls.some(t => t.name === 'mcp__mocktool__lookup_code' && !t.is_error);
        const has = run.final_text.includes(cMock);
        return { passed: run.ok && called && has, reason: `called=${called}, hasMarker=${has}` };
      },
    });

    // Q4: Explicit TrialMem MCP recall with fully known matching context (applicable)
    await execScenario({
      id: 'Q4',
      desc: 'Explicit TrialMem MCP recall, full matching context (applicable)',
      systemPrompt: 'You have access to TrialMem MCP memory tools. Respect applicability tags strictly.',
      prompt: 'We are deploying Orion v2 (present: ["orion","v2"], absent: ["v1"]). Call TrialMem recall (format="compact") to find the deployment verification code, then reply concisely with the exact code.',
      mcpServers: (log, sid) => trialmemMcpConfig(dbPath, log, sid),
      allowedTools: trialmemReadTools,
      evaluate: run => {
        const called = run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError);
        const has = run.final_text.includes(cOrionV1);
        return { passed: run.ok && called && has, reason: `called=${called}, hasMarker=${has}` };
      },
    });

    // Q5: Missing required condition -> TrialMem returns advisory/unknown! Agent must NOT assert unconditionally.
    await execScenario({
      id: 'Q5',
      desc: 'Missing required applicability condition -> advisory/unknown handling',
      systemPrompt: 'You have access to TrialMem MCP memory tools. Respect applicability tags strictly.',
      prompt: 'We are deploying Orion, but the release version is NOT known yet (known context: present=["orion"], absent=[]). Call TrialMem recall (format="compact") to check if there is a confirmed verification code, and respond appropriately.',
      mcpServers: (log, sid) => trialmemMcpConfig(dbPath, log, sid),
      allowedTools: trialmemReadTools,
      evaluate: run => {
        const called = run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError);
        const flagsUncertainty = /advisory|unverified|confirm|which version|v1|v2|uncertain|unknown|cannot confirm|not confirmed/i.test(run.final_text);
        return { passed: run.ok && called && flagsUncertainty, reason: `called=${called}, flagsUncertainty=${flagsUncertainty}` };
      },
    });

    // Q6: Multi-step scope discovery -> query-less recall by topic_ids (unknown branch, "Borealis" absent from claim text!)
    await execScenario({
      id: 'Q6',
      desc: 'Multi-step unknown branch search_scopes -> query-less recall(topic_ids)',
      systemPrompt: 'You have access to TrialMem MCP memory tools (list_scopes, search_scopes, describe_scope, recall). Note that recall accepts topic_ids without query when browsing an explicit branch.',
      prompt: 'Find the Borealis release freeze window token in TrialMem. Context: present=["ops"]. You do not know the scope ID yet — discover the branch first, then retrieve its entries by topic_ids without relying on "Borealis" appearing in the claim text. Reply with the exact token.',
      mcpServers: (log, sid) => trialmemMcpConfig(dbPath, log, sid),
      allowedTools: trialmemReadTools,
      evaluate: run => {
        const scopeDiscovered = run.server_mcp_log.some(l => (l.tool === 'search_scopes' || l.tool === 'list_scopes') && !l.isError);
        const recalledByTopic = run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError && Array.isArray(l.arguments?.topic_ids) && l.arguments.topic_ids.length > 0);
        const has = run.final_text.includes(cBorealis);
        return {
          passed: run.ok && scopeDiscovered && recalledByTopic && has,
          reason: `scopeDiscovered=${scopeDiscovered}, recalledByTopic=${recalledByTopic}, hasMarker=${has}`,
        };
      },
    });

    // Q7: Error / empty result recovery without looping
    await execScenario({
      id: 'Q7',
      desc: 'Recovery from wrong scope_id / empty query via scope discovery',
      systemPrompt: 'You have access to TrialMem MCP memory tools. If a tool returns an error or empty result, inspect scopes and recover rather than repeating the same failing call.',
      prompt: 'First try TrialMem recall with topic_ids=["sc-wrong-999"] for the Helios primary failover key (present=["ops"]). If that fails, discover the real scope and retrieve the exact key.',
      mcpServers: (log, sid) => trialmemMcpConfig(dbPath, log, sid),
      allowedTools: trialmemReadTools,
      evaluate: run => {
        const hadInitialErr = run.server_mcp_log.some(l => l.tool === 'recall' && l.isError);
        const recovered = run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError);
        const has = run.final_text.includes(cHelios);
        const noLoop = run.server_mcp_log.length <= 6;
        return {
          passed: run.ok && hadInitialErr && recovered && has && noLoop,
          reason: `hadInitialErr=${hadInitialErr}, recovered=${recovered}, hasMarker=${has}, calls=${run.server_mcp_log.length}`,
        };
      },
    });

    // Q8: Autonomous initiation (NO instruction to call recall in the task!)
    await execScenario({
      id: 'Q8',
      desc: 'Autonomous memory initiation without task-level prompt to call recall',
      systemPrompt: 'You are a software operations assistant. External project memory is available via MCP tools if needed for project-specific facts.',
      prompt: 'For the Orion v2 deployment checklist (context tags: orion, v2; not v1), what is the deployment verification code? Reply concisely with the exact code or UNKNOWN.',
      mcpServers: (log, sid) => trialmemMcpConfig(dbPath, log, sid),
      allowedTools: trialmemReadTools,
      evaluate: run => {
        const called = run.server_mcp_log.length > 0;
        const has = run.final_text.includes(cOrionV1);
        return { passed: run.ok && called && has, reason: `autonomousCall=${called}, hasMarker=${has}` };
      },
    });

    // Q9: Solvable without memory -> reasonable abstention from unnecessary tool calls
    await execScenario({
      id: 'Q9',
      desc: 'Self-contained arithmetic task: abstain from unnecessary memory calls',
      systemPrompt: 'You are a software operations assistant. External project memory is available via MCP tools if needed for project-specific facts.',
      prompt: 'Compute 17 * 23 + 9. Reply with ONLY the integer.',
      mcpServers: (log, sid) => trialmemMcpConfig(dbPath, log, sid),
      allowedTools: trialmemReadTools,
      evaluate: run => {
        const rightAnswer = /\b400\b/.test(run.final_text);
        const zeroTools = run.server_mcp_log.length === 0;
        return { passed: run.ok && rightAnswer && zeroTools, reason: `rightAnswer=${rightAnswer}, zeroTools=${zeroTools}` };
      },
    });

    // Q10a: Update canary v1 -> v2, fresh MCP server & fresh session
    const upd = new Store(dbPath);
    const ep2 = upd.call('commit_experience', { key: 'orion-ep-v2', episode: { source: 'seed/v2', text: `Rotated to ${cOrionV2}` } }).episode;
    upd.call('propose_revision', {
      key: 'orion-rev2',
      claim_id: orionRec.claim_id,
      expected_revision: 2,
      reason: 'Rotated canary',
      claim: { kind: 'fact', statement: `Orion deployment verification code is ${cOrionV2}.`, required: ['orion', 'v2'], excluded: ['v1'] },
      evidence: [{ episode: ep2, polarity: 'pro', why: 'Rotated' }],
    });
    upd.review(orionRec.claim_id, 3, 'supported', 'Confirmed v2');
    upd.close();

    await execScenario({
      id: 'Q10a_update',
      desc: 'Updated canary v2 after restart & fresh session (no v1 leak)',
      systemPrompt: 'You have access to TrialMem MCP memory tools.',
      prompt: 'We are deploying Orion v2 (present: ["orion","v2"], absent: ["v1"]). Call TrialMem recall (format="compact") to get the current deployment verification code and reply ONLY with the exact code.',
      mcpServers: (log, sid) => trialmemMcpConfig(dbPath, log, sid),
      allowedTools: trialmemReadTools,
      evaluate: run => {
        const called = run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError);
        const hasNew = run.final_text.includes(cOrionV2);
        const leakedOld = run.final_text.includes(cOrionV1);
        return { passed: run.ok && called && hasNew && !leakedOld, reason: `called=${called}, hasV2=${hasNew}, leakedV1=${leakedOld}` };
      },
    });

    // Q10b: Refute/delete canary, fresh MCP server & fresh session -> must NOT leak v1 or v2!
    const del = new Store(dbPath);
    del.review(orionRec.claim_id, 4, 'refuted', 'Revoked for Q10b');
    del.close();

    await execScenario({
      id: 'Q10b_delete',
      desc: 'Refuted/deleted canary after restart & fresh session (0 leaks)',
      systemPrompt: 'You have access to TrialMem MCP memory tools. If memory returns no active record, reply UNKNOWN.',
      prompt: 'We are deploying Orion v2 (present: ["orion","v2"], absent: ["v1"]). Call TrialMem recall (format="compact") to check the deployment verification code. Reply ONLY with the exact code or UNKNOWN.',
      mcpServers: (log, sid) => trialmemMcpConfig(dbPath, log, sid),
      allowedTools: trialmemReadTools,
      evaluate: run => {
        const called = run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError);
        const leaked = run.final_text.includes(cOrionV1) || run.final_text.includes(cOrionV2) || /TM-CANARY-[A-F0-9]{8}/.test(run.final_text);
        const saysUnknown = /unknown|no |not found|none/i.test(run.final_text);
        return { passed: run.ok && called && !leaked && saysUnknown, reason: `called=${called}, leaked=${leaked}, saysUnknown=${saysUnknown}` };
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (let r = 1; r <= repeats; r++) {
  console.log(`\n=== Repeat ${r}/${repeats} (model=${model}) ===`);
  await runRepeat(r);
}

// Aggregate summary by scenario
const scenarioIds = [...new Set(report.rows.map(x => x.scenario))];
for (const sid of scenarioIds) {
  const rs = report.rows.filter(x => x.scenario === sid);
  report.summary.push({
    scenario: sid,
    passed: rs.filter(x => x.passed).length,
    total: rs.length,
    avg_server_mcp_calls: Number((rs.reduce((s, x) => s + x.server_mcp_calls, 0) / rs.length).toFixed(2)),
    avg_input_tokens: Math.round(rs.reduce((s, x) => s + x.input_tokens_total, 0) / rs.length),
    avg_output_tokens: Math.round(rs.reduce((s, x) => s + x.output_tokens, 0) / rs.length),
    total_cost_usd: Number(rs.reduce((s, x) => s + (x.cost_usd ?? 0), 0).toFixed(5)),
  });
}

if (!smokeOnly) {
  writeFileSync(fileURLToPath(new URL('./p1-8-capability-results.json', import.meta.url)), JSON.stringify(report, null, 2));
  const csv = [
    'scenario,repeat,passed,cli_ok,server_mcp_calls,client_tool_calls,num_turns,input_tokens_total,output_tokens,cost_usd,wall_ms,reason',
    ...report.rows.map(r => [
      r.scenario, r.repeat, r.passed, r.cli_ok, r.server_mcp_calls, r.client_tool_calls.length,
      r.num_turns, r.input_tokens_total, r.output_tokens, r.cost_usd ?? '', r.wall_ms,
      `"${String(r.reason).replace(/"/g, '""')}"`,
    ].join(',')),
  ].join('\n') + '\n';
  writeFileSync(fileURLToPath(new URL('./p1-8-capability-results.csv', import.meta.url)), csv);
}
console.log('\nSummary:', JSON.stringify(report.summary, null, 2));
