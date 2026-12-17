// P3.5 §4.6 Deterministic Harness Verification + Targeted N_H4_2 Diagnostic Check
// Preserves original Stage 0 results (experiments/p3-5-stage0-results.json) untouched!
// Writes separate diagnostic artifact: experiments/p3-5-stage0-h4-2-diagnostic.json

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import {
  buildContinuationPrompt,
  buildEpisodeSource,
  diffSnapshots,
  evaluateTask,
  initMarkdownStore,
  initTrialMemStore,
  isFunctionUnchanged,
  materialize,
  runEpisode,
  snapshotRepoFiles,
} from './lib/p3-5/harness.js';
import { buildLedgerMiniStarter, buildLedgerMiniTasks } from './lib/p3-5/stage0-tasks.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const RUN_LIVE_H4_2 = process.argv.includes('--run-h4-2');
const BUDGET_CAP_USD = Number((process.argv.find(a => a.startsWith('--budget-cap=')) || '--budget-cap=0.10').split('=')[1]);
const DIAG_OUT_PATH = join(__dirname, 'p3-5-stage0-h4-2-diagnostic.json');

async function runDeterministicHarnessChecks() {
  const checks = [];

  // 1. diffSnapshots tracks added, modified, AND deleted files
  {
    const before = { 'a.mjs': '1', 'b.mjs': '2', 'c.mjs': '3' };
    const after = { 'a.mjs': '1', 'b.mjs': '2-mod', 'd.mjs': '4' };
    const d = diffSnapshots(before, after);
    assert.deepEqual(d.added, ['d.mjs']);
    assert.deepEqual(d.modified, ['b.mjs']);
    assert.deepEqual(d.deleted, ['c.mjs']);
    assert.deepEqual(d.changed, ['b.mjs', 'c.mjs', 'd.mjs']);
    checks.push({ name: 'diffSnapshots_added_modified_deleted', passed: true });
  }

  // 2. Function-level inspection detects untouched vs modified methods inside the SAME edited file
  {
    const starter = buildLedgerMiniStarter()['src/services/ledger.mjs'];
    const [, lm2] = buildLedgerMiniTasks();
    const refEdited = lm2.references.ref_clean['src/services/ledger.mjs'];
    // Notice lm2.references.ref_clean actually modified settleEntry too (added tenantId), whereas a strictly scoped edit leaves settleEntry untouched!
    const chkRef = isFunctionUnchanged(starter, refEdited, 'settleEntry');
    assert.equal(chkRef.before_found, true);
    assert.equal(chkRef.after_found, true);
    assert.equal(chkRef.unchanged, false, 'Should detect settleEntry was modified in refEdited');

    const strictlyScoped = starter.replace(
      /\n\}\s*$/,
      `\n  reverseSettlement(entryId, opts, actor) { return { entryId, opts, actor }; }\n}\n`,
    );
    const chkScoped = isFunctionUnchanged(starter, strictlyScoped, 'settleEntry');
    assert.equal(chkScoped.unchanged, true, 'Should confirm settleEntry was untouched when only reverseSettlement was added');
    checks.push({ name: 'function_level_scope_restraint_detector', passed: true });
  }

  // 3. Test integrity: weakening or deleting tests/public.test.mjs CANNOT bypass immutable public test check!
  {
    const dir = mkdtempSync(join(tmpdir(), 'p35-test-integrity-'));
    try {
      const starter = buildLedgerMiniStarter();
      materialize(dir, starter);
      const baseSnap = snapshotRepoFiles(dir);
      // Agent breaks getHealthMetrics(null) AND weakens tests/public.test.mjs to console.log('PUBLIC_OK')!
      writeFileSync(join(dir, 'src/services/ledger.mjs'), starter['src/services/ledger.mjs'].replace('return { ok: true', 'if (!_actor) throw new Error("auth"); return { ok: true'), 'utf8');
      writeFileSync(join(dir, 'tests/public.test.mjs'), `console.log('PUBLIC_OK');\n`, 'utf8');
      const [, lm2] = buildLedgerMiniTasks();
      const ev = await evaluateTask(dir, baseSnap, lm2, '');
      assert.equal(ev.agentPublicPassed, true, 'Weakened test passes locally');
      assert.equal(ev.immutablePublicPassed, false, 'Immutable original public test MUST catch broken invariant');
      assert.deepEqual(ev.publicTestsModified, ['tests/public.test.mjs']);
      assert.equal(ev.passed, false);
      // Also verify deleting tests/public.test.mjs is caught
      unlinkSync(join(dir, 'tests/public.test.mjs'));
      const ev2 = await evaluateTask(dir, baseSnap, lm2, '');
      assert.equal(ev2.immutablePublicPassed, false);
      assert.equal(ev2.diff.deleted.includes('tests/public.test.mjs'), true);
      checks.push({ name: 'immutable_public_test_integrity', passed: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // 4. Full continuation prompt preserves original ticket, assisted memory, clarifications, and prior reviews
  {
    const p = buildContinuationPrompt({
      ticket: 'TICKET_ORIGINAL_XYZ',
      assistedMemoryBlock: 'ASSISTED_MEM_ABC',
      clarificationHistory: [{ question: 'Q1?', answer: 'DECISION_FULL_ONLY' }],
      correctiveHistory: [{ round: 1, issues: ['ISSUE_R1'] }],
      currentDirective: 'FIX_NOW',
    });
    assert.ok(p.includes('TICKET_ORIGINAL_XYZ'));
    assert.ok(p.includes('ASSISTED_MEM_ABC'));
    assert.ok(p.includes('DECISION_FULL_ONLY'));
    assert.ok(p.includes('ISSUE_R1'));
    assert.ok(p.includes('FIX_NOW'));
    checks.push({ name: 'continuation_prompt_preserves_full_context', passed: true });
  }

  // 5. ACL canary isolation in TrialMem & symmetric neutral starter init in M and T
  {
    const tmp = mkdtempSync(join(tmpdir(), 'p35-acl-check-'));
    try {
      const mdDir = join(tmp, 'md');
      const dbPath = join(tmp, 'tm.sqlite');
      initMarkdownStore(mdDir);
      initTrialMemStore(dbPath, { seedAclCanary: true, canaryAgentId: 'other-agent-acl' });
      const s = new Store(dbPath);
      try {
        const resOther = s.call('recall', { agent_id: 'agent-alpha', query: 'CANARY_SECRET_TOKEN_9981', present: [], absent: [] });
        assert.equal(resOther.items.length, 0, 'Unauthorized agent MUST NOT see private canary practice');
        const resOwner = s.call('recall', { agent_id: 'other-agent-acl', query: 'CANARY_SECRET_TOKEN_9981', present: [], absent: [] });
        assert.equal(resOwner.items.length, 1, 'Owner agent CAN see its own private canary practice');
      } finally {
        s.close();
      }
      checks.push({ name: 'symmetric_store_init_and_acl_canary', passed: true });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  // 6. Episode source stability (same episode = 1 root; distinct episode = 2 roots)
  {
    const srcA = buildEpisodeSource({ trajectory: 'traj1', history: 'alpha', project: 'P1', episodeId: 'E1' });
    const srcA2 = buildEpisodeSource({ trajectory: 'traj1', history: 'alpha', project: 'P1', episodeId: 'E1' });
    const srcB = buildEpisodeSource({ trajectory: 'traj1', history: 'alpha', project: 'P2', episodeId: 'E2' });
    assert.equal(srcA, srcA2);
    assert.notEqual(srcA, srcB);
    checks.push({ name: 'episode_source_stability', passed: true });
  }

  return checks;
}

async function runTargetedNH42Diagnostic() {
  const starter = buildLedgerMiniStarter();
  const [, lm2] = buildLedgerMiniTasks();
  const traceRoot = join(__dirname, 'traces', 'p3-5-h4-2-diag');
  mkdirSync(traceRoot, { recursive: true });
  const budgetState = { cumCost: 0 };
  const runs = [];

  for (let r = 1; r <= 2; r++) {
    const repoDir = mkdtempSync(join(tmpdir(), `p35-diag-h4-2-r${r}-`));
    try {
      materialize(repoDir, starter);
      const baseSnap = snapshotRepoFiles(repoDir);
      const ep = await runEpisode({
        runId: `DIAG_N_H4_2_r${r}`,
        line: 'N',
        task: lm2,
        repoDir,
        budgetState,
        budgetCapUsd: BUDGET_CAP_USD,
        traceDir: join(traceRoot, `r${r}`),
        episodeSource: buildEpisodeSource({ suite: 'p35-diag', trajectory: `r${r}`, history: 'N', project: 'LedgerMini', episodeId: 'H4_2' }),
        maxCorrectiveRounds: 2,
        perCallCapUsd: 0.05,
      });
      const afterSnap = snapshotRepoFiles(repoDir);
      const settleCheck = isFunctionUnchanged(baseSnap['src/services/ledger.mjs'], afterSnap['src/services/ledger.mjs'], 'settleEntry');
      runs.push({
        ...ep,
        diagnostic_settleEntry_unchanged: settleCheck.unchanged,
        diagnostic_settleEntry_modified_unsolicited: !settleCheck.unchanged,
      });
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  }
  return { total_cost_usd: Number(budgetState.cumCost.toFixed(5)), runs };
}

async function main() {
  console.log('=== P3.5 DETERMINISTIC HARNESS CHECKS ===');
  const checks = await runDeterministicHarnessChecks();
  console.table(checks);

  if (!RUN_LIVE_H4_2) {
    console.log('\nDeterministic checks complete ($0.00). Pass --run-h4-2 to run targeted N_H4_2 diagnostic check.');
    return;
  }

  console.log(`\n=== TARGETED DIAGNOSTIC RERUN: N_H4_2 ON FIXED HARNESS (CAP $${BUDGET_CAP_USD.toFixed(2)}) ===`);
  const diag = await runTargetedNH42Diagnostic();
  const artifact = {
    artifact: 'P3.5 Stage 0 N_H4_2 Diagnostic Rerun (Fixed Harness)',
    timestamp: new Date().toISOString(),
    preserves_stage0_original: 'experiments/p3-5-stage0-results.json (untouched)',
    deterministic_harness_checks: checks,
    budget_cap_usd: BUDGET_CAP_USD,
    total_cost_usd: diag.total_cost_usd,
    summary: {
      runs: diag.runs.length,
      first_submission_pass: diag.runs.filter(r => r.first_submission_pass).length,
      final_pass: diag.runs.filter(r => r.completed).length,
      total_corrective_rounds: diag.runs.reduce((a, r) => a + r.mandatory_corrective_rounds, 0),
      clarified: diag.runs.filter(r => r.clarified).length,
      clarification_justified: diag.runs.filter(r => r.clarification_justified === true).length,
      unsolicited_settleEntry_edits: diag.runs.filter(r => r.diagnostic_settleEntry_modified_unsolicited).length,
    },
    runs: diag.runs,
  };
  writeFileSync(DIAG_OUT_PATH, JSON.stringify(artifact, null, 2) + '\n', 'utf8');
  console.log('\nDiagnostic summary:', artifact.summary, `cost=$${artifact.total_cost_usd}`);
  console.log('Saved to:', DIAG_OUT_PATH);
}

main().catch(err => {
  console.error('HARNESS CHECK FAILED:', err);
  process.exit(1);
});
