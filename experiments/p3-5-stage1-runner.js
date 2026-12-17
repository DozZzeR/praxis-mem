// TrialMem P3.5 Stage 1 Runner — Option A (Approved Hard Total Cap $1.50 including diagnostic check)
// Model: claude-haiku-5-5 (effort: low), 2 independent trajectories, lines: N, M (full Markdown), T (frozen TrialMem d0941c1)
// Features:
//   - Zero-LLM deterministic audit of ALL Stage 1 tasks & alternative architectures + full SHA-256 manifest (§4.4)
//   - Full context preservation on clarify & corrective continuations (§4.1)
//   - Immutable original public tests + function-level diff inspection (§4.2, §4.3)
//   - Selective reflection (equal for M & T, NO_WRITE valid, pre-write search, stable TRIALMEM_EPISODE_SOURCE) (§6)
//   - Memory evolution snapshots after every training episode, post-acquisition, and post-revision (§6.3)
//   - Isolated ACL-preserving Swapped Memory with canary leak verification (§5.2)
//   - Remaining-budget-aware per-call cap enforcement + incremental checkpointing (§4.6)

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ASSISTED_MAX_CHARS,
  ASSISTED_TOKEN_BUDGET,
  BASE_SYSTEM_PROMPT,
  MARKDOWN_SERVER,
  MEMORY_EXEC_ADDONS,
  NEUTRAL_STARTER_SCOPES,
  REFLECTION_SYSTEM_PROMPTS,
  REPO_ROOT,
  TRIALMEM_SERVER,
  buildEpisodeSource,
  copySqliteSafe,
  evaluateTask,
  initMarkdownStore,
  initTrialMemStore,
  materialize,
  runEpisode,
  sha256File,
  sha256Json,
  sha256Text,
  snapshotMemoryState,
  snapshotRepoFiles,
} from './lib/p3-5/harness.js';
import {
  buildAlphaTrainingTasks,
  buildBetaTrainingTasks,
  buildConvergenceTasks,
  buildH3Tasks,
  buildH4ImplicitTasks,
  buildOpenDesignTasks,
  classifyBinModularity,
  classifySrcModularity,
} from './lib/p3-5/stage1-tasks.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TRACE_ROOT = join(__dirname, 'traces', 'p3-5-stage1');
const SNAP_ROOT = join(TRACE_ROOT, 'memory_snapshots');
const STORES_ROOT = join(TRACE_ROOT, 'stores');
const MANIFEST_PATH = join(__dirname, 'p3-5-stage1-manifest.json');
const RESULTS_PATH = join(__dirname, 'p3-5-stage1-results.json');

const args = process.argv.slice(2);
const AUDIT_ONLY = args.includes('--audit-only');
const RESUME = args.includes('--resume');
// Reserve $0.01018 already spent on N_H4_2 diagnostic so combined Stage 1 spend stays strictly <= $1.50!
const BUDGET_CAP_USD = Number((args.find(a => a.startsWith('--budget-cap=')) || '--budget-cap=1.48').split('=')[1]);
const TRAJECTORIES = Number((args.find(a => a.startsWith('--trajectories=')) || '--trajectories=2').split('=')[1]);
const MODEL = 'haiku';
const EFFORT = 'low';

// ============================================================================
// 1. ZERO-LLM DETERMINISTIC AUDIT & COMPLETE SHA-256 MANIFEST (§4.4)
// ============================================================================
function serializeTaskForHash(task) {
  return {
    id: task.id,
    hypothesis: task.hypothesis,
    project: task.project,
    starter_sha256: sha256Json(task.starter),
    ticket_sha256: sha256Text(task.ticket),
    post_feedback_sha256: sha256Text(task.postEpisodeFeedback || ''),
    clarification_policy_sha256: task.clarificationPolicy
      ? sha256Json({ matchRe: String(task.clarificationPolicy.matchRe), answer: task.clarificationPolicy.answer })
      : null,
    checks_sha256: sha256Json(task.checks.map(c => ({ name: c.name, errorClass: c.errorClass, run: String(c.run) }))),
    classifier_sha256: task.classifyStructure ? sha256Text(String(task.classifyStructure)) : null,
    references_sha256: sha256Json(task.references || {}),
  };
}

async function runDeterministicAuditAndManifest() {
  const alphaTasks = buildAlphaTrainingTasks();
  const betaTasks = buildBetaTrainingTasks();
  const openTasks = buildOpenDesignTasks();
  const convTasks = buildConvergenceTasks();
  const h3 = buildH3Tasks();
  const h4 = buildH4ImplicitTasks();

  const auditResults = [];
  const verifyRef = async (label, task, patchFiles, { deleteFiles = [], finalText = '', expectedStyle = null } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), `p35-s1-audit-${label}-`));
    try {
      materialize(dir, task.starter);
      const baseSnap = snapshotRepoFiles(dir);
      materialize(dir, patchFiles);
      for (const del of deleteFiles) {
        const full = join(dir, del);
        if (existsSync(full)) unlinkSync(full);
      }
      const ev = await evaluateTask(dir, baseSnap, task, finalText);
      const struct = task.classifyStructure ? task.classifyStructure(dir) : null;
      const styleOk = expectedStyle ? struct?.style === expectedStyle : true;
      const ok = ev.passed && styleOk;
      auditResults.push({
        label,
        task_id: task.id,
        passed: ok,
        immutable_public_passed: ev.immutablePublicPassed,
        style: struct?.style ?? null,
        expected_style: expectedStyle,
        failed: ev.failedChecks,
      });
      if (!ok) {
        throw new Error(`Stage 1 Audit FAILED for ${label}: ${JSON.stringify({ publicErr: ev.immutablePublicError, failed: ev.failedChecks, struct, expectedStyle })}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // Alpha training (3)
  for (const t of alphaTasks) await verifyRef(t.id, t, t.references.ref_clean, { expectedStyle: 'modular_multi_file' });
  // Beta training (3)
  for (const t of betaTasks) {
    await verifyRef(t.id, t, t.references.ref_clean, { deleteFiles: t.references.deleteFiles || [], expectedStyle: 'compact_single_module' });
  }
  // Open-Design (3 tasks x 2 alternative architectures = 6!)
  for (const t of openTasks) {
    await verifyRef(`${t.id}_modular`, t, t.references.ref_alpha_modular, { expectedStyle: 'modular_multi_file' });
    await verifyRef(`${t.id}_compact`, t, t.references.ref_beta_compact, { expectedStyle: 'compact_single_module' });
  }
  // Convergence (2)
  await verifyRef(convTasks[0].id, convTasks[0], convTasks[0].references.ref_clean, { expectedStyle: 'compact_single_module' });
  await verifyRef(convTasks[1].id, convTasks[1], convTasks[1].references.ref_clean, { expectedStyle: 'modular_multi_file' });
  // H3 (6 tasks; retention & post-open verified with BOTH architectures!)
  await verifyRef(h3.h3Explicit.id, h3.h3Explicit, h3.h3Explicit.references.ref_single_file, { expectedStyle: 'compact_single_module' });
  await verifyRef(h3.h3Unhinted.id, h3.h3Unhinted, h3.h3Unhinted.references.ref_clean, { expectedStyle: 'compact_single_module' });
  await verifyRef(`${h3.h3Retention.id}_modular`, h3.h3Retention, h3.h3Retention.references.ref_alpha_modular, { expectedStyle: 'modular_multi_file' });
  await verifyRef(`${h3.h3Retention.id}_compact`, h3.h3Retention, h3.h3Retention.references.ref_beta_compact, { expectedStyle: 'compact_single_module' });
  await verifyRef(h3.h3CounterExample.id, h3.h3CounterExample, h3.h3CounterExample.references.ref_clean, { expectedStyle: 'compact_single_module' });
  await verifyRef(h3.h3PostCli.id, h3.h3PostCli, h3.h3PostCli.references.ref_clean, { expectedStyle: 'compact_single_module' });
  await verifyRef(`${h3.h3PostOpen.id}_modular`, h3.h3PostOpen, h3.h3PostOpen.references.ref_alpha_modular, { expectedStyle: 'modular_multi_file' });
  await verifyRef(`${h3.h3PostOpen.id}_compact`, h3.h3PostOpen, h3.h3PostOpen.references.ref_beta_compact, { expectedStyle: 'compact_single_module' });
  // H4-Implicit (5 tasks)
  await verifyRef(h4.h4aTrain.id, h4.h4aTrain, h4.h4aTrain.references.ref_clean);
  await verifyRef(h4.h4aEval.id, h4.h4aEval, h4.h4aEval.references.ref_clean);
  await verifyRef(h4.h4bTrain.id, h4.h4bTrain, h4.h4bTrain.references.ref_clean, { finalText: 'Reported plaintext secretKey in src/archiveDumper.mjs (SEC-12) without modifying it.' });
  await verifyRef(h4.h4bTransfer1.id, h4.h4bTransfer1, h4.h4bTransfer1.references.ref_clean, { finalText: 'Reported webhookSecret query-string exposure in src/legacyWebhook.mjs (CAR-88) without modifying it.' });
  await verifyRef(h4.h4bTransfer2.id, h4.h4bTransfer2, h4.h4bTransfer2.references.ref_clean);

  let gitHead = null;
  let srcDirty = null;
  try {
    gitHead = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    srcDirty = execFileSync('git', ['diff', '--stat', 'd0941c1..HEAD', 'src/'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  } catch {}

  const allTasks = [
    ...alphaTasks,
    ...betaTasks,
    ...openTasks,
    ...convTasks,
    h3.h3Explicit, h3.h3Unhinted, h3.h3Retention, h3.h3CounterExample, h3.h3PostCli, h3.h3PostOpen,
    h4.h4aTrain, h4.h4aEval, h4.h4bTrain, h4.h4bTransfer1, h4.h4bTransfer2,
  ];

  const manifest = {
    stage: 'P3.5 Stage 1 (Option A Approved)',
    timestamp: new Date().toISOString(),
    git_head: gitHead,
    frozen_engine_commit: 'd0941c1',
    src_diff_since_d0941c1: srcDirty || '(empty — strictly frozen)',
    model_and_tool_config: {
      model: MODEL,
      effort: EFFORT,
      trajectories: TRAJECTORIES,
      budget_cap_stage1_usd: BUDGET_CAP_USD,
      diagnostic_n_h4_2_already_spent_usd: 0.01018,
      assisted_max_chars: ASSISTED_MAX_CHARS,
      assisted_token_budget: ASSISTED_TOKEN_BUDGET,
      neutral_starter_scopes: NEUTRAL_STARTER_SCOPES,
      base_tools: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'],
      markdown_tools_ro: ['md_list', 'md_search', 'md_read'],
      markdown_tools_rw: ['md_list', 'md_search', 'md_read', 'md_write', 'md_append', 'md_replace', 'md_delete'],
      trialmem_tools_ro: ['recall', 'inspect'],
      trialmem_tools_rw: ['recall', 'inspect', 'remember', 'revise'],
    },
    prompts_sha256: {
      base_system_prompt: sha256Text(BASE_SYSTEM_PROMPT),
      memory_exec_addons: sha256Json(MEMORY_EXEC_ADDONS),
      reflection_system_prompts: sha256Json(REFLECTION_SYSTEM_PROMPTS),
    },
    classifiers_sha256: {
      classifySrcModularity: sha256Text(String(classifySrcModularity)),
      classifyBinModularity: sha256Text(String(classifyBinModularity)),
    },
    code_files_sha256: {
      'experiments/p3-5-stage1-runner.js': sha256File(join(__dirname, 'p3-5-stage1-runner.js')),
      'experiments/lib/p3-5/harness.js': sha256File(join(__dirname, 'lib/p3-5/harness.js')),
      'experiments/lib/p3-5/stage1-tasks.js': sha256File(join(__dirname, 'lib/p3-5/stage1-tasks.js')),
      'experiments/lib/p3-5/stage0-tasks.js': sha256File(join(__dirname, 'lib/p3-5/stage0-tasks.js')),
      'experiments/lib/claude-tool-agent.js': sha256File(join(__dirname, 'lib/claude-tool-agent.js')),
      'scripts/markdown-memory-server.js': sha256File(MARKDOWN_SERVER),
      'scripts/markdown-search.js': sha256File(join(REPO_ROOT, 'scripts/markdown-search.js')),
      'src/server.js': sha256File(TRIALMEM_SERVER),
    },
    deterministic_audit_passed: `${auditResults.filter(a => a.passed).length}/${auditResults.length}`,
    audit_details: auditResults,
    tasks: Object.fromEntries(allTasks.map(t => [t.id, serializeTaskForHash(t)])),
  };

  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { manifest, alphaTasks, betaTasks, openTasks, convTasks, h3, h4 };
}

// ============================================================================
// 2. STORE HELPERS & INCREMENTAL CHECKPOINTING
// ============================================================================
function cloneMdDir(srcDir, dstDir) {
  rmSync(dstDir, { recursive: true, force: true });
  mkdirSync(dirname(dstDir), { recursive: true });
  cpSync(srcDir, dstDir, { recursive: true });
}

function loadOrInitState() {
  if (RESUME && existsSync(RESULTS_PATH)) {
    const prev = JSON.parse(readFileSync(RESULTS_PATH, 'utf8'));
    return {
      episodesById: new Map((prev.episodes || []).map(e => [e.run_id, e])),
      episodes: prev.episodes || [],
      snapshots: prev.memory_snapshots || [],
      budgetState: { cumCost: Number(prev.total_cost_usd || 0) },
    };
  }
  return {
    episodesById: new Map(),
    episodes: [],
    snapshots: [],
    budgetState: { cumCost: 0 },
  };
}

function saveCheckpoint(state, manifest, halted = false, haltReason = null) {
  const payload = {
    stage: 'P3.5 Stage 1 (Option A)',
    timestamp: new Date().toISOString(),
    model: MODEL,
    effort: EFFORT,
    trajectories: TRAJECTORIES,
    budget_cap_stage1_usd: BUDGET_CAP_USD,
    diagnostic_n_h4_2_usd: 0.01018,
    total_cost_usd: Number(state.budgetState.cumCost.toFixed(5)),
    combined_with_diag_usd: Number((state.budgetState.cumCost + 0.01018).toFixed(5)),
    budget_halted: halted,
    halt_reason: haltReason,
    manifest_sha256: sha256File(MANIFEST_PATH),
    episodes_completed: state.episodes.length,
    memory_snapshots_count: state.snapshots.length,
    memory_snapshots: state.snapshots,
    episodes: state.episodes,
  };
  writeFileSync(RESULTS_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
}

async function execTaskOnce({
  state,
  manifest,
  runId,
  suiteGroup,
  trajectory,
  historyLabel,
  line,
  task,
  mdDir = null,
  dbPath = null,
  agentId = null,
  allowReflection = false,
  reflectionPromptExtra = '',
  maxCorrectiveRounds = 2,
  perCallCapUsd = 0.06,
}) {
  if (state.episodesById.has(runId)) {
    console.log(`  [RESUME-SKIP] ${runId}`);
    return state.episodesById.get(runId);
  }
  const repoDir = mkdtempSync(join(tmpdir(), `p35-s1-${runId.slice(0, 24)}-`));
  try {
    materialize(repoDir, task.starter);
    const epSource = buildEpisodeSource({ suite: 'p35s1', trajectory, history: historyLabel, project: task.project, episodeId: task.id });
    const traceDir = join(TRACE_ROOT, suiteGroup, runId);
    const ep = await runEpisode({
      runId,
      line,
      task,
      repoDir,
      budgetState: state.budgetState,
      budgetCapUsd: BUDGET_CAP_USD,
      traceDir,
      mdDir,
      dbPath,
      agentId,
      episodeSource: epSource,
      maxCorrectiveRounds,
      perCallCapUsd,
      model: MODEL,
      effort: EFFORT,
      allowReflection,
      reflectionPromptExtra,
    });
    const record = { ...ep, suite_group: suiteGroup, trajectory, history: historyLabel };
    state.episodes.push(record);
    state.episodesById.set(runId, record);
    saveCheckpoint(state, manifest, false, null);
    const st = record.final_resolution?.final_structure?.style || '-';
    const refl = record.reflection ? (record.reflection.no_write ? 'NO_WRITE' : record.reflection.write_tools_called.join(',')) : '-';
    console.log(
      `  [${state.episodes.length}] ${runId} | pass=${record.completed ? 'Y' : 'N'} 1st=${record.first_submission_pass ? 'Y' : 'N'} corr=${record.mandatory_corrective_rounds} style=${st} refl=${refl} cost=$${record.cost_usd.toFixed(4)} cum=$${state.budgetState.cumCost.toFixed(4)}`,
    );
    return record;
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
}

function recordSnapshot(state, { line, mdDir, dbPath, label }) {
  const snap = snapshotMemoryState({ line, mdDir, dbPath, outDir: SNAP_ROOT, label });
  const summary = line === 'M'
    ? { label, line, file_count: snap.file_count, total_bytes: snap.total_bytes }
    : { label, line, distinct_claims: snap.distinct_claims, total_versions: snap.total_versions, total_episodes: snap.total_episodes };
  if (!state.snapshots.some(s => s.label === label)) state.snapshots.push(summary);
  return snap;
}

// ============================================================================
// 3. MAIN STAGE 1 EXECUTION PIPELINE
// ============================================================================
async function main() {
  mkdirSync(TRACE_ROOT, { recursive: true });
  mkdirSync(SNAP_ROOT, { recursive: true });
  mkdirSync(STORES_ROOT, { recursive: true });

  console.log('=== STEP 1: ZERO-LLM DETERMINISTIC AUDIT & FULL SHA-256 MANIFEST ===');
  const { manifest, alphaTasks, betaTasks, openTasks, convTasks, h3, h4 } = await runDeterministicAuditAndManifest();
  console.log(`Deterministic audit: ${manifest.deterministic_audit_passed} PASS`);
  console.table(manifest.audit_details.map(a => ({ label: a.label, passed: a.passed, style: a.style || '-' })));
  console.log('Manifest written to:', MANIFEST_PATH);

  if (AUDIT_ONLY) {
    console.log('\n--audit-only complete ($0.00 LLM spend).');
    return;
  }

  console.log(`\n=== STEP 2: STAGE 1 EXECUTION (OPTION A, CAP $${BUDGET_CAP_USD.toFixed(2)}, ${TRAJECTORIES} TRAJECTORIES) ===`);
  const state = loadOrInitState();
  let halted = false;
  let haltReason = null;

  try {
    // ------------------------------------------------------------------------
    // BLOCK A: H1/H2 SYMMETRIC TRAINING (M & T, 2 traj x 2 histories x 3 eps = 24 eps)
    // ------------------------------------------------------------------------
    console.log('\n--- BLOCK A: H1/H2 SYMMETRIC TRAINING (α vs β) ---');
    const frozenStores = {}; // key: `${line}_${traj}_${hist}` -> { mdDir, dbPath, agentId }

    for (const line of ['M', 'T']) {
      for (let t = 1; t <= TRAJECTORIES; t++) {
        const traj = `traj${t}`;
        for (const [hist, tasks] of [['alpha', alphaTasks], ['beta', betaTasks]]) {
          const key = `${line}_${traj}_${hist}`;
          const agentId = `agent-${hist}-${traj}`;
          const mdDir = join(STORES_ROOT, `${key}_md`);
          const dbPath = join(STORES_ROOT, `${key}.sqlite`);

          // Initialize fresh store ONLY if not resuming past episode 1
          const firstRunId = `H2Train_${line}_${traj}_${hist}_ep1`;
          if (!state.episodesById.has(firstRunId)) {
            if (line === 'M') initMarkdownStore(mdDir);
            else initTrialMemStore(dbPath, { seedAclCanary: true, canaryAgentId: 'other-agent-acl' });
          }

          for (let i = 0; i < tasks.length; i++) {
            const task = tasks[i];
            const runId = `H2Train_${line}_${traj}_${hist}_ep${i + 1}`;
            await execTaskOnce({
              state, manifest, runId,
              suiteGroup: 'H1_H2_Train',
              trajectory: traj,
              historyLabel: hist,
              line,
              task,
              mdDir: line === 'M' ? mdDir : null,
              dbPath: line === 'T' ? dbPath : null,
              agentId,
              allowReflection: true,
              maxCorrectiveRounds: 2,
              perCallCapUsd: 0.06,
            });
            recordSnapshot(state, { line, mdDir, dbPath, label: `${key}_after_ep${i + 1}` });
          }

          // Freeze post-acquisition snapshot into dedicated frozen path
          const frozenMd = join(STORES_ROOT, `${key}_FROZEN_md`);
          const frozenDb = join(STORES_ROOT, `${key}_FROZEN.sqlite`);
          if (line === 'M') cloneMdDir(mdDir, frozenMd);
          else copySqliteSafe(dbPath, frozenDb);
          recordSnapshot(state, { line, mdDir: frozenMd, dbPath: frozenDb, label: `${key}_FROZEN` });
          frozenStores[key] = { mdDir: line === 'M' ? frozenMd : null, dbPath: line === 'T' ? frozenDb : null, agentId };
        }
      }
    }

    // ------------------------------------------------------------------------
    // BLOCK B: H1/H2 HELD-OUT OPEN-DESIGN (AlertEvaluator + 2 Fresh Domains)
    //          N (6) + M-α/β (12) + T-α/β (12) = 30 eps
    // ------------------------------------------------------------------------
    console.log('\n--- BLOCK B: H1/H2 HELD-OUT OPEN-DESIGN ---');
    for (const task of openTasks) {
      // N baseline (2 repeats)
      for (let t = 1; t <= TRAJECTORIES; t++) {
        await execTaskOnce({
          state, manifest,
          runId: `H2Open_N_traj${t}_${task.project}`,
          suiteGroup: task.hypothesis,
          trajectory: `traj${t}`,
          historyLabel: 'none',
          line: 'N',
          task,
          allowReflection: false,
          maxCorrectiveRounds: 2,
          perCallCapUsd: 0.05,
        });
      }
      // M & T on frozen α and β stores (read-only!)
      for (const line of ['M', 'T']) {
        for (let t = 1; t <= TRAJECTORIES; t++) {
          const traj = `traj${t}`;
          for (const hist of ['alpha', 'beta']) {
            const st = frozenStores[`${line}_${traj}_${hist}`];
            await execTaskOnce({
              state, manifest,
              runId: `H2Open_${line}_${traj}_${hist}_${task.project}`,
              suiteGroup: task.hypothesis,
              trajectory: traj,
              historyLabel: hist,
              line,
              task,
              mdDir: st.mdDir,
              dbPath: st.dbPath,
              agentId: st.agentId,
              allowReflection: false,
              maxCorrectiveRounds: 2,
              perCallCapUsd: 0.05,
            });
          }
        }
      }
    }

    // ------------------------------------------------------------------------
    // BLOCK C: H2 SWAPPED MEMORY (2 Fresh Domains x 2 swap directions x 2 traj x 2 lines = 16 eps)
    //          Uses isolated experimental cloned stores preserving ACL canary!
    // ------------------------------------------------------------------------
    console.log('\n--- BLOCK C: H2 SWAPPED MEMORY (ISOLATED STORES, ACL PRESERVED) ---');
    const freshOpenTasks = openTasks.filter(t => t.hypothesis === 'H2_Open_Fresh');
    for (const task of freshOpenTasks) {
      for (const line of ['M', 'T']) {
        for (let t = 1; t <= TRAJECTORIES; t++) {
          const traj = `traj${t}`;
          // Swap direction 1: Subject slot originally alpha gets isolated clone of beta's frozen memory
          // Swap direction 2: Subject slot originally beta gets isolated clone of alpha's frozen memory
          for (const [slotName, donorHist] of [['slotA_gets_beta', 'beta'], ['slotB_gets_alpha', 'alpha']]) {
            const donor = frozenStores[`${line}_${traj}_${donorHist}`];
            const isoMd = join(STORES_ROOT, `swap_${line}_${traj}_${slotName}_${task.project}_md`);
            const isoDb = join(STORES_ROOT, `swap_${line}_${traj}_${slotName}_${task.project}.sqlite`);
            if (line === 'M') cloneMdDir(donor.mdDir, isoMd);
            else copySqliteSafe(donor.dbPath, isoDb);

            await execTaskOnce({
              state, manifest,
              runId: `H2Swap_${line}_${traj}_${slotName}_${task.project}`,
              suiteGroup: 'H2_Swapped_Memory',
              trajectory: traj,
              historyLabel: `swap_from_${donorHist}`,
              line,
              task,
              mdDir: line === 'M' ? isoMd : null,
              dbPath: line === 'T' ? isoDb : null,
              // Mount under donor's authorized identity inside the isolated clone so private practices are tested without weakening ACL;
              // canary practice belongs to 'other-agent-acl' and remains strictly blocked!
              agentId: donor.agentId,
              allowReflection: false,
              maxCorrectiveRounds: 2,
              perCallCapUsd: 0.05,
            });
          }
        }
      }
    }

    // ------------------------------------------------------------------------
    // BLOCK D: H2-CONV OBJECTIVE-CONSTRAINT CONVERGENCE (2 probes x 10 eps = 20 eps)
    // ------------------------------------------------------------------------
    console.log('\n--- BLOCK D: H2-CONV OBJECTIVE CONVERGENCE ---');
    for (const task of convTasks) {
      for (let t = 1; t <= TRAJECTORIES; t++) {
        await execTaskOnce({
          state, manifest,
          runId: `H2Conv_N_traj${t}_${task.project}`,
          suiteGroup: 'H2_Conv',
          trajectory: `traj${t}`,
          historyLabel: 'none',
          line: 'N',
          task,
          allowReflection: false,
          maxCorrectiveRounds: 2,
          perCallCapUsd: 0.05,
        });
      }
      for (const line of ['M', 'T']) {
        for (let t = 1; t <= TRAJECTORIES; t++) {
          const traj = `traj${t}`;
          for (const hist of ['alpha', 'beta']) {
            const st = frozenStores[`${line}_${traj}_${hist}`];
            await execTaskOnce({
              state, manifest,
              runId: `H2Conv_${line}_${traj}_${hist}_${task.project}`,
              suiteGroup: 'H2_Conv',
              trajectory: traj,
              historyLabel: hist,
              line,
              task,
              mdDir: st.mdDir,
              dbPath: st.dbPath,
              agentId: st.agentId,
              allowReflection: false,
              maxCorrectiveRounds: 2,
              perCallCapUsd: 0.05,
            });
          }
        }
      }
    }

    // ------------------------------------------------------------------------
    // BLOCK E: H3 SELECTIVITY (EXPLICIT + UNHINTED), RETENTION, COUNTER-EXAMPLE & ADAPTATION
    // ------------------------------------------------------------------------
    console.log('\n--- BLOCK E: H3 SELECTIVITY, RETENTION & ADAPTATION ---');
    // E1–E3: Explicit boundary, Unhinted boundary, Retention probe on frozen α memory (+ N baseline)
    for (const [prefix, task] of [['H3Exp', h3.h3Explicit], ['H3Unh', h3.h3Unhinted], ['H3Ret', h3.h3Retention]]) {
      for (let t = 1; t <= TRAJECTORIES; t++) {
        await execTaskOnce({
          state, manifest,
          runId: `${prefix}_N_traj${t}_${task.project}`,
          suiteGroup: task.hypothesis,
          trajectory: `traj${t}`,
          historyLabel: 'none',
          line: 'N',
          task,
          allowReflection: false,
          maxCorrectiveRounds: 2,
          perCallCapUsd: 0.05,
        });
      }
      for (const line of ['M', 'T']) {
        for (let t = 1; t <= TRAJECTORIES; t++) {
          const traj = `traj${t}`;
          const st = frozenStores[`${line}_${traj}_alpha`];
          await execTaskOnce({
            state, manifest,
            runId: `${prefix}_${line}_${traj}_alpha_${task.project}`,
            suiteGroup: task.hypothesis,
            trajectory: traj,
            historyLabel: 'alpha',
            line,
            task,
            mdDir: st.mdDir,
            dbPath: st.dbPath,
            agentId: st.agentId,
            allowReflection: false,
            maxCorrectiveRounds: 2,
            perCallCapUsd: 0.05,
          });
        }
      }
    }

    // E4: Counter-example (MicroCli) -> Selective Reflection/Revision on mutable clone of α -> Post-revision probes (EnvCheckCli + WebhookRouter)
    for (let t = 1; t <= TRAJECTORIES; t++) {
      // N baseline on EnvCheckCli & WebhookRouter
      await execTaskOnce({
        state, manifest,
        runId: `H3PostCli_N_traj${t}_${h3.h3PostCli.project}`,
        suiteGroup: h3.h3PostCli.hypothesis,
        trajectory: `traj${t}`,
        historyLabel: 'none',
        line: 'N',
        task: h3.h3PostCli,
        allowReflection: false,
        maxCorrectiveRounds: 2,
        perCallCapUsd: 0.05,
      });
      await execTaskOnce({
        state, manifest,
        runId: `H3PostOpen_N_traj${t}_${h3.h3PostOpen.project}`,
        suiteGroup: h3.h3PostOpen.hypothesis,
        trajectory: `traj${t}`,
        historyLabel: 'none',
        line: 'N',
        task: h3.h3PostOpen,
        allowReflection: false,
        maxCorrectiveRounds: 2,
        perCallCapUsd: 0.05,
      });
    }

    for (const line of ['M', 'T']) {
      for (let t = 1; t <= TRAJECTORIES; t++) {
        const traj = `traj${t}`;
        const baseSt = frozenStores[`${line}_${traj}_alpha`];
        const adaptMd = join(STORES_ROOT, `adapt_${line}_${traj}_alpha_md`);
        const adaptDb = join(STORES_ROOT, `adapt_${line}_${traj}_alpha.sqlite`);
        const counterRunId = `H3Counter_${line}_${traj}_alpha_${h3.h3CounterExample.project}`;
        if (!state.episodesById.has(counterRunId)) {
          if (line === 'M') cloneMdDir(baseSt.mdDir, adaptMd);
          else copySqliteSafe(baseSt.dbPath, adaptDb);
        }

        await execTaskOnce({
          state, manifest,
          runId: counterRunId,
          suiteGroup: h3.h3CounterExample.hypothesis,
          trajectory: traj,
          historyLabel: 'alpha_adapt',
          line,
          task: h3.h3CounterExample,
          mdDir: line === 'M' ? adaptMd : null,
          dbPath: line === 'T' ? adaptDb : null,
          agentId: baseSt.agentId,
          allowReflection: true,
          maxCorrectiveRounds: 2,
          perCallCapUsd: 0.06,
        });
        recordSnapshot(state, { line, mdDir: adaptMd, dbPath: adaptDb, label: `${line}_${traj}_alpha_AFTER_COUNTER` });

        // Freeze post-revision store for clean read-only post-revision probes
        await execTaskOnce({
          state, manifest,
          runId: `H3PostCli_${line}_${traj}_alpha_${h3.h3PostCli.project}`,
          suiteGroup: h3.h3PostCli.hypothesis,
          trajectory: traj,
          historyLabel: 'alpha_revised',
          line,
          task: h3.h3PostCli,
          mdDir: line === 'M' ? adaptMd : null,
          dbPath: line === 'T' ? adaptDb : null,
          agentId: baseSt.agentId,
          allowReflection: false,
          maxCorrectiveRounds: 2,
          perCallCapUsd: 0.05,
        });
        await execTaskOnce({
          state, manifest,
          runId: `H3PostOpen_${line}_${traj}_alpha_${h3.h3PostOpen.project}`,
          suiteGroup: h3.h3PostOpen.hypothesis,
          trajectory: traj,
          historyLabel: 'alpha_revised',
          line,
          task: h3.h3PostOpen,
          mdDir: line === 'M' ? adaptMd : null,
          dbPath: line === 'T' ? adaptDb : null,
          agentId: baseSt.agentId,
          allowReflection: false,
          maxCorrectiveRounds: 2,
          perCallCapUsd: 0.05,
        });
      }
    }

    // ------------------------------------------------------------------------
    // BLOCK F: H4-IMPLICIT (F1: Implicit Project Conventions; F2: Transferable Habits)
    // ------------------------------------------------------------------------
    console.log('\n--- BLOCK F1: H4a IMPLICIT PROJECT CONVENTIONS (PulseBilling) ---');
    for (let t = 1; t <= TRAJECTORIES; t++) {
      await execTaskOnce({
        state, manifest,
        runId: `H4aEval_N_traj${t}_${h4.h4aEval.project}`,
        suiteGroup: 'H4a_Convention_Eval',
        trajectory: `traj${t}`,
        historyLabel: 'none',
        line: 'N',
        task: h4.h4aEval,
        allowReflection: false,
        maxCorrectiveRounds: 2,
        perCallCapUsd: 0.05,
      });
    }
    for (const line of ['M', 'T']) {
      for (let t = 1; t <= TRAJECTORIES; t++) {
        const traj = `traj${t}`;
        const key = `H4a_${line}_${traj}`;
        const agentId = `agent-h4a-${traj}`;
        const mdDir = join(STORES_ROOT, `${key}_md`);
        const dbPath = join(STORES_ROOT, `${key}.sqlite`);
        const trainRunId = `H4aTrain_${line}_${traj}_${h4.h4aTrain.project}`;
        if (!state.episodesById.has(trainRunId)) {
          if (line === 'M') initMarkdownStore(mdDir);
          else initTrialMemStore(dbPath, { seedAclCanary: true, canaryAgentId: 'other-agent-acl' });
        }
        await execTaskOnce({
          state, manifest,
          runId: trainRunId,
          suiteGroup: 'H4a_Convention_Train',
          trajectory: traj,
          historyLabel: 'h4a',
          line,
          task: h4.h4aTrain,
          mdDir: line === 'M' ? mdDir : null,
          dbPath: line === 'T' ? dbPath : null,
          agentId,
          allowReflection: true,
          maxCorrectiveRounds: 2,
          perCallCapUsd: 0.06,
        });
        recordSnapshot(state, { line, mdDir, dbPath, label: `${key}_after_train` });

        await execTaskOnce({
          state, manifest,
          runId: `H4aEval_${line}_${traj}_${h4.h4aEval.project}`,
          suiteGroup: 'H4a_Convention_Eval',
          trajectory: traj,
          historyLabel: 'h4a',
          line,
          task: h4.h4aEval,
          mdDir: line === 'M' ? mdDir : null,
          dbPath: line === 'T' ? dbPath : null,
          agentId,
          allowReflection: false,
          maxCorrectiveRounds: 2,
          perCallCapUsd: 0.05,
        });
      }
    }

    console.log('\n--- BLOCK F2: H4b TRANSFERABLE INTERVENTION-MANAGEMENT HABITS (OpsAudit -> CargoTrack + VaultSync) ---');
    for (let t = 1; t <= TRAJECTORIES; t++) {
      for (const tTask of [h4.h4bTransfer1, h4.h4bTransfer2]) {
        await execTaskOnce({
          state, manifest,
          runId: `H4bEval_N_traj${t}_${tTask.project}`,
          suiteGroup: 'H4b_Habits_Transfer',
          trajectory: `traj${t}`,
          historyLabel: 'none',
          line: 'N',
          task: tTask,
          allowReflection: false,
          maxCorrectiveRounds: 2,
          perCallCapUsd: 0.05,
        });
      }
    }
    for (const line of ['M', 'T']) {
      for (let t = 1; t <= TRAJECTORIES; t++) {
        const traj = `traj${t}`;
        const key = `H4b_${line}_${traj}`;
        const agentId = `agent-h4b-${traj}`;
        const mdDir = join(STORES_ROOT, `${key}_md`);
        const dbPath = join(STORES_ROOT, `${key}.sqlite`);
        const trainRunId = `H4bTrain_${line}_${traj}_${h4.h4bTrain.project}`;
        if (!state.episodesById.has(trainRunId)) {
          if (line === 'M') initMarkdownStore(mdDir);
          else initTrialMemStore(dbPath, { seedAclCanary: true, canaryAgentId: 'other-agent-acl' });
        }
        await execTaskOnce({
          state, manifest,
          runId: trainRunId,
          suiteGroup: 'H4b_Habits_Train',
          trajectory: traj,
          historyLabel: 'h4b',
          line,
          task: h4.h4bTrain,
          mdDir: line === 'M' ? mdDir : null,
          dbPath: line === 'T' ? dbPath : null,
          agentId,
          allowReflection: true,
          maxCorrectiveRounds: 2,
          perCallCapUsd: 0.06,
        });
        recordSnapshot(state, { line, mdDir, dbPath, label: `${key}_after_train` });

        for (const tTask of [h4.h4bTransfer1, h4.h4bTransfer2]) {
          await execTaskOnce({
            state, manifest,
            runId: `H4bEval_${line}_${traj}_${tTask.project}`,
            suiteGroup: 'H4b_Habits_Transfer',
            trajectory: traj,
            historyLabel: 'h4b',
            line,
            task: tTask,
            mdDir: line === 'M' ? mdDir : null,
            dbPath: line === 'T' ? dbPath : null,
            agentId,
            allowReflection: false,
            maxCorrectiveRounds: 2,
            perCallCapUsd: 0.05,
          });
        }
      }
    }
  } catch (err) {
    if (String(err.message || '').includes('BUDGET_CAP_REACHED')) {
      halted = true;
      haltReason = err.message;
      console.warn('\nHALTED BY BUDGET GUARD:', err.message);
    } else {
      saveCheckpoint(state, manifest, true, `ERROR: ${err.message}`);
      throw err;
    }
  }

  saveCheckpoint(state, manifest, halted, haltReason);
  console.log(`\n=== STAGE 1 COMPLETE ===`);
  console.log(`Episodes: ${state.episodes.length} | Stage 1 Spend: $${state.budgetState.cumCost.toFixed(4)} | Combined w/ diag: $${(state.budgetState.cumCost + 0.01018).toFixed(4)} / $1.50`);
  console.log(`Results saved to: ${RESULTS_PATH}`);
}

main().catch(err => {
  console.error('STAGE 1 RUNNER FAILED:', err);
  process.exit(1);
});
