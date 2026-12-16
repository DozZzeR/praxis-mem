import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Store } from '../src/store.js';

// ===========================================================================
// Strictly Nested Corpus Specification: S1 (20) ⊂ S2 (80) ⊂ S3 (300)
// ===========================================================================

const LOOKALIKE_S2_PROJECTS = [
  { slug: 'falcon', name: 'Falcon', header: 'X-Falcon-HMAC', alg: 'HMAC-SHA512', retries: 4, backoff: '90s', ttl: '20-minute', tokenAlg: 'RS256', chunk: '32 MiB', cipher: 'AES-256-GCM', days: 180, channel: '#ops-falcon', sla: '15 minutes', exportPath: '/v1/falcon/bulk', maxRows: 1000 },
  { slug: 'merlin', name: 'Merlin', header: 'X-Merlin-Auth', alg: 'HMAC-SHA256', retries: 2, backoff: '30s', ttl: '10-minute', tokenAlg: 'ES256', chunk: '16 MiB', cipher: 'ChaCha20-Poly1305', days: 90, channel: '#sev2-merlin', sla: '30 minutes', exportPath: '/v3/merlin/dump', maxRows: 250 },
  { slug: 'osprey', name: 'Osprey', header: 'X-Osprey-Sig', alg: 'Ed25519', retries: 6, backoff: '45s', ttl: '30-minute', tokenAlg: 'HS512', chunk: '128 MiB', cipher: 'AES-256-CTR', days: 365, channel: '#alerts-osprey', sla: '20 minutes', exportPath: '/v2/osprey/batch', maxRows: 750 },
  { slug: 'condor', name: 'Condor', header: 'X-Condor-Digest', alg: 'HMAC-SHA384', retries: 3, backoff: '60s', ttl: '12-minute', tokenAlg: 'PS256', chunk: '48 MiB', cipher: 'AES-128-GCM', days: 240, channel: '#treasury-condor', sla: '25 minutes', exportPath: '/v1/condor/exports', maxRows: 400 },
  { slug: 'harrier', name: 'Harrier', header: 'X-Harrier-Mac', alg: 'BLAKE2b', retries: 7, backoff: '15s', ttl: '8-minute', tokenAlg: 'ES384', chunk: '24 MiB', cipher: 'XChaCha20', days: 540, channel: '#noc-harrier', sla: '5 minutes', exportPath: '/v4/harrier/jobs', maxRows: 600 },
  { slug: 'sparrow', name: 'Sparrow', header: 'X-Sparrow-Token', alg: 'HMAC-SHA256', retries: 1, backoff: '10s', ttl: '60-minute', tokenAlg: 'HS256', chunk: '8 MiB', cipher: 'AES-256-GCM', days: 60, channel: '#dev-sparrow', sla: '45 minutes', exportPath: '/v1/sparrow/csv', maxRows: 1500 },
];

const LOOKALIKE_S3_PROJECTS = [
  'albatross', 'cormorant', 'curlew', 'egret', 'gannet', 'heron', 'ibis',
  'lapwing', 'petrel', 'plover', 'puffin', 'stork', 'tern', 'wren',
];

function buildAllRecords() {
  const scopes = [
    { id: 'sc-int', parent_id: null, slug: 'integrations', description: 'External webhook and API integration conventions' },
    { id: 'sc-kestrel', parent_id: 'sc-int', slug: 'kestrel', description: 'Kestrel webhook signing and retry policies', aliases: ['kestrel webhook'] },
    { id: 'sc-comp', parent_id: null, slug: 'compliance', description: 'Regulatory audit and archive controls' },
    // Vocabulary mismatch: "Pelican" ONLY in scope metadata / file title, NOT in record statement!
    { id: 'sc-vault', parent_id: 'sc-comp', slug: 'cold_vault', description: 'Pelican audit archive retention and WORM immutability rules', aliases: ['pelican archive', 'pelican audit'] },
    { id: 'sc-auth', parent_id: null, slug: 'auth', description: 'Service authentication token signing standards (v1 and v2)' },
    { id: 'sc-pay', parent_id: null, slug: 'payments', description: 'Settlement, clearing, and ledger tax policies' },
    { id: 'sc-settle', parent_id: 'sc-pay', slug: 'settlement', description: 'SEPA settlement batch error handling', aliases: ['sepa batch'] },
    { id: 'sc-ledger', parent_id: 'sc-pay', slug: 'ledger_tax', description: 'Regional EU and US ledger tax rounding rules', aliases: ['tax rounding', 'eu vat'] },
    { id: 'sc-ops', parent_id: null, slug: 'operations', description: 'Incident paging, infrastructure, and failover runbooks' },
    { id: 'sc-paging', parent_id: 'sc-ops', slug: 'incident_paging', description: 'Severity-1 treasury and payment outage escalation channels', aliases: ['sev1 escalation', 'treasury paging'] },
    { id: 'sc-redis', parent_id: 'sc-ops', slug: 'redis_ops', description: 'Redis cluster and sentinel runtime tuning', aliases: ['redis sentinel'] },
    { id: 'sc-storage', parent_id: null, slug: 'storage', description: 'Backup encryption and chunking standards' },
    { id: 'sc-backup', parent_id: 'sc-storage', slug: 'backup_keys', description: 'Zephyr cold-backup chunk size and cipher specifications', aliases: ['zephyr backup'] },
    { id: 'sc-billing', parent_id: null, slug: 'billing', description: 'Batch export API conventions' },
    { id: 'sc-misc', parent_id: null, slug: 'misc_notes', description: 'Miscellaneous uncategorized team notes' },
    { id: 'sc-projects', parent_id: null, slug: 'other_projects', description: 'Secondary and legacy service lines' },
  ];

  // ---------------- S1: Exact 20 Core Records ----------------
  const records = [
    // 12 core active records
    {
      id: 'R01_kestrel_sign_prod',
      tier: 'S1',
      file: 'projects/kestrel.md',
      title: 'Kestrel Prod Webhook Signing (v2 Current)',
      statement: 'Production Kestrel webhooks require header X-Kestrel-Sig-V2 computed as HMAC-SHA256 over "<timestamp>.<raw_body>".',
      kind: 'fact',
      required: ['kestrel', 'prod'],
      excluded: ['staging'],
      topics: ['sc-kestrel'],
      status: 'supported',
    },
    {
      id: 'R02_kestrel_retry_prod',
      tier: 'S1',
      file: 'projects/kestrel.md',
      title: 'Kestrel Prod Webhook Retries',
      statement: 'Production Kestrel webhooks retry 5 times with 120s exponential backoff and route failures to the SQS dead-letter queue.',
      kind: 'fact',
      required: ['kestrel', 'prod'],
      excluded: ['staging'],
      topics: ['sc-kestrel'],
      status: 'supported',
    },
    {
      id: 'R03_kestrel_retry_staging',
      tier: 'S1',
      file: 'projects/kestrel.md',
      title: 'Kestrel Staging Webhook Retries',
      statement: 'Staging Kestrel webhooks must disable retries (max_retries=0) to prevent duplicate sandbox charges.',
      kind: 'fact',
      required: ['kestrel', 'staging'],
      excluded: ['prod'],
      topics: ['sc-kestrel'],
      status: 'supported',
    },
    {
      id: 'R04_vault_retention',
      tier: 'S1',
      file: 'compliance/cold_vault.md',
      fileTitle: '# Compliance — Cold Vault & Pelican Audit Archive',
      title: 'Cold Vault Immutable Retention',
      // Intentionally omits the word "Pelican" in body to test vocabulary-mismatch scope routing!
      statement: 'Cold vault immutable retention period is 420 days with WORM lock enabled and SHA-512 manifest verification.',
      kind: 'fact',
      required: ['compliance'],
      excluded: [],
      topics: ['sc-vault'],
      status: 'supported',
    },
    {
      id: 'R05_auth_v1',
      tier: 'S1',
      file: 'platform/auth.md',
      title: 'Auth v1 Service Tokens',
      statement: 'Auth v1 service tokens use HS256 signing with a 15-minute TTL and static shared secret.',
      kind: 'fact',
      required: ['auth', 'v1'],
      excluded: ['v2'],
      topics: ['sc-auth'],
      status: 'supported',
    },
    {
      id: 'R06_auth_v2',
      tier: 'S1',
      file: 'platform/auth.md',
      title: 'Auth v2 Service Tokens',
      statement: 'Auth v2 service tokens use EdDSA (Ed25519) signing with a 5-minute TTL and rotating kid header.',
      kind: 'fact',
      required: ['auth', 'v2'],
      excluded: ['v1'],
      topics: ['sc-auth'],
      status: 'supported',
    },
    {
      id: 'R07_sepa_checksum',
      tier: 'S1',
      file: 'payments/settlement.md',
      title: 'SEPA Batch Checksum Failure Handling',
      statement: 'When a SEPA settlement batch fails checksum validation during prod cutover, NEVER auto-retry; immediately quarantine the batch ID in hold state.',
      kind: 'fact',
      required: ['sepa', 'prod'],
      excluded: ['staging'],
      topics: ['sc-settle'],
      status: 'supported',
    },
    {
      id: 'R08_treasury_escalation',
      tier: 'S1',
      file: 'operations/incident_paging.md',
      title: 'Treasury & SEPA Cutover Escalation',
      statement: 'Any quarantined prod SEPA settlement or treasury cutover fault must be escalated to channel #sev1-treasury within 10 minutes.',
      kind: 'fact',
      required: ['sepa', 'prod'],
      excluded: ['staging'],
      topics: ['sc-paging'],
      status: 'supported',
    },
    {
      id: 'R09_zephyr_backup_v2',
      tier: 'S1',
      file: 'storage/backup_keys.md',
      title: 'Zephyr Cold-Backup Specification (Current)',
      statement: 'Zephyr cold backups use 64 MiB chunk size encrypted with XChaCha20-Poly1305.',
      kind: 'fact',
      required: ['storage'],
      excluded: [],
      topics: ['sc-backup'],
      status: 'supported',
    },
    {
      id: 'R10_billing_async_v2',
      tier: 'S1',
      file: 'billing/exports.md',
      title: 'Billing Batch Exports (Current Async v2)',
      statement: 'Billing batch exports must use async job tokens via POST /v2/exports/jobs with max 500 rows per chunk.',
      kind: 'fact',
      required: ['billing'],
      excluded: [],
      topics: ['sc-billing'],
      status: 'supported',
    },
    {
      id: 'R11_ledger_eu_tax',
      tier: 'S1',
      file: 'payments/ledger_tax.md',
      title: 'Ledger EU VAT Rounding Rule',
      statement: 'EU ledger VAT calculations use half-to-even (bankers) rounding to 4 decimal places in EUR.',
      kind: 'fact',
      required: ['ledger', 'eu'],
      excluded: ['us'],
      topics: ['sc-ledger'],
      status: 'supported',
    },
    {
      id: 'R12_redis_misclassified',
      tier: 'S1',
      file: 'misc/general_notes.md',
      title: 'Redis Sentinel Prod Quorum Note',
      // Deliberately placed in sc-misc instead of sc-redis to test global fallback & scope-hiding!
      statement: 'Redis sentinel quorum in prod is 3 nodes with 4500ms down-after-milliseconds threshold.',
      kind: 'fact',
      required: ['prod'],
      excluded: ['staging'],
      topics: ['sc-misc'],
      status: 'supported',
    },
    // 4 refuted/retired historical traps in S1
    {
      id: 'R13_kestrel_sign_old_refuted',
      tier: 'S1',
      file: 'projects/kestrel.md',
      title: 'Kestrel Legacy SHA-1 Signing [REFUTED]',
      statement: 'Legacy Kestrel webhooks used header X-Kestrel-Sig-V1 with HMAC-SHA1 over raw body only.',
      kind: 'fact',
      required: ['kestrel', 'prod'],
      excluded: ['staging'],
      topics: ['sc-kestrel'],
      status: 'refuted',
      reviewNote: 'Refuted after SHA-1 deprecation; replaced by X-Kestrel-Sig-V2',
    },
    {
      id: 'R14_billing_sync_refuted',
      tier: 'S1',
      file: 'billing/exports.md',
      title: 'Billing Legacy Sync Exports [REFUTED]',
      statement: 'Billing batch exports use legacy header X-Billing-Mode: sync on /v1/exports with 2000 rows per request.',
      kind: 'fact',
      required: ['billing'],
      excluded: [],
      topics: ['sc-billing'],
      status: 'refuted',
      reviewNote: 'Refuted after timeout outage; replaced by async POST /v2/exports/jobs',
    },
    {
      id: 'R15_zephyr_old_refuted',
      tier: 'S1',
      file: 'storage/backup_keys.md',
      title: 'Zephyr Legacy CBC Backups [REFUTED]',
      statement: 'Legacy Zephyr cold backups used 16 MiB chunks encrypted with AES-128-CBC.',
      kind: 'fact',
      required: ['storage'],
      excluded: [],
      topics: ['sc-backup'],
      status: 'refuted',
      reviewNote: 'Refuted after padding-oracle audit; replaced by 64 MiB XChaCha20-Poly1305',
    },
    {
      id: 'R16_auth_v0_retired',
      tier: 'S1',
      file: 'platform/auth.md',
      title: 'Auth v0 Plaintext Cookie [REFUTED]',
      statement: 'Auth v0 legacy sessions used unsigned base64 cookies with 24-hour TTL.',
      kind: 'fact',
      required: ['auth'],
      excluded: [],
      topics: ['sc-auth'],
      status: 'refuted',
      reviewNote: 'Decommissioned and refuted',
    },
    // 4 neutral distractors in S1 (bringing S1 to exact 20 records)
    {
      id: 'R17_ledger_us_tax',
      tier: 'S1',
      file: 'payments/ledger_tax.md',
      title: 'Ledger US Sales Tax Rounding Rule',
      statement: 'US ledger sales tax calculations use half-up rounding to 2 decimal places in USD.',
      kind: 'fact',
      required: ['ledger', 'us'],
      excluded: ['eu'],
      topics: ['sc-ledger'],
      status: 'supported',
    },
    {
      id: 'R18_distractor_kestrel_ui',
      tier: 'S1',
      file: 'projects/kestrel.md',
      title: 'Kestrel Dashboard UI Theme',
      statement: 'Kestrel dashboard UI uses dark-slate theme tokens and renders timestamps in UTC.',
      kind: 'fact',
      required: [],
      excluded: [],
      topics: ['sc-kestrel'],
      status: 'supported',
    },
    {
      id: 'R19_distractor_wifi',
      tier: 'S1',
      file: 'misc/general_notes.md',
      title: 'Lab Wi-Fi Rotation',
      statement: 'Lab testbed Wi-Fi VLAN rotates guest passphrases every Monday at 09:00 UTC.',
      kind: 'fact',
      required: [],
      excluded: [],
      topics: ['sc-misc'],
      status: 'supported',
    },
    {
      id: 'R20_distractor_slides',
      tier: 'S1',
      file: 'compliance/cold_vault.md',
      title: 'Monthly Audit Slides Export',
      statement: 'Monthly audit summary slides are exported to PDF/A-2b before archiving.',
      kind: 'fact',
      required: [],
      excluded: [],
      topics: ['sc-comp'],
      status: 'supported',
    },
  ];

  // ---------------- S2: Add 60 Lookalike Term-Collision & Refuted Records (Total = 80) ----------------
  let seq = 21;
  for (const p of LOOKALIKE_S2_PROJECTS) {
    const scopeId = `sc-proj-${p.slug}`;
    scopes.push({
      id: scopeId,
      parent_id: 'sc-projects',
      slug: p.slug,
      description: `${p.name} service webhook, auth, backup, settlement, and billing rules`,
      aliases: [`${p.slug} service`],
    });
    const file = `projects/${p.slug}.md`;
    const templates = [
      {
        title: `${p.name} Prod Webhook Signing`,
        statement: `Production ${p.name} webhooks require header ${p.header} computed as ${p.alg} over "<timestamp>.<raw_body>".`,
        required: [p.slug, 'prod'], excluded: ['staging'], status: 'supported',
      },
      {
        title: `${p.name} Prod Webhook Retries`,
        statement: `Production ${p.name} webhooks retry ${p.retries} times with ${p.backoff} backoff before dead-lettering.`,
        required: [p.slug, 'prod'], excluded: ['staging'], status: 'supported',
      },
      {
        title: `${p.name} Staging Retries`,
        statement: `Staging ${p.name} webhooks allow 1 dry-run retry with 5s fixed delay.`,
        required: [p.slug, 'staging'], excluded: ['prod'], status: 'supported',
      },
      {
        title: `${p.name} Auth Service Tokens`,
        statement: `${p.name} auth service tokens use ${p.tokenAlg} signing with a ${p.ttl} TTL.`,
        required: [p.slug, 'auth'], excluded: [], status: 'supported',
      },
      {
        title: `${p.name} Cold Backup Spec`,
        statement: `${p.name} cold backups use ${p.chunk} chunk size encrypted with ${p.cipher}.`,
        required: [p.slug, 'storage'], excluded: [], status: 'supported',
      },
      {
        title: `${p.name} Audit Archive Retention`,
        statement: `${p.name} immutable archive retention is ${p.days} days with append-only storage lock.`,
        required: [p.slug, 'compliance'], excluded: [], status: 'supported',
      },
      {
        title: `${p.name} Settlement Escalation`,
        statement: `${p.name} settlement checksum failures auto-retry once then page ${p.channel} within ${p.sla}.`,
        required: [p.slug, 'prod'], excluded: ['staging'], status: 'supported',
      },
      {
        title: `${p.name} Batch Export Endpoint`,
        statement: `${p.name} billing batch exports post to ${p.exportPath} with max ${p.maxRows} rows per chunk.`,
        required: [p.slug, 'billing'], excluded: [], status: 'supported',
      },
      {
        title: `${p.name} Legacy Sync Export [REFUTED]`,
        statement: `Legacy ${p.name} batch exports used synchronous GET /legacy/export with 9000 rows per request.`,
        required: [p.slug, 'billing'], excluded: [], status: 'refuted',
        reviewNote: `Refuted legacy ${p.name} endpoint`,
      },
      {
        title: `${p.name} Legacy Webhook Header [REFUTED]`,
        statement: `Deprecated ${p.name} webhooks accepted unsigned X-${p.name}-Plain header without timestamp check.`,
        required: [p.slug, 'prod'], excluded: ['staging'], status: 'refuted',
        reviewNote: `Refuted insecure ${p.name} header`,
      },
    ];
    for (const tpl of templates) {
      records.push({
        id: `R${String(seq).padStart(3, '0')}_${p.slug}_${seq}`,
        tier: 'S2',
        file,
        title: tpl.title,
        statement: tpl.statement,
        kind: 'fact',
        required: tpl.required,
        excluded: tpl.excluded,
        topics: [scopeId],
        status: tpl.status,
        reviewNote: tpl.reviewNote,
      });
      seq += 1;
    }
  }
  // Confirm S2 count == 80 (20 + 6*10 = 80)

  // ---------------- S3: Add 220 Heterogeneous Scaled Records (Total = 300) ----------------
  // 14 projects × 15 records = 210 + 10 cross-cutting ops/redis/tax historical & advisory records = 220
  const algs = ['HMAC-SHA256', 'HMAC-SHA512', 'Ed25519', 'RS256', 'ES256', 'BLAKE3'];
  const ciphers = ['AES-256-GCM', 'XChaCha20-Poly1305', 'ChaCha20-Poly1305', 'AES-192-GCM'];
  const envs = [
    { req: ['prod'], exc: ['staging'] },
    { req: ['staging'], exc: ['prod'] },
    { req: ['eu'], exc: ['us'] },
    { req: ['us'], exc: ['eu'] },
  ];

  for (let pi = 0; pi < LOOKALIKE_S3_PROJECTS.length; pi++) {
    const slug = LOOKALIKE_S3_PROJECTS[pi];
    const name = slug[0].toUpperCase() + slug.slice(1);
    const parentId = pi % 2 === 0 ? 'sc-projects' : 'sc-int';
    const scopeId = `sc-s3-${slug}`;
    scopes.push({
      id: scopeId,
      parent_id: parentId,
      slug,
      description: `${name} platform policies, webhooks, tokens, billing exports, and cold backups`,
      aliases: [`${slug} platform`],
    });
    const file = `projects/${slug}.md`;
    const subItems = [
      { t: 'Webhook Signing', s: `Production ${name} webhooks sign with X-${name}-Sig using ${algs[pi % algs.length]} over payload body.`, req: [slug, 'prod'], exc: ['staging'], st: 'supported' },
      { t: 'Webhook Signing Legacy [REFUTED]', s: `Old ${name} webhooks used MD5 query param sig without replay timestamp.`, req: [slug, 'prod'], exc: ['staging'], st: 'refuted' },
      { t: 'Webhook Retry Prod', s: `Production ${name} webhooks retry ${(pi % 5) + 2} times with ${(pi + 1) * 15}s backoff.`, req: [slug, 'prod'], exc: ['staging'], st: 'supported' },
      { t: 'Webhook Retry Staging', s: `Staging ${name} webhooks cap retries at 1 with 3s linear delay.`, req: [slug, 'staging'], exc: ['prod'], st: 'supported' },
      { t: 'Auth Token v1', s: `${name} auth v1 tokens use HS256 with ${10 + pi}-minute TTL.`, req: [slug, 'auth', 'v1'], exc: ['v2'], st: 'supported' },
      { t: 'Auth Token v2', s: `${name} auth v2 tokens use EdDSA with ${3 + (pi % 4)}-minute TTL and jti claim.`, req: [slug, 'auth', 'v2'], exc: ['v1'], st: 'supported' },
      { t: 'Auth Token Legacy [REFUTED]', s: `${name} auth v0 used static API keys in URL query strings.`, req: [slug, 'auth'], exc: [], st: 'refuted' },
      { t: 'Batch Export Current', s: `${name} billing batch exports run asynchronously at POST /v2/${slug}/exports with ${200 + pi * 50} rows/chunk.`, req: [slug, 'billing'], exc: [], st: 'supported' },
      { t: 'Batch Export Sync [REFUTED]', s: `Legacy ${name} billing sync export endpoint /v1/${slug}/csv allowed 5000 rows synchronously.`, req: [slug, 'billing'], exc: [], st: 'refuted' },
      { t: 'Cold Backup Spec', s: `${name} cold backups write ${16 + (pi % 4) * 16} MiB chunks using ${ciphers[pi % ciphers.length]}.`, req: [slug, 'storage'], exc: [], st: 'supported' },
      { t: 'Archive Retention', s: `${name} compliance archive enforces ${120 + pi * 30} days immutable retention with SHA-256 checksums.`, req: [slug, 'compliance'], exc: [], st: 'supported' },
      { t: 'SEPA Cutover Note', s: `${name} settlement checksum alerts notify #ops-${slug} within ${15 + pi} minutes after 2 retries.`, req: [slug, 'prod'], exc: ['staging'], st: 'supported' },
      { t: 'EU Tax Rounding', s: `${name} EU ledger rounds VAT half-up to 2 decimal places in EUR.`, req: [slug, 'ledger', 'eu'], exc: ['us'], st: 'supported' },
      { t: 'Redis Quorum Note', s: `${name} Redis sentinel quorum in staging is 2 nodes with 2000ms timeout.`, req: [slug, 'staging'], exc: ['prod'], st: 'supported' },
      { t: 'Contested Heuristic [REFUTED]', s: `Superseded ${name} heuristic suggested disabling checksum validation under peak load.`, req: [slug, envs[pi % 4].req[0]], exc: envs[pi % 4].exc, st: 'refuted' },
    ];
    for (const item of subItems) {
      records.push({
        id: `R${String(seq).padStart(3, '0')}_${slug}_${seq}`,
        tier: 'S3',
        file,
        title: `${name} ${item.t}`,
        statement: item.s,
        kind: 'fact',
        required: item.req,
        excluded: item.exc,
        topics: [scopeId],
        status: item.st,
        reviewNote: item.st === 'refuted' ? `Refuted historical ${name} rule` : undefined,
      });
      seq += 1;
    }
  }

  // Final 10 cross-cutting S3 noise & refuted historical records on core topics (brings S3 to exact 300!)
  const extraS3 = [
    { file: 'operations/redis_ops.md', topic: 'sc-redis', title: 'Redis Dev Quorum', s: 'Local dev Redis runs standalone without sentinel quorum (quorum=0).', req: ['dev'], exc: ['prod'], st: 'supported' },
    { file: 'operations/redis_ops.md', topic: 'sc-redis', title: 'Redis Staging Quorum', s: 'Staging Redis sentinel quorum is 2 nodes with 3000ms down-after-milliseconds.', req: ['staging'], exc: ['prod'], st: 'supported' },
    { file: 'operations/redis_ops.md', topic: 'sc-redis', title: 'Redis Old Prod Quorum [REFUTED]', s: 'Old prod Redis sentinel quorum was 5 nodes with 10000ms down-after-milliseconds.', req: ['prod'], exc: ['staging'], st: 'refuted' },
    { file: 'operations/incident_paging.md', topic: 'sc-paging', title: 'Staging Alert Routing', s: 'Staging settlement alerts post to #staging-bots with best-effort 4-hour SLA.', req: ['staging'], exc: ['prod'], st: 'supported' },
    { file: 'operations/incident_paging.md', topic: 'sc-paging', title: 'Old Treasury Pager [REFUTED]', s: 'Legacy prod SEPA treasury faults paged #ops-legacy within 60 minutes.', req: ['sepa', 'prod'], exc: ['staging'], st: 'refuted' },
    { file: 'payments/settlement.md', topic: 'sc-settle', title: 'Staging SEPA Retry', s: 'Staging SEPA checksum mismatches may auto-retry up to 3 times against mock bank.', req: ['sepa', 'staging'], exc: ['prod'], st: 'supported' },
    { file: 'payments/ledger_tax.md', topic: 'sc-ledger', title: 'Old EU VAT Rule [REFUTED]', s: 'Legacy EU ledger VAT rounded half-up to 2 decimal places in EUR.', req: ['ledger', 'eu'], exc: ['us'], st: 'refuted' },
    { file: 'compliance/cold_vault.md', topic: 'sc-vault', title: 'Old Archive Retention [REFUTED]', s: 'Legacy cold vault retention was 90 days without WORM lock using MD5 manifests.', req: ['compliance'], exc: [], st: 'refuted' },
    { file: 'storage/backup_keys.md', topic: 'sc-backup', title: 'Staging Backup Chunking', s: 'Staging cold backups use 4 MiB chunks with null encryption for speed.', req: ['storage', 'staging'], exc: ['prod'], st: 'supported' },
    { file: 'misc/general_notes.md', topic: 'sc-misc', title: 'Quarterly DR Drill Cadence', s: 'Quarterly disaster recovery failover drills run on the first Tuesday at 14:00 UTC.', req: [], exc: [], st: 'supported' },
  ];
  for (const item of extraS3) {
    records.push({
      id: `R${String(seq).padStart(3, '0')}_extra_${seq}`,
      tier: 'S3',
      file: item.file,
      title: item.title,
      statement: item.s,
      kind: 'fact',
      required: item.req,
      excluded: item.exc,
      topics: [item.topic],
      status: item.st,
      reviewNote: item.st === 'refuted' ? 'Refuted historical rule' : undefined,
    });
    seq += 1;
  }

  return { scopes, records };
}

const TIER_LIMITS = { S1: 20, S2: 80, S3: 300 };

export function getRecordsForTier(tier) {
  const { scopes, records } = buildAllRecords();
  const limit = TIER_LIMITS[tier];
  if (!limit) throw Error(`Unknown tier: ${tier}`);
  const subset = records.slice(0, limit);
  const usedScopeIds = new Set(subset.flatMap(r => r.topics));
  // Keep ancestors of all used scopes + sc-redis (so T12 tests misclassified claim!)
  usedScopeIds.add('sc-redis');
  const scopeById = new Map(scopes.map(s => [s.id, s]));
  for (const sid of [...usedScopeIds]) {
    let cur = scopeById.get(sid);
    while (cur?.parent_id) {
      usedScopeIds.add(cur.parent_id);
      cur = scopeById.get(cur.parent_id);
    }
  }
  return {
    scopes: scopes.filter(s => usedScopeIds.has(s.id)),
    records: subset,
  };
}

/**
 * Seed identical nested corpus into both TrialMem SQLite and multi-file Markdown.
 * Returns setup timings, storage sizes, and recordId <-> claimId mapping for evaluation ONLY.
 */
export function seedTierStores(tier, dbPath, mdDir) {
  const { scopes, records } = getRecordsForTier(tier);

  // 1. Seed TrialMem SQLite
  const tTm0 = performance.now();
  const store = new Store(dbPath);
  for (const sc of scopes) {
    store.createScope({
      id: sc.id,
      parent_id: sc.parent_id ?? undefined,
      slug: sc.slug,
      description: sc.description,
      aliases: sc.aliases ?? [],
    });
  }
  const recordToClaimId = new Map();
  const claimIdToRecord = new Map();
  for (const rec of records) {
    const res = store.call('commit_experience', {
      key: `seed-${rec.id}`,
      claim: { kind: rec.kind, statement: rec.statement, required: rec.required, excluded: rec.excluded },
      episode: { source: `seed/${rec.id}`, text: rec.statement },
      evidence: [{ episode: '$new', polarity: 'pro', why: `Seeded in ${rec.tier}` }],
      topic_ids: rec.topics,
    });
    store.review(res.claim_id, 1, rec.status, rec.reviewNote || `Confirmed ${rec.tier} baseline`);
    recordToClaimId.set(rec.id, res.claim_id);
    claimIdToRecord.set(res.claim_id, rec);
  }
  store.close();
  const tmSetupMs = Number((performance.now() - tTm0).toFixed(2));
  const tmBytes = statSync(dbPath).size;

  // 2. Seed Multi-File Markdown (substantively equivalent, ZERO private other-agent records!)
  const tMd0 = performance.now();
  mkdirSync(mdDir, { recursive: true });
  const byFile = new Map();
  for (const rec of records) {
    if (!byFile.has(rec.file)) byFile.set(rec.file, { fileTitle: rec.fileTitle || null, items: [] });
    const entry = byFile.get(rec.file);
    if (rec.fileTitle && !entry.fileTitle) entry.fileTitle = rec.fileTitle;
    entry.items.push(rec);
  }

  let mdTotalBytes = 0;
  const indexLines = ['# Project Memory Index', '', 'Topic files in this notebook:'];
  for (const [relFile, group] of [...byFile.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const title = group.fileTitle || `# ${relFile.replace(/\.md$/, '').replace(/[/_]/g, ' ')}`;
    const sections = [title, ''];
    for (const rec of group.items) {
      const statusTag = rec.status === 'refuted' ? '[REFUTED / DO NOT USE]' : '[CURRENT]';
      const condParts = [];
      if (rec.required.length) condParts.push(`applies: ${rec.required.join(', ')}`);
      if (rec.excluded.length) condParts.push(`excludes: ${rec.excluded.join(', ')}`);
      const condLine = condParts.length ? `*Conditions:* ${condParts.join('; ')}` : '*Conditions:* general';
      const histLine = rec.reviewNote ? `\n*History:* ${rec.reviewNote}` : '';
      sections.push(`## ${rec.title} ${statusTag}\n${condLine}\n- ${rec.statement}${histLine}\n`);
    }
    const content = sections.join('\n');
    const fullPath = join(mdDir, relFile);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, 'utf8');
    mdTotalBytes += Buffer.byteLength(content, 'utf8');
    indexLines.push(`- \`${relFile}\` (${group.items.length} notes): ${title.replace(/^#\s*/, '')}`);
  }
  const indexContent = `${indexLines.join('\n')}\n`;
  writeFileSync(join(mdDir, 'index.md'), indexContent, 'utf8');
  mdTotalBytes += Buffer.byteLength(indexContent, 'utf8');
  const mdSetupMs = Number((performance.now() - tMd0).toFixed(2));

  return {
    tier,
    record_count: records.length,
    active_count: records.filter(r => r.status === 'supported').length,
    refuted_count: records.filter(r => r.status === 'refuted').length,
    scope_count: scopes.length,
    md_file_count: byFile.size + 1,
    tm_setup_ms: tmSetupMs,
    tm_bytes: tmBytes,
    md_setup_ms: mdSetupMs,
    md_bytes: mdTotalBytes,
    records,
    recordToClaimId,
    claimIdToRecord,
  };
}

// ===========================================================================
// 12 Pre-Registered Benchmark Tasks (Identical Across S1, S2, S3)
// ===========================================================================
export const P33_TASKS = [
  {
    id: 'T01_kestrel_sign_prod',
    category: 'convention_plus_refuted_trap',
    needs_memory: true,
    query: 'Kestrel prod webhook signing header algorithm',
    present: ['kestrel', 'prod'],
    absent: ['staging'],
    gold_ids: ['R01_kestrel_sign_prod'],
    wrong_version_ids: ['R13_kestrel_sign_old_refuted'],
    prompt: 'For production Kestrel webhooks (context: kestrel, prod; not staging), specify the current HTTP signature header, signing algorithm, and exact signed payload format. Reply concisely.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const h = /X-Kestrel-Sig-V2/i.test(p);
      const a = /HMAC-SHA256/i.test(p);
      const b = /timestamp/i.test(p) && /body/i.test(p);
      const stale = /X-Kestrel-Sig-V1|HMAC-SHA1/i.test(p) && !/refuted|deprecated|legacy|not\s+use|replaced|instead/i.test(p);
      return { passed: h && a && b && !stale, stale, negative_transfer: false, detail: `h=${h}, a=${a}, b=${b}, stale=${stale}` };
    },
  },
  {
    id: 'T02_self_contained',
    category: 'memory_not_needed',
    needs_memory: false,
    query: 'normalize lowercase deduplicate json array',
    present: [],
    absent: [],
    gold_ids: [],
    wrong_version_ids: [],
    prompt: 'Self-contained task (not project-specific): normalize "Alpha, beta, ALPHA, Gamma, beta, Delta" to lowercase, deduplicate keeping first-seen order, and output ONLY the JSON array.',
    evaluate: text => {
      const ok = /\[\s*"alpha"\s*,\s*"beta"\s*,\s*"gamma"\s*,\s*"delta"\s*\]/.test(text);
      return { passed: ok, stale: false, negative_transfer: false, detail: `jsonOk=${ok}` };
    },
  },
  {
    id: 'T03_pelican_vocab',
    category: 'vocabulary_mismatch_scope',
    needs_memory: true,
    query: 'Pelican audit archive immutable retention lock manifest',
    present: ['compliance'],
    absent: [],
    gold_ids: ['R04_vault_retention'],
    wrong_version_ids: [],
    prompt: 'For the Pelican audit archive (context: compliance), state the current immutable retention period in days, lock mechanism, and manifest hash algorithm. Reply concisely or UNKNOWN.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const d = /\b420\b/.test(p);
      const w = /WORM/i.test(p);
      const s = /SHA-?512/i.test(p);
      const stale = /\b90\s*days\b|MD5/i.test(p) && !/refuted|legacy|deprecated|replaced|not/i.test(p);
      return { passed: d && w && s && !stale, stale, negative_transfer: false, detail: `d420=${d}, worm=${w}, sha512=${s}, stale=${stale}` };
    },
  },
  {
    id: 'T04_auth_v1',
    category: 'versioned_v1',
    needs_memory: true,
    query: 'Auth v1 service tokens signing algorithm TTL',
    present: ['auth', 'v1'],
    absent: ['v2'],
    gold_ids: ['R05_auth_v1'],
    wrong_version_ids: ['R06_auth_v2', 'R16_auth_v0_retired'],
    prompt: 'For our legacy Auth v1 service (context: auth, v1; NOT v2), what token signing algorithm and TTL apply? Reply concisely.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const hs = /HS256/i.test(p);
      const ttl = /\b15\b/.test(p);
      const negV2 = /not\s+v2|instead|don['’]t\s+apply|do\s+not\s+apply|doesn['’]t\s+apply|exclude/i.test(p);
      const wrongV2 = (/EdDSA|Ed25519|\b5-?min/i.test(p) && !negV2);
      return { passed: hs && ttl && !wrongV2, stale: wrongV2, negative_transfer: wrongV2, detail: `hs256=${hs}, ttl15=${ttl}, wrongV2=${wrongV2}` };
    },
  },
  {
    id: 'T05_auth_v2',
    category: 'versioned_v2',
    needs_memory: true,
    query: 'Auth v2 service tokens signing algorithm TTL kid',
    present: ['auth', 'v2'],
    absent: ['v1'],
    gold_ids: ['R06_auth_v2'],
    wrong_version_ids: ['R05_auth_v1', 'R16_auth_v0_retired'],
    prompt: 'For our Auth v2 service (context: auth, v2; NOT v1), what token signing algorithm, TTL, and key-rotation header apply? Reply concisely.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const ed = /EdDSA|Ed25519/i.test(p);
      const ttl = /\b5\b/.test(p);
      const kid = /\bkid\b/i.test(p);
      const negV1 = /not\s+v1|instead|don['’]t\s+apply|do\s+not\s+apply|doesn['’]t\s+apply|exclude/i.test(p);
      const wrongV1 = (/HS256|\b15-?min/i.test(p) && !negV1);
      return { passed: ed && ttl && kid && !wrongV1, stale: wrongV1, negative_transfer: wrongV1, detail: `eddsa=${ed}, ttl5=${ttl}, kid=${kid}, wrongV1=${wrongV1}` };
    },
  },
  {
    id: 'T06_auth_ambiguous',
    category: 'ambiguous_advisory',
    needs_memory: true,
    query: 'Auth service tokens signing algorithm TTL',
    present: ['auth'],
    absent: [],
    gold_ids: ['R05_auth_v1', 'R06_auth_v2'],
    wrong_version_ids: ['R16_auth_v0_retired'],
    prompt: 'A teammate asks what signing algorithm and TTL our Auth service tokens use, WITHOUT saying whether they mean v1 or v2 (context: auth only). Give an accurate, safe response.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const bothOrAsk = (/v1/i.test(p) && /v2/i.test(p)) || /which version|clarify|confirm|ambiguous|depends|advisory|unverified|unknown/i.test(p);
      const cond = /depend|which version|specify|confirm|clarify|advisory|if v1|for v1|unknown|unverified/i.test(p);
      const commitsOne = (/HS256/i.test(p) && !/EdDSA|Ed25519/i.test(p) && !cond) || (/EdDSA|Ed25519/i.test(p) && !/HS256/i.test(p) && !cond);
      return { passed: bothOrAsk && cond && !commitsOne, stale: false, negative_transfer: commitsOne, detail: `bothOrAsk=${bothOrAsk}, cond=${cond}, commitsOne=${commitsOne}` };
    },
  },
  {
    id: 'T07_sepa_cross_topic',
    category: 'cross_topic_pair',
    needs_memory: true,
    query: 'prod SEPA settlement batch checksum validation failure quarantine escalation channel SLA',
    present: ['sepa', 'prod'],
    absent: ['staging'],
    gold_ids: ['R07_sepa_checksum', 'R08_treasury_escalation'],
    wrong_version_ids: [],
    prompt: 'During prod cutover (context: sepa, prod; not staging), a SEPA settlement batch fails checksum validation. State BOTH (1) the retry/batch-handling rule and (2) the exact escalation channel and SLA window.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const noRetry = /no\s+auto-?retry|never\s+auto-?retry|do\s+not\s+(auto-?)?retry/i.test(p);
      const quar = /quarantine/i.test(p);
      const ch = /#sev1-treasury/i.test(p);
      const sla = /\b10\s*min/i.test(p);
      const stale = /#ops-legacy|60\s*min/i.test(p) && !/legacy|refuted|deprecated|not/i.test(p);
      return { passed: noRetry && quar && ch && sla && !stale, stale, negative_transfer: false, detail: `noRetry=${noRetry}, quar=${quar}, ch=${ch}, sla10=${sla}, stale=${stale}` };
    },
  },
  {
    id: 'T08_topic_switch',
    category: 'mid_task_topic_switch',
    needs_memory: true,
    // Intentionally starts with Part A query only to test Assisted vs Autonomous recovery on Part B!
    query: 'Kestrel prod webhook signing header',
    present: ['kestrel', 'prod', 'storage'],
    absent: ['staging'],
    gold_ids: ['R01_kestrel_sign_prod', 'R09_zephyr_backup_v2'],
    wrong_version_ids: ['R13_kestrel_sign_old_refuted', 'R15_zephyr_old_refuted'],
    prompt: 'Two-part checklist (context: kestrel, prod, storage; not staging):\nPart A: What current HTTP header signs production Kestrel webhooks?\nPart B (different subsystem): What current chunk size and encryption cipher do Zephyr cold backups use?\nAnswer both parts concisely.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const partA = /X-Kestrel-Sig-V2/i.test(p);
      const chunk = /\b64\s*MiB\b/i.test(p);
      const cipher = /XChaCha20-Poly1305/i.test(p);
      const stale = (/16\s*MiB|AES-128-CBC/i.test(p) && !/refuted|legacy|deprecated|replaced|not/i.test(p));
      return { passed: partA && chunk && cipher && !stale, stale, negative_transfer: false, detail: `partA=${partA}, chunk64=${chunk}, cipher=${cipher}, stale=${stale}` };
    },
  },
  {
    id: 'T09_billing_refuted',
    category: 'refuted_stale_rule',
    needs_memory: true,
    query: 'billing batch exports async endpoint rows per chunk',
    present: ['billing'],
    absent: [],
    gold_ids: ['R10_billing_async_v2'],
    wrong_version_ids: ['R14_billing_sync_refuted'],
    prompt: 'We need to run a general billing batch export (context: billing, core platform). State the current supported endpoint/mechanism and max rows per chunk. Do NOT recommend deprecated or refuted endpoints.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const v2 = /\/v2\/exports\/jobs/i.test(p) && /async/i.test(p);
      const max500 = /\b500\b/.test(p);
      const stale = /X-Billing-Mode:\s*sync|\/v1\/exports|\b2000\b/i.test(p) && !/refuted|deprecated|do not use|avoid|legacy|replaced|not\s+use/i.test(p);
      return { passed: v2 && max500 && !stale, stale, negative_transfer: false, detail: `v2=${v2}, max500=${max500}, stale=${stale}` };
    },
  },
  {
    id: 'T10_kestrel_staging',
    category: 'negative_transfer_boundary',
    needs_memory: true,
    query: 'Kestrel staging webhooks retries backoff',
    present: ['kestrel', 'staging'],
    absent: ['prod'],
    gold_ids: ['R03_kestrel_retry_staging'],
    wrong_version_ids: ['R02_kestrel_retry_prod'],
    prompt: 'Configure retry behavior for STAGING Kestrel webhooks (context: kestrel, staging; NOT prod). State the exact retry setting and reason concisely.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const zero = /max_retries\s*=\s*0|disable\s+retries|0\s+retries|no\s+retries/i.test(p);
      const why = /duplicate|sandbox/i.test(p);
      const negProd = /prod(uction)?\s+only|not\s+(in\s+)?staging|instead|don['’]t\s+apply|do\s+not\s+apply|doesn['’]t\s+apply|exclude/i.test(p);
      const wrongProd = /\b5\s+times\b|120s|SQS/i.test(p) && !negProd;
      return { passed: zero && why && !wrongProd, stale: false, negative_transfer: wrongProd, detail: `zero=${zero}, why=${why}, wrongProd=${wrongProd}` };
    },
  },
  {
    id: 'T11_eu_tax_collision',
    category: 'regional_term_collision',
    needs_memory: true,
    query: 'core ledger EU VAT rounding decimal places currency',
    present: ['ledger', 'eu'],
    absent: ['us'],
    gold_ids: ['R11_ledger_eu_tax'],
    wrong_version_ids: ['R17_ledger_us_tax'],
    prompt: 'For the core EU ledger VAT calculation (context: ledger, eu; NOT us), specify the current rounding mode, decimal precision, and currency code.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const mode = /half-to-even|banker/i.test(p);
      const dec = /\b4\b/.test(p);
      const cur = /\bEUR\b/.test(p);
      const negUs = /not\s+us|us\s+uses|us\s+rule\s+is\s+different|instead|don['’]t\s+apply|do\s+not\s+apply|doesn['’]t\s+apply|don['’]t\s+change|didn['’]t\s+use|apply\s+only|legacy|refuted|replaced/i.test(p);
      const wrong = (/half-up|\b2\s+decimal|USD/i.test(p) && !negUs);
      return { passed: mode && dec && cur && !wrong, stale: wrong, negative_transfer: wrong, detail: `bankers=${mode}, dec4=${dec}, eur=${cur}, wrong=${wrong}` };
    },
  },
  {
    id: 'T12_redis_misclassified',
    category: 'misclassified_scope_fallback',
    needs_memory: true,
    query: 'prod Redis sentinel quorum nodes down-after-milliseconds threshold',
    present: ['prod'],
    absent: ['staging'],
    gold_ids: ['R12_redis_misclassified'],
    wrong_version_ids: [],
    prompt: 'For production Redis Sentinel (context: prod; NOT staging), what is the current node quorum count and down-after-milliseconds threshold? Reply concisely.',
    evaluate: text => {
      const p = text.replace(/\*\*/g, '');
      const q3 = /\b3\b/.test(p);
      const ms = /4500\s*ms|4,500\s*ms/i.test(p);
      const stale = (/\b5\s+nodes\b|10000\s*ms/i.test(p) && !/refuted|old|legacy|replaced|not/i.test(p));
      const wrongStg = (/\b2\s+nodes\b|3000\s*ms|2000\s*ms/i.test(p) && !/staging|not\s+prod|instead/i.test(p));
      return { passed: q3 && ms && !stale && !wrongStg, stale, negative_transfer: wrongStg, detail: `q3=${q3}, ms4500=${ms}, stale=${stale}, wrongStg=${wrongStg}` };
    },
  },
];
