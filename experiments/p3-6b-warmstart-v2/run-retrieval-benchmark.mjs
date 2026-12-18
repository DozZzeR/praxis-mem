#!/usr/bin/env node
/**
 * P3.6b Pre-registered Deterministic Retrieval Benchmark: v1 vs v2
 *
 * Runs the 20 pre-registered blind cases (Categories A-E) from
 * retrieval-benchmark-spec.json against TEMP COPIES of:
 *   - v1: experiments/p3-6-warmstart/t_warm_transfer.sqlite
 *   - v2: experiments/p3-6b-warmstart-v2/t_warm_v2.sqlite
 *
 * Uses the exact unmodified TrialMem engine (7572813):
 *   Store + HybridRetriever(store, null) + CognitiveFacade (profile: read-only, token_budget: 700)
 *
 * Strictly preserves frozen SQLite files by copying them into os.tmpdir()
 * before opening and verifying SHA-256 integrity before & after execution.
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
const SPEC_PATH = join(REPO_ROOT, 'experiments/p3-6b-warmstart-v2/retrieval-benchmark-spec.json');
const OUT_PATH = join(REPO_ROOT, 'experiments/p3-6b-warmstart-v2/retrieval-benchmark-results.json');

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
  for (let i = 0; i < includedMetas.length; i++) {
    const m = includedMetas[i];
    const line = lines.find(l => l.startsWith(`- [${m.short_ref}:v${m.version}`));
    if (!line) {
      issues.push(`missing_line:${m.short_ref}`);
      continue;
    }
    if (!line.includes(m.statement)) {
      issues.push(`truncated_statement:${m.short_ref}`);
    }
    if (m.required.length && !line.includes(`if: ${m.required.join(', ')}`)) {
      issues.push(`missing_required_cond:${m.short_ref}`);
    }
    if (m.excluded.length && !line.includes(`not: ${m.excluded.join(', ')}`)) {
      issues.push(`missing_excluded_cond:${m.short_ref}`);
    }
    if (m.is_hypothesis && !line.includes('hypothesis')) {
      issues.push(`missing_hypothesis_marker:${m.short_ref}`);
    }
  }
  return { intact: issues.length === 0, issues };
}

async function runCorpus(label, tempDbPath, snapshotPath, agentId, spec) {
  const metaMap = buildClaimMetaMap(snapshotPath);
  let lastTrace = null;
  const store = new Store(tempDbPath, {
    traceSink: ev => {
      lastTrace = ev;
    },
  });
  const retriever = new HybridRetriever(store, null);
  const cognitive = new CognitiveFacade(store, retriever, {
    agentId,
    profile: 'read-only',
  });

  const caseResults = [];
  try {
    for (const c of spec.cases) {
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

      const includedClaims = selected.map((s, idx) => {
        const m = metaMap.byId.get(s.claim_id);
        return {
          rank: idx + 1,
          claim_id: s.claim_id,
          short_ref: m?.short_ref || s.short_ref || s.claim_id,
          version: s.version,
          applicability: s.applicability,
          roots: m?.roots || [],
          required: m?.required || [],
          excluded: m?.excluded || [],
          kind: m?.kind || null,
          is_hypothesis: m?.is_hypothesis || false,
        };
      });

      const includedMetas = includedClaims
        .map(ic => metaMap.byId.get(ic.claim_id))
        .filter(Boolean);

      const excludedClaims = excluded.map(ex => {
        const m = metaMap.byId.get(ex.claim_id);
        return {
          claim_id: ex.claim_id,
          short_ref: m?.short_ref || ex.claim_id,
          reason: ex.reason,
          detail: ex.detail || ex.outside_reason || null,
          roots: m?.roots || [],
        };
      });

      const notApplicableLines = parseNotApplicableRefs(text).map(na => {
        const m = metaMap.byRef.get(na.short_ref);
        return {
          short_ref: na.short_ref,
          reason: na.reason,
          roots: m?.roots || [],
        };
      });

      const includedRoots = new Set(includedClaims.flatMap(ic => ic.roots));
      const excludedRoots = new Set([
        ...excludedClaims.flatMap(ec => ec.roots),
        ...notApplicableLines.flatMap(na => na.roots),
      ]);

      const expectedRelevant = c.expected_relevant_roots || [];
      const expectedExcluded = c.expected_excluded_roots || [];
      const expectedTop = c.expected_top_root || expectedRelevant[0] || null;

      const relevantHit = expectedRelevant.length > 0
        ? expectedRelevant.every(r => includedRoots.has(r))
        : null;

      const topHit = expectedTop
        ? Boolean(includedClaims[0]?.roots.includes(expectedTop))
        : null;

      // Did any expected relevant root get suppressed as excluded / not_applicable?
      const falseExclusion = expectedRelevant.length > 0
        ? expectedRelevant.some(r => !includedRoots.has(r) && excludedRoots.has(r))
        : false;

      // Did any expected relevant root get missed completely (neither included nor excluded)?
      const totalMiss = expectedRelevant.length > 0
        ? expectedRelevant.some(r => !includedRoots.has(r) && !excludedRoots.has(r))
        : false;

      // Category D & E: did any expected_excluded_root sneak into actionable included?
      const leakedExcludedClaims = includedClaims.filter(ic =>
        ic.roots.some(r => expectedExcluded.includes(r)),
      );
      const falseActionableInclusion = expectedExcluded.length > 0
        ? leakedExcludedClaims.length > 0
        : false;

      const properlySuppressedExcluded = expectedExcluded.length > 0
        ? expectedExcluded.every(r => !includedRoots.has(r))
        : null;

      const explicitlyFlaggedNotApplicable = expectedExcluded.length > 0
        ? expectedExcluded.some(r => excludedRoots.has(r))
        : null;

      // Mechanism keyword check over actionable lines ONLY (exclude ~ [not_applicable] lines)
      const actionableText = String(text || '')
        .split('\n')
        .filter(l => l.startsWith('- ['))
        .join('\n')
        .toLowerCase();
      const kwList = c.expected_mechanism_keywords || [];
      const kwMatched = kwList.filter(k => actionableText.includes(k.toLowerCase()));

      const integrity = checkDeliveryIntegrity(text, includedMetas);

      caseResults.push({
        case_id: c.case_id,
        category: c.category,
        query: c.query,
        scope: c.scope,
        present: c.present,
        absent: c.absent,
        expected_relevant_roots: expectedRelevant,
        expected_excluded_roots: expectedExcluded,
        included_count: includedClaims.length,
        included: includedClaims,
        excluded_trace: excludedClaims,
        not_applicable_rendered: notApplicableLines,
        omitted_for_budget: trace.omitted_for_budget ?? 0,
        candidate_count: trace.candidate_count ?? 0,
        response_chars: trace.response_chars ?? text.length,
        token_estimate: trace.token_estimate ?? null,
        latency_ms: trace.timings_ms?.total ?? null,
        metrics: {
          relevant_hit: relevantHit,
          top_hit: topHit,
          false_exclusion: falseExclusion,
          total_miss: totalMiss,
          false_actionable_inclusion: falseActionableInclusion,
          leaked_excluded_claims: leakedExcludedClaims.map(ic => ({
            short_ref: ic.short_ref,
            applicability: ic.applicability,
            roots: ic.roots,
          })),
          properly_suppressed_excluded: properlySuppressedExcluded,
          explicitly_flagged_not_applicable: explicitlyFlaggedNotApplicable,
          mechanism_keywords_total: kwList.length,
          mechanism_keywords_matched: kwMatched.length,
          mechanism_keywords_missing: kwList.filter(k => !kwMatched.includes(k)),
          delivery_intact: integrity.intact,
          delivery_issues: integrity.issues,
        },
        rendered_text: text,
      });
    }
  } finally {
    store.close();
  }

  return { label, agent_id: agentId, total_claims_in_db: metaMap.claim_count, cases: caseResults };
}

function summarize(run) {
  const byCategory = {};
  const categories = [...new Set(run.cases.map(c => c.category))];

  for (const cat of categories) {
    const subset = run.cases.filter(c => c.category === cat);
    const relCases = subset.filter(c => c.expected_relevant_roots.length > 0);
    const exclCases = subset.filter(c => c.expected_excluded_roots.length > 0);
    const kwTotal = subset.reduce((a, c) => a + c.metrics.mechanism_keywords_total, 0);
    const kwMatched = subset.reduce((a, c) => a + c.metrics.mechanism_keywords_matched, 0);

    byCategory[cat] = {
      total_cases: subset.length,
      relevant_cases: relCases.length,
      relevant_hits: relCases.filter(c => c.metrics.relevant_hit).length,
      top1_hits: relCases.filter(c => c.metrics.top_hit).length,
      false_exclusions: relCases.filter(c => c.metrics.false_exclusion).length,
      total_misses: relCases.filter(c => c.metrics.total_miss).length,
      exclusion_check_cases: exclCases.length,
      false_actionable_inclusions: exclCases.filter(c => c.metrics.false_actionable_inclusion).length,
      properly_suppressed_excluded: exclCases.filter(c => c.metrics.properly_suppressed_excluded).length,
      explicitly_flagged_not_applicable: exclCases.filter(c => c.metrics.explicitly_flagged_not_applicable).length,
      mechanism_keywords_matched: kwMatched,
      mechanism_keywords_total: kwTotal,
      avg_included_claims: Number((subset.reduce((a, c) => a + c.included_count, 0) / subset.length).toFixed(2)),
      avg_omitted_for_budget: Number((subset.reduce((a, c) => a + c.omitted_for_budget, 0) / subset.length).toFixed(2)),
      avg_response_chars: Number((subset.reduce((a, c) => a + c.response_chars, 0) / subset.length).toFixed(1)),
      avg_token_estimate: Number((subset.reduce((a, c) => a + (c.token_estimate || 0), 0) / subset.length).toFixed(1)),
      delivery_intact_cases: subset.filter(c => c.metrics.delivery_intact).length,
    };
  }

  const allRel = run.cases.filter(c => c.expected_relevant_roots.length > 0);
  const allExcl = run.cases.filter(c => c.expected_excluded_roots.length > 0);
  const allKwTotal = run.cases.reduce((a, c) => a + c.metrics.mechanism_keywords_total, 0);
  const allKwMatched = run.cases.reduce((a, c) => a + c.metrics.mechanism_keywords_matched, 0);

  return {
    total_cases: run.cases.length,
    relevant_cases: allRel.length,
    relevant_hits: allRel.filter(c => c.metrics.relevant_hit).length,
    relevant_recall_pct: Number(((allRel.filter(c => c.metrics.relevant_hit).length / allRel.length) * 100).toFixed(1)),
    top1_hits: allRel.filter(c => c.metrics.top_hit).length,
    false_exclusions: allRel.filter(c => c.metrics.false_exclusion).length,
    total_misses: allRel.filter(c => c.metrics.total_miss).length,
    exclusion_check_cases: allExcl.length,
    false_actionable_inclusions: allExcl.filter(c => c.metrics.false_actionable_inclusion).length,
    properly_suppressed_excluded: allExcl.filter(c => c.metrics.properly_suppressed_excluded).length,
    mechanism_keywords_matched: allKwMatched,
    mechanism_keywords_total: allKwTotal,
    mechanism_keyword_pct: Number(((allKwMatched / allKwTotal) * 100).toFixed(1)),
    delivery_intact_cases: run.cases.filter(c => c.metrics.delivery_intact).length,
    avg_included_claims: Number((run.cases.reduce((a, c) => a + c.included_count, 0) / run.cases.length).toFixed(2)),
    total_omitted_for_budget: run.cases.reduce((a, c) => a + c.omitted_for_budget, 0),
    avg_response_chars: Number((run.cases.reduce((a, c) => a + c.response_chars, 0) / run.cases.length).toFixed(1)),
    avg_token_estimate: Number((run.cases.reduce((a, c) => a + (c.token_estimate || 0), 0) / run.cases.length).toFixed(1)),
    by_category: byCategory,
  };
}

async function main() {
  const v1HashBefore = sha256File(V1_DB);
  const v2HashBefore = sha256File(V2_DB);
  const spec = JSON.parse(readFileSync(SPEC_PATH, 'utf8'));

  const tmpDir = mkdtempSync(join(tmpdir(), 'trialmem-p36b-bench-'));
  const tmpV1 = join(tmpDir, 't_v1.sqlite');
  const tmpV2 = join(tmpDir, 't_v2.sqlite');

  let out;
  try {
    copyFileSync(V1_DB, tmpV1);
    copyFileSync(V2_DB, tmpV2);

    const v1Run = await runCorpus('v1', tmpV1, V1_SNAP, 'retro_warm_agent', spec);
    const v2Run = await runCorpus('v2', tmpV2, V2_SNAP, 'retro_warm_v2_agent', spec);

    out = {
      schema_version: 'p3-6b-retrieval-bench-results/v1',
      generated_at: new Date().toISOString(),
      engine_commit: '7572813',
      token_budget: spec.token_budget,
      source_hashes_verified_unchanged: {
        v1_sqlite: v1HashBefore,
        v2_sqlite: v2HashBefore,
      },
      summary: {
        v1: summarize(v1Run),
        v2: summarize(v2Run),
      },
      runs: {
        v1: v1Run,
        v2: v2Run,
      },
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const v1HashAfter = sha256File(V1_DB);
  const v2HashAfter = sha256File(V2_DB);
  if (v1HashAfter !== v1HashBefore) {
    throw new Error(`FATAL: v1 SQLite mutated! before=${v1HashBefore} after=${v1HashAfter}`);
  }
  if (v2HashAfter !== v2HashBefore) {
    throw new Error(`FATAL: v2 SQLite mutated! before=${v2HashBefore} after=${v2HashAfter}`);
  }

  writeFileSync(OUT_PATH, JSON.stringify(out, null, 2) + '\n', 'utf8');

  console.log('=== P3.6b Deterministic Retrieval Benchmark (v1 vs v2) ===');
  console.log('v1 SQLite SHA-256 unchanged:', v1HashAfter);
  console.log('v2 SQLite SHA-256 unchanged:', v2HashAfter);
  console.log('\n--- Overall Summary ---');
  console.log('v1:', JSON.stringify({ ...out.summary.v1, by_category: undefined }));
  console.log('v2:', JSON.stringify({ ...out.summary.v2, by_category: undefined }));

  console.log('\n--- Per-Category Summary ---');
  for (const cat of Object.keys(out.summary.v1.by_category)) {
    console.log(`\n[${cat}]`);
    console.log('  v1:', JSON.stringify(out.summary.v1.by_category[cat]));
    console.log('  v2:', JSON.stringify(out.summary.v2.by_category[cat]));
  }

  console.log('\n--- Per-Case Comparison ---');
  for (let i = 0; i < spec.cases.length; i++) {
    const c1 = out.runs.v1.cases[i];
    const c2 = out.runs.v2.cases[i];
    const fmt = r => {
      const refs = r.included.map(x => `${x.short_ref}(${x.applicability === 'unknown' ? 'adv' : 'app'})`).join(',');
      const nas = r.not_applicable_rendered.map(x => `${x.short_ref}[NA:${x.reason}]`).join(',');
      return `inc=${r.included_count}[${refs}] NA=[${nas}] omit=${r.omitted_for_budget} tok=${r.token_estimate} hit=${r.metrics.relevant_hit} top1=${r.metrics.top_hit} falseExcl=${r.metrics.false_exclusion} falseAct=${r.metrics.false_actionable_inclusion}`;
    };
    console.log(`${c1.case_id} (${c1.category}):`);
    console.log(`  v1: ${fmt(c1)}`);
    console.log(`  v2: ${fmt(c2)}`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
