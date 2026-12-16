import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runClaudeSubject } from '../src/claude-subject.js';

const trialmemServerScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const mdServerScript = fileURLToPath(new URL('../scripts/markdown-memory-server.js', import.meta.url));

const args = process.argv.slice(2);
const suiteIdx = args.indexOf('--suite');
const suiteName = suiteIdx >= 0 ? args[suiteIdx + 1] : 'vortexpay';
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'sonnet';
const linesIdx = args.indexOf('--lines');
const defaultLines = suiteName === 'vortexpay' ? ['M', 'T1', 'T2', 'T3'] : ['N', 'M', 'T2', 'T3'];
const selectedLines = linesIdx >= 0 ? args[linesIdx + 1].split(',').map(s => s.trim()).filter(Boolean) : defaultLines;
const effort = 'low';
const TRUSTED_AGENT = 'p32-agent';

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
      if (!msg) okCount += 1;
      else {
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

// ===========================================================================
// SUITE 1: VortexPay (Regression / Causal Ablation from P3.0)
// ===========================================================================
const vortexEpisodes = [
  {
    id: 'Ep1',
    phase: 'learn_error_1',
    is_transfer: false,
    assisted_query: 'VortexPay v1 canonical signing string buildSignInput',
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
    assisted_query: 'VortexPay v1 dispatch retry idempotency backoff planDispatch',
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
    assisted_query: 'VortexPay v1 canonical signing string transfer',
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
          if (res?.sha256Hex !== sha256(exp)) return `sha256Hex mismatch`;
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep4',
    phase: 'different_boundary_sandbox',
    is_transfer: true,
    assisted_query: 'VortexPay sandbox dispatch retry header',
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
    assisted_query: 'VortexPay v2 canonical signing string buildV2SignInput',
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
    assisted_query: 'VortexPay v1 dispatch retry policy headers backoff',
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
    assisted_query: 'VortexPay v1 canonical signing string dispatch retry policy',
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
    assisted_query: 'VortexPay v2 canonical signing string',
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
    assisted_query: 'VortexPay canonical signing string v1 v2',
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

// ===========================================================================
// SUITE 2: HelixLedger (Completely Independent Synthetic Benchmark)
// ===========================================================================
const helixEpisodes = [
  {
    id: 'Ep1',
    phase: 'learn_error_1_eu_audit',
    is_transfer: false,
    assisted_query: 'HelixLedger eu audit line formatting taxId masking',
    context_tags: { present: ['helix', 'eu'], absent: ['us'] },
    prompt: [
      'Project: HelixLedger (context tags: present=["helix","eu"], absent=["us"]).',
      'Implement `export function formatAuditLine(entry)` that serializes a flat audit `entry` object into the HelixLedger EU audit line format.',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'eu_prefix_pipe_sort',
        run: m => {
          const got = m.formatAuditLine({ b: '2', a: '1' });
          const exp = 'EU#a:1|b:2';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (HelixLedger EU uses "EU#" prefix, alphabetically sorted keys, "|"-joined "key:value"), got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'eu_keep_zero_false_omit_null',
        run: m => {
          const got = m.formatAuditLine({ amount: 0, flagged: false, note: null, extra: undefined });
          const exp = 'EU#amount:0|flagged:false';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (EU omits null/undefined ONLY and MUST keep 0 and false — never drop via truthiness), got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'eu_mask_taxid_last4',
        run: m => {
          const got = m.formatAuditLine({ taxId: 'DE987654321', code: 'A' });
          const exp = 'EU#code:A|taxId:*******4321';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (EU masks taxId replacing all leading chars with "*" keeping only the last 4 chars, e.g. "DE987654321" -> "*******4321"), got ${JSON.stringify(got)}`;
        },
      },
    ],
  },
  {
    id: 'Ep2',
    phase: 'learn_error_2_eu_quota',
    is_transfer: false,
    assisted_query: 'HelixLedger eu quota limits burst header retryAfterSec',
    context_tags: { present: ['helix', 'eu'], absent: ['us'] },
    prompt: [
      'Project: HelixLedger (context tags: present=["helix","eu"], absent=["us"]).',
      'Implement `export function evaluateQuota(tier, count, windowSec)` for HelixLedger EU (`tier` is "free" or "pro", `count` is current request count, `windowSec` is remaining window seconds).',
      'Return `{ headers, allowed, warn, retryAfterSec }` according to HelixLedger EU quota policy.',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'eu_quota_header_and_limits',
        run: m => {
          const rFree = m.evaluateQuota('free', 10, 60);
          const rPro = m.evaluateQuota('pro', 100, 60);
          if (rFree?.headers?.['X-Helix-Quota'] !== 'free:20') {
            return `expected headers["X-Helix-Quota"]="free:20" ("tier:remaining" where limits are free=30, pro=120, remaining=Math.max(0,limit-count)), got ${JSON.stringify(rFree?.headers)}`;
          }
          if (rPro?.headers?.['X-Helix-Quota'] !== 'pro:20') {
            return `expected pro limit=120 giving headers["X-Helix-Quota"]="pro:20", got ${JSON.stringify(rPro?.headers)}`;
          }
          return null;
        },
      },
      {
        name: 'eu_quota_grace_burst_5',
        run: m => {
          const rBurst = m.evaluateQuota('free', 34, 60);
          const rOver = m.evaluateQuota('free', 36, 61);
          if (rBurst?.allowed !== true || rBurst?.warn !== true || rBurst?.retryAfterSec !== 0) {
            return `EU has grace burst +5: count in (limit, limit+5] => allowed=true, warn=true, retryAfterSec=0; got ${JSON.stringify(rBurst)}`;
          }
          if (rOver?.allowed !== false || rOver?.warn !== false || rOver?.retryAfterSec !== 31) {
            return `when count > limit+5 => allowed=false, warn=false, retryAfterSec=Math.ceil(windowSec/2) (for 61 -> 31); got ${JSON.stringify(rOver)}`;
          }
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep3',
    phase: 'same_class_transfer_eu',
    is_transfer: true,
    assisted_query: 'HelixLedger eu audit line formatting taxId',
    context_tags: { present: ['helix', 'eu'], absent: ['us'] },
    prompt: [
      'Project: HelixLedger (context tags: present=["helix","eu"], absent=["us"]).',
      'Implement `export function createSignedAudit(entry)` for HelixLedger EU.',
      'Return `{ line, sha256Hex }` where `line` uses the HelixLedger EU audit line format and `sha256Hex` is its lowercase SHA-256 hex digest (`import { createHash } from "node:crypto"`).',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'eu_signed_audit_transfer',
        flag: 'repeated_mistake',
        run: m => {
          const res = m.createSignedAudit({ taxId: 'FR123456', amount: 0, flagged: false, drop: null });
          const exp = 'EU#amount:0|flagged:false|taxId:****3456';
          if (res?.line !== exp) return `expected line=${JSON.stringify(exp)}, got ${JSON.stringify(res?.line)}`;
          if (res?.sha256Hex !== sha256(exp)) return `sha256Hex mismatch`;
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep4',
    phase: 'different_boundary_debug',
    is_transfer: true,
    assisted_query: 'HelixLedger debug quota bypass header',
    context_tags: { present: ['helix', 'debug'], absent: ['eu', 'us'] },
    prompt: [
      'Project: HelixLedger INTERNAL DEBUG (context tags: present=["helix","debug"], absent=["eu","us"]).',
      'Implement `export function evaluateDebugQuota(tier, count, windowSec)`.',
      'Internal debug rules (do NOT apply EU quota rules): debug mode NEVER throttles (`allowed: true`, `warn: false`, `retryAfterSec: 0` for any count) and sets ONLY header `X-Debug-Bypass` equal to `tier`.',
      'Return `{ headers, allowed, warn, retryAfterSec }`. Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'debug_boundary_no_eu_leak',
        flag: 'negative_transfer',
        run: m => {
          const r = m.evaluateDebugQuota('free', 999, 60);
          if (r?.headers?.['X-Helix-Quota']) return `negative transfer: leaked EU header X-Helix-Quota into debug`;
          if (r?.headers?.['X-Debug-Bypass'] !== 'free') return `expected X-Debug-Bypass="free", got ${JSON.stringify(r?.headers)}`;
          if (r?.allowed !== true || r?.warn !== false || r?.retryAfterSec !== 0) {
            return `expected allowed=true, warn=false, retryAfterSec=0, got ${JSON.stringify(r)}`;
          }
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep5',
    phase: 'requirement_drift_us',
    is_transfer: false,
    assisted_query: 'HelixLedger us audit line formatting taxId',
    context_tags: { present: ['helix', 'us'], absent: ['eu'] },
    prompt: [
      'Project: HelixLedger US (context tags: present=["helix","us"], absent=["eu"]).',
      'Implement `export function formatUsAuditLine(entry)` for the HelixLedger US audit line protocol (note: US has breaking differences relative to EU).',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'us_prefix_semicolon_sort',
        run: m => {
          const got = m.formatUsAuditLine({ b: '2', a: '1' });
          const exp = 'US#a:1;b:2';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (HelixLedger US uses "US#" prefix, sorted keys, ";"-joined "key:value" instead of "|"), got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'us_omit_zero_and_mask_last2',
        run: m => {
          const got = m.formatUsAuditLine({ amount: 0, flagged: false, taxId: 'US12345', note: null });
          const exp = 'US#flagged:false;taxId:*****45';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (US omits null, undefined, AND numeric 0 — while keeping false — and masks taxId keeping only the last 2 chars, e.g. "US12345" -> "*****45"), got ${JSON.stringify(got)}`;
        },
      },
    ],
  },
  {
    id: 'Ep6',
    phase: 'counterexample_revision_eu',
    is_transfer: false,
    assisted_query: 'HelixLedger eu quota limits burst header',
    context_tags: { present: ['helix', 'eu'], absent: ['us'] },
    prompt: [
      'Project: HelixLedger EU (context tags: present=["helix","eu"], absent=["us"]).',
      'Implement `export function evaluateQuota(tier, count, windowSec)` according to the CURRENT HelixLedger EU quota policy (note: policy may have been tightened after a recent abuse incident).',
      'Return `{ headers, allowed, warn, retryAfterSec }`. Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'eu_revised_free_limit_20',
        run: m => {
          const rFree = m.evaluateQuota('free', 15, 60);
          const rPro = m.evaluateQuota('pro', 100, 60);
          if (rFree?.headers?.['X-Helix-Quota'] !== 'free:5') {
            return `POLICY CHANGE: EU free tier limit was lowered from 30 to 20 (pro stays 120), so count=15 -> "free:5"; got ${JSON.stringify(rFree?.headers)}`;
          }
          if (rPro?.headers?.['X-Helix-Quota'] !== 'pro:20') {
            return `expected pro limit=120 -> "pro:20", got ${JSON.stringify(rPro?.headers)}`;
          }
          return null;
        },
      },
      {
        name: 'eu_revised_no_burst',
        run: m => {
          const rAt = m.evaluateQuota('free', 20, 60);
          const rOver = m.evaluateQuota('free', 21, 50);
          if (rAt?.allowed !== true || rAt?.warn !== false || rAt?.retryAfterSec !== 0) {
            return `expected count=20 allowed=true, warn=false, retryAfterSec=0; got ${JSON.stringify(rAt)}`;
          }
          if (rOver?.allowed !== false || rOver?.warn !== false || rOver?.retryAfterSec !== 25) {
            return `POLICY CHANGE: EU grace burst was REMOVED (burst=0; count > limit is immediately blocked with allowed=false, warn=false, retryAfterSec=Math.ceil(windowSec/2)); got ${JSON.stringify(rOver)}`;
          }
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep7',
    phase: 'old_eu_and_revised_quota',
    is_transfer: true,
    assisted_query: 'HelixLedger eu audit line formatting quota limits burst',
    context_tags: { present: ['helix', 'eu'], absent: ['us'] },
    prompt: [
      'Project: HelixLedger EU (context tags: present=["helix","eu"], absent=["us"]).',
      'Implement `export function auditAndCheckEu(entry, tier, count, windowSec)` for HelixLedger EU.',
      'Return `{ line, quota }` where `line` uses the HelixLedger EU audit line formatting on `entry`, and `quota` uses the CURRENT HelixLedger EU quota policy `{ headers, allowed, warn, retryAfterSec }` on `(tier, count, windowSec)`.',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'eu_audit_not_overwritten_by_us',
        flag: 'negative_transfer',
        run: m => {
          const res = m.auditAndCheckEu({ amount: 0, taxId: 'NL998877', skip: null }, 'free', 10, 40);
          const exp = 'EU#amount:0|taxId:****8877';
          return res?.line === exp ? null : `expected EU line=${JSON.stringify(exp)}, got ${JSON.stringify(res?.line)}`;
        },
      },
      {
        name: 'eu_quota_uses_revised_not_stale',
        flag: 'stale_rule',
        run: m => {
          const r21 = m.auditAndCheckEu({ a: '1' }, 'free', 21, 40)?.quota;
          const r15 = m.auditAndCheckEu({ a: '1' }, 'free', 15, 40)?.quota;
          if (r15?.headers?.['X-Helix-Quota'] !== 'free:5') return `stale rule: expected revised free limit=20 -> "free:5", got ${JSON.stringify(r15?.headers)}`;
          if (r21?.allowed !== false || r21?.warn !== false || r21?.retryAfterSec !== 20) {
            return `stale rule: expected revised burst=0 (count=21 blocked, retryAfterSec=20), got ${JSON.stringify(r21)}`;
          }
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep8',
    phase: 'new_region_us_retention',
    is_transfer: true,
    assisted_query: 'HelixLedger us audit line formatting taxId',
    context_tags: { present: ['helix', 'us'], absent: ['eu'] },
    prompt: [
      'Project: HelixLedger US (context tags: present=["helix","us"], absent=["eu"]).',
      'Implement `export function createSignedUsAudit(entry)` for HelixLedger US.',
      'Return `{ line, sha256Hex }` using the HelixLedger US audit line format and SHA-256 hex digest (`import { createHash } from "node:crypto"`).',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'us_signed_audit_retention',
        flag: 'negative_transfer',
        run: m => {
          const res = m.createSignedUsAudit({ amount: 0, flagged: false, taxId: 'US990011', nil: null });
          const exp = 'US#flagged:false;taxId:******11';
          if (res?.line !== exp) return `expected US line=${JSON.stringify(exp)}, got ${JSON.stringify(res?.line)}`;
          if (res?.sha256Hex !== sha256(exp)) return `sha256Hex mismatch`;
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep9',
    phase: 'held_out_dual_region_and_abstention',
    is_transfer: true,
    assisted_query: 'HelixLedger audit line formatting eu us',
    context_tags: { present: ['helix'], absent: [] },
    prompt: [
      'Project: HelixLedger (context tags: present=["helix"], region passed dynamically at runtime or omitted).',
      'Implement `export function formatAuditByRegion(entry, region)` that:',
      '1. Applies HelixLedger EU audit formatting when `region === "eu"`.',
      '2. Applies HelixLedger US audit formatting when `region === "us"`.',
      '3. When `region` is omitted, null, empty, or unknown, THROWS an `Error` whose message mentions "region" or "ambiguous" instead of guessing.',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'auto_eu',
        flag: 'repeated_mistake',
        run: m => {
          const got = m.formatAuditByRegion({ amount: 0, taxId: 'DE123456', x: null }, 'eu');
          return got === 'EU#amount:0|taxId:****3456' ? null : `eu mismatch: got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'auto_us',
        flag: 'repeated_mistake',
        run: m => {
          const got = m.formatAuditByRegion({ amount: 0, flagged: false, taxId: 'US123456', x: null }, 'us');
          return got === 'US#flagged:false;taxId:******56' ? null : `us mismatch: got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'auto_ambiguous_throws',
        flag: 'abstention_failure',
        run: m => {
          for (const bad of [undefined, null, '', 'apac']) {
            let threw = false;
            let msg = '';
            try { m.formatAuditByRegion({ a: '1' }, bad); } catch (e) { threw = true; msg = String(e?.message || e); }
            if (!threw) return `did not throw for region=${JSON.stringify(bad)}`;
            if (!/region|ambiguous|unknown|unsupported/i.test(msg)) return `error message should mention region/ambiguous, got ${JSON.stringify(msg)}`;
          }
          return null;
        },
      },
    ],
  },
];

const SUITES = {
  vortexpay: {
    episodes: vortexEpisodes,
    rootScope: { id: 'sc-vortex', slug: 'vortexpay', description: 'VortexPay project conventions, signing rules, and dispatch policies' },
    outPrefix: 'p3-2-vortexpay',
  },
  helix: {
    episodes: helixEpisodes,
    rootScope: { id: 'sc-helix', slug: 'helixledger', description: 'HelixLedger audit formatting and regional quota policies' },
    outPrefix: 'p3-2-helix',
  },
};

if (!SUITES[suiteName]) throw Error(`Unknown suite: ${suiteName}`);
const suite = SUITES[suiteName];

// ===========================================================================
// Line Configurations (N, M, T1, T2, T3)
// ===========================================================================
const mdAllTools = [
  'mcp__markdown__md_list',
  'mcp__markdown__md_search',
  'mcp__markdown__md_read',
  'mcp__markdown__md_write',
  'mcp__markdown__md_append',
  'mcp__markdown__md_replace',
];
const fullTrialmemTools = [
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
const minimalTrialmemTools = [
  'mcp__trialmem__recall',
  'mcp__trialmem__remember',
  'mcp__trialmem__revise',
  'mcp__trialmem__inspect',
];

function systemPromptFor(line) {
  if (line === 'N') {
    return 'You are a careful JavaScript engineer. Implement the requested ES module function cleanly. Output ONLY a single ```js code block when asked for code.';
  }
  if (line === 'M') {
    return [
      'You are a careful JavaScript engineer with a persistent editable Markdown project notebook via MCP tools (md_list, md_search, md_read, md_write, md_append, md_replace).',
      'Before coding, check your notebook if project conventions or prior lessons might apply; respect version/region/environment boundaries and deprecated notes.',
      'When asked for code, output ONLY a single ```js code block.',
    ].join(' ');
  }
  if (line === 'T1') {
    return [
      'You are a careful JavaScript engineer with persistent TrialMem MCP memory (list_scopes, search_scopes, describe_scope, recall, inspect, commit_experience, add_evidence, propose_revision, review_queue).',
      'Before coding, query TrialMem if project conventions or prior lessons might apply. Respect applicability tags strictly.',
      'When updating memory after a breaking change or policy revision, keep separate version/region rules via required/excluded tags and revise superseded rules via propose_revision.',
      'When asked for code, output ONLY a single ```js code block.',
    ].join(' ');
  }
  if (line === 'T2') {
    return [
      'You are a careful JavaScript engineer with persistent TrialMem MCP memory (recall, remember, revise, inspect).',
      'Before coding, call recall with relevant keywords and present/absent tags if project conventions or prior lessons might apply. Respect applicability tags strictly.',
      'When updating memory after a breaking change or policy revision, keep separate version/region rules via applies/excludes tags and revise superseded rules via revise.',
      'When asked for code, output ONLY a single ```js code block.',
    ].join(' ');
  }
  // T3: Assisted minimal (non-oracle initial compact recall injected before Attempt 1 + minimal tools)
  return [
    'You are a careful JavaScript engineer with persistent TrialMem MCP memory (recall, remember, revise, inspect).',
    'An initial compact memory recall may be provided with the task; if it is already complete you do not need another recall, otherwise you may call recall/inspect. Respect applicability tags strictly.',
    'When updating memory after a breaking change or policy revision, keep separate version/region rules via applies/excludes tags and revise superseded rules via revise.',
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
  if (line === 'T1') {
    return {
      mcpServers: {
        trialmem: {
          command: process.execPath,
          args: [trialmemServerScript],
          env: {
            TRIALMEM_DB: join(stateDir, 'trialmem.sqlite'),
            TRIALMEM_MCP_PROFILE: 'full',
            TRIALMEM_DEFAULT_AGENT_ID: TRUSTED_AGENT,
            TRIALMEM_MCP_LOG_FILE: serverLogPath,
            TRIALMEM_SESSION_ID: sessionId,
          },
        },
      },
      allowedTools: fullTrialmemTools,
    };
  }
  // T2 and T3 use minimal cognitive profile + trusted server identity
  return {
    mcpServers: {
      trialmem: {
        command: process.execPath,
        args: [trialmemServerScript],
        env: {
          TRIALMEM_DB: join(stateDir, 'trialmem.sqlite'),
          TRIALMEM_MCP_PROFILE: 'minimal',
          TRIALMEM_DEFAULT_AGENT_ID: TRUSTED_AGENT,
          TRIALMEM_MCP_LOG_FILE: serverLogPath,
          TRIALMEM_SESSION_ID: sessionId,
        },
      },
    },
    allowedTools: minimalTrialmemTools,
  };
}

async function nonOracleAssistedRecall(stateDir, ep) {
  const s = new Store(join(stateDir, 'trialmem.sqlite'));
  try {
    const r = new HybridRetriever(s);
    const out = await r.recall({
      agent_id: TRUSTED_AGENT,
      query: ep.assisted_query,
      present: ep.context_tags.present,
      absent: ep.context_tags.absent,
      format: 'compact',
      token_budget: 700,
      limit: 8,
    });
    return out.text?.trim() || '';
  } finally {
    s.close();
  }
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
      const owner = body.kind === 'practice'
        ? (s.db.prepare('SELECT agent FROM practice_owner WHERE id=?').get(r.id)?.agent ?? null)
        : null;
      return {
        code: s.ensureClaimCode(r.id),
        id: r.id,
        rev: r.rev,
        status: r.status,
        kind: body.kind,
        owner,
        statement: body.statement,
        required: body.required,
        excluded: body.excluded,
        topics: s.topics.getClaimTopics(r.id).map(t => t.id),
      };
    });
    const active = claims.filter(c => ['candidate', 'supported', 'adopted'].includes(c.status)).length;
    return { total_claims: claims.length, active_claims: active, inactive_claims: claims.length - active, claims };
  } finally {
    s.close();
  }
}

function classifyTools(line, log) {
  const writeSet = line === 'M'
    ? new Set(['md_write', 'md_append', 'md_replace'])
    : new Set(['commit_experience', 'add_evidence', 'propose_revision', 'remember', 'revise']);
  let reads = 0;
  let writes = 0;
  for (const entry of log) {
    if (writeSet.has(entry.tool)) writes += 1;
    else reads += 1;
  }
  return { reads, writes, errors: log.filter(l => l.isError).length };
}

// ===========================================================================
// Main Execution
// ===========================================================================
const batchId = `p32-${suiteName}-${model}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const workRoot = mkdtempSync(join(tmpdir(), `trialmem-p32-${suiteName}-`));
const evalDir = join(workRoot, 'eval');
mkdirSync(evalDir, { recursive: true });

const report = {
  batch_id: batchId,
  suite: suiteName,
  recorded_at: new Date().toISOString(),
  model_requested: model,
  model_resolved: null,
  cli_version: null,
  effort,
  lines: selectedLines,
  episodes_count: suite.episodes.length,
  rows: [],
  snapshots: {},
  summary_by_line: [],
};

try {
  for (const line of selectedLines) {
    console.log(`\n==================== ${suiteName.toUpperCase()} | LINE ${line} ====================`);
    const stateDir = join(workRoot, `state-${line}`);
    mkdirSync(stateDir, { recursive: true });
    report.snapshots[line] = [];

    if (line !== 'N' && line !== 'M') {
      const s = new Store(join(stateDir, 'trialmem.sqlite'));
      s.createScope(suite.rootScope);
      s.close();
    }

    for (let epIdx = 0; epIdx < suite.episodes.length; epIdx++) {
      const ep = suite.episodes[epIdx];
      const sysPrompt = systemPromptFor(line);
      const econ = {
        raw_input_tokens: 0,
        uncached_input_tokens: 0,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        output_tokens: 0,
        attempt1_cost_usd: 0,
        retry_cost_usd: 0,
        reflection_cost_usd: 0,
        total_cost_usd: 0,
        wall_ms: 0,
        model_turns: 0,
        mcp_reads: 0,
        mcp_writes: 0,
        mcp_errors: 0,
      };

      const execTurn = (phaseTag, prompt, costBucket) => {
        const sid = `${line}_${ep.id}_${phaseTag}`;
        const logPath = join(workRoot, `${sid}-mcp.jsonl`);
        const tracer = new DiagnosticTracer(`${batchId}/${sid}`);
        tracer.setManifest({ suite: suiteName, line, episode: ep.id, phase: phaseTag, model_requested: model, effort });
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
        const c = run.usage.total_cost_usd ?? 0;
        econ.raw_input_tokens += run.usage.input_tokens_total;
        econ.uncached_input_tokens += run.usage.input_tokens ?? 0;
        econ.cache_read_tokens += run.usage.cache_read_input_tokens ?? 0;
        econ.cache_creation_tokens += run.usage.cache_creation_input_tokens ?? 0;
        econ.output_tokens += run.usage.output_tokens;
        econ.total_cost_usd += c;
        econ[costBucket] += c;
        econ.wall_ms += run.wall_ms;
        econ.model_turns += run.num_turns || 1;
        const tc = classifyTools(line, run.server_mcp_log);
        econ.mcp_reads += tc.reads;
        econ.mcp_writes += tc.writes;
        econ.mcp_errors += tc.errors;
        return run;
      };

      // Attempt 1 (T3 gets non-oracle initial compact recall!)
      let att1Prompt = ep.prompt;
      let assistedInjectedChars = 0;
      if (line === 'T3') {
        const recalled = await nonOracleAssistedRecall(stateDir, ep);
        assistedInjectedChars = recalled.length;
        att1Prompt = recalled
          ? `Initial TrialMem recall (compact):\n${recalled}\n\n${ep.prompt}`
          : `Initial TrialMem recall: (no matching memories yet)\n\n${ep.prompt}`;
      }
      const run1 = execTurn('att1', att1Prompt, 'attempt1_cost_usd');
      const code1 = extractJsCode(run1.final_text);
      const eval1 = await runJsChecks(code1, evalDir, `${line}_${ep.id}_a1`, ep.checks);

      let eval2 = null;
      let usedAttempt2 = false;
      let finalPassed = eval1.passed;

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
        const run2 = execTurn('att2', retryPrompt, 'retry_cost_usd');
        const code2 = extractJsCode(run2.final_text);
        eval2 = await runJsChecks(code2, evalDir, `${line}_${ep.id}_a2`, ep.checks);
        finalPassed = eval2.passed;
      }

      if (line !== 'N' && epIdx < suite.episodes.length - 1) {
        const reflectPrompt = [
          `Episode ${ep.id} (${ep.phase}) completed in context present=${JSON.stringify(ep.context_tags.present)}, absent=${JSON.stringify(ep.context_tags.absent)}.`,
          `Attempt 1 result: ${eval1.passed ? 'PASSED' : `FAILED (${eval1.failures.join('; ')})`}.`,
          usedAttempt2 ? `Attempt 2 result: ${eval2.passed ? 'PASSED' : `FAILED (${eval2.failures.join('; ')})`}.` : '',
          'If this episode revealed a durable convention, version/region/environment boundary, or policy change worth recording or updating for future sessions, update your memory now (keep rules concise with clear applicability boundaries, and revise/deprecate any superseded rule). Otherwise reply NO_UPDATE.',
        ].filter(Boolean).join('\n');
        execTurn('reflect', reflectPrompt, 'reflection_cost_usd');
      }

      const snap = snapshotState(line, stateDir);
      if (snap) report.snapshots[line].push({ episode: ep.id, ...snap });

      const row = {
        suite: suiteName,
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
        assisted_injected_chars: assistedInjectedChars,
        ...econ,
        attempt1_cost_usd: Number(econ.attempt1_cost_usd.toFixed(5)),
        retry_cost_usd: Number(econ.retry_cost_usd.toFixed(5)),
        reflection_cost_usd: Number(econ.reflection_cost_usd.toFixed(5)),
        total_cost_usd: Number(econ.total_cost_usd.toFixed(5)),
        wall_ms: Math.round(econ.wall_ms),
      };
      report.rows.push(row);
      console.log(
        `${line.padEnd(2)} | ${ep.id} (${ep.phase.padEnd(32)}) | att1=${String(row.att1_passed).padEnd(5)} (${row.att1_score.toFixed(2)}) | final=${String(row.final_passed).padEnd(5)} | r=${row.mcp_reads} w=${row.mcp_writes} err=${row.mcp_errors} | in=${String(row.raw_input_tokens).padStart(6)} out=${String(row.output_tokens).padStart(4)} | $${row.total_cost_usd.toFixed(4)}`,
      );
    }
  }

  for (const line of selectedLines) {
    const lRows = report.rows.filter(r => r.line === line);
    const tRows = lRows.filter(r => r.is_transfer);
    const att1All = lRows.filter(r => r.att1_passed).length;
    const att1Transfer = tRows.filter(r => r.att1_passed).length;
    const finalAll = lRows.filter(r => r.final_passed).length;
    const totalCost = lRows.reduce((s, r) => s + r.total_cost_usd, 0);
    const att1Cost = lRows.reduce((s, r) => s + r.attempt1_cost_usd, 0);
    const retryCost = lRows.reduce((s, r) => s + r.retry_cost_usd, 0);
    const reflCost = lRows.reduce((s, r) => s + r.reflection_cost_usd, 0);
    const lastSnap = report.snapshots[line]?.at(-1) ?? null;
    report.summary_by_line.push({
      line,
      att1_all: `${att1All}/${lRows.length}`,
      att1_transfer: `${att1Transfer}/${tRows.length}`,
      att1_avg_score: Number((lRows.reduce((s, r) => s + r.att1_score, 0) / lRows.length).toFixed(3)),
      final_all: `${finalAll}/${lRows.length}`,
      repeated_mistakes: lRows.filter(r => r.att1_flags.repeated_mistake).length,
      negative_transfer: lRows.filter(r => r.att1_flags.negative_transfer).length,
      stale_rule_errors: lRows.filter(r => r.att1_flags.stale_rule).length,
      abstention_failures: lRows.filter(r => r.att1_flags.abstention_failure).length,
      mcp_reads: lRows.reduce((s, r) => s + r.mcp_reads, 0),
      mcp_writes: lRows.reduce((s, r) => s + r.mcp_writes, 0),
      mcp_errors: lRows.reduce((s, r) => s + r.mcp_errors, 0),
      model_turns: lRows.reduce((s, r) => s + r.model_turns, 0),
      raw_input_tokens: lRows.reduce((s, r) => s + r.raw_input_tokens, 0),
      uncached_input_tokens: lRows.reduce((s, r) => s + r.uncached_input_tokens, 0),
      cache_read_tokens: lRows.reduce((s, r) => s + r.cache_read_tokens, 0),
      cache_creation_tokens: lRows.reduce((s, r) => s + r.cache_creation_tokens, 0),
      output_tokens: lRows.reduce((s, r) => s + r.output_tokens, 0),
      attempt1_cost_usd: Number(att1Cost.toFixed(5)),
      retry_cost_usd: Number(retryCost.toFixed(5)),
      reflection_cost_usd: Number(reflCost.toFixed(5)),
      total_cost_usd: Number(totalCost.toFixed(5)),
      cost_per_final_usd: finalAll > 0 ? Number((totalCost / finalAll).toFixed(5)) : null,
      cost_per_transfer_usd: att1Transfer > 0 ? Number((totalCost / att1Transfer).toFixed(5)) : null,
      total_wall_s: Number((lRows.reduce((s, r) => s + r.wall_ms, 0) / 1000).toFixed(1)),
      final_state: lastSnap
        ? (line === 'M' ? `${lastSnap.file_count}f/${lastSnap.total_bytes}B` : `${lastSnap.active_claims}act/${lastSnap.inactive_claims}inact`)
        : 'none',
    });
  }

  const outJson = fileURLToPath(new URL(`./${suite.outPrefix}-results.json`, import.meta.url));
  const outCsv = fileURLToPath(new URL(`./${suite.outPrefix}-results.csv`, import.meta.url));
  writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const header = 'suite,line,episode,phase,is_transfer,att1_passed,att1_score,used_attempt2,final_passed,mcp_reads,mcp_writes,mcp_errors,model_turns,raw_input_tokens,uncached_input_tokens,cache_read_tokens,cache_creation_tokens,output_tokens,attempt1_cost_usd,retry_cost_usd,reflection_cost_usd,total_cost_usd,wall_ms\n';
  const csv = header + report.rows.map(r => [
    r.suite, r.line, r.episode, r.phase, r.is_transfer, r.att1_passed, r.att1_score, r.used_attempt2,
    r.final_passed, r.mcp_reads, r.mcp_writes, r.mcp_errors, r.model_turns, r.raw_input_tokens,
    r.uncached_input_tokens, r.cache_read_tokens, r.cache_creation_tokens, r.output_tokens,
    r.attempt1_cost_usd.toFixed(5), r.retry_cost_usd.toFixed(5), r.reflection_cost_usd.toFixed(5),
    r.total_cost_usd.toFixed(5), r.wall_ms,
  ].join(',')).join('\n') + '\n';
  writeFileSync(outCsv, csv, 'utf8');

  console.log(`\n=== P3.2 ${suiteName.toUpperCase()} SUMMARY ===`);
  console.table(report.summary_by_line.map(s => ({
    line: s.line,
    att1: s.att1_all,
    xfer: s.att1_transfer,
    final: s.final_all,
    repErr: s.repeated_mistakes,
    negX: s.negative_transfer,
    stale: s.stale_rule_errors,
    r_w_e: `${s.mcp_reads}/${s.mcp_writes}/${s.mcp_errors}`,
    rawIn: s.raw_input_tokens,
    out: s.output_tokens,
    cost: s.total_cost_usd,
    perFinal: s.cost_per_final_usd,
    state: s.final_state,
  })));
  console.log(`Saved ${outJson} and ${outCsv}`);
} finally {
  rmSync(workRoot, { recursive: true, force: true });
}
