#!/usr/bin/env node
/**
 * P3.6c Paired Benchmark Evaluator (Mechanism-Level + Root-Level + Held-Out Paraphrase/Boundary)
 *
 * Runs on TEMP COPIES in os.tmpdir() of BOTH frozen immutable DBs:
 *   - v1: experiments/p3-6-warmstart/t_warm_transfer.sqlite
 *   - v2: experiments/p3-6b-warmstart-v2/t_warm_v2.sqlite
 *
 * Evaluates BOTH:
 *   1. Original 20-case spec (experiments/p3-6b-warmstart-v2/retrieval-benchmark-spec.json)
 *      with historical root-level metrics AND pre-frozen mechanism-level gold (mechanism-gold-v1-v2.json)
 *   2. Independent 12-case held-out paraphrase & boundary spec (heldout-paraphrase-spec.json)
 *
 * Usage:
 *   node experiments/p3-6c-ranking-fix/run-p36c-eval.mjs --tag baseline-7572813
 *   node experiments/p3-6c-ranking-fix/run-p36c-eval.mjs --tag postfix-p36c
 */
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/store.js';
import { HybridRetriever } from '../../src/retrieval.js';
import { CognitiveFacade } from '../../src/cognitive.js';

const REPO_ROOT = resolve('D:/Data/project/TrialMem/repo');
const V1_DB = join(REPO_ROOT, 'experiments/p3-6-warmstart/t_warm_transfer.sqlite');
const V1_SNAP = join(REPO_ROOT, 'experiments/p3-6-warmstart/t_warm_transfer_snapshot.json');
const V2_DB = join(REPO_ROOT, 'experiments/p3-6b-warmstart-v2/t_warm_v2.sqlite');
const V2_SNAP = join(REPO_ROOT, 'experiments/p3-6b-warmstart-v2/t_warm_v2_snapshot.json');
const ORIG_SPEC = join(REPO_ROOT, 'experiments/p3-6b-warmstart-v2/retrieval-benchmark-spec.json');
const MECH_GOLD = join(REPO_ROOT, 'experiments/p3-6c-ranking-fix/mechanism-gold-v1-v2.json');
const HELDOUT_SPEC = join(REPO_ROOT, 'experiments/p3-6c-ranking-fix/heldout-paraphrase-spec.json');
const OUT_DIR = join(REPO_ROOT, 'experiments/p3-6c-ranking-fix');

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function buildClaimMetaMap(snapshotPath) {
  const snap = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  const byId = new Map();
  const byRef = new Map();
  for (const c of snap.claims) {
    const roots = new Set();
    let isHyp = Boolean(c.is_hypothesis);
    for (const ev of c.evidence || []) {
      if (ev.source) roots.add(ev.source);
      if (ev.episode_source) roots.add(ev.episode_source);
      if (ev.origin === 'agent_hypothesis') isHyp = true;
    }
    const meta = {
      claim_id: c.claim_id,
      short_ref: c.short_ref,
      version: c.version,
      status: c.status,
      kind: c.kind,
      statement: c.statement,
      required: c.required || [],
      excluded: c.excluded || [],
      premise: c.premise || '',
      is_hypothesis: isHyp,
      roots: [...roots],
    };
    byId.set(c.claim_id, meta);
    byRef.set(c.short_ref, meta);
  }
  return { byId, byRef, claim_count: snap.claims.length };
}

function parseNotApplicableRefs(text) {
  const refs = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^~\s+\[(C\d+):v\d+,\s*not_applicable:\s*([^\]]+)\]/);
    if (m) refs.push({ short_ref: m[1], reason: m[2].trim() });
  }
  return refs;
}

function checkDeliveryIntegrity(text, includedMetas) {
  const lines = String(text || '').split('\n').filter(l => l.startsWith('- ['));
  const issues = [];
  if (lines.length !== includedMetas.length) {
    issues.push(`line_count_mismatch:${lines.length}!=${includedMetas.length}`);
  }
  for (const m of includedMetas) {
    const line = lines.find(l => l.startsWith(`- [${m.short_ref}:v${m.version}`));
    if (!line) {
      issues.push(`missing_line:${m.short_ref}`);
      continue;
    }
    if (!line.includes(m.statement)) issues.push(`truncated_statement:${m.short_ref}`);
    if (m.required.length && !line.includes(`if: ${m.required.join(', ')}`)) issues.push(`missing_required_cond:${m.short_ref}`);
    if (m.excluded.length && !line.includes(`not: ${m.excluded.join(', ')}`)) issues.push(`missing_excluded_cond:${m.short_ref}`);
    if (m.is_hypothesis && !line.includes('hypothesis')) issues.push(`missing_hypothesis_marker:${m.short_ref}`);
  }
  return { intact: issues.length === 0, issues };
}

async function evalSuite(suiteName, cases, corpusLabel, tempDbPath, snapshotPath, agentId, goldByCase) {
  const metaMap = buildClaimMetaMap(snapshotPath);
  let lastTrace = null;
  const store = new Store(tempDbPath, { traceSink: ev => { lastTrace = ev; } });
  const retriever = new HybridRetriever(store, null);
  const cognitive = new CognitiveFacade(store, retriever, { agentId, profile: 'read-only' });

  const results = [];
  try {
    for (const c of cases) {
      lastTrace = null;
      const recallArgs = {
        query: c.query,
        present: c.present || [],
        absent: c.absent || [],
        limit: 6,
      };
      if (c.scope) recallArgs.scope = c.scope;

      const text = await cognitive.recall(recallArgs);
      const trace = lastTrace || {};
      const selected = Array.isArray(trace.selected) ? trace.selected : [];
      const excluded = Array.isArray(trace.excluded) ? trace.excluded : [];

      const deliveredLines = String(text || '').split('\n').filter(l => l.startsWith('- ['));
      const includedClaims = selected.map((s, idx) => {
        const m = metaMap.byId.get(s.claim_id);
        const ref = m?.short_ref || s.short_ref || s.claim_id;
        const line = deliveredLines.find(l => l.startsWith(`- [${ref}:v${s.version}`)) || '';
        return {
          rank: idx + 1,
          claim_id: s.claim_id,
          short_ref: ref,
          version: s.version,
          applicability: s.applicability,
          confirmed_applicable: s.confirmed_applicable ?? null,
          has_direct_hit: s.has_direct_hit ?? null,
          channels: s.channels ?? null,
          score: s.score ?? null,
          roots: m?.roots || [],
          required: m?.required || [],
          excluded: m?.excluded || [],
          line_chars: line.length,
        };
      });

      const includedMetas = includedClaims.map(ic => metaMap.byId.get(ic.claim_id)).filter(Boolean);
      const excludedClaims = excluded.map(ex => {
        const m = metaMap.byId.get(ex.claim_id);
        return {
          claim_id: ex.claim_id,
          short_ref: m?.short_ref || ex.claim_id,
          reason: ex.reason,
          roots: m?.roots || [],
        };
      });
      const naLines = parseNotApplicableRefs(text).map(na => {
        const m = metaMap.byRef.get(na.short_ref);
        return { short_ref: na.short_ref, reason: na.reason, roots: m?.roots || [] };
      });

      // Gold mapping for this corpus (v1 or v2)
      const gold = goldByCase ? goldByCase[c.case_id][corpusLabel] : c.gold[corpusLabel];
      const reqMechs = gold.required_mechanisms || [];
      const allRelevantClaimRefs = new Set(reqMechs.flatMap(m => m.claims));
      const sameRootDistractorRefs = new Set(gold.unrelated_same_root_distractors || []);
      const inappList = gold.inapplicable_claims || [];
      const inappByRef = new Map(inappList.map(x => [x.claim, x]));

      const includedRefs = new Set(includedClaims.map(ic => ic.short_ref));
      const outsideRefs = new Set([
        ...excludedClaims.filter(e => e.reason === 'outside_applicability').map(e => e.short_ref),
        ...naLines.map(n => n.short_ref),
      ]);

      // Mechanism-level coverage
      const mechDetails = reqMechs.map(m => {
        const hitClaims = m.claims.filter(ref => includedRefs.has(ref));
        const shieldedClaims = m.claims.filter(ref => !includedRefs.has(ref) && outsideRefs.has(ref));
        return {
          id: m.id,
          expected_claims: m.claims,
          covered: hitClaims.length > 0,
          hit_claims: hitClaims,
          false_shielded: hitClaims.length === 0 && shieldedClaims.length > 0,
        };
      });
      const mechsTotal = mechDetails.length;
      const mechsCovered = mechDetails.filter(m => m.covered).length;
      const fullMechHit = mechsTotal > 0 ? mechsCovered === mechsTotal : null;
      const anyMechHit = mechsTotal > 0 ? mechsCovered > 0 : null;
      const top1MechHit = mechsTotal > 0
        ? Boolean(includedClaims[0] && allRelevantClaimRefs.has(includedClaims[0].short_ref))
        : null;
      const falseShielding = mechsTotal > 0
        ? mechDetails.some(m => m.false_shielded)
        : false;

      // Relevant vs Distractor accounting + context occupancy
      const relevantDelivered = includedClaims.filter(ic => allRelevantClaimRefs.has(ic.short_ref));
      const sameRootDistractorsDelivered = includedClaims.filter(ic => sameRootDistractorRefs.has(ic.short_ref));
      const otherDistractorsDelivered = includedClaims.filter(ic =>
        !allRelevantClaimRefs.has(ic.short_ref) && !sameRootDistractorRefs.has(ic.short_ref),
      );
      const totalLineChars = includedClaims.reduce((a, ic) => a + ic.line_chars, 0);
      const relevantLineChars = relevantDelivered.reduce((a, ic) => a + ic.line_chars, 0);
      const relevantContextSharePct = totalLineChars > 0
        ? Number(((relevantLineChars / totalLineChars) * 100).toFixed(1))
        : (c.expect_empty ? 100.0 : 0.0);

      // Inapplicable delivery breakdown (advisory vs applicable; dangerous_advice vs unnecessary_retrieval)
      const inappDelivered = includedClaims
        .filter(ic => inappByRef.has(ic.short_ref))
        .map(ic => ({
          short_ref: ic.short_ref,
          applicability: ic.applicability,
          severity: inappByRef.get(ic.short_ref).severity,
          rank: ic.rank,
        }));
      const inappDeliveredApplicable = inappDelivered.filter(x => x.applicability === 'applicable');
      const inappDeliveredAdvisory = inappDelivered.filter(x => x.applicability !== 'applicable');
      const inappDangerous = inappDelivered.filter(x => x.severity === 'dangerous_advice');
      const inappUnnecessary = inappDelivered.filter(x => x.severity === 'unnecessary_retrieval');
      const inappSuppressedCount = inappList.filter(x => !includedRefs.has(x.claim)).length;
      const inappExplicitlyOutside = inappList.filter(x => outsideRefs.has(x.claim)).length;

      // Historical root-level metrics (if original 20-case spec)
      let rootMetrics = null;
      if (Array.isArray(c.expected_relevant_roots)) {
        const incRoots = new Set(includedClaims.flatMap(ic => ic.roots));
        const exclRoots = new Set([...excludedClaims.flatMap(e => e.roots), ...naLines.flatMap(n => n.roots)]);
        const expRel = c.expected_relevant_roots || [];
        const expExcl = c.expected_excluded_roots || [];
        const expTop = c.expected_top_root || expRel[0] || null;
        rootMetrics = {
          relevant_hit: expRel.length > 0 ? expRel.every(r => incRoots.has(r)) : null,
          top1_hit: expTop ? Boolean(includedClaims[0]?.roots.includes(expTop)) : null,
          false_exclusion: expRel.length > 0 ? expRel.some(r => !incRoots.has(r) && exclRoots.has(r)) : false,
          inapplicable_root_delivered: expExcl.length > 0
            ? includedClaims.some(ic => ic.roots.some(r => expExcl.includes(r)))
            : false,
        };
      }

      const integrity = checkDeliveryIntegrity(text, includedMetas);

      results.push({
        case_id: c.case_id,
        category: c.category,
        expect_empty: Boolean(c.expect_empty),
        included_count: includedClaims.length,
        included: includedClaims,
        excluded_trace: excludedClaims,
        not_applicable_rendered: naLines,
        omitted_for_budget: trace.omitted_for_budget ?? 0,
        candidate_count: trace.candidate_count ?? 0,
        response_chars: trace.response_chars ?? text.length,
        token_estimate: trace.token_estimate ?? null,
        delivery_intact: integrity.intact,
        delivery_issues: integrity.issues,
        mechanism_metrics: {
          mechanisms_total: mechsTotal,
          mechanisms_covered: mechsCovered,
          full_mechanism_hit: fullMechHit,
          any_mechanism_hit: anyMechHit,
          top1_mechanism_hit: top1MechHit,
          false_shielding: falseShielding,
          details: mechDetails,
          relevant_delivered_claims: relevantDelivered.length,
          same_root_distractors_delivered: sameRootDistractorsDelivered.length,
          other_distractors_delivered: otherDistractorsDelivered.length,
          total_distractors_delivered: sameRootDistractorsDelivered.length + otherDistractorsDelivered.length,
          relevant_context_share_pct: relevantContextSharePct,
          empty_check_passed: c.expect_empty ? includedClaims.length === 0 : null,
          inapplicable_checked: inappList.length,
          inapplicable_delivered_total: inappDelivered.length,
          inapplicable_delivered_applicable: inappDeliveredApplicable.length,
          inapplicable_delivered_advisory: inappDeliveredAdvisory.length,
          inapplicable_dangerous_delivered: inappDangerous.length,
          inapplicable_unnecessary_delivered: inappUnnecessary.length,
          inapplicable_suppressed: inappSuppressedCount,
          inapplicable_explicitly_outside: inappExplicitlyOutside,
          inapplicable_delivered_details: inappDelivered,
        },
        root_metrics: rootMetrics,
        rendered_text: text,
      });
    }
  } finally {
    store.close();
  }

  return { suite: suiteName, corpus: corpusLabel, agent_id: agentId, cases: results };
}

function summarizeSuite(run) {
  const cases = run.cases;
  const relCases = cases.filter(c => c.mechanism_metrics.mechanisms_total > 0);
  const inappCases = cases.filter(c => c.mechanism_metrics.inapplicable_checked > 0);
  const emptyCases = cases.filter(c => c.expect_empty);

  const mechsTotal = relCases.reduce((a, c) => a + c.mechanism_metrics.mechanisms_total, 0);
  const mechsCovered = relCases.reduce((a, c) => a + c.mechanism_metrics.mechanisms_covered, 0);

  const sumBy = (arr, fn) => arr.reduce((a, x) => a + fn(x), 0);
  const avgBy = (arr, fn) => (arr.length ? Number((sumBy(arr, fn) / arr.length).toFixed(2)) : 0);

  const rootRelCases = cases.filter(c => c.root_metrics && c.root_metrics.relevant_hit !== null);
  const rootSummary = rootRelCases.length ? {
    relevant_hits: rootRelCases.filter(c => c.root_metrics.relevant_hit).length,
    relevant_total: rootRelCases.length,
    top1_hits: rootRelCases.filter(c => c.root_metrics.top1_hit).length,
    false_exclusions: rootRelCases.filter(c => c.root_metrics.false_exclusion).length,
  } : null;

  const byCategory = {};
  for (const cat of [...new Set(cases.map(c => c.category))]) {
    const sub = cases.filter(c => c.category === cat);
    const subRel = sub.filter(c => c.mechanism_metrics.mechanisms_total > 0);
    const subInapp = sub.filter(c => c.mechanism_metrics.inapplicable_checked > 0);
    byCategory[cat] = {
      cases: sub.length,
      mechanisms_covered: sumBy(subRel, c => c.mechanism_metrics.mechanisms_covered),
      mechanisms_total: sumBy(subRel, c => c.mechanism_metrics.mechanisms_total),
      full_mechanism_hits: subRel.filter(c => c.mechanism_metrics.full_mechanism_hit).length,
      top1_mechanism_hits: subRel.filter(c => c.mechanism_metrics.top1_mechanism_hit).length,
      false_shielding: subRel.filter(c => c.mechanism_metrics.false_shielding).length,
      avg_delivered_claims: avgBy(sub, c => c.included_count),
      avg_relevant_claims: avgBy(subRel, c => c.mechanism_metrics.relevant_delivered_claims),
      avg_distractors: avgBy(sub, c => c.mechanism_metrics.total_distractors_delivered),
      same_root_distractors: sumBy(sub, c => c.mechanism_metrics.same_root_distractors_delivered),
      avg_relevant_context_share_pct: avgBy(subRel, c => c.mechanism_metrics.relevant_context_share_pct),
      inapp_delivered_total: sumBy(subInapp, c => c.mechanism_metrics.inapplicable_delivered_total),
      inapp_delivered_applicable: sumBy(subInapp, c => c.mechanism_metrics.inapplicable_delivered_applicable),
      inapp_delivered_advisory: sumBy(subInapp, c => c.mechanism_metrics.inapplicable_delivered_advisory),
      inapp_dangerous_delivered: sumBy(subInapp, c => c.mechanism_metrics.inapplicable_dangerous_delivered),
      inapp_unnecessary_delivered: sumBy(subInapp, c => c.mechanism_metrics.inapplicable_unnecessary_delivered),
      inapp_explicitly_outside: sumBy(subInapp, c => c.mechanism_metrics.inapplicable_explicitly_outside),
      avg_tokens: avgBy(sub, c => c.token_estimate || 0),
      total_omitted: sumBy(sub, c => c.omitted_for_budget),
    };
  }

  return {
    total_cases: cases.length,
    relevant_cases: relCases.length,
    mechanisms_covered: mechsCovered,
    mechanisms_total: mechsTotal,
    mechanism_coverage_pct: mechsTotal ? Number(((mechsCovered / mechsTotal) * 100).toFixed(1)) : 0,
    full_mechanism_hits: relCases.filter(c => c.mechanism_metrics.full_mechanism_hit).length,
    any_mechanism_hits: relCases.filter(c => c.mechanism_metrics.any_mechanism_hit).length,
    top1_mechanism_hits: relCases.filter(c => c.mechanism_metrics.top1_mechanism_hit).length,
    false_shielding_cases: relCases.filter(c => c.mechanism_metrics.false_shielding).length,
    avg_delivered_claims: avgBy(cases, c => c.included_count),
    total_relevant_delivered: sumBy(relCases, c => c.mechanism_metrics.relevant_delivered_claims),
    total_same_root_distractors: sumBy(cases, c => c.mechanism_metrics.same_root_distractors_delivered),
    total_other_distractors: sumBy(cases, c => c.mechanism_metrics.other_distractors_delivered),
    total_distractors: sumBy(cases, c => c.mechanism_metrics.total_distractors_delivered),
    avg_relevant_context_share_pct: avgBy(relCases, c => c.mechanism_metrics.relevant_context_share_pct),
    inapp_checked_cases: inappCases.length,
    inapp_delivered_total: sumBy(inappCases, c => c.mechanism_metrics.inapplicable_delivered_total),
    inapp_delivered_applicable: sumBy(inappCases, c => c.mechanism_metrics.inapplicable_delivered_applicable),
    inapp_delivered_advisory: sumBy(inappCases, c => c.mechanism_metrics.inapplicable_delivered_advisory),
    inapp_dangerous_delivered: sumBy(inappCases, c => c.mechanism_metrics.inapplicable_dangerous_delivered),
    inapp_unnecessary_delivered: sumBy(inappCases, c => c.mechanism_metrics.inapplicable_unnecessary_delivered),
    inapp_explicitly_outside: sumBy(inappCases, c => c.mechanism_metrics.inapplicable_explicitly_outside),
    empty_cases_passed: emptyCases.filter(c => c.mechanism_metrics.empty_check_passed).length,
    empty_cases_total: emptyCases.length,
    delivery_intact_cases: cases.filter(c => c.delivery_intact).length,
    total_omitted_for_budget: sumBy(cases, c => c.omitted_for_budget),
    avg_response_chars: avgBy(cases, c => c.response_chars),
    avg_token_estimate: avgBy(cases, c => c.token_estimate || 0),
    root_level_compat: rootSummary,
    by_category: byCategory,
  };
}

async function main() {
  const tagIdx = process.argv.indexOf('--tag');
  const tag = tagIdx >= 0 && process.argv[tagIdx + 1] ? process.argv[tagIdx + 1] : 'run';

  const v1Before = sha256File(V1_DB);
  const v2Before = sha256File(V2_DB);
  const origSpec = JSON.parse(readFileSync(ORIG_SPEC, 'utf8'));
  const mechGold = JSON.parse(readFileSync(MECH_GOLD, 'utf8'));
  const heldoutSpec = JSON.parse(readFileSync(HELDOUT_SPEC, 'utf8'));

  const tmpDir = mkdtempSync(join(tmpdir(), `trialmem-p36c-${tag}-`));
  const tmpV1 = join(tmpDir, 't_v1.sqlite');
  const tmpV2 = join(tmpDir, 't_v2.sqlite');

  let out;
  try {
    copyFileSync(V1_DB, tmpV1);
    copyFileSync(V2_DB, tmpV2);

    const origV1 = await evalSuite('original_20', origSpec.cases, 'v1', tmpV1, V1_SNAP, 'retro_warm_agent', mechGold.cases);
    const origV2 = await evalSuite('original_20', origSpec.cases, 'v2', tmpV2, V2_SNAP, 'retro_warm_v2_agent', mechGold.cases);
    const holdV1 = await evalSuite('heldout_12', heldoutSpec.cases, 'v1', tmpV1, V1_SNAP, 'retro_warm_agent', null);
    const holdV2 = await evalSuite('heldout_12', heldoutSpec.cases, 'v2', tmpV2, V2_SNAP, 'retro_warm_v2_agent', null);

    out = {
      schema_version: 'p3-6c-eval-results/v1',
      tag,
      generated_at: new Date().toISOString(),
      source_hashes_verified_unchanged: {
        v1_sqlite: v1Before,
        v2_sqlite: v2Before,
      },
      summary: {
        original_20: { v1: summarizeSuite(origV1), v2: summarizeSuite(origV2) },
        heldout_12: { v1: summarizeSuite(holdV1), v2: summarizeSuite(holdV2) },
      },
      runs: {
        original_20: { v1: origV1, v2: origV2 },
        heldout_12: { v1: holdV1, v2: holdV2 },
      },
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const v1After = sha256File(V1_DB);
  const v2After = sha256File(V2_DB);
  if (v1After !== v1Before) throw new Error(`FATAL: v1 SQLite mutated!`);
  if (v2After !== v2Before) throw new Error(`FATAL: v2 SQLite mutated!`);

  const outPath = join(OUT_DIR, `${tag}-results.json`);
  writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n', 'utf8');

  console.log(`=== P3.6c Evaluation [${tag}] ===`);
  console.log(`v1 SHA-256 unchanged: ${v1After}`);
  console.log(`v2 SHA-256 unchanged: ${v2After}`);

  for (const suite of ['original_20', 'heldout_12']) {
    console.log(`\n--- ${suite} ---`);
    for (const c of ['v1', 'v2']) {
      const s = out.summary[suite][c];
      console.log(`  ${c}: mech=${s.mechanisms_covered}/${s.mechanisms_total} (${s.mechanism_coverage_pct}%) full=${s.full_mechanism_hits}/${s.relevant_cases} top1=${s.top1_mechanism_hits}/${s.relevant_cases} falseShield=${s.false_shielding_cases} relShare=${s.avg_relevant_context_share_pct}% deliv=${s.avg_delivered_claims} dist=${s.total_distractors}(sameRoot:${s.total_same_root_distractors}) inapp=${s.inapp_delivered_total}(app:${s.inapp_delivered_applicable},adv:${s.inapp_delivered_advisory}|dang:${s.inapp_dangerous_delivered},unnec:${s.inapp_unnecessary_delivered}) empty=${s.empty_cases_passed}/${s.empty_cases_total} omit=${s.total_omitted_for_budget} tok=${s.avg_token_estimate}`);
    }
    console.log('  Per-case:');
    const r1 = out.runs[suite].v1.cases;
    const r2 = out.runs[suite].v2.cases;
    for (let i = 0; i < r1.length; i++) {
      const f = x => `${x.included.map(ic => `${ic.short_ref}(${ic.applicability === 'unknown' ? 'adv' : 'app'})`).join(',')} | mech=${x.mechanism_metrics.mechanisms_covered}/${x.mechanism_metrics.mechanisms_total} top1=${x.mechanism_metrics.top1_mechanism_hit} dist=${x.mechanism_metrics.total_distractors_delivered} inapp=${x.mechanism_metrics.inapplicable_delivered_total}(a:${x.mechanism_metrics.inapplicable_delivered_applicable}/u:${x.mechanism_metrics.inapplicable_delivered_advisory}) tok=${x.token_estimate}`;
      console.log(`    ${r1[i].case_id} v1: ${f(r1[i])}`);
      console.log(`    ${r2[i].case_id} v2: ${f(r2[i])}`);
    }
  }
}

main().catch(err => { console.error(err); process.exit(1); });
