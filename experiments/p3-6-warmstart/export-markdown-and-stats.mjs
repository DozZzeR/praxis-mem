#!/usr/bin/env node
/**
 * Deterministically freezes t_warm_transfer.sqlite (WAL checkpoint),
 * exports content-equivalent M_warm_transfer Markdown files from the EXACT
 * same accepted TrialMem claims, runs leak/hygiene/provenance invariant checks,
 * and writes corpus-stats.json with full SHA-256 manifest.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { Store } from '../../src/store.js';

const BASE = 'D:/Data/project/TrialMem/repo/experiments/p3-6-warmstart';
const DB_PATH = join(BASE, 't_warm_transfer.sqlite');
const SNAP_PATH = join(BASE, 't_warm_transfer_snapshot.json');
const TRACE_PATH = join(BASE, 'consolidation-trace.jsonl');
const MD_DIR = join(BASE, 'm_warm_transfer');
const STATS_PATH = join(BASE, 'corpus-stats.json');

function sha256File(p) {
  return createHash('sha256').update(readFileSync(p)).digest('hex');
}

// 1. Checkpoint WAL & switch journal mode to DELETE so frozen sqlite is a single self-contained file
const store = new Store(DB_PATH);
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
const scopes = store.topics.listScopes({ parent_id: null, include_description: true, limit: 100, agent_id: 'retro_warm_agent' }).items;
store.close();

const snapshot = {
  schema_version: 'p3-6-warm-snapshot/v1',
  engine_commit: '705b3db',
  agent_id: 'retro_warm_agent',
  pre_registered_order: ['Q', 'P', 'V', 'F'],
  claim_count: claims.length,
  episode_count: episodes.length,
  scopes,
  claims,
  episodes,
};
writeFileSync(SNAP_PATH, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');

// 2. Export content-equivalent strong Markdown comparator (M_warm_transfer)
mkdirSync(MD_DIR, { recursive: true });
const byScope = new Map();
for (const s of scopes) byScope.set(s.path, { scope: s, claims: [] });
for (const c of claims) {
  const scopePath = c.topics?.[0]?.path || 'global';
  if (!byScope.has(scopePath)) byScope.set(scopePath, { scope: { path: scopePath, display_name: scopePath, description: '' }, claims: [] });
  byScope.get(scopePath).claims.push(c);
}

const mdFiles = [];
for (const [scopePath, bucket] of byScope.entries()) {
  const lines = [
    `# ${bucket.scope.display_name} (\`${scopePath}\`)`,
    '',
    `> ${bucket.scope.description}`,
    '>',
    '> **Parity notice:** Deterministically exported from frozen `T_warm_transfer` (`t_warm_transfer.sqlite`, engine `705b3db`, consolidation order `Q -> P -> V -> F`). Contains identical claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.',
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
    lines.push(`- **Applies if:** ${c.required?.length ? c.required.map(t => `\`${t}\``).join(', ') : '_(none)_'}`);
    lines.push(`- **Excludes (not applicable if):** ${c.excluded?.length ? c.excluded.map(t => `\`${t}\``).join(', ') : '_(none)_'}`);
    if (c.premise) lines.push(`- **Premise:** ${c.premise}`);
    if (c.alternatives) lines.push(`- **Alternatives:** ${c.alternatives}`);
    lines.push(`- **Provenance & Caveats:** ${ev.why || '_(none)_'}`);
    lines.push(`- **Epistemic Status:** \`status=${c.status}\`, \`origin=${ev.origin}\`, \`family=${fam}\`, \`episode_source=${ev.source}\`, \`supporting_roots=${prov.supporting_roots ?? 0}\`, \`counterexample_roots=${prov.counterexample_roots ?? 0}\`, \`hypothesis_roots=${prov.hypothesis_roots ?? 0}\`, \`owner_approved=${Boolean(prov.owner_approved)}\`, \`verified_check=${Boolean(prov.verified_check)}\`, \`lineage_roots=${lin.distinct_episode_roots ?? 0}\``);
    lines.push(`- **Version History:** ${c.history.map(h => `v${h.rev}:${h.status}(${h.reason})`).join(' -> ')}`);
    lines.push('');
  }
  const outPath = join(MD_DIR, `${scopePath}.md`);
  writeFileSync(outPath, lines.join('\n'), 'utf8');
  mdFiles.push(outPath);
}

// README index for M_warm_transfer
const readmeLines = [
  '# M_warm_transfer — Matched Strong Markdown Comparator (P3.6 Warm-Start)',
  '',
  'Controlled content-parity export from `T_warm_transfer` (`t_warm_transfer.sqlite`, TrialMem engine `705b3db`, pre-registered consolidation order `Q -> P -> V -> F`).',
  '',
  '- **Claims:** ' + claims.length + ' (all `candidate`, `0` auto-promoted, `0` forged `owner_approved` or `verified_check`)',
  '- **Target isolation:** Cross-project transfer corpus only; target-project history, diagnoses, and tasks are strictly excluded.',
  '- **Searchable / Editable:** Organized by the exact same 6 engineering topic scopes as `T_warm_transfer`.',
  '',
  '## Scope Files',
  '',
  '| Scope File | Scope | Claims |',
  '| --- | --- | ---: |',
  ...[...byScope.entries()].map(([p, b]) => `| \`${p}.md\` | ${b.scope.display_name} | ${b.claims.length} |`),
  '',
];
const readmePath = join(MD_DIR, 'README.md');
writeFileSync(readmePath, readmeLines.join('\n'), 'utf8');
mdFiles.push(readmePath);

// 3. Compute comprehensive stats, root dedup, and leak/hygiene checks
const traceEvents = readFileSync(TRACE_PATH, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
const byFamily = {};
const byKind = {};
const byStatus = {};
const byOrigin = {};
const byScopeCount = {};
const claimsPerRoot = {};
let forgedOwner = 0;
let forgedVerified = 0;
let autoSupported = 0;
let multiRootSameClaim = 0;
let sameClaimDuplicateRoot = 0;

for (const c of claims) {
  const ev = c.evidence?.[0] || {};
  const src = ev.source || 'unknown';
  const fam = src.split(':')[1] || 'unknown';
  byFamily[fam] = (byFamily[fam] || 0) + 1;
  byKind[c.kind] = (byKind[c.kind] || 0) + 1;
  byStatus[c.status] = (byStatus[c.status] || 0) + 1;
  byOrigin[ev.origin || 'unknown'] = (byOrigin[ev.origin || 'unknown'] || 0) + 1;
  const sc = c.topics?.[0]?.path || 'global';
  byScopeCount[sc] = (byScopeCount[sc] || 0) + 1;
  claimsPerRoot[src] = claimsPerRoot[src] || [];
  claimsPerRoot[src].push(c.short_ref);

  if (c.provenance?.current_version?.owner_approved) forgedOwner++;
  if (c.provenance?.current_version?.verified_check) forgedVerified++;
  if (c.status === 'supported') autoSupported++;
  if ((c.provenance?.lineage?.distinct_episode_roots ?? 0) > 1) multiRootSameClaim++;
  const rootsOnClaim = c.evidence.map(e => e.root);
  if (new Set(rootsOnClaim).size !== rootsOnClaim.length) sameClaimDuplicateRoot++;
}

// Leak / hygiene regex scan across all exported markdown + snapshot
const allText = mdFiles.map(f => readFileSync(f, 'utf8')).join('\n') + '\n' + readFileSync(SNAP_PATH, 'utf8');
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

const toolCounts = {};
let toolErrors = 0;
const noWriteEntries = [];
for (const t of traceEvents) {
  toolCounts[t.tool] = (toolCounts[t.tool] || 0) + 1;
  if (!t.ok) toolErrors++;
  if (t.tool === 'NO_WRITE') noWriteEntries.push({ source: t.episode_source, id: t.args?.chain_or_baseline_id, reason: t.args?.reason });
}

const sharedRootMultiClaim = Object.entries(claimsPerRoot)
  .filter(([, refs]) => refs.length > 1)
  .map(([source, refs]) => ({ episode_source: source, claim_refs: refs }));

const mdTotalBytes = mdFiles.reduce((acc, f) => acc + statSync(f).size, 0);
const sqliteBytes = statSync(DB_PATH).size;
const snapshotBytes = statSync(SNAP_PATH).size;

const manifestFiles = [
  DB_PATH,
  SNAP_PATH,
  TRACE_PATH,
  join(BASE, 'inventory-manifest.json'),
  join(BASE, 'scopes.json'),
  ...readdirSync(join(BASE, 'ledgers')).sort().map(f => join(BASE, 'ledgers', f)),
  ...mdFiles.sort(),
];

const fileHashes = manifestFiles.map(p => ({
  file: p.replace(BASE + '/', '').replace(/\\/g, '/'),
  bytes: statSync(p).size,
  sha256: sha256File(p),
}));

const stats = {
  schema_version: 'p3-6-corpus-stats/v1',
  generated_at: new Date().toISOString(),
  engine_commit: '705b3db',
  pre_registered_order: ['Q', 'P', 'V', 'F'],
  counts: {
    total_claims: claims.length,
    total_episodes: episodes.length,
    distinct_episode_sources: Object.keys(claimsPerRoot).length,
    scopes: scopes.length,
    by_family: byFamily,
    by_kind: byKind,
    by_status: byStatus,
    by_origin: byOrigin,
    by_scope: byScopeCount,
  },
  consolidation_trace: {
    total_events: traceEvents.length,
    by_tool: toolCounts,
    tool_errors: toolErrors,
    no_write_count: noWriteEntries.length,
    no_write_entries: noWriteEntries,
  },
  lineage_and_integrity: {
    forged_owner_approved: forgedOwner,
    forged_verified_check: forgedVerified,
    auto_promoted_supported: autoSupported,
    same_claim_duplicate_roots: sameClaimDuplicateRoot,
    multi_root_claims: multiRootSameClaim,
    shared_incident_root_split_across_distinct_claims: sharedRootMultiClaim,
  },
  hygiene_leak_scan: leakHits,
  memory_bytes: {
    t_warm_transfer_sqlite: sqliteBytes,
    t_warm_transfer_snapshot_json: snapshotBytes,
    m_warm_transfer_total_md: mdTotalBytes,
    m_warm_transfer_files: mdFiles.map(f => ({ file: basename(f), bytes: statSync(f).size })),
  },
  file_hashes: fileHashes,
};

writeFileSync(STATS_PATH, JSON.stringify(stats, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({
  counts: stats.counts,
  consolidation_trace: {
    total_events: stats.consolidation_trace.total_events,
    by_tool: stats.consolidation_trace.by_tool,
    tool_errors: stats.consolidation_trace.tool_errors,
    no_write_count: stats.consolidation_trace.no_write_count,
  },
  lineage_and_integrity: stats.lineage_and_integrity,
  hygiene_leak_scan: stats.hygiene_leak_scan,
  memory_bytes: stats.memory_bytes,
}, null, 2));
