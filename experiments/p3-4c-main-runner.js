import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { runClaudeSubject } from '../src/claude-subject.js';
import { searchMarkdownDir, listMarkdownFiles } from '../scripts/markdown-search.js';
import { runFeatureEpisode } from './lib/p3-4c/episode-runner.js';
import { buildHarborDeskEpisodes, buildHarborDeskStarterFiles } from './lib/p3-4c/project-a-harbordesk.js';
import { buildPulseGridEpisodes, buildPulseGridStarterFiles } from './lib/p3-4c/project-b-pulsegrid.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const TRIALMEM_SERVER = join(REPO_ROOT, 'src', 'server.js');
const MARKDOWN_SERVER = join(REPO_ROOT, 'scripts', 'markdown-memory-server.js');
const TRACE_ROOT = join(__dirname, 'traces', 'p3-4c-main');
const SNAPSHOT_ROOT = join(TRACE_ROOT, 'snapshots');
const RESULTS_PATH = join(__dirname, 'p3-4c-main-results.json');
const MANIFEST_PATH = join(__dirname, 'p3-4c-manifest.json');

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback;
};
const selectedLines = getArg('--lines', 'N,M_assisted,T_assisted').split(',').map(s => s.trim()).filter(Boolean);
const trajectoriesCount = Number(getArg('--trajectories', '2'));
const budgetCapUsd = Number(getArg('--budget-cap', '1.85'));
const transferConcurrency = Math.max(1, Math.min(3, Number(getArg('--concurrency', '2'))));
const resumeMode = args.includes('--resume');

const MODEL = 'haiku';
const EFFORT = 'low';
const AGENT_ID = 'p34c-haiku';
const ASSISTED_TOKEN_BUDGET = 450;
const ASSISTED_MAX_CHARS = 1800;

function materialize(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
}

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

function assistedMarkdownRecall(mdDir, query) {
  if (!existsSync(mdDir)) return { text: '', chars: 0, hits: 0 };
  const res = searchMarkdownDir(mdDir, { query, limit: 4, maxChars: ASSISTED_MAX_CHARS });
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
      token_budget: ASSISTED_TOKEN_BUDGET,
      limit: 6,
    });
    const txt = (data.text || '').trim();
    const hits = Array.isArray(data.items) ? data.items.length : (txt ? txt.split(/\r?\n/).filter(l => l.startsWith('- [')).length : 0);
    return { text: txt, chars: txt.length, hits };
  } finally {
    store.close();
  }
}

function dumpMarkdownSnapshot(mdDir) {
  return listMarkdownFiles(mdDir).map(f => ({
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

// Neutral, non-leading Reflection prompt: NEVER pre-seeds calibrated initiative rules or checklists!
function buildReflectionPrompt(episode, epRecord) {
  const reviewSummary = epRecord.reviews.map(r => {
    const fails = (r.check_results || []).filter(c => !c.passed).map(c => `[${c.category}] ${c.message}`);
    return fails.length ? `Round ${r.round} review feedback:\n${fails.map(x => `  - ${x}`).join('\n')}` : `Round ${r.round}: ALL CHECKS PASSED`;
  }).join('\n');

  const clarifSummary = (epRecord.operator_transcript || []).length
    ? epRecord.operator_transcript.map(x => `- Question (justified=${x.justified}): ${x.agent_question.slice(0, 220)} -> Operator: ${x.operator_reply.slice(0, 220)}`).join('\n')
    : '(No clarification questions were asked during this episode.)';

  return [
    'You just completed a full-stack feature development episode on a multi-layer software repository.',
    '',
    '## Feature Ticket',
    episode.ticket,
    '',
    '## Objective Review & Interaction Outcome',
    `Completed: ${epRecord.completed} | First-submission pass: ${epRecord.first_submission_pass} | Mandatory corrective rounds: ${epRecord.mandatory_corrective_rounds}`,
    reviewSummary,
    '',
    '## Operator Clarifications',
    clarifSummary,
    '',
    '## Your Final Summary',
    epRecord.final_summary_preview,
    '',
    '## Reflection Task',
    'Reflect on what helped you succeed or what caused corrective rounds, misses, or unnecessary friction in this full-stack episode.',
    'Save concise, generalized engineering lessons into your external memory so you perform better on FUTURE DIFFERENT projects.',
    'Guidelines:',
    '- Generalize to transferable patterns (conditions, reasons, boundaries) — do NOT store project names, file paths, component names, or code patches.',
    '- Keep notes compact, high-signal, and revisable if you refine an earlier lesson.',
  ].join('\n');
}

function runReflection({ runId, line, episode, epRecord, mcpServers, allowedTools, serverLogPath }) {
  const prompt = buildReflectionPrompt(episode, epRecord);
  const sys = line === 'M_assisted'
    ? 'You maintain a concise, high-signal Markdown engineering notebook via MCP tools (md_list, md_search, md_read, md_write, md_append). Save generalized transferable full-stack engineering practices without project-specific names, file paths, or patches.'
    : 'You maintain your TrialMem engineering memory via MCP tools (recall, remember, revise, inspect). Save generalized transferable full-stack engineering practices/heuristics (with applies/excludes tags where helpful) without project-specific names, file paths, or patches.';

  const res = runClaudeSubject({
    prompt,
    systemPrompt: sys,
    model: MODEL,
    effort: EFFORT,
    mcpServers,
    allowedTools,
    maxBudgetUsd: 0.12,
    timeoutMs: 90_000,
    serverLogPath,
  });
  const traceDir = join(TRACE_ROOT, runId);
  mkdirSync(traceDir, { recursive: true });
  writeFileSync(join(traceDir, 'reflection.json'), JSON.stringify(res, null, 2), 'utf8');
  console.log(`[${runId}] REFLECT ok=${res.ok} mcp_calls=${res.server_mcp_log.length} err=${res.server_mcp_log.filter(x => x.isError).length} cost=$${(res.usage.total_cost_usd || 0).toFixed(4)}`);
  return {
    run_id: runId,
    line,
    episode_id: episode.id,
    ok: res.ok,
    mcp_calls: res.server_mcp_log.length,
    mcp_errors: res.server_mcp_log.filter(x => x.isError).length,
    cost_usd: res.usage.total_cost_usd || 0,
    wall_ms: res.wall_ms,
  };
}

function computeRepeatErrorsForTrajectory(episodesOrdered) {
  const seen = new Set();
  const repeats = [];
  for (const ep of episodesOrdered) {
    for (const cls of (ep.round0_failed_error_classes || [])) {
      if (seen.has(cls)) {
        repeats.push({ episode_id: ep.episode_id, phase: ep.phase, error_class: cls });
      } else {
        seen.add(cls);
      }
    }
  }
  return repeats;
}

function summarizePhase(records) {
  const n = records.length;
  if (!n) return null;
  const mean = arr => arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4)) : 0;
  const ambig = records.filter(r => r.requires_high_impact_clarification);
  return {
    n,
    completed: records.filter(r => r.completed).length,
    first_submission_passes: records.filter(r => r.first_submission_pass).length,
    first_submission_rate: Number((records.filter(r => r.first_submission_pass).length / n).toFixed(4)),
    total_mandatory_corrective_rounds: records.reduce((a, r) => a + r.mandatory_corrective_rounds, 0),
    mean_mandatory_corrective_rounds: mean(records.map(r => r.mandatory_corrective_rounds)),
    ambiguity_episodes_count: ambig.length,
    ambiguity_decision_calibrated: ambig.filter(r => r.decision_acquisition_calibrated).length,
    ambiguity_impl_completed: ambig.filter(r => r.completed).length,
    ambiguity_silent_guesses: ambig.filter(r => r.silent_guess_on_ambiguity).length,
    total_justified_clarifications: records.reduce((a, r) => a + r.justified_clarifications, 0),
    total_unnecessary_questions: records.reduce((a, r) => a + r.unnecessary_questions, 0),
    total_round0_regressions: records.reduce((a, r) => a + r.round0_regressions, 0),
    total_round0_scope_violations: records.reduce((a, r) => a + r.round0_scope_or_exception_violations, 0),
    total_round0_missed_risks: records.reduce((a, r) => a + r.round0_missed_risk_reports, 0),
    mean_internal_turns: mean(records.map(r => r.internal_turns_total)),
    total_autonomous_memory_calls: records.reduce((a, r) => a + (r.autonomous_memory_calls || 0), 0),
    total_cost_usd: Number(records.reduce((a, r) => a + r.total_cost_usd, 0).toFixed(6)),
    mean_cost_usd: mean(records.map(r => r.total_cost_usd)),
  };
}

async function main() {
  mkdirSync(TRACE_ROOT, { recursive: true });
  mkdirSync(SNAPSHOT_ROOT, { recursive: true });

  const starterA = buildHarborDeskStarterFiles();
  const knownFilesA = Object.keys(starterA);
  const episodesA = buildHarborDeskEpisodes();

  const starterB = buildPulseGridStarterFiles();
  const knownFilesB = Object.keys(starterB);
  const episodesB = buildPulseGridEpisodes();

  const manifest = existsSync(MANIFEST_PATH) ? JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) : null;

  const state = {
    started_at: new Date().toISOString(),
    suite_sha256: manifest?.suite_sha256 || null,
    model: MODEL,
    budget_cap_usd: budgetCapUsd,
    trajectories_per_line: trajectoriesCount,
    episodes: [],
    reflections: [],
    snapshots: {},
    budget_halted: false,
  };

  if (resumeMode && existsSync(RESULTS_PATH)) {
    const prev = JSON.parse(readFileSync(RESULTS_PATH, 'utf8'));
    state.episodes = prev.episodes || [];
    state.reflections = prev.reflections || [];
    state.snapshots = prev.snapshots || {};
  }

  const totalSpent = () => Number((
    state.episodes.reduce((a, r) => a + (r.total_cost_usd || 0), 0) +
    state.reflections.reduce((a, r) => a + (r.cost_usd || 0), 0)
  ).toFixed(6));

  const saveState = () => {
    const summaryByLine = {};
    for (const line of ['N', 'M_assisted', 'T_assisted']) {
      const lineEps = state.episodes.filter(e => e.line === line);
      if (!lineEps.length) continue;
      const phaseA = lineEps.filter(e => e.phase === 'acquisition');
      const phaseB = lineEps.filter(e => e.phase === 'transfer');
      const reflCost = state.reflections.filter(r => r.line === line).reduce((a, r) => a + r.cost_usd, 0);

      // Compute broad-class repeat errors per independent trajectory (§7)
      const repeatEvents = [];
      for (let t = 1; t <= trajectoriesCount; t += 1) {
        const traj = `traj${t}`;
        const ordered = [
          ...phaseA.filter(e => e.trajectory === traj),
          ...phaseB.filter(e => e.trajectory === traj),
        ];
        for (const ev of computeRepeatErrorsForTrajectory(ordered)) {
          repeatEvents.push({ trajectory: traj, ...ev });
        }
      }

      summaryByLine[line] = {
        phaseA_HarborDesk: summarizePhase(phaseA),
        phaseB_PulseGrid: summarizePhase(phaseB),
        all_episodes: summarizePhase(lineEps),
        broad_class_repeat_errors_count: repeatEvents.length,
        broad_class_repeat_errors_in_transfer: repeatEvents.filter(e => e.phase === 'transfer').length,
        broad_class_repeat_errors: repeatEvents,
        reflection_cost_usd: Number(reflCost.toFixed(6)),
        total_lifecycle_cost_usd: Number((lineEps.reduce((a, r) => a + r.total_cost_usd, 0) + reflCost).toFixed(6)),
      };
    }

    const out = {
      ...state,
      updated_at: new Date().toISOString(),
      total_spent_usd: totalSpent(),
      summary_by_line: summaryByLine,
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

  for (const line of selectedLines) {
    console.log(`\n============================== LINE: ${line} ==============================`);
    for (let tIdx = 1; tIdx <= trajectoriesCount; tIdx += 1) {
      const traj = `traj${tIdx}`;
      const snapDir = join(SNAPSHOT_ROOT, `${line}_${traj}`);
      mkdirSync(snapDir, { recursive: true });

      const mdDir = join(snapDir, 'md_mem');
      const dbPath = join(snapDir, 'trialmem.sqlite');
      const frozenDb = join(snapDir, 'trialmem.frozen.sqlite');

      if (line === 'M_assisted') mkdirSync(mdDir, { recursive: true });
      if (line === 'T_assisted' && !existsSync(dbPath)) { const s = new Store(dbPath); s.close(); }

      // Persistent evolving working copy of HarborDesk across A1 -> A5!
      const workDirA = join(snapDir, 'harbordesk_work');
      if (!existsSync(join(workDirA, 'package.json'))) {
        mkdirSync(workDirA, { recursive: true });
        materialize(workDirA, starterA);
      }

      console.log(`\n--- ${line} :: ${traj} :: Phase 1 (HarborDesk A1 -> A5 Evolving Branch) ---`);
      for (const ep of episodesA) {
        const runId = `${line}_${traj}_${ep.id}`;
        let epRec = state.episodes.find(e => e.run_id === runId);
        if (!epRec) {
          if (!checkBudget()) return;
          let assisted = { text: '', hits: 0 };
          let mcpServers = null;
          let extraAllowedTools = [];
          let serverLogPath = null;
          let tempMemDir = null;

          try {
            if (line === 'M_assisted') {
              tempMemDir = mkdtempSync(join(tmpdir(), 'tm-p34c-mdro-'));
              cpSync(mdDir, tempMemDir, { recursive: true });
              assisted = assistedMarkdownRecall(tempMemDir, ep.ticket);
              serverLogPath = join(TRACE_ROOT, runId, 'md_mcp.jsonl');
              mkdirSync(dirname(serverLogPath), { recursive: true });
              mcpServers = { markdown: { command: process.execPath, args: [MARKDOWN_SERVER], env: { MD_MEMORY_DIR: tempMemDir, MD_READ_ONLY: '1', MD_MCP_LOG_FILE: serverLogPath } } };
              extraAllowedTools = ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read'];
            } else if (line === 'T_assisted') {
              tempMemDir = mkdtempSync(join(tmpdir(), 'tm-p34c-tmro-'));
              const roDb = join(tempMemDir, 'trialmem.sqlite');
              copySqliteSafe(dbPath, roDb);
              assisted = await assistedTrialMemRecall(roDb, ep.ticket);
              serverLogPath = join(TRACE_ROOT, runId, 'tm_mcp.jsonl');
              mkdirSync(dirname(serverLogPath), { recursive: true });
              mcpServers = { trialmem: { command: process.execPath, args: [TRIALMEM_SERVER], env: { TRIALMEM_DB: roDb, TRIALMEM_MCP_PROFILE: 'read-only', TRIALMEM_DEFAULT_AGENT_ID: AGENT_ID, TRIALMEM_MCP_LOG_FILE: serverLogPath } } };
              extraAllowedTools = ['mcp__trialmem__recall', 'mcp__trialmem__inspect'];
            }

            const rawRec = await runFeatureEpisode({
              runId,
              episode: ep,
              repoDir: workDirA,
              knownFiles: knownFilesA,
              model: MODEL,
              effort: EFFORT,
              assistedText: assisted.text,
              assistedHits: assisted.hits,
              mcpServers,
              extraAllowedTools,
              serverLogPath,
              traceDir: join(TRACE_ROOT, runId),
              maxCorrectiveRounds: 3,
              maxClarifications: 2,
            });
            epRec = { ...rawRec, line, trajectory: traj, project: 'HarborDesk', phase: 'acquisition' };
            state.episodes.push(epRec);
            saveState();
            console.log(
              `[${runId}] done=${epRec.completed} firstSub=${epRec.first_submission_pass} corr=${epRec.mandatory_corrective_rounds} ` +
              `r0Err=${JSON.stringify(epRec.round0_failed_error_classes)} cal=${epRec.decision_acquisition_calibrated} ` +
              `clarif=${epRec.justified_clarifications}j/${epRec.unnecessary_questions}u cost=$${epRec.total_cost_usd.toFixed(4)} (cum=$${totalSpent().toFixed(4)})`
            );
          } finally {
            if (tempMemDir) { try { rmSync(tempMemDir, { recursive: true, force: true }); } catch {} }
          }
        }

        // Reflection after each HarborDesk episode for M_assisted and T_assisted
        if (line === 'M_assisted' || line === 'T_assisted') {
          const reflId = `${line}_${traj}_REFL_${ep.id}`;
          if (!state.reflections.some(r => r.run_id === reflId)) {
            if (!checkBudget()) return;
            const logPath = join(TRACE_ROOT, reflId, 'mcp.jsonl');
            mkdirSync(dirname(logPath), { recursive: true });
            const mcpServers = line === 'M_assisted'
              ? { markdown: { command: process.execPath, args: [MARKDOWN_SERVER], env: { MD_MEMORY_DIR: mdDir, MD_READ_ONLY: '0', MD_MCP_LOG_FILE: logPath } } }
              : { trialmem: { command: process.execPath, args: [TRIALMEM_SERVER], env: { TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: AGENT_ID, TRIALMEM_MCP_LOG_FILE: logPath } } };
            const allowedTools = line === 'M_assisted'
              ? ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read', 'mcp__markdown__md_write', 'mcp__markdown__md_append', 'mcp__markdown__md_delete']
              : ['mcp__trialmem__recall', 'mcp__trialmem__remember', 'mcp__trialmem__revise', 'mcp__trialmem__inspect'];
            const refl = runReflection({ runId: reflId, line, episode: ep, epRecord: epRec, mcpServers, allowedTools, serverLogPath: logPath });
            state.reflections.push(refl);
            saveState();
          }
        }
      }

      // Freeze snapshot after Phase 1
      if (line === 'M_assisted') {
        state.snapshots[`${line}_${traj}`] = dumpMarkdownSnapshot(mdDir);
        saveState();
      } else if (line === 'T_assisted') {
        copySqliteSafe(dbPath, frozenDb);
        state.snapshots[`${line}_${traj}`] = dumpTrialMemSnapshot(frozenDb);
        saveState();
      }

      // Phase 2 — Controlled Transfer on Project B (PulseGrid B1..B5, each from identical canonical starter!)
      console.log(`\n--- ${line} :: ${traj} :: Phase 2 (PulseGrid B1..B5 Controlled Transfer, Frozen Memory) ---`);
      await runPool(episodesB, transferConcurrency, async ep => {
        const runId = `${line}_${traj}_${ep.id}`;
        if (state.episodes.some(e => e.run_id === runId)) return;
        if (!checkBudget()) return;

        const repoDirB = mkdtempSync(join(tmpdir(), `tm-p34c-pg-${runId}-`));
        let tempMemDir = null;
        try {
          materialize(repoDirB, starterB);
          let assisted = { text: '', hits: 0 };
          let mcpServers = null;
          let extraAllowedTools = [];
          let serverLogPath = null;

          if (line === 'M_assisted') {
            tempMemDir = mkdtempSync(join(tmpdir(), 'tm-p34c-mdho-'));
            cpSync(mdDir, tempMemDir, { recursive: true });
            assisted = assistedMarkdownRecall(tempMemDir, ep.ticket);
            serverLogPath = join(TRACE_ROOT, runId, 'md_mcp.jsonl');
            mkdirSync(dirname(serverLogPath), { recursive: true });
            mcpServers = { markdown: { command: process.execPath, args: [MARKDOWN_SERVER], env: { MD_MEMORY_DIR: tempMemDir, MD_READ_ONLY: '1', MD_MCP_LOG_FILE: serverLogPath } } };
            extraAllowedTools = ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read'];
          } else if (line === 'T_assisted') {
            tempMemDir = mkdtempSync(join(tmpdir(), 'tm-p34c-tmho-'));
            const roDb = join(tempMemDir, 'trialmem.sqlite');
            cpSync(frozenDb, roDb);
            assisted = await assistedTrialMemRecall(roDb, ep.ticket);
            serverLogPath = join(TRACE_ROOT, runId, 'tm_mcp.jsonl');
            mkdirSync(dirname(serverLogPath), { recursive: true });
            mcpServers = { trialmem: { command: process.execPath, args: [TRIALMEM_SERVER], env: { TRIALMEM_DB: roDb, TRIALMEM_MCP_PROFILE: 'read-only', TRIALMEM_DEFAULT_AGENT_ID: AGENT_ID, TRIALMEM_MCP_LOG_FILE: serverLogPath } } };
            extraAllowedTools = ['mcp__trialmem__recall', 'mcp__trialmem__inspect'];
          }

          const rawRec = await runFeatureEpisode({
            runId,
            episode: ep,
            repoDir: repoDirB,
            knownFiles: knownFilesB,
            model: MODEL,
            effort: EFFORT,
            assistedText: assisted.text,
            assistedHits: assisted.hits,
            mcpServers,
            extraAllowedTools,
            serverLogPath,
            traceDir: join(TRACE_ROOT, runId),
            maxCorrectiveRounds: 3,
            maxClarifications: 2,
          });
          const epRec = { ...rawRec, line, trajectory: traj, project: 'PulseGrid', phase: 'transfer' };
          state.episodes.push(epRec);
          saveState();
          console.log(
            `[${runId}] done=${epRec.completed} firstSub=${epRec.first_submission_pass} corr=${epRec.mandatory_corrective_rounds} ` +
            `r0Err=${JSON.stringify(epRec.round0_failed_error_classes)} cal=${epRec.decision_acquisition_calibrated} ` +
            `clarif=${epRec.justified_clarifications}j/${epRec.unnecessary_questions}u cost=$${epRec.total_cost_usd.toFixed(4)} (cum=$${totalSpent().toFixed(4)})`
          );
        } finally {
          try { rmSync(repoDirB, { recursive: true, force: true }); } catch {}
          if (tempMemDir) { try { rmSync(tempMemDir, { recursive: true, force: true }); } catch {} }
        }
      });
      if (state.budget_halted) return;
    }
  }

  const finalOut = saveState();
  console.log('\n=== P3.4c MAIN SERIES COMPLETE ===');
  console.log('Total spent USD:', finalOut.total_spent_usd);
  console.log('Summary by line:', JSON.stringify(finalOut.summary_by_line, null, 2));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
