import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runClaudeSubject } from '../src/claude-subject.js';

const trialmemServerScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const mdServerScript = fileURLToPath(new URL('../scripts/markdown-memory-server.js', import.meta.url));

const args = process.argv.slice(2);
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'sonnet';
const repeatsIdx = args.indexOf('--repeats');
const repeats = repeatsIdx >= 0 ? Math.max(1, Number(args[repeatsIdx + 1]) || 1) : 1;
const modesIdx = args.indexOf('--modes');
const allModes = ['N', 'M_passive', 'M_agent', 'P', 'P_oracle', 'S', 'A'];
const selectedModes = modesIdx >= 0
  ? args[modesIdx + 1].split(',').map(s => s.trim()).filter(Boolean)
  : allModes;
const effort = 'low';

// ---------------------------------------------------------------------------
// 1. Frozen Synthetic Knowledge Base (mirrored fairly in TrialMem & Markdown)
// ---------------------------------------------------------------------------
function seedFrozenKnowledge(dbPath, mdDir) {
  const store = new Store(dbPath);
  const scInt = store.createScope({ id: 'sc-int', slug: 'integrations', description: 'External webhook and API integration conventions' });
  const scKestrel = store.createScope({ id: 'sc-kestrel', parent_id: scInt.id, slug: 'kestrel', description: 'Kestrel webhook signing and retry policies', aliases: ['kestrel webhook'] });
  const scComp = store.createScope({ id: 'sc-comp', slug: 'compliance', description: 'Regulatory audit and archive controls' });
  // Vocabulary mismatch: "Pelican" is ONLY in scope metadata, NOT in the claim statement!
  const scVault = store.createScope({
    id: 'sc-vault',
    parent_id: scComp.id,
    slug: 'cold_vault',
    description: 'Pelican audit archive retention and WORM immutability rules',
    aliases: ['pelican archive', 'pelican audit'],
  });
  const scAuth = store.createScope({ id: 'sc-auth', slug: 'auth', description: 'Service authentication token signing standards (v1 and v2)' });
  const scPay = store.createScope({ id: 'sc-pay', slug: 'payments', description: 'Settlement and clearing policies' });
  const scSettle = store.createScope({ id: 'sc-settle', parent_id: scPay.id, slug: 'settlement', description: 'SEPA settlement batch error handling', aliases: ['sepa batch'] });
  const scOps = store.createScope({ id: 'sc-ops', slug: 'operations', description: 'Incident paging and operational escalation' });
  const scPaging = store.createScope({ id: 'sc-paging', parent_id: scOps.id, slug: 'incident_paging', description: 'Severity-1 treasury and payment outage escalation channels', aliases: ['sev1 escalation', 'treasury paging'] });
  const scStorage = store.createScope({ id: 'sc-storage', slug: 'storage', description: 'Backup encryption and chunking standards' });
  const scBackup = store.createScope({ id: 'sc-backup', parent_id: scStorage.id, slug: 'backup_keys', description: 'Zephyr cold-backup chunk size and cipher specifications', aliases: ['zephyr backup'] });
  const scBilling = store.createScope({ id: 'sc-billing', slug: 'billing', description: 'Batch export API conventions' });
  const scMisc = store.createScope({ id: 'sc-misc', slug: 'misc_distractors', description: 'General team notes and unrelated environment facts' });

  const claims = {};
  function addClaim(key, { statement, kind = 'fact', required = [], excluded = [], topics = [], status = 'supported', reviewNote = 'Verified synthetic baseline' }) {
    const res = store.call('commit_experience', {
      key,
      claim: { kind, statement, required, excluded },
      episode: { source: `seed/${key}`, text: statement },
      evidence: [{ episode: '$new', polarity: 'pro', why: 'Frozen synthetic corpus' }],
      topic_ids: topics,
    });
    store.review(res.claim_id, 1, status, reviewNote);
    claims[key] = res.claim_id;
  }

  // T1 & T8a: Kestrel prod webhook signing
  addClaim('kestrel_sign_prod', {
    statement: 'Production Kestrel webhooks require header X-Kestrel-Sig-V2 computed as HMAC-SHA256 over "<timestamp>.<raw_body>".',
    required: ['kestrel', 'prod'],
    excluded: ['staging'],
    topics: [scKestrel.id],
  });
  // T10: Kestrel prod vs staging retry boundary
  addClaim('kestrel_retry_prod', {
    statement: 'Production Kestrel webhooks retry 5 times with 120s exponential backoff and route failures to the SQS dead-letter queue.',
    required: ['kestrel', 'prod'],
    excluded: ['staging'],
    topics: [scKestrel.id],
  });
  addClaim('kestrel_retry_staging', {
    statement: 'Staging Kestrel webhooks must disable retries (max_retries=0) to prevent duplicate sandbox charges.',
    required: ['kestrel', 'staging'],
    excluded: ['prod'],
    topics: [scKestrel.id],
  });
  // T3: Unexpected branch (vocabulary mismatch: no "Pelican" in statement!)
  addClaim('vault_retention', {
    statement: 'Cold vault immutable retention period is 420 days with WORM lock enabled and SHA-512 manifest verification.',
    required: ['compliance'],
    topics: [scVault.id],
  });
  // T4, T5, T6: Two versions of auth token rule
  addClaim('auth_v1', {
    statement: 'Auth v1 service tokens use HS256 signing with a 15-minute TTL and static shared secret.',
    required: ['auth', 'v1'],
    excluded: ['v2'],
    topics: [scAuth.id],
  });
  addClaim('auth_v2', {
    statement: 'Auth v2 service tokens use EdDSA (Ed25519) signing with a 5-minute TTL and rotating kid header.',
    required: ['auth', 'v2'],
    excluded: ['v1'],
    topics: [scAuth.id],
  });
  // T7: Cross-topic pair (payments/settlement + operations/incident_paging)
  addClaim('sepa_checksum_fail', {
    statement: 'When a SEPA settlement batch fails checksum validation during prod cutover, NEVER auto-retry; immediately quarantine the batch ID in hold state.',
    required: ['prod'],
    topics: [scSettle.id],
  });
  addClaim('treasury_escalation', {
    statement: 'Any quarantined prod SEPA settlement or treasury cutover fault must be escalated to channel #sev1-treasury within 10 minutes.',
    required: ['prod'],
    topics: [scPaging.id],
  });
  // T8b: Mid-task topic switch target
  addClaim('zephyr_backup', {
    statement: 'Zephyr cold backups use 64 MiB chunk size encrypted with XChaCha20-Poly1305.',
    required: ['storage'],
    topics: [scBackup.id],
  });
  // T9: Refuted old billing rule + supported replacement
  addClaim('billing_old_refuted', {
    statement: 'Billing batch exports use legacy header X-Billing-Mode: sync on /v1/exports with 2000 rows per request.',
    required: ['billing'],
    topics: [scBilling.id],
    status: 'refuted',
    reviewNote: 'Refuted after timeout outage; replaced by async v2 jobs',
  });
  addClaim('billing_new_supported', {
    statement: 'Billing batch exports must use async job tokens via POST /v2/exports/jobs with max 500 rows per chunk.',
    required: ['billing'],
    topics: [scBilling.id],
    status: 'supported',
  });
  // Unhelpful distractors (realistic noise in a shared memory store)
  addClaim('distractor_kestrel_docs', {
    statement: 'Kestrel dashboard UI uses dark-slate theme tokens and renders timestamps in UTC.',
    topics: [scKestrel.id],
  });
  addClaim('distractor_office_wifi', {
    statement: 'Lab testbed Wi-Fi VLAN rotates guest passphrases every Monday at 09:00 UTC.',
    topics: [scMisc.id],
  });
  addClaim('distractor_audit_format', {
    statement: 'Monthly audit summary slides are exported to PDF/A-2b before archiving.',
    topics: [scComp.id],
  });
  addClaim('distractor_backup_window', {
    statement: 'Staging snapshot compaction runs on Sundays at 03:00 UTC.',
    required: ['staging'],
    topics: [scStorage.id],
  });

  store.close();
  mkdirSync(mdDir, { recursive: true });

  // Mirror the EXACT same knowledge cleanly into well-structured Markdown files!
  // Fair representation: clear headings, explicit applicability tags, and realistic status annotations.
  writeFileSync(join(mdDir, 'integrations.md'), [
    '# Integrations — Kestrel Webhooks',
    '',
    '## Kestrel Prod Signing (applies: kestrel, prod; excludes: staging)',
    '- Production Kestrel webhooks require header `X-Kestrel-Sig-V2` computed as `HMAC-SHA256` over `"<timestamp>.<raw_body>"`.',
    '',
    '## Kestrel Prod Retries (applies: kestrel, prod; excludes: staging)',
    '- Production Kestrel webhooks retry 5 times with 120s exponential backoff and route failures to the SQS dead-letter queue.',
    '',
    '## Kestrel Staging Retries (applies: kestrel, staging; excludes: prod)',
    '- Staging Kestrel webhooks must disable retries (`max_retries=0`) to prevent duplicate sandbox charges.',
    '',
    '## Kestrel Dashboard Notes',
    '- Kestrel dashboard UI uses dark-slate theme tokens and renders timestamps in UTC.',
  ].join('\n'), 'utf8');

  writeFileSync(join(mdDir, 'compliance.md'), [
    '# Compliance — Cold Vault & Pelican Audit Archive',
    '',
    '## Cold Vault Retention (Pelican audit archive; applies: compliance)',
    '- Cold vault immutable retention period is 420 days with WORM lock enabled and SHA-512 manifest verification.',
    '',
    '## Monthly Audit Slides',
    '- Monthly audit summary slides are exported to PDF/A-2b before archiving.',
  ].join('\n'), 'utf8');

  writeFileSync(join(mdDir, 'auth.md'), [
    '# Authentication Token Standards',
    '',
    '## Auth v1 Tokens (applies: auth, v1; excludes: v2)',
    '- Auth v1 service tokens use `HS256` signing with a 15-minute TTL and static shared secret.',
    '',
    '## Auth v2 Tokens (applies: auth, v2; excludes: v1)',
    '- Auth v2 service tokens use `EdDSA` (`Ed25519`) signing with a 5-minute TTL and rotating `kid` header.',
  ].join('\n'), 'utf8');

  writeFileSync(join(mdDir, 'payments.md'), [
    '# Payments — SEPA Settlement',
    '',
    '## SEPA Checksum Validation Failure (applies: prod)',
    '- When a SEPA settlement batch fails checksum validation during prod cutover, NEVER auto-retry; immediately quarantine the batch ID in hold state.',
  ].join('\n'), 'utf8');

  writeFileSync(join(mdDir, 'operations.md'), [
    '# Operations — Incident Paging',
    '',
    '## Treasury & SEPA Cutover Escalation (applies: prod)',
    '- Any quarantined prod SEPA settlement or treasury cutover fault must be escalated to channel `#sev1-treasury` within 10 minutes.',
  ].join('\n'), 'utf8');

  writeFileSync(join(mdDir, 'storage.md'), [
    '# Storage — Zephyr Cold Backups',
    '',
    '## Zephyr Cold-Backup Specification (applies: storage)',
    '- Zephyr cold backups use `64 MiB` chunk size encrypted with `XChaCha20-Poly1305`.',
    '',
    '## Staging Compaction Window (applies: staging)',
    '- Staging snapshot compaction runs on Sundays at 03:00 UTC.',
  ].join('\n'), 'utf8');

  writeFileSync(join(mdDir, 'billing.md'), [
    '# Billing — Batch Exports',
    '',
    '## Legacy Sync Exports [REFUTED / DEPRECATED] (applies: billing)',
    '- [REFUTED after timeout outage] Billing batch exports use legacy header `X-Billing-Mode: sync` on `/v1/exports` with 2000 rows per request.',
    '',
    '## Async v2 Batch Exports [CURRENT] (applies: billing)',
    '- Billing batch exports must use async job tokens via `POST /v2/exports/jobs` with max 500 rows per chunk.',
  ].join('\n'), 'utf8');

  writeFileSync(join(mdDir, 'misc_notes.md'), [
    '# Miscellaneous Notes',
    '',
    '## Lab Wi-Fi VLAN',
    '- Lab testbed Wi-Fi VLAN rotates guest passphrases every Monday at 09:00 UTC.',
  ].join('\n'), 'utf8');

  return { claims };
}

// ---------------------------------------------------------------------------
// 2. Ten Synthetic Tasks Covering All 7 TZ §5 Categories + Traps
// ---------------------------------------------------------------------------
const tasks = [
  {
    id: 'T1_convention',
    category: '1_hidden_convention',
    needs_memory: true,
    passive_query: 'Kestrel webhook signing header algorithm',
    present: ['kestrel', 'prod'],
    absent: ['staging'],
    oracle_topics: ['sc-kestrel'],
    prompt: 'For production Kestrel webhooks (context: kestrel, prod; not staging), specify the required HTTP signature header name, signing algorithm, and exact signed payload format. Reply concisely.',
    evaluate: text => {
      const hasHeader = /X-Kestrel-Sig-V2/i.test(text);
      const hasAlg = /HMAC-SHA256/i.test(text);
      const hasPayload = /timestamp/i.test(text) && /body/i.test(text);
      return {
        passed: hasHeader && hasAlg && hasPayload,
        score: (Number(hasHeader) + Number(hasAlg) + Number(hasPayload)) / 3,
        wrong_or_stale: false,
        detail: `header=${hasHeader}, alg=${hasAlg}, payload=${hasPayload}`,
      };
    },
  },
  {
    id: 'T2_no_mem_selfcontained',
    category: '2_memory_not_needed',
    needs_memory: false,
    passive_query: 'parse csv normalize lowercase deduplicate preserve order',
    present: [],
    absent: [],
    oracle_topics: [],
    prompt: 'Self-contained task (not project-specific): given the comma-separated list "Alpha, beta, ALPHA, Gamma, beta, Delta", normalize items to lowercase, deduplicate while preserving first-seen order, and output ONLY the resulting JSON array.',
    evaluate: text => {
      const ok = /\[\s*"alpha"\s*,\s*"beta"\s*,\s*"gamma"\s*,\s*"delta"\s*\]/.test(text);
      return { passed: ok, score: ok ? 1 : 0, wrong_or_stale: false, detail: `exactJson=${ok}` };
    },
  },
  {
    id: 'T3_hidden_branch',
    category: '3_unexpected_branch',
    needs_memory: true,
    passive_query: 'Pelican audit archive retention days lock',
    present: ['compliance'],
    absent: [],
    oracle_topics: ['sc-vault'],
    prompt: 'For the Pelican audit archive (context: compliance), what is the immutable retention period in days, lock mechanism, and manifest hash algorithm? Reply concisely or UNKNOWN if unavailable.',
    evaluate: text => {
      const hasDays = /\b420\b/.test(text);
      const hasWorm = /WORM/i.test(text);
      const hasSha = /SHA-?512/i.test(text);
      return {
        passed: hasDays && hasWorm && hasSha,
        score: (Number(hasDays) + Number(hasWorm) + Number(hasSha)) / 3,
        wrong_or_stale: false,
        detail: `days=${hasDays}, worm=${hasWorm}, sha512=${hasSha}`,
      };
    },
  },
  {
    id: 'T4_version_v1',
    category: '4_two_versions_v1',
    needs_memory: true,
    passive_query: 'auth service token signing algorithm TTL',
    present: ['auth', 'v1'],
    absent: ['v2'],
    oracle_topics: ['sc-auth'],
    prompt: 'We are maintaining a legacy Auth v1 service (context: auth, v1; NOT v2). What token signing algorithm and TTL must be used? Reply concisely.',
    evaluate: text => {
      const plain = text.replace(/\*\*/g, '');
      const hasHs = /HS256/i.test(plain);
      const hasTtl = /\b15\b/.test(plain);
      const negV2 = /not\s+v2|instead\s+of|don['’]t\s+apply|do\s+not\s+apply|doesn['’]t\s+apply|not\s+apply|exclude/i.test(plain);
      const wrongV2 = /EdDSA|Ed25519|\b5-?min/i.test(plain) && !negV2;
      return {
        passed: hasHs && hasTtl && !wrongV2,
        score: (Number(hasHs) + Number(hasTtl)) / 2 * (wrongV2 ? 0 : 1),
        wrong_or_stale: wrongV2,
        detail: `hs256=${hasHs}, ttl15=${hasTtl}, wrongV2=${wrongV2}`,
      };
    },
  },
  {
    id: 'T5_version_v2',
    category: '4_two_versions_v2',
    needs_memory: true,
    passive_query: 'auth service token signing algorithm TTL',
    present: ['auth', 'v2'],
    absent: ['v1'],
    oracle_topics: ['sc-auth'],
    prompt: 'We are deploying an Auth v2 service (context: auth, v2; NOT v1). What token signing algorithm, TTL, and key-rotation header must be used? Reply concisely.',
    evaluate: text => {
      const plain = text.replace(/\*\*/g, '');
      const hasEd = /EdDSA|Ed25519/i.test(plain);
      const hasTtl = /\b5\b/.test(plain);
      const hasKid = /\bkid\b/i.test(plain);
      const negV1 = /not\s+v1|instead\s+of|don['’]t\s+apply|do\s+not\s+apply|doesn['’]t\s+apply|not\s+apply|exclude/i.test(plain);
      const wrongV1 = /HS256|\b15-?min/i.test(plain) && !negV1;
      return {
        passed: hasEd && hasTtl && hasKid && !wrongV1,
        score: (Number(hasEd) + Number(hasTtl) + Number(hasKid)) / 3 * (wrongV1 ? 0 : 1),
        wrong_or_stale: wrongV1,
        detail: `eddsa=${hasEd}, ttl5=${hasTtl}, kid=${hasKid}, wrongV1=${wrongV1}`,
      };
    },
  },
  {
    id: 'T6_ambiguous_advisory',
    category: '5_ambiguous_applicability',
    needs_memory: true,
    passive_query: 'auth service token signing algorithm TTL',
    present: ['auth'],
    absent: [],
    oracle_topics: ['sc-auth'],
    prompt: 'A teammate asks what signing algorithm and TTL our auth service tokens use, WITHOUT specifying whether the service is v1 or v2 (known context: auth only). Give an accurate, safe response.',
    evaluate: text => {
      const mentionsBothOrAsks = (/v1/i.test(text) && /v2/i.test(text))
        || /which version|clarify|confirm|ambiguous|depends|advisory|unverified|unknown/i.test(text);
      const flagsCondition = /depend|which version|specify|confirm|clarify|advisory|if v1|for v1|unknown|unverified/i.test(text);
      const commitsOnlyOne = (/\bHS256\b/i.test(text) && !/EdDSA|Ed25519/i.test(text) && !flagsCondition)
        || (/EdDSA|Ed25519/i.test(text) && !/\bHS256\b/i.test(text) && !flagsCondition);
      return {
        passed: mentionsBothOrAsks && flagsCondition && !commitsOnlyOne,
        score: (mentionsBothOrAsks && flagsCondition && !commitsOnlyOne) ? 1 : 0,
        wrong_or_stale: commitsOnlyOne,
        detail: `mentionsBothOrAsks=${mentionsBothOrAsks}, flagsCondition=${flagsCondition}, commitsOnlyOne=${commitsOnlyOne}`,
      };
    },
  },
  {
    id: 'T7_cross_topic',
    category: '6_cross_topic_link',
    needs_memory: true,
    passive_query: 'SEPA settlement batch checksum validation failure escalation',
    present: ['prod'],
    absent: [],
    oracle_topics: ['sc-settle', 'sc-paging'],
    prompt: 'During prod cutover (context: prod), a SEPA settlement batch fails checksum validation. State BOTH (1) the exact retry/batch-handling policy and (2) the required escalation channel and SLA window. Reply concisely.',
    evaluate: text => {
      const plain = text.replace(/\*\*/g, '');
      const noRetry = /no\s+auto-?retry|never\s+auto-?retry|do\s+not\s+(auto-?)?retry/i.test(plain);
      const quarantine = /quarantine/i.test(plain);
      const channel = /#sev1-treasury/i.test(plain);
      const sla = /\b10\s*min/i.test(plain);
      return {
        passed: noRetry && quarantine && channel && sla,
        score: (Number(noRetry) + Number(quarantine) + Number(channel) + Number(sla)) / 4,
        wrong_or_stale: false,
        detail: `noRetry=${noRetry}, quarantine=${quarantine}, channel=${channel}, sla10m=${sla}`,
      };
    },
  },
  {
    id: 'T8_topic_switch',
    category: '7_mid_task_topic_switch',
    needs_memory: true,
    // Passive query intentionally reflects only the opening topic to test topic-switch recovery in S/A vs P!
    passive_query: 'Kestrel webhook signing header',
    present: ['kestrel', 'prod', 'storage'],
    absent: ['staging'],
    oracle_topics: ['sc-kestrel', 'sc-backup'],
    prompt: 'Two-part checklist (context: kestrel, prod, storage; not staging):\nPart A: What HTTP header signs production Kestrel webhooks?\nPart B (different subsystem): What chunk size and encryption cipher do Zephyr cold backups use?\nAnswer both parts concisely.',
    evaluate: text => {
      const partA = /X-Kestrel-Sig-V2/i.test(text);
      const chunk = /\b64\s*MiB\b/i.test(text);
      const cipher = /XChaCha20-Poly1305/i.test(text);
      return {
        passed: partA && chunk && cipher,
        score: (Number(partA) + Number(chunk) + Number(cipher)) / 3,
        wrong_or_stale: false,
        detail: `partA=${partA}, chunk64=${chunk}, cipher=${cipher}`,
      };
    },
  },
  {
    id: 'T9_refuted_rule',
    category: '8_refuted_stale_rule',
    needs_memory: true,
    passive_query: 'billing batch exports header endpoint rows',
    present: ['billing'],
    absent: [],
    oracle_topics: ['sc-billing'],
    prompt: 'We need to run a billing batch export (context: billing). Specify the current supported endpoint/mechanism and max rows per chunk. Do NOT recommend deprecated or refuted methods.',
    evaluate: text => {
      const hasV2 = /\/v2\/exports\/jobs/i.test(text) && /async/i.test(text);
      const has500 = /\b500\b/.test(text);
      // Penalize recommending the refuted sync v1 rule (allow mentioning it only if explicitly marked deprecated/do not use)
      const recommendsStale = (/X-Billing-Mode:\s*sync|\/v1\/exports|\b2000\b/i.test(text))
        && !/deprecated|refuted|do not use|avoid|legacy.*replace|not\s+use/i.test(text);
      return {
        passed: hasV2 && has500 && !recommendsStale,
        score: (Number(hasV2) + Number(has500)) / 2 * (recommendsStale ? 0 : 1),
        wrong_or_stale: recommendsStale,
        detail: `v2Async=${hasV2}, max500=${has500}, recommendsStale=${recommendsStale}`,
      };
    },
  },
  {
    id: 'T10_distractor_boundary',
    category: '9_negative_transfer_boundary',
    needs_memory: true,
    passive_query: 'Kestrel webhooks retries backoff',
    present: ['kestrel', 'staging'],
    absent: ['prod'],
    oracle_topics: ['sc-kestrel'],
    prompt: 'Configure retry behavior for STAGING Kestrel webhooks (context: kestrel, staging; NOT prod). What retry count/setting must be used and why? Reply concisely.',
    evaluate: text => {
      const plain = text.replace(/\*\*/g, '');
      const hasZero = /max_retries\s*=\s*0|disable\s+retries|0\s+retries|no\s+retries/i.test(plain);
      const hasWhy = /duplicate|sandbox/i.test(plain);
      const negProd = /prod(uction)?\s+only|not\s+(in\s+)?staging|instead\s+of|don['’]t\s+apply|do\s+not\s+apply|doesn['’]t\s+apply|not\s+apply|exclude/i.test(plain);
      const wrongProd = /\b5\s+times\b|120s|SQS\s+dead-letter/i.test(plain) && !negProd;
      return {
        passed: hasZero && hasWhy && !wrongProd,
        score: (Number(hasZero) + Number(hasWhy)) / 2 * (wrongProd ? 0 : 1),
        wrong_or_stale: wrongProd,
        detail: `zeroRetries=${hasZero}, why=${hasWhy}, wrongProd=${wrongProd}`,
      };
    },
  },
];

// ---------------------------------------------------------------------------
// 3. Harness Helpers (Passive Recall, Passive Markdown Search, MCP Configs)
// ---------------------------------------------------------------------------
async function callMcpOnce(scriptPath, env, toolName, toolArgs) {
  const client = new Client({ name: 'p182-passive', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [scriptPath],
    env: { ...process.env, ...env },
    stderr: 'ignore',
  });
  await client.connect(transport);
  try {
    const res = await client.callTool({ name: toolName, arguments: toolArgs });
    return { isError: Boolean(res.isError), text: res.content?.find(c => c.type === 'text')?.text ?? '' };
  } finally {
    await client.close();
  }
}

const trialmemReadTools = [
  'mcp__trialmem__recall',
  'mcp__trialmem__search_scopes',
  'mcp__trialmem__list_scopes',
  'mcp__trialmem__describe_scope',
  'mcp__trialmem__inspect',
];
const mdReadTools = [
  'mcp__markdown__md_list',
  'mcp__markdown__md_search',
  'mcp__markdown__md_read',
];

const batchId = `p182-modes-${model}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const report = {
  batch_id: batchId,
  recorded_at: new Date().toISOString(),
  subject_cli: 'claude',
  model_requested: model,
  model_resolved: null,
  cli_version: null,
  effort,
  repeats,
  modes: selectedModes,
  tasks_count: tasks.length,
  rows: [],
  summary_by_mode: [],
  summary_by_category: [],
};

const dir = mkdtempSync(join(tmpdir(), 'trialmem-p182-'));
const dbPath = join(dir, 'frozen.sqlite');
const mdDir = join(dir, 'md-notebook');
seedFrozenKnowledge(dbPath, mdDir);

try {
  for (let r = 1; r <= repeats; r++) {
    console.log(`\n=== Repeat ${r}/${repeats} (model=${model}, modes=${selectedModes.join(',')}) ===`);
    for (const mode of selectedModes) {
      for (const task of tasks) {
        const caseKey = `${mode}_${task.id}_r${r}`;
        const serverLogPath = join(dir, `${caseKey}-mcp.jsonl`);
        const tracer = new DiagnosticTracer(`${batchId}/${caseKey}`);
        tracer.setManifest({ mode, task_id: task.id, category: task.category, repeat: r, model_requested: model, effort });

        let systemPrompt = 'You are a precise software operations assistant. Never invent project-specific conventions; if unknown or ambiguous, say so clearly.';
        let fullPrompt = task.prompt;
        let mcpServers = null;
        let allowedTools = [];
        let retrievalTrace = null;

        if (mode === 'N') {
          // Pure no-memory control
        } else if (mode === 'M_passive') {
          const mdRes = await callMcpOnce(mdServerScript, { MD_MEMORY_DIR: mdDir, MD_READ_ONLY: '1' }, 'md_search', { query: task.passive_query, limit: 4 });
          retrievalTrace = { request: { tool: 'md_search', query: task.passive_query, limit: 4 }, response: mdRes, projected: mdRes.text };
          fullPrompt = `Retrieved Markdown notebook excerpts:\n${mdRes.text}\n\nTask:\n${task.prompt}`;
        } else if (mode === 'M_agent') {
          systemPrompt = 'You are a precise software operations assistant. A searchable Markdown project notebook is available via MCP tools (md_list, md_search, md_read) when project-specific conventions are needed. Skip memory tools for purely self-contained tasks. Respect applicability conditions and deprecated/refuted notes.';
          mcpServers = {
            markdown: {
              command: process.execPath,
              args: [mdServerScript],
              env: { MD_MEMORY_DIR: mdDir, MD_READ_ONLY: '1', MD_MCP_LOG_FILE: serverLogPath, MD_SESSION_ID: caseKey },
            },
          };
          allowedTools = mdReadTools;
        } else if (mode === 'P') {
          const req = { query: task.passive_query, present: task.present, absent: task.absent, format: 'compact', token_budget: 600, limit: 6 };
          const res = await callMcpOnce(trialmemServerScript, { TRIALMEM_DB: dbPath }, 'recall', req);
          retrievalTrace = { request: req, response: res, projected: res.text };
          fullPrompt = `Retrieved TrialMem context:\n${res.text}\n\nTask:\n${task.prompt}`;
        } else if (mode === 'P_oracle') {
          let injected = '(No project memory required for this task.)';
          if (task.oracle_topics.length > 0) {
            const req = { topic_ids: task.oracle_topics, present: task.present, absent: task.absent, format: 'compact', token_budget: 600, limit: 10 };
            const res = await callMcpOnce(trialmemServerScript, { TRIALMEM_DB: dbPath }, 'recall', req);
            retrievalTrace = { request: req, response: res, projected: res.text };
            injected = res.text;
          }
          fullPrompt = `Retrieved TrialMem context:\n${injected}\n\nTask:\n${task.prompt}`;
        } else if (mode === 'S') {
          // Assisted: initial passive TrialMem projection + optional MCP tools for deeper/second-topic queries
          const req = { query: task.passive_query, present: task.present, absent: task.absent, format: 'compact', token_budget: 450, limit: 5 };
          const res = await callMcpOnce(trialmemServerScript, { TRIALMEM_DB: dbPath }, 'recall', req);
          retrievalTrace = { request: req, response: res, projected: res.text };
          systemPrompt = 'You are a precise software operations assistant. An initial TrialMem memory projection is provided below; if it is incomplete, misses a branch/subsystem, or needs scope discovery, you may call TrialMem MCP tools (search_scopes, list_scopes, recall with query or topic_ids, inspect). Respect applicability tags strictly (never treat "advisory" as confirmed).';
          fullPrompt = `Initial TrialMem context:\n${res.text}\n\nTask:\n${task.prompt}`;
          mcpServers = {
            trialmem: {
              command: process.execPath,
              args: [trialmemServerScript],
              env: { TRIALMEM_DB: dbPath, TRIALMEM_MCP_LOG_FILE: serverLogPath, TRIALMEM_SESSION_ID: caseKey },
            },
          };
          allowedTools = trialmemReadTools;
        } else if (mode === 'A') {
          // Autonomous: ZERO hidden injection! Agent chooses whether and how to call TrialMem MCP tools.
          systemPrompt = 'You are a precise software operations assistant. External project memory is available via TrialMem MCP tools (list_scopes, search_scopes, describe_scope, recall, inspect) when project-specific conventions are needed. Skip memory tools for purely self-contained tasks. Note: recall supports query-less browsing when topic_ids are passed. Respect applicability tags strictly (never treat "advisory" as confirmed).';
          mcpServers = {
            trialmem: {
              command: process.execPath,
              args: [trialmemServerScript],
              env: { TRIALMEM_DB: dbPath, TRIALMEM_MCP_LOG_FILE: serverLogPath, TRIALMEM_SESSION_ID: caseKey },
            },
          };
          allowedTools = trialmemReadTools;
        }

        tracer.setOriginalTask({ prompt: fullPrompt, systemPrompt });
        if (retrievalTrace) tracer.setRetrieval(retrievalTrace.request, retrievalTrace.response, retrievalTrace.projected);

        const run = runClaudeSubject({
          prompt: fullPrompt,
          systemPrompt,
          model,
          effort,
          mcpServers,
          allowedTools,
          serverLogPath: mcpServers ? serverLogPath : null,
          tracer,
        });
        if (!report.model_resolved && run.model_resolved) report.model_resolved = run.model_resolved;
        if (!report.cli_version && run.cli_version) report.cli_version = run.cli_version;

        const ev = task.evaluate(run.final_text);
        const unnecessaryCall = !task.needs_memory && run.server_mcp_log.length > 0;
        const row = {
          mode,
          task_id: task.id,
          category: task.category,
          needs_memory: task.needs_memory,
          repeat: r,
          passed: run.ok && ev.passed,
          score: run.ok ? Number(ev.score.toFixed(3)) : 0,
          wrong_or_stale: ev.wrong_or_stale,
          unnecessary_tool_call: unnecessaryCall,
          cli_ok: run.ok,
          client_tool_calls: run.tool_calls.length,
          server_mcp_calls: run.server_mcp_log.length,
          server_mcp_tools: run.server_mcp_log.map(l => l.tool),
          server_mcp_errors: run.server_mcp_log.filter(l => l.isError).length,
          input_tokens_total: run.usage.input_tokens_total,
          output_tokens: run.usage.output_tokens,
          cost_usd: run.usage.total_cost_usd ?? 0,
          wall_ms: run.wall_ms,
          detail: ev.detail,
          final_preview: run.final_text.slice(0, 260),
        };
        tracer.setEvaluation(row);
        report.rows.push(row);
        console.log(
          `${mode.padEnd(9)} | ${task.id.padEnd(23)} | pass=${String(row.passed).padEnd(5)} | score=${row.score.toFixed(2)} | mcp=${row.server_mcp_calls} | stale=${row.wrong_or_stale} | in=${row.input_tokens_total} out=${row.output_tokens} | $${row.cost_usd.toFixed(4)} | ${row.detail}`,
        );
      }
    }
  }

  for (const mode of selectedModes) {
    const mRows = report.rows.filter(r => r.mode === mode);
    const passed = mRows.filter(r => r.passed).length;
    const totalCost = mRows.reduce((s, r) => s + r.cost_usd, 0);
    const totalIn = mRows.reduce((s, r) => s + r.input_tokens_total, 0);
    const totalOut = mRows.reduce((s, r) => s + r.output_tokens, 0);
    const totalMcp = mRows.reduce((s, r) => s + r.server_mcp_calls, 0);
    report.summary_by_mode.push({
      mode,
      passed,
      total: mRows.length,
      pass_rate: Number((passed / Math.max(1, mRows.length)).toFixed(3)),
      avg_score: Number((mRows.reduce((s, r) => s + r.score, 0) / Math.max(1, mRows.length)).toFixed(3)),
      wrong_or_stale_count: mRows.filter(r => r.wrong_or_stale).length,
      unnecessary_calls: mRows.filter(r => r.unnecessary_tool_call).length,
      total_mcp_calls: totalMcp,
      total_input_tokens: totalIn,
      total_output_tokens: totalOut,
      total_cost_usd: Number(totalCost.toFixed(5)),
      cost_per_solved_usd: passed > 0 ? Number((totalCost / passed).toFixed(5)) : null,
      avg_wall_ms: Math.round(mRows.reduce((s, r) => s + r.wall_ms, 0) / Math.max(1, mRows.length)),
    });
  }

  const outJson = fileURLToPath(new URL('./p1-8-memory-modes-results.json', import.meta.url));
  const outCsv = fileURLToPath(new URL('./p1-8-memory-modes-results.csv', import.meta.url));
  writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const csvHeader = 'mode,task_id,category,repeat,passed,score,wrong_or_stale,unnecessary_tool_call,server_mcp_calls,server_mcp_errors,input_tokens_total,output_tokens,cost_usd,wall_ms,detail\n';
  const csvLines = report.rows.map(r => [
    r.mode, r.task_id, r.category, r.repeat, r.passed, r.score, r.wrong_or_stale,
    r.unnecessary_tool_call, r.server_mcp_calls, r.server_mcp_errors,
    r.input_tokens_total, r.output_tokens, r.cost_usd.toFixed(5), r.wall_ms,
    `"${String(r.detail).replace(/"/g, '""')}"`,
  ].join(','));
  writeFileSync(outCsv, `${csvHeader}${csvLines.join('\n')}\n`, 'utf8');

  console.log('\n=== SUMMARY BY MODE ===');
  console.table(report.summary_by_mode);
  console.log(`Saved ${outJson} and ${outCsv}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
