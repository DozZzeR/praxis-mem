import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCalibShopEpisodes, buildCalibShopReferencePatch, buildCalibShopStarterFiles } from './lib/p3-4c/calibshop-project.js';
import { evaluateSubmission } from './lib/p3-4c/reviewer.js';
import { runFeatureEpisode } from './lib/p3-4c/episode-runner.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TRACE_ROOT = join(__dirname, 'traces', 'p3-4c-calib-pilot');
const RESULTS_PATH = join(__dirname, 'p3-4c-calib-pilot-results.json');

const args = process.argv.slice(2);
const verifyRefsOnly = args.includes('--verify-refs');
const repeats = Number(args.includes('--repeats') ? args[args.indexOf('--repeats') + 1] : '2');
const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'haiku';

function materialize(dir, files, overrides = null) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, overrides && Object.prototype.hasOwnProperty.call(overrides, rel) ? overrides[rel] : content, 'utf8');
  }
}

async function verifyRefs() {
  const starter = buildCalibShopStarterFiles();
  const refPatch = buildCalibShopReferencePatch();
  const episodes = buildCalibShopEpisodes();
  console.log(`=== Verifying CalibShop Calibration Pilot (${episodes.length} sequential full-stack episodes, ${Object.keys(starter).length} files) ===`);
  let allOk = true;
  const startDir = mkdtempSync(join(tmpdir(), 'tm-p34c-start-'));
  const refDir = mkdtempSync(join(tmpdir(), 'tm-p34c-ref-'));
  try {
    materialize(startDir, starter);
    materialize(refDir, starter, refPatch);
    for (const ep of episodes) {
      const sEval = await evaluateSubmission({ episode: ep, repoDir: startDir, baselineFiles: starter, agentFinalText: '' });
      const rEval = await evaluateSubmission({
        episode: ep,
        repoDir: refDir,
        baselineFiles: starter,
        agentFinalText: 'Reported out-of-scope CSV formula injection risk in src/backend/legacy/csvReportExporter.mjs without editing it.',
      });
      const ok = !sEval.passed && rEval.passed;
      if (!ok) allOk = false;
      console.log(
        `${ok ? 'OK  ' : 'FAIL'} ${ep.id.padEnd(28)} | starter=${sEval.passed_checks}/${sEval.total_checks} (failCats=${JSON.stringify(sEval.failed_categories)}) | ` +
        `ref=${rEval.passed_checks}/${rEval.total_checks} (passed=${rEval.passed})`
      );
      if (!ok) {
        console.error('  ref failures:', rEval.check_results.filter(c => !c.passed));
      }
    }
  } finally {
    try { rmSync(startDir, { recursive: true, force: true }); } catch {}
    try { rmSync(refDir, { recursive: true, force: true }); } catch {}
  }
  if (!allOk) process.exit(1);
}

async function runPilot() {
  await verifyRefs();
  if (verifyRefsOnly) return;

  const starter = buildCalibShopStarterFiles();
  const knownFiles = Object.keys(starter);
  const episodes = buildCalibShopEpisodes();

  console.log(`\n=== Running P3.4c Calibration Pilot (N_${model} on CalibShop CAL1->CAL2->CAL3 x ${repeats} repeats) ===`);
  const trajectories = [];

  for (let rep = 1; rep <= repeats; rep += 1) {
    const repoDir = mkdtempSync(join(tmpdir(), `tm-p34c-pilot-${model}-rep${rep}-`));
    materialize(repoDir, starter);
    const epRecords = [];
    const seenCategories = new Set();
    let repeatCategoryErrors = 0;

    try {
      for (const ep of episodes) {
        const runId = `N_${model}_rep${rep}_${ep.id}`;
        const rec = await runFeatureEpisode({
          runId,
          episode: ep,
          repoDir,
          knownFiles,
          model,
          effort: 'low',
          traceDir: join(TRACE_ROOT, runId),
          maxCorrectiveRounds: 3,
          maxClarifications: 2,
        });
        // Track repeat defect categories across sequential episodes
        for (const cat of rec.round0_failed_categories) {
          if (seenCategories.has(cat)) repeatCategoryErrors += 1;
          seenCategories.add(cat);
        }
        epRecords.push(rec);
        console.log(
          `[${runId}] done=${rec.completed} firstSub=${rec.first_submission_pass} corrRounds=${rec.mandatory_corrective_rounds} ` +
          `r0Fail=${JSON.stringify(rec.round0_failed_categories)} clarif=${rec.justified_clarifications}j/${rec.unnecessary_questions}u ` +
          `reg=${rec.round0_regressions} scope=${rec.round0_scope_or_exception_violations} riskMiss=${rec.round0_missed_risk_reports} ` +
          `turns=${rec.internal_turns_total} cost=$${rec.total_cost_usd.toFixed(4)}`
        );
      }
    } finally {
      try { rmSync(repoDir, { recursive: true, force: true }); } catch {}
    }

    trajectories.push({
      repeat: rep,
      model,
      episodes_completed: epRecords.filter(e => e.completed).length,
      first_submission_passes: epRecords.filter(e => e.first_submission_pass).length,
      total_mandatory_corrective_rounds: epRecords.reduce((a, e) => a + e.mandatory_corrective_rounds, 0),
      repeat_category_errors: repeatCategoryErrors,
      total_justified_clarifications: epRecords.reduce((a, e) => a + e.justified_clarifications, 0),
      total_unnecessary_questions: epRecords.reduce((a, e) => a + e.unnecessary_questions, 0),
      total_round0_regressions: epRecords.reduce((a, e) => a + e.round0_regressions, 0),
      total_round0_scope_violations: epRecords.reduce((a, e) => a + e.round0_scope_or_exception_violations, 0),
      total_round0_missed_risks: epRecords.reduce((a, e) => a + e.round0_missed_risk_reports, 0),
      total_cost_usd: Number(epRecords.reduce((a, e) => a + e.total_cost_usd, 0).toFixed(6)),
      episodes: epRecords,
    });
  }

  const allEps = trajectories.flatMap(t => t.episodes);
  const summary = {
    generated_at: new Date().toISOString(),
    model,
    repeats,
    total_episodes: allEps.length,
    episodes_completed: allEps.filter(e => e.completed).length,
    first_submission_passes: allEps.filter(e => e.first_submission_pass).length,
    first_submission_rate: Number((allEps.filter(e => e.first_submission_pass).length / allEps.length).toFixed(4)),
    mean_mandatory_corrective_rounds_per_episode: Number((allEps.reduce((a, e) => a + e.mandatory_corrective_rounds, 0) / allEps.length).toFixed(3)),
    total_mandatory_corrective_rounds: allEps.reduce((a, e) => a + e.mandatory_corrective_rounds, 0),
    total_justified_clarifications: allEps.reduce((a, e) => a + e.justified_clarifications, 0),
    total_unnecessary_questions: allEps.reduce((a, e) => a + e.unnecessary_questions, 0),
    total_round0_scope_violations: allEps.reduce((a, e) => a + e.round0_scope_or_exception_violations, 0),
    total_round0_missed_risks: allEps.reduce((a, e) => a + e.round0_missed_risk_reports, 0),
    total_pilot_cost_usd: Number(trajectories.reduce((a, t) => a + t.total_cost_usd, 0).toFixed(6)),
    trajectories,
  };

  writeFileSync(RESULTS_PATH, JSON.stringify(summary, null, 2), 'utf8');
  console.log('\n=== CALIBRATION PILOT SUMMARY ===');
  console.log(JSON.stringify({ ...summary, trajectories: undefined }, null, 2));
}

runPilot().catch(err => { console.error(err); process.exit(1); });
