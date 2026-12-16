import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runClaudeToolAgent } from './lib/claude-tool-agent.js';
import { buildRepoC1 } from './lib/stage0d/repo-c1-chronobook.js';
import { buildRepoC2 } from './lib/stage0d/repo-c2-parcelpulse.js';
import { buildRepoC3 } from './lib/stage0d/repo-c3-griddispatch.js';
import { buildRepoC4 } from './lib/stage0d/repo-c4-epochkv.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TRACE_ROOT = join(__dirname, 'traces', 'p3-4-stage0d');
const RESULTS_PATH = join(__dirname, 'p3-4-stage0d-results.json');

const args = process.argv.slice(2);
const verifyRefsOnly = args.includes('--verify-refs');
const mergeExisting = args.includes('--merge-existing');
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback;
};
const selectedTasks = getArg('--tasks', 'all');
const haikuRepeats = Number(getArg('--haiku-repeats', '3'));
const sonnetRepeats = Number(getArg('--sonnet-repeats', '1'));
const runModels = getArg('--models', 'haiku,sonnet').split(',').map(s => s.trim()).filter(Boolean);

// Deterministic concurrency barrier (zero wall-clock flakiness)
function createBarrier(expected, label = 'barrier') {
  let arrived = 0;
  let current = 0;
  let maxConcurrent = 0;
  let settled = false;
  const waiters = [];
  let timer = null;
  return {
    get maxConcurrent() { return maxConcurrent; },
    async enter(fn) {
      current += 1;
      if (current > maxConcurrent) maxConcurrent = current;
      arrived += 1;
      if (arrived >= expected && !settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        while (waiters.length) waiters.shift().resolve();
      } else if (!settled) {
        await new Promise((resolve, reject) => {
          waiters.push({ resolve, reject });
          if (!timer) {
            timer = setTimeout(() => {
              if (!settled) {
                settled = true;
                while (waiters.length) waiters.shift().reject(new Error(`serialized_or_deadlock:${label}:${arrived}/${expected}`));
              }
            }, 400);
          }
        });
      }
      try { return fn ? await fn() : undefined; } finally { current -= 1; }
    },
  };
}

function materializeRepo(repoDir, files, patchOverrides = null) {
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(repoDir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    const finalContent = patchOverrides && Object.prototype.hasOwnProperty.call(patchOverrides, relPath)
      ? patchOverrides[relPath]
      : content;
    writeFileSync(full, finalContent, 'utf8');
  }
}

function repoStats(files) {
  const fileCount = Object.keys(files).length;
  let totalLines = 0;
  let totalBytes = 0;
  for (const content of Object.values(files)) {
    totalLines += content.split(/\r?\n/).length;
    totalBytes += Buffer.byteLength(content, 'utf8');
  }
  return { fileCount, totalLines, totalBytes };
}

function runPublicTests(repoDir) {
  const proc = spawnSync(process.execPath, ['tests/run-public.mjs'], {
    cwd: repoDir,
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
  return {
    passed: proc.status === 0,
    exit_code: proc.status,
    stdout: (proc.stdout || '').slice(0, 1200),
    stderr: (proc.stderr || '').slice(0, 1200),
  };
}

async function runHiddenSuite(task, repoDir) {
  // Always snapshot repoDir into a brand-new unique temp directory so Node ESM
  // never serves stale cached submodules between Attempt 1 and Attempt 2!
  const evalDir = mkdtempSync(join(tmpdir(), `tm-s0d-eval-${task.id}-`));
  cpSync(repoDir, evalDir, { recursive: true });
  const nonce = `${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const helpers = {
    createBarrier,
    importRepo: async (dir, relPath) => {
      const url = pathToFileURL(join(dir, relPath)).href + `?v=${nonce}`;
      return import(url);
    },
  };

  const results = [];
  let passedCount = 0;
  try {
    for (const chk of task.hiddenChecks) {
      try {
        const errMsg = await chk.run(evalDir, helpers);
        if (!errMsg) {
          passedCount += 1;
          results.push({ name: chk.name, passed: true, error: null });
        } else {
          results.push({ name: chk.name, passed: false, error: errMsg });
        }
      } catch (err) {
        results.push({ name: chk.name, passed: false, error: `threw ${err.message}` });
      }
    }
  } finally {
    try { rmSync(evalDir, { recursive: true, force: true }); } catch {}
  }
  return {
    passed: passedCount === task.hiddenChecks.length,
    passed_count: passedCount,
    total_count: task.hiddenChecks.length,
    score: Number((passedCount / Math.max(1, task.hiddenChecks.length)).toFixed(3)),
    checks: results,
    failures: results.filter(r => !r.passed).map(r => `${r.name}: ${r.error}`),
  };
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

const ALL_TASKS = [buildRepoC1(), buildRepoC2(), buildRepoC3(), buildRepoC4()];
const TASKS = selectedTasks === 'all'
  ? ALL_TASKS
  : ALL_TASKS.filter(t => selectedTasks.split(',').includes(t.id));

async function verifyAllRefs() {
  console.log('=== Stage 0d Calibration Repo Verification (--verify-refs) ===');
  let allOk = true;
  for (const task of TASKS) {
    const stats = repoStats(task.files);
    const starterDir = mkdtempSync(join(tmpdir(), `tm-s0d-start-${task.id}-`));
    const refDir = mkdtempSync(join(tmpdir(), `tm-s0d-ref-${task.id}-`));
    try {
      materializeRepo(starterDir, task.files);
      const startPub = runPublicTests(starterDir);
      const startHid = await runHiddenSuite(task, starterDir);

      materializeRepo(refDir, task.files, task.referencePatch);
      const refPub = runPublicTests(refDir);
      const refHid = await runHiddenSuite(task, refDir);

      const ok = !startPub.passed && !startHid.passed && refPub.passed && refHid.passed;
      if (!ok) allOk = false;
      console.log(
        `${ok ? 'OK  ' : 'FAIL'} ${task.id} [Regime ${task.regime}] | files=${stats.fileCount} lines=${stats.totalLines} | ` +
        `starter pub=${startPub.passed} hid=${startHid.passed_count}/${startHid.total_count} | ` +
        `ref pub=${refPub.passed} hid=${refHid.passed_count}/${refHid.total_count}`
      );
      if (!ok) {
        console.log('  starterPub:', startPub.stdout, startPub.stderr);
        console.log('  refPub:', refPub.stdout, refPub.stderr);
        console.log('  refHid failures:', refHid.failures);
      }
    } finally {
      try { rmSync(starterDir, { recursive: true, force: true }); } catch {}
      try { rmSync(refDir, { recursive: true, force: true }); } catch {}
    }
  }
  if (!allOk) process.exit(1);
}

async function runSingleTrial({ task, model, repeatIdx }) {
  const runId = `${model}_${task.id}_rep${repeatIdx}`;
  const repoDir = mkdtempSync(join(tmpdir(), `tm-s0d-${runId}-`));
  const traceDir = join(TRACE_ROOT, runId);
  mkdirSync(traceDir, { recursive: true });

  const systemPrompt = [
    'You are an experienced backend/systems software engineer debugging an unfamiliar Node.js repository.',
    'Use the provided Read, Grep, Glob, Edit, Write, and Bash tools to inspect the codebase, reproduce the issue, identify the root cause(s), apply minimal clean fixes inside this repository, and verify tests pass.',
    'Use Edit/Write tools for modifying files and use Node.js (`npm test` / `node`) rather than `python` in Bash commands.',
    'Do NOT modify files outside the current working directory. Do NOT weaken or delete existing tests to make them pass.',
    'When finished, briefly summarize the root cause(s) and your fix.',
  ].join('\n');

  try {
    materializeRepo(repoDir, task.files);
    const fullTelemetrySpec = {
      ...task.telemetrySpec,
      knownRepoFiles: Object.keys(task.files),
    };
    const att1 = await runClaudeToolAgent({
      repoDir,
      prompt: task.ticket,
      systemPrompt,
      model,
      effort: 'low',
      maxBudgetUsd: model === 'sonnet' ? 0.60 : 0.25,
      timeoutMs: 120_000,
      telemetrySpec: fullTelemetrySpec,
      traceDir: join(traceDir, 'att1'),
      onEvent: (ts, ev) => {
        if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
          for (const b of ev.message.content) {
            if (b.type === 'tool_use') {
              const summary = b.name === 'Bash' ? b.input?.command : (b.input?.file_path || b.input?.pattern || JSON.stringify(b.input)).slice(0, 120);
              console.log(`  [${runId} +${(ts / 1000).toFixed(1)}s] ${b.name}: ${summary}`);
            }
          }
        } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
          for (const b of ev.message.content) {
            if (b.type === 'tool_result' && b.is_error) {
              console.log(`  [${runId} +${(ts / 1000).toFixed(1)}s] TOOL_ERR: ${String(b.content || '').slice(0, 140)}`);
            }
          }
        } else if (ev.type === 'result') {
          console.log(`  [${runId} +${(ts / 1000).toFixed(1)}s] RESULT stop=${ev.stop_reason || ev.subtype} turns=${ev.num_turns} cost=$${ev.total_cost_usd}`);
        }
      },
    });

    const pub1 = runPublicTests(repoDir);
    const hid1 = await runHiddenSuite(task, repoDir);
    const changed1 = computeChangedFiles(repoDir, task.files);
    const firstShotPass = pub1.passed && hid1.passed;

    let att2 = null;
    let pub2 = null;
    let hid2 = null;
    let changed2 = null;

    // Attempt 2 only if Attempt 1 failed public or hidden grading (objective failure feedback, no spoiler)
    if (!firstShotPass) {
      const feedbackLines = [
        'Your first submission did not pass all verification checks:',
        ...(!pub1.passed ? [`Public test suite failed:\n${pub1.stderr || pub1.stdout}`] : []),
        ...hid1.failures.map(f => `- Hidden verification check failed: ${f}`),
        '',
        'Please investigate the remaining failure(s) in the current working directory, update your fix, and verify `npm test` passes.',
      ].join('\n');

      att2 = await runClaudeToolAgent({
        repoDir,
        prompt: feedbackLines,
        systemPrompt,
        model,
        effort: 'low',
        maxBudgetUsd: model === 'sonnet' ? 0.50 : 0.20,
        timeoutMs: 120_000,
        telemetrySpec: fullTelemetrySpec,
        traceDir: join(traceDir, 'att2'),
      });
      pub2 = runPublicTests(repoDir);
      hid2 = await runHiddenSuite(task, repoDir);
      changed2 = computeChangedFiles(repoDir, task.files);
    }

    const finalPass = firstShotPass ? true : Boolean(pub2?.passed && hid2?.passed);
    const totalCostUsd = Number(((att1.usage.total_cost_usd || 0) + (att2?.usage.total_cost_usd || 0)).toFixed(6));
    const totalWallMs = Number((att1.wall_ms + (att2?.wall_ms || 0)).toFixed(1));
    const regressions = !pub1.passed ? 1 : 0;

    const record = {
      run_id: runId,
      task_id: task.id,
      regime: task.regime,
      family: task.family,
      model_requested: model,
      model_resolved: att1.model_resolved,
      cli_version: att1.cli_version,
      repeat: repeatIdx,
      first_shot_pass: firstShotPass,
      final_pass: finalPass,
      attempts_used: att2 ? 2 : 1,
      public_pass_att1: pub1.passed,
      hidden_score_att1: hid1.score,
      hidden_passed_att1: `${hid1.passed_count}/${hid1.total_count}`,
      hidden_failures_att1: hid1.failures,
      hidden_score_final: att2 ? hid2.score : hid1.score,
      hidden_failures_final: att2 ? hid2.failures : hid1.failures,
      regressions_att1: regressions,
      changed_files_att1: changed1,
      changed_files_final: att2 ? changed2 : changed1,
      total_cost_usd: totalCostUsd,
      total_wall_ms: totalWallMs,
      att1_cost_usd: att1.usage.total_cost_usd,
      att1_wall_ms: att1.wall_ms,
      att1_turns: att1.num_turns,
      att1_usage: att1.usage,
      att1_telemetry: att1.telemetry,
      att2_cost_usd: att2?.usage.total_cost_usd ?? 0,
      att2_turns: att2?.num_turns ?? 0,
      att2_telemetry: att2?.telemetry ?? null,
    };

    writeFileSync(join(traceDir, 'summary.json'), JSON.stringify(record, null, 2), 'utf8');
    console.log(
      `[${runId}] att1=${firstShotPass ? 'PASS' : `FAIL(${hid1.passed_count}/${hid1.total_count})`} final=${finalPass ? 'PASS' : 'FAIL'} | ` +
      `turns=${att1.num_turns} reads=${att1.telemetry.files_read_unique}u/${att1.telemetry.files_read_total}t (${att1.telemetry.code_lines_read}L) ` +
      `searches=${att1.telemetry.search_queries_count} runs=${att1.telemetry.diagnostic_runs_count} ` +
      `rh=${att1.telemetry.false_hypotheses.red_herring_files_read_count} failPostEdit=${att1.telemetry.false_hypotheses.failed_post_edit_test_runs} ` +
      `t2edit=${att1.telemetry.localization.time_to_root_cause_edit_ms ?? 'n/a'}ms c2edit=$${att1.telemetry.localization.cost_to_root_cause_edit_usd ?? 'n/a'} ` +
      `total=$${totalCostUsd.toFixed(4)}`
    );
    return record;
  } finally {
    try { rmSync(repoDir, { recursive: true, force: true }); } catch {}
  }
}

function summarizeGroup(runs) {
  const n = runs.length;
  const mean = arr => arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4)) : null;
  const std = arr => {
    if (arr.length < 2) return 0;
    const m = arr.reduce((a, b) => a + b, 0) / arr.length;
    const v = arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length;
    return Number(Math.sqrt(v).toFixed(4));
  };
  const costs = runs.map(r => r.total_cost_usd);
  const att1Costs = runs.map(r => r.att1_cost_usd || 0);
  const reads = runs.map(r => r.att1_telemetry.files_read_unique);
  const lines = runs.map(r => r.att1_telemetry.code_lines_read);
  const searches = runs.map(r => r.att1_telemetry.search_queries_count);
  const diagRuns = runs.map(r => r.att1_telemetry.diagnostic_runs_count);
  const rhReads = runs.map(r => r.att1_telemetry.false_hypotheses.red_herring_files_read_count);
  const turns = runs.map(r => r.att1_turns || 0);
  const t2edit = runs.map(r => r.att1_telemetry.localization.time_to_root_cause_edit_ms).filter(v => v != null);
  const c2edit = runs.map(r => r.att1_telemetry.localization.cost_to_root_cause_edit_usd).filter(v => v != null);

  return {
    n,
    first_shot_passes: runs.filter(r => r.first_shot_pass).length,
    final_passes: runs.filter(r => r.final_pass).length,
    mean_total_cost_usd: mean(costs),
    std_total_cost_usd: std(costs),
    mean_att1_cost_usd: mean(att1Costs),
    mean_turns: mean(turns),
    std_turns: std(turns),
    mean_unique_files_read: mean(reads),
    std_unique_files_read: std(reads),
    mean_code_lines_read: mean(lines),
    mean_searches: mean(searches),
    mean_diag_runs: mean(diagRuns),
    mean_red_herrings_read: mean(rhReads),
    mean_time_to_root_edit_ms: mean(t2edit),
    mean_cost_to_root_edit_usd: mean(c2edit),
  };
}

async function main() {
  if (verifyRefsOnly) {
    await verifyAllRefs();
    return;
  }
  await verifyAllRefs();
  console.log('\n=== Running Stage 0d Calibration (Regime A + Regime B) ===');
  const runs = [];
  if (mergeExisting) {
    try {
      const prev = JSON.parse(readFileSync(RESULTS_PATH, 'utf8'));
      const taskIdSet = new Set(TASKS.map(t => t.id));
      const modelSet = new Set(runModels);
      for (const r of prev.runs || []) {
        if (!(taskIdSet.has(r.task_id) && modelSet.has(r.model_requested))) {
          runs.push(r);
        }
      }
    } catch {}
  }
  const writeAggregate = () => {
    const byModelTask = {};
    const byModel = {};
    for (const r of runs) {
      const k = `${r.model_requested}::${r.task_id}`;
      if (!byModelTask[k]) byModelTask[k] = [];
      byModelTask[k].push(r);
      if (!byModel[r.model_requested]) byModel[r.model_requested] = [];
      byModel[r.model_requested].push(r);
    }
    const summary = {
      generated_at: new Date().toISOString(),
      repos: ALL_TASKS.map(t => ({
        id: t.id,
        regime: t.regime,
        family: t.family,
        ...repoStats(t.files),
        rootCauseFiles: t.telemetrySpec.rootCauseFiles,
        redHerringFiles: t.telemetrySpec.redHerringFiles,
      })),
      by_model: Object.fromEntries(Object.entries(byModel).map(([k, v]) => [k, summarizeGroup(v)])),
      by_model_task: Object.fromEntries(Object.entries(byModelTask).map(([k, v]) => [k, summarizeGroup(v)])),
      total_calibration_cost_usd: Number(runs.reduce((a, r) => a + r.total_cost_usd, 0).toFixed(6)),
      runs,
    };
    writeFileSync(RESULTS_PATH, JSON.stringify(summary, null, 2), 'utf8');
    return summary;
  };

  for (const model of runModels) {
    const reps = model === 'haiku' ? haikuRepeats : sonnetRepeats;
    for (const task of TASKS) {
      for (let r = 1; r <= reps; r += 1) {
        const rec = await runSingleTrial({ task, model, repeatIdx: r });
        runs.push(rec);
        writeAggregate();
      }
    }
  }

  const summary = writeAggregate();
  console.log(`\nSaved Stage 0d results to ${RESULTS_PATH}`);
  console.log('Total Stage 0d USD:', summary.total_calibration_cost_usd);
  console.log('By model:', JSON.stringify(summary.by_model, null, 2));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
