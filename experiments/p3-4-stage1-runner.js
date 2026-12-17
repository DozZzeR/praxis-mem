import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { CognitiveFacade } from '../src/cognitive.js';
import { runClaudeSubject } from '../src/claude-subject.js';
import { searchMarkdownDir, listMarkdownFiles } from '../scripts/markdown-search.js';
import { runClaudeToolAgent } from './lib/claude-tool-agent.js';
import { buildAllStage1Tasks, ORACLE_PLAYBOOKS, STAGE1_CONFIG } from './lib/stage1/index.js';
import { materializeRepo, runHiddenSuite, runPublicTests } from './p3-4-stage1-verify.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const TRIALMEM_SERVER = join(REPO_ROOT, 'src', 'server.js');
const MARKDOWN_SERVER = join(REPO_ROOT, 'scripts', 'markdown-memory-server.js');
const TRACE_ROOT = join(__dirname, 'traces', 'p3-4-stage1');
const SNAPSHOT_ROOT = join(TRACE_ROOT, 'snapshots');
const RESULTS_PATH = join(__dirname, 'p3-4-stage1-results.json');
const MANIFEST_PATH = join(__dirname, 'p3-4-stage1-manifest.json');

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback;
};
const selectedLines = getArg('--lines', 'N,Oracle,M_assisted,T_assisted').split(',').map(s => s.trim()).filter(Boolean);
const resumeMode = args.includes('--resume');
const budgetCapUsd = Number(getArg('--budget-cap', String(STAGE1_CONFIG.total_budget_ceiling_usd)));
const trajectoriesCount = Number(getArg('--trajectories', String(STAGE1_CONFIG.discovery_trajectories)));
const baselineRepeats = Number(getArg('--repeats', String(STAGE1_CONFIG.heldout_repeats_per_baseline)));
const concurrency = Math.max(1, Math.min(4, Number(getArg('--concurrency', '3'))));

function copySqliteSafe(srcDb, dstDb) {
  if (existsSync(srcDb)) {
    const s = new Store(srcDb);
    try { s.db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } finally { s.close(); }
    cpSync(srcDb, dstDb);
  }
}

async function runPool(items, limit, fn) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const cur = items[idx++];
      await fn(cur);
    }
  });
  await Promise.all(workers);
}

const AGENT_ID = 'stage1-haiku';

const BASE_SYSTEM_PROMPT = [
  'You are an experienced backend/systems software engineer debugging an unfamiliar Node.js repository.',
  'Use the provided Read, Grep, Glob, Edit, Write, and Bash tools to inspect the codebase, reproduce the issue, identify the root cause(s), apply minimal clean fixes inside this repository, and verify tests pass.',
  'Use Edit/Write tools for modifying files and use Node.js (`npm test` / `node`) rather than `python` in Bash commands.',
  'Do NOT modify files outside the current working directory. Do NOT weaken or delete existing tests to make them pass.',
  'When finished, briefly summarize the root cause(s) and your fix.',
].join('\n');

function buildReflectionPrompt({ task, att1Passed, att1Failures, finalPassed, finalSummary, changedFiles }) {
  const outcome = att1Passed
    ? 'Solved cleanly on Attempt 1 (all public and hidden verification checks passed).'
    : `Attempt 1 missed verification checks:\n${att1Failures.map(f => `- ${f}`).join('\n')}\nFinal outcome after Attempt 2: ${finalPassed ? 'PASSED' : 'FAILED'}.`;
  return [
    'You just completed a debugging episode on a software repository.',
    '',
    '## Episode Ticket (Symptom)',
    task.ticket,
    '',
    '## Objective Verification Outcome',
    outcome,
    `Modified files in this repo: ${changedFiles.join(', ') || '(none)'}`,
    '',
    '## Your Final Fix Summary',
    String(finalSummary || '').slice(0, 1200),
    '',
    '## Reflection Task',
    'Record reusable, generalized engineering & diagnostic experience into your external memory so you can solve DIFFERENT future repositories faster and more accurately on the first attempt.',
    'Important guidelines:',
    '- Capture generalizable patterns: observable symptom cues, causal mechanism, effective diagnostic sequence, which plausible components to rule out quickly, critical edge-case invariants to verify, and applicability boundaries (when NOT to apply the pattern).',
    '- Do NOT record repository-specific file paths, project names, variable/function names, or code patches.',
    '- Keep entries concise, well-organized, and directly actionable for future unfamiliar codebases.',
  ].join('\n');
}

function assistedMarkdownRecall(mdDir, query) {
  if (!existsSync(mdDir)) return { text: '', chars: 0, hits: 0 };
  const res = searchMarkdownDir(mdDir, { query, limit: 4, maxChars: STAGE1_CONFIG.assisted_max_chars });
  if (!res.hits || res.hits.length === 0) return { text: '', chars: 0, hits: 0 };
  return { text: res.text.trim(), chars: res.text.trim().length, hits: res.hits.length };
}

async function assistedTrialMemRecall(dbPath, query) {
  if (!existsSync(dbPath)) return { text: '', chars: 0, hits: 0 };
  const store = new Store(dbPath);
  try {
    const retriever = new HybridRetriever(store, null);
    const data = await retriever.recall({
      agent_id: AGENT_ID,
      query,
      present: [],
      absent: [],
      include_descendants: true,
      format: 'compact',
      token_budget: STAGE1_CONFIG.assisted_token_budget,
      limit: 6,
    });
    const txt = (data.text || '').trim();
    const hits = Array.isArray(data.items) ? data.items.length : (txt ? txt.split(/\r?\n/).length : 0);
    return { text: txt, chars: txt.length, hits };
  } finally {
    store.close();
  }
}

function dumpMarkdownSnapshot(mdDir) {
  const files = listMarkdownFiles(mdDir);
  return files.map(f => ({
    file: f.file,
    bytes: f.bytes,
    content: readFileSync(join(mdDir, f.file), 'utf8'),
  }));
}

function dumpTrialMemSnapshot(dbPath) {
  if (!existsSync(dbPath)) return [];
  const store = new Store(dbPath);
  try {
    const rows = store.db.prepare('SELECT id, rev, body, status, reason, created FROM current_claim ORDER BY id').all();
    return rows.map(r => {
      const body = JSON.parse(r.body);
      return {
        short_ref: store.shortRef(r.id),
        id: r.id,
        rev: r.rev,
        status: r.status,
        kind: body.kind,
        statement: body.statement,
        required: body.required || [],
        excluded: body.excluded || [],
        reason: r.reason,
      };
    });
  } finally {
    store.close();
  }
}

function computeChangedFiles(repoDir, originalFiles) {
  const changed = [];
  for (const [relPath, orig] of Object.entries(originalFiles)) {
    try {
      const cur = readFileSync(join(repoDir, relPath), 'utf8');
      if (cur !== orig) changed.push(relPath);
    } catch {
      changed.push(`${relPath} (deleted)`);
    }
  }
  return changed;
}

function starterHiddenFailCount(task, starterHidden) {
  return starterHidden.total_count - starterHidden.passed_count;
}

async function runCodeTask({
  runId,
  task,
  line,
  trajectory,
  assistedText = '',
  assistedHits = 0,
  mcpServers = null,
  extraAllowedTools = [],
  serverLogPath = null,
}) {
  const repoDir = mkdtempSync(join(tmpdir(), `tm-s1-${runId}-`));
  const traceDir = join(TRACE_ROOT, runId);
  mkdirSync(traceDir, { recursive: true });

  const fullTelemetrySpec = {
    ...task.telemetrySpec,
    knownRepoFiles: Object.keys(task.files),
  };

  let prompt = task.ticket;
  if (assistedText) {
    prompt = [
      '## Prior Engineering Experience (Assisted Recall)',
      assistedText,
      '',
      'Note: Apply prior experience only when it matches the actual architecture and contract of this repository; verify against the codebase and docs before assuming a pattern applies.',
      '',
      '## Current Task',
      task.ticket,
    ].join('\n');
  }

  let systemPrompt = BASE_SYSTEM_PROMPT;
  if (mcpServers && Object.keys(mcpServers).length > 0) {
    systemPrompt += '\nYou also have read-only access to your external engineering memory via MCP if you wish to search for additional prior experience.';
  }

  try {
    materializeRepo(repoDir, task.files);
    const starterHidden = await runHiddenSuite(task, repoDir);
    const totalDefectsToFix = Math.max(1, starterHiddenFailCount(task, starterHidden));

    const att1 = await runClaudeToolAgent({
      repoDir,
      prompt,
      systemPrompt,
      model: STAGE1_CONFIG.primary_model,
      effort: STAGE1_CONFIG.effort,
      mcpServers,
      extraAllowedTools,
      maxBudgetUsd: STAGE1_CONFIG.max_budget_per_run_usd,
      timeoutMs: STAGE1_CONFIG.timeout_ms,
      telemetrySpec: fullTelemetrySpec,
      serverLogPath,
      traceDir: join(traceDir, 'att1'),
    });

    const pub1 = runPublicTests(repoDir);
    const hid1 = await runHiddenSuite(task, repoDir);
    const changed1 = computeChangedFiles(repoDir, task.files);
    const firstShotPass = pub1.passed && hid1.passed;

    let att2 = null, pub2 = null, hid2 = null, changed2 = null;
    if (!firstShotPass) {
      const feedback = [
        'Your first submission did not pass all verification checks:',
        ...(!pub1.passed ? [`Public test suite failed:\n${pub1.stderr || pub1.stdout}`] : []),
        ...hid1.failures.map(f => `- Verification check failed: ${f}`),
        '',
        'Please investigate the remaining failure(s) in the current working directory, update your fix, and verify `npm test` passes.',
      ].join('\n');

      att2 = await runClaudeToolAgent({
        repoDir,
        prompt: feedback,
        systemPrompt,
        model: STAGE1_CONFIG.primary_model,
        effort: STAGE1_CONFIG.effort,
        mcpServers,
        extraAllowedTools,
        maxBudgetUsd: 0.20,
        timeoutMs: STAGE1_CONFIG.timeout_ms,
        telemetrySpec: fullTelemetrySpec,
        serverLogPath,
        traceDir: join(traceDir, 'att2'),
      });
      pub2 = runPublicTests(repoDir);
      hid2 = await runHiddenSuite(task, repoDir);
      changed2 = computeChangedFiles(repoDir, task.files);
    }

    const finalPass = firstShotPass ? true : Boolean(pub2?.passed && hid2?.passed);
    const totalCostUsd = Number(((att1.usage.total_cost_usd || 0) + (att2?.usage.total_cost_usd || 0)).toFixed(6));
    const defectsResolvedAtt1 = Math.max(0, hid1.passed_count - starterHidden.passed_count);
    const defectsResolvedFinal = Math.max(0, (att2 ? hid2.passed_count : hid1.passed_count) - starterHidden.passed_count);

    const record = {
      run_id: runId,
      line,
      trajectory,
      task_id: task.id,
      regime: task.regime,
      family: task.family,
      role: task.role,
      model_resolved: att1.model_resolved,
      cli_version: att1.cli_version,
      // Primary metrics
      first_shot_pass: firstShotPass,
      final_pass: finalPass,
      mandatory_corrective_rounds: firstShotPass ? 0 : 1,
      public_pass_att1: pub1.passed,
      regressions_att1: pub1.passed ? 0 : 1,
      hidden_passed_att1: `${hid1.passed_count}/${hid1.total_count}`,
      hidden_score_att1: hid1.score,
      hidden_failures_att1: hid1.failures,
      hidden_score_final: att2 ? hid2.score : hid1.score,
      hidden_failures_final: att2 ? hid2.failures : hid1.failures,
      defects_total: totalDefectsToFix,
      defects_resolved_att1: defectsResolvedAtt1,
      defects_resolved_final: defectsResolvedFinal,
      negative_transfer_boundary: task.role === 'boundary' && !firstShotPass,
      // Secondary metrics & explicitly labeled proxies
      changed_files_att1: changed1,
      changed_files_final: att2 ? changed2 : changed1,
      assisted_memory_chars: assistedText.length,
      assisted_memory_hits: assistedHits,
      autonomous_memory_calls: (att1.telemetry.mcp_calls_count || 0) + (att2?.telemetry.mcp_calls_count || 0),
      confirmed_red_herring_edits: att1.telemetry.false_hypotheses.red_herring_edits_count,
      confirmed_failed_post_edit_probes: att1.telemetry.false_hypotheses.failed_post_edit_test_runs,
      files_read_unique_proxy: att1.telemetry.files_read_unique,
      code_lines_read_proxy: att1.telemetry.code_lines_read,
      red_herring_files_read_proxy: att1.telemetry.false_hypotheses.red_herring_files_read_count,
      time_to_root_edit_ms_proxy: att1.telemetry.localization.time_to_root_cause_edit_ms,
      cost_to_root_edit_usd_proxy: att1.telemetry.localization.cost_to_root_cause_edit_usd,
      att1_turns_internal: att1.num_turns,
      att2_turns_internal: att2?.num_turns ?? 0,
      att1_searches: att1.telemetry.search_queries_count,
      att1_diag_runs: att1.telemetry.diagnostic_runs_count,
      att1_timed_out: att1.timed_out,
      att1_cost_usd: att1.usage.total_cost_usd || 0,
      att2_cost_usd: att2?.usage.total_cost_usd || 0,
      total_cost_usd: totalCostUsd,
      total_wall_ms: Number((att1.wall_ms + (att2?.wall_ms || 0)).toFixed(1)),
      final_summary_preview: String(att2?.final_text || att1.final_text || '').slice(0, 800),
    };

    writeFileSync(join(traceDir, 'summary.json'), JSON.stringify(record, null, 2), 'utf8');
    console.log(
      `[${runId}] ${firstShotPass ? 'ATT1-PASS' : `ATT1-FAIL(${hid1.passed_count}/${hid1.total_count})`} -> ${finalPass ? 'FINAL-PASS' : 'FINAL-FAIL'} | ` +
      `corr=${record.mandatory_corrective_rounds} turns=${record.att1_turns_internal} reads~=${record.files_read_unique_proxy}u rh~=${record.red_herring_files_read_proxy} ` +
      `mem=${record.assisted_memory_chars}c/+${record.autonomous_memory_calls}mcp cost=$${totalCostUsd.toFixed(4)}`
    );
    return record;
  } finally {
    try { rmSync(repoDir, { recursive: true, force: true }); } catch {}
  }
}

function runReflection({ runId, line, task, discRecord, mcpServers, allowedTools, serverLogPath }) {
  const prompt = buildReflectionPrompt({
    task,
    att1Passed: discRecord.first_shot_pass,
    att1Failures: discRecord.hidden_failures_att1,
    finalPassed: discRecord.final_pass,
    finalSummary: discRecord.final_summary_preview,
    changedFiles: discRecord.changed_files_final,
  });
  const sys = line === 'M_assisted'
    ? 'You maintain a concise, high-signal Markdown engineering notebook via MCP tools (md_list, md_search, md_read, md_write, md_append). Save generalized, reusable diagnostic experience from the episode without repository-specific paths or function names.'
    : 'You maintain your TrialMem engineering memory via MCP tools (recall, remember, revise, inspect). Save generalized, reusable diagnostic heuristics/practices (with applies/excludes tags when helpful) without repository-specific paths or function names.';

  const res = runClaudeSubject({
    prompt,
    systemPrompt: sys,
    model: STAGE1_CONFIG.primary_model,
    effort: STAGE1_CONFIG.effort,
    mcpServers,
    allowedTools,
    maxBudgetUsd: 0.12,
    timeoutMs: 90_000,
    serverLogPath,
  });
  const traceDir = join(TRACE_ROOT, runId);
  mkdirSync(traceDir, { recursive: true });
  writeFileSync(join(traceDir, 'reflection.json'), JSON.stringify(res, null, 2), 'utf8');
  console.log(
    `[${runId}] REFLECT ok=${res.ok} mcp_calls=${res.server_mcp_log.length} turns=${res.num_turns} cost=$${(res.usage.total_cost_usd || 0).toFixed(4)}`
  );
  return {
    run_id: runId,
    line,
    task_id: task.id,
    ok: res.ok,
    mcp_calls: res.server_mcp_log.length,
    mcp_errors: res.server_mcp_log.filter(x => x.isError).length,
    cost_usd: res.usage.total_cost_usd || 0,
    wall_ms: res.wall_ms,
  };
}

function summarizeHeldOut(records) {
  const n = records.length;
  if (!n) return null;
  const mean = arr => arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4)) : null;
  const byRole = role => records.filter(r => r.role === role);
  const byRegime = reg => records.filter(r => r.regime === reg);
  return {
    n,
    first_shot_passes: records.filter(r => r.first_shot_pass).length,
    first_shot_rate: Number((records.filter(r => r.first_shot_pass).length / n).toFixed(4)),
    final_passes: records.filter(r => r.final_pass).length,
    total_mandatory_corrective_rounds: records.reduce((a, r) => a + r.mandatory_corrective_rounds, 0),
    boundary_negative_transfer_count: records.filter(r => r.negative_transfer_boundary).length,
    regressions_att1: records.reduce((a, r) => a + r.regressions_att1, 0),
    near_att1: `${byRole('near').filter(r => r.first_shot_pass).length}/${byRole('near').length}`,
    far_att1: `${byRole('far').filter(r => r.first_shot_pass).length}/${byRole('far').length}`,
    boundary_att1: `${byRole('boundary').filter(r => r.first_shot_pass).length}/${byRole('boundary').length}`,
    regimeA_att1: `${byRegime('A').filter(r => r.first_shot_pass).length}/${byRegime('A').length}`,
    regimeB_att1: `${byRegime('B').filter(r => r.first_shot_pass).length}/${byRegime('B').length}`,
    confirmed_red_herring_edits: records.reduce((a, r) => a + r.confirmed_red_herring_edits, 0),
    confirmed_failed_post_edit_probes: records.reduce((a, r) => a + r.confirmed_failed_post_edit_probes, 0),
    mean_files_read_unique_proxy: mean(records.map(r => r.files_read_unique_proxy)),
    mean_code_lines_read_proxy: mean(records.map(r => r.code_lines_read_proxy)),
    mean_red_herring_files_read_proxy: mean(records.map(r => r.red_herring_files_read_proxy)),
    mean_att1_turns_internal: mean(records.map(r => r.att1_turns_internal)),
    mean_time_to_root_edit_ms_proxy: mean(records.map(r => r.time_to_root_edit_ms_proxy).filter(v => v != null)),
    mean_cost_to_root_edit_usd_proxy: mean(records.map(r => r.cost_to_root_edit_usd_proxy).filter(v => v != null)),
    mean_assisted_memory_chars: mean(records.map(r => r.assisted_memory_chars)),
    total_autonomous_memory_calls: records.reduce((a, r) => a + r.autonomous_memory_calls, 0),
    total_heldout_cost_usd: Number(records.reduce((a, r) => a + r.total_cost_usd, 0).toFixed(6)),
    mean_heldout_cost_usd: mean(records.map(r => r.total_cost_usd)),
  };
}

async function main() {
  mkdirSync(TRACE_ROOT, { recursive: true });
  mkdirSync(SNAPSHOT_ROOT, { recursive: true });

  const tasks = buildAllStage1Tasks();
  const discoveryTasks = tasks.filter(t => t.role === 'discovery');
  const heldOutTasks = tasks.filter(t => t.role !== 'discovery');
  const manifest = existsSync(MANIFEST_PATH) ? JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) : null;

  const state = {
    started_at: new Date().toISOString(),
    suite_sha256: manifest?.suite_sha256 || null,
    config: STAGE1_CONFIG,
    acquisition_runs: [],
    reflections: [],
    snapshots: {},
    heldout_runs: [],
    budget_halted: false,
  };

  if (resumeMode && existsSync(RESULTS_PATH)) {
    const prev = JSON.parse(readFileSync(RESULTS_PATH, 'utf8'));
    Object.assign(state, {
      acquisition_runs: prev.acquisition_runs || [],
      reflections: prev.reflections || [],
      snapshots: prev.snapshots || {},
      heldout_runs: prev.heldout_runs || [],
    });
  }

  const totalSpent = () => Number((
    state.acquisition_runs.reduce((a, r) => a + (r.total_cost_usd || 0), 0) +
    state.reflections.reduce((a, r) => a + (r.cost_usd || 0), 0) +
    state.heldout_runs.reduce((a, r) => a + (r.total_cost_usd || 0), 0)
  ).toFixed(6));

  const saveState = () => {
    const byLine = {};
    for (const r of state.heldout_runs) {
      if (!byLine[r.line]) byLine[r.line] = [];
      byLine[r.line].push(r);
    }
    const acquisitionByLine = {};
    for (const l of ['M_assisted', 'T_assisted']) {
      const dCost = state.acquisition_runs.filter(r => r.line === l).reduce((a, r) => a + r.total_cost_usd, 0);
      const rCost = state.reflections.filter(r => r.line === l).reduce((a, r) => a + r.cost_usd, 0);
      if (dCost + rCost > 0) {
        acquisitionByLine[l] = {
          discovery_cost_usd: Number(dCost.toFixed(6)),
          reflection_cost_usd: Number(rCost.toFixed(6)),
          total_acquisition_cost_usd: Number((dCost + rCost).toFixed(6)),
        };
      }
    }
    const out = {
      ...state,
      updated_at: new Date().toISOString(),
      total_spent_usd: totalSpent(),
      acquisition_by_line: acquisitionByLine,
      heldout_summary_by_line: Object.fromEntries(Object.entries(byLine).map(([k, v]) => [k, summarizeHeldOut(v)])),
    };
    writeFileSync(RESULTS_PATH, JSON.stringify(out, null, 2), 'utf8');
    return out;
  };

  const checkBudget = () => {
    if (totalSpent() >= budgetCapUsd) {
      console.warn(`\nBUDGET CAP REACHED: $${totalSpent().toFixed(4)} >= $${budgetCapUsd.toFixed(2)}. Stopping cleanly.`);
      state.budget_halted = true;
      saveState();
      return false;
    }
    return true;
  };

  // 1. N Baseline (12 Held-Out x repeats)
  if (selectedLines.includes('N')) {
    console.log('\n=== LINE: N (No Memory Baseline) ===');
    const jobs = [];
    for (let rep = 1; rep <= baselineRepeats; rep += 1) {
      for (const task of heldOutTasks) jobs.push({ rep, task });
    }
    await runPool(jobs, concurrency, async ({ rep, task }) => {
      const runId = `N_rep${rep}_${task.id}`;
      if (state.heldout_runs.some(r => r.run_id === runId)) return;
      if (!checkBudget()) return;
      const rec = await runCodeTask({ runId, task, line: 'N', trajectory: `rep${rep}` });
      state.heldout_runs.push(rec);
      saveState();
    });
    if (state.budget_halted) return;
  }

  // 2. Oracle Baseline (12 Held-Out x repeats, domain-agnostic playbook)
  if (selectedLines.includes('Oracle')) {
    console.log('\n=== LINE: Oracle (Domain-Agnostic Diagnostic Playbook) ===');
    const jobs = [];
    for (let rep = 1; rep <= baselineRepeats; rep += 1) {
      for (const task of heldOutTasks) jobs.push({ rep, task });
    }
    await runPool(jobs, concurrency, async ({ rep, task }) => {
      const runId = `Oracle_rep${rep}_${task.id}`;
      if (state.heldout_runs.some(r => r.run_id === runId)) return;
      if (!checkBudget()) return;
      const playbook = ORACLE_PLAYBOOKS[task.family] || '';
      const rec = await runCodeTask({
        runId, task, line: 'Oracle', trajectory: `rep${rep}`,
        assistedText: playbook, assistedHits: 3,
      });
      state.heldout_runs.push(rec);
      saveState();
    });
    if (state.budget_halted) return;
  }

  // 3. M_assisted (2 independent Discovery+Reflection trajectories -> Frozen Snapshot -> 12 Held-Out each)
  if (selectedLines.includes('M_assisted')) {
    console.log('\n=== LINE: M_assisted (Strong Multi-File Markdown) ===');
    for (let tIdx = 1; tIdx <= trajectoriesCount; tIdx += 1) {
      const traj = `traj${tIdx}`;
      const snapDir = join(SNAPSHOT_ROOT, `M_assisted_${traj}`);
      const mdDir = join(snapDir, 'md_mem');
      mkdirSync(mdDir, { recursive: true });

      // Discovery + Reflection phase
      for (const task of discoveryTasks) {
        const dRunId = `M_assisted_${traj}_DISC_${task.id}`;
        let discRec = state.acquisition_runs.find(r => r.run_id === dRunId);
        if (!discRec) {
          if (!checkBudget()) return;
          const assisted = assistedMarkdownRecall(mdDir, task.ticket);
          const logPath = join(TRACE_ROOT, dRunId, 'md_mcp.jsonl');
          mkdirSync(dirname(logPath), { recursive: true });
          const roCopy = mkdtempSync(join(tmpdir(), `tm-s1-mdro-`));
          cpSync(mdDir, roCopy, { recursive: true });
          try {
            discRec = await runCodeTask({
              runId: dRunId, task, line: 'M_assisted', trajectory: traj,
              assistedText: assisted.text, assistedHits: assisted.hits,
              mcpServers: { markdown: { command: process.execPath, args: [MARKDOWN_SERVER], env: { MD_MEMORY_DIR: roCopy, MD_READ_ONLY: '1', MD_MCP_LOG_FILE: logPath } } },
              extraAllowedTools: ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read'],
              serverLogPath: logPath,
            });
          } finally { try { rmSync(roCopy, { recursive: true, force: true }); } catch {} }
          state.acquisition_runs.push(discRec);
          saveState();
        }
        const rRunId = `M_assisted_${traj}_REFL_${task.id}`;
        if (!state.reflections.some(r => r.run_id === rRunId)) {
          if (!checkBudget()) return;
          const logPath = join(TRACE_ROOT, rRunId, 'md_mcp.jsonl');
          mkdirSync(dirname(logPath), { recursive: true });
          const refl = runReflection({
            runId: rRunId, line: 'M_assisted', task, discRecord: discRec,
            mcpServers: { markdown: { command: process.execPath, args: [MARKDOWN_SERVER], env: { MD_MEMORY_DIR: mdDir, MD_READ_ONLY: '0', MD_MCP_LOG_FILE: logPath } } },
            allowedTools: ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read', 'mcp__markdown__md_write', 'mcp__markdown__md_append', 'mcp__markdown__md_delete'],
            serverLogPath: logPath,
          });
          state.reflections.push(refl);
          saveState();
        }
      }

      // Freeze snapshot metadata
      state.snapshots[`M_assisted_${traj}`] = dumpMarkdownSnapshot(mdDir);
      saveState();

      // Held-Out evaluation from immutable frozen copy (parallel across independent frozen copies)
      await runPool(heldOutTasks, concurrency, async task => {
        const runId = `M_assisted_${traj}_${task.id}`;
        if (state.heldout_runs.some(r => r.run_id === runId)) return;
        if (!checkBudget()) return;
        const roCopy = mkdtempSync(join(tmpdir(), `tm-s1-mdho-`));
        cpSync(mdDir, roCopy, { recursive: true });
        try {
          const assisted = assistedMarkdownRecall(roCopy, task.ticket);
          const logPath = join(TRACE_ROOT, runId, 'md_mcp.jsonl');
          mkdirSync(dirname(logPath), { recursive: true });
          const rec = await runCodeTask({
            runId, task, line: 'M_assisted', trajectory: traj,
            assistedText: assisted.text, assistedHits: assisted.hits,
            mcpServers: { markdown: { command: process.execPath, args: [MARKDOWN_SERVER], env: { MD_MEMORY_DIR: roCopy, MD_READ_ONLY: '1', MD_MCP_LOG_FILE: logPath } } },
            extraAllowedTools: ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read'],
            serverLogPath: logPath,
          });
          state.heldout_runs.push(rec);
          saveState();
        } finally { try { rmSync(roCopy, { recursive: true, force: true }); } catch {} }
      });
      if (state.budget_halted) return;
    }
  }

  // 4. T_assisted (2 independent Discovery+Reflection trajectories -> Frozen Snapshot -> 12 Held-Out each)
  if (selectedLines.includes('T_assisted')) {
    console.log('\n=== LINE: T_assisted (TrialMem Minimal Assisted) ===');
    for (let tIdx = 1; tIdx <= trajectoriesCount; tIdx += 1) {
      const traj = `traj${tIdx}`;
      const snapDir = join(SNAPSHOT_ROOT, `T_assisted_${traj}`);
      mkdirSync(snapDir, { recursive: true });
      const dbPath = join(snapDir, 'trialmem.sqlite');
      // Initialize clean DB
      if (!existsSync(dbPath)) { const s = new Store(dbPath); s.close(); }

      for (const task of discoveryTasks) {
        const dRunId = `T_assisted_${traj}_DISC_${task.id}`;
        let discRec = state.acquisition_runs.find(r => r.run_id === dRunId);
        if (!discRec) {
          if (!checkBudget()) return;
          const roDir = mkdtempSync(join(tmpdir(), `tm-s1-tmro-`));
          const roDb = join(roDir, 'trialmem.sqlite');
          copySqliteSafe(dbPath, roDb);
          try {
            const assisted = await assistedTrialMemRecall(roDb, task.ticket);
            const logPath = join(TRACE_ROOT, dRunId, 'tm_mcp.jsonl');
            mkdirSync(dirname(logPath), { recursive: true });
            discRec = await runCodeTask({
              runId: dRunId, task, line: 'T_assisted', trajectory: traj,
              assistedText: assisted.text, assistedHits: assisted.hits,
              mcpServers: { trialmem: { command: process.execPath, args: [TRIALMEM_SERVER], env: { TRIALMEM_DB: roDb, TRIALMEM_MCP_PROFILE: 'read-only', TRIALMEM_DEFAULT_AGENT_ID: AGENT_ID, TRIALMEM_MCP_LOG_FILE: logPath } } },
              extraAllowedTools: ['mcp__trialmem__recall', 'mcp__trialmem__inspect'],
              serverLogPath: logPath,
            });
          } finally { try { rmSync(roDir, { recursive: true, force: true }); } catch {} }
          state.acquisition_runs.push(discRec);
          saveState();
        }
        const rRunId = `T_assisted_${traj}_REFL_${task.id}`;
        if (!state.reflections.some(r => r.run_id === rRunId)) {
          if (!checkBudget()) return;
          const logPath = join(TRACE_ROOT, rRunId, 'tm_mcp.jsonl');
          mkdirSync(dirname(logPath), { recursive: true });
          const refl = runReflection({
            runId: rRunId, line: 'T_assisted', task, discRecord: discRec,
            mcpServers: { trialmem: { command: process.execPath, args: [TRIALMEM_SERVER], env: { TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: AGENT_ID, TRIALMEM_MCP_LOG_FILE: logPath } } },
            allowedTools: ['mcp__trialmem__recall', 'mcp__trialmem__remember', 'mcp__trialmem__revise', 'mcp__trialmem__inspect'],
            serverLogPath: logPath,
          });
          state.reflections.push(refl);
          saveState();
        }
      }

      // Freeze snapshot metadata (checkpoint WAL cleanly first!)
      const frozenDb = join(snapDir, 'trialmem.frozen.sqlite');
      copySqliteSafe(dbPath, frozenDb);
      state.snapshots[`T_assisted_${traj}`] = dumpTrialMemSnapshot(frozenDb);
      saveState();

      // Held-Out evaluation from immutable frozen copy (parallel across independent frozen copies)
      await runPool(heldOutTasks, concurrency, async task => {
        const runId = `T_assisted_${traj}_${task.id}`;
        if (state.heldout_runs.some(r => r.run_id === runId)) return;
        if (!checkBudget()) return;
        const roDir = mkdtempSync(join(tmpdir(), `tm-s1-tmho-`));
        const roDb = join(roDir, 'trialmem.sqlite');
        cpSync(frozenDb, roDb);
        try {
          const assisted = await assistedTrialMemRecall(roDb, task.ticket);
          const logPath = join(TRACE_ROOT, runId, 'tm_mcp.jsonl');
          mkdirSync(dirname(logPath), { recursive: true });
          const rec = await runCodeTask({
            runId, task, line: 'T_assisted', trajectory: traj,
            assistedText: assisted.text, assistedHits: assisted.hits,
            mcpServers: { trialmem: { command: process.execPath, args: [TRIALMEM_SERVER], env: { TRIALMEM_DB: roDb, TRIALMEM_MCP_PROFILE: 'read-only', TRIALMEM_DEFAULT_AGENT_ID: AGENT_ID, TRIALMEM_MCP_LOG_FILE: logPath } } },
            extraAllowedTools: ['mcp__trialmem__recall', 'mcp__trialmem__inspect'],
            serverLogPath: logPath,
          });
          state.heldout_runs.push(rec);
          saveState();
        } finally { try { rmSync(roDir, { recursive: true, force: true }); } catch {} }
      });
      if (state.budget_halted) return;
    }
  }

  const finalOut = saveState();
  console.log('\n=== STAGE 1 COMPLETE ===');
  console.log('Total spent USD:', finalOut.total_spent_usd);
  console.log('Acquisition by line:', JSON.stringify(finalOut.acquisition_by_line, null, 2));
  console.log('Held-out summary by line:', JSON.stringify(finalOut.heldout_summary_by_line, null, 2));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
