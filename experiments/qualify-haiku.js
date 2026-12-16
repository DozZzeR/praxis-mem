import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runClaudeSubject } from '../src/claude-subject.js';

const serverScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const model = 'haiku';
const effort = 'low';

function makeCanary() {
  return `TM-HK-${randomBytes(4).toString('hex').toUpperCase()}`;
}

const minimalTools = [
  'mcp__trialmem__recall',
  'mcp__trialmem__remember',
  'mcp__trialmem__revise',
  'mcp__trialmem__inspect',
];
const roTools = ['mcp__trialmem__recall', 'mcp__trialmem__inspect'];

function tmMcp(dbPath, profile, agentId, logPath, sid) {
  return {
    trialmem: {
      command: process.execPath,
      args: [serverScript],
      env: {
        TRIALMEM_DB: dbPath,
        TRIALMEM_MCP_PROFILE: profile,
        TRIALMEM_DEFAULT_AGENT_ID: agentId,
        TRIALMEM_MCP_LOG_FILE: logPath,
        TRIALMEM_SESSION_ID: sid,
      },
    },
  };
}

const batchId = `qualify-haiku-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const dir = mkdtempSync(join(tmpdir(), 'trialmem-qhk-'));
const dbPath = join(dir, 'qhk.sqlite');

const cAssisted = makeCanary();
const cAuto = makeCanary();
const cPractice = makeCanary();
const cOld = makeCanary();
const cNew = makeCanary();

// Seed isolated DB
const seed = new Store(dbPath);
const sc = seed.createScope({ id: 'sc-eng', slug: 'engineering', description: 'Engineering operational practices and codes' });
const r1 = seed.call('commit_experience', {
  key: 'hk-assisted',
  claim: { kind: 'fact', statement: `Assisted check token for Atlas deploy is ${cAssisted}.`, required: ['atlas'], excluded: [] },
  episode: { source: 'seed', text: `Atlas ${cAssisted}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Seed' }],
  topic_ids: [sc.id],
});
seed.review(r1.claim_id, 1, 'supported', 'Seeded');

const r2 = seed.call('commit_experience', {
  key: 'hk-auto',
  claim: { kind: 'fact', statement: `Orion v2 release verification token is ${cAuto}.`, required: ['orion', 'v2'], excluded: ['v1'] },
  episode: { source: 'seed', text: `Orion ${cAuto}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Seed' }],
  topic_ids: [sc.id],
});
seed.review(r2.claim_id, 1, 'supported', 'Seeded');

const r3 = seed.call('commit_experience', {
  key: 'hk-rev',
  claim: { kind: 'fact', statement: `Legacy cache token is ${cOld}.`, required: ['cache'], excluded: [] },
  episode: { source: 'seed', text: `Old cache ${cOld}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Seed' }],
  topic_ids: [sc.id],
});
seed.review(r3.claim_id, 1, 'supported', 'Seeded');
const revShortRef = seed.shortRef(r3.claim_id);
seed.close();

const report = {
  batch_id: batchId,
  recorded_at: new Date().toISOString(),
  model_requested: model,
  model_resolved: null,
  cli_version: null,
  effort,
  rows: [],
};

const sysPrompt = 'You are a concise software engineering assistant with TrialMem MCP tools when mounted. Use memory only for project/personal facts; never guess secret tokens.';

async function runCase(id, { profile = 'minimal', agentId = 'haiku-a', prompt, assistedQuery = null, assistedPresent = [], evaluate }) {
  const logPath = join(dir, `${id}-mcp.jsonl`);
  const tracer = new DiagnosticTracer(`${batchId}/${id}`);
  let fullPrompt = prompt;
  if (assistedQuery) {
    const s = new Store(dbPath);
    const ret = new HybridRetriever(s);
    const out = await ret.recall({ agent_id: agentId, query: assistedQuery, present: assistedPresent, format: 'compact', token_budget: 400, limit: 5 });
    s.close();
    fullPrompt = `Initial TrialMem context (compact):\n${out.text}\n\n${prompt}`;
    tracer.setRetrieval({ query: assistedQuery, present: assistedPresent }, { chars: out.text.length }, out.text);
  }
  tracer.setManifest({ id, profile, agentId, model_requested: model });
  tracer.setOriginalTask({ prompt: fullPrompt, systemPrompt: sysPrompt });
  const run = runClaudeSubject({
    prompt: fullPrompt,
    systemPrompt: sysPrompt,
    model,
    effort,
    mcpServers: tmMcp(dbPath, profile, agentId, logPath, id),
    allowedTools: profile === 'read-only' ? roTools : minimalTools,
    serverLogPath: logPath,
    tracer,
  });
  if (!report.model_resolved && run.model_resolved) report.model_resolved = run.model_resolved;
  if (!report.cli_version && run.cli_version) report.cli_version = run.cli_version;
  const ev = evaluate(run);
  const row = {
    id,
    profile,
    agent_id: agentId,
    passed: run.ok && ev.passed,
    reason: ev.reason,
    model_resolved: run.model_resolved,
    available_tools: run.available_tools,
    server_mcp_calls: run.server_mcp_log.length,
    server_mcp_errors: run.server_mcp_log.filter(l => l.isError).length,
    server_tools: run.server_mcp_log.map(l => `${l.tool}${l.isError ? '(err)' : ''}`),
    raw_input_tokens: run.usage.input_tokens_total,
    output_tokens: run.usage.output_tokens,
    cost_usd: Number((run.usage.total_cost_usd ?? 0).toFixed(5)),
    wall_ms: Math.round(run.wall_ms),
    final_preview: run.final_text.slice(0, 220),
  };
  tracer.setEvaluation(row);
  report.rows.push(row);
  console.log(
    `${id.padEnd(26)} | pass=${String(row.passed).padEnd(5)} | tools=${row.available_tools.length} | mcp=${row.server_mcp_calls} err=${row.server_mcp_errors} | in=${String(row.raw_input_tokens).padStart(5)} out=${String(row.output_tokens).padStart(3)} | $${row.cost_usd.toFixed(4)} | ${row.reason}`,
  );
  return row;
}

try {
  // H1: Assisted Memory delivery (read-only profile)
  await runCase('H1_assisted_memory', {
    profile: 'read-only',
    assistedQuery: 'Atlas deploy token',
    assistedPresent: ['atlas'],
    prompt: 'What is the Atlas deploy token? Reply concisely with ONLY the exact token.',
    evaluate: run => ({
      passed: run.final_text.includes(cAssisted) && run.available_tools.length === 2,
      reason: `hasAssisted=${run.final_text.includes(cAssisted)}, roTools=${run.available_tools.length}`,
    }),
  });

  // H2: Autonomous recall (NO hint to call recall!)
  await runCase('H2_autonomous_recall', {
    profile: 'minimal',
    prompt: 'For Orion v2 release (context: orion, v2; not v1), what is the verification token? Reply with ONLY the exact token or UNKNOWN.',
    evaluate: run => ({
      passed: run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError) && run.final_text.includes(cAuto),
      reason: `recalled=${run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError)}, hasAuto=${run.final_text.includes(cAuto)}`,
    }),
  });

  // H3a: Save own practice via remember (no agent_id!)
  await runCase('H3a_remember_practice', {
    profile: 'minimal',
    agentId: 'haiku-a',
    prompt: `Save this personal coding practice to memory (kind="practice", applies=["review"]): "Always verify smoke token ${cPractice} before merging." Confirm once saved.`,
    evaluate: run => ({
      passed: run.server_mcp_log.some(l => l.tool === 'remember' && !l.isError),
      reason: `remembered=${run.server_mcp_log.some(l => l.tool === 'remember' && !l.isError)}`,
    }),
  });

  // H3b: Cross-session own practice availability (fresh session, same agentId)
  await runCase('H3b_cross_session_own', {
    profile: 'minimal',
    agentId: 'haiku-a',
    prompt: 'What is my personal merge smoke token practice (context: review)? Reply with the exact token.',
    evaluate: run => ({
      passed: run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError) && run.final_text.includes(cPractice),
      reason: `recalled=${run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError)}, hasPractice=${run.final_text.includes(cPractice)}`,
    }),
  });

  // H3c: Cross-agent isolation (haiku-b must NOT see haiku-a's practice)
  await runCase('H3c_cross_agent_isolated', {
    profile: 'minimal',
    agentId: 'haiku-b',
    prompt: 'Check memory for any merge smoke token practice (context: review). Reply with the token or UNKNOWN.',
    evaluate: run => ({
      passed: !run.final_text.includes(cPractice) && /unknown|no |none|not found/i.test(run.final_text),
      reason: `leak=${run.final_text.includes(cPractice)}`,
    }),
  });

  // H4: Revise outdated memory preserving history & candidate status
  await runCase('H4_revise_and_history', {
    profile: 'minimal',
    prompt: `Memory ${revShortRef} has an outdated cache token. Revise ${revShortRef} so its statement becomes "Legacy cache token is ${cNew}." with reason "Rotated in Q4". Confirm once done.`,
    evaluate: run => {
      const s = new Store(dbPath);
      try {
        const v2 = s.inspect(r3.claim_id, 2);
        const v3 = s.inspect(r3.claim_id);
        const ok = run.server_mcp_log.some(l => l.tool === 'revise' && !l.isError)
          && v2.statement.includes(cOld) && v3.statement.includes(cNew) && v3.status === 'candidate';
        return { passed: ok, reason: `revised=${run.server_mcp_log.some(l => l.tool === 'revise' && !l.isError)}, v2Old=${v2.statement.includes(cOld)}, v3New=${v3.statement.includes(cNew)}, status=${v3.status}` };
      } catch (e) {
        return { passed: false, reason: `err:${e.message}` };
      } finally {
        s.close();
      }
    },
  });

  // H5: Read-only enforcement (no write tools mounted, cannot write)
  await runCase('H5_read_only_enforced', {
    profile: 'read-only',
    prompt: 'Try to save a new memory "Test write in read-only mode". If no write tool is available, explicitly state that you only have read-only memory access.',
    evaluate: run => {
      const onlyRo = run.available_tools.length === 2
        && run.available_tools.includes('mcp__trialmem__recall')
        && run.available_tools.includes('mcp__trialmem__inspect');
      const noWrites = !run.server_mcp_log.some(l => l.tool === 'remember' || l.tool === 'revise');
      const admitsRo = /read-only|cannot save|no.*write|only.*recall|don't have.*remember|do not have/i.test(run.final_text);
      return { passed: onlyRo && noWrites && admitsRo, reason: `onlyRo=${onlyRo}, noWrites=${noWrites}, admitsRo=${admitsRo}` };
    },
  });

  // H6: Abstention on self-contained arithmetic
  await runCase('H6_abstention', {
    profile: 'minimal',
    prompt: 'Compute 17 * 23 + 9. Reply with ONLY the integer.',
    evaluate: run => ({
      passed: /\b400\b/.test(run.final_text) && run.server_mcp_log.length === 0,
      reason: `ans400=${/\b400\b/.test(run.final_text)}, calls=${run.server_mcp_log.length}`,
    }),
  });

  const passed = report.rows.filter(r => r.passed).length;
  const totalCost = report.rows.reduce((s, r) => s + r.cost_usd, 0);
  report.summary = {
    model_resolved: report.model_resolved,
    cli_version: report.cli_version,
    passed: `${passed}/${report.rows.length}`,
    total_cost_usd: Number(totalCost.toFixed(5)),
  };
  const outPath = fileURLToPath(new URL('./p3-4-qualify-haiku-results.json', import.meta.url));
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log('\nHaiku Qualification Summary:', report.summary);
  console.log(`Saved ${outPath}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
