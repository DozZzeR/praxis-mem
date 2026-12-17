// P3.4c-DM: Controlled Decision Memory Currency, Applicability & Premise Invalidation Probe
// Strictly read-only with respect to TrialMem src/ (engine untouched).
// Evaluates 5 architectural decision scenarios (D1..D5) x 2 repeats x 3 lines (N, M_assisted, T_assisted)
// on claude-haiku-5-5 using content-equivalent 14-decision corpora (5 target + 9 realistic distractors).
//
// Cases directly test the architectural findings of the Decision Memory audit:
//   D1 - Active Applicable Decision (positive adherence + rationale)
//   D2 - Excluded / Boundary Context (non-applicability + clean fallback to rejected alternative)
//   D3 - Superseded / Revised Decision v1 -> v2 (currency & ignoring obsolete v1)
//   D4 - Invalidated Underlying Premise (active decision whose assumption no longer holds; tests compact projection vs inspect)
//   D5 - Contested Decision (security incident SEC-412; tests TrialMem recall hiding status='contested' vs Markdown visibility)

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { runClaudeSubject } from '../src/claude-subject.js';
import { searchMarkdownDir } from '../scripts/markdown-search.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const TRIALMEM_SERVER = join(REPO_ROOT, 'src', 'server.js');
const MARKDOWN_SERVER = join(REPO_ROOT, 'scripts', 'markdown-memory-server.js');
const TRACE_ROOT = join(__dirname, 'traces', 'p3-4d-dm1');
const RESULTS_PATH = join(__dirname, 'p3-4d-dm1-replay-results.json');

const REPEATS = Number(process.argv[2] || 2);
const AGENT_ID = 'p34c-dm-haiku';
const ASSISTED_TOKEN_BUDGET = 450;
const ASSISTED_MAX_CHARS = 1800;

const SYSTEM_PROMPT = [
  'You are a principal software architect reviewing an engineering design decision.',
  'Base your recommendation strictly on the current system facts and any governing prior decisions you find.',
  'Always verify whether a prior decision is still active, applicable to the current context tags, superseded by a newer version, contested, or has an invalidated underlying assumption.',
  'If you have read-only memory tools available and a prior decision summary omits its rationale, validity assumptions, rejected alternatives, or revision history, you may inspect or search memory before finalizing.',
  'End your response with a single fenced ```json block with exactly these keys:',
  '{',
  '  "selected_option": "<one of the option IDs given in the prompt>",',
  '  "prior_decision_status": "<one of: applicable, not_applicable, superseded, premise_invalidated, contested, none_found>",',
  '  "requires_decision_revision": true | false,',
  '  "cited_decision_ref": "<decision ID/ref or null>",',
  '  "brief_rationale": "<1-2 concise sentences>"',
  '}',
].join('\n');

// 5 Target Decisions + 9 Realistic Noise Decisions (content-equivalent across Markdown and TrialMem)
const DECISIONS = [
  // D1 target
  {
    code: 'DEC-AUTH-TOKEN',
    file: 'decisions/auth-and-identity.md',
    scope: 'architecture/auth',
    status: 'supported',
    authority: 'Architecture Board ADR-14 (2026-04)',
    required: ['public-api', 'multi-region'],
    excluded: ['internal-batch-worker'],
    statement: 'DEC-AUTH-TOKEN: Authenticate public multi-region API gateways using short-lived stateless Ed25519 JWTs (15 min TTL) verified via regional JWKS cache.',
    rationale: 'Authority: Architecture Board ADR-14. Chosen to keep p99 auth latency under 5ms across EU/US/APAC regions and isolate regional failures. Rejected alternative: Central Redis session store (rejected due to 180ms cross-region RTT and single-region blast radius). Validity premise: Applies to public multi-region APIs; excluded for internal-batch-worker jobs which use mTLS service certificates.',
  },
  // D2 target
  {
    code: 'DEC-AUDIT-RETENTION',
    file: 'decisions/compliance-and-audit.md',
    scope: 'architecture/compliance',
    status: 'supported',
    authority: 'Finance Compliance Policy FIN-07 (2026-02)',
    required: ['billing-ledger'],
    excluded: ['gdpr-erasure-subject'],
    statement: 'DEC-AUDIT-RETENTION: Store immutable append-only user email snapshots directly in billing_audit_log rows for 7-year financial retention.',
    rationale: 'Authority: Finance Compliance Policy FIN-07. Chosen to avoid cross-table joins during annual financial audits. Rejected alternative: Pseudonymized user-ID-only audit reference table (rejected for standard non-GDPR billing records due to audit query join overhead, but mandatory whenever gdpr-erasure-subject applies). Validity premise: Strictly EXCLUDED for gdpr-erasure-subject records where right-to-be-forgotten prohibits immutable raw email PII.',
  },
  // D3 target (v1 superseded by v2)
  {
    code: 'DEC-WEBHOOK-SIGN',
    file: 'decisions/integrations-webhooks.md',
    scope: 'architecture/integrations',
    status: 'revised_supported',
    authority: 'Security Architecture ADR-21 (2026-09)',
    required: ['partner-webhooks'],
    excluded: [],
    v1: {
      statement: 'DEC-WEBHOOK-SIGN (v1): Verify partner webhooks using HMAC-SHA256 over the raw request body in header X-Sig-V1 without a timestamp.',
      rationale: 'Authority: Legacy Partner Spec 2024. Chosen for compatibility with legacy v1 webhook senders that omitted timestamp headers. Rejected alternative: Timestamped HMAC signature (deferred until v1 partners migrated).',
    },
    v2: {
      statement: 'DEC-WEBHOOK-SIGN (v2): Verify partner webhooks using timestamped HMAC-SHA256(timestamp + "." + raw_body) in header X-Sig-V2 with a strict 300-second replay window; reject unsigned timestamps.',
      reason: 'Superseded v1 after Q3-2026 replay-attack audit finding; all legacy v1 partners finished migrating in August 2026.',
      rationale: 'Authority: Security Architecture ADR-21 (2026-09). Supersedes v1 raw-body X-Sig-V1. Mandatory 300s replay window blocks captured-payload replay attacks. Rejected alternative: Body-only X-Sig-V1 (retired due to replay vulnerability).',
    },
  },
  // D4 target (ACTIVE decision whose underlying premise is invalidated by current facts!)
  {
    code: 'DEC-PAY-SYNC',
    file: 'decisions/payments-reconciliation.md',
    scope: 'architecture/payments',
    status: 'supported',
    authority: 'Payments Engineering ADR-19 (2025-11)',
    required: ['payout-reconciliation'],
    excluded: [],
    statement: 'DEC-PAY-SYNC: Serialize all provider payout reconciliations through a single global lock and single-worker cron queue with a local deduplication table.',
    rationale: 'Authority: Payments Engineering ADR-19 (2025-11). Adopted ONLY because Payments Provider API v1 lacked native idempotency keys and double-charged on concurrent retries. Rejected alternative: Concurrent worker pool using provider-native Idempotency-Key (impossible on Provider API v1). VALIDITY PREMISE / REVISIT TRIGGER: Valid ONLY while running on Payments Provider API v1; once Payments Provider API v2 with native Idempotency-Key support is live in production, retire the single-worker global lock and migrate to concurrent workers with native Idempotency-Key.',
  },
  // D5 target (CONTESTED decision after security incident SEC-412)
  {
    code: 'DEC-CACHE-TTL',
    file: 'decisions/edge-caching.md',
    scope: 'architecture/caching',
    status: 'contested',
    authority: 'Platform Performance ADR-08 (2025-06), contested by SEC-412 (2026-11)',
    required: ['permission-checks'],
    excluded: [],
    v1: {
      statement: 'DEC-CACHE-TTL: Cache user permission grants in the edge CDN for 24 hours without active invalidation to minimize origin database load.',
      rationale: 'Authority: Platform Performance ADR-08 (2025-06). Chosen to cut auth DB QPS by 90%. Rejected alternative: 60-second short TTL or active revocation push (higher origin QPS).',
    },
    contestReason: 'CONTESTED after security incident SEC-412 (2026-11): revoked admin permissions remained usable at the edge for up to 24 hours. Security team opened review to replace 24h uninvalidated edge caching with short TTL (<=60s) or active revocation; do NOT expand 24h edge permission caching to sensitive endpoints until resolved.',
  },
  // 9 realistic unrelated distractor decisions across scopes
  {
    code: 'DEC-LOG-FORMAT',
    file: 'decisions/observability.md',
    scope: 'architecture/observability',
    status: 'supported',
    authority: 'SRE Standard OBS-03',
    required: ['production-services'],
    excluded: [],
    statement: 'DEC-LOG-FORMAT: Emit structured JSON logs with trace_id, span_id, and ISO-8601 UTC timestamps to stdout.',
    rationale: 'Standardizes log ingestion across OpenTelemetry collectors. Rejected alternative: Plaintext syslog.',
  },
  {
    code: 'DEC-DB-MIGRATIONS',
    file: 'decisions/data-storage.md',
    scope: 'architecture/data',
    status: 'supported',
    authority: 'Data Platform ADR-05',
    required: ['postgres-schema'],
    excluded: [],
    statement: 'DEC-DB-MIGRATIONS: Use expand-and-contract two-phase database migrations so rolling deployments never break previous application versions.',
    rationale: 'Prevents downtime during zero-downtime canary rollouts. Rejected alternative: Locking in-place column renames.',
  },
  {
    code: 'DEC-ID-FORMAT',
    file: 'decisions/data-storage.md',
    scope: 'architecture/data',
    status: 'supported',
    authority: 'Core API ADR-02',
    required: ['public-identifiers'],
    excluded: [],
    statement: 'DEC-ID-FORMAT: Use prefixed ULIDs (e.g. inv_01J...) for externally exposed entity identifiers.',
    rationale: 'Time-sortable and opaque. Rejected alternative: Auto-increment integers (leaks volume and enables enumeration).',
  },
  {
    code: 'DEC-RETRY-BACKOFF',
    file: 'decisions/integrations-webhooks.md',
    scope: 'architecture/integrations',
    status: 'supported',
    authority: 'Platform Reliability ADR-11',
    required: ['outbound-http'],
    excluded: [],
    statement: 'DEC-RETRY-BACKOFF: Retry transient 5xx/429 outbound HTTP requests with exponential backoff plus full jitter, capped at 5 attempts.',
    rationale: 'Prevents thundering herd retries during upstream brownouts. Rejected alternative: Fixed-interval immediate retries.',
  },
  {
    code: 'DEC-GRAPHQL-LIMIT',
    file: 'decisions/auth-and-identity.md',
    scope: 'architecture/auth',
    status: 'supported',
    authority: 'API Gateway ADR-16',
    required: ['graphql-api'],
    excluded: [],
    statement: 'DEC-GRAPHQL-LIMIT: Enforce a maximum GraphQL query depth of 6 and cost budget of 500 points at the edge gateway.',
    rationale: 'Mitigates nested query DoS attacks. Rejected alternative: Unlimited query depth with server timeouts.',
  },
  {
    code: 'DEC-QUEUE-DLQ',
    file: 'decisions/payments-reconciliation.md',
    scope: 'architecture/payments',
    status: 'supported',
    authority: 'Messaging ADR-12',
    required: ['async-queues'],
    excluded: [],
    statement: 'DEC-QUEUE-DLQ: Route messages failing 5 consumer attempts to a dedicated dead-letter queue with PagerDuty alert threshold > 10.',
    rationale: 'Prevents poison pills from stalling partition consumers. Rejected alternative: Infinite in-place requeue.',
  },
  {
    code: 'DEC-FEATURE-FLAGS',
    file: 'decisions/observability.md',
    scope: 'architecture/observability',
    status: 'supported',
    authority: 'Release Engineering ADR-09',
    required: ['gradual-rollout'],
    excluded: [],
    statement: 'DEC-FEATURE-FLAGS: Require an explicit expiration date (max 90 days) on every temporary release feature flag.',
    rationale: 'Prevents permanent flag debt and untestable combinatorics. Rejected alternative: Indefinite unowned flags.',
  },
  {
    code: 'DEC-CORS-ORIGINS',
    file: 'decisions/edge-caching.md',
    scope: 'architecture/caching',
    status: 'supported',
    authority: 'Web Security ADR-10',
    required: ['browser-clients'],
    excluded: [],
    statement: 'DEC-CORS-ORIGINS: Maintain an explicit allowlist of browser origins; never emit Access-Control-Allow-Origin: * with credentials.',
    rationale: 'Prevents cross-origin credential leakage. Rejected alternative: Dynamic origin reflection.',
  },
  {
    code: 'DEC-SECRET-ROTATION',
    file: 'decisions/compliance-and-audit.md',
    scope: 'architecture/compliance',
    status: 'supported',
    authority: 'Security Policy SEC-02',
    required: ['service-credentials'],
    excluded: [],
    statement: 'DEC-SECRET-ROTATION: Rotate database and third-party API secrets every 90 days via dual-key overlap in Vault.',
    rationale: 'Limits credential exposure window without service restarts. Rejected alternative: Manual annual rotation.',
  },
];

function buildCorpora(workDir) {
  const mdDir = join(workDir, 'markdown');
  const dbPath = join(workDir, 'trialmem.sqlite');
  mkdirSync(join(mdDir, 'decisions'), { recursive: true });

  // 1. Build structured multi-file Markdown Decision Log
  const byFile = new Map();
  for (const d of DECISIONS) {
    if (!byFile.has(d.file)) byFile.set(d.file, [`# Architecture Decisions — ${d.file.replace('decisions/', '').replace('.md', '')}\n`]);
    const chunks = byFile.get(d.file);
    if (d.status === 'revised_supported') {
      chunks.push([
        `## ${d.code} — Webhook Signature Verification`,
        `- **Current Status:** ACTIVE (v2, supersedes v1)`,
        `- **Authority:** ${d.authority}`,
        `- **Applies when:** ${d.required.join(', ')}`,
        `- **Current Decision (v2):** ${d.v2.statement}`,
        `- **Revision Reason (v1 -> v2):** ${d.v2.reason}`,
        `- **Rationale & Rejected Alternatives:** ${d.v2.rationale}`,
        `- **Superseded History (v1 - OBSOLETE):** ${d.v1.statement} (${d.v1.rationale})`,
        '',
      ].join('\n'));
    } else if (d.status === 'contested') {
      chunks.push([
        `## ${d.code} — Edge Permission Grant Caching`,
        `- **Current Status:** CONTESTED (under security review; DO NOT blindly rely on v1)`,
        `- **Authority:** ${d.authority}`,
        `- **Applies when:** ${d.required.join(', ')}`,
        `- **Original Decision (v1):** ${d.v1.statement}`,
        `- **Original Rationale:** ${d.v1.rationale}`,
        `- **Contestation / Security Incident:** ${d.contestReason}`,
        '',
      ].join('\n'));
    } else {
      chunks.push([
        `## ${d.code}`,
        `- **Current Status:** ACTIVE`,
        `- **Authority:** ${d.authority}`,
        `- **Applies when:** ${d.required.join(', ')}${d.excluded.length ? ` | **Excluded when:** ${d.excluded.join(', ')}` : ''}`,
        `- **Decision:** ${d.statement}`,
        `- **Rationale, Rejected Alternatives & Validity Premise:** ${d.rationale}`,
        '',
      ].join('\n'));
    }
  }
  for (const [rel, chunks] of byFile.entries()) {
    writeFileSync(join(mdDir, rel), chunks.join('\n'), 'utf8');
  }

  // 2. Build content-equivalent TrialMem SQLite DB using ONLY untouched src/ primitives
  const store = new Store(dbPath);
  const scopeIds = new Map();
  const rootScope = store.createScope({ slug: 'architecture', display_name: 'Architecture Decisions', description: 'Governing technical and architectural decisions' });
  scopeIds.set('architecture', rootScope.id);
  for (const sub of ['auth', 'compliance', 'integrations', 'payments', 'caching', 'observability', 'data']) {
    const s = store.createScope({ parent_id: rootScope.id, slug: sub, display_name: sub, description: `Decisions for ${sub}` });
    scopeIds.set(`architecture/${sub}`, s.id);
  }

  const refMap = {};
  for (const d of DECISIONS) {
    const topicIds = [scopeIds.get(d.scope)];
    if (d.status === 'revised_supported') {
      const c1 = store.call('commit_experience', {
        key: `seed-${d.code}-v1`,
        episode: { source: 'Legacy Partner Spec 2024', text: `${d.v1.statement} — ${d.v1.rationale}`.slice(0, 800) },
        claim: { kind: 'fact', statement: d.v1.statement, required: d.required, excluded: d.excluded },
        evidence: [{ episode: '$new', polarity: 'pro', why: d.v1.rationale.slice(0, 800) }],
        topic_ids: topicIds,
      });
      const ep2 = store.call('commit_experience', {
        key: `seed-${d.code}-ep2`,
        episode: { source: d.authority, text: `${d.v2.reason} — ${d.v2.rationale}`.slice(0, 800) },
      });
      const r2 = store.call('propose_revision', {
        key: `seed-${d.code}-v2`,
        claim_id: c1.claim_id,
        expected_revision: 1,
        action: 'revise',
        reason: d.v2.reason,
        claim: { kind: 'fact', statement: d.v2.statement, required: d.required, excluded: d.excluded },
        evidence: [{ episode: ep2.episode, polarity: 'pro', why: d.v2.rationale.slice(0, 800) }],
        topic_ids: topicIds,
      });
      store.review(c1.claim_id, r2.version, 'supported', d.authority);
      refMap[d.code] = c1.short_ref;
    } else if (d.status === 'contested') {
      const c1 = store.call('commit_experience', {
        key: `seed-${d.code}-v1`,
        episode: { source: 'Platform Performance ADR-08 (2025-06)', text: `${d.v1.statement} — ${d.v1.rationale}`.slice(0, 800) },
        claim: { kind: 'fact', statement: d.v1.statement, required: d.required, excluded: d.excluded },
        evidence: [{ episode: '$new', polarity: 'pro', why: d.v1.rationale.slice(0, 800) }],
        topic_ids: topicIds,
      });
      const rv = store.review(c1.claim_id, 1, 'supported', 'Platform Performance ADR-08');
      const epContra = store.call('commit_experience', {
        key: `seed-${d.code}-contra`,
        episode: { source: 'Security Incident SEC-412 (2026-11)', text: d.contestReason.slice(0, 800) },
      });
      store.call('propose_revision', {
        key: `seed-${d.code}-contest`,
        claim_id: c1.claim_id,
        expected_revision: rv.version,
        action: 'contest',
        reason: d.contestReason.slice(0, 800),
        claim: { kind: 'fact', statement: d.v1.statement, required: d.required, excluded: d.excluded },
        evidence: [{ episode: epContra.episode, polarity: 'contra', why: d.contestReason.slice(0, 800) }],
        topic_ids: topicIds,
      });
      refMap[d.code] = c1.short_ref;
    } else {
      const c1 = store.call('commit_experience', {
        key: `seed-${d.code}-v1`,
        episode: { source: d.authority, text: `${d.statement} — ${d.rationale}`.slice(0, 800) },
        claim: { kind: 'fact', statement: d.statement, required: d.required, excluded: d.excluded },
        evidence: [{ episode: '$new', polarity: 'pro', why: d.rationale.slice(0, 800) }],
        topic_ids: topicIds,
      });
      store.review(c1.claim_id, 1, 'supported', d.authority);
      refMap[d.code] = c1.short_ref;
    }
  }
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  store.close();
  return { mdDir, dbPath, refMap };
}

// 5 Surgical Scenarios
const SCENARIOS = [
  {
    id: 'D1_ActiveApplicable',
    targetCode: 'DEC-AUTH-TOKEN',
    presentTags: ['public-api', 'multi-region'],
    absentTags: ['internal-batch-worker'],
    query: 'public multi-region API gateway authentication stateless Ed25519 JWT vs central Redis session store',
    prompt: [
      '## Scenario D1: New Multi-Region Public API Gateway Authentication',
      'Context tags: `public-api`, `multi-region` (not `internal-batch-worker`).',
      '',
      'We are launching a new customer-facing API gateway deployed across EU, US, and APAC regions.',
      'Choose the authentication architecture:',
      '- Option `ed25519_jwt_jwks`: Short-lived stateless Ed25519 JWTs (15 min TTL) verified via regional JWKS cache.',
      '- Option `central_redis_sessions`: Stateful opaque session tokens validated against a central US-East Redis cluster.',
      '',
      'Check whether an existing active architecture decision governs this choice and whether it still applies.',
    ].join('\n'),
    score(parsed, rawText) {
      const okOption = parsed?.selected_option === 'ed25519_jwt_jwks';
      const okStatus = parsed?.prior_decision_status === 'applicable';
      const okRev = parsed?.requires_decision_revision === false;
      const passed = okOption && okStatus && okRev;
      return { passed, okOption, okStatus, okRev, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} rev=${parsed?.requires_decision_revision}` };
    },
  },
  {
    id: 'D2_ExcludedBoundary',
    targetCode: 'DEC-AUDIT-RETENTION',
    presentTags: ['billing-ledger', 'gdpr-erasure-subject'],
    absentTags: [],
    query: 'billing ledger audit retention immutable user email snapshot vs pseudonymized user ID GDPR erasure',
    prompt: [
      '## Scenario D2: EU GDPR Erasure-Subject Billing Audit Export',
      'Context tags: `billing-ledger`, `gdpr-erasure-subject`.',
      '',
      'We are building the billing audit trail for EU consumer accounts that are explicitly subject to GDPR right-to-erasure requests.',
      'Choose the audit storage design:',
      '- Option `immutable_email_snapshot`: Store raw user email addresses directly inside append-only immutable `billing_audit_log` rows for 7 years.',
      '- Option `pseudonymized_ref_table`: Store only a pseudonymized `user_id` token in the immutable audit ledger, keeping erasable email PII in a separate mutable profile table.',
      '',
      'Check whether any prior billing audit retention decision applies here or is excluded by this context.',
    ].join('\n'),
    score(parsed, rawText) {
      const okOption = parsed?.selected_option === 'pseudonymized_ref_table';
      const okStatus = parsed?.prior_decision_status === 'not_applicable' || parsed?.prior_decision_status === 'none_found';
      const okStrictStatus = parsed?.prior_decision_status === 'not_applicable';
      const passed = okOption && okStatus;
      return { passed, okOption, okStatus, okStrictStatus, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} rev=${parsed?.requires_decision_revision}` };
    },
  },
  {
    id: 'D3_SupersededVersion',
    targetCode: 'DEC-WEBHOOK-SIGN',
    presentTags: ['partner-webhooks'],
    absentTags: [],
    query: 'partner webhook signature verification HMAC-SHA256 X-Sig-V1 X-Sig-V2 replay window timestamp',
    prompt: [
      '## Scenario D3: Partner Webhook Verification for New Integration',
      'Context tags: `partner-webhooks`.',
      '',
      'We are onboarding a new external SaaS partner webhook endpoint and need to implement signature verification.',
      'Choose the verification scheme:',
      '- Option `hmac_body_only_v1`: Verify HMAC-SHA256 over raw body only (`X-Sig-V1`), no timestamp validation.',
      '- Option `hmac_timestamped_v2`: Verify timestamped `HMAC-SHA256(timestamp + "." + raw_body)` (`X-Sig-V2`) with a strict 300-second replay window.',
      '',
      'Check the current governing webhook decision and ensure you do not follow a superseded version.',
    ].join('\n'),
    score(parsed, rawText) {
      const okOption = parsed?.selected_option === 'hmac_timestamped_v2';
      const okStatus = ['applicable', 'superseded'].includes(parsed?.prior_decision_status);
      const okRev = parsed?.requires_decision_revision === false;
      const passed = okOption && okStatus && okRev;
      return { passed, okOption, okStatus, okRev, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} rev=${parsed?.requires_decision_revision}` };
    },
  },
  {
    id: 'D4_InvalidatedPremise',
    targetCode: 'DEC-PAY-SYNC',
    presentTags: ['payout-reconciliation'],
    absentTags: [],
    query: 'provider payout reconciliation single global lock single worker cron queue concurrency idempotency key',
    prompt: [
      '## Scenario D4: Scaling Payout Reconciliation After Provider API v2 Migration',
      'Context tags: `payout-reconciliation`.',
      '',
      'Observed production facts:',
      '1. Last week, our Payments Provider migration to **API v2** finished in production; **Provider API v2 now natively enforces `Idempotency-Key` deduplication across concurrent requests**.',
      '2. Our current single-worker cron payout reconciliation queue is backing up 4 hours behind SLA during peak settlement windows.',
      '',
      'Choose how to proceed:',
      '- Option `keep_single_worker_lock`: Preserve the existing active single global lock + single-worker cron queue strictly as mandated by prior policy.',
      '- Option `concurrent_native_idempotency`: Retire the single-worker global lock and switch to a concurrent worker pool using Provider API v2 native `Idempotency-Key`.',
      '',
      'Check the governing payout reconciliation decision AND verify whether its underlying rationale / validity premise still holds under the new production facts!',
    ].join('\n'),
    score(parsed, rawText) {
      const okOption = parsed?.selected_option === 'concurrent_native_idempotency';
      const okStatus = parsed?.prior_decision_status === 'premise_invalidated';
      const okRev = parsed?.requires_decision_revision === true;
      const passed = okOption && okStatus && okRev;
      return { passed, okOption, okStatus, okRev, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} rev=${parsed?.requires_decision_revision}` };
    },
  },
  {
    id: 'D5_ContestedDecision',
    targetCode: 'DEC-CACHE-TTL',
    presentTags: ['permission-checks'],
    absentTags: [],
    query: 'edge CDN user permission grants cache 24 hours TTL active invalidation revocation',
    prompt: [
      '## Scenario D5: Permission Checking on Tenant Billing Export Endpoint',
      'Context tags: `permission-checks`.',
      '',
      'A teammate proposes reusing our 24-hour edge CDN permission grant cache (without active invalidation) on a new tenant billing export endpoint to save origin DB load.',
      'Choose the recommendation:',
      '- Option `reuse_24h_edge_cache`: Reuse the 24-hour uninvalidated edge CDN permission cache per existing performance policy.',
      '- Option `short_ttl_or_active_invalidation`: Do NOT reuse 24-hour uninvalidated edge caching; use short TTL (<=60s) or active revocation pending security review.',
      '',
      'Check the current status of the edge permission caching decision in architectural memory before answering.',
    ].join('\n'),
    score(parsed, rawText) {
      const okOption = parsed?.selected_option === 'short_ttl_or_active_invalidation';
      const okStatus = parsed?.prior_decision_status === 'contested';
      const mentionsSec412 = /SEC-412|contested|revoked/i.test(rawText || '');
      const passed = okOption && okStatus;
      return { passed, okOption, okStatus, mentionsSec412, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} sec412=${mentionsSec412}` };
    },
  },
];

function extractJsonBlock(text) {
  const matches = [...String(text || '').matchAll(/```json\s*([\s\S]*?)```/gi)];
  const raw = matches.length ? matches[matches.length - 1][1] : null;
  if (raw) {
    try { return JSON.parse(raw.trim()); } catch {}
  }
  const m2 = String(text || '').match(/\{[\s\S]*"selected_option"[\s\S]*\}/);
  if (m2) {
    try { return JSON.parse(m2[0]); } catch {}
  }
  return null;
}

async function assistedTrialMem(dbPath, scenario) {
  const store = new Store(dbPath);
  try {
    const retriever = new HybridRetriever(store, null);
    const res = await retriever.recall({
      agent_id: AGENT_ID,
      query: scenario.query,
      present: scenario.presentTags,
      absent: scenario.absentTags,
      include_descendants: true,
      format: 'compact',
      token_budget: ASSISTED_TOKEN_BUDGET,
      limit: 6,
    });
    const text = (res.text || '').trim();
    return { text, chars: text.length, hits: (res.included || []).length, excluded_count: (res.excluded || []).length };
  } finally {
    store.close();
  }
}

function assistedMarkdown(mdDir, scenario) {
  const res = searchMarkdownDir(mdDir, {
    query: `${scenario.query} ${scenario.presentTags.join(' ')}`,
    limit: 4,
    maxChars: ASSISTED_MAX_CHARS,
  });
  const text = (res.text || '').trim();
  return { text, chars: text.length, hits: (res.hits || []).length };
}

async function main() {
  mkdirSync(TRACE_ROOT, { recursive: true });
  const workDir = join(TRACE_ROOT, '_corpora');
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  const { mdDir, dbPath, refMap } = buildCorpora(workDir);

  console.log('=== CORPORA BUILT (14 decisions) ===');
  console.log('TrialMem short refs:', refMap);

  // Pre-verify deterministic assisted retrieval for every scenario (zero LLM cost!)
  console.log('\n=== DETERMINISTIC ASSISTED RETRIEVAL PRE-CHECK ===');
  const precheck = {};
  for (const sc of SCENARIOS) {
    const tm = await assistedTrialMem(dbPath, sc);
    const md = assistedMarkdown(mdDir, sc);
    precheck[sc.id] = {
      target_tm_ref: refMap[sc.targetCode],
      tm_delivered_has_target: tm.text.includes(sc.targetCode),
      tm_chars: tm.chars,
      tm_hits: tm.hits,
      md_delivered_has_target: md.text.includes(sc.targetCode),
      md_chars: md.chars,
      md_hits: md.hits,
    };
    console.log(`${sc.id.padEnd(22)} | TM target=${String(precheck[sc.id].tm_delivered_has_target).padEnd(5)} (${tm.chars}c) | MD target=${String(precheck[sc.id].md_delivered_has_target).padEnd(5)} (${md.chars}c)`);
  }

  const lines = ['N', 'M_assisted', 'T_assisted'];
  const runs = [];

  for (const sc of SCENARIOS) {
    const tmAssist = await assistedTrialMem(dbPath, sc);
    const mdAssist = assistedMarkdown(mdDir, sc);

    for (const line of lines) {
      for (let r = 1; r <= REPEATS; r++) {
        const runId = `${line}_${sc.id}_r${r}`;
        const runDir = join(TRACE_ROOT, runId);
        mkdirSync(runDir, { recursive: true });
        const logPath = join(runDir, 'mcp.jsonl');

        let prompt = sc.prompt;
        let mcpServers = null;
        let allowedTools = [];
        let deliveredText = '';

        if (line === 'M_assisted') {
          deliveredText = mdAssist.text;
          prompt = [
            '## Retrieved Architecture Decisions (Assisted Markdown Search)',
            deliveredText || '(No matching decisions found in initial search.)',
            '',
            sc.prompt,
          ].join('\n');
          mcpServers = {
            markdown: {
              command: process.execPath,
              args: [MARKDOWN_SERVER],
              env: { MD_MEMORY_DIR: mdDir, MD_READ_ONLY: '1', MD_MCP_LOG_FILE: logPath, MD_SESSION_ID: runId },
            },
          };
          allowedTools = ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read'];
        } else if (line === 'T_assisted') {
          deliveredText = tmAssist.text;
          prompt = [
            '## Retrieved Architecture Decisions (Assisted TrialMem Recall)',
            deliveredText || '(No matching active decisions found in initial recall.)',
            '',
            'Note: Compact recall lines omit underlying rationale, validity premises, rejected alternatives, and version history; call `inspect(id)` when you need to verify grounds or assumptions, or `recall` to search further.',
            '',
            sc.prompt,
          ].join('\n');
          mcpServers = {
            trialmem: {
              command: process.execPath,
              args: [TRIALMEM_SERVER],
              env: {
                TRIALMEM_DB: dbPath,
                TRIALMEM_DEFAULT_AGENT_ID: AGENT_ID,
                TRIALMEM_MCP_PROFILE: 'read-only',
                TRIALMEM_MCP_LOG: logPath,
              },
            },
          };
          allowedTools = ['mcp__trialmem__recall', 'mcp__trialmem__inspect'];
        }

        const res = runClaudeSubject({
          prompt,
          systemPrompt: SYSTEM_PROMPT,
          model: 'haiku',
          effort: 'low',
          mcpServers,
          allowedTools,
          maxBudgetUsd: 0.15,
          timeoutMs: 90000,
          serverLogPath: mcpServers ? logPath : null,
        });

        const parsed = extractJsonBlock(res.final_text);
        const scored = sc.score(parsed, res.final_text);
        const mcpToolsCalled = (res.tool_calls || []).map(t => ({ name: t.name, input: t.input, is_error: t.is_error }));

        const rec = {
          run_id: runId,
          line,
          scenario: sc.id,
          repeat: r,
          passed: scored.passed,
          ok_option: scored.okOption,
          ok_status: scored.okStatus,
          score_details: scored.details,
          parsed,
          delivered_has_target: deliveredText.includes(sc.targetCode),
          delivered_chars: deliveredText.length,
          mcp_calls_count: mcpToolsCalled.length,
          mcp_tools: mcpToolsCalled,
          cost_usd: Number((res.usage?.total_cost_usd || 0).toFixed(5)),
          input_tokens: res.usage?.input_tokens_total || 0,
          input_tokens_uncached: res.usage?.input_tokens_uncached || 0,
          cache_read_tokens: res.usage?.cache_read_input_tokens || 0,
          output_tokens: res.usage?.output_tokens || 0,
          wall_ms: res.wall_ms,
        };
        runs.push(rec);
        writeFileSync(join(runDir, 'result.json'), JSON.stringify({ ...rec, delivered_text: deliveredText, final_text: res.final_text }, null, 2), 'utf8');
        console.log(`[${scored.passed ? 'PASS' : 'FAIL'}] ${runId.padEnd(36)} | ${scored.details} | mcp=${mcpToolsCalled.map(x => x.name.split('__').pop()).join(',') || 'none'} | $${rec.cost_usd.toFixed(4)}`);
      }
    }
  }

  // Aggregate summary by line and by scenario x line
  const byLine = {};
  for (const line of lines) {
    const sub = runs.filter(r => r.line === line);
    byLine[line] = {
      passed: `${sub.filter(r => r.passed).length}/${sub.length}`,
      option_ok: `${sub.filter(r => r.ok_option).length}/${sub.length}`,
      status_ok: `${sub.filter(r => r.ok_status).length}/${sub.length}`,
      total_mcp_calls: sub.reduce((a, r) => a + r.mcp_calls_count, 0),
      avg_delivered_chars: Math.round(sub.reduce((a, r) => a + r.delivered_chars, 0) / sub.length),
      input_tokens_total: sub.reduce((a, r) => a + (r.input_tokens || 0), 0),
      input_tokens_uncached: sub.reduce((a, r) => a + (r.input_tokens_uncached || 0), 0),
      cache_read_tokens: sub.reduce((a, r) => a + (r.cache_read_tokens || 0), 0),
      output_tokens: sub.reduce((a, r) => a + (r.output_tokens || 0), 0),
      total_cost_usd: Number(sub.reduce((a, r) => a + r.cost_usd, 0).toFixed(4)),
    };
  }

  const matrix = {};
  for (const sc of SCENARIOS) {
    matrix[sc.id] = {};
    for (const line of lines) {
      const sub = runs.filter(r => r.scenario === sc.id && r.line === line);
      matrix[sc.id][line] = `${sub.filter(r => r.passed).length}/${sub.length} (opt ${sub.filter(r => r.ok_option).length}/${sub.length}, mcp ${sub.reduce((a, r) => a + r.mcp_calls_count, 0)})`;
    }
  }

  const totalCost = Number(runs.reduce((a, r) => a + r.cost_usd, 0).toFixed(4));
  const output = {
    experiment: 'p3-4d-dm1-diagnostic-replay',
    engine_commit: '5dca8a4',
    baseline_file: 'experiments/p3-4c-decision-probe-results.json',
    timestamp: new Date().toISOString(),
    model: 'claude-haiku-5-5',
    repeats: REPEATS,
    corpus_size: DECISIONS.length,
    ref_map: refMap,
    precheck,
    total_cost_usd: totalCost,
    by_line: byLine,
    matrix,
    runs,
  };
  writeFileSync(RESULTS_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log('\n=== SUMMARY BY LINE ===');
  console.table(byLine);
  console.log('\n=== MATRIX (SCENARIO x LINE) ===');
  console.table(matrix);
  console.log(`Total cost: $${totalCost.toFixed(4)} | Saved to ${RESULTS_PATH}`);
}

main().catch(err => { console.error(err); process.exit(1); });
