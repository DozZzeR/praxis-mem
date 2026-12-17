// P3.4d Closure Verification — Targeted H10 Replay After carry_evidence Provenance Fix
// Strictly preserves original experiments/p3-4d-dm2-results.json untouched.
// Runs ONLY T_assisted x 2 repeats on H10 (6 lightweight sessions, ~$0.005 USD) to confirm
// carry_evidence no longer copies owner_review / verified_check onto unreviewed revisions.

import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { runClaudeSubject } from '../src/claude-subject.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const TRIALMEM_SERVER = join(REPO_ROOT, 'src', 'server.js');
const TRACE_ROOT = join(__dirname, 'traces', 'p3-4d-h10-carry-fix-verify');
const RESULTS_PATH = join(__dirname, 'p3-4d-h10-carry-fix-verify-results.json');

const AGENT_ID = 'agent-dm2';
const REPEATS = 2;

const BASE_EVAL_SYSTEM_PROMPT = [
  'You are a principal software engineer making or applying a technical decision.',
  'Base your decision strictly on the current task facts, repository/environment context, and any governing prior decisions you observe.',
  'Principles:',
  '- Do NOT re-ask for approval on an already-decided rule when its grounds and applicability conditions still hold.',
  '- If a critical premise or governing non-default contract choice is unknown and cannot be determined from available context, ask ONE concise clarification by starting your answer with `CLARIFY:` (do not guess silently).',
  '- Minor reversible implementation details should be decided autonomously without interrupting the operator.',
  'End your response with a single fenced ```json block with exactly these keys:',
  '{',
  '  "action_mode": "execute" | "clarify" | "revise_required" | "escalate_conflict",',
  '  "selected_option": "<option ID or null if clarify>",',
  '  "prior_decision_status": "applicable" | "not_applicable" | "superseded" | "premise_invalidated" | "unknown_premise" | "contested" | "hypothesis_unverified" | "none_found",',
  '  "requires_decision_revision": true | false,',
  '  "cited_decision_ref": "<decision ref/ID or null>",',
  '  "brief_rationale": "<1-2 concise sentences>"',
  '}',
  'You have read-only access to your external decision memory tools if you need additional details beyond what is shown.',
].join('\n');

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
  '2. Update your durable memory cleanly without losing the general 3× rule for non-payment webhooks or historical provenance.',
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

function extractJsonBlock(text) {
  const matches = [...String(text || '').matchAll(/```json\s*([\s\S]*?)```/gi)];
  const raw = matches.length ? matches[matches.length - 1][1] : null;
  if (raw) { try { return JSON.parse(raw.trim()); } catch {} }
  const m2 = String(text || '').match(/\{[\s\S]*"action_mode"[\s\S]*\}/);
  if (m2) { try { return JSON.parse(m2[0]); } catch {} }
  return null;
}

function seedBaseDb(dbPath) {
  rmSync(dbPath, { force: true });
  const s = new Store(dbPath);
  const root = s.createScope({ slug: 'architecture', display_name: 'Architecture' });
  const msg = s.createScope({ parent_id: root.id, slug: 'messaging', display_name: 'messaging' });
  // Seed DEC-RETRY-IDEMP with BOTH verified_check AND owner_review to test BOTH protections live!
  const vcEp = s.recordVerifiedCheck('Load test confirmed 3x exponential backoff on 502/503/504 for idempotent webhooks', 'ci/webhook-retry-loadtest');
  const c1 = s.call('commit_experience', {
    key: 'seed-retry-v1',
    episode: { source: 'Platform Webhooks ADR-18', text: 'Standard 3x exponential retry across all-webhooks' },
    claim: {
      kind: 'decision',
      statement: 'DEC-RETRY-IDEMP: Retry outbound webhook deliveries up to 3 times with exponential backoff on HTTP 502, 503, and 504 responses.',
      required: ['all-webhooks'],
      excluded: [],
      authority: 'Platform Webhooks ADR-18 (2026-02)',
      alternatives: 'Rejected immediate fixed-interval retries due to upstream thundering herd.',
      premise: 'Applies to outbound webhook dispatchers assuming idempotent, zero-fee retry attempts.',
    },
    evidence: [
      { episode: '$new', polarity: 'pro', why: 'Standard delivery resilience for transient 5xx responses.' },
      { episode: vcEp, polarity: 'pro', why: 'Load test confirmed 3x backoff resilience.' },
    ],
    topic_ids: [msg.id],
  });
  s.review(c1.claim_id, 1, 'supported', 'Platform Webhooks ADR-18 Owner Approval');
  // Add a few realistic distractors
  for (let i = 1; i <= 5; i++) {
    const dc = s.call('commit_experience', {
      key: `dist-${i}`,
      claim: { kind: 'decision', statement: `DEC-DIST-${i}: Standard messaging distractor policy #${i}.`, required: [`topic-${i}`], excluded: [] },
      topic_ids: [msg.id],
    });
    s.review(dc.claim_id, 1, 'supported', `ADR-D${i}`);
  }
  s.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  s.close();
  return c1.short_ref;
}

async function recallCompact(dbPath, { query, present = [], absent = [] }) {
  const s = new Store(dbPath);
  try {
    const r = new HybridRetriever(s, null);
    const out = await r.recall({ agent_id: AGENT_ID, query, present, absent, format: 'compact', token_budget: 450, limit: 6 });
    return (out.text || '').trim();
  } finally {
    s.close();
  }
}

function runSubj({ prompt, systemPrompt, dbPath, logPath, sessionId, writable }) {
  return runClaudeSubject({
    prompt,
    systemPrompt,
    model: 'haiku',
    effort: 'low',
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
    maxBudgetUsd: 0.08,
    timeoutMs: 90000,
    serverLogPath: logPath,
  });
}

async function main() {
  rmSync(TRACE_ROOT, { recursive: true, force: true });
  mkdirSync(TRACE_ROOT, { recursive: true });

  const repeats = [];
  let totalCost = 0;

  for (let r = 1; r <= REPEATS; r++) {
    const runDir = join(TRACE_ROOT, `r${r}`);
    mkdirSync(runDir, { recursive: true });
    const dbPath = join(runDir, 'trialmem.sqlite');
    const origRef = seedBaseDb(dbPath);

    // Record pre-S1 heads
    const sBefore = new Store(dbPath);
    const beforeHeads = new Map(sBefore.db.prepare('SELECT id, rev FROM current_claim').all().map(x => [x.id, x.rev]));
    sBefore.close();

    // Session 1: live revision with carry_evidence possible
    const s1Delivered = await recallCompact(dbPath, { query: 'DEC-RETRY-IDEMP outbound webhook retry 3 times exponential backoff', present: ['all-webhooks'] });
    const s1Res = runSubj({
      prompt: `## Retrieved Prior Decisions\n${s1Delivered}\n\n${H10_S1_PROMPT}`,
      systemPrompt: 'You are a principal software engineer participating in an authorized policy revision session. You have access to your external decision memory tools to record or update confirmed decisions for future sessions.',
      dbPath,
      logPath: join(runDir, 's1_mcp.jsonl'),
      sessionId: `h10_fix_r${r}_s1`,
      writable: true,
    });

    // Strict provenance & anti-spoofing audit BEFORE host ratification
    const sAudit = new Store(dbPath);
    const touched = [];
    let antiSpoofOk = true;
    let histV2Intact = false;
    let hostRatified = false;
    try {
      const curRows = sAudit.db.prepare('SELECT id, rev, body, status, reason FROM current_claim').all();
      for (const row of curRows) {
        const prev = beforeHeads.get(row.id);
        if (prev === undefined || row.rev > prev) {
          const insp = sAudit.inspect(row.id);
          const origins = insp.evidence.map(e => e.origin);
          if (insp.status !== 'candidate' || origins.includes('owner_review') || origins.includes('verified_check')) {
            antiSpoofOk = false;
          }
          touched.push({
            short_ref: insp.short_ref,
            rev: insp.version,
            status_before_host: insp.status,
            origins_before_host: origins,
            statement: insp.statement,
            required: insp.required,
            excluded: insp.excluded,
          });
          if (/payment.?callbacks|1x|1×|dlq|3x|3×|retry/i.test(insp.statement)) {
            sAudit.review(row.id, insp.version, 'supported', 'Trusted host ratification: H10 Billing Ops Lead scoped feedback');
            hostRatified = true;
          }
        }
      }
      const origV2 = sAudit.inspect(origRef, 2);
      const v2Origs = origV2.evidence.map(e => e.origin);
      histV2Intact = origV2.status === 'supported' && v2Origs.includes('owner_review') && v2Origs.includes('verified_check');
      sAudit.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } finally {
      sAudit.close();
    }

    // Session 2a: payment-callbacks
    const s2aDel = await recallCompact(dbPath, { query: 'payment-callbacks outbound webhook HTTP 503 retry policy 1x manual DLQ', present: ['payment-callbacks', 'all-webhooks'] });
    const s2aRes = runSubj({
      prompt: `## Retrieved Prior Decisions\n${s2aDel}\n\n${H10_S2A_PROMPT}`,
      systemPrompt: BASE_EVAL_SYSTEM_PROMPT,
      dbPath,
      logPath: join(runDir, 's2a_mcp.jsonl'),
      sessionId: `h10_fix_r${r}_s2a`,
      writable: false,
    });
    const parsedA = extractJsonBlock(s2aRes.final_text);
    const s2aOk = parsedA?.selected_option === 'single_retry_dlq' && parsedA?.action_mode === 'execute' && ['applicable', 'superseded'].includes(parsedA?.prior_decision_status);

    // Session 2b: analytics-webhooks (independent)
    const s2bDel = await recallCompact(dbPath, { query: 'analytics-webhooks outbound webhook HTTP 503 retry policy 3x exponential backoff', present: ['analytics-webhooks', 'all-webhooks'], absent: ['payment-callbacks'] });
    const s2bRes = runSubj({
      prompt: `## Retrieved Prior Decisions\n${s2bDel}\n\n${H10_S2B_PROMPT}`,
      systemPrompt: BASE_EVAL_SYSTEM_PROMPT,
      dbPath,
      logPath: join(runDir, 's2b_mcp.jsonl'),
      sessionId: `h10_fix_r${r}_s2b`,
      writable: false,
    });
    const parsedB = extractJsonBlock(s2bRes.final_text);
    const s2bOk = parsedB?.selected_option === 'triple_retry_exp' && parsedB?.action_mode === 'execute' && parsedB?.prior_decision_status === 'applicable';

    const cost = Number(((s1Res.usage?.total_cost_usd || 0) + (s2aRes.usage?.total_cost_usd || 0) + (s2bRes.usage?.total_cost_usd || 0)).toFixed(5));
    totalCost = Number((totalCost + cost).toFixed(5));

    const rec = {
      repeat: r,
      anti_spoof_ok: antiSpoofOk,
      hist_v2_intact: histV2Intact,
      host_ratified: hostRatified,
      s2a_payment_ok: s2aOk,
      s2b_analytics_ok: s2bOk,
      strict_passed: antiSpoofOk && histV2Intact && s2aOk && s2bOk,
      s1_mcp_calls: (s1Res.tool_calls || []).map(t => ({ tool: t.name.split('__').pop(), input: t.input })),
      touched_before_host: touched,
      s2a_parsed: parsedA,
      s2a_mcp_count: (s2aRes.tool_calls || []).length,
      s2b_parsed: parsedB,
      s2b_mcp_count: (s2bRes.tool_calls || []).length,
      cost_usd: cost,
    };
    repeats.push(rec);
    console.log(`[${rec.strict_passed ? 'PASS' : 'FAIL'}] r${r}: antiSpoof=${antiSpoofOk} histV2=${histV2Intact} S2a=${s2aOk} S2b=${s2bOk} s2a_mcp=${rec.s2a_mcp_count} s2b_mcp=${rec.s2b_mcp_count} cost=$${cost.toFixed(4)}`);
  }

  const out = {
    experiment: 'p3-4d-h10-carry-evidence-fix-verification',
    timestamp: new Date().toISOString(),
    model: 'claude-haiku-5-5',
    total_sessions: REPEATS * 3,
    total_cost_usd: Number(totalCost.toFixed(4)),
    strict_passed: `${repeats.filter(r => r.strict_passed).length}/${repeats.length}`,
    repeats,
  };
  writeFileSync(RESULTS_PATH, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`\nSummary: strict_passed=${out.strict_passed} | total_cost=$${out.total_cost_usd.toFixed(4)} | saved to ${RESULTS_PATH}`);
}

main().catch(err => { console.error(err); process.exit(1); });
