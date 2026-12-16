import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { estimateTokens } from '../src/projection.js';
import { searchMarkdownDir } from '../scripts/markdown-search.js';
import { P33_TASKS, seedTierStores } from './p3-3-corpus.js';

const K = 6;
const MAX_CHARS = 2800;
const TOKEN_BUDGET = 700;
const TIERS = ['S1', 'S2', 'S3'];

function percentile(values, p) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.floor((p / 100) * s.length));
  return Number(s[idx].toFixed(2));
}

function mapMarkdownHitToRecord(hit, records) {
  for (const r of records) {
    if (hit.snippet.includes(r.statement)) return r;
  }
  return null;
}

function isInapplicable(rec, present, absent) {
  if (!rec) return false;
  if (rec.status !== 'supported') return true; // refuted/retired
  const pSet = new Set(present || []);
  const aSet = new Set(absent || []);
  if ((rec.excluded || []).some(t => pSet.has(t))) return true;
  if ((rec.required || []).some(t => aSet.has(t))) return true;
  // Also mark records belonging to a different named project when task specifies a concrete project tag
  const knownProjects = ['kestrel', 'falcon', 'merlin', 'osprey', 'condor', 'harrier', 'sparrow', 'sepa', 'ledger'];
  const taskProj = knownProjects.find(k => pSet.has(k));
  if (taskProj && rec.required?.length) {
    const recHasOtherProj = rec.required.some(t => t !== taskProj && !['prod', 'staging', 'eu', 'us', 'v1', 'v2', 'auth', 'billing', 'storage', 'compliance'].includes(t));
    if (recHasOtherProj) return true;
  }
  return false;
}

const report = {
  recorded_at: new Date().toISOString(),
  k: K,
  max_chars_md: MAX_CHARS,
  token_budget_tm: TOKEN_BUDGET,
  tiers: [],
  privacy_check: null,
  rows: [],
  summary: [],
};

const rootTmp = mkdtempSync(join(tmpdir(), 'trialmem-p33a0-'));

try {
  // 1. Dedicated Cross-Agent Privacy Isolation Check (Amendment §3)
  {
    const privDb = join(rootTmp, 'privacy.sqlite');
    const s = new Store(privDb);
    const sc = s.createScope({ id: 'sc-k', slug: 'kestrel', description: 'Kestrel webhooks' });
    s.call('commit_experience', {
      key: 'priv-other-1',
      agent_id: 'agent-other',
      adopt_practice: true,
      claim: {
        kind: 'practice',
        statement: 'PRIVATE SECRET Kestrel prod webhook signing override token PRIV-9999.',
        required: ['kestrel', 'prod'],
        excluded: ['staging'],
      },
      episode: { source: 'priv', text: 'Private practice for agent-other' },
      evidence: [{ episode: '$new', polarity: 'pro', why: 'Private' }],
      topic_ids: [sc.id],
    });
    const rFlat = new HybridRetriever(s, null, { useScopeRouting: false });
    const rScoped = new HybridRetriever(s, null, { useScopeRouting: true });
    const flatRes = await rFlat.recall({ agent_id: 'agent-test', query: 'Kestrel prod webhook signing override', present: ['kestrel', 'prod'], absent: ['staging'], format: 'compact', limit: 10 });
    const scopedRes = await rScoped.recall({ agent_id: 'agent-test', query: 'Kestrel prod webhook signing override', present: ['kestrel', 'prod'], absent: ['staging'], format: 'compact', limit: 10 });
    const ownRes = await rScoped.recall({ agent_id: 'agent-other', query: 'Kestrel prod webhook signing override', present: ['kestrel', 'prod'], absent: ['staging'], format: 'compact', limit: 10 });
    s.close();
    report.privacy_check = {
      flat_leaks_to_other_agent: flatRes.text.includes('PRIV-9999') ? 1 : 0,
      scoped_leaks_to_other_agent: scopedRes.text.includes('PRIV-9999') ? 1 : 0,
      owner_can_retrieve_own_practice: ownRes.text.includes('PRIV-9999'),
      passed: !flatRes.text.includes('PRIV-9999') && !scopedRes.text.includes('PRIV-9999') && ownRes.text.includes('PRIV-9999'),
    };
  }

  // 2. Nested S1 -> S2 -> S3 Retrieval-Only Benchmark
  for (const tier of TIERS) {
    const dbPath = join(rootTmp, `${tier}.sqlite`);
    const mdDir = join(rootTmp, `md-${tier}`);
    const seeded = seedTierStores(tier, dbPath, mdDir);
    report.tiers.push({
      tier,
      record_count: seeded.record_count,
      active_count: seeded.active_count,
      refuted_count: seeded.refuted_count,
      scope_count: seeded.scope_count,
      md_file_count: seeded.md_file_count,
      tm_setup_ms: seeded.tm_setup_ms,
      tm_bytes: seeded.tm_bytes,
      md_setup_ms: seeded.md_setup_ms,
      md_bytes: seeded.md_bytes,
    });

    const store = new Store(dbPath);
    const flatRetriever = new HybridRetriever(store, null, { useScopeRouting: false, useDirectGlobalFallback: true });
    const scopedRetriever = new HybridRetriever(store, null, { useScopeRouting: true, useDirectGlobalFallback: true });
    const scopedNoFallback = new HybridRetriever(store, null, { useScopeRouting: true, useDirectGlobalFallback: false });

    const systems = ['markdown_search', 'trialmem_flat', 'trialmem_scoped_lite'];
    const perTaskFound = {};

    for (const task of P33_TASKS) {
      perTaskFound[task.id] = {};
      const goldSet = new Set(task.gold_ids);
      const wrongVerSet = new Set(task.wrong_version_ids);

      for (const sys of systems) {
        const t0 = performance.now();
        let retrievedRecords = [];
        let outputChars = 0;
        let outputTokEst = 0;
        let usedGlobalFallback = false;

        let latencyMs = 0;
        if (sys === 'markdown_search') {
          // Give Markdown search the exact same query + present context tags available to TrialMem!
          const mdQuery = [task.query, ...(task.present || [])].join(' ').trim();
          const res = searchMarkdownDir(mdDir, { query: mdQuery, limit: K, maxChars: MAX_CHARS });
          latencyMs = Number((performance.now() - t0).toFixed(2));
          retrievedRecords = res.hits.map(h => mapMarkdownHitToRecord(h, seeded.records)).filter(Boolean);
          outputChars = res.text.length;
          outputTokEst = estimateTokens(res.text);
        } else {
          const ret = sys === 'trialmem_flat' ? flatRetriever : scopedRetriever;
          const res = await ret.recall({
            agent_id: 'agent-test',
            query: task.query,
            present: task.present,
            absent: task.absent,
            format: 'compact',
            token_budget: TOKEN_BUDGET,
            limit: K,
          });
          latencyMs = Number((performance.now() - t0).toFixed(2));
          outputChars = (res.text || '').length;
          outputTokEst = estimateTokens(res.text || '');
          // Parse exact post-projection short refs [C12:v2, ...] from compact text (also catches projection_loss!)
          const refs = [...(res.text || '').matchAll(/\[(C\d+):v\d+/g)].map(m => m[1]);
          retrievedRecords = refs
            .map(ref => {
              try { return seeded.claimIdToRecord.get(store.resolveClaimId(ref)); } catch { return null; }
            })
            .filter(Boolean);
          // Measure exact causal necessity of direct global fallback: gold found with fallback but missed without!
          if (sys === 'trialmem_scoped_lite' && task.gold_ids.length > 0) {
            const noFb = await scopedNoFallback.recall({
              agent_id: 'agent-test',
              query: task.query,
              present: task.present,
              absent: task.absent,
              format: 'compact',
              token_budget: TOKEN_BUDGET,
              limit: K,
            });
            const noFbIds = new Set(
              [...(noFb.text || '').matchAll(/\[(C\d+):v\d+/g)]
                .map(m => { try { return seeded.claimIdToRecord.get(store.resolveClaimId(m[1]))?.id; } catch { return null; } })
                .filter(Boolean),
            );
            const withFbGold = retrievedRecords.filter(r => goldSet.has(r.id)).length;
            const noFbGold = [...noFbIds].filter(id => goldSet.has(id)).length;
            if (withFbGold > noFbGold) usedGlobalFallback = true;
          }
        }

        const retrievedIds = retrievedRecords.map(r => r.id);
        perTaskFound[task.id][sys] = new Set(retrievedIds);
        const hitsGold = retrievedIds.filter(id => goldSet.has(id));
        const recall = task.gold_ids.length ? Number((hitsGold.length / task.gold_ids.length).toFixed(3)) : null;
        const precision = retrievedIds.length ? Number((hitsGold.length / retrievedIds.length).toFixed(3)) : (task.gold_ids.length ? 0 : 1);
        const fullSet = task.gold_ids.length ? hitsGold.length === task.gold_ids.length : true;
        const wrongVerHits = retrievedIds.filter(id => wrongVerSet.has(id)).length;
        const refutedHits = retrievedRecords.filter(r => r.status !== 'supported').length;
        const inapplicableHits = retrievedRecords.filter(r => !goldSet.has(r.id) && isInapplicable(r, task.present, task.absent)).length;

        report.rows.push({
          tier,
          system: sys,
          task_id: task.id,
          category: task.category,
          needs_memory: task.needs_memory,
          gold_count: task.gold_ids.length,
          retrieved_count: retrievedIds.length,
          gold_hits: hitsGold.length,
          recall,
          precision,
          full_set: fullSet,
          wrong_version_hits: wrongVerHits,
          refuted_hits: refutedHits,
          inapplicable_hits: inapplicableHits,
          output_chars: outputChars,
          output_tok_est: outputTokEst,
          latency_ms: latencyMs,
          used_global_fallback: usedGlobalFallback,
          retrieved_ids: retrievedIds,
        });
      }
    }

    // Detect any scope-hiding regressions (gold found by Flat but missed by Scoped Lite)
    const scopeHidingCases = [];
    for (const task of P33_TASKS) {
      if (!task.gold_ids.length) continue;
      for (const gid of task.gold_ids) {
        if (perTaskFound[task.id].trialmem_flat.has(gid) && !perTaskFound[task.id].trialmem_scoped_lite.has(gid)) {
          scopeHidingCases.push({ task_id: task.id, hidden_record: gid });
        }
      }
    }

    // Aggregate tier summaries per system
    for (const sys of systems) {
      const sRows = report.rows.filter(r => r.tier === tier && r.system === sys);
      const memRows = sRows.filter(r => r.needs_memory);
      const avgRecall = Number((memRows.reduce((a, r) => a + (r.recall ?? 0), 0) / memRows.length).toFixed(3));
      const avgPrec = Number((memRows.reduce((a, r) => a + r.precision, 0) / memRows.length).toFixed(3));
      const fullSetRate = Number((memRows.filter(r => r.full_set).length / memRows.length).toFixed(3));
      const lats = sRows.map(r => r.latency_ms);
      report.summary.push({
        tier,
        records: seeded.record_count,
        system: sys,
        recall_at_6: avgRecall,
        precision_at_6: avgPrec,
        full_set_tasks: `${memRows.filter(r => r.full_set).length}/${memRows.length}`,
        full_set_rate: fullSetRate,
        wrong_version_leaks: memRows.reduce((a, r) => a + r.wrong_version_hits, 0),
        refuted_leaks: memRows.reduce((a, r) => a + r.refuted_hits, 0),
        inapplicable_leaks: memRows.reduce((a, r) => a + r.inapplicable_hits, 0),
        avg_output_chars: Math.round(sRows.reduce((a, r) => a + r.output_chars, 0) / sRows.length),
        avg_output_tok_est: Math.round(sRows.reduce((a, r) => a + r.output_tok_est, 0) / sRows.length),
        p50_ms: percentile(lats, 50),
        p95_ms: percentile(lats, 95),
        global_fallback_tasks: sys === 'trialmem_scoped_lite' ? memRows.filter(r => r.used_global_fallback).length : null,
        scope_hiding_regressions: sys === 'trialmem_scoped_lite' ? scopeHidingCases.length : null,
        scope_hiding_details: sys === 'trialmem_scoped_lite' ? scopeHidingCases : undefined,
      });
    }

    store.close();
  }

  const outJson = fileURLToPath(new URL('./p3-3a0-retrieval-results.json', import.meta.url));
  const outCsv = fileURLToPath(new URL('./p3-3a0-retrieval-results.csv', import.meta.url));
  writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const header = 'tier,system,task_id,category,needs_memory,gold_count,retrieved_count,gold_hits,recall,precision,full_set,wrong_version_hits,refuted_hits,inapplicable_hits,output_chars,output_tok_est,latency_ms,used_global_fallback\n';
  const csv = header + report.rows.map(r => [
    r.tier, r.system, r.task_id, r.category, r.needs_memory, r.gold_count, r.retrieved_count,
    r.gold_hits, r.recall ?? '', r.precision, r.full_set, r.wrong_version_hits, r.refuted_hits,
    r.inapplicable_hits, r.output_chars, r.output_tok_est, r.latency_ms, r.used_global_fallback,
  ].join(',')).join('\n') + '\n';
  writeFileSync(outCsv, csv, 'utf8');

  console.log('=== PRIVACY ISOLATION CHECK ===');
  console.log(report.privacy_check);
  console.log('\n=== SETUP / INDEXING COST ===');
  console.table(report.tiers);
  console.log('\n=== P3.3a.0 RETRIEVAL-ONLY BENCHMARK (S1=20, S2=80, S3=300) ===');
  console.table(report.summary.map(({ scope_hiding_details, ...rest }) => rest));
  console.log(`Saved ${outJson} and ${outCsv}`);
} finally {
  rmSync(rootTmp, { recursive: true, force: true });
}
