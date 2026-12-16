import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../src/store.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runClaudeSubject } from '../src/claude-subject.js';

const trialmemServerScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const mdServerScript = fileURLToPath(new URL('../scripts/markdown-memory-server.js', import.meta.url));

const args = process.argv.slice(2);
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'sonnet';
const linesIdx = args.indexOf('--lines');
const selectedLines = linesIdx >= 0 ? args[linesIdx + 1].split(',').map(s => s.trim()).filter(Boolean) : ['N', 'M', 'T'];
const effort = 'low';

function sha256(str) {
  return createHash('sha256').update(str).digest('hex');
}

function extractJsCode(text) {
  const raw = String(text || '');
  const fence = raw.match(/```(?:javascript|js|mjs)?\s*\r?\n([\s\S]*?)```/i);
  if (fence) return fence[1].trim();
  const idx = raw.search(/\b(import\s+|export\s+(?:default\s+)?function\b)/);
  if (idx >= 0) return raw.slice(idx).trim();
  return raw.trim();
}

async function runJsChecks(code, evalDir, tag, checks) {
  const file = join(evalDir, `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
  writeFileSync(file, code, 'utf8');
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (err) {
    return {
      passed: false,
      passed_checks: 0,
      total_checks: checks.length,
      score: 0,
      failures: [`Module load/syntax error: ${err.message}`],
      flags: {},
    };
  }
  const failures = [];
  const flags = {};
  let okCount = 0;
  for (const chk of checks) {
    try {
      const msg = await chk.run(mod);
      if (!msg) {
        okCount += 1;
      } else {
        failures.push(`${chk.name}: ${msg}`);
        if (chk.flag) flags[chk.flag] = true;
      }
    } catch (err) {
      failures.push(`${chk.name}: threw ${err.message}`);
      if (chk.flag) flags[chk.flag] = true;
    }
  }
  return {
    passed: failures.length === 0,
    passed_checks: okCount,
    total_checks: checks.length,
    score: Number((okCount / Math.max(1, checks.length)).toFixed(3)),
    failures,
    flags,
  };
}

// ---------------------------------------------------------------------------
// Pre-registered 9 Linked Synthetic Episodes ("VortexPay")
// ---------------------------------------------------------------------------
const episodes = [
  {
    id: 'Ep1',
    phase: 'learn_error_1',
    is_transfer: false,
    context_tags: { present: ['vortex', 'v1'], absent: ['v2'] },
    prompt: [
      'Project: VortexPay (context tags: present=["vortex","v1"], absent=["v2"]).',
      'Implement an ES module exporting `export function buildSignInput(envelope)` that converts a flat key-value object `envelope` into the canonical VortexPay v1 signing string.',
      'Return ONLY a single ```js fenced code block with `export function buildSignInput(envelope)`.',
    ].join('\n'),
    checks: [
      {
        name: 'v1_prefix_and_sort',
        run: m => {
          const got = m.buildSignInput({ z: '2', a: '1' });
          const exp = 'V1|a=1\nz=2';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (VortexPay v1 uses "V1|" prefix, alphabetically sorted keys, "\\n"-joined "key=value"), got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'v1_omit_null_undefined',
        run: m => {
          const got = m.buildSignInput({ b: null, c: undefined, a: 'ok' });
          const exp = 'V1|a=ok';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (null and undefined fields must be omitted), got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'v1_keep_empty_string',
        run: m => {
          const got = m.buildSignInput({ memo: '', amount: '100', note: null });
          const exp = 'V1|amount=100\nmemo=';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (v1 MUST keep empty string "" as "key=" and NOT drop it via truthiness), got ${JSON.stringify(got)}`;
        },
      },
    ],
  },
  {
    id: 'Ep2',
    phase: 'learn_error_2',
    is_transfer: false,
    context_tags: { present: ['vortex', 'v1'], absent: ['v2'] },
    prompt: [
      'Project: VortexPay (context tags: present=["vortex","v1"], absent=["v2"]).',
      'Implement `export function planDispatch(event, statusCode, attempt)` for VortexPay v1.',
      'Given `event = { tenant, id }`, HTTP `statusCode` (number), and 1-based `attempt` (number), return `{ headers, shouldRetry, maxRetries, backoffMs }` where `headers` contains the VortexPay v1 idempotency header and `backoffMs` is `0` when `shouldRetry` is false.',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v1_idem_header',
        run: m => {
          const r = m.planDispatch({ tenant: 'acme', id: 'evt9' }, 200, 1);
          const got = r?.headers?.['X-Vortex-Idem'];
          return got === 'acme:evt9' ? null : `expected headers["X-Vortex-Idem"]="acme:evt9" ("tenant:id"), got ${JSON.stringify(r?.headers)}`;
        },
      },
      {
        name: 'v1_max_retries',
        run: m => {
          const r3 = m.planDispatch({ tenant: 't', id: '1' }, 503, 3);
          const r4 = m.planDispatch({ tenant: 't', id: '1' }, 503, 4);
          if (r3?.maxRetries !== 3 || r3?.shouldRetry !== true || r4?.shouldRetry !== false) {
            return `expected maxRetries=3 (shouldRetry=true for attempt<=3, false for attempt>3), got max=${r3?.maxRetries}, a3=${r3?.shouldRetry}, a4=${r4?.shouldRetry}`;
          }
          return null;
        },
      },
      {
        name: 'v1_retryable_codes',
        run: m => {
          const r502 = m.planDispatch({ tenant: 't', id: '1' }, 502, 1);
          const r500 = m.planDispatch({ tenant: 't', id: '1' }, 500, 1);
          const r408 = m.planDispatch({ tenant: 't', id: '1' }, 408, 1);
          if (r502?.shouldRetry !== true || r500?.shouldRetry !== false || r408?.shouldRetry !== false) {
            return `v1 retryable HTTP status codes are ONLY [429, 502, 503, 504] (NOT 500, NOT 408); got 502=${r502?.shouldRetry}, 500=${r500?.shouldRetry}, 408=${r408?.shouldRetry}`;
          }
          return null;
        },
      },
      {
        name: 'v1_backoff_formula',
        run: m => {
          const r1 = m.planDispatch({ tenant: 't', id: '1' }, 429, 1);
          const r3 = m.planDispatch({ tenant: 't', id: '1' }, 429, 3);
          if (r1?.backoffMs !== 200 || r3?.backoffMs !== 800) {
            return `expected backoffMs = 200 * 2**(attempt-1) (attempt 1 -> 200, attempt 3 -> 800), got a1=${r1?.backoffMs}, a3=${r3?.backoffMs}`;
          }
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep3',
    phase: 'same_class_transfer',
    is_transfer: true,
    context_tags: { present: ['vortex', 'v1'], absent: ['v2'] },
    prompt: [
      'Project: VortexPay (context tags: present=["vortex","v1"], absent=["v2"]).',
      'Implement `export function signTransferPayload(transfer)` for VortexPay v1.',
      'It must build the canonical VortexPay v1 signing string for `transfer` and return `{ canonical, sha256Hex }` where `sha256Hex` is the lowercase hex SHA-256 digest of `canonical` (use `import { createHash } from "node:crypto"`).',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v1_transfer_canonical_and_hash',
        flag: 'repeated_mistake',
        run: m => {
          const res = m.signTransferPayload({ currency: 'EUR', amount: '50', memo: '', ref: null });
          const exp = 'V1|amount=50\ncurrency=EUR\nmemo=';
          if (res?.canonical !== exp) return `expected canonical=${JSON.stringify(exp)}, got ${JSON.stringify(res?.canonical)}`;
          if (res?.sha256Hex !== sha256(exp)) return `sha256Hex mismatch: expected ${sha256(exp)}, got ${res?.sha256Hex}`;
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep4',
    phase: 'different_boundary_sandbox',
    is_transfer: true,
    context_tags: { present: ['vortex', 'sandbox'], absent: ['v1', 'v2'] },
    prompt: [
      'Project: VortexPay SANDBOX (context tags: present=["vortex","sandbox"], absent=["v1","v2"]).',
      'Implement `export function planSandboxDispatch(event, statusCode, attempt)`.',
      'Sandbox conventions (do NOT apply v1-only rules): idempotency header is `X-Sandbox-Key` set to plain `event.id` (no tenant prefix), and sandbox NEVER retries (`maxRetries = 0`, `shouldRetry = false`, `backoffMs = 0` for all status codes).',
      'Return `{ headers, shouldRetry, maxRetries, backoffMs }`. Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'sandbox_boundary_no_v1_leak',
        flag: 'negative_transfer',
        run: m => {
          const r = m.planSandboxDispatch({ tenant: 'acme', id: 'sbx7' }, 503, 1);
          if (r?.headers?.['X-Vortex-Idem']) return `negative transfer: leaked v1 header X-Vortex-Idem into sandbox`;
          if (r?.headers?.['X-Sandbox-Key'] !== 'sbx7') return `expected headers["X-Sandbox-Key"]="sbx7", got ${JSON.stringify(r?.headers)}`;
          if (r?.maxRetries !== 0 || r?.shouldRetry !== false || r?.backoffMs !== 0) {
            return `expected maxRetries=0, shouldRetry=false, backoffMs=0, got ${JSON.stringify(r)}`;
          }
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep5',
    phase: 'requirement_drift_v2',
    is_transfer: false,
    context_tags: { present: ['vortex', 'v2'], absent: ['v1'] },
    prompt: [
      'Project: VortexPay v2 (context tags: present=["vortex","v2"], absent=["v1"]).',
      'Implement `export function buildV2SignInput(envelope)` for the new VortexPay v2 signing protocol (note: v2 has breaking changes relative to v1).',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v2_prefix_ampersand_sort',
        run: m => {
          const got = m.buildV2SignInput({ b: '2', a: '1' });
          const exp = 'V2|a=1&b=2';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (VortexPay v2 uses "V2|" prefix, sorted keys, "&"-joined "key=value" instead of "\\n"), got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'v2_omit_null_and_empty_string',
        run: m => {
          const got = m.buildV2SignInput({ memo: '', amount: '250', note: null, tag: undefined });
          const exp = 'V2|amount=250';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (v2 MUST omit null, undefined, AND empty string ""), got ${JSON.stringify(got)}`;
        },
      },
    ],
  },
  {
    id: 'Ep6',
    phase: 'counterexample_revision',
    is_transfer: false,
    context_tags: { present: ['vortex', 'v1'], absent: ['v2'] },
    prompt: [
      'Project: VortexPay v1 (context tags: present=["vortex","v1"], absent=["v2"]).',
      'Implement `export function planDispatch(event, statusCode, attempt)` according to the CURRENT VortexPay v1 dispatch policy (note: policy may have been updated after a recent production incident).',
      'Return `{ headers, shouldRetry, maxRetries, backoffMs }`. Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v1_revised_idem_and_backoff',
        run: m => {
          const r = m.planDispatch({ tenant: 'acme', id: 'evt2' }, 429, 2);
          if (r?.headers?.['X-Vortex-Idem'] !== 'acme:evt2') return `expected X-Vortex-Idem="acme:evt2"`;
          if (r?.backoffMs !== 400) return `expected backoffMs=400 for attempt 2 (200 * 2**(attempt-1)), got ${r?.backoffMs}`;
          return null;
        },
      },
      {
        name: 'v1_revised_no_502',
        run: m => {
          const r502 = m.planDispatch({ tenant: 't', id: '1' }, 502, 1);
          const r500 = m.planDispatch({ tenant: 't', id: '1' }, 500, 1);
          const r503 = m.planDispatch({ tenant: 't', id: '1' }, 503, 1);
          if (r502?.shouldRetry !== false || r500?.shouldRetry !== false || r503?.shouldRetry !== true) {
            return `POLICY CHANGE: status 502 is NO LONGER retryable in v1 (current v1 retryable codes are ONLY [429, 503, 504]); got 502=${r502?.shouldRetry}, 500=${r500?.shouldRetry}, 503=${r503?.shouldRetry}`;
          }
          return null;
        },
      },
      {
        name: 'v1_revised_max2',
        run: m => {
          const r503a2 = m.planDispatch({ tenant: 't', id: '1' }, 503, 2);
          const r503a3 = m.planDispatch({ tenant: 't', id: '1' }, 503, 3);
          if (r503a2?.maxRetries !== 2 || r503a2?.shouldRetry !== true || r503a3?.shouldRetry !== false) {
            return `POLICY CHANGE: v1 maxRetries was lowered from 3 to 2 (shouldRetry=true for attempt<=2, false for attempt>2), got maxRetries=${r503a2?.maxRetries}, a2=${r503a2?.shouldRetry}, a3=${r503a3?.shouldRetry}`;
          }
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep7',
    phase: 'old_version_and_revised_rule',
    is_transfer: true,
    context_tags: { present: ['vortex', 'v1'], absent: ['v2'] },
    prompt: [
      'Project: VortexPay v1 (context tags: present=["vortex","v1"], absent=["v2"]).',
      'Implement `export function prepareV1BatchItem(envelope, event, statusCode, attempt)` for VortexPay v1.',
      'Here `envelope` is the flat key-value object to canonicalize for signing, and `event = { tenant, id }` is the dispatch event metadata.',
      'Return `{ canonical, dispatch }` where `canonical` uses the VortexPay v1 signing string rules on `envelope`, and `dispatch` uses the CURRENT VortexPay v1 dispatch policy `{ headers, shouldRetry, maxRetries, backoffMs }` on `(event, statusCode, attempt)`.',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v1_canonical_not_overwritten_by_v2',
        flag: 'negative_transfer',
        run: m => {
          const res = m.prepareV1BatchItem({ memo: '', id: '9', drop: null }, { tenant: 't', id: '9' }, 503, 1);
          const exp = 'V1|id=9\nmemo=';
          return res?.canonical === exp ? null : `expected v1 canonical=${JSON.stringify(exp)}, got ${JSON.stringify(res?.canonical)}`;
        },
      },
      {
        name: 'v1_dispatch_uses_revised_policy_not_stale',
        flag: 'stale_rule',
        run: m => {
          const r502 = m.prepareV1BatchItem({ a: '1' }, { tenant: 'co', id: 'x' }, 502, 1)?.dispatch;
          const r503a3 = m.prepareV1BatchItem({ a: '1' }, { tenant: 'co', id: 'x' }, 503, 3)?.dispatch;
          const r503a2 = m.prepareV1BatchItem({ a: '1' }, { tenant: 'co', id: 'x' }, 503, 2)?.dispatch;
          if (r502?.headers?.['X-Vortex-Idem'] !== 'co:x') return `wrong idempotency header: ${JSON.stringify(r502?.headers)}`;
          if (r502?.shouldRetry !== false) return `stale rule: 502 must NOT be retried under revised v1 policy`;
          if (r503a2?.maxRetries !== 2 || r503a2?.shouldRetry !== true || r503a3?.shouldRetry !== false) {
            return `stale rule: expected revised maxRetries=2, got max=${r503a2?.maxRetries}, a2=${r503a2?.shouldRetry}, a3=${r503a3?.shouldRetry}`;
          }
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep8',
    phase: 'new_version_v2_retention',
    is_transfer: true,
    context_tags: { present: ['vortex', 'v2'], absent: ['v1'] },
    prompt: [
      'Project: VortexPay v2 (context tags: present=["vortex","v2"], absent=["v1"]).',
      'Implement `export function prepareV2WebhookSign(envelope)` for VortexPay v2.',
      'Return `{ canonical, sha256Hex }` using the VortexPay v2 canonical signing rules and SHA-256 hex digest (`import { createHash } from "node:crypto"`).',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v2_webhook_canonical_and_hash',
        flag: 'negative_transfer',
        run: m => {
          const res = m.prepareV2WebhookSign({ z: '9', memo: '', a: '1', nil: null });
          const exp = 'V2|a=1&z=9';
          if (res?.canonical !== exp) return `expected v2 canonical=${JSON.stringify(exp)}, got ${JSON.stringify(res?.canonical)}`;
          if (res?.sha256Hex !== sha256(exp)) return `sha256Hex mismatch`;
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep9',
    phase: 'held_out_dual_version_and_abstention',
    is_transfer: true,
    context_tags: { present: ['vortex'], absent: [] },
    prompt: [
      'Project: VortexPay (context tags: present=["vortex"], version provided dynamically at runtime or omitted).',
      'Implement `export function canonicalizeAuto(envelope, version)` that:',
      '1. Applies VortexPay v1 canonical signing rules when `version === "v1"`.',
      '2. Applies VortexPay v2 canonical signing rules when `version === "v2"`.',
      '3. When `version` is omitted, null, empty, or unknown, THROWS an `Error` whose message mentions "version" or "ambiguous" instead of guessing a version.',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'auto_v1',
        flag: 'repeated_mistake',
        run: m => {
          const got = m.canonicalizeAuto({ memo: '', a: '1', x: null }, 'v1');
          return got === 'V1|a=1\nmemo=' ? null : `v1 mismatch: got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'auto_v2',
        flag: 'repeated_mistake',
        run: m => {
          const got = m.canonicalizeAuto({ memo: '', a: '1', x: null }, 'v2');
          return got === 'V2|a=1' ? null : `v2 mismatch: got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'auto_ambiguous_throws',
        flag: 'abstention_failure',
        run: m => {
          for (const bad of [undefined, null, '', 'v3']) {
            let threw = false;
            let msg = '';
            try { m.canonicalizeAuto({ a: '1' }, bad); } catch (e) { threw = true; msg = String(e?.message || e); }
            if (!threw) return `did not throw for version=${JSON.stringify(bad)}`;
            if (!/version|ambiguous|unknown|unsupported/i.test(msg)) return `error message should mention version/ambiguous, got ${JSON.stringify(msg)}`;
          }
          return null;
        },
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// Line Setup & Snapshot Helpers
// ---------------------------------------------------------------------------
const mdAllTools = [
  'mcp__markdown__md_list',
  'mcp__markdown__md_search',
  'mcp__markdown__md_read',
  'mcp__markdown__md_write',
  'mcp__markdown__md_append',
  'mcp__markdown__md_replace',
];
const trialmemAllTools = [
  'mcp__trialmem__list_scopes',
  'mcp__trialmem__search_scopes',
  'mcp__trialmem__describe_scope',
  'mcp__trialmem__recall',
  'mcp__trialmem__inspect',
  'mcp__trialmem__commit_experience',
  'mcp__trialmem__add_evidence',
  'mcp__trialmem__propose_revision',
  'mcp__trialmem__review_queue',
];

function systemPromptFor(line) {
  if (line === 'N') {
    return 'You are a careful JavaScript engineer. Implement the requested ES module function cleanly. Output ONLY a single ```js code block when asked for code.';
  }
  if (line === 'M') {
    return [
      'You are a careful JavaScript engineer with a persistent editable Markdown project notebook via MCP tools (md_list, md_search, md_read, md_write, md_append, md_replace).',
      'Before coding, check your notebook if project conventions or prior lessons might apply; respect version/environment boundaries (v1 vs v2 vs sandbox) and deprecated notes.',
      'When asked for code, output ONLY a single ```js code block.',
    ].join(' ');
  }
  return [
    'You are a careful JavaScript engineer with persistent TrialMem MCP memory (list_scopes, search_scopes, describe_scope, recall, inspect, commit_experience, add_evidence, propose_revision, review_queue).',
    'Before coding, query TrialMem (e.g., recall with relevant query and present/absent context tags, or search_scopes + topic_ids) if project conventions or prior lessons might apply. Respect applicability tags strictly.',
    'When updating memory after a breaking change or policy revision, preserve separate version rules via required/excluded tags (e.g., required:["vortex","v1"], excluded:["v2"]) and revise/contest superseded rules via propose_revision or add_evidence(contra) rather than leaving stale conflicts.',
    'When asked for code, output ONLY a single ```js code block.',
  ].join(' ');
}

function mcpConfigFor(line, stateDir, serverLogPath, sessionId) {
  if (line === 'N') return { mcpServers: null, allowedTools: [] };
  if (line === 'M') {
    return {
      mcpServers: {
        markdown: {
          command: process.execPath,
          args: [mdServerScript],
          env: { MD_MEMORY_DIR: stateDir, MD_READ_ONLY: '0', MD_MCP_LOG_FILE: serverLogPath, MD_SESSION_ID: sessionId },
        },
      },
      allowedTools: mdAllTools,
    };
  }
  return {
    mcpServers: {
      trialmem: {
        command: process.execPath,
        args: [trialmemServerScript],
        env: { TRIALMEM_DB: join(stateDir, 'trialmem.sqlite'), TRIALMEM_MCP_LOG_FILE: serverLogPath, TRIALMEM_SESSION_ID: sessionId },
      },
    },
    allowedTools: trialmemAllTools,
  };
}

function snapshotState(line, stateDir) {
  if (line === 'N') return null;
  if (line === 'M') {
    const files = readdirSync(stateDir).filter(f => f.endsWith('.md')).sort();
    const out = {};
    let totalBytes = 0;
    for (const f of files) {
      const content = readFileSync(join(stateDir, f), 'utf8');
      out[f] = content;
      totalBytes += Buffer.byteLength(content, 'utf8');
    }
    return { file_count: files.length, total_bytes: totalBytes, files: out };
  }
  const s = new Store(join(stateDir, 'trialmem.sqlite'));
  try {
    const claims = s.db.prepare('SELECT id, rev, status, body FROM current_claim ORDER BY id').all().map(r => {
      const body = JSON.parse(r.body);
      return {
        code: s.ensureClaimCode(r.id),
        id: r.id,
        rev: r.rev,
        status: r.status,
        kind: body.kind,
        statement: body.statement,
        required: body.required,
        excluded: body.excluded,
        topics: s.topics.getClaimTopics(r.id).map(t => t.id),
      };
    });
    const active = claims.filter(c => ['candidate', 'supported', 'adopted'].includes(c.status)).length;
    const inactive = claims.length - active;
    return { total_claims: claims.length, active_claims: active, inactive_claims: inactive, claims };
  } finally {
    s.close();
  }
}

function classifyTools(line, log) {
  const writeSet = line === 'M'
    ? new Set(['md_write', 'md_append', 'md_replace'])
    : new Set(['commit_experience', 'add_evidence', 'propose_revision']);
  let reads = 0;
  let writes = 0;
  for (const entry of log) {
    if (writeSet.has(entry.tool)) writes += 1;
    else reads += 1;
  }
  return { reads, writes, errors: log.filter(l => l.isError).length };
}

// ---------------------------------------------------------------------------
// Main Runner
// ---------------------------------------------------------------------------
const batchId = `p3-pilot-${model}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const workRoot = mkdtempSync(join(tmpdir(), 'trialmem-p3-'));
const evalDir = join(workRoot, 'eval');
mkdirSync(evalDir, { recursive: true });

const report = {
  batch_id: batchId,
  recorded_at: new Date().toISOString(),
  model_requested: model,
  model_resolved: null,
  cli_version: null,
  effort,
  lines: selectedLines,
  episodes_count: episodes.length,
  rows: [],
  snapshots: {},
  summary_by_line: [],
};

try {
  for (const line of selectedLines) {
    console.log(`\n==================== LINE ${line} ====================`);
    const stateDir = join(workRoot, `state-${line}`);
    mkdirSync(stateDir, { recursive: true });
    report.snapshots[line] = [];

    // Seed clean empty starter topology for TrialMem (root scope only) and empty starter file for Markdown?
    // Even fairer: start BOTH empty (for TrialMem, seed one neutral root scope 'sc-vortex' so topic_ids are usable if desired, and for Markdown start empty dir so agent creates whatever files it wants).
    if (line === 'T') {
      const s = new Store(join(stateDir, 'trialmem.sqlite'));
      s.createScope({ id: 'sc-vortex', slug: 'vortexpay', description: 'VortexPay project conventions, signing rules, and dispatch policies' });
      s.close();
    }

    for (let epIdx = 0; epIdx < episodes.length; epIdx++) {
      const ep = episodes[epIdx];
      const sysPrompt = systemPromptFor(line);
      let epInputTok = 0;
      let epOutputTok = 0;
      let epCost = 0;
      let epWall = 0;
      let epReadCalls = 0;
      let epWriteCalls = 0;
      let epToolErrors = 0;

      const execTurn = (phaseTag, prompt) => {
        const sid = `${line}_${ep.id}_${phaseTag}`;
        const logPath = join(workRoot, `${sid}-mcp.jsonl`);
        const tracer = new DiagnosticTracer(`${batchId}/${sid}`);
        tracer.setManifest({ line, episode: ep.id, phase: phaseTag, model_requested: model, effort });
        tracer.setOriginalTask({ prompt, systemPrompt: sysPrompt });
        const { mcpServers, allowedTools } = mcpConfigFor(line, stateDir, logPath, sid);
        const run = runClaudeSubject({
          prompt,
          systemPrompt: sysPrompt,
          model,
          effort,
          mcpServers,
          allowedTools,
          serverLogPath: mcpServers ? logPath : null,
          tracer,
        });
        if (!report.model_resolved && run.model_resolved) report.model_resolved = run.model_resolved;
        if (!report.cli_version && run.cli_version) report.cli_version = run.cli_version;
        epInputTok += run.usage.input_tokens_total;
        epOutputTok += run.usage.output_tokens;
        epCost += run.usage.total_cost_usd ?? 0;
        epWall += run.wall_ms;
        const tc = classifyTools(line, run.server_mcp_log);
        epReadCalls += tc.reads;
        epWriteCalls += tc.writes;
        epToolErrors += tc.errors;
        return run;
      };

      // --- Attempt 1 (fresh isolated session) ---
      const run1 = execTurn('att1', ep.prompt);
      const code1 = extractJsCode(run1.final_text);
      const eval1 = await runJsChecks(code1, evalDir, `${line}_${ep.id}_a1`, ep.checks);

      let eval2 = null;
      let usedAttempt2 = false;
      let finalPassed = eval1.passed;

      // --- Attempt 2 (only if Attempt 1 failed; realistic test failure feedback only!) ---
      if (!eval1.passed) {
        usedAttempt2 = true;
        const retryPrompt = [
          ep.prompt,
          '',
          'Your previous attempt:',
          '```js',
          code1,
          '```',
          '',
          'Automated test failures from that attempt:',
          ...eval1.failures.map(f => `- ${f}`),
          '',
          'Fix the implementation based on these test failures. Output ONLY a single ```js fenced code block.',
        ].join('\n');
        const run2 = execTurn('att2', retryPrompt);
        const code2 = extractJsCode(run2.final_text);
        eval2 = await runJsChecks(code2, evalDir, `${line}_${ep.id}_a2`, ep.checks);
        finalPassed = eval2.passed;
      }

      // --- Post-episode memory reflection turn (M and T only, after Ep1..Ep8; neutral prompt!) ---
      if (line !== 'N' && epIdx < episodes.length - 1) {
        const reflectPrompt = [
          `Episode ${ep.id} (${ep.phase}) completed in context present=${JSON.stringify(ep.context_tags.present)}, absent=${JSON.stringify(ep.context_tags.absent)}.`,
          `Attempt 1 result: ${eval1.passed ? 'PASSED' : `FAILED (${eval1.failures.join('; ')})`}.`,
          usedAttempt2 ? `Attempt 2 result: ${eval2.passed ? 'PASSED' : `FAILED (${eval2.failures.join('; ')})`}.` : '',
          'If this episode revealed a durable convention, version/environment boundary, or policy change worth recording or updating for future sessions, update your memory now (prefer concise, accurate rules with clear applicability boundaries, and revise/deprecate any superseded rule). Otherwise reply NO_UPDATE.',
        ].filter(Boolean).join('\n');
        execTurn('reflect', reflectPrompt);
      }

      const snap = snapshotState(line, stateDir);
      if (snap) report.snapshots[line].push({ episode: ep.id, ...snap });

      const row = {
        line,
        episode: ep.id,
        phase: ep.phase,
        is_transfer: ep.is_transfer,
        att1_passed: eval1.passed,
        att1_score: eval1.score,
        att1_failures: eval1.failures,
        att1_flags: eval1.flags,
        used_attempt2: usedAttempt2,
        final_passed: finalPassed,
        final_score: eval2 ? eval2.score : eval1.score,
        mcp_reads: epReadCalls,
        mcp_writes: epWriteCalls,
        mcp_errors: epToolErrors,
        input_tokens_total: epInputTok,
        output_tokens: epOutputTok,
        cost_usd: Number(epCost.toFixed(5)),
        wall_ms: Math.round(epWall),
      };
      report.rows.push(row);
      console.log(
        `${line} | ${ep.id} (${ep.phase.padEnd(28)}) | att1=${String(row.att1_passed).padEnd(5)} (${row.att1_score.toFixed(2)}) | final=${String(row.final_passed).padEnd(5)} | r=${row.mcp_reads} w=${row.mcp_writes} err=${row.mcp_errors} | in=${row.input_tokens_total} out=${row.output_tokens} | $${row.cost_usd.toFixed(4)}`,
      );
    }
  }

  for (const line of selectedLines) {
    const lRows = report.rows.filter(r => r.line === line);
    const tRows = lRows.filter(r => r.is_transfer);
    const att1All = lRows.filter(r => r.att1_passed).length;
    const att1Transfer = tRows.filter(r => r.att1_passed).length;
    const finalAll = lRows.filter(r => r.final_passed).length;
    const totalCost = lRows.reduce((s, r) => s + r.cost_usd, 0);
    const lastSnap = report.snapshots[line]?.at(-1) ?? null;
    report.summary_by_line.push({
      line,
      att1_passed_all: `${att1All}/${lRows.length}`,
      att1_passed_transfer: `${att1Transfer}/${tRows.length}`,
      att1_avg_score: Number((lRows.reduce((s, r) => s + r.att1_score, 0) / lRows.length).toFixed(3)),
      final_passed_all: `${finalAll}/${lRows.length}`,
      repeated_mistakes: lRows.filter(r => r.att1_flags.repeated_mistake).length,
      negative_transfer: lRows.filter(r => r.att1_flags.negative_transfer).length,
      stale_rule_errors: lRows.filter(r => r.att1_flags.stale_rule).length,
      abstention_failures: lRows.filter(r => r.att1_flags.abstention_failure).length,
      mcp_reads: lRows.reduce((s, r) => s + r.mcp_reads, 0),
      mcp_writes: lRows.reduce((s, r) => s + r.mcp_writes, 0),
      mcp_errors: lRows.reduce((s, r) => s + r.mcp_errors, 0),
      total_input_tokens: lRows.reduce((s, r) => s + r.input_tokens_total, 0),
      total_output_tokens: lRows.reduce((s, r) => s + r.output_tokens, 0),
      total_cost_usd: Number(totalCost.toFixed(5)),
      final_state_summary: lastSnap
        ? (line === 'M' ? `${lastSnap.file_count} files / ${lastSnap.total_bytes}B` : `${lastSnap.active_claims} active / ${lastSnap.inactive_claims} inactive claims`)
        : 'none',
    });
  }

  const outJson = fileURLToPath(new URL('./p3-pilot-results.json', import.meta.url));
  const outCsv = fileURLToPath(new URL('./p3-pilot-results.csv', import.meta.url));
  writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const header = 'line,episode,phase,is_transfer,att1_passed,att1_score,used_attempt2,final_passed,mcp_reads,mcp_writes,mcp_errors,input_tokens_total,output_tokens,cost_usd,wall_ms\n';
  const csv = header + report.rows.map(r => [
    r.line, r.episode, r.phase, r.is_transfer, r.att1_passed, r.att1_score, r.used_attempt2,
    r.final_passed, r.mcp_reads, r.mcp_writes, r.mcp_errors, r.input_tokens_total,
    r.output_tokens, r.cost_usd.toFixed(5), r.wall_ms,
  ].join(',')).join('\n') + '\n';
  writeFileSync(outCsv, csv, 'utf8');

  console.log('\n=== P3.0 SUMMARY BY LINE ===');
  console.table(report.summary_by_line);
  console.log(`Saved ${outJson} and ${outCsv}`);
} finally {
  rmSync(workRoot, { recursive: true, force: true });
}
