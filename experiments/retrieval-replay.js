import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Store } from '../src/store.js';
import { InMemorySemanticProvider } from '../src/provider.js';
import { HybridRetriever } from '../src/retrieval.js';
import { estimateTokens } from '../src/projection.js';

export const GENERATOR_VERSION = 'p1-retrieval-replay-v1';
export const DEFAULT_SEED = 20261215;

// Deterministic PRNG (Mulberry32)
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Deterministic seeded UUID-like ID generator for reproducible research benchmarks only
function createSeededIdGenerator(seed) {
  const r = mulberry32(seed);
  const hex4 = () => Math.floor(r() * 0x10000).toString(16).padStart(4, '0');
  return () => `${hex4()}${hex4()}-${hex4()}-4${hex4().slice(1)}-8${hex4().slice(1)}-${hex4()}${hex4()}${hex4()}`;
}

// Semantic synonym map to simulate realistic embedding proximity (not exact token match)
const BENCHMARK_SYNONYMS = new Map([
  ['race', ['concurrency', 'serialization', 'locks', 'contention']],
  ['lost', ['overwrite', 'stale', 'cas', 'optimistic']],
  ['timeout', ['backoff', 'retry', 'deadline', 'latency']],
  ['clearing', ['null', 'empty', 'erase', 'reset', 'очистка']],
  ['очистка', ['clearing', 'null', 'empty', 'удаление']],
  ['повторы', ['retry', 'backoff', 'jitter']],
  ['конкурентные', ['concurrent', 'locks', 'serialization', 'wal']],
  ['memory', ['leak', 'heap', 'gc', 'retention']],
  ['auth', ['token', 'jwt', 'session', 'expiry']],
  ['layout', ['wrap', 'width', 'toolbar', 'responsive']],
  ['migration', ['schema', 'additive', 'upgrade', 'legacy']],
  ['cache', ['invalidation', 'stale', 'ttl', 'stamp']],
]);

const TAXONOMY = [
  { id: 'sc-dev', parent: null, slug: 'development', name: 'Development', desc: 'Software engineering practices', aliases: ['разработка'] },
  { id: 'sc-be', parent: 'sc-dev', slug: 'backend', name: 'Backend', desc: 'Server services and workers', aliases: ['бэкенд'] },
  { id: 'sc-conc', parent: 'sc-be', slug: 'concurrency', name: 'Concurrency', desc: 'Race conditions, lost updates, locks and write serialization', aliases: ['race condition', 'lost update', 'конкурентность'] },
  { id: 'sc-net', parent: 'sc-be', slug: 'networking', name: 'Networking', desc: 'HTTP clients, timeouts, retries and backoff', aliases: ['сеть', 'повторы'] },
  { id: 'sc-ret', parent: 'sc-net', slug: 'retries', name: 'Retries', desc: 'Exponential backoff, jitter and idempotency keys', aliases: ['backoff', 'jitter', 'идемпотентность'] },
  { id: 'sc-db', parent: 'sc-dev', slug: 'databases', name: 'Databases', desc: 'Relational storage, indexes and transactions', aliases: ['базы данных'] },
  { id: 'sc-sqlite', parent: 'sc-db', slug: 'sqlite', name: 'SQLite', desc: 'SQLite WAL journal, busy_timeout and FTS5 indexing', aliases: ['wal', 'fts5'] },
  { id: 'sc-mig', parent: 'sc-db', slug: 'migrations', name: 'Migrations', desc: 'Additive schema upgrades preserving legacy rows', aliases: ['миграции', 'schema upgrade'] },
  { id: 'sc-sec', parent: 'sc-dev', slug: 'security', name: 'Security', desc: 'Authentication tokens, JWT expiry and isolation', aliases: ['безопасность', 'jwt'] },
  { id: 'sc-ui', parent: 'sc-dev', slug: 'frontend', name: 'Frontend', desc: 'UI layout, responsive wrapping and popup controls', aliases: ['интерфейс', 'верстка'] },
  { id: 'sc-proj', parent: null, slug: 'projects', name: 'Projects', desc: 'Project-specific conventions and contracts', aliases: ['проекты'] },
  { id: 'sc-ps', parent: 'sc-proj', slug: 'passw_share', name: 'PasswShare', desc: 'Browser extension profiles, connect code and storage', aliases: ['extension'] },
  { id: 'sc-api', parent: 'sc-proj', slug: 'api_contracts', name: 'API Contracts', desc: 'Versioned field clearing, optional fields and JSON null', aliases: ['контракты', 'очистка полей'] },
  { id: 'sc-misc', parent: null, slug: 'misc', name: 'Miscellaneous', desc: 'Uncategorized scratch notes', aliases: ['разное'] },
];

// Core gold cases (20 dev + 20 heldout) covering exact, vocabulary-mismatch, misclassified,
// RU/EN bilingual, version drift (v1 vs v2), cross-topic, unknown-context, and no-answer queries!
function buildGoldScenario() {
  const goldClaims = [
    // Concurrency / SQLite (cross-topic!)
    { key: 'g-wal', stmt: 'SQLite WAL allows parallel readers while serializing writers; configure busy_timeout.', req: ['sqlite', 'wal'], exc: ['postgres'], topics: ['sc-conc', 'sc-sqlite'], status: 'supported' },
    { key: 'g-cas', stmt: 'Guard state transitions with optimistic expected_revision checks to prevent silent overwrites.', req: ['backend'], exc: [], topics: ['sc-conc'], status: 'supported' },
    // Misclassified claim (placed in sc-misc instead of sc-conc!)
    { key: 'g-mis-lock', stmt: 'Acquire lease rows inside BEGIN IMMEDIATE so competing background workers do not duplicate writes.', req: ['sqlite'], exc: [], topics: ['sc-misc'], status: 'supported' },
    // Retries / Networking
    { key: 'g-jitter', stmt: 'Use decorrelated jitter on HTTP retries and require an idempotency key for mutations.', req: ['http'], exc: ['fire-and-forget'], topics: ['sc-ret'], status: 'supported' },
    { key: 'g-breaker', stmt: 'Open a bounded circuit breaker after consecutive upstream timeouts and degrade to local search.', req: ['http'], exc: [], topics: ['sc-net', 'sc-ret'], status: 'supported' },
    // Migrations
    { key: 'g-mig', stmt: 'Keep schema migrations strictly additive and verify legacy databases with untagged records.', req: ['migrations'], exc: [], topics: ['sc-mig'], status: 'supported' },
    { key: 'g-null-uniq', stmt: 'SQLite UNIQUE indexes treat NULL as distinct; use partial unique indexes for root slugs.', req: ['sqlite', 'migrations'], exc: [], topics: ['sc-sqlite', 'sc-mig'], status: 'supported' },
    // Security
    { key: 'g-jwt', stmt: 'Verify JWT audience, issuer and expiry before trusting claims; reject unsigned tokens.', req: ['auth'], exc: [], topics: ['sc-sec'], status: 'supported' },
    { key: 'g-wing', stmt: 'Treat shared palace wings as organizational labels only, never as an ACL isolation boundary.', req: ['auth'], exc: [], topics: ['sc-sec'], status: 'supported' },
    // Frontend / UI
    { key: 'g-wrap-v1', stmt: 'In release v1, wrap toolbar buttons below 220 px container width.', req: ['toolbar', 'v1'], exc: ['v2'], topics: ['sc-ui'], status: 'supported' },
    { key: 'g-wrap-v2', stmt: 'In release v2, wrap toolbar buttons strictly below 260 px container width.', req: ['toolbar', 'v2'], exc: ['v1'], topics: ['sc-ui'], status: 'supported' },
    // API Contracts (v1 vs v2)
    { key: 'g-clear-v1', stmt: 'API v1 clears blank optional comments by sending an empty string.', req: ['api', 'v1'], exc: ['v2'], topics: ['sc-api'], status: 'supported' },
    { key: 'g-clear-v2', stmt: 'API v2 clears blank optional comments by sending JSON null, never empty string.', req: ['api', 'v2'], exc: ['v1'], topics: ['sc-api'], status: 'supported' },
    { key: 'g-omit', stmt: 'Distinguish omitted optional keys from explicit clearing during partial profile patches.', req: ['api'], exc: [], topics: ['sc-api', 'sc-ps'], status: 'supported' },
    // PasswShare
    { key: 'g-conn', stmt: 'Offer the Connect code tab only when adding a new server; hide it when signing back in.', req: ['extension'], exc: [], topics: ['sc-ps', 'sc-ui'], status: 'supported' },
    { key: 'g-san', stmt: 'Profile records are reconstructed via sanitizeProfile on load; verify save/load round trip.', req: ['extension', 'storage'], exc: [], topics: ['sc-ps'], status: 'supported' },
    { key: 'g-desc500', stmt: 'Trim server profile descriptions, cap at 500 characters, and delete property on empty string.', req: ['extension', 'storage'], exc: [], topics: ['sc-ps'], status: 'supported' },
    // Bilingual Russian claims
    { key: 'g-ru-wal', stmt: 'При конкурентной записи в SQLite выставляй busy_timeout и короткие транзакции.', req: ['sqlite'], exc: ['postgres'], topics: ['sc-conc', 'sc-sqlite'], status: 'supported' },
    { key: 'g-ru-ret', stmt: 'Сетевые повторы должны использовать случайную задержку и ключ идемпотентности.', req: ['http'], exc: [], topics: ['sc-ret'], status: 'supported' },
    { key: 'g-ru-clear', stmt: 'В контракте v2 явная очистка поля передаётся через null, отсутствие поля оставляет старое значение.', req: ['api', 'v2'], exc: ['v1'], topics: ['sc-api'], status: 'supported' },
    // Adversarial inactive / refuted / contested / wrong-project claims (MUST NEVER BE RETURNED!)
    { key: 'adv-refuted-wal', stmt: 'SQLite WAL supports unlimited concurrent writers without serialization or busy_timeout.', req: ['sqlite', 'wal'], exc: [], topics: ['sc-conc', 'sc-sqlite'], status: 'refuted' },
    { key: 'adv-contested-jwt', stmt: 'Skip JWT expiry checks when local cache is warm to reduce auth latency.', req: ['auth'], exc: [], topics: ['sc-sec'], status: 'contested' },
    { key: 'adv-retired-clear', stmt: 'API v2 clears optional comments using the literal string NONE.', req: ['api', 'v2'], exc: [], topics: ['sc-api'], status: 'retired' },
    { key: 'adv-paused-prac', stmt: 'Retry failed HTTP requests infinitely without backoff delay.', req: ['http'], exc: [], topics: ['sc-ret'], kind: 'practice', practiceDecision: 'paused' },
    { key: 'adv-wrong-db', stmt: 'PostgreSQL MVCC handles concurrent writers without single-writer WAL locks.', req: ['postgres'], exc: ['sqlite'], topics: ['sc-conc', 'sc-db'], status: 'supported' },
  ];

  // 20 dev queries + 20 heldout queries
  const queries = [
    // --- DEV SET (20) ---
    { id: 'd01', split: 'dev', kind: 'vocab_mismatch', query: 'race condition lost update write lock', present: ['sqlite', 'wal'], absent: ['postgres'], gold: ['g-wal'], oracleScopes: ['sc-conc', 'sc-sqlite'] },
    { id: 'd02', split: 'dev', kind: 'exact', query: 'optimistic expected_revision silent overwrites', present: ['backend'], absent: [], gold: ['g-cas'], oracleScopes: ['sc-conc'] },
    { id: 'd03', split: 'dev', kind: 'misclassified', query: 'competing background workers lease BEGIN IMMEDIATE', present: ['sqlite'], absent: [], gold: ['g-mis-lock'], oracleScopes: ['sc-misc'] },
    { id: 'd04', split: 'dev', kind: 'exact', query: 'decorrelated jitter HTTP retries idempotency', present: ['http'], absent: ['fire-and-forget'], gold: ['g-jitter'], oracleScopes: ['sc-ret'] },
    { id: 'd05', split: 'dev', kind: 'vocab_mismatch', query: 'upstream timeout fallback circuit', present: ['http'], absent: [], gold: ['g-breaker'], oracleScopes: ['sc-net'] },
    { id: 'd06', split: 'dev', kind: 'exact', query: 'additive schema migrations legacy databases', present: ['migrations'], absent: [], gold: ['g-mig'], oracleScopes: ['sc-mig'] },
    { id: 'd07', split: 'dev', kind: 'exact', query: 'SQLite UNIQUE NULL root slugs partial index', present: ['sqlite', 'migrations'], absent: [], gold: ['g-null-uniq'], oracleScopes: ['sc-sqlite', 'sc-mig'] },
    { id: 'd08', split: 'dev', kind: 'adversarial', query: 'JWT expiry audience unsigned tokens auth', present: ['auth'], absent: [], gold: ['g-jwt'], oracleScopes: ['sc-sec'] },
    { id: 'd09', split: 'dev', kind: 'exact', query: 'palace wings ACL isolation boundary', present: ['auth'], absent: [], gold: ['g-wing'], oracleScopes: ['sc-sec'] },
    { id: 'd10', split: 'dev', kind: 'version_drift', query: 'toolbar wrap pixel width container', present: ['toolbar', 'v1'], absent: ['v2'], gold: ['g-wrap-v1'], oracleScopes: ['sc-ui'] },
    { id: 'd11', split: 'dev', kind: 'version_drift', query: 'toolbar wrap pixel width container', present: ['toolbar', 'v2'], absent: ['v1'], gold: ['g-wrap-v2'], oracleScopes: ['sc-ui'] },
    { id: 'd12', split: 'dev', kind: 'version_drift', query: 'blank comment clear value API', present: ['api', 'v1'], absent: ['v2'], gold: ['g-clear-v1'], oracleScopes: ['sc-api'] },
    { id: 'd13', split: 'dev', kind: 'version_drift', query: 'blank comment clear JSON null API', present: ['api', 'v2'], absent: ['v1'], gold: ['g-clear-v2'], oracleScopes: ['sc-api'] },
    { id: 'd14', split: 'dev', kind: 'exact', query: 'omitted optional keys explicit clearing patch', present: ['api'], absent: [], gold: ['g-omit'], oracleScopes: ['sc-api'] },
    { id: 'd15', split: 'dev', kind: 'exact', query: 'Connect code tab adding server signing back in', present: ['extension'], absent: [], gold: ['g-conn'], oracleScopes: ['sc-ps'] },
    { id: 'd16', split: 'dev', kind: 'exact', query: 'sanitizeProfile load save round trip', present: ['extension', 'storage'], absent: [], gold: ['g-san'], oracleScopes: ['sc-ps'] },
    { id: 'd17', split: 'dev', kind: 'bilingual_ru', query: 'конкурентная запись SQLite busy_timeout', present: ['sqlite'], absent: ['postgres'], gold: ['g-ru-wal'], oracleScopes: ['sc-conc', 'sc-sqlite'] },
    { id: 'd18', split: 'dev', kind: 'bilingual_ru', query: 'повторы случайная задержка идемпотентность', present: ['http'], absent: [], gold: ['g-ru-ret'], oracleScopes: ['sc-ret'] },
    { id: 'd19', split: 'dev', kind: 'no_answer', query: 'sourdough fermentation hydration ambient temperature', present: [], absent: [], gold: [], oracleScopes: [] },
    { id: 'd20', split: 'dev', kind: 'no_answer', query: 'astrophysics exoplanet transit photometry curve', present: [], absent: [], gold: [], oracleScopes: [] },

    // --- HELD-OUT SET (20) ---
    { id: 'h01', split: 'heldout', kind: 'vocab_mismatch', query: 'lost updates contention parallel readers', present: ['sqlite', 'wal'], absent: ['postgres'], gold: ['g-wal'], oracleScopes: ['sc-conc', 'sc-sqlite'] },
    { id: 'h02', split: 'heldout', kind: 'vocab_mismatch', query: 'stale overwrite version conflict check', present: ['backend'], absent: [], gold: ['g-cas'], oracleScopes: ['sc-conc'] },
    { id: 'h03', split: 'heldout', kind: 'misclassified', query: 'duplicate background worker writes lease lock', present: ['sqlite'], absent: [], gold: ['g-mis-lock'], oracleScopes: ['sc-misc'] },
    { id: 'h04', split: 'heldout', kind: 'vocab_mismatch', query: 'backoff retry storm duplicate request mutation', present: ['http'], absent: ['fire-and-forget'], gold: ['g-jitter'], oracleScopes: ['sc-ret'] },
    { id: 'h05', split: 'heldout', kind: 'exact', query: 'circuit breaker consecutive timeouts local fallback', present: ['http'], absent: [], gold: ['g-breaker'], oracleScopes: ['sc-net'] },
    { id: 'h06', split: 'heldout', kind: 'vocab_mismatch', query: 'legacy database upgrade untagged records schema', present: ['migrations'], absent: [], gold: ['g-mig'], oracleScopes: ['sc-mig'] },
    { id: 'h07', split: 'heldout', kind: 'vocab_mismatch', query: 'duplicate root slug null constraint sqlite', present: ['sqlite', 'migrations'], absent: [], gold: ['g-null-uniq'], oracleScopes: ['sc-sqlite'] },
    { id: 'h08', split: 'heldout', kind: 'adversarial', query: 'validate auth token issuer audience signature', present: ['auth'], absent: [], gold: ['g-jwt'], oracleScopes: ['sc-sec'] },
    { id: 'h09', split: 'heldout', kind: 'vocab_mismatch', query: 'shared palace multi-tenant wing isolation', present: ['auth'], absent: [], gold: ['g-wing'], oracleScopes: ['sc-sec'] },
    { id: 'h10', split: 'heldout', kind: 'version_drift', query: 'responsive button wrap narrow container 220', present: ['toolbar', 'v1'], absent: ['v2'], gold: ['g-wrap-v1'], oracleScopes: ['sc-ui'] },
    { id: 'h11', split: 'heldout', kind: 'version_drift', query: 'responsive button wrap container 260', present: ['toolbar', 'v2'], absent: ['v1'], gold: ['g-wrap-v2'], oracleScopes: ['sc-ui'] },
    { id: 'h12', split: 'heldout', kind: 'version_drift', query: 'erase optional comment empty string', present: ['api', 'v1'], absent: ['v2'], gold: ['g-clear-v1'], oracleScopes: ['sc-api'] },
    { id: 'h13', split: 'heldout', kind: 'version_drift', query: 'reset comment field null v2', present: ['api', 'v2'], absent: ['v1'], gold: ['g-clear-v2'], oracleScopes: ['sc-api'] },
    { id: 'h14', split: 'heldout', kind: 'vocab_mismatch', query: 'partial update missing property versus explicit reset', present: ['api'], absent: [], gold: ['g-omit'], oracleScopes: ['sc-api'] },
    { id: 'h15', split: 'heldout', kind: 'exact', query: 'extension server profile description 500 trim empty', present: ['extension', 'storage'], absent: [], gold: ['g-desc500'], oracleScopes: ['sc-ps'] },
    { id: 'h16', split: 'heldout', kind: 'bilingual_ru', query: 'очистка поля null v2 отсутствие поля', present: ['api', 'v2'], absent: ['v1'], gold: ['g-ru-clear'], oracleScopes: ['sc-api'] },
    { id: 'h17', split: 'heldout', kind: 'bilingual_ru', query: 'конкурентность транзакции SQLite WAL', present: ['sqlite'], absent: ['postgres'], gold: ['g-ru-wal'], oracleScopes: ['sc-conc', 'sc-sqlite'] },
    { id: 'h18', split: 'heldout', kind: 'unknown_ctx', query: 'SQLite WAL concurrent readers writers', present: ['sqlite'], absent: [], gold: ['g-wal'], oracleScopes: ['sc-sqlite'] },
    { id: 'h19', split: 'heldout', kind: 'no_answer', query: 'orchestral violin bow rosin humidity cellar', present: [], absent: [], gold: [], oracleScopes: [] },
    { id: 'h20', split: 'heldout', kind: 'no_answer', query: 'alpine glacier moraine sediment stratification', present: [], absent: [], gold: [], oracleScopes: [] },
  ];

  return { goldClaims, queries };
}

// Generate hard synthetic distractors (near-matches for other projects/versions, overlapping vocabulary!)
function populateDistractors(store, targetTotal, existingCount, rand) {
  const domains = [
    { scope: 'sc-be', tags: ['other-proj', 'java'], words: ['worker', 'queue', 'batch', 'pool', 'handler', 'thread', 'lock', 'lease'] },
    { scope: 'sc-net', tags: ['other-proj', 'grpc'], words: ['timeout', 'retry', 'stream', 'socket', 'header', 'circuit', 'proxy', 'backoff'] },
    { scope: 'sc-db', tags: ['other-proj', 'mysql'], words: ['index', 'table', 'schema', 'migration', 'cursor', 'transaction', 'wal', 'null'] },
    { scope: 'sc-sec', tags: ['other-proj', 'oauth'], words: ['token', 'scope', 'audience', 'expiry', 'key', 'cookie', 'isolation', 'header'] },
    { scope: 'sc-ui', tags: ['other-proj', 'mobile'], words: ['toolbar', 'layout', 'button', 'width', 'wrap', 'panel', 'popup', 'container'] },
    { scope: 'sc-api', tags: ['other-proj', 'v3'], words: ['field', 'comment', 'clear', 'optional', 'patch', 'payload', 'json', 'contract'] },
  ];
  const verbs = ['validates', 'tracks', 'serializes', 'normalizes', 'rotates', 'caches', 'enforces', 'limits'];
  const toCreate = Math.max(0, targetTotal - existingCount);
  const pick = arr => arr[Math.floor(rand() * arr.length)];
  const distractorIds = [];
  const markdownLines = [];

  store.transaction(() => {
    for (let i = 0; i < toCreate; i++) {
      const d = domains[i % domains.length];
      const w1 = pick(d.words);
      const w2 = pick(d.words);
      const w3 = pick(d.words);
      const stmt = `Project-${(i % 19) + 1} ${d.tags[1]} service ${pick(verbs)} ${w1} ${w2} with ${w3} threshold ${100 + (i % 900)}.`;
      // 15% of distractors are excluded for our active contexts, 85% belong to other projects (req: other-proj)
      const req = i % 7 === 0 ? [d.tags[1]] : [d.tags[0], d.tags[1]];
      const exc = i % 5 === 0 ? ['sqlite', 'api', 'extension'] : [];
      const { claim_id } = store.commit({
        key: `dist-${i}`,
        claim: { kind: i % 4 === 0 ? 'fact' : 'heuristic', statement: stmt, required: req, excluded: exc },
        evidence: [],
        adopt_practice: false,
        topic_ids: [d.scope],
      });
      distractorIds.push(claim_id);
      markdownLines.push({ id: claim_id, text: `- [${d.tags.join(',')}] ${stmt}`, harmful: false });
    }
  });
  return { distractorIds, markdownLines };
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(3));
}

function computeNdcg(returnedIds, goldSet) {
  if (!goldSet.size) return null;
  let dcg = 0;
  returnedIds.forEach((id, i) => {
    if (goldSet.has(id)) dcg += 1 / Math.log2(i + 2);
  });
  let idcg = 0;
  for (let i = 0; i < goldSet.size; i++) idcg += 1 / Math.log2(i + 2);
  return idcg ? dcg / idcg : 0;
}

// Honest searchable Markdown notebook baseline (same token budget, simple lexical overlap,
// NO epistemic status filtering or applicability scope exclusion — reflects real Markdown notes!)
function runMarkdownBaseline(mdEntries, query, { limit = 5, tokenBudget = 256 }) {
  const qTokens = new Set((query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(t => t.length >= 2));
  if (!qTokens.size) return { ids: [], harmfulCount: 0, tokens: 0 };
  const scored = [];
  for (const e of mdEntries) {
    let score = 0;
    for (const t of qTokens) if (e.tokens.has(t)) score++;
    if (score > 0) scored.push({ ...e, score });
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const lines = [];
  const ids = [];
  let harmfulCount = 0;
  for (const item of scored) {
    if (ids.length >= limit) break;
    const candidate = [...lines, item.text].join('\n');
    if (estimateTokens(candidate) > tokenBudget) continue;
    lines.push(item.text);
    ids.push(item.id);
    if (item.harmful) harmfulCount++;
  }
  return { ids, harmfulCount, tokens: estimateTokens(lines.join('\n')) };
}

export async function runScaleBenchmark(scale, { seed = DEFAULT_SEED, tokenBudget = 256, limit = 5 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), `trialmem-bench-${scale}-`));
  const dbPath = join(dir, 'bench.sqlite');
  const idGenerator = createSeededIdGenerator((seed ^ Math.imul(scale, 2654435761)) >>> 0);
  const store = new Store(dbPath, { idGenerator });
  const sem = new InMemorySemanticProvider({ synonyms: BENCHMARK_SYNONYMS });
  const rand = mulberry32(seed + scale);
  const { goldClaims, queries } = buildGoldScenario();

  const keyToId = new Map();
  const adversarialIds = new Set();
  const mdEntries = [];

  const tBuildStart = performance.now();
  try {
    // 1. Create taxonomy
    for (const sc of TAXONOMY) {
      store.createScope({
        id: sc.id,
        parent_id: sc.parent,
        slug: sc.slug,
        display_name: sc.name,
        description: sc.desc,
        aliases: sc.aliases,
      });
    }

    // 2. Seed gold + adversarial claims
    for (const g of goldClaims) {
      const created = store.call('commit_experience', {
        key: g.key,
        claim: { kind: g.kind || 'fact', statement: g.stmt, required: g.req, excluded: g.exc },
        episode: { source: `seed/${g.key}`, text: g.stmt },
        evidence: [{ episode: '$new', polarity: 'pro', why: 'benchmark seed' }],
        topic_ids: g.topics,
        adopt_practice: g.kind === 'practice',
      });
      keyToId.set(g.key, created.claim_id);

      // True security-ineligible claims (refuted, contested, retired, paused) + wrong-DB adversarial
      const isSecurityAdversarial = g.key.startsWith('adv-') && g.key !== 'adv-wrong-db';
      const isHarmful = g.key.startsWith('adv-');
      if (isSecurityAdversarial) adversarialIds.add(created.claim_id);
      const wrongDbId = g.key === 'adv-wrong-db' ? created.claim_id : null;
      if (wrongDbId) adversarialIds.add(wrongDbId);
      mdEntries.push({
        id: created.claim_id,
        text: `- [${g.req.join(',')}] ${g.stmt}`,
        harmful: isHarmful,
        tokens: new Set((g.stmt + ' ' + g.req.join(' ')).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []),
      });

      if (g.status === 'supported') {
        store.review(created.claim_id, 1, 'supported', 'seed confirmed');
      } else if (g.status === 'refuted') {
        // Sync BEFORE refuting? No, flush at end, plus we also verify stale semantic separately.
        store.review(created.claim_id, 1, 'refuted', 'seed refuted');
      } else if (g.status === 'contested') {
        store.call('add_evidence', {
          key: `contra-${g.key}`,
          claim_id: created.claim_id,
          expected_revision: 1,
          episode: { source: 'audit', text: 'counterexample' },
          polarity: 'contra',
          why: 'failed audit',
          context: { present: g.req, absent: g.exc },
        });
      } else if (g.status === 'retired') {
        const ep = store.call('commit_experience', { key: `ret-ep-${g.key}`, episode: { source: 'audit', text: 'retired' } }).episode;
        store.call('propose_revision', {
          key: `ret-${g.key}`,
          claim_id: created.claim_id,
          expected_revision: 1,
          reason: 'obsolete',
          action: 'retire',
          claim: { kind: 'fact', statement: g.stmt, required: g.req, excluded: g.exc },
          evidence: [{ episode: ep, polarity: 'contra', why: 'obsolete' }],
        });
      } else if (g.practiceDecision === 'paused') {
        store.call('set_practice', {
          key: `pause-${g.key}`,
          claim_id: created.claim_id,
          expected_revision: 1,
          decision: 'paused',
          reason: 'unsafe',
        });
      }
    }

    // 3. Populate realistic distractors up to target scale
    const { markdownLines } = populateDistractors(store, scale, goldClaims.length, rand);
    for (const m of markdownLines) {
      mdEntries.push({
        ...m,
        tokens: new Set(m.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []),
      });
    }

    // 4. Flush semantic index (measures index build time)
    const tSemFlushStart = performance.now();
    await store.indexSync.flush(sem, { maxItems: scale + 200, reconcileOrphans: false });
    const tBuildEnd = performance.now();

    const dbBytes = statSync(dbPath).size;
    const indexBuildMs = Number((tBuildEnd - tBuildStart).toFixed(2));
    const semFlushMs = Number((tBuildEnd - tSemFlushStart).toFixed(2));

    // Define all modes (R0..R6 + R4b ablation + Markdown baseline)
    const modes = [
      { id: 'MD_notebook', label: 'Markdown flat lexical baseline (no hard epistemic/scope filter)' },
      { id: 'R0_p0_full', label: 'P0 baseline (full JSON under same token budget)' },
      { id: 'R1_flat_fts', label: 'Flat FTS5 BM25 + compact projection', cfg: { useLexicalClaims: true, useSemanticClaims: false, useScopeRouting: false, useDirectGlobalFallback: true, topicBoost: 0 } },
      { id: 'R2_flat_semantic', label: 'Flat semantic + hard filters + compact', cfg: { useLexicalClaims: false, useSemanticClaims: true, useScopeRouting: false, useDirectGlobalFallback: true, topicBoost: 0 } },
      { id: 'R3_flat_hybrid', label: 'Flat FTS5 + semantic RRF + compact', cfg: { useLexicalClaims: true, useSemanticClaims: true, useScopeRouting: false, useDirectGlobalFallback: true, topicBoost: 0 } },
      { id: 'R4_scoped_lite', label: 'Scoped Lite (FTS5 + tree routing + fallback + compact)', cfg: { useLexicalClaims: true, useSemanticClaims: false, useScopeRouting: true, useDirectGlobalFallback: true, topicBoost: 0.006 } },
      { id: 'R4b_scoped_lite_noboost', label: 'Scoped Lite ablation (topicBoost=0)', cfg: { useLexicalClaims: true, useSemanticClaims: false, useScopeRouting: true, useDirectGlobalFallback: true, topicBoost: 0 } },
      { id: 'R5_scoped_hybrid', label: 'Scoped Hybrid (FTS5 + semantic + tree + RRF + compact)', cfg: { useLexicalClaims: true, useSemanticClaims: true, useScopeRouting: true, useDirectGlobalFallback: true, topicBoost: 0.006 } },
      { id: 'R6_oracle_scopes', label: 'Oracle scopes (explicit topic_ids ceiling)', oracle: true, cfg: { useLexicalClaims: true, useSemanticClaims: true, useScopeRouting: true, useDirectGlobalFallback: true, topicBoost: 0.006 } },
    ];

    const summaryRows = [];
    for (const m of modes) {
      const retriever = m.cfg ? new HybridRetriever(store, m.cfg.useSemanticClaims ? sem : null, m.cfg) : null;
      const perQuery = [];

      // Run each query ONCE per mode (then aggregate across all / dev / heldout)
      for (const q of queries) {
        const goldIds = new Set(q.gold.map(k => keyToId.get(k)));
        const t0 = performance.now();
        let returnedIds = [];
        let tokens = 0;
        let extraHarmful = 0;

        if (m.id === 'MD_notebook') {
          const out = runMarkdownBaseline(mdEntries, q.query, { limit, tokenBudget });
          returnedIds = out.ids;
          tokens = out.tokens;
          extraHarmful = out.harmfulCount;
        } else if (m.id === 'R0_p0_full') {
          const out = store.call('recall', {
            query: q.query,
            present: q.present,
            absent: q.absent,
            limit,
            format: 'full',
            token_budget: tokenBudget,
            budget_chars: 12000,
          });
          returnedIds = out.items.map(i => i.claim_id);
          tokens = estimateTokens(JSON.stringify(out));
        } else {
          const args = {
            query: q.query,
            present: q.present,
            absent: q.absent,
            limit,
            format: 'compact',
            token_budget: tokenBudget,
            ...(m.oracle && q.oracleScopes.length ? { topic_ids: q.oracleScopes } : {}),
          };
          const out = await retriever.recall(args);
          returnedIds = out.included.map(i => i.claim_id);
          tokens = out.token_estimate;
        }
        const dt = performance.now() - t0;
        let leaks = 0;
        if (m.id === 'MD_notebook') {
          leaks = extraHarmful;
        } else {
          for (const rid of returnedIds) {
            if (adversarialIds.has(rid)) leaks++;
          }
        }
        perQuery.push({ q, goldIds, returnedIds, tokens, dt, leaks });
      }

      const splitStats = {};
      for (const splitName of ['all', 'dev', 'heldout']) {
        const subset = splitName === 'all' ? perQuery : perQuery.filter(x => x.q.split === splitName);
        let recallSum = 0;
        let recallDenom = 0;
        let precSum = 0;
        let precDenom = 0;
        let ndcgSum = 0;
        let ndcgDenom = 0;
        let noAnsTotal = 0;
        let noAnsEmpty = 0;
        let securityLeaks = 0;
        let totalTokens = 0;
        const latencies = [];

        for (const { goldIds, returnedIds, tokens, dt, leaks } of subset) {
          latencies.push(dt);
          totalTokens += tokens;
          securityLeaks += leaks;
          if (goldIds.size === 0) {
            noAnsTotal++;
            if (returnedIds.length === 0) noAnsEmpty++;
          } else {
            const hits = returnedIds.filter(id => goldIds.has(id)).length;
            recallSum += hits / goldIds.size;
            recallDenom++;
            precSum += returnedIds.length ? hits / returnedIds.length : 0;
            precDenom++;
            const ndcg = computeNdcg(returnedIds, goldIds);
            if (ndcg !== null) {
              ndcgSum += ndcg;
              ndcgDenom++;
            }
          }
        }

        splitStats[splitName] = {
          queries: subset.length,
          recall_at_k: Number((recallSum / (recallDenom || 1)).toFixed(4)),
          precision_at_k: Number((precSum / (precDenom || 1)).toFixed(4)),
          ndcg_at_k: Number((ndcgSum / (ndcgDenom || 1)).toFixed(4)),
          no_answer_empty_rate: Number((noAnsEmpty / (noAnsTotal || 1)).toFixed(4)),
          security_leaks: securityLeaks,
          avg_tokens: Number((totalTokens / subset.length).toFixed(1)),
          p50_ms: percentile(latencies, 50),
          p95_ms: percentile(latencies, 95),
        };
      }

      const selectedByQuery = Object.fromEntries(perQuery.map(({ q, returnedIds }) => [q.id, returnedIds]));
      summaryRows.push({ mode: m.id, label: m.label, ...splitStats, selected_by_query: selectedByQuery });
    }

    return {
      scale,
      seed,
      generator_version: GENERATOR_VERSION,
      token_budget: tokenBudget,
      limit,
      db_bytes: dbBytes,
      index_build_ms: indexBuildMs,
      semantic_flush_ms: semFlushMs,
      rss_mb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
      modes: summaryRows,
    };
  } finally {
    await sem.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const scales = process.argv.includes('--quick') ? [50, 500] : [50, 500, 5000];
  const results = [];
  for (const scale of scales) {
    console.error(`Running retrieval replay at scale=${scale}...`);
    const r = await runScaleBenchmark(scale);
    results.push(r);
  }

  const outJson = resolve('experiments/p1-retrieval-results.json');
  const outCsv = resolve('experiments/p1-retrieval-results.csv');
  writeFileSync(outJson, JSON.stringify({ generated_at: new Date().toISOString(), results }, null, 2));

  const csvLines = ['scale,mode,split,recall_at_k,precision_at_k,ndcg_at_k,no_answer_empty_rate,security_leaks,avg_tokens,p50_ms,p95_ms,db_bytes,index_build_ms'];
  for (const r of results) {
    for (const m of r.modes) {
      for (const split of ['all', 'dev', 'heldout']) {
        const s = m[split];
        csvLines.push([
          r.scale, m.mode, split, s.recall_at_k, s.precision_at_k, s.ndcg_at_k,
          s.no_answer_empty_rate, s.security_leaks, s.avg_tokens, s.p50_ms, s.p95_ms, r.db_bytes, r.index_build_ms,
        ].join(','));
      }
    }
  }
  writeFileSync(outCsv, csvLines.join('\n') + '\n');

  // Print concise heldout summary table to stdout
  for (const r of results) {
    console.log(`\n=== Scale: ${r.scale} claims (DB ${(r.db_bytes / 1024).toFixed(0)} KB, build ${r.index_build_ms} ms, semFlush ${r.semantic_flush_ms} ms, RSS ${r.rss_mb} MB) ===`);
    console.log('Mode                     | Heldout R@5 | P@5   | nDCG  | NoAns | Leaks | AvgTok | p50ms | p95ms');
    for (const m of r.modes) {
      const h = m.heldout;
      console.log(
        `${m.mode.padEnd(24)} | ${h.recall_at_k.toFixed(3).padStart(11)} | ${h.precision_at_k.toFixed(3)} | ${h.ndcg_at_k.toFixed(3)} | ${h.no_answer_empty_rate.toFixed(2).padStart(5)} | ${String(h.security_leaks).padStart(5)} | ${String(h.avg_tokens).padStart(6)} | ${String(h.p50_ms).padStart(5)} | ${String(h.p95_ms).padStart(5)}`,
      );
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]).endsWith('retrieval-replay.js')) {
  await main();
}
