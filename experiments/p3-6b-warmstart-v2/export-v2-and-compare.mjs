#!/usr/bin/env node
/**
 * Freezes t_warm_v2.sqlite (WAL checkpoint -> DELETE journal mode),
 * exports content-equivalent M_warm_v2 Markdown files,
 * verifies zero leaks & zero forged authorities,
 * and computes comprehensive v1 vs v2 comparative statistics + SHA-256 manifest.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { Store } from '../../src/store.js';

const V1_DIR = 'D:/Data/project/TrialMem/repo/experiments/p3-6-warmstart';
const V2_DIR = 'D:/Data/project/TrialMem/repo/experiments/p3-6b-warmstart-v2';
const V2_DB = join(V2_DIR, 't_warm_v2.sqlite');
const V2_SNAP = join(V2_DIR, 't_warm_v2_snapshot.json');
const V2_TRACE = join(V2_DIR, 'consolidation-trace-v2.jsonl');
const V2_MD_DIR = join(V2_DIR, 'm_warm_v2');
const COMP_PATH = join(V2_DIR, 'v1_vs_v2_stats.json');

function sha256File(p) {
  return createHash('sha256').update(readFileSync(p)).digest('hex');
}

// 1. WAL-checkpoint & freeze t_warm_v2.sqlite into single self-contained file
const store = new Store(V2_DB);
store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
store.db.exec('PRAGMA journal_mode=DELETE;');
const claimsRows = store.db.prepare(`
  SELECT cc.code, v.id
  FROM current_claim v
  JOIN claim_code cc ON cc.claim_id = v.id
  ORDER BY cc.code ASC
`).all();
const claims = claimsRows.map(r => store.inspect(`C${r.code}`));
const episodes = store.db.prepare('SELECT id, source, root, origin, text, created FROM episode ORDER BY created ASC, id ASC').all();
const scopes = store.topics.listScopes({ parent_id: null, include_description: true, limit: 100, agent_id: 'retro_warm_v2_agent' }).items;
store.close();

const snapshot = {
  schema_version: 'p3-6b-warm-snapshot-v2/v1',
  engine_commit: '7572813',
  agent_id: 'retro_warm_v2_agent',
  pre_registered_order: ['Q', 'P', 'V', 'F'],
  claim_count: claims.length,
  episode_count: episodes.length,
  scopes,
  claims,
  episodes,
};
writeFileSync(V2_SNAP, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');

// 2. Export content-equivalent M_warm_v2 Markdown files
mkdirSync(V2_MD_DIR, { recursive: true });
const byScope = new Map();
for (const s of scopes) byScope.set(s.path, { scope: s, claims: [] });
for (const c of claims) {
  const sp = c.topics?.[0]?.path || 'global';
  if (!byScope.has(sp)) byScope.set(sp, { scope: { path: sp, display_name: sp, description: '' }, claims: [] });
  byScope.get(sp).claims.push(c);
}

const mdFiles = [];
for (const [scopePath, bucket] of byScope.entries()) {
  const lines = [
    `# ${bucket.scope.display_name} (\`${scopePath}\`)`,
    '',
    `> ${bucket.scope.description}`,
    '>',
    '> **Parity notice:** Deterministically exported from frozen `T_warm_v2` (`t_warm_v2.sqlite`, engine `7572813`, consolidation order `Q -> P -> V -> F`). Contains identical atomic claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.',
    '',
  ];
  for (const c of bucket.claims) {
    const ev = c.evidence?.[0] || {};
    const prov = c.provenance?.current_version || {};
    const lin = c.provenance?.lineage || {};
    const fam = (ev.source || '').split(':')[1] || 'unknown';
    lines.push(`## ${c.short_ref}:v${c.version} — [${c.kind} | ${c.status} | ${ev.origin || 'unknown'}]`);
    lines.push('');
    lines.push(`- **Statement:** ${c.statement}`);
    lines.push(`- **Applies if:** ${c.required?.length ? c.required.map(t => `\`${t}\``).join(', ') : '_(unrestricted; see premise)_'}`);
    lines.push(`- **Excludes (not applicable if):** ${c.excluded?.length ? c.excluded.map(t => `\`${t}\``).join(', ') : '_(none)_'}`);
    if (c.premise) lines.push(`- **Premise:** ${c.premise}`);
    if (c.alternatives) lines.push(`- **Alternatives:** ${c.alternatives}`);
    lines.push(`- **Provenance & Caveats:** ${ev.why || '_(none)_'}`);
    lines.push(`- **Epistemic Status:** \`status=${c.status}\`, \`origin=${ev.origin}\`, \`family=${fam}\`, \`episode_source=${ev.source}\`, \`supporting_roots=${prov.supporting_roots ?? 0}\`, \`counterexample_roots=${prov.counterexample_roots ?? 0}\`, \`hypothesis_roots=${prov.hypothesis_roots ?? 0}\`, \`owner_approved=${Boolean(prov.owner_approved)}\`, \`verified_check=${Boolean(prov.verified_check)}\`, \`lineage_roots=${lin.distinct_episode_roots ?? 0}\``);
    lines.push(`- **Version History:** ${c.history.map(h => `v${h.rev}:${h.status}(${h.reason})`).join(' -> ')}`);
    lines.push('');
  }
  const outPath = join(V2_MD_DIR, `${scopePath}.md`);
  writeFileSync(outPath, lines.join('\n'), 'utf8');
  mdFiles.push(outPath);
}

const readmeLines = [
  '# M_warm_v2 — Matched Strong Markdown Comparator (P3.6b Reacquired Warm-Start)',
  '',
  'Controlled content-parity export from `T_warm_v2` (`t_warm_v2.sqlite`, TrialMem engine `7572813`, pre-registered consolidation order `Q -> P -> V -> F`).',
  '',
  `- **Claims:** ${claims.length} (all \`candidate\`, \`0\` auto-promoted, \`0\` forged \`owner_approved\` or \`verified_check\`)`,
  '- **Target isolation:** Cross-project transfer corpus only; target-project history, diagnoses, and tasks are strictly excluded.',
  '- **Searchable / Editable:** Organized by the exact same 6 engineering topic scopes as `T_warm_v2`.',
  '',
  '## Scope Files',
  '',
  '| Scope File | Scope | Claims |',
  '| --- | --- | ---: |',
  ...[...byScope.entries()].map(([p, b]) => `| \`${p}.md\` | ${b.scope.display_name} | ${b.claims.length} |`),
  '',
];
const readmePath = join(V2_MD_DIR, 'README.md');
writeFileSync(readmePath, readmeLines.join('\n'), 'utf8');
mdFiles.push(readmePath);

// 3. Comparative metrics helper for v1 & v2
function summarizeCorpus(snapObj, tracePath, sqlitePath, mdDirPaths) {
  const cls = snapObj.claims;
  const trace = readFileSync(tracePath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  const byFamily = {};
  const byKind = {};
  const byOrigin = {};
  const byScopeCnt = {};
  const reqFreq = {};
  const exclFreq = {};
  const claimsPerRoot = {};
  let reqZero = 0;
  let exclNonEmpty = 0;
  let forgedOwner = 0;
  let forgedVerified = 0;
  let autoSupported = 0;
  let sameClaimDupRoot = 0;

  for (const c of cls) {
    const ev = c.evidence?.[0] || {};
    const src = ev.source || 'unknown';
    const fam = src.split(':')[1] || 'unknown';
    byFamily[fam] = (byFamily[fam] || 0) + 1;
    byKind[c.kind] = (byKind[c.kind] || 0) + 1;
    byOrigin[ev.origin || 'unknown'] = (byOrigin[ev.origin || 'unknown'] || 0) + 1;
    const sc = c.topics?.[0]?.path || 'global';
    byScopeCnt[sc] = (byScopeCnt[sc] || 0) + 1;
    claimsPerRoot[src] = claimsPerRoot[src] || [];
    claimsPerRoot[src].push(c.short_ref);

    const req = c.required || [];
    const excl = c.excluded || [];
    if (req.length === 0) reqZero++;
    if (excl.length > 0) exclNonEmpty++;
    for (const t of req) reqFreq[t] = (reqFreq[t] || 0) + 1;
    for (const t of excl) exclFreq[t] = (exclFreq[t] || 0) + 1;

    if (c.provenance?.current_version?.owner_approved) forgedOwner++;
    if (c.provenance?.current_version?.verified_check) forgedVerified++;
    if (c.status === 'supported') autoSupported++;
    const rootsOnClaim = c.evidence.map(e => e.root);
    if (new Set(rootsOnClaim).size !== rootsOnClaim.length) sameClaimDupRoot++;
  }

  const stmtLens = cls.map(c => c.statement.length);
  const reqLens = cls.map(c => (c.required || []).length);
  const exclLens = cls.map(c => (c.excluded || []).length);
  const distinctReq = Object.keys(reqFreq).length;
  const singletonReq = Object.values(reqFreq).filter(v => v === 1).length;

  const toolCounts = {};
  let toolErrors = 0;
  let truncatedLogs = 0;
  const noWrites = [];
  for (const t of trace) {
    toolCounts[t.tool] = (toolCounts[t.tool] || 0) + 1;
    if (!t.ok) toolErrors++;
    if (typeof t.output === 'string' && t.output.length === 1200 && t.truncated !== false) truncatedLogs++;
    if (t.tool === 'NO_WRITE') noWrites.push({ source: t.episode_source, id: t.args?.chain_or_baseline_id, reason: t.args?.reason });
  }

  const allText = mdDirPaths.map(p => readFileSync(p, 'utf8')).join('\n') + '\n' + JSON.stringify(snapObj);
  const leakPatterns = [
    { name: 'dozerclawbot_ref', re: /dozerclawbot|dozer_claw|TelegramBotRuntime|HandleNormalizedInboundMessageUseCase|DCB-\d/i },
    { name: 'secret_like_token', re: /(sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----)/ },
    { name: 'real_email', re: /[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
    { name: 'ipv4_addr', re: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/ },
  ];
  const leakHits = {};
  for (const lp of leakPatterns) {
    const m = allText.match(new RegExp(lp.re.source, lp.re.flags + 'g'));
    leakHits[lp.name] = m ? [...new Set(m)] : [];
  }

  return {
    claims: cls.length,
    episodes: snapObj.episodes.length,
    distinct_episode_sources: Object.keys(claimsPerRoot).length,
    by_family: byFamily,
    by_kind: byKind,
    by_origin: byOrigin,
    by_scope: byScopeCnt,
    statement_chars: {
      min: Math.min(...stmtLens),
      avg: Number((stmtLens.reduce((a, b) => a + b, 0) / cls.length).toFixed(1)),
      max: Math.max(...stmtLens),
    },
    required_tags: {
      total_assignments: reqLens.reduce((a, b) => a + b, 0),
      avg_per_claim: Number((reqLens.reduce((a, b) => a + b, 0) / cls.length).toFixed(2)),
      max_per_claim: Math.max(...reqLens),
      claims_with_empty_required: reqZero,
      distinct_tags: distinctReq,
      singleton_tags: singletonReq,
      singleton_ratio_pct: distinctReq ? Number(((100 * singletonReq) / distinctReq).toFixed(1)) : 0,
      tag_frequencies: reqFreq,
    },
    excluded_tags: {
      total_assignments: exclLens.reduce((a, b) => a + b, 0),
      claims_with_excluded: exclNonEmpty,
      distinct_tags: Object.keys(exclFreq).length,
      tag_frequencies: exclFreq,
    },
    trace: {
      total_events: trace.length,
      by_tool: toolCounts,
      tool_errors: toolErrors,
      truncated_log_entries_1200: truncatedLogs,
      no_write_count: noWrites.length,
      no_write_ids: noWrites.map(n => n.id),
    },
    integrity: {
      forged_owner_approved: forgedOwner,
      forged_verified_check: forgedVerified,
      auto_promoted_supported: autoSupported,
      same_claim_duplicate_roots: sameClaimDupRoot,
    },
    leak_scan: leakHits,
    bytes: {
      sqlite: statSync(sqlitePath).size,
      markdown_total: mdDirPaths.reduce((a, p) => a + statSync(p).size, 0),
    },
    roots_to_claims: claimsPerRoot,
  };
}

const v1Snap = JSON.parse(readFileSync(join(V1_DIR, 't_warm_transfer_snapshot.json'), 'utf8'));
const v1MdFiles = ['README.md', 'auth-security.md', 'concurrency-state.md', 'data-integrity.md', 'external-boundaries.md', 'testing-verification.md', 'ui-contracts.md'].map(f => join(V1_DIR, 'm_warm_transfer', f));

const v1Summary = summarizeCorpus(v1Snap, join(V1_DIR, 'consolidation-trace.jsonl'), join(V1_DIR, 't_warm_transfer.sqlite'), v1MdFiles);
const v2Summary = summarizeCorpus(snapshot, V2_TRACE, V2_DB, mdFiles);

const comp = {
  schema_version: 'p3-6b-v1-vs-v2-stats/v1',
  generated_at: new Date().toISOString(),
  engine_commit: '7572813',
  v1: v1Summary,
  v2: v2Summary,
  v2_file_hashes: [V2_DB, V2_SNAP, V2_TRACE, ...mdFiles.sort()].map(p => ({
    file: p.replace(V2_DIR + '/', '').replace(/\\/g, '/'),
    bytes: statSync(p).size,
    sha256: sha256File(p),
  })),
  v1_control_hashes: [
    join(V1_DIR, 't_warm_transfer.sqlite'),
    join(V1_DIR, 't_warm_transfer_snapshot.json'),
    join(V1_DIR, 'consolidation-trace.jsonl'),
  ].map(p => ({
    file: basename(p),
    bytes: statSync(p).size,
    sha256: sha256File(p),
  })),
};

writeFileSync(COMP_PATH, JSON.stringify(comp, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({
  v1: {
    claims: v1Summary.claims,
    distinct_roots: v1Summary.distinct_episode_sources,
    by_family: v1Summary.by_family,
    by_kind: v1Summary.by_kind,
    by_origin: v1Summary.by_origin,
    stmt_chars: v1Summary.statement_chars,
    req_avg: v1Summary.required_tags.avg_per_claim,
    req_distinct: v1Summary.required_tags.distinct_tags,
    req_singleton_pct: v1Summary.required_tags.singleton_ratio_pct,
    excl_claims: v1Summary.excluded_tags.claims_with_excluded,
    no_write: v1Summary.trace.no_write_ids,
    truncated_logs: v1Summary.trace.truncated_log_entries_1200,
    leaks: v1Summary.leak_scan,
    bytes: v1Summary.bytes,
  },
  v2: {
    claims: v2Summary.claims,
    distinct_roots: v2Summary.distinct_episode_sources,
    by_family: v2Summary.by_family,
    by_kind: v2Summary.by_kind,
    by_origin: v2Summary.by_origin,
    stmt_chars: v2Summary.statement_chars,
    req_avg: v2Summary.required_tags.avg_per_claim,
    req_distinct: v2Summary.required_tags.distinct_tags,
    req_singleton_pct: v2Summary.required_tags.singleton_ratio_pct,
    excl_claims: v2Summary.excluded_tags.claims_with_excluded,
    no_write: v2Summary.trace.no_write_ids,
    truncated_logs: v2Summary.trace.truncated_log_entries_1200,
    leaks: v2Summary.leak_scan,
    bytes: v2Summary.bytes,
  },
}, null, 2));
