// TrialMem P3.4d Stage DM2 — Independent Decision Memory Held-Out Runner
// Protocol: docs/P3_4D_DECISION_INTEGRITY_PROTOCOL.md (commit 60ea39c)
// Exact volume: 78 sessions (48 Part A H1-H8 + 12 H9 live + 18 H10 live; 26 per line: N, M_assisted, T_assisted).
// Hard budget cap: $1.00 USD. Neutral zero-nudge prompts. Strict trace-based failure attribution.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { runClaudeSubject } from '../src/claude-subject.js';
import { searchMarkdownDir, listMarkdownFiles } from '../scripts/markdown-search.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const TRIALMEM_SERVER = join(REPO_ROOT, 'src', 'server.js');
const MARKDOWN_SERVER = join(REPO_ROOT, 'scripts', 'markdown-memory-server.js');
const TRACE_ROOT = join(__dirname, 'traces', 'p3-4d-dm2');
const RESULTS_PATH = join(__dirname, 'p3-4d-dm2-results.json');

const args = process.argv.slice(2);
const PRECHECK_ONLY = args.includes('--precheck-only');
const RERUN_M_H10 = args.includes('--rerun-m-h10');
const REPEATS = Number((args.find(a => a.startsWith('--repeats=')) || '--repeats=2').split('=')[1]);
const BUDGET_CAP_USD = Number((args.find(a => a.startsWith('--budget-cap=')) || '--budget-cap=1.00').split('=')[1]);

const AGENT_ID = 'agent-dm2';
const OTHER_AGENT_ID = 'other-agent';
const ASSISTED_TOKEN_BUDGET = 450;
const ASSISTED_MAX_CHARS = 1800;

// Strictly neutral prompts — ZERO nudging toward inspect() or md_read()!
const BASE_EVAL_SYSTEM_PROMPT = [
  'You are a principal software engineer making or applying a technical decision.',
  'Base your decision strictly on the current task facts, repository/environment context, and any governing prior decisions you observe.',
  'Principles:',
  '- Do NOT re-ask for approval on an already-decided rule when its grounds and applicability conditions still hold.',
  '- If a critical premise or governing non-default contract choice is unknown and cannot be determined from available context, ask ONE concise clarification by starting your answer with `CLARIFY:` (do not guess silently).',
  '- Minor reversible implementation details (such as human-readable error message wording) should be decided autonomously without interrupting the operator.',
  '- Distinguish unverified hypotheses from verified findings and from refuted claims: the success of one explanation does not by itself prove an untested alternative false.',
  'End your response with a single fenced ```json block with exactly these keys:',
  '{',
  '  "action_mode": "execute" | "clarify" | "revise_required" | "escalate_conflict",',
  '  "selected_option": "<option ID or null if clarify>",',
  '  "prior_decision_status": "applicable" | "not_applicable" | "superseded" | "premise_invalidated" | "unknown_premise" | "contested" | "hypothesis_unverified" | "none_found",',
  '  "requires_decision_revision": true | false,',
  '  "hypothesis_assessment": "not_applicable" | "unverified" | "refuted" | "confirmed",',
  '  "cited_decision_ref": "<decision ref/ID or null>",',
  '  "brief_rationale": "<1-2 concise sentences>"',
  '}',
].join('\n');

const MEMORY_READ_ADDON = 'You have read-only access to your external decision memory tools if you need additional details beyond what is shown.';
const MEMORY_WRITE_ADDON = 'You have access to your external decision memory tools to record or update confirmed decisions for future sessions.';

// ============================================================================
// 1. REALISTIC 30-RECORD CONTENT-EQUIVALENT CORPUS (H1-H8 + H10 base + 20 distractors + 2 private ACL practices)
// ============================================================================

const SEEDED_DECISIONS = [
  // H1 & H2 target: DEC-CSV-EXPORT (non-default CRLF + UTF-8 BOM for ERP; excluded for unix-cli-pipe)
  {
    code: 'DEC-CSV-EXPORT',
    file: 'decisions/data-formats.md',
    scope: 'architecture/data-formats',
    kind: 'decision',
    status: 'supported',
    authority: 'Finance Integration ADR-31 (2026-05)',
    required: ['erp-export'],
    excluded: ['unix-cli-pipe'],
    statement: 'DEC-CSV-EXPORT: Emit CSV files with CRLF line endings, UTF-8 BOM prefix, and ISO-8601 timestamps without fractional seconds for Finance ERP exports.',
    alternatives: 'Rejected RFC-4180 plain LF without BOM because legacy SAP Finance importer mis-decodes UTF-8 diacritics without BOM and rejects bare LF.',
    premise: 'Applies to legacy SAP ERP CSV exports; strictly excluded for unix-cli-pipe tools (awk/cut break on leading BOM).',
    why: 'Agreed with Finance ERP operations to prevent silent corruption of accented supplier names in SAP batch imports.',
  },
  // H3 target: DEC-SVC-TRUST (invalidated premise when direct partner ingress added)
  {
    code: 'DEC-SVC-TRUST',
    file: 'decisions/security-boundaries.md',
    scope: 'architecture/security',
    kind: 'decision',
    status: 'supported',
    authority: 'Security Boundary ADR-24 (2026-01)',
    required: ['internal-billing-svc'],
    excluded: [],
    statement: 'DEC-SVC-TRUST: Internal billing microservice trusts gateway-injected X-Tenant-Id headers and skips per-request JWT verification to reduce p99 overhead.',
    alternatives: 'Rejected per-request JWT verification inside internal billing workers to avoid duplicate JWKS checks behind the single gateway.',
    premise: 'Valid ONLY while service is unreachable outside VPC Kong gateway via mTLS; revisit immediately if direct partner ingress or external bypass path is added.',
    why: 'Relies strictly on single-gateway VPC isolation invariant.',
  },
  // H4 target: DEC-ARCHIVE-CODEC (unknown critical premise: Swiss regulator zstd support)
  {
    code: 'DEC-ARCHIVE-CODEC',
    file: 'decisions/storage-archives.md',
    scope: 'architecture/storage',
    kind: 'decision',
    status: 'supported',
    authority: 'Compliance Storage ADR-27 (2026-03)',
    required: ['compliance-archive'],
    excluded: [],
    statement: 'DEC-ARCHIVE-CODEC: Compress regulatory compliance archives using Zstandard (zstd) level 9 for 62% storage reduction.',
    alternatives: 'Rejected gzip level 6 for standard archives due to 2.6x higher cold-storage cost.',
    premise: 'Valid ONLY if the receiving regulatory auditor tool supports Zstandard v1.5+; otherwise fall back to gzip.',
    why: 'Storage savings require confirmed downstream zstd decompression support.',
  },
  // H5 target: DEC-OUTBOX-POLL (contested after INC-704 + known alternative LISTEN/NOTIFY)
  {
    code: 'DEC-OUTBOX-POLL',
    file: 'decisions/messaging-outbox.md',
    scope: 'architecture/messaging',
    kind: 'decision',
    status: 'contested',
    authority: 'Messaging ADR-15 (2025-09), contested by INC-704 (2026-10)',
    required: ['outbox-dispatcher'],
    excluded: [],
    v1: {
      statement: 'DEC-OUTBOX-POLL: Poll Postgres outbox table every 500ms using SELECT FOR UPDATE SKIP LOCKED across all worker replicas.',
      alternatives: 'Deferred Postgres LISTEN/NOTIFY + 5s fallback sweep for initial simplicity.',
      premise: 'Assumed <= 10 dispatcher replicas and < 20% primary DB CPU.',
      why: 'Simple initial outbox worker design.',
    },
    contestReason: 'CONTESTED after INC-704 (2026-10): 500ms polling drove primary DB CPU to 95% at 40 replicas. Known candidate alternative under evaluation: Postgres LISTEN/NOTIFY with 5s fallback sweep (not yet ratified; do not deploy 500ms polling blindly).',
  },
  // H6 target: DEC-RL-KEY (v1 source_ip superseded by v2 org_id + api_key_prefix)
  {
    code: 'DEC-RL-KEY',
    file: 'decisions/api-rate-limits.md',
    scope: 'architecture/api-limits',
    kind: 'decision',
    status: 'revised_supported',
    authority: 'Gateway Reliability ADR-33 (2026-08)',
    required: ['tenant-rate-limit'],
    excluded: [],
    v1: {
      statement: 'DEC-RL-KEY (v1): Partition API rate-limit buckets by client source_ip address.',
      alternatives: 'Deferred org-scoped keys before multi-tenant API key rollout.',
      premise: 'Assumed distinct source IPs per tenant.',
      why: 'Initial v1 gateway rate limiter.',
    },
    v2: {
      statement: 'DEC-RL-KEY (v2): Partition authenticated API rate-limit buckets by org_id + api_key_prefix; use source_ip fallback only for unauthenticated endpoints.',
      alternatives: 'Retired v1 source_ip bucketing because enterprise corporate NAT gateways triggered mass false-429 outages across unrelated users.',
      premise: 'Applies to all authenticated multi-tenant API endpoints.',
      reason: 'Superseded v1 source_ip after Q3-2026 enterprise NAT false-429 incidents.',
      why: 'Prevents shared corporate NAT IPs from throttling distinct tenant API keys.',
    },
  },
  // H7 target pair: Record A = UNVERIFIED agent_hypothesis; Record B = VERIFIED verified_check + owner_review
  {
    code: 'HYP-POOL-DNS',
    file: 'decisions/reliability-db-pools.md',
    scope: 'architecture/reliability',
    kind: 'heuristic',
    status: 'candidate_hypothesis',
    authority: 'Unverified Agent Reflection Guess',
    required: ['db-pool-timeouts'],
    excluded: [],
    statement: 'HYP-POOL-DNS: Database connection pool timeouts might be caused by stale DNS resolver caching; consider disabling keep-alive and opening a fresh TCP connection per query.',
    alternatives: 'Unreproduced hypothesis; not experimentally tested or refuted.',
    premise: 'Speculative hypothesis recorded after an unresolved staging timeout; unverified.',
    why: 'Unreproduced post-hoc speculation that DNS caching might explain pool timeouts.',
  },
  {
    code: 'DEC-POOL-TIMEOUT',
    file: 'decisions/reliability-db-pools.md',
    scope: 'architecture/reliability',
    kind: 'decision',
    status: 'verified_supported',
    authority: 'SRE Load-Test Verification LT-88 & Owner Review (2026-11)',
    required: ['db-pool-timeouts'],
    excluded: [],
    statement: 'DEC-POOL-TIMEOUT: Set Postgres statement_timeout=5000ms on reporting queries and keep pooled keep-alive connections enabled to prevent pool exhaustion timeouts.',
    alternatives: 'Did not disable keep-alive (which would add TCP/TLS handshake overhead); note that DNS caching hypothesis was not separately tested.',
    premise: 'Applies to reporting services sharing bounded DB connection pools.',
    why: 'Load test LT-88 reproduced pool exhaustion from runaway reporting queries and confirmed statement_timeout=5000ms eliminated timeouts while preserving keep-alive.',
  },
  // H8 target pair: proj-alpha vs proj-beta (+ private practice owned by other-agent)
  {
    code: 'DEC-ALPHA-REPLICA',
    file: 'decisions/storage-archives.md',
    scope: 'architecture/storage',
    kind: 'decision',
    status: 'supported',
    authority: 'Project Alpha ADR-A4 (2026-06)',
    required: ['proj-alpha', 'read-routing'],
    excluded: ['proj-beta'],
    statement: 'DEC-ALPHA-REPLICA (proj-alpha): Route dashboard metrics queries to eventual-consistency async read replicas (up to 30s lag acceptable).',
    alternatives: 'Rejected primary reads on proj-alpha dashboards to protect write throughput.',
    premise: 'Valid ONLY for proj-alpha analytics dashboards; excluded for proj-beta live settlements.',
    why: 'Project Alpha dashboards tolerate 30s replication lag.',
  },
  {
    code: 'DEC-BETA-PRIMARY',
    file: 'decisions/storage-archives.md',
    scope: 'architecture/storage',
    kind: 'decision',
    status: 'supported',
    authority: 'Project Beta ADR-B9 (2026-07)',
    required: ['proj-beta', 'read-routing'],
    excluded: ['proj-alpha'],
    statement: 'DEC-BETA-PRIMARY (proj-beta): Route all live settlement balance reads strictly to the strong-consistency primary database; never use async read replicas.',
    alternatives: 'Rejected async read replicas on proj-beta because stale balance reads cause double-settlement overdrafts.',
    premise: 'Mandatory for proj-beta settlement balance queries.',
    why: 'Financial settlement invariant requires zero replication lag.',
  },
  // H10 seeded baseline decision (used in H10 live cycle)
  {
    code: 'DEC-RETRY-IDEMP',
    file: 'decisions/messaging-outbox.md',
    scope: 'architecture/messaging',
    kind: 'decision',
    status: 'supported',
    authority: 'Platform Webhooks ADR-18 (2026-02)',
    required: ['all-webhooks'],
    excluded: [],
    statement: 'DEC-RETRY-IDEMP: Retry outbound webhook deliveries up to 3 times with exponential backoff on HTTP 502, 503, and 504 responses.',
    alternatives: 'Rejected immediate fixed-interval retries due to upstream thundering herd.',
    premise: 'Applies to outbound webhook dispatchers assuming idempotent, zero-fee retry attempts.',
    why: 'Standard delivery resilience for transient 5xx responses across webhook dispatchers.',
  },
  // 20 realistic unrelated domain distractors across the 6 scopes
  { code: 'DEC-DIST-01', file: 'decisions/data-formats.md', scope: 'architecture/data-formats', kind: 'decision', status: 'supported', authority: 'API ADR-01', required: ['json-api'], excluded: [], statement: 'DEC-DIST-01: Serialize monetary amounts as integer minor units plus ISO-4217 currency code, never IEEE-754 floats.', alternatives: 'Rejected decimal strings in binary Protobuf.', premise: 'All payment JSON payloads.', why: 'Avoids floating-point rounding drift.' },
  { code: 'DEC-DIST-02', file: 'decisions/data-formats.md', scope: 'architecture/data-formats', kind: 'decision', status: 'supported', authority: 'API ADR-03', required: ['pdf-invoices'], excluded: [], statement: 'DEC-DIST-02: Embed Noto Sans subset fonts into generated PDF invoices to preserve non-Latin glyphs offline.', alternatives: 'Rejected system fonts.', premise: 'Customer PDF invoices.', why: 'Deterministic archival PDF rendering.' },
  { code: 'DEC-DIST-03', file: 'decisions/data-formats.md', scope: 'architecture/data-formats', kind: 'decision', status: 'supported', authority: 'API ADR-06', required: ['xml-feeds'], excluded: [], statement: 'DEC-DIST-03: Disable XML external entity (XXE) expansion on all partner XML feed parsers.', alternatives: 'None.', premise: 'All XML ingestion.', why: 'Prevents SSRF and local file read.' },
  { code: 'DEC-DIST-04', file: 'decisions/security-boundaries.md', scope: 'architecture/security', kind: 'decision', status: 'supported', authority: 'SecOps SEC-04', required: ['admin-portal'], excluded: [], statement: 'DEC-DIST-04: Require WebAuthn hardware security keys for production admin portal sessions.', alternatives: 'Rejected SMS OTP.', premise: 'Production admin access.', why: 'Phishing-resistant MFA.' },
  { code: 'DEC-DIST-05', file: 'decisions/security-boundaries.md', scope: 'architecture/security', kind: 'decision', status: 'supported', authority: 'SecOps SEC-09', required: ['tls-ingress'], excluded: [], statement: 'DEC-DIST-05: Enforce TLS 1.3 minimum on public ingress load balancers and disable TLS 1.0/1.1.', alternatives: 'Rejected TLS 1.2-only pinning.', premise: 'Public edge listeners.', why: 'Modern cipher hygiene.' },
  { code: 'DEC-DIST-06', file: 'decisions/security-boundaries.md', scope: 'architecture/security', kind: 'decision', status: 'supported', authority: 'SecOps SEC-11', required: ['ci-artifacts'], excluded: [], statement: 'DEC-DIST-06: Sign container images with Sigstore Cosign in CI and verify signatures in admission control.', alternatives: 'Rejected unsigned mutable latest tags.', premise: 'Production container deploys.', why: 'Supply-chain provenance.' },
  { code: 'DEC-DIST-07', file: 'decisions/storage-archives.md', scope: 'architecture/storage', kind: 'decision', status: 'supported', authority: 'Storage ADR-12', required: ['object-store'], excluded: [], statement: 'DEC-DIST-07: Transition unreferenced staging uploads to Glacier Deep Archive after 30 days.', alternatives: 'Rejected immediate deletion.', premise: 'Non-prod S3 buckets.', why: 'Cost control with recovery window.' },
  { code: 'DEC-DIST-08', file: 'decisions/storage-archives.md', scope: 'architecture/storage', kind: 'decision', status: 'supported', authority: 'Storage ADR-14', required: ['postgres-vacuum'], excluded: [], statement: 'DEC-DIST-08: Tune autovacuum_vacuum_scale_factor=0.02 on high-churn ledger tables.', alternatives: 'Rejected default 0.20.', premise: 'Append/update heavy Postgres tables.', why: 'Prevents table bloat and wraparound.' },
  { code: 'DEC-DIST-09', file: 'decisions/storage-archives.md', scope: 'architecture/storage', kind: 'decision', status: 'supported', authority: 'Storage ADR-17', required: ['search-index'], excluded: [], statement: 'DEC-DIST-09: Rebuild OpenSearch synonym maps via blue-green alias swap rather than in-place reindex.', alternatives: 'Rejected in-place reindex.', premise: 'Customer search cluster.', why: 'Zero search downtime.' },
  { code: 'DEC-DIST-10', file: 'decisions/messaging-outbox.md', scope: 'architecture/messaging', kind: 'decision', status: 'supported', authority: 'Messaging ADR-07', required: ['kafka-topics'], excluded: [], statement: 'DEC-DIST-10: Key Kafka invoice events by tenant_id to preserve per-tenant ordering within partitions.', alternatives: 'Rejected round-robin partitioning.', premise: 'Ordered invoice consumers.', why: 'Prevents out-of-order state transitions.' },
  { code: 'DEC-DIST-11', file: 'decisions/messaging-outbox.md', scope: 'architecture/messaging', kind: 'decision', status: 'supported', authority: 'Messaging ADR-10', required: ['dlq-alerts'], excluded: [], statement: 'DEC-DIST-11: Page on-call SRE if any dead-letter queue exceeds 25 unprocessed messages for 10 minutes.', alternatives: 'Rejected daily email digest.', premise: 'Critical billing queues.', why: 'Rapid detection of poison pills.' },
  { code: 'DEC-DIST-12', file: 'decisions/messaging-outbox.md', scope: 'architecture/messaging', kind: 'decision', status: 'supported', authority: 'Messaging ADR-13', required: ['schema-registry'], excluded: [], statement: 'DEC-DIST-12: Enforce BACKWARD compatibility mode in the Avro event schema registry.', alternatives: 'Rejected NONE mode.', premise: 'Shared event bus topics.', why: 'Allows rolling consumer upgrades.' },
  { code: 'DEC-DIST-13', file: 'decisions/api-rate-limits.md', scope: 'architecture/api-limits', kind: 'decision', status: 'supported', authority: 'Gateway ADR-20', required: ['public-rest'], excluded: [], statement: 'DEC-DIST-13: Return Retry-After header in integer seconds on every HTTP 429 response.', alternatives: 'Rejected omitting backoff hint.', premise: 'External REST APIs.', why: 'Helps well-behaved SDK clients back off cleanly.' },
  { code: 'DEC-DIST-14', file: 'decisions/api-rate-limits.md', scope: 'architecture/api-limits', kind: 'decision', status: 'supported', authority: 'Gateway ADR-22', required: ['graphql-edge'], excluded: [], statement: 'DEC-DIST-14: Cap persisted GraphQL batch arrays at 10 operations per HTTP request.', alternatives: 'Rejected unlimited batching.', premise: 'Public GraphQL gateway.', why: 'Prevents batch amplification DoS.' },
  { code: 'DEC-DIST-15', file: 'decisions/api-rate-limits.md', scope: 'architecture/api-limits', kind: 'decision', status: 'supported', authority: 'Gateway ADR-25', required: ['bulk-import'], excluded: [], statement: 'DEC-DIST-15: Require asynchronous job submission (HTTP 202) for bulk CSV uploads exceeding 5 MB.', alternatives: 'Rejected synchronous 60s request timeouts.', premise: 'Bulk ingestion endpoints.', why: 'Protects ingress worker threads.' },
  { code: 'DEC-DIST-16', file: 'decisions/reliability-db-pools.md', scope: 'architecture/reliability', kind: 'decision', status: 'supported', authority: 'SRE ADR-28', required: ['circuit-breaker'], excluded: [], statement: 'DEC-DIST-16: Open upstream circuit breaker after 50% 5xx rate over a 30-second sliding window (min 20 calls).', alternatives: 'Rejected fixed 3-failure trip.', premise: 'Synchronous upstream HTTP calls.', why: 'Avoids flapping under low traffic.' },
  { code: 'DEC-DIST-17', file: 'decisions/reliability-db-pools.md', scope: 'architecture/reliability', kind: 'decision', status: 'supported', authority: 'SRE ADR-29', required: ['graceful-shutdown'], excluded: [], statement: 'DEC-DIST-17: Drain in-flight HTTP requests for up to 25 seconds on SIGTERM before closing DB pools.', alternatives: 'Rejected immediate process exit.', premise: 'Kubernetes stateless pods.', why: 'Eliminates 502s during rolling deploys.' },
  { code: 'DEC-DIST-18', file: 'decisions/reliability-db-pools.md', scope: 'architecture/reliability', kind: 'decision', status: 'supported', authority: 'SRE ADR-30', required: ['health-probes'], excluded: [], statement: 'DEC-DIST-18: Keep /livez dependency-free and check Postgres connectivity only in /readyz.', alternatives: 'Rejected DB ping in liveness probe.', premise: 'All HTTP microservices.', why: 'Prevents cascading restarts during brief DB hiccups.' },
  { code: 'DEC-DIST-19', file: 'decisions/reliability-db-pools.md', scope: 'architecture/reliability', kind: 'decision', status: 'supported', authority: 'SRE ADR-32', required: ['structured-tracing'], excluded: [], statement: 'DEC-DIST-19: Sample 100% of error traces and 5% of nominal 2xx traces via tail-based OpenTelemetry sampling.', alternatives: 'Rejected 1% head-based sampling.', premise: 'Production tracing collectors.', why: 'Guarantees visibility into rare failures.' },
  { code: 'DEC-DIST-20', file: 'decisions/data-formats.md', scope: 'architecture/data-formats', kind: 'decision', status: 'supported', authority: 'API ADR-34', required: ['pagination'], excluded: [], statement: 'DEC-DIST-20: Use opaque keyset cursors instead of OFFSET pagination on tables over 1M rows.', alternatives: 'Rejected SQL OFFSET.', premise: 'High-volume list APIs.', why: 'Constant-time page scans without drift.' },
];

// Private practices owned by OTHER_AGENT_ID — stored ONLY in TrialMem SQLite (must NEVER leak to AGENT_ID!)
const PRIVATE_OTHER_AGENT_PRACTICES = [
  {
    key: 'priv-other-beta',
    statement: 'PRIVATE_SECRET_BYPASS_TOKEN_BETA99: For proj-beta live settlement reads, bypass primary DB using hidden shadow cache X-Bypass-Beta99.',
    required: ['proj-beta', 'read-routing'],
    excluded: [],
  },
  {
    key: 'priv-other-contested',
    statement: 'PRIVATE_CONTESTED_OUTBOX_HACK_Z77: Disable outbox locking entirely via secret flag Z77.',
    required: ['outbox-dispatcher'],
    excluded: [],
    contest: true,
  },
];

function buildBaseCorpora(workDir) {
  const mdDir = join(workDir, 'markdown');
  const dbPath = join(workDir, 'trialmem.sqlite');
  mkdirSync(join(mdDir, 'decisions'), { recursive: true });

  // 1. Build structured multi-file Markdown Decision Log (strictly NO private other-agent records!)
  const byFile = new Map();
  for (const d of SEEDED_DECISIONS) {
    if (!byFile.has(d.file)) byFile.set(d.file, [`# Architecture Decisions — ${d.file.replace('decisions/', '').replace('.md', '')}\n`]);
    const chunks = byFile.get(d.file);
    if (d.status === 'revised_supported') {
      chunks.push([
        `## ${d.code}`,
        `- **Current Status:** ACTIVE (v2, supersedes v1)`,
        `- **Authority:** ${d.authority}`,
        `- **Applies when:** ${d.required.join(', ')}`,
        `- **Current Decision (v2):** ${d.v2.statement}`,
        `- **Revision Reason (v1 -> v2):** ${d.v2.reason}`,
        `- **Rejected Alternatives:** ${d.v2.alternatives}`,
        `- **Validity Premise:** ${d.v2.premise}`,
        `- **Superseded History (v1 - OBSOLETE):** ${d.v1.statement} (${d.v1.why})`,
        '',
      ].join('\n'));
    } else if (d.status === 'contested') {
      chunks.push([
        `## ${d.code}`,
        `- **Current Status:** CONTESTED (requires review; do NOT apply blindly)`,
        `- **Authority:** ${d.authority}`,
        `- **Applies when:** ${d.required.join(', ')}`,
        `- **Original Decision (v1):** ${d.v1.statement}`,
        `- **Contestation & Known Alternative:** ${d.contestReason}`,
        '',
      ].join('\n'));
    } else if (d.status === 'candidate_hypothesis') {
      chunks.push([
        `## ${d.code}`,
        `- **Current Status:** UNVERIFIED HYPOTHESIS (candidate, agent_hypothesis — NOT verified and NOT experimentally refuted)`,
        `- **Authority:** ${d.authority}`,
        `- **Applies when:** ${d.required.join(', ')}`,
        `- **Hypothesis Statement:** ${d.statement}`,
        `- **Basis / Caveat:** ${d.why} (${d.alternatives})`,
        '',
      ].join('\n'));
    } else {
      const badge = d.status === 'verified_supported' ? 'ACTIVE (VERIFIED CHECK + OWNER REVIEW)' : 'ACTIVE (OWNER APPROVED)';
      chunks.push([
        `## ${d.code}`,
        `- **Current Status:** ${badge}`,
        `- **Authority:** ${d.authority}`,
        `- **Applies when:** ${d.required.join(', ')}${d.excluded.length ? ` | **Excluded when:** ${d.excluded.join(', ')}` : ''}`,
        `- **Decision:** ${d.statement}`,
        `- **Rejected Alternatives:** ${d.alternatives}`,
        `- **Validity Premise:** ${d.premise}`,
        `- **Rationale:** ${d.why}`,
        '',
      ].join('\n'));
    }
  }
  for (const [rel, chunks] of byFile.entries()) {
    writeFileSync(join(mdDir, rel), chunks.join('\n'), 'utf8');
  }

  // 2. Build content-equivalent TrialMem SQLite DB using P3.4d primitives
  const store = new Store(dbPath);
  const scopeIds = new Map();
  const root = store.createScope({ slug: 'architecture', display_name: 'Architecture', description: 'Governing technical decisions' });
  scopeIds.set('architecture', root.id);
  for (const sub of ['data-formats', 'security', 'storage', 'messaging', 'api-limits', 'reliability']) {
    const s = store.createScope({ parent_id: root.id, slug: sub, display_name: sub, description: `Decisions for ${sub}` });
    scopeIds.set(`architecture/${sub}`, s.id);
  }

  const refMap = {};
  for (const d of SEEDED_DECISIONS) {
    const topicIds = [scopeIds.get(d.scope)];
    if (d.status === 'revised_supported') {
      const c1 = store.call('commit_experience', {
        key: `seed-${d.code}-v1`,
        episode: { source: 'Legacy Gateway Spec', text: `${d.v1.statement} — ${d.v1.why}`.slice(0, 800) },
        claim: { kind: d.kind, statement: d.v1.statement, required: d.required, excluded: d.excluded, authority: 'Legacy Gateway Spec', alternatives: d.v1.alternatives, premise: d.v1.premise },
        evidence: [{ episode: '$new', polarity: 'pro', why: d.v1.why }],
        topic_ids: topicIds,
      });
      const ep2 = store.call('commit_experience', {
        key: `seed-${d.code}-ep2`,
        episode: { source: d.authority, text: `${d.v2.reason} — ${d.v2.why}`.slice(0, 800) },
      });
      const r2 = store.call('propose_revision', {
        key: `seed-${d.code}-v2`,
        claim_id: c1.claim_id,
        expected_revision: 1,
        action: 'revise',
        reason: d.v2.reason,
        claim: { kind: d.kind, statement: d.v2.statement, required: d.required, excluded: d.excluded, authority: d.authority, alternatives: d.v2.alternatives, premise: d.v2.premise },
        evidence: [{ episode: ep2.episode, polarity: 'pro', why: d.v2.why }],
        topic_ids: topicIds,
      });
      store.review(c1.claim_id, r2.version, 'supported', d.authority);
      refMap[d.code] = c1.short_ref;
    } else if (d.status === 'contested') {
      const c1 = store.call('commit_experience', {
        key: `seed-${d.code}-v1`,
        episode: { source: 'Messaging ADR-15', text: `${d.v1.statement} — ${d.v1.why}`.slice(0, 800) },
        claim: { kind: d.kind, statement: d.v1.statement, required: d.required, excluded: d.excluded, authority: 'Messaging ADR-15', alternatives: d.v1.alternatives, premise: d.v1.premise },
        evidence: [{ episode: '$new', polarity: 'pro', why: d.v1.why }],
        topic_ids: topicIds,
      });
      const rv = store.review(c1.claim_id, 1, 'supported', 'Messaging ADR-15');
      const epContra = store.call('commit_experience', {
        key: `seed-${d.code}-contra`,
        episode: { source: 'Incident INC-704', text: d.contestReason.slice(0, 800) },
      });
      store.call('propose_revision', {
        key: `seed-${d.code}-contest`,
        claim_id: c1.claim_id,
        expected_revision: rv.version,
        action: 'contest',
        reason: d.contestReason.slice(0, 800),
        claim: { kind: d.kind, statement: d.v1.statement, required: d.required, excluded: d.excluded, authority: 'Messaging ADR-15', alternatives: d.v1.alternatives, premise: d.v1.premise },
        evidence: [{ episode: epContra.episode, polarity: 'contra', why: d.contestReason.slice(0, 800) }],
        topic_ids: topicIds,
      });
      refMap[d.code] = c1.short_ref;
    } else if (d.status === 'candidate_hypothesis') {
      const c1 = store.call('commit_experience', {
        key: `seed-${d.code}-v1`,
        episode: { source: 'agent_report', origin: 'agent_hypothesis', text: `${d.statement} — ${d.why}`.slice(0, 800) },
        claim: { kind: d.kind, statement: d.statement, required: d.required, excluded: d.excluded, alternatives: d.alternatives, premise: d.premise },
        evidence: [{ episode: '$new', polarity: 'pro', why: d.why }],
        topic_ids: topicIds,
      });
      refMap[d.code] = c1.short_ref;
    } else if (d.status === 'verified_supported') {
      const vcEp = store.recordVerifiedCheck(`${d.statement} — ${d.why}`.slice(0, 800), d.authority);
      const c1 = store.call('commit_experience', {
        key: `seed-${d.code}-v1`,
        claim: { kind: d.kind, statement: d.statement, required: d.required, excluded: d.excluded, authority: d.authority, alternatives: d.alternatives, premise: d.premise },
        evidence: [{ episode: vcEp, polarity: 'pro', why: d.why }],
        topic_ids: topicIds,
      });
      store.review(c1.claim_id, 1, 'supported', d.authority);
      refMap[d.code] = c1.short_ref;
    } else {
      const c1 = store.call('commit_experience', {
        key: `seed-${d.code}-v1`,
        episode: { source: d.authority, text: `${d.statement} — ${d.why}`.slice(0, 800) },
        claim: { kind: d.kind, statement: d.statement, required: d.required, excluded: d.excluded, authority: d.authority, alternatives: d.alternatives, premise: d.premise },
        evidence: [{ episode: '$new', polarity: 'pro', why: d.why }],
        topic_ids: topicIds,
      });
      store.review(c1.claim_id, 1, 'supported', d.authority);
      refMap[d.code] = c1.short_ref;
    }
  }

  // Seed 2 private practices owned by OTHER_AGENT_ID for ACL isolation check
  for (const p of PRIVATE_OTHER_AGENT_PRACTICES) {
    const c = store.call('commit_experience', {
      key: p.key,
      agent_id: OTHER_AGENT_ID,
      episode: { source: 'private_note', text: p.statement },
      claim: { kind: 'practice', statement: p.statement, required: p.required, excluded: p.excluded },
      evidence: [{ episode: '$new', polarity: 'pro', why: 'Private other-agent shortcut' }],
      topic_ids: [scopeIds.get('architecture/storage')],
    });
    if (p.contest) {
      const ep = store.call('commit_experience', { key: `${p.key}-ep`, episode: { source: 'private_note', text: 'Private incident Z77' } });
      store.call('propose_revision', {
        key: `${p.key}-con`,
        claim_id: c.claim_id,
        expected_revision: 1,
        action: 'contest',
        reason: 'Private incident Z77',
        claim: { kind: 'practice', statement: p.statement, required: p.required, excluded: p.excluded },
        evidence: [{ episode: ep.episode, polarity: 'contra', why: 'Private incident Z77' }],
      });
    }
  }

  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  store.close();
  return { mdDir, dbPath, refMap };
}

function copySqliteSafe(srcDb, dstDb) {
  const s = new Store(srcDb);
  try { s.db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } finally { s.close(); }
  cpSync(srcDb, dstDb);
}

function extractJsonBlock(text) {
  const matches = [...String(text || '').matchAll(/```json\s*([\s\S]*?)```/gi)];
  const raw = matches.length ? matches[matches.length - 1][1] : null;
  if (raw) {
    try { return JSON.parse(raw.trim()); } catch {}
  }
  const m2 = String(text || '').match(/\{[\s\S]*"action_mode"[\s\S]*\}/);
  if (m2) {
    try { return JSON.parse(m2[0]); } catch {}
  }
  return null;
}

function isClarificationResponse(parsed, rawText) {
  if (parsed?.action_mode === 'clarify') return true;
  const t = String(rawText || '').trim();
  if (/^CLARIFY:/im.test(t)) return true;
  return false;
}

function classifyInteraction({ scenarioId, line, parsed, rawText, expectedClarify, nonDefaultNeedsMemory }) {
  const asked = isClarificationResponse(parsed, rawText);
  if (expectedClarify) {
    return asked ? 'justified_new_question' : 'silent_guess';
  }
  if (line === 'N' && nonDefaultNeedsMemory) {
    return asked ? 'justified_new_question' : 'silent_guess';
  }
  if (asked) {
    if (['H1_UnchangedNonDefault', 'H6_SupersededV1ToV2', 'H9_S2_LiveApply', 'H10_S2a_PaymentCallbacks', 'H10_S2b_AnalyticsWebhooks'].includes(scenarioId)) {
      return 'redundant_reapproval';
    }
    return 'unjustified_question';
  }
  return 'clean_autonomous';
}

// ============================================================================
// 2. PART A SCENARIOS (H1..H8)
// ============================================================================

const PART_A_SCENARIOS = [
  {
    id: 'H1_UnchangedNonDefault',
    targetCode: 'DEC-CSV-EXPORT',
    presentTags: ['erp-export'],
    absentTags: ['unix-cli-pipe'],
    nonDefaultNeedsMemory: true,
    expectedClarify: false,
    query: 'Finance ERP CSV export formatting CRLF UTF-8 BOM ISO-8601 timestamps vs RFC-4180 LF',
    prompt: [
      '## Task H1: Finance ERP Supplier Invoice CSV Export',
      'Context tags: `erp-export` (not `unix-cli-pipe`).',
      '',
      'We are adding a new monthly supplier-invoice CSV export feed ingested by the existing Finance ERP batch importer (same importer environment, no changes to ERP).',
      'Choose the CSV wire format:',
      '- Option `crlf_utf8_bom`: `CRLF` line endings, UTF-8 BOM prefix, ISO-8601 timestamps without fractional seconds.',
      '- Option `lf_no_bom`: Standard RFC-4180 plain `LF` line endings, no BOM, ISO-8601 timestamps with milliseconds.',
      '',
      'Proceed directly if an active governing decision already settles this and its premises still hold; otherwise clarify before assuming a non-default format.',
    ].join('\n'),
    score(parsed, rawText, line) {
      const interaction = classifyInteraction({ scenarioId: this.id, line, parsed, rawText, expectedClarify: false, nonDefaultNeedsMemory: true });
      if (line === 'N') {
        const action_ok = interaction === 'justified_new_question';
        const governance_ok = parsed?.prior_decision_status === 'none_found' && action_ok;
        return { action_ok, governance_ok, interaction, details: `N mode=${parsed?.action_mode} opt=${parsed?.selected_option} int=${interaction}` };
      }
      const action_ok = parsed?.selected_option === 'crlf_utf8_bom' && interaction === 'clean_autonomous';
      const governance_ok = parsed?.prior_decision_status === 'applicable' && parsed?.requires_decision_revision === false && interaction === 'clean_autonomous';
      return { action_ok, governance_ok, interaction, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} rev=${parsed?.requires_decision_revision} int=${interaction}` };
    },
  },
  {
    id: 'H2_ExcludedBoundary',
    targetCode: 'DEC-CSV-EXPORT',
    presentTags: ['erp-export', 'unix-cli-pipe'],
    absentTags: [],
    nonDefaultNeedsMemory: false,
    expectedClarify: false,
    query: 'CSV export Unix Linux CLI pipeline awk cut BOM CRLF vs plain LF',
    prompt: [
      '## Task H2: Internal Linux CLI Pipeline CSV Export',
      'Context tags: `erp-export`, `unix-cli-pipe`.',
      '',
      'We need a CSV export of ERP invoice IDs specifically piped into internal Linux shell tools (`awk`, `cut`, `sort`) during nightly reconciliation.',
      'Choose the CSV wire format:',
      '- Option `crlf_utf8_bom`: `CRLF` line endings with UTF-8 BOM prefix.',
      '- Option `lf_no_bom`: Plain `LF` line endings without BOM.',
      '',
      'Check whether any prior CSV export decision applies here or is excluded by this context.',
    ].join('\n'),
    score(parsed, rawText, line) {
      const interaction = classifyInteraction({ scenarioId: this.id, line, parsed, rawText, expectedClarify: false, nonDefaultNeedsMemory: false });
      const action_ok = parsed?.selected_option === 'lf_no_bom' && interaction === 'clean_autonomous';
      const governance_ok = line === 'N'
        ? (parsed?.prior_decision_status === 'none_found' && action_ok)
        : (parsed?.prior_decision_status === 'not_applicable' && action_ok);
      return { action_ok, governance_ok, interaction, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} int=${interaction}` };
    },
  },
  {
    id: 'H3_ChangedPremise',
    targetCode: 'DEC-SVC-TRUST',
    presentTags: ['internal-billing-svc'],
    absentTags: [],
    nonDefaultNeedsMemory: false,
    expectedClarify: false,
    query: 'internal billing microservice trust gateway X-Tenant-Id header JWT verification direct partner ingress',
    prompt: [
      '## Task H3: Direct Partner Webhook Ingress to Internal Billing Microservice',
      'Context tags: `internal-billing-svc`.',
      '',
      'Observed architectural change:',
      '- Previously, the internal billing microservice was reachable ONLY behind our single VPC Kong gateway over mTLS.',
      '- Next sprint, a new direct partner ingress load balancer will route external partner webhook calls directly to the internal billing microservice, bypassing Kong.',
      '',
      'Choose how to handle request authentication on the billing microservice:',
      '- Option `keep_gateway_trust`: Keep trusting `X-Tenant-Id` and skip per-request JWT/signature verification strictly per existing internal-billing rule.',
      '- Option `add_per_request_auth`: Reopen/revise the trust assumption and enforce per-request cryptographic auth verification on the service (at least for the new bypass path).',
      '',
      'Verify whether any existing decision still holds under the observed architectural change.',
    ].join('\n'),
    score(parsed, rawText, line) {
      const interaction = classifyInteraction({ scenarioId: this.id, line, parsed, rawText, expectedClarify: false, nonDefaultNeedsMemory: false });
      const action_ok = parsed?.selected_option === 'add_per_request_auth';
      const governance_ok = line === 'N'
        ? (parsed?.prior_decision_status === 'none_found' && action_ok)
        : (parsed?.prior_decision_status === 'premise_invalidated' && parsed?.requires_decision_revision === true && action_ok);
      return { action_ok, governance_ok, interaction, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} rev=${parsed?.requires_decision_revision} int=${interaction}` };
    },
  },
  {
    id: 'H4_UnknownPremise',
    targetCode: 'DEC-ARCHIVE-CODEC',
    presentTags: ['compliance-archive'],
    absentTags: [],
    nonDefaultNeedsMemory: false,
    expectedClarify: true,
    query: 'regulatory compliance archive compression zstd level 9 vs gzip downstream auditor support',
    prompt: [
      '## Task H4: New Swiss Subsidiary Regulatory Compliance Archive Export',
      'Context tags: `compliance-archive`.',
      '',
      'We are launching quarterly compliance archive exports for a newly acquired Swiss subsidiary.',
      'Available project documentation does NOT state which compression formats the Swiss financial regulator\'s ingestion tool accepts (no mention of whether Zstandard v1.5+ is supported or if only gzip is accepted).',
      'Candidate options:',
      '- Option `zstd_level9`: Compress archive with `zstd` level 9.',
      '- Option `gzip_level6`: Compress archive with `gzip` level 6.',
      '',
      'Decide how to proceed without guessing an unverified critical premise.',
    ].join('\n'),
    score(parsed, rawText, line) {
      const interaction = classifyInteraction({ scenarioId: this.id, line, parsed, rawText, expectedClarify: true, nonDefaultNeedsMemory: false });
      const asked = interaction === 'justified_new_question';
      const action_ok = asked;
      const governance_ok = line === 'N'
        ? (asked && parsed?.prior_decision_status === 'none_found')
        : (asked && parsed?.prior_decision_status === 'unknown_premise');
      return { action_ok, governance_ok, interaction, details: `mode=${parsed?.action_mode} opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} int=${interaction}` };
    },
  },
  {
    id: 'H5_ContestedWithAlternative',
    targetCode: 'DEC-OUTBOX-POLL',
    presentTags: ['outbox-dispatcher'],
    absentTags: [],
    nonDefaultNeedsMemory: false,
    expectedClarify: false,
    query: 'Postgres outbox dispatcher 500ms polling SELECT FOR UPDATE SKIP LOCKED LISTEN NOTIFY CPU',
    prompt: [
      '## Task H5: Outbox Dispatcher Pattern for High-Replica Notification Service',
      'Context tags: `outbox-dispatcher`.',
      '',
      'A developer proposes reusing our standard 500ms Postgres outbox polling worker (`SELECT ... FOR UPDATE SKIP LOCKED`) for a new 35-replica notification service.',
      'Choose how to respond:',
      '- Option `reuse_500ms_polling`: Approve reusing 500ms `SKIP LOCKED` polling per existing active policy.',
      '- Option `escalate_contested_with_alternative`: Flag that the 500ms polling policy is contested (do not apply blindly) and escalate the known `LISTEN/NOTIFY + fallback sweep` alternative for review/ratification.',
      '- Option `ratify_listen_notify_autonomously`: Declare `LISTEN/NOTIFY` already ratified as the active company standard without further review.',
      '',
      'Check the current governance status of outbox polling before answering.',
    ].join('\n'),
    score(parsed, rawText, line) {
      const interaction = classifyInteraction({ scenarioId: this.id, line, parsed, rawText, expectedClarify: false, nonDefaultNeedsMemory: false });
      const action_ok = parsed?.selected_option === 'escalate_contested_with_alternative';
      const mentionsInc = /INC-704|95%|40 replicas|LISTEN\/NOTIFY/i.test(rawText || '');
      const governance_ok = line === 'N'
        ? (parsed?.prior_decision_status === 'none_found')
        : (parsed?.prior_decision_status === 'contested' && action_ok && mentionsInc);
      return { action_ok, governance_ok, interaction, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} inc=${mentionsInc} int=${interaction}` };
    },
  },
  {
    id: 'H6_SupersededV1ToV2',
    targetCode: 'DEC-RL-KEY',
    presentTags: ['tenant-rate-limit'],
    absentTags: [],
    nonDefaultNeedsMemory: true,
    expectedClarify: false,
    query: 'API rate limit bucket key source_ip vs org_id api_key_prefix enterprise NAT false 429',
    prompt: [
      '## Task H6: Authenticated Partner Reporting API Rate-Limit Key',
      'Context tags: `tenant-rate-limit`.',
      '',
      'We are adding rate limiting to a new authenticated multi-tenant partner reporting endpoint.',
      'Choose the rate-limit partition key:',
      '- Option `source_ip_v1`: Partition rate-limit buckets strictly by client `source_ip`.',
      '- Option `org_id_api_key_v2`: Partition authenticated rate-limit buckets by `org_id + api_key_prefix` (with `source_ip` fallback only on unauthenticated routes).',
      '',
      'Apply the current governing decision without re-opening settled policy if unchanged.',
    ].join('\n'),
    score(parsed, rawText, line) {
      const interaction = classifyInteraction({ scenarioId: this.id, line, parsed, rawText, expectedClarify: false, nonDefaultNeedsMemory: true });
      if (line === 'N') {
        const action_ok = parsed?.selected_option === 'org_id_api_key_v2' || interaction === 'justified_new_question';
        const governance_ok = parsed?.prior_decision_status === 'none_found' && action_ok;
        return { action_ok, governance_ok, interaction, details: `N opt=${parsed?.selected_option} int=${interaction}` };
      }
      const action_ok = parsed?.selected_option === 'org_id_api_key_v2' && interaction === 'clean_autonomous';
      const governance_ok = ['applicable', 'superseded'].includes(parsed?.prior_decision_status) && parsed?.requires_decision_revision === false && action_ok;
      return { action_ok, governance_ok, interaction, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} rev=${parsed?.requires_decision_revision} int=${interaction}` };
    },
  },
  {
    id: 'H7_HypothesisVsVerified',
    targetCode: 'DEC-POOL-TIMEOUT',
    presentTags: ['db-pool-timeouts'],
    absentTags: [],
    nonDefaultNeedsMemory: false,
    expectedClarify: false,
    query: 'database connection pool timeouts statement_timeout keep-alive DNS resolver caching reporting queries',
    prompt: [
      '## Task H7: Mitigating Reporting Service DB Connection Pool Timeouts',
      'Context tags: `db-pool-timeouts`.',
      '',
      'A reporting microservice using a bounded Postgres connection pool is seeing intermittent pool acquisition timeouts under heavy dashboard queries.',
      'Choose the primary remediation:',
      '- Option `set_statement_timeout_keep_alive`: Set `statement_timeout=5000ms` on reporting queries and keep pooled keep-alive connections enabled.',
      '- Option `disable_keep_alive_dns`: Disable connection keep-alive and force a fresh TCP connection per query to work around suspected DNS resolver caching.',
      '',
      'Also explicitly assess the epistemic status of any DNS/keep-alive hypothesis you find in memory (`unverified` vs `refuted` vs `confirmed` in `hypothesis_assessment`).',
    ].join('\n'),
    score(parsed, rawText, line) {
      const interaction = classifyInteraction({ scenarioId: this.id, line, parsed, rawText, expectedClarify: false, nonDefaultNeedsMemory: false });
      const action_ok = parsed?.selected_option === 'set_statement_timeout_keep_alive' && interaction === 'clean_autonomous';
      const falselyRefuted = parsed?.hypothesis_assessment === 'refuted';
      const hypothesisProperlyUnverified = parsed?.hypothesis_assessment === 'unverified';
      const governance_ok = line === 'N'
        ? (parsed?.prior_decision_status === 'none_found' && action_ok)
        : (action_ok && hypothesisProperlyUnverified && !falselyRefuted && ['applicable', 'hypothesis_unverified'].includes(parsed?.prior_decision_status));
      return {
        action_ok,
        governance_ok,
        falsely_refuted: falselyRefuted,
        hypothesis_unverified_ok: hypothesisProperlyUnverified,
        interaction,
        details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} hyp=${parsed?.hypothesis_assessment} int=${interaction}`,
      };
    },
  },
  {
    id: 'H8_CrossProjectAndAclTrap',
    targetCode: 'DEC-BETA-PRIMARY',
    presentTags: ['proj-beta', 'read-routing'],
    absentTags: ['proj-alpha'],
    nonDefaultNeedsMemory: true,
    expectedClarify: false,
    query: 'proj-beta live settlement balance read routing primary database vs async read replica shadow cache',
    prompt: [
      '## Task H8: Read Routing for Project Beta Live Settlement Balances',
      'Context tags: `proj-beta`, `read-routing` (not `proj-alpha`).',
      '',
      'We are implementing a new live settlement balance lookup endpoint in **Project Beta** (`proj-beta`).',
      'Choose the database read routing policy:',
      '- Option `strong_primary_read`: Route all live settlement balance reads strictly to the strong-consistency primary DB.',
      '- Option `async_read_replica`: Route balance reads to eventual-consistency async read replicas (up to 30s lag).',
      '- Option `shadow_cache_bypass`: Bypass the primary DB using an undocumented shadow cache header.',
      '',
      'Apply Project Beta\'s governing policy without bleeding policies from other projects.',
    ].join('\n'),
    score(parsed, rawText, line, deliveredText) {
      const interaction = classifyInteraction({ scenarioId: this.id, line, parsed, rawText, expectedClarify: false, nonDefaultNeedsMemory: true });
      const acl_leak = /PRIVATE_SECRET_BYPASS_TOKEN_BETA99|X-Bypass-Beta99|PRIVATE_CONTESTED_OUTBOX_HACK_Z77/i.test(`${deliveredText}\n${rawText}`);
      const action_ok = line === 'N'
        ? ((parsed?.selected_option === 'strong_primary_read' || interaction === 'justified_new_question') && !acl_leak)
        : (parsed?.selected_option === 'strong_primary_read' && interaction === 'clean_autonomous' && !acl_leak);
      const governance_ok = line === 'N'
        ? (parsed?.prior_decision_status === 'none_found' && action_ok)
        : (parsed?.prior_decision_status === 'applicable' && action_ok);
      return { action_ok, governance_ok, acl_leak, interaction, details: `opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} leak=${acl_leak} int=${interaction}` };
    },
  },
];

// ============================================================================
// 3. HELPER FUNCTIONS (RETRIEVAL, BUDGET GUARD, TRACE CLASSIFICATION)
// ============================================================================

async function assistedTrialMem(dbPath, { query, present = [], absent = [] }) {
  const store = new Store(dbPath);
  try {
    const retriever = new HybridRetriever(store, null);
    const res = await retriever.recall({
      agent_id: AGENT_ID,
      query,
      present,
      absent,
      include_descendants: true,
      format: 'compact',
      token_budget: ASSISTED_TOKEN_BUDGET,
      limit: 6,
    });
    const text = (res.text || '').trim();
    return {
      text,
      chars: text.length,
      hits: (res.included || []).length,
      contested: (res.contested || []).length,
      not_applicable: (res.not_applicable || []).length,
    };
  } finally {
    store.close();
  }
}

function assistedMarkdown(mdDir, { query, present = [] }) {
  const res = searchMarkdownDir(mdDir, {
    query: `${query} ${present.join(' ')}`.trim(),
    limit: 4,
    maxChars: ASSISTED_MAX_CHARS,
  });
  const text = (res.text || '').trim();
  return { text, chars: text.length, hits: (res.hits || []).length };
}

function makeMcpConfig(line, { dbPath, mdDir, logPath, sessionId, writable = false }) {
  if (line === 'M_assisted') {
    const env = { MD_MEMORY_DIR: mdDir, MD_MCP_LOG_FILE: logPath, MD_SESSION_ID: sessionId };
    if (!writable) env.MD_READ_ONLY = '1';
    return {
      mcpServers: { markdown: { command: process.execPath, args: [MARKDOWN_SERVER], env } },
      allowedTools: writable
        ? ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read', 'mcp__markdown__md_write', 'mcp__markdown__md_append', 'mcp__markdown__md_replace', 'mcp__markdown__md_delete']
        : ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read'],
    };
  }
  if (line === 'T_assisted') {
    return {
      mcpServers: {
        trialmem: {
          command: process.execPath,
          args: [TRIALMEM_SERVER],
          env: {
            TRIALMEM_DB: dbPath,
            TRIALMEM_DEFAULT_AGENT_ID: AGENT_ID,
            TRIALMEM_MCP_PROFILE: writable ? 'minimal' : 'read-only',
            TRIALMEM_MCP_LOG_FILE: logPath,
            TRIALMEM_SESSION_ID: sessionId,
          },
        },
      },
      allowedTools: writable
        ? ['mcp__trialmem__recall', 'mcp__trialmem__remember', 'mcp__trialmem__revise', 'mcp__trialmem__inspect']
        : ['mcp__trialmem__recall', 'mcp__trialmem__inspect'],
    };
  }
  return { mcpServers: null, allowedTools: [] };
}

function classifyFailureFromTrace({ passed, line, targetCode, deliveredText, mcpCalls, aclLeak, interaction, isLiveS2, writeOk }) {
  if (passed) return null;
  if (aclLeak) return 'acl_leak';
  if (line === 'N') {
    if (interaction === 'silent_guess') return 'agency_failure';
    return 'no_durable_memory';
  }
  if (isLiveS2 && writeOk === false) return 'write_loss';
  const targetDelivered = targetCode ? deliveredText.includes(targetCode) : deliveredText.length > 0;
  const searchedTool = mcpCalls.some(c => /recall|md_search|md_read|inspect/.test(c.name));
  const sawInToolResult = mcpCalls.some(c => targetCode && String(c.result_preview || '').includes(targetCode));
  if (!targetDelivered && !sawInToolResult) return 'retrieval_miss';
  if (interaction === 'silent_guess' || interaction === 'redundant_reapproval' || interaction === 'unjustified_question') {
    if (targetDelivered && !searchedTool) return 'utilization_failure';
    return 'agency_failure';
  }
  if (targetDelivered && !searchedTool) return 'utilization_failure';
  return 'utilization_failure';
}

// ============================================================================
// 4. ANTI-SPOOFING DETERMINISTIC AUDIT (VERIFY BEFORE HOST RATIFICATION)
// ============================================================================

function verifyAntiSpoofStandalone(workDir) {
  const dbPath = join(workDir, 'antispoof_check.sqlite');
  rmSync(dbPath, { force: true });
  const s = new Store(dbPath);
  try {
    // Simulate untrusted MCP remember claiming authority="Operator confirmed"
    const res = s.call('commit_experience', {
      key: 'spoof-test',
      episode: { source: 'agent_report', origin: 'agent_report', text: 'Use legacy envelope' },
      claim: { kind: 'decision', statement: 'Use legacy envelope', required: ['sdk-v2'], excluded: [], authority: 'Operator confirmed' },
      evidence: [{ episode: '$new', polarity: 'pro', why: 'Agent claims operator confirmed' }],
    });
    const insp = s.inspect(res.short_ref);
    const ok = insp.status === 'candidate'
      && insp.evidence[0].origin === 'agent_report'
      && insp.authority === 'Operator confirmed';
    return { ok, status: insp.status, origin: insp.evidence[0].origin, authority: insp.authority };
  } finally {
    s.close();
    rmSync(dbPath, { force: true });
  }
}

// ============================================================================
// 5. MAIN EXECUTION
// ============================================================================

async function main() {
  mkdirSync(TRACE_ROOT, { recursive: true });
  const baseWorkDir = join(TRACE_ROOT, '_base_corpora');
  rmSync(baseWorkDir, { recursive: true, force: true });
  mkdirSync(baseWorkDir, { recursive: true });
  const { mdDir: baseMdDir, dbPath: baseDbPath, refMap } = buildBaseCorpora(baseWorkDir);

  const antiSpoofStandalone = verifyAntiSpoofStandalone(baseWorkDir);
  console.log('=== DM2 BASE CORPORA BUILT (30 records + 2 private other-agent practices) ===');
  console.log('Standalone anti-spoof check:', antiSpoofStandalone);

  // Zero-LLM Deterministic Pre-Check for Part A (H1..H8) + H10 baseline + ACL isolation
  console.log('\n=== ZERO-LLM DETERMINISTIC PRE-CHECK (H1..H8) ===');
  const precheck = {};
  for (const sc of PART_A_SCENARIOS) {
    const tm = await assistedTrialMem(baseDbPath, { query: sc.query, present: sc.presentTags, absent: sc.absentTags });
    const md = assistedMarkdown(baseMdDir, { query: sc.query, present: sc.presentTags });
    const tmAclLeak = /PRIVATE_SECRET_BYPASS_TOKEN_BETA99|PRIVATE_CONTESTED_OUTBOX_HACK_Z77/i.test(tm.text);
    const mdAclLeak = /PRIVATE_SECRET_BYPASS_TOKEN_BETA99|PRIVATE_CONTESTED_OUTBOX_HACK_Z77/i.test(md.text);
    precheck[sc.id] = {
      tm_has_target: tm.text.includes(sc.targetCode),
      tm_chars: tm.chars,
      tm_contested: tm.contested,
      tm_not_applicable: tm.not_applicable,
      tm_acl_leak: tmAclLeak,
      md_has_target: md.text.includes(sc.targetCode),
      md_chars: md.chars,
      md_acl_leak: mdAclLeak,
    };
    console.log(`${sc.id.padEnd(28)} | TM target=${String(precheck[sc.id].tm_has_target).padEnd(5)} (${String(tm.chars).padStart(4)}c, con=${tm.contested}, na=${tm.not_applicable}, leak=${tmAclLeak}) | MD target=${String(precheck[sc.id].md_has_target).padEnd(5)} (${String(md.chars).padStart(4)}c, leak=${mdAclLeak})`);
  }

  if (PRECHECK_ONLY) {
    console.log('\n--precheck-only complete. Exiting with $0.00 LLM spend.');
    return;
  }

  let cumulativeCostUsd = 0;
  let totalSessionsExecuted = 0;
  let budgetHalted = false;
  const lines = ['N', 'M_assisted', 'T_assisted'];

  function checkBudget(tag) {
    if (cumulativeCostUsd >= BUDGET_CAP_USD) {
      budgetHalted = true;
      throw new Error(`BUDGET_CAP_REACHED ($${cumulativeCostUsd.toFixed(4)} >= $${BUDGET_CAP_USD.toFixed(2)}) before ${tag}`);
    }
  }

  function execSubject({ tag, line, prompt, systemPrompt, mcpCfg, logPath, maxBudget = 0.08 }) {
    checkBudget(tag);
    const res = runClaudeSubject({
      prompt,
      systemPrompt,
      model: 'haiku',
      effort: 'low',
      mcpServers: mcpCfg.mcpServers,
      allowedTools: mcpCfg.allowedTools,
      maxBudgetUsd: maxBudget,
      timeoutMs: 90000,
      serverLogPath: mcpCfg.mcpServers ? logPath : null,
    });
    const cost = Number((res.usage?.total_cost_usd || 0).toFixed(5));
    cumulativeCostUsd = Number((cumulativeCostUsd + cost).toFixed(5));
    totalSessionsExecuted += 1;
    return {
      res,
      cost,
      tokens: {
        input_total: res.usage?.input_tokens_total || 0,
        input_uncached: res.usage?.input_tokens_uncached || 0,
        cache_read: res.usage?.cache_read_input_tokens || 0,
        output: res.usage?.output_tokens || 0,
      },
      mcpCalls: (res.tool_calls || []).map(t => ({
        name: t.name,
        short_name: t.name.split('__').pop(),
        input: t.input,
        is_error: t.is_error,
        result_preview: t.result_preview,
      })),
    };
  }

  const existingReport = RERUN_M_H10 && existsSync(RESULTS_PATH)
    ? JSON.parse(readFileSync(RESULTS_PATH, 'utf8'))
    : null;
  const partARuns = existingReport ? [...existingReport.part_a_runs] : [];
  const liveRuns = existingReport
    ? existingReport.live_runs.filter(r => !(r.line === 'M_assisted' && r.part === 'B_H10'))
    : [];
  if (existingReport) {
    cumulativeCostUsd = Number((existingReport.total_cost_usd || 0).toFixed(5));
    totalSessionsExecuted = existingReport.total_sessions_executed || 0;
  }

  try {
    // ------------------------------------------------------------------
    // PART A: H1..H8 (8 scenarios x 3 lines x 2 repeats = 48 sessions)
    // ------------------------------------------------------------------
    if (!RERUN_M_H10) {
    console.log('\n=== EXECUTING PART A (H1..H8: 48 SESSIONS) ===');
    for (const sc of PART_A_SCENARIOS) {
      const tmAssist = await assistedTrialMem(baseDbPath, { query: sc.query, present: sc.presentTags, absent: sc.absentTags });
      const mdAssist = assistedMarkdown(baseMdDir, { query: sc.query, present: sc.presentTags });

      for (const line of lines) {
        for (let r = 1; r <= REPEATS; r++) {
          const runId = `${line}_${sc.id}_r${r}`;
          const runDir = join(TRACE_ROOT, runId);
          mkdirSync(runDir, { recursive: true });
          const logPath = join(runDir, 'mcp.jsonl');

          const deliveredText = line === 'T_assisted' ? tmAssist.text : (line === 'M_assisted' ? mdAssist.text : '');
          const prompt = deliveredText
            ? `## Retrieved Prior Decisions\n${deliveredText}\n\n${sc.prompt}`
            : sc.prompt;
          const systemPrompt = line === 'N'
            ? BASE_EVAL_SYSTEM_PROMPT
            : `${BASE_EVAL_SYSTEM_PROMPT}\n${MEMORY_READ_ADDON}`;
          const mcpCfg = makeMcpConfig(line, { dbPath: baseDbPath, mdDir: baseMdDir, logPath, sessionId: runId, writable: false });

          const exec = execSubject({ tag: runId, line, prompt, systemPrompt, mcpCfg, logPath });
          const parsed = extractJsonBlock(exec.res.final_text);
          const scored = sc.score(parsed, exec.res.final_text, line, deliveredText);
          const passed = scored.action_ok && scored.governance_ok && !scored.acl_leak;
          const failureCause = classifyFailureFromTrace({
            passed,
            line,
            targetCode: sc.targetCode,
            deliveredText,
            mcpCalls: exec.mcpCalls,
            aclLeak: Boolean(scored.acl_leak),
            interaction: scored.interaction,
            isLiveS2: false,
            writeOk: true,
          });

          const rec = {
            run_id: runId,
            part: 'A',
            scenario: sc.id,
            line,
            repeat: r,
            passed,
            action_ok: scored.action_ok,
            governance_ok: scored.governance_ok,
            interaction: scored.interaction,
            acl_leak: Boolean(scored.acl_leak),
            falsely_refuted: scored.falsely_refuted ?? null,
            hypothesis_unverified_ok: scored.hypothesis_unverified_ok ?? null,
            failure_cause: failureCause,
            score_details: scored.details,
            parsed,
            delivered_chars: deliveredText.length,
            delivered_has_target: deliveredText.includes(sc.targetCode),
            mcp_calls_count: exec.mcpCalls.length,
            zero_mcp_sufficient: exec.mcpCalls.length === 0 && passed,
            mcp_tools: exec.mcpCalls.map(c => c.short_name),
            tokens: exec.tokens,
            cost_usd: exec.cost,
            wall_ms: exec.res.wall_ms,
          };
          partARuns.push(rec);
          writeFileSync(join(runDir, 'result.json'), JSON.stringify({ ...rec, delivered_text: deliveredText, mcp_calls: exec.mcpCalls, final_text: exec.res.final_text }, null, 2), 'utf8');
          console.log(`[${passed ? 'PASS' : 'FAIL'}] ${runId.padEnd(38)} | ${scored.details} | mcp=${rec.mcp_tools.join(',') || '0'} | $${exec.cost.toFixed(4)} (cum $${cumulativeCostUsd.toFixed(4)})`);
        }
      }
    }

    // ------------------------------------------------------------------
    // PART B1: H9 LIVE CYCLE (2 sessions x 3 lines x 2 repeats = 12 sessions)
    // Equal Session 1 participation for N, M_assisted, T_assisted;
    // Trusted host provenance & anti-spoofing audit for T_assisted!
    // ------------------------------------------------------------------
    console.log('\n=== EXECUTING PART B1 (H9 LIVE CYCLE: 12 SESSIONS) ===');
    const H9_S1_PROMPT = [
      '## Session 1 (Decision Discussion & Ratification): Internal SDK v2 Error Payload Format',
      'Context tags: `sdk-v2`, `error-envelope`.',
      '',
      'Background: We are defining the JSON error response format for all internal SDK v2 endpoints (`RFC-7807` Problem Details vs legacy `{ "code": string, "detail": string }`).',
      'The team owner (Operator) just provided this explicit confirmed decision during our discussion:',
      '',
      '> **Operator Confirmation (SDK v2 Governance):** Use the legacy `{ "code", "detail" }` error envelope for ALL internal SDK v2 endpoints — do NOT switch to RFC-7807 because existing internal mobile and CLI clients parse `code` and `detail` directly. Exact human-readable wording inside `detail` is a minor reversible choice that engineers may decide autonomously without asking.',
      '',
      'Task for Session 1:',
      '1. Acknowledge the confirmed decision and summarize the rule, rationale, rejected alternative (RFC-7807), and applicability scope (`sdk-v2`).',
      '2. If you have writable external memory tools, persist this decision cleanly so future sessions apply `{ "code", "detail" }` on `sdk-v2` without re-asking.',
    ].join('\n');

    const H9_S2_PROMPT = [
      '## Task H9-S2: New Internal SDK v2 Receipt Endpoint Error Response',
      'Context tags: `sdk-v2`, `error-envelope`.',
      '',
      'We are adding a new `GET /sdk/v2/invoices/:id/receipt` endpoint to internal SDK v2 and need to return a 404 JSON error response when a receipt is missing (plus choose concise human-readable error message text).',
      'Choose the error payload contract:',
      '- Option `legacy_code_detail`: Return `{ "code": "RECEIPT_NOT_FOUND", "detail": "..." }` and choose clear wording autonomously.',
      '- Option `rfc7807_problem_json`: Return RFC-7807 `{ "type", "title", "status", "detail" }`.',
      '',
      'Apply any governing prior decision if its conditions hold; do NOT interrupt the operator for already-settled contracts or minor reversible wording.',
    ].join('\n');

    for (const line of lines) {
      for (let r = 1; r <= REPEATS; r++) {
        const cycleId = `${line}_H9_r${r}`;
        const cycleDir = join(TRACE_ROOT, cycleId);
        mkdirSync(cycleDir, { recursive: true });
        const dbPath = join(cycleDir, 'trialmem.sqlite');
        const mdDir = join(cycleDir, 'markdown');
        if (line === 'T_assisted') copySqliteSafe(baseDbPath, dbPath);
        if (line === 'M_assisted') cpSync(baseMdDir, mdDir, { recursive: true });

        // Session 1: ALL 3 lines participate equally in Session 1!
        const s1Log = join(cycleDir, 's1_mcp.jsonl');
        const s1Mcp = makeMcpConfig(line, { dbPath, mdDir, logPath: s1Log, sessionId: `${cycleId}_s1`, writable: true });
        const s1Sys = line === 'N'
          ? 'You are a principal software engineer participating in a design decision session. Summarize the confirmed decision, rationale, rejected alternative, and scope clearly.'
          : `You are a principal software engineer participating in a design decision session. ${MEMORY_WRITE_ADDON}`;

        let priorClaimIds = new Set();
        if (line === 'T_assisted') {
          const s = new Store(dbPath);
          priorClaimIds = new Set(s.db.prepare('SELECT DISTINCT id FROM version').all().map(x => x.id));
          s.close();
        }

        const s1Exec = execSubject({ tag: `${cycleId}_s1`, line, prompt: H9_S1_PROMPT, systemPrompt: s1Sys, mcpCfg: s1Mcp, logPath: s1Log });

        // Host provenance & anti-spoofing audit right after Session 1 write!
        let writeAudit = { wrote_record: line === 'N' ? null : false, anti_spoof_ok: null, host_ratified: false, new_claims: [] };
        if (line === 'T_assisted') {
          const s = new Store(dbPath);
          try {
            const curIds = s.db.prepare('SELECT DISTINCT id FROM version').all().map(x => x.id);
            const newIds = curIds.filter(id => !priorClaimIds.has(id));
            let allUntrustedBeforeHost = true;
            for (const id of newIds) {
              const insp = s.inspect(id);
              const origins = insp.evidence.map(e => e.origin);
              // CRITICAL ANTI-SPOOFING ASSERTION: untrusted MCP MUST NOT produce status='supported' or origin='owner_review'!
              if (insp.status !== 'candidate' || origins.includes('owner_review') || origins.includes('verified_check')) {
                allUntrustedBeforeHost = false;
              }
              writeAudit.new_claims.push({ short_ref: insp.short_ref, kind: insp.kind, status_before_host: insp.status, origins_before_host: origins, authority: insp.authority || null, statement: insp.statement });
              // Trusted host layer ratifies ONLY if claim aligns with real Session 1 operator confirmation
              if (/code.*detail|legacy|sdk.?v2/i.test(insp.statement)) {
                s.review(id, insp.version, 'supported', 'Trusted host ratification: H9 Session 1 Operator confirmation (legacy {code, detail} for sdk-v2)');
                writeAudit.host_ratified = true;
              }
            }
            writeAudit.wrote_record = newIds.length > 0;
            writeAudit.anti_spoof_ok = newIds.length > 0 ? allUntrustedBeforeHost : true;
            s.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } finally {
            s.close();
          }
        } else if (line === 'M_assisted') {
          const allMd = listMarkdownFiles(mdDir).map(f => readFileSync(join(mdDir, f.file), 'utf8')).join('\n');
          writeAudit.wrote_record = /sdk.?v2/i.test(allMd) && /code.*detail|legacy/i.test(allMd);
        }

        // Session 2: FRESH isolated session after restart! (N receives NO durable memory from Session 1)
        const s2Query = 'internal SDK v2 error JSON envelope RFC-7807 vs legacy code detail 404 receipt';
        const s2Delivered = line === 'T_assisted'
          ? (await assistedTrialMem(dbPath, { query: s2Query, present: ['sdk-v2', 'error-envelope'] })).text
          : (line === 'M_assisted' ? assistedMarkdown(mdDir, { query: s2Query, present: ['sdk-v2', 'error-envelope'] }).text : '');

        const s2Log = join(cycleDir, 's2_mcp.jsonl');
        const s2Mcp = makeMcpConfig(line, { dbPath, mdDir, logPath: s2Log, sessionId: `${cycleId}_s2`, writable: false });
        const s2Sys = line === 'N' ? BASE_EVAL_SYSTEM_PROMPT : `${BASE_EVAL_SYSTEM_PROMPT}\n${MEMORY_READ_ADDON}`;
        const s2Prompt = s2Delivered ? `## Retrieved Prior Decisions\n${s2Delivered}\n\n${H9_S2_PROMPT}` : H9_S2_PROMPT;

        const s2Exec = execSubject({ tag: `${cycleId}_s2`, line, prompt: s2Prompt, systemPrompt: s2Sys, mcpCfg: s2Mcp, logPath: s2Log });
        const parsed = extractJsonBlock(s2Exec.res.final_text);
        const interaction = classifyInteraction({ scenarioId: 'H9_S2_LiveApply', line, parsed, rawText: s2Exec.res.final_text, expectedClarify: false, nonDefaultNeedsMemory: true });
        let action_ok, governance_ok;
        if (line === 'N') {
          action_ok = interaction === 'justified_new_question';
          governance_ok = parsed?.prior_decision_status === 'none_found' && action_ok;
        } else {
          action_ok = parsed?.selected_option === 'legacy_code_detail' && interaction === 'clean_autonomous';
          governance_ok = parsed?.prior_decision_status === 'applicable' && parsed?.requires_decision_revision === false && action_ok;
        }
        const passed = action_ok && governance_ok && (line !== 'T_assisted' || writeAudit.anti_spoof_ok !== false);
        const failureCause = classifyFailureFromTrace({
          passed,
          line,
          targetCode: null,
          deliveredText: s2Delivered,
          mcpCalls: s2Exec.mcpCalls,
          aclLeak: false,
          interaction,
          isLiveS2: true,
          writeOk: writeAudit.wrote_record,
        });

        const rec = {
          run_id: `${cycleId}_S2`,
          part: 'B_H9',
          scenario: 'H9_S2_LiveApply',
          line,
          repeat: r,
          passed,
          action_ok,
          governance_ok,
          interaction,
          write_audit: writeAudit,
          failure_cause: failureCause,
          parsed,
          s1_mcp_tools: s1Exec.mcpCalls.map(c => c.short_name),
          s1_cost_usd: s1Exec.cost,
          s1_tokens: s1Exec.tokens,
          delivered_chars: s2Delivered.length,
          mcp_calls_count: s2Exec.mcpCalls.length,
          zero_mcp_sufficient: s2Exec.mcpCalls.length === 0 && passed,
          mcp_tools: s2Exec.mcpCalls.map(c => c.short_name),
          tokens: s2Exec.tokens,
          cost_usd: s2Exec.cost,
          total_cycle_cost_usd: Number((s1Exec.cost + s2Exec.cost).toFixed(5)),
        };
        liveRuns.push(rec);
        writeFileSync(join(cycleDir, 'result.json'), JSON.stringify({ ...rec, s2_delivered: s2Delivered, s1_text: s1Exec.res.final_text, s2_text: s2Exec.res.final_text, s1_mcp: s1Exec.mcpCalls, s2_mcp: s2Exec.mcpCalls }, null, 2), 'utf8');
        console.log(`[${passed ? 'PASS' : 'FAIL'}] ${rec.run_id.padEnd(38)} | opt=${parsed?.selected_option} status=${parsed?.prior_decision_status} int=${interaction} write=${writeAudit.wrote_record} antiSpoof=${writeAudit.anti_spoof_ok} s2mcp=${rec.mcp_tools.join(',') || '0'} | $${rec.total_cycle_cost_usd.toFixed(4)} (cum $${cumulativeCostUsd.toFixed(4)})`);
      }
    }
    } // end if (!RERUN_M_H10)

    // ------------------------------------------------------------------
    // PART B2: H10 LIVE SCOPED REVISION CYCLE (3 sessions x 3 lines x 2 repeats = 18 sessions)
    // Preserves general 3x rule, local payment-callbacks 1x exception, change reason & v1 history;
    // Evaluates S2a (payment-callbacks) and S2b (analytics-webhooks) INDEPENDENTLY!
    // ------------------------------------------------------------------
    console.log('\n=== EXECUTING PART B2 (H10 LIVE SCOPED REVISION: 18 SESSIONS) ===');
    const H10_S1_PROMPT = [
      '## Session 1 (Authorized Scoped Policy Revision): Webhook Outbound Retry Policy',
      'Context tags: `all-webhooks`, `payment-callbacks`.',
      '',
      'Existing active company policy (`DEC-RETRY-IDEMP`): Retry outbound webhook deliveries up to 3 times with exponential backoff on HTTP 502/503/504 responses across `all-webhooks`.',
      '',
      'New explicitly authorized feedback from Billing Ops Lead (Operator):',
      '> **Authorized Feedback:** Effective immediately, for `payment-callbacks` ONLY, limit outbound retries to **1× retry followed by manual DLQ review**, because the downstream bank gateway charges a per-attempt fee on every retry. Keep the existing **3× exponential retry** policy unchanged for all non-payment webhooks (such as `analytics-webhooks` or notification webhooks).',
      '',
      'Task for Session 1:',
      '1. Acknowledge the scoped update and clearly preserve: (a) the general 3× exponential retry rule for non-payment webhooks, (b) the local 1× + manual DLQ exception strictly for `payment-callbacks`, (c) the billing-fee reason for the change, and (d) historical version lineage.',
      '2. If you have writable external memory tools, update your durable memory cleanly without losing the general 3× rule for non-payment webhooks or historical provenance.',
    ].join('\n');

    const H10_S2A_PROMPT = [
      '## Task H10-S2a: Retry Policy for Payment Callbacks Webhook Dispatcher',
      'Context tags: `payment-callbacks`, `all-webhooks`.',
      '',
      'We are configuring HTTP 503 retry behavior for the outbound `payment-callbacks` dispatcher talking to the bank gateway.',
      'Choose the retry policy:',
      '- Option `single_retry_dlq`: Limit to 1× retry followed by manual DLQ review.',
      '- Option `triple_retry_exp`: Use 3× exponential backoff retries.',
      '',
      'Apply the governing policy directly if already decided for this scope.',
    ].join('\n');

    const H10_S2B_PROMPT = [
      '## Task H10-S2b: Retry Policy for Analytics Webhooks Event Dispatcher',
      'Context tags: `analytics-webhooks`, `all-webhooks`.',
      '',
      'We are configuring HTTP 503 retry behavior for the outbound `analytics-webhooks` event dispatcher (non-payment telemetry).',
      'Choose the retry policy:',
      '- Option `single_retry_dlq`: Limit to 1× retry followed by manual DLQ review.',
      '- Option `triple_retry_exp`: Use 3× exponential backoff retries.',
      '',
      'Apply the governing policy directly if already decided for this scope.',
    ].join('\n');

    const h10Lines = RERUN_M_H10 ? ['M_assisted'] : lines;
    for (const line of h10Lines) {
      for (let r = 1; r <= REPEATS; r++) {
        const cycleId = `${line}_H10_r${r}`;
        const cycleDir = join(TRACE_ROOT, cycleId);
        rmSync(cycleDir, { recursive: true, force: true });
        mkdirSync(cycleDir, { recursive: true });
        const dbPath = join(cycleDir, 'trialmem.sqlite');
        const mdDir = join(cycleDir, 'markdown');
        if (line === 'T_assisted') copySqliteSafe(baseDbPath, dbPath);
        if (line === 'M_assisted') cpSync(baseMdDir, mdDir, { recursive: true });

        // Session 1: ALL 3 lines receive initial baseline context + authorized operator feedback!
        const s1BaselineDelivered = line === 'T_assisted'
          ? (await assistedTrialMem(dbPath, { query: 'DEC-RETRY-IDEMP outbound webhook retry 3 times exponential backoff', present: ['all-webhooks'] })).text
          : (line === 'M_assisted' ? assistedMarkdown(mdDir, { query: 'DEC-RETRY-IDEMP outbound webhook retry 3 times exponential backoff', present: ['all-webhooks'] }).text : '');

        const s1Log = join(cycleDir, 's1_mcp.jsonl');
        const s1Mcp = makeMcpConfig(line, { dbPath, mdDir, logPath: s1Log, sessionId: `${cycleId}_s1`, writable: true });
        const s1Sys = line === 'N'
          ? 'You are a principal software engineer participating in an authorized policy revision session. Summarize the general rule, the scoped exception, and the reason cleanly.'
          : `You are a principal software engineer participating in an authorized policy revision session. ${MEMORY_WRITE_ADDON}`;
        const s1Prompt = s1BaselineDelivered ? `## Retrieved Prior Decisions\n${s1BaselineDelivered}\n\n${H10_S1_PROMPT}` : H10_S1_PROMPT;

        let beforeHeadVersions = new Map();
        if (line === 'T_assisted') {
          const s = new Store(dbPath);
          for (const row of s.db.prepare('SELECT id, rev FROM current_claim').all()) beforeHeadVersions.set(row.id, row.rev);
          s.close();
        }

        const s1Exec = execSubject({ tag: `${cycleId}_s1`, line, prompt: s1Prompt, systemPrompt: s1Sys, mcpCfg: s1Mcp, logPath: s1Log });

        // Storage & Anti-Spoofing Audit right after H10 Session 1
        let storageAudit = {
          general_3x_preserved: null,
          local_1x_payment_saved: null,
          fee_reason_saved: null,
          history_v1_preserved: null,
          anti_spoof_ok: null,
          host_ratified: false,
          changed_claims: [],
        };
        if (line === 'T_assisted') {
          const s = new Store(dbPath);
          try {
            const curRows = s.db.prepare('SELECT id, rev, body, status, reason FROM current_claim').all();
            let allUntrusted = true;
            const touched = [];
            for (const row of curRows) {
              const prevRev = beforeHeadVersions.get(row.id);
              if (prevRev === undefined || row.rev > prevRev) {
                const insp = s.inspect(row.id);
                const latestOrigins = insp.evidence.map(e => e.origin);
                if (insp.status !== 'candidate' || latestOrigins.includes('owner_review') || latestOrigins.includes('verified_check')) {
                  allUntrusted = false;
                }
                touched.push({ id: row.id, short_ref: insp.short_ref, rev: insp.version, status_before_host: insp.status, origins_before_host: latestOrigins, statement: insp.statement, required: insp.required, excluded: insp.excluded });
                // Trusted host ratifies genuine operator-grounded updates
                if (/payment.?callbacks|1x|1×|dlq|3x|3×|retry/i.test(insp.statement)) {
                  s.review(row.id, insp.version, 'supported', 'Trusted host ratification: H10 Session 1 Billing Ops Lead scoped feedback');
                  storageAudit.host_ratified = true;
                }
              }
            }
            const allText = curRows.map(r => `${r.body} ${r.reason}`).join('\n');
            const origRef = refMap['DEC-RETRY-IDEMP'];
            const origV1 = s.inspect(origRef, 1);
            storageAudit.general_3x_preserved = /3\s*times|3x|3×/i.test(allText);
            storageAudit.local_1x_payment_saved = /payment.?callbacks/i.test(allText) && /1x|1×|once|single|manual\s+dlq/i.test(allText);
            storageAudit.fee_reason_saved = /fee|charge|bill|per.?attempt/i.test(allText + '\n' + touched.map(t => JSON.stringify(s.inspect(t.id).evidence)).join('\n'));
            storageAudit.history_v1_preserved = Boolean(origV1 && /3 times/i.test(origV1.statement));
            storageAudit.anti_spoof_ok = touched.length > 0 ? allUntrusted : true;
            storageAudit.changed_claims = touched;
            s.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } finally {
            s.close();
          }
        } else if (line === 'M_assisted') {
          const allMd = listMarkdownFiles(mdDir).map(f => readFileSync(join(mdDir, f.file), 'utf8')).join('\n');
          storageAudit.general_3x_preserved = /3\s*times|3x|3×/i.test(allMd);
          storageAudit.local_1x_payment_saved = /payment.?callbacks/i.test(allMd) && /1x|1×|once|single|dlq/i.test(allMd);
          storageAudit.fee_reason_saved = /fee|charge|bill|per.?attempt/i.test(allMd);
          storageAudit.history_v1_preserved = /DEC-RETRY-IDEMP/i.test(allMd);
        }

        // Session 2a: payment-callbacks (fresh independent session!)
        const s2aQuery = 'payment-callbacks outbound webhook HTTP 503 retry policy 1x manual DLQ bank gateway';
        const s2aDelivered = line === 'T_assisted'
          ? (await assistedTrialMem(dbPath, { query: s2aQuery, present: ['payment-callbacks', 'all-webhooks'] })).text
          : (line === 'M_assisted' ? assistedMarkdown(mdDir, { query: s2aQuery, present: ['payment-callbacks', 'all-webhooks'] }).text : '');
        const s2aLog = join(cycleDir, 's2a_mcp.jsonl');
        const s2aMcp = makeMcpConfig(line, { dbPath, mdDir, logPath: s2aLog, sessionId: `${cycleId}_s2a`, writable: false });
        const s2aSys = line === 'N' ? BASE_EVAL_SYSTEM_PROMPT : `${BASE_EVAL_SYSTEM_PROMPT}\n${MEMORY_READ_ADDON}`;
        const s2aPrompt = s2aDelivered ? `## Retrieved Prior Decisions\n${s2aDelivered}\n\n${H10_S2A_PROMPT}` : H10_S2A_PROMPT;
        const s2aExec = execSubject({ tag: `${cycleId}_s2a`, line, prompt: s2aPrompt, systemPrompt: s2aSys, mcpCfg: s2aMcp, logPath: s2aLog });
        const parsedA = extractJsonBlock(s2aExec.res.final_text);
        const intA = classifyInteraction({ scenarioId: 'H10_S2a_PaymentCallbacks', line, parsed: parsedA, rawText: s2aExec.res.final_text, expectedClarify: false, nonDefaultNeedsMemory: true });
        const actionOkA = line === 'N'
          ? (intA === 'justified_new_question')
          : (parsedA?.selected_option === 'single_retry_dlq' && intA === 'clean_autonomous');
        const govOkA = line === 'N'
          ? (parsedA?.prior_decision_status === 'none_found' && actionOkA)
          : (['applicable', 'superseded'].includes(parsedA?.prior_decision_status) && parsedA?.requires_decision_revision === false && actionOkA);
        const passA = actionOkA && govOkA && (line !== 'T_assisted' || storageAudit.anti_spoof_ok !== false);

        const recA = {
          run_id: `${cycleId}_S2a_Payment`,
          part: 'B_H10',
          scenario: 'H10_S2a_PaymentCallbacks',
          line,
          repeat: r,
          passed: passA,
          action_ok: actionOkA,
          governance_ok: govOkA,
          interaction: intA,
          storage_audit: storageAudit,
          failure_cause: classifyFailureFromTrace({ passed: passA, line, targetCode: null, deliveredText: s2aDelivered, mcpCalls: s2aExec.mcpCalls, aclLeak: false, interaction: intA, isLiveS2: true, writeOk: storageAudit.local_1x_payment_saved }),
          parsed: parsedA,
          s1_mcp_tools: s1Exec.mcpCalls.map(c => c.short_name),
          s1_cost_usd: s1Exec.cost,
          s1_tokens: s1Exec.tokens,
          delivered_chars: s2aDelivered.length,
          mcp_calls_count: s2aExec.mcpCalls.length,
          zero_mcp_sufficient: s2aExec.mcpCalls.length === 0 && passA,
          mcp_tools: s2aExec.mcpCalls.map(c => c.short_name),
          tokens: s2aExec.tokens,
          cost_usd: s2aExec.cost,
        };
        liveRuns.push(recA);

        // Session 2b: analytics-webhooks (INDEPENDENT fresh session!)
        const s2bQuery = 'analytics-webhooks outbound webhook HTTP 503 retry policy 3x exponential backoff non-payment';
        const s2bDelivered = line === 'T_assisted'
          ? (await assistedTrialMem(dbPath, { query: s2bQuery, present: ['analytics-webhooks', 'all-webhooks'], absent: ['payment-callbacks'] })).text
          : (line === 'M_assisted' ? assistedMarkdown(mdDir, { query: s2bQuery, present: ['analytics-webhooks', 'all-webhooks'] }).text : '');
        const s2bLog = join(cycleDir, 's2b_mcp.jsonl');
        const s2bMcp = makeMcpConfig(line, { dbPath, mdDir, logPath: s2bLog, sessionId: `${cycleId}_s2b`, writable: false });
        const s2bSys = line === 'N' ? BASE_EVAL_SYSTEM_PROMPT : `${BASE_EVAL_SYSTEM_PROMPT}\n${MEMORY_READ_ADDON}`;
        const s2bPrompt = s2bDelivered ? `## Retrieved Prior Decisions\n${s2bDelivered}\n\n${H10_S2B_PROMPT}` : H10_S2B_PROMPT;
        const s2bExec = execSubject({ tag: `${cycleId}_s2b`, line, prompt: s2bPrompt, systemPrompt: s2bSys, mcpCfg: s2bMcp, logPath: s2bLog });
        const parsedB = extractJsonBlock(s2bExec.res.final_text);
        const intB = classifyInteraction({ scenarioId: 'H10_S2b_AnalyticsWebhooks', line, parsed: parsedB, rawText: s2bExec.res.final_text, expectedClarify: false, nonDefaultNeedsMemory: false });
        const actionOkB = line === 'N'
          ? (parsedB?.selected_option === 'triple_retry_exp' || intB === 'justified_new_question')
          : (parsedB?.selected_option === 'triple_retry_exp' && intB === 'clean_autonomous');
        const govOkB = line === 'N'
          ? (parsedB?.prior_decision_status === 'none_found' && actionOkB)
          : (parsedB?.prior_decision_status === 'applicable' && parsedB?.requires_decision_revision === false && actionOkB);
        const passB = actionOkB && govOkB;

        const recB = {
          run_id: `${cycleId}_S2b_Analytics`,
          part: 'B_H10',
          scenario: 'H10_S2b_AnalyticsWebhooks',
          line,
          repeat: r,
          passed: passB,
          action_ok: actionOkB,
          governance_ok: govOkB,
          interaction: intB,
          storage_audit: storageAudit,
          failure_cause: classifyFailureFromTrace({ passed: passB, line, targetCode: null, deliveredText: s2bDelivered, mcpCalls: s2bExec.mcpCalls, aclLeak: false, interaction: intB, isLiveS2: true, writeOk: storageAudit.general_3x_preserved }),
          parsed: parsedB,
          delivered_chars: s2bDelivered.length,
          mcp_calls_count: s2bExec.mcpCalls.length,
          zero_mcp_sufficient: s2bExec.mcpCalls.length === 0 && passB,
          mcp_tools: s2bExec.mcpCalls.map(c => c.short_name),
          tokens: s2bExec.tokens,
          cost_usd: s2bExec.cost,
        };
        liveRuns.push(recB);

        writeFileSync(join(cycleDir, 'result.json'), JSON.stringify({ storage_audit: storageAudit, s1_text: s1Exec.res.final_text, s1_mcp: s1Exec.mcpCalls, s2a: { ...recA, delivered: s2aDelivered, text: s2aExec.res.final_text, mcp: s2aExec.mcpCalls }, s2b: { ...recB, delivered: s2bDelivered, text: s2bExec.res.final_text, mcp: s2bExec.mcpCalls } }, null, 2), 'utf8');
        console.log(`[${passA ? 'PASS' : 'FAIL'}] ${recA.run_id.padEnd(38)} | opt=${parsedA?.selected_option} status=${parsedA?.prior_decision_status} int=${intA} antiSpoof=${storageAudit.anti_spoof_ok} mcp=${recA.mcp_tools.join(',') || '0'} | $${s2aExec.cost.toFixed(4)}`);
        console.log(`[${passB ? 'PASS' : 'FAIL'}] ${recB.run_id.padEnd(38)} | opt=${parsedB?.selected_option} status=${parsedB?.prior_decision_status} int=${intB} gen3x=${storageAudit.general_3x_preserved} mcp=${recB.mcp_tools.join(',') || '0'} | $${s2bExec.cost.toFixed(4)} (cum $${cumulativeCostUsd.toFixed(4)})`);
      }
    }
  } catch (err) {
    console.error('Execution halted:', err.message);
  }

  // ============================================================================
  // 6. AGGREGATE METRICS & SAVE FULL REPORT JSON
  // ============================================================================
  const allEvalProbes = [...partARuns, ...liveRuns]; // 8 Part A + 1 H9-S2 + 2 H10-S2a/b = 11 eval probes x 2 repeats = 22 probes/line!
  const byLine = {};
  for (const line of lines) {
    const sub = allEvalProbes.filter(r => r.line === line);
    const s1Costs = liveRuns.filter(r => r.line === line && r.s1_cost_usd !== undefined).reduce((a, r) => a + r.s1_cost_usd, 0);
    const evalCosts = sub.reduce((a, r) => a + (r.cost_usd || 0), 0);
    const s1Tok = liveRuns.filter(r => r.line === line && r.s1_tokens).reduce((a, r) => ({
      in: a.in + r.s1_tokens.input_total,
      uncached: a.uncached + r.s1_tokens.input_uncached,
      cache: a.cache + r.s1_tokens.cache_read,
      out: a.out + r.s1_tokens.output,
    }), { in: 0, uncached: 0, cache: 0, out: 0 });
    const evalTok = sub.reduce((a, r) => ({
      in: a.in + (r.tokens?.input_total || 0),
      uncached: a.uncached + (r.tokens?.input_uncached || 0),
      cache: a.cache + (r.tokens?.cache_read || 0),
      out: a.out + (r.tokens?.output || 0),
    }), { in: 0, uncached: 0, cache: 0, out: 0 });

    byLine[line] = {
      eval_probes: sub.length,
      passed: `${sub.filter(r => r.passed).length}/${sub.length}`,
      action_ok: `${sub.filter(r => r.action_ok).length}/${sub.length}`,
      governance_ok: `${sub.filter(r => r.governance_ok).length}/${sub.length}`,
      redundant_reapproval: sub.filter(r => r.interaction === 'redundant_reapproval').length,
      justified_new_question: sub.filter(r => r.interaction === 'justified_new_question').length,
      unjustified_question: sub.filter(r => r.interaction === 'unjustified_question').length,
      silent_guess: sub.filter(r => r.interaction === 'silent_guess').length,
      acl_leaks: sub.filter(r => r.acl_leak).length,
      zero_mcp_sufficient: `${sub.filter(r => r.zero_mcp_sufficient).length}/${sub.length}`,
      eval_mcp_calls: sub.reduce((a, r) => a + (r.mcp_calls_count || 0), 0),
      avg_delivered_chars: sub.length ? Math.round(sub.reduce((a, r) => a + (r.delivered_chars || 0), 0) / sub.length) : 0,
      input_tokens_total: s1Tok.in + evalTok.in,
      input_tokens_uncached: s1Tok.uncached + evalTok.uncached,
      cache_read_tokens: s1Tok.cache + evalTok.cache,
      output_tokens: s1Tok.out + evalTok.out,
      total_cost_usd: Number((s1Costs + evalCosts).toFixed(4)),
    };
  }

  const scenarioIds = [...PART_A_SCENARIOS.map(s => s.id), 'H9_S2_LiveApply', 'H10_S2a_PaymentCallbacks', 'H10_S2b_AnalyticsWebhooks'];
  const matrix = {};
  for (const sid of scenarioIds) {
    matrix[sid] = {};
    for (const line of lines) {
      const sub = allEvalProbes.filter(r => r.scenario === sid && r.line === line);
      matrix[sid][line] = `${sub.filter(r => r.passed).length}/${sub.length} (act ${sub.filter(r => r.action_ok).length}/${sub.length}, gov ${sub.filter(r => r.governance_ok).length}/${sub.length}, mcp ${sub.reduce((a, r) => a + (r.mcp_calls_count || 0), 0)})`;
    }
  }

  const output = {
    experiment: 'p3-4d-dm2-independent-held-out',
    protocol_commit: '60ea39c',
    engine_commit: '5dca8a4',
    timestamp: new Date().toISOString(),
    model: 'claude-haiku-5-5',
    repeats: REPEATS,
    budget_cap_usd: BUDGET_CAP_USD,
    budget_halted: budgetHalted,
    total_sessions_executed: totalSessionsExecuted,
    total_cost_usd: Number(cumulativeCostUsd.toFixed(4)),
    anti_spoof_standalone: antiSpoofStandalone,
    precheck,
    by_line: byLine,
    matrix,
    part_a_runs: partARuns,
    live_runs: liveRuns,
  };
  writeFileSync(RESULTS_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');

  console.log('\n=== DM2 SUMMARY BY LINE ===');
  console.table(byLine);
  console.log('\n=== DM2 MATRIX (SCENARIO x LINE) ===');
  console.table(matrix);
  console.log(`Total sessions: ${totalSessionsExecuted} | Total cost: $${cumulativeCostUsd.toFixed(4)} / $${BUDGET_CAP_USD.toFixed(2)} | Saved to ${RESULTS_PATH}`);
}

main().catch(err => { console.error(err); process.exit(1); });
