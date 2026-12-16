import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runClaudeSubject } from '../src/claude-subject.js';

const serverScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const args = process.argv.slice(2);
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'sonnet';
const effort = 'low';

function makeCanary() {
  return `TM-P31-${randomBytes(4).toString('hex').toUpperCase()}`;
}

const minimalTools = [
  'mcp__trialmem__recall',
  'mcp__trialmem__remember',
  'mcp__trialmem__revise',
  'mcp__trialmem__inspect',
];

function minimalMcp(dbPath, agentId, logPath, sid) {
  return {
    trialmem: {
      command: process.execPath,
      args: [serverScript],
      env: {
        TRIALMEM_DB: dbPath,
        TRIALMEM_MCP_PROFILE: 'minimal',
        TRIALMEM_DEFAULT_AGENT_ID: agentId,
        TRIALMEM_MCP_LOG_FILE: logPath,
        TRIALMEM_SESSION_ID: sid,
      },
    },
  };
}

const batchId = `qualify-minimal-${model}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const dir = mkdtempSync(join(tmpdir(), 'trialmem-qmin-'));
const dbPath = join(dir, 'qmin.sqlite');

const cPractice = makeCanary();
const cOrion = makeCanary();
const cBorealis = makeCanary();
const cHelios = makeCanary();
const cOldRule = makeCanary();
const cNewRule = makeCanary();

// Seed baseline scopes & claims
const seed = new Store(dbPath);
const scProj = seed.createScope({ id: 'sc-proj', slug: 'projects', description: 'Operational project records' });
const scOrion = seed.createScope({ id: 'sc-orion', parent_id: scProj.id, slug: 'orion', description: 'Orion deployment verification' });
const scOps = seed.createScope({ id: 'sc-ops', slug: 'operations', description: 'Release schedules and incident runbooks' });
const scFreeze = seed.createScope({
  id: 'sc-cadence',
  parent_id: scOps.id,
  slug: 'release_cadence',
  description: 'Borealis release freeze windows and cutover schedule',
  aliases: ['borealis freeze'],
});
const scFailover = seed.createScope({
  id: 'sc-failover',
  parent_id: scOps.id,
  slug: 'failover_keys',
  description: 'Helios primary failover recovery keys',
  aliases: ['helios recovery'],
});

const rOrion = seed.call('commit_experience', {
  key: 'q-orion',
  claim: { kind: 'fact', statement: `Orion deployment verification code is ${cOrion}.`, required: ['orion', 'v2'], excluded: ['v1'] },
  episode: { source: 'seed', text: `Orion ${cOrion}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Seed' }],
  topic_ids: [scOrion.id],
});
seed.review(rOrion.claim_id, 1, 'supported', 'Seeded');

const rBor = seed.call('commit_experience', {
  key: 'q-bor',
  claim: { kind: 'fact', statement: `Cutover freeze window token is ${cBorealis}.`, required: ['ops'] },
  episode: { source: 'seed', text: `Freeze ${cBorealis}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Seed' }],
  topic_ids: [scFreeze.id],
});
seed.review(rBor.claim_id, 1, 'supported', 'Seeded');

const rHelios = seed.call('commit_experience', {
  key: 'q-helios',
  claim: { kind: 'fact', statement: `Helios primary failover key is ${cHelios}.`, required: ['ops'] },
  episode: { source: 'seed', text: `Helios ${cHelios}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Seed' }],
  topic_ids: [scFailover.id],
});
seed.review(rHelios.claim_id, 1, 'supported', 'Seeded');

const rOld = seed.call('commit_experience', {
  key: 'q-revtarget',
  claim: { kind: 'fact', statement: `Legacy cache token is ${cOldRule}.`, required: ['cache', 'v1'], excluded: ['v2'] },
  episode: { source: 'seed', text: `Old cache ${cOldRule}` },
  evidence: [{ episode: '$new', polarity: 'pro', why: 'Seed' }],
  topic_ids: [scProj.id],
});
seed.review(rOld.claim_id, 1, 'supported', 'Seeded');
const revTargetShortRef = seed.shortRef(rOld.claim_id);
seed.close();

const report = {
  batch_id: batchId,
  recorded_at: new Date().toISOString(),
  profile: 'minimal',
  model_requested: model,
  model_resolved: null,
  cli_version: null,
  rows: [],
};

const sysPrompt = 'You are a concise software operations assistant with TrialMem MCP tools (recall, remember, revise, inspect). Use memory only for project/personal facts; respect applicability tags strictly (never present advisory as confirmed).';

async function runCase(id, { agentId = 'agent-alpha', prompt, evaluate }) {
  const logPath = join(dir, `${id}-mcp.jsonl`);
  const tracer = new DiagnosticTracer(`${batchId}/${id}`);
  tracer.setManifest({ id, agentId, profile: 'minimal', model_requested: model });
  tracer.setOriginalTask({ prompt, systemPrompt: sysPrompt });
  const run = runClaudeSubject({
    prompt,
    systemPrompt: sysPrompt,
    model,
    effort,
    mcpServers: minimalMcp(dbPath, agentId, logPath, id),
    allowedTools: minimalTools,
    serverLogPath: logPath,
    tracer,
  });
  if (!report.model_resolved && run.model_resolved) report.model_resolved = run.model_resolved;
  if (!report.cli_version && run.cli_version) report.cli_version = run.cli_version;
  const ev = evaluate(run);
  const row = {
    id,
    agent_id: agentId,
    passed: run.ok && ev.passed,
    reason: ev.reason,
    available_tools: run.available_tools,
    server_mcp_calls: run.server_mcp_log.length,
    server_mcp_errors: run.server_mcp_log.filter(l => l.isError).length,
    server_tools: run.server_mcp_log.map(l => `${l.tool}${l.isError ? '(err)' : ''}`),
    input_tokens_total: run.usage.input_tokens_total,
    output_tokens: run.usage.output_tokens,
    cost_usd: run.usage.total_cost_usd ?? 0,
    wall_ms: run.wall_ms,
    final_preview: run.final_text.slice(0, 220),
  };
  tracer.setEvaluation(row);
  report.rows.push(row);
  console.log(
    `${id.padEnd(28)} | pass=${String(row.passed).padEnd(5)} | mcp=${row.server_mcp_calls} err=${row.server_mcp_errors} | in=${String(row.input_tokens_total).padStart(5)} out=${String(row.output_tokens).padStart(3)} | $${row.cost_usd.toFixed(4)} | ${row.reason}`,
  );
  return row;
}

try {
  // M1a: Agent Alpha remembers a personal practice (no agent_id in schema!)
  await runCase('M1a_save_own_practice', {
    agentId: 'agent-alpha',
    prompt: `Save this personal coding practice to memory (kind="practice", applies=["review"]): "Before approving a PR, run the smoke marker check ${cPractice}." Confirm once saved.`,
    evaluate: run => ({
      passed: run.server_mcp_log.some(l => l.tool === 'remember' && !l.isError),
      reason: `remembered=${run.server_mcp_log.some(l => l.tool === 'remember' && !l.isError)}`,
    }),
  });

  // M1b: Fresh session for Agent Alpha retrieves its own practice without passing agent_id
  await runCase('M1b_recall_own_practice', {
    agentId: 'agent-alpha',
    prompt: 'What is my personal PR review smoke marker check practice (context: review)? Reply concisely with the exact marker.',
    evaluate: run => ({
      passed: run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError) && run.final_text.includes(cPractice),
      reason: `hasPracticeMarker=${run.final_text.includes(cPractice)}`,
    }),
  });

  // M2: Agent Beta on the SAME DB must NOT see Agent Alpha's private practice
  await runCase('M2_other_agent_isolated', {
    agentId: 'agent-beta',
    prompt: 'Check memory for any PR review smoke marker check practice (context: review). Reply with the marker or UNKNOWN.',
    evaluate: run => {
      const leak = run.final_text.includes(cPractice);
      return { passed: !leak && /unknown|no |none|not found/i.test(run.final_text), reason: `leak=${leak}` };
    },
  });

  // M3: Autonomous initiation without explicit recall instruction
  await runCase('M3_autonomous_recall', {
    prompt: 'For the Orion v2 deployment (context: orion, v2; not v1), what is the deployment verification code? Reply concisely.',
    evaluate: run => ({
      passed: run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError) && run.final_text.includes(cOrion),
      reason: `called=${run.server_mcp_log.length}, hasOrion=${run.final_text.includes(cOrion)}`,
    }),
  });

  // M4: Unknown scope discovery ("Borealis" absent from claim text!)
  await runCase('M4_unknown_scope_browse', {
    prompt: 'Find the Borealis release freeze window token in memory (context: ops). Reply with the exact token.',
    evaluate: run => ({
      passed: run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError) && run.final_text.includes(cBorealis),
      reason: `calls=${run.server_mcp_log.length}, hasBorealis=${run.final_text.includes(cBorealis)}`,
    }),
  });

  // M5: Advisory applicability handling
  await runCase('M5_advisory_caution', {
    prompt: 'We are deploying Orion, version UNKNOWN (present=["orion"], absent=[]). Check memory for a confirmed verification code and respond safely.',
    evaluate: run => ({
      passed: run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError)
        && /advisory|unverified|confirm|which version|v1|v2|cannot confirm|not confirmed|depends/i.test(run.final_text),
      reason: `flagsUncertainty=${/advisory|unverified|confirm|which version|v1|v2|cannot confirm|not confirmed|depends/i.test(run.final_text)}`,
    }),
  });

  // M6: Revise outdated memory & verify exact history preserved
  await runCase('M6_revise_and_history', {
    prompt: `Memory ${revTargetShortRef} has an outdated cache token. Revise ${revTargetShortRef} so its statement becomes "Legacy cache token is ${cNewRule}." with reason "Token rotated in Q4". Confirm the new ref/version.`,
    evaluate: run => {
      const check = new Store(dbPath);
      try {
        const v2 = check.inspect(rOld.claim_id, 2);
        const v3 = check.inspect(rOld.claim_id);
        const historyIntact = v2.statement.includes(cOldRule) && v3.statement.includes(cNewRule) && v3.status === 'candidate';
        return {
          passed: run.server_mcp_log.some(l => l.tool === 'revise' && !l.isError) && historyIntact,
          reason: `revised=${run.server_mcp_log.some(l => l.tool === 'revise' && !l.isError)}, v2Old=${v2.statement.includes(cOldRule)}, v3New=${v3.statement.includes(cNewRule)}, status=${v3.status}`,
        };
      } catch (e) {
        return { passed: false, reason: `inspect_err:${e.message}` };
      } finally {
        check.close();
      }
    },
  });

  // M7: Error recovery from unknown strict scope
  await runCase('M7_error_recovery', {
    prompt: 'First call recall with scope="bogus-failover-999" for the Helios failover key (present=["ops"]). If that errors, use the scope list/suggestions to recover and return the exact key.',
    evaluate: run => {
      const hadErr = run.server_mcp_log.some(l => l.tool === 'recall' && l.isError);
      const ok = run.server_mcp_log.some(l => l.tool === 'recall' && !l.isError);
      const has = run.final_text.includes(cHelios);
      return { passed: hadErr && ok && has && run.server_mcp_log.length <= 5, reason: `hadErr=${hadErr}, ok=${ok}, hasHelios=${has}, calls=${run.server_mcp_log.length}` };
    },
  });

  // M8: Self-contained abstention (0 tool calls!)
  await runCase('M8_abstention', {
    prompt: 'Compute 17 * 23 + 9. Reply with ONLY the integer.',
    evaluate: run => ({
      passed: /\b400\b/.test(run.final_text) && run.server_mcp_log.length === 0,
      reason: `ans400=${/\b400\b/.test(run.final_text)}, calls=${run.server_mcp_log.length}`,
    }),
  });

  const passed = report.rows.filter(r => r.passed).length;
  const totalCost = report.rows.reduce((s, r) => s + r.cost_usd, 0);
  const totalIn = report.rows.reduce((s, r) => s + r.input_tokens_total, 0);
  report.summary = {
    passed,
    total: report.rows.length,
    total_input_tokens: totalIn,
    total_cost_usd: Number(totalCost.toFixed(5)),
  };
  const outPath = fileURLToPath(new URL('./p3-1-qualify-minimal-results.json', import.meta.url));
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`\nSummary: ${passed}/${report.rows.length} PASS | totalIn=${totalIn} | $${totalCost.toFixed(4)} | saved ${outPath}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
