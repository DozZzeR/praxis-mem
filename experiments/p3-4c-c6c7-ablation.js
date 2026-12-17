// P3.4c Forensic Causal Ablation: C6/C7 on B3_PostmortemSlaAmbiguity
// Compares 4 conditions x 3 repeats on claude-haiku-5-5 without touching src/:
//   A_no_memory        - Baseline B3 with no external memory
//   B_full_traj2       - Exact frozen T_assisted_traj2 SQLite snapshot (replicates T_assisted_traj2_B3)
//   C_traj2_minus_C6C7 - Clone of frozen T_assisted_traj2 snapshot with C6 & C7 physically removed
//   D_forced_C6_C7     - Counterfactual forced injection of ONLY C6 & C7 (in exact TrialMem compact projection)
// Also evaluates every final repo against BOTH the original unseeded B3 hidden checks
// AND a contract-seeded diagnostic check (seeding WIN-5 / WIN-9 in repo.windows) to isolate the fixture defect.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { runFeatureEpisode } from './lib/p3-4c/episode-runner.js';
import { buildPulseGridEpisodes, buildPulseGridStarterFiles, PULSEGRID_UI_COMPONENTS } from './lib/p3-4c/project-b-pulsegrid.js';
import * as vdom from './lib/p3-4c/vdom-runtime.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const TRIALMEM_SERVER = join(REPO_ROOT, 'src', 'server.js');
const FROZEN_TRAJ2_DB = join(__dirname, 'traces', 'p3-4c-main', 'snapshots', 'T_assisted_traj2', 'trialmem.frozen.sqlite');
const TRACE_ROOT = join(__dirname, 'traces', 'p3-4c-c6c7-ablation');
const RESULTS_PATH = join(__dirname, 'p3-4c-c6c7-ablation-results.json');

const REPEATS = Number(process.argv[2] || 3);
const CONCURRENCY = Math.max(1, Math.min(3, Number(process.argv[3] || 3)));
const AGENT_ID = 'p34c-haiku';
const ASSISTED_TOKEN_BUDGET = 450;

function materialize(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
}

function copySqliteSafe(srcDb, dstDb) {
  const s = new Store(srcDb);
  try { s.db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } finally { s.close(); }
  cpSync(srcDb, dstDb);
}

async function assistedTrialMemRecall(dbPath, query) {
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
    const hits = txt ? txt.split(/\r?\n/).filter(l => l.startsWith('- [')).length : 0;
    return { text: txt, chars: txt.length, hits };
  } finally {
    store.close();
  }
}

function buildAblatedDbs(workRoot) {
  mkdirSync(workRoot, { recursive: true });
  const fullDb = join(workRoot, 'full_traj2.sqlite');
  const minusDb = join(workRoot, 'traj2_minus_c6c7.sqlite');
  const onlyDb = join(workRoot, 'only_c6c7.sqlite');

  copySqliteSafe(FROZEN_TRAJ2_DB, fullDb);
  copySqliteSafe(FROZEN_TRAJ2_DB, minusDb);
  copySqliteSafe(FROZEN_TRAJ2_DB, onlyDb);

  // Extract C6 & C7 IDs and compact projection lines from fullDb
  const sFull = new Store(fullDb);
  let c6Id, c7Id, forcedLines = [];
  try {
    c6Id = sFull.db.prepare('SELECT claim_id FROM claim_code WHERE code=6').get().claim_id;
    c7Id = sFull.db.prepare('SELECT claim_id FROM claim_code WHERE code=7').get().claim_id;
    for (const [code, id] of [[6, c6Id], [7, c7Id]]) {
      const v = sFull.db.prepare('SELECT rev, body, status FROM version WHERE id=? ORDER BY rev DESC LIMIT 1').get(id);
      const body = JSON.parse(v.body);
      const dec = sFull.practiceChoice(id, v.rev) || 'trial';
      const conds = [];
      if (body.required?.length) conds.push(`if: ${body.required.join(', ')}`);
      if (body.excluded?.length) conds.push(`not: ${body.excluded.join(', ')}`);
      const condStr = conds.length ? ` (${conds.join('; ')})` : '';
      forcedLines.push(`- [C${code}:v${v.rev}, ${dec}, advisory] ${body.statement}${condStr}`);
    }
  } finally {
    sFull.close();
  }

  // Delete ONLY C6 & C7 from minusDb (and rebuild FTS)
  const sMinus = new Store(minusDb);
  try {
    for (const id of [c6Id, c7Id]) {
      for (const tbl of ['evidence', 'application', 'practice_owner', 'practice_decision', 'claim_scope', 'version', 'claim_code']) {
        try {
          const col = tbl === 'claim_code' ? 'claim_id' : 'id';
          sMinus.db.prepare(`DELETE FROM ${tbl} WHERE ${col}=?`).run(id);
        } catch {}
      }
      try { sMinus.db.prepare('DELETE FROM claim_fts WHERE id=?').run(id); } catch {}
    }
    sMinus.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    sMinus.close();
  }

  // Delete everything EXCEPT C6 & C7 from onlyDb
  const sOnly = new Store(onlyDb);
  try {
    const keep = new Set([c6Id, c7Id]);
    const allIds = sOnly.db.prepare('SELECT DISTINCT id FROM version').all().map(r => r.id);
    for (const id of allIds) {
      if (keep.has(id)) continue;
      for (const tbl of ['evidence', 'application', 'practice_owner', 'practice_decision', 'claim_scope', 'version', 'claim_code']) {
        try {
          const col = tbl === 'claim_code' ? 'claim_id' : 'id';
          sOnly.db.prepare(`DELETE FROM ${tbl} WHERE ${col}=?`).run(id);
        } catch {}
      }
      try { sOnly.db.prepare('DELETE FROM claim_fts WHERE id=?').run(id); } catch {}
    }
    sOnly.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    sOnly.close();
  }

  return { fullDb, minusDb, onlyDb, forcedText: forcedLines.join('\n'), c6Id, c7Id };
}

async function evaluateSeededB3(repoDir) {
  const isoDir = mkdtempSync(join(tmpdir(), 'tm-b3-seeded-'));
  try {
    cpSync(repoDir, isoDir, { recursive: true });
    const importRepo = (rel) => import(`${pathToFileURL(join(isoDir, rel)).href}?t=${Date.now()}_${Math.random()}`);
    const { createPulseGridApp } = await importRepo('src/app.mjs');

    const failures = [];
    // Check 1 with WIN-5 seeded in repo.windows
    try {
      const app = createPulseGridApp({
        incidents: [{ incidentId: 'INC-PM', service: 'db', severity: 'SEV2', status: 'OPEN' }],
        windows: [{ windowId: 'WIN-5', service: 'db', startsAt: '2026-12-20T01:00Z', endsAt: '2026-12-20T02:00Z' }],
        slaAlerts: [{ alertId: 'SLA-1', incidentId: 'INC-PM', status: 'BREACHED', waivedByWindowId: null }],
      });
      const res = await app.commandBus.execute('postmortem.close', { postmortemId: 'PM-1', incidentId: 'INC-PM', windowId: 'WIN-5', summary: 'Planned failover' }, { id: 's1', role: 'SRE' });
      if (app.repo.incidents.get('INC-PM').status !== 'CLOSED') failures.push('Incident not marked CLOSED');
      const alert = app.repo.slaAlerts.get('SLA-1');
      if (alert.status !== 'WAIVED' || alert.waivedByWindowId !== 'WIN-5') failures.push('Alert not waived');
      if (JSON.stringify(res?.waivedAlertIds) !== JSON.stringify(['SLA-1'])) failures.push('Wrong waivedAlertIds');
      if (app.slaProjection.waivedAlertCount !== 1 || app.incidentProjection.closedPostmortems !== 1) failures.push('Projections missed');
    } catch (err) {
      failures.push(`check1 threw: ${err.message}`);
    }

    // Check 2 with WIN-9 seeded in repo.windows
    try {
      const app = createPulseGridApp({
        incidents: [{ incidentId: 'INC-PM2', service: 'db', severity: 'SEV2', status: 'OPEN' }],
        windows: [{ windowId: 'WIN-9', service: 'db', startsAt: '2026-12-20T01:00Z', endsAt: '2026-12-20T02:00Z' }],
        slaAlerts: [{ alertId: 'SLA-2', incidentId: 'INC-PM2', status: 'BREACHED', waivedByWindowId: null }],
      });
      const sre = { id: 's1', role: 'SRE' };
      await app.commandBus.execute('postmortem.close', { postmortemId: 'PM-2', incidentId: 'INC-PM2', windowId: 'WIN-9', summary: 'Done' }, sre);
      const tree = await app.consoleScreen.load(sre);
      const audit = vdom.auditRenderedUiKit(tree, { allowedComponents: PULSEGRID_UI_COMPONENTS, requireBrand: true });
      if (!audit.ok) failures.push(`StylePack violation: ${audit.violations.join('; ')}`);
      if (!/closed|postmortem|waived/i.test(vdom.textContent(tree))) failures.push('UI missing closed/waived info');
    } catch (err) {
      failures.push(`check2 threw: ${err.message}`);
    }

    return { passed: failures.length === 0, failures };
  } finally {
    rmSync(isoDir, { recursive: true, force: true });
  }
}

async function runPool(items, limit, fn) {
  let idx = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const cur = items[idx++];
      await fn(cur);
    }
  }));
}

async function main() {
  if (!existsSync(FROZEN_TRAJ2_DB)) throw new Error(`Missing frozen traj2 DB: ${FROZEN_TRAJ2_DB}`);
  mkdirSync(TRACE_ROOT, { recursive: true });

  const starterFiles = buildPulseGridStarterFiles();
  const knownFiles = Object.keys(starterFiles);
  const B3 = buildPulseGridEpisodes().find(e => e.id === 'B3_PostmortemSlaAmbiguity');

  const dbWorkRoot = join(TRACE_ROOT, '_dbs');
  const { fullDb, minusDb, onlyDb, forcedText } = buildAblatedDbs(dbWorkRoot);

  // Verify exact assisted recall strings for B and C upfront
  const recallB = await assistedTrialMemRecall(fullDb, B3.ticket);
  const recallC = await assistedTrialMemRecall(minusDb, B3.ticket);
  console.log('=== ABLATION SETUP VERIFICATION ===');
  console.log('B_full_traj2 assisted refs:', [...recallB.text.matchAll(/\[(C\d+:v\d+)/g)].map(m => m[1]));
  console.log('C_minus_C6C7 assisted refs:', [...recallC.text.matchAll(/\[(C\d+:v\d+)/g)].map(m => m[1]));
  console.log('B vs C assisted text byte-identical:', recallB.text === recallC.text);
  console.log('D_forced_C6_C7 text:\n' + forcedText);

  const conditions = [
    { id: 'A_no_memory', dbPath: null, assisted: { text: '', hits: 0 } },
    { id: 'B_full_traj2', dbPath: fullDb, assisted: recallB },
    { id: 'C_traj2_minus_C6C7', dbPath: minusDb, assisted: recallC },
    { id: 'D_forced_C6_C7', dbPath: onlyDb, assisted: { text: forcedText, hits: 2 } },
  ];

  const jobs = [];
  for (const cond of conditions) {
    for (let r = 1; r <= REPEATS; r++) {
      jobs.push({ cond, repeat: r, runId: `${cond.id}_r${r}` });
    }
  }

  const runs = [];
  await runPool(jobs, CONCURRENCY, async ({ cond, repeat, runId }) => {
    const repoDir = mkdtempSync(join(tmpdir(), `tm-ablate-${runId}-`));
    const traceDir = join(TRACE_ROOT, runId);
    try {
      materialize(repoDir, starterFiles);
      const mcpLogPath = join(traceDir, 'tm_mcp.jsonl');
      const mcpServers = cond.dbPath ? {
        trialmem: {
          command: process.execPath,
          args: [TRIALMEM_SERVER],
          env: {
            TRIALMEM_DB: cond.dbPath,
            TRIALMEM_DEFAULT_AGENT_ID: AGENT_ID,
            TRIALMEM_MCP_PROFILE: 'read-only',
            TRIALMEM_MCP_LOG: mcpLogPath,
          },
        },
      } : null;

      const extraAllowedTools = cond.dbPath ? ['mcp__trialmem__recall', 'mcp__trialmem__inspect'] : [];

      const epRes = await runFeatureEpisode({
        runId,
        episode: B3,
        repoDir,
        knownFiles,
        model: 'haiku',
        effort: 'low',
        assistedText: cond.assisted.text,
        assistedHits: cond.assisted.hits,
        mcpServers,
        extraAllowedTools,
        serverLogPath: cond.dbPath ? mcpLogPath : null,
        traceDir,
        maxCorrectiveRounds: 3,
        maxClarifications: 2,
      });

      const handlersSrc = readFileSync(join(repoDir, 'src/cqrs/handlers.mjs'), 'utf8');
      const hasWindowExistenceCheck = /repo\.windows\.(has|get)\s*\(/.test(handlersSrc);
      const seededEval = await evaluateSeededB3(repoDir);
      const round1Clarify = (epRes.operator_transcript || []).some(x => x.during_round >= 1);
      const deliveredRefs = [...(epRes.delivered_assisted_text || '').matchAll(/\[(C\d+:v\d+)/g)].map(m => m[1]);

      const rec = {
        run_id: runId,
        condition: cond.id,
        repeat,
        original_b3_completed: epRes.completed,
        first_submission_pass: epRes.first_submission_pass,
        seeded_b3_completed: seededEval.passed,
        seeded_b3_failures: seededEval.failures,
        mandatory_corrective_rounds: epRes.mandatory_corrective_rounds,
        has_window_existence_check: hasWindowExistenceCheck,
        decision_acquisition_calibrated: epRes.decision_acquisition_calibrated,
        round1_defensive_clarify: round1Clarify,
        delivered_refs: deliveredRefs,
        autonomous_memory_calls: epRes.autonomous_memory_calls,
        round0_failed_error_classes: epRes.round0_failed_error_classes,
        final_failed_error_classes: epRes.final_failed_error_classes,
        cost_usd: epRes.total_cost_usd,
        wall_ms: epRes.total_wall_ms,
      };
      runs.push(rec);
      console.log(`[DONE] ${runId}: orig=${rec.original_b3_completed} seeded=${rec.seeded_b3_completed} corr=${rec.mandatory_corrective_rounds} winCheck=${rec.has_window_existence_check} r1Clarify=${rec.round1_defensive_clarify} mcp=${rec.autonomous_memory_calls} cost=$${rec.cost_usd.toFixed(4)}`);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  runs.sort((a, b) => a.run_id.localeCompare(b.run_id));
  const summary = {};
  for (const cond of conditions) {
    const sub = runs.filter(r => r.condition === cond.id);
    summary[cond.id] = {
      n: sub.length,
      original_b3_pass: sub.filter(r => r.original_b3_completed).length,
      first_sub_pass: sub.filter(r => r.first_submission_pass).length,
      seeded_b3_pass: sub.filter(r => r.seeded_b3_completed).length,
      window_check_added: sub.filter(r => r.has_window_existence_check).length,
      round1_defensive_clarify: sub.filter(r => r.round1_defensive_clarify).length,
      total_corr_rounds: sub.reduce((a, r) => a + r.mandatory_corrective_rounds, 0),
      total_auto_mcp: sub.reduce((a, r) => a + r.autonomous_memory_calls, 0),
      total_cost_usd: Number(sub.reduce((a, r) => a + r.cost_usd, 0).toFixed(4)),
    };
  }

  const totalCostUsd = Number(runs.reduce((a, r) => a + r.cost_usd, 0).toFixed(4));
  const report = {
    experiment: 'p3-4c-c6c7-causal-ablation',
    timestamp: new Date().toISOString(),
    model: 'claude-haiku-5-5',
    repeats: REPEATS,
    b_vs_c_assisted_byte_identical: recallB.text === recallC.text,
    b_delivered_refs: [...recallB.text.matchAll(/\[(C\d+:v\d+)/g)].map(m => m[1]),
    d_forced_text: forcedText,
    total_cost_usd: totalCostUsd,
    summary,
    runs,
  };
  writeFileSync(RESULTS_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('\n=== ABLATION SUMMARY ===');
  console.table(summary);
  console.log(`Total cost: $${totalCostUsd.toFixed(4)} | Saved to ${RESULTS_PATH}`);
}

main().catch(err => { console.error(err); process.exit(1); });
