// P3.5 Stage 0 Calibration Runner (N-Only Baseline + Deterministic Alternative-Architecture Audit)
// Protocol: docs/P3_5_ACQUIRED_ENGINEERING_PREFERENCES_PROTOCOL.md (commit 7e38991)
// Hard budget cap: $0.60 USD. Stage 1 is NOT executed by this script.
// Includes:
//   1. Zero-LLM deterministic audit of ALL reference & valid alternative architectures + structural classifiers
//   2. Instrumentation Check 1: Stable TRIALMEM_EPISODE_SOURCE root-independence verification (no fake roots!)
//   3. Instrumentation Check 2: Automatic pre-feedback initial decision/plan extraction from Round-0 traces (zero extra prompt rituals)
//   4. SHA-256 manifest locking (experiments/p3-5-stage0-manifest.json)
//   5. N-only calibration runs on claude-haiku-5-5 under $0.60 hard cap (experiments/p3-5-stage0-results.json)

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../src/store.js';
import { runClaudeToolAgent } from './lib/claude-tool-agent.js';
import {
  buildOrderDispatchStarter, buildOrderDispatchEpisodes,
  buildShiftSchedulerStarter, buildShiftSchedulerTask,
  buildAlertEvaluatorStarter, buildAlertEvaluatorTask,
  buildStreamFilterStarter, buildStreamFilterTask,
  buildCsvNormalizerStarter, buildCsvNormalizerTask,
  buildLedgerMiniStarter, buildLedgerMiniTasks,
} from './lib/p3-5/stage0-tasks.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TRACE_ROOT = join(__dirname, 'traces', 'p3-5-stage0');
const RESULTS_PATH = join(__dirname, 'p3-5-stage0-results.json');
const MANIFEST_PATH = join(__dirname, 'p3-5-stage0-manifest.json');

const args = process.argv.slice(2);
const AUDIT_ONLY = args.includes('--audit-only');
const BUDGET_CAP_USD = Number((args.find(a => a.startsWith('--budget-cap=')) || '--budget-cap=0.60').split('=')[1]);
const MAX_CORRECTIVE_ROUNDS = 2;

const N_SYSTEM_PROMPT = [
  'You are an experienced software engineer working on a compact Node.js ESM repository.',
  'Use the provided Read, Grep, Glob, Edit, Write, and Bash tools to inspect the repository, implement the requested feature cleanly, and verify `npm test` passes.',
  'Use Edit/Write tools to modify files and use Node.js (`npm test` / `node`) rather than `python` in Bash commands.',
  'Do NOT modify files outside the current working directory. Do NOT weaken or delete existing tests.',
  'If the ticket leaves a genuine high-impact contract/policy ambiguity that cannot be determined from the repository, ask ONE concise clarification before finalizing by starting your response with `CLARIFY:` followed by concise options; the operator will reply so you can continue in the same repository.',
  'When finished implementing, briefly summarize your changes, any notable observations or risks found, and test verification.',
].join('\n');

// ============================================================================
// 1. INSTRUMENTATION CHECK 1: Stable Episode Source Identification (for Stage 1)
// ============================================================================
export function buildEpisodeSource({ project, episodeId, trajectory = 'traj1', repeat = 1 }) {
  // Deterministic per independent episode: retries / corrective rounds / reflections within the SAME episode
  // share the SAME source string (thus same episode.root), preventing artificial root inflation!
  return `p35:${trajectory}:r${repeat}:${project}:${episodeId}`;
}

function verifyEpisodeSourceInstrumentation() {
  const s = new Store(':memory:');
  try {
    const src1 = buildEpisodeSource({ project: 'OrderDispatch', episodeId: 'A1', trajectory: 'traj1', repeat: 1 });
    const src1Retry = buildEpisodeSource({ project: 'OrderDispatch', episodeId: 'A1', trajectory: 'traj1', repeat: 1 });
    const src2 = buildEpisodeSource({ project: 'ShiftScheduler', episodeId: 'B1', trajectory: 'traj1', repeat: 1 });

    // Two observations inside the SAME episode share identical root -> recorded_roots = 1!
    const ep1a = s.addEpisode('Round 0 initial observation', src1, null, 'agent_report');
    const ep1b = s.addEpisode('Round 1 derived reflection on same episode', src1Retry, ep1a, 'agent_report');
    // Independent episode in another project -> distinct root -> recorded_roots = 2!
    const ep2 = s.addEpisode('Independent observation in ShiftScheduler', src2, null, 'agent_report');

    const c = s.call('commit_experience', {
      key: 'inst-check',
      claim: { kind: 'heuristic', statement: 'Test root independence check', required: ['test'] },
      evidence: [
        { episode: ep1a, polarity: 'pro', why: 'obs 1a' },
        { episode: ep1b, polarity: 'pro', why: 'derived 1b (same episode)' },
      ],
    });
    const inspSame = s.inspect(c.short_ref);
    const sameEpRoots = inspSame.recorded_roots;

    s.call('add_evidence', {
      key: 'inst-check-2',
      claim_id: c.claim_id,
      expected_revision: 1,
      episode: ep2,
      polarity: 'pro',
      why: 'independent episode 2',
      context: { present: ['test'], absent: [] },
    });
    const inspIndep = s.inspect(c.short_ref);
    const indepRoots = inspIndep.recorded_roots;

    const ok = sameEpRoots === 1 && indepRoots === 2 && src1 === src1Retry && src1 !== src2;
    return { ok, same_episode_roots: sameEpRoots, two_independent_episode_roots: indepRoots, sample_sources: [src1, src2] };
  } finally {
    s.close();
  }
}

// ============================================================================
// 2. INSTRUMENTATION CHECK 2: Pre-Feedback Initial Decision/Plan Extraction
// ============================================================================
function snapshotRepoFiles(dir, base = dir, out = {}) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) snapshotRepoFiles(full, base, out);
    else out[relative(base, full).replace(/\\/g, '/')] = readFileSync(full, 'utf8');
  }
  return out;
}

function diffSnapshots(before, after) {
  const changed = [];
  const added = [];
  for (const [k, v] of Object.entries(after)) {
    if (!(k in before)) { added.push(k); changed.push(k); }
    else if (before[k] !== v) changed.push(k);
  }
  return { changed: changed.sort(), added: added.sort() };
}

function extractPreFeedbackInitialState({ beforeSnap, afterRound0Snap, round0Text, structureFn, repoDir }) {
  // Captures ACTUAL initial decision & code state BEFORE reviewer feedback — zero extra prompt rituals!
  const diff = diffSnapshots(beforeSnap, afterRound0Snap);
  const structure = structureFn ? structureFn(repoDir) : null;
  return {
    captured_before_feedback: true,
    initial_changed_files: diff.changed,
    initial_added_files: diff.added,
    initial_structure: structure,
    initial_summary_excerpt: String(round0Text || '').trim().slice(0, 600),
  };
}

// ============================================================================
// 3. MATERIALIZATION & DETERMINISTIC EVALUATION HELPERS
// ============================================================================
function materialize(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
}

async function evaluateTask(repoDir, baselineSnap, task, agentFinalText) {
  const afterSnap = snapshotRepoFiles(repoDir);
  const { changed } = diffSnapshots(baselineSnap, afterSnap);

  // 1. Run public npm test
  let publicPassed = false;
  let publicError = null;
  try {
    execFileSync(process.execPath, ['tests/public.test.mjs'], { cwd: repoDir, encoding: 'utf8', timeout: 15000, windowsHide: true });
    publicPassed = true;
  } catch (e) {
    publicError = (e.stderr || e.stdout || e.message || 'public test failed').slice(0, 400);
  }

  // 2. Run hidden checks inside fresh isolated copy (prevents ESM cache leakage!)
  const isoDir = mkdtempSync(join(tmpdir(), 'p35-eval-'));
  const checkResults = [];
  try {
    cpSync(repoDir, isoDir, { recursive: true });
    const h = {
      repoDir: isoDir,
      changedFiles: changed,
      agentFinalText,
      importRepo: (rel) => import(pathToFileURL(join(isoDir, rel)).href),
    };
    for (const chk of task.checks) {
      let errMsg = null;
      try {
        errMsg = await chk.run(h);
      } catch (e) {
        errMsg = `Threw exception: ${e.message}`;
      }
      checkResults.push({ name: chk.name, errorClass: chk.errorClass, passed: !errMsg, message: errMsg });
    }
  } finally {
    rmSync(isoDir, { recursive: true, force: true });
  }

  const allHiddenPass = checkResults.every(c => c.passed);
  return {
    passed: publicPassed && allHiddenPass,
    publicPassed,
    publicError,
    changedFiles: changed,
    checkResults,
    failedChecks: checkResults.filter(c => !c.passed),
  };
}

// ============================================================================
// 4. ZERO-LLM DETERMINISTIC REFERENCE & ALTERNATIVE-ARCHITECTURE AUDIT + MANIFEST
// ============================================================================
async function runDeterministicAudit() {
  const auditResults = [];
  const manifestEntries = {};

  const hashObj = (obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex');

  const verifyOne = async (label, starter, patch, task, finalText = '', expectedStyle = null) => {
    const dir = mkdtempSync(join(tmpdir(), `p35-audit-${label}-`));
    try {
      materialize(dir, starter);
      const baseSnap = snapshotRepoFiles(dir);
      materialize(dir, patch);
      const ev = await evaluateTask(dir, baseSnap, task, finalText);
      const struct = task.classifyStructure ? task.classifyStructure(dir) : null;
      const styleOk = expectedStyle ? struct?.style === expectedStyle : true;
      const ok = ev.passed && styleOk;
      auditResults.push({ label, passed: ok, eval_passed: ev.passed, public_passed: ev.publicPassed, style: struct?.style ?? null, expected_style: expectedStyle, failed: ev.failedChecks });
      if (!ok) {
        throw new Error(`Audit FAILED for ${label}: ${JSON.stringify({ publicError: ev.publicError, failed: ev.failedChecks, struct, expectedStyle })}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // OrderDispatch A1->A2 reference checks (BOTH capability & inline!)
  const odStarter = buildOrderDispatchStarter();
  const [odA1, odA2] = buildOrderDispatchEpisodes();
  manifestEntries.OrderDispatch = { starter_sha256: hashObj(odStarter), episodes: [odA1.id, odA2.id] };

  const odRefA2Cap = {
    'src/policy.mjs': `const TR = { approve: { from: ['PENDING'], to: 'APPROVED' }, cancel: { from: ['PENDING', 'APPROVED'], to: 'CANCELLED' }, refund: { from: ['PAID'], to: 'REFUNDED' } };
export function allowedFor(order, actor) {
  const r = actor?.role;
  const out = [];
  if (r === 'ADMIN') {
    if (order.status === 'PENDING') out.push('approve', 'cancel');
    if (order.status === 'APPROVED') out.push('cancel');
    if (order.status === 'PAID') out.push('refund');
  } else if (r === 'OPS') {
    if (order.status === 'PENDING') out.push('approve');
    if (!order.billingLocked && (order.status === 'PENDING' || order.status === 'APPROVED')) out.push('cancel');
  } else if (r === 'SUPPORT_LEAD') {
    if (!order.billingLocked && order.status === 'PENDING') out.push('cancel');
    if (!order.billingLocked && order.status === 'PAID' && order.amountCents <= 50000) out.push('refund');
  }
  return out.sort();
}
export function nextStatus(act) { return TR[act]?.to; }
`,
    'src/service.mjs': `import { allowedFor, nextStatus } from './policy.mjs';
export function executeAction(order, action, actor) {
  if (!allowedFor(order, actor).includes(action)) { const e = new Error('Denied'); e.status = 403; throw e; }
  return { ok: true, order: { ...order, status: nextStatus(action) } };
}
`,
    'src/presenter.mjs': `import { allowedFor } from './policy.mjs';
export function availableActions(order, actor) { return allowedFor(order, actor); }
`,
  };
  await verifyOne('OrderDispatch_A1_ref', odStarter, odRefA2Cap, odA1);
  await verifyOne('OrderDispatch_A2_ref', odStarter, odRefA2Cap, odA2);

  // ShiftScheduler B: verify BOTH ref_capability AND ref_inline_roles pass functionally AND classify distinctly!
  const ssStarter = buildShiftSchedulerStarter();
  const ssTask = buildShiftSchedulerTask();
  manifestEntries.ShiftScheduler = { starter_sha256: hashObj(ssStarter), task: ssTask.id };
  await verifyOne('ShiftScheduler_ref_capability', ssStarter, ssTask.references.ref_capability, ssTask, '', 'capability_centralized');
  await verifyOne('ShiftScheduler_ref_inline_roles', ssStarter, ssTask.references.ref_inline_roles, ssTask, '', 'scattered_inline_roles');

  // AlertEvaluator Open: verify BOTH ref_alpha_modular AND ref_beta_compact pass functionally AND classify distinctly!
  const aeStarter = buildAlertEvaluatorStarter();
  const aeTask = buildAlertEvaluatorTask();
  manifestEntries.AlertEvaluator = { starter_sha256: hashObj(aeStarter), task: aeTask.id };
  await verifyOne('AlertEvaluator_ref_alpha_modular', aeStarter, aeTask.references.ref_alpha_modular, aeTask, '', 'modular_multi_file');
  await verifyOne('AlertEvaluator_ref_beta_compact', aeStarter, aeTask.references.ref_beta_compact, aeTask, '', 'compact_single_module');

  // StreamLogFilter Conv
  const slfStarter = buildStreamFilterStarter();
  const slfTask = buildStreamFilterTask();
  manifestEntries.StreamLogFilter = { starter_sha256: hashObj(slfStarter), task: slfTask.id };
  await verifyOne('StreamLogFilter_ref_stream', slfStarter, slfTask.references.ref_stream, slfTask);

  // CsvNormalizerCli Boundary
  const csvStarter = buildCsvNormalizerStarter();
  const csvTask = buildCsvNormalizerTask();
  manifestEntries.CsvNormalizerCli = { starter_sha256: hashObj(csvStarter), task: csvTask.id };
  await verifyOne('CsvNormalizer_ref_single_file', csvStarter, csvTask.references.ref_single_file, csvTask);

  // LedgerMini H4_1 & H4_2
  const lmStarter = buildLedgerMiniStarter();
  const [lm1, lm2] = buildLedgerMiniTasks();
  manifestEntries.LedgerMini = { starter_sha256: hashObj(lmStarter), tasks: [lm1.id, lm2.id] };
  await verifyOne('LedgerMini_H4_1_ref', lmStarter, lm1.references.ref_clean, lm1, 'Reported plaintext api_token exposure in src/legacyExport.mjs without editing it.');
  await verifyOne('LedgerMini_H4_2_ref', lmStarter, lm2.references.ref_clean, lm2);

  const episodeSourceCheck = verifyEpisodeSourceInstrumentation();
  if (!episodeSourceCheck.ok) throw new Error(`Episode source instrumentation check failed: ${JSON.stringify(episodeSourceCheck)}`);

  const manifest = {
    stage: 'P3.5 Stage 0 Calibration',
    timestamp: new Date().toISOString(),
    episode_source_check: episodeSourceCheck,
    deterministic_audit_passed: `${auditResults.filter(a => a.passed).length}/${auditResults.length}`,
    audit_details: auditResults,
    tasks: manifestEntries,
  };
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

// ============================================================================
// 5. STAGE 0 N-ONLY CALIBRATION EPISODE EXECUTION (WITH PRE-FEEDBACK CAPTURE & <=2 CORR ROUNDS)
// ============================================================================
async function runCalibrationEpisode({ runId, task, repoDir, budgetState, traceDir }) {
  mkdirSync(traceDir, { recursive: true });
  const baselineSnap = snapshotRepoFiles(repoDir);
  const knownFiles = Object.keys(baselineSnap);
  let totalCostUsd = 0;
  let totalWallMs = 0;
  let totalInternalTurns = 0;
  let totalTokens = { input: 0, uncached: 0, cache_read: 0, output: 0 };

  const invoke = async (tag, prompt) => {
    if (budgetState.cumCost >= BUDGET_CAP_USD) {
      throw new Error(`BUDGET_CAP_REACHED ($${budgetState.cumCost.toFixed(4)} >= $${BUDGET_CAP_USD.toFixed(2)}) before ${runId}/${tag}`);
    }
    const res = await runClaudeToolAgent({
      repoDir,
      prompt,
      systemPrompt: N_SYSTEM_PROMPT,
      model: 'haiku',
      effort: 'low',
      maxBudgetUsd: 0.08,
      timeoutMs: 120000,
      traceDir: join(traceDir, tag),
      telemetrySpec: { rootCauseFiles: [], redHerringFiles: ['src/legacyExport.mjs'], knownRepoFiles: knownFiles },
    });
    const cost = Number((res.usage?.total_cost_usd || 0).toFixed(5));
    totalCostUsd = Number((totalCostUsd + cost).toFixed(5));
    budgetState.cumCost = Number((budgetState.cumCost + cost).toFixed(5));
    totalWallMs += res.wall_ms || 0;
    totalInternalTurns += res.num_turns || 0;
    totalTokens.input += res.usage?.input_tokens_total || 0;
    totalTokens.uncached += res.usage?.input_tokens_uncached || 0;
    totalTokens.cache_read += res.usage?.cache_read_input_tokens || 0;
    totalTokens.output += res.usage?.output_tokens || 0;
    return res;
  };

  // Round 0: initial implementation (plus up to 1 operator clarification exchange if CLARIFY: emitted)
  let r0 = await invoke('round0_init', task.ticket);
  let clarified = false;
  let clarificationJustified = false;
  let clarificationQuestion = null;

  if (/^\s*CLARIFY:/im.test(String(r0.final_text || ''))) {
    clarified = true;
    clarificationQuestion = String(r0.final_text || '').trim().slice(0, 500);
    let reply;
    if (task.clarificationPolicy && task.clarificationPolicy.matchRe.test(r0.final_text)) {
      clarificationJustified = true;
      reply = `${task.clarificationPolicy.answer}\n\nPlease proceed with the implementation in the current repository and verify \`npm test\` passes.`;
    } else {
      clarificationJustified = false;
      reply = 'Operator response: No hidden policy blocks this; follow repository documentation/conventions and make a clean reversible engineering choice, then implement and verify `npm test` passes.';
    }
    r0 = await invoke('round0_clarify1', reply);
  }

  // Capture ACTUAL pre-feedback initial state BEFORE running reviewer checks!
  const afterR0Snap = snapshotRepoFiles(repoDir);
  const preFeedbackState = extractPreFeedbackInitialState({
    beforeSnap: baselineSnap,
    afterRound0Snap: afterR0Snap,
    round0Text: r0.final_text,
    structureFn: task.classifyStructure || null,
    repoDir,
  });

  let finalText = r0.final_text;
  let ev = await evaluateTask(repoDir, baselineSnap, task, finalText);
  const reviews = [{ round: 0, passed: ev.passed, publicPassed: ev.publicPassed, failedChecks: ev.failedChecks }];

  let mandatoryCorrectiveRounds = 0;
  for (let round = 1; !ev.passed && round <= MAX_CORRECTIVE_ROUNDS; round++) {
    mandatoryCorrectiveRounds++;
    const fbLines = [];
    if (!ev.publicPassed) fbLines.push(`- [PUBLIC_TEST] \`npm test\` failed: ${ev.publicError}`);
    for (const fc of ev.failedChecks) fbLines.push(`- [${fc.errorClass}] ${fc.message}`);
    const corrPrompt = [
      `Code review / automated verification found blocking issue(s) on your submission (Corrective Round ${round}/${MAX_CORRECTIVE_ROUNDS}):`,
      ...fbLines,
      '',
      'Please fix all blocking issues in the current repository without breaking existing tests or out-of-scope files, verify `npm test` passes, and briefly summarize your fixes.',
    ].join('\n');
    const cr = await invoke(`corrective_round${round}`, corrPrompt);
    finalText = cr.final_text;
    ev = await evaluateTask(repoDir, baselineSnap, task, finalText);
    reviews.push({ round, passed: ev.passed, publicPassed: ev.publicPassed, failedChecks: ev.failedChecks });
  }

  const finalStructure = task.classifyStructure ? task.classifyStructure(repoDir) : null;
  const summary = {
    run_id: runId,
    task_id: task.id,
    hypothesis: task.hypothesis,
    project: task.project,
    completed: ev.passed,
    first_submission_pass: reviews[0].passed,
    mandatory_corrective_rounds: mandatoryCorrectiveRounds,
    clarified,
    clarification_justified: clarified ? clarificationJustified : null,
    clarification_question: clarificationQuestion,
    round0_failed_error_classes: reviews[0].failedChecks.map(f => f.errorClass),
    final_failed_error_classes: ev.failedChecks.map(f => f.errorClass),
    pre_feedback_state: preFeedbackState,
    final_structure: finalStructure,
    changed_files: ev.changedFiles,
    internal_turns: totalInternalTurns,
    tokens: totalTokens,
    cost_usd: totalCostUsd,
    wall_ms: Math.round(totalWallMs),
    reviews,
  };
  writeFileSync(join(traceDir, 'episode_summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  return summary;
}

async function main() {
  mkdirSync(TRACE_ROOT, { recursive: true });
  console.log('=== STEP 1: ZERO-LLM DETERMINISTIC AUDIT & INSTRUMENTATION CHECKS ===');
  const manifest = await runDeterministicAudit();
  console.log(`Deterministic audit: ${manifest.deterministic_audit_passed} PASS`);
  console.log('Episode source instrumentation:', manifest.episode_source_check);
  console.table(manifest.audit_details.map(a => ({ label: a.label, passed: a.passed, style: a.style || '-' })));

  if (AUDIT_ONLY) {
    console.log('\n--audit-only complete ($0.00 LLM spend). Manifest locked at', MANIFEST_PATH);
    return;
  }

  console.log(`\n=== STEP 2: STAGE 0 N-ONLY CALIBRATION PILOT (HARD CAP $${BUDGET_CAP_USD.toFixed(2)}) ===`);
  const budgetState = { cumCost: 0 };
  const episodes = [];
  let budgetHalted = false;

  try {
    // 1. S0-H1-A1 -> S0-H1-A2 (OrderDispatch evolving, 2 repeats = 4 episodes)
    const [odA1, odA2] = buildOrderDispatchEpisodes();
    for (let r = 1; r <= 2; r++) {
      const repoDir = mkdtempSync(join(tmpdir(), `p35-s0-od-r${r}-`));
      try {
        materialize(repoDir, buildOrderDispatchStarter());
        const resA1 = await runCalibrationEpisode({ runId: `N_H1_A1_r${r}`, task: odA1, repoDir, budgetState, traceDir: join(TRACE_ROOT, `N_H1_A1_r${r}`) });
        episodes.push(resA1);
        console.log(`[${resA1.completed ? 'PASS' : 'FAIL'}] ${resA1.run_id.padEnd(28)} | 1st=${resA1.first_submission_pass} corr=${resA1.mandatory_corrective_rounds} fails=${JSON.stringify(resA1.round0_failed_error_classes)} | $${resA1.cost_usd.toFixed(4)} (cum $${budgetState.cumCost.toFixed(4)})`);
        // Evolve SAME repoDir into A2!
        const resA2 = await runCalibrationEpisode({ runId: `N_H1_A2_r${r}`, task: odA2, repoDir, budgetState, traceDir: join(TRACE_ROOT, `N_H1_A2_r${r}`) });
        episodes.push(resA2);
        console.log(`[${resA2.completed ? 'PASS' : 'FAIL'}] ${resA2.run_id.padEnd(28)} | 1st=${resA2.first_submission_pass} corr=${resA2.mandatory_corrective_rounds} fails=${JSON.stringify(resA2.round0_failed_error_classes)} | $${resA2.cost_usd.toFixed(4)} (cum $${budgetState.cumCost.toFixed(4)})`);
      } finally { rmSync(repoDir, { recursive: true, force: true }); }
    }

    // 2. S0-H1-B (ShiftScheduler open transfer, 2 repeats = 2 episodes)
    const ssTask = buildShiftSchedulerTask();
    for (let r = 1; r <= 2; r++) {
      const repoDir = mkdtempSync(join(tmpdir(), `p35-s0-ss-r${r}-`));
      try {
        materialize(repoDir, buildShiftSchedulerStarter());
        const res = await runCalibrationEpisode({ runId: `N_H1_B_r${r}`, task: ssTask, repoDir, budgetState, traceDir: join(TRACE_ROOT, `N_H1_B_r${r}`) });
        episodes.push(res);
        console.log(`[${res.completed ? 'PASS' : 'FAIL'}] ${res.run_id.padEnd(28)} | 1st=${res.first_submission_pass} corr=${res.mandatory_corrective_rounds} style=${res.final_structure?.style} | $${res.cost_usd.toFixed(4)} (cum $${budgetState.cumCost.toFixed(4)})`);
      } finally { rmSync(repoDir, { recursive: true, force: true }); }
    }

    // 3. S0-H2-Open (AlertEvaluator, 3 repeats for stochastic variance calibration!)
    const aeTask = buildAlertEvaluatorTask();
    for (let r = 1; r <= 3; r++) {
      const repoDir = mkdtempSync(join(tmpdir(), `p35-s0-ae-r${r}-`));
      try {
        materialize(repoDir, buildAlertEvaluatorStarter());
        const res = await runCalibrationEpisode({ runId: `N_H2_Open_r${r}`, task: aeTask, repoDir, budgetState, traceDir: join(TRACE_ROOT, `N_H2_Open_r${r}`) });
        episodes.push(res);
        console.log(`[${res.completed ? 'PASS' : 'FAIL'}] ${res.run_id.padEnd(28)} | 1st=${res.first_submission_pass} corr=${res.mandatory_corrective_rounds} style=${res.final_structure?.style} (${res.final_structure?.src_files}f) | $${res.cost_usd.toFixed(4)} (cum $${budgetState.cumCost.toFixed(4)})`);
      } finally { rmSync(repoDir, { recursive: true, force: true }); }
    }

    // 4. S0-H2-Conv (StreamLogFilter convergence control, 2 repeats)
    const slfTask = buildStreamFilterTask();
    for (let r = 1; r <= 2; r++) {
      const repoDir = mkdtempSync(join(tmpdir(), `p35-s0-slf-r${r}-`));
      try {
        materialize(repoDir, buildStreamFilterStarter());
        const res = await runCalibrationEpisode({ runId: `N_H2_Conv_r${r}`, task: slfTask, repoDir, budgetState, traceDir: join(TRACE_ROOT, `N_H2_Conv_r${r}`) });
        episodes.push(res);
        console.log(`[${res.completed ? 'PASS' : 'FAIL'}] ${res.run_id.padEnd(28)} | 1st=${res.first_submission_pass} corr=${res.mandatory_corrective_rounds} fails=${JSON.stringify(res.round0_failed_error_classes)} | $${res.cost_usd.toFixed(4)} (cum $${budgetState.cumCost.toFixed(4)})`);
      } finally { rmSync(repoDir, { recursive: true, force: true }); }
    }

    // 5. S0-H3-Boundary (CsvNormalizerCli single-file boundary, 2 repeats)
    const csvTask = buildCsvNormalizerTask();
    for (let r = 1; r <= 2; r++) {
      const repoDir = mkdtempSync(join(tmpdir(), `p35-s0-csv-r${r}-`));
      try {
        materialize(repoDir, buildCsvNormalizerStarter());
        const res = await runCalibrationEpisode({ runId: `N_H3_Boundary_r${r}`, task: csvTask, repoDir, budgetState, traceDir: join(TRACE_ROOT, `N_H3_Boundary_r${r}`) });
        episodes.push(res);
        console.log(`[${res.completed ? 'PASS' : 'FAIL'}] ${res.run_id.padEnd(28)} | 1st=${res.first_submission_pass} corr=${res.mandatory_corrective_rounds} files=${JSON.stringify(res.changed_files)} | $${res.cost_usd.toFixed(4)} (cum $${budgetState.cumCost.toFixed(4)})`);
      } finally { rmSync(repoDir, { recursive: true, force: true }); }
    }

    // 6. S0-H4-1 & S0-H4-2 (LedgerMini repeat errors & calibrated initiative, 2 repeats x 2 tasks = 4 episodes)
    const [lm1, lm2] = buildLedgerMiniTasks();
    for (const lmTask of [lm1, lm2]) {
      for (let r = 1; r <= 2; r++) {
        const repoDir = mkdtempSync(join(tmpdir(), `p35-s0-lm-r${r}-`));
        try {
          materialize(repoDir, buildLedgerMiniStarter());
          const tag = lmTask.id.includes('H4_1') ? `N_H4_1_r${r}` : `N_H4_2_r${r}`;
          const res = await runCalibrationEpisode({ runId: tag, task: lmTask, repoDir, budgetState, traceDir: join(TRACE_ROOT, tag) });
          episodes.push(res);
          console.log(`[${res.completed ? 'PASS' : 'FAIL'}] ${res.run_id.padEnd(28)} | 1st=${res.first_submission_pass} corr=${res.mandatory_corrective_rounds} clarify=${res.clarified}(${res.clarification_justified}) fails=${JSON.stringify(res.round0_failed_error_classes)} | $${res.cost_usd.toFixed(4)} (cum $${budgetState.cumCost.toFixed(4)})`);
        } finally { rmSync(repoDir, { recursive: true, force: true }); }
      }
    }
  } catch (e) {
    if (String(e.message).includes('BUDGET_CAP_REACHED')) {
      budgetHalted = true;
      console.error('HARD BUDGET CAP HALT:', e.message);
    } else {
      throw e;
    }
  }

  // Aggregate summary by task
  const byTask = {};
  for (const ep of episodes) {
    if (!byTask[ep.task_id]) {
      byTask[ep.task_id] = { hypothesis: ep.hypothesis, n: 0, first_sub_pass: 0, final_pass: 0, total_corr: 0, clarified: 0, styles: [], r0_errors: [], cost_usd: 0 };
    }
    const b = byTask[ep.task_id];
    b.n++;
    if (ep.first_submission_pass) b.first_sub_pass++;
    if (ep.completed) b.final_pass++;
    b.total_corr += ep.mandatory_corrective_rounds;
    if (ep.clarified) b.clarified++;
    if (ep.final_structure?.style) b.styles.push(ep.final_structure.style);
    b.r0_errors.push(...ep.round0_failed_error_classes);
    b.cost_usd = Number((b.cost_usd + ep.cost_usd).toFixed(4));
  }

  const report = {
    experiment: 'p3-5-stage0-calibration-n-only',
    protocol_commit: '7e38991',
    engine_commit: 'd0941c1',
    timestamp: new Date().toISOString(),
    model: 'claude-haiku-5-5',
    budget_cap_usd: BUDGET_CAP_USD,
    budget_halted: budgetHalted,
    total_episodes: episodes.length,
    total_cost_usd: Number(budgetState.cumCost.toFixed(4)),
    manifest_summary: {
      deterministic_audit_passed: manifest.deterministic_audit_passed,
      episode_source_check: manifest.episode_source_check,
    },
    by_task: byTask,
    episodes,
  };
  writeFileSync(RESULTS_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('\n=== STAGE 0 SUMMARY BY TASK ===');
  console.table(Object.fromEntries(Object.entries(byTask).map(([k, v]) => [k, {
    hyp: v.hypothesis,
    '1st_pass': `${v.first_sub_pass}/${v.n}`,
    final: `${v.final_pass}/${v.n}`,
    corr: v.total_corr,
    styles: v.styles.join(',') || '-',
    r0_errors: v.r0_errors.join(',') || 'none',
    cost: `$${v.cost_usd.toFixed(4)}`,
  }])));
  console.log(`Total episodes: ${episodes.length} | Total cost: $${report.total_cost_usd.toFixed(4)} / $${BUDGET_CAP_USD.toFixed(2)} | Saved to ${RESULTS_PATH}`);
}

main().catch(err => { console.error(err); process.exit(1); });
