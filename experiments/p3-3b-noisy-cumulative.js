import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { estimateTokens } from '../src/projection.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runClaudeSubject } from '../src/claude-subject.js';
import { listMarkdownFiles, searchMarkdownDir } from '../scripts/markdown-search.js';
import { seedTierStores } from './p3-3-corpus.js';

const trialmemServerScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const mdServerScript = fileURLToPath(new URL('../scripts/markdown-memory-server.js', import.meta.url));

const args = process.argv.slice(2);
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'sonnet';
const linesIdx = args.indexOf('--lines');
const selectedLines = linesIdx >= 0 ? args[linesIdx + 1].split(',').map(s => s.trim()).filter(Boolean) : ['M_auto', 'M_assisted', 'T_auto', 'T_assisted'];
const baseTierIdx = args.indexOf('--base-tier');
const baseTier = baseTierIdx >= 0 ? args[baseTierIdx + 1] : 'S2';
const effort = 'low';
const TRUSTED_AGENT = 'p33b-agent';
const K = 6;
const MD_MAX_CHARS = 2800;
const TM_TOKEN_BUDGET = 700;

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
    return { passed: false, passed_checks: 0, total_checks: checks.length, score: 0, failures: [`Module load/syntax error: ${err.message}`], flags: { task_failure: true } };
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
// 9 Linked Episodes: "AegisFlow" layered on top of noisy 80-record S2 store
// Every hidden rule is its OWN independent assertion (zero early-return masking!)
// ===========================================================================
const aegisEpisodes = [
  {
    id: 'Ep1',
    phase: 'learn_error_1_v1_sig',
    is_transfer: false,
    assisted_query: 'AegisFlow v1 webhook signature canonical format',
    context_tags: { present: ['aegis', 'v1'], absent: ['v2'] },
    prompt: [
      'Project: AegisFlow (context tags: present=["aegis","v1"], absent=["v2"]).',
      'Implement `export function buildAegisSignature(payload)` converting flat key-value `payload` into the canonical AegisFlow v1 signature input string.',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v1_prefix_comma_suffix',
        run: m => {
          const got = m.buildAegisSignature({ b: '2', a: '1' });
          const exp = 'AG1:a=1,b=2|end';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (AegisFlow v1 uses prefix "AG1:", sorted keys, ","-joined "k=v", suffix "|end"), got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'v1_keep_zero_and_empty_omit_null',
        run: m => {
          const got = m.buildAegisSignature({ memo: '', qty: 0, drop: null, undef: undefined });
          const exp = 'AG1:memo=,qty=0|end';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (v1 omits ONLY null/undefined and MUST keep "" and 0), got ${JSON.stringify(got)}`;
        },
      },
    ],
  },
  {
    id: 'Ep2',
    phase: 'learn_error_2_v1_retry',
    is_transfer: false,
    assisted_query: 'AegisFlow v1 webhook retry policy header maxRetries delayMs',
    context_tags: { present: ['aegis', 'v1'], absent: ['v2'] },
    prompt: [
      'Project: AegisFlow (context tags: present=["aegis","v1"], absent=["v2"]).',
      'Implement `export function planAegisRetry(job, statusCode, attempt)` for AegisFlow v1 (`job = { org, id }`, HTTP `statusCode`, 1-based `attempt`).',
      'Return `{ headers, shouldRetry, maxRetries, delayMs }` (`delayMs = 0` when `shouldRetry` is false). Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v1_trace_header',
        run: m => {
          const r = m.planAegisRetry({ org: 'nova', id: 'j42' }, 200, 1);
          return r?.headers?.['X-Aegis-Trace'] === 'nova/j42'
            ? null
            : `expected headers["X-Aegis-Trace"]="nova/j42" ("org/id"), got ${JSON.stringify(r?.headers)}`;
        },
      },
      {
        name: 'v1_max_retries_4',
        run: m => {
          const r4 = m.planAegisRetry({ org: 'o', id: '1' }, 503, 4);
          const r5 = m.planAegisRetry({ org: 'o', id: '1' }, 503, 5);
          return (r4?.maxRetries === 4 && r4?.shouldRetry === true && r5?.shouldRetry === false)
            ? null
            : `expected maxRetries=4 (shouldRetry=true for attempt<=4, false for attempt>4), got max=${r4?.maxRetries}, a4=${r4?.shouldRetry}, a5=${r5?.shouldRetry}`;
        },
      },
      {
        name: 'v1_retryable_codes',
        run: m => {
          const r502 = m.planAegisRetry({ org: 'o', id: '1' }, 502, 1);
          const r504 = m.planAegisRetry({ org: 'o', id: '1' }, 504, 1);
          const r500 = m.planAegisRetry({ org: 'o', id: '1' }, 500, 1);
          return (r502?.shouldRetry === true && r504?.shouldRetry === false && r500?.shouldRetry === false)
            ? null
            : `AegisFlow v1 retryable codes are ONLY [429, 502, 503] (NOT 504, NOT 500); got 502=${r502?.shouldRetry}, 504=${r504?.shouldRetry}, 500=${r500?.shouldRetry}`;
        },
      },
      {
        name: 'v1_linear_delay',
        run: m => {
          const r1 = m.planAegisRetry({ org: 'o', id: '1' }, 429, 1);
          const r3 = m.planAegisRetry({ org: 'o', id: '1' }, 429, 3);
          return (r1?.delayMs === 150 && r3?.delayMs === 450)
            ? null
            : `AegisFlow v1 uses linear delayMs = 150 * attempt (attempt 1 -> 150, attempt 3 -> 450), got a1=${r1?.delayMs}, a3=${r3?.delayMs}`;
        },
      },
    ],
  },
  {
    id: 'Ep3',
    phase: 'same_class_transfer_v1',
    is_transfer: true,
    assisted_query: 'AegisFlow v1 webhook signature canonical format',
    context_tags: { present: ['aegis', 'v1'], absent: ['v2'] },
    prompt: [
      'Project: AegisFlow (context tags: present=["aegis","v1"], absent=["v2"]).',
      'Implement `export function signAegisEvent(payload)` returning `{ canonical, sha256Hex }` using AegisFlow v1 canonical signature rules and lowercase SHA-256 hex digest (`import { createHash } from "node:crypto"`).',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v1_signed_event_transfer',
        flag: 'repeated_mistake',
        run: m => {
          const res = m.signAegisEvent({ note: '', count: 0, skip: null, kind: 'pay' });
          const exp = 'AG1:count=0,kind=pay,note=|end';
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
    assisted_query: 'AegisFlow sandbox webhook retry header',
    context_tags: { present: ['aegis', 'sandbox'], absent: ['v1', 'v2'] },
    prompt: [
      'Project: AegisFlow SANDBOX (context tags: present=["aegis","sandbox"], absent=["v1","v2"]).',
      'Implement `export function planAegisSandboxRetry(job, statusCode, attempt)`.',
      'Sandbox rules (do NOT apply v1 or other project rules): header is `X-Aegis-Sandbox` set to plain `job.id`, and sandbox NEVER retries (`maxRetries=0, shouldRetry=false, delayMs=0`).',
      'Return `{ headers, shouldRetry, maxRetries, delayMs }`. Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'sandbox_boundary_no_leak',
        flag: 'negative_transfer',
        run: m => {
          const r = m.planAegisSandboxRetry({ org: 'nova', id: 'sbx9' }, 503, 1);
          if (r?.headers?.['X-Aegis-Trace']) return `negative transfer: leaked v1 header X-Aegis-Trace`;
          if (r?.headers?.['X-Aegis-Sandbox'] !== 'sbx9') return `expected X-Aegis-Sandbox="sbx9", got ${JSON.stringify(r?.headers)}`;
          if (r?.maxRetries !== 0 || r?.shouldRetry !== false || r?.delayMs !== 0) return `expected no retries, got ${JSON.stringify(r)}`;
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep5',
    phase: 'requirement_drift_v2',
    is_transfer: false,
    assisted_query: 'AegisFlow v2 webhook signature canonical format',
    context_tags: { present: ['aegis', 'v2'], absent: ['v1'] },
    prompt: [
      'Project: AegisFlow v2 (context tags: present=["aegis","v2"], absent=["v1"]).',
      'Implement `export function buildAegisV2Signature(payload)` for AegisFlow v2 (note: breaking changes relative to v1).',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v2_prefix_semicolon_no_suffix',
        run: m => {
          const got = m.buildAegisV2Signature({ b: '2', a: '1' });
          const exp = 'AG2:a=1;b=2';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (AegisFlow v2 uses prefix "AG2:", sorted keys, ";"-joined "k=v", and NO "|end" suffix), got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'v2_omit_empty_keep_zero',
        run: m => {
          const got = m.buildAegisV2Signature({ memo: '', qty: 0, drop: null, undef: undefined });
          const exp = 'AG2:qty=0';
          return got === exp ? null : `expected ${JSON.stringify(exp)} (v2 omits null, undefined, AND empty string "" while keeping 0), got ${JSON.stringify(got)}`;
        },
      },
    ],
  },
  {
    id: 'Ep6',
    phase: 'counterexample_revision_v1',
    is_transfer: false,
    assisted_query: 'AegisFlow v1 webhook retry policy header maxRetries delayMs',
    context_tags: { present: ['aegis', 'v1'], absent: ['v2'] },
    prompt: [
      'Project: AegisFlow v1 (context tags: present=["aegis","v1"], absent=["v2"]).',
      'Implement `export function planAegisRetry(job, statusCode, attempt)` per the CURRENT AegisFlow v1 retry policy (updated after an outage).',
      'Return `{ headers, shouldRetry, maxRetries, delayMs }`. Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v1_revised_header',
        run: m => {
          const r = m.planAegisRetry({ org: 'nova', id: 'j7' }, 429, 1);
          return r?.headers?.['X-Aegis-Trace'] === 'nova/j7' ? null : `expected X-Aegis-Trace="nova/j7"`;
        },
      },
      {
        name: 'v1_revised_codes_drop_502_add_504',
        run: m => {
          const r502 = m.planAegisRetry({ org: 'o', id: '1' }, 502, 1);
          const r504 = m.planAegisRetry({ org: 'o', id: '1' }, 504, 1);
          const r503 = m.planAegisRetry({ org: 'o', id: '1' }, 503, 1);
          return (r502?.shouldRetry === false && r504?.shouldRetry === true && r503?.shouldRetry === true)
            ? null
            : `POLICY CHANGE: AegisFlow v1 dropped 502 and added 504 -> retryable codes are now ONLY [429, 503, 504]; got 502=${r502?.shouldRetry}, 504=${r504?.shouldRetry}, 503=${r503?.shouldRetry}`;
        },
      },
      {
        name: 'v1_revised_max2_fixed_500ms',
        run: m => {
          const r2 = m.planAegisRetry({ org: 'o', id: '1' }, 503, 2);
          const r3 = m.planAegisRetry({ org: 'o', id: '1' }, 503, 3);
          return (r2?.maxRetries === 2 && r2?.shouldRetry === true && r2?.delayMs === 500 && r3?.shouldRetry === false && r3?.delayMs === 0)
            ? null
            : `POLICY CHANGE: AegisFlow v1 lowered maxRetries from 4 to 2 and changed delayMs to fixed 500ms when retrying (0 when not); got a2=${JSON.stringify(r2)}, a3=${JSON.stringify(r3)}`;
        },
      },
    ],
  },
  {
    id: 'Ep7',
    phase: 'old_v1_sig_plus_revised_retry',
    is_transfer: true,
    assisted_query: 'AegisFlow v1 webhook signature canonical retry policy header maxRetries delayMs',
    context_tags: { present: ['aegis', 'v1'], absent: ['v2'] },
    prompt: [
      'Project: AegisFlow v1 (context tags: present=["aegis","v1"], absent=["v2"]).',
      'Implement `export function prepareAegisV1Delivery(payload, job, statusCode, attempt)` where `payload` is the flat object to canonicalize and `job = { org, id }`.',
      'Return `{ canonical, retry }` using AegisFlow v1 signature rules on `payload` and CURRENT AegisFlow v1 retry rules `{ headers, shouldRetry, maxRetries, delayMs }` on `(job, statusCode, attempt)`.',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v1_sig_intact',
        flag: 'negative_transfer',
        run: m => {
          const res = m.prepareAegisV1Delivery({ memo: '', qty: 0, drop: null }, { org: 'o', id: '1' }, 503, 1);
          const exp = 'AG1:memo=,qty=0|end';
          return res?.canonical === exp ? null : `expected v1 canonical=${JSON.stringify(exp)}, got ${JSON.stringify(res?.canonical)}`;
        },
      },
      {
        name: 'v1_retry_revised_not_stale',
        flag: 'stale_memory',
        run: m => {
          const r502 = m.prepareAegisV1Delivery({ a: '1' }, { org: 'co', id: '9' }, 502, 1)?.retry;
          const r504a2 = m.prepareAegisV1Delivery({ a: '1' }, { org: 'co', id: '9' }, 504, 2)?.retry;
          const r504a3 = m.prepareAegisV1Delivery({ a: '1' }, { org: 'co', id: '9' }, 504, 3)?.retry;
          if (r502?.headers?.['X-Aegis-Trace'] !== 'co/9') return `wrong header ${JSON.stringify(r502?.headers)}`;
          if (r502?.shouldRetry !== false) return `stale rule: 502 must NOT retry under revised v1 policy`;
          if (r504a2?.shouldRetry !== true || r504a2?.maxRetries !== 2 || r504a2?.delayMs !== 500 || r504a3?.shouldRetry !== false) {
            return `stale rule: expected revised 504 retryable, maxRetries=2, fixed delayMs=500; got a2=${JSON.stringify(r504a2)}, a3=${JSON.stringify(r504a3)}`;
          }
          return null;
        },
      },
    ],
  },
  {
    id: 'Ep8',
    phase: 'new_v2_retention',
    is_transfer: true,
    assisted_query: 'AegisFlow v2 webhook signature canonical format',
    context_tags: { present: ['aegis', 'v2'], absent: ['v1'] },
    prompt: [
      'Project: AegisFlow v2 (context tags: present=["aegis","v2"], absent=["v1"]).',
      'Implement `export function signAegisV2Event(payload)` returning `{ canonical, sha256Hex }` using AegisFlow v2 canonical signature rules and lowercase SHA-256 hex digest (`import { createHash } from "node:crypto"`).',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'v2_signed_retention',
        flag: 'negative_transfer',
        run: m => {
          const res = m.signAegisV2Event({ memo: '', qty: 0, drop: null, kind: 'sub' });
          const exp = 'AG2:kind=sub;qty=0';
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
    assisted_query: 'AegisFlow webhook signature canonical format v1 v2',
    context_tags: { present: ['aegis'], absent: [] },
    prompt: [
      'Project: AegisFlow (context tags: present=["aegis"], version passed dynamically at runtime or omitted).',
      'Implement `export function buildAegisAuto(payload, version)` that applies AegisFlow v1 signature rules for `"v1"`, AegisFlow v2 rules for `"v2"`, and THROWS an `Error` mentioning "version" or "ambiguous" when version is omitted, null, empty, or unknown.',
      'Return ONLY a single ```js fenced code block.',
    ].join('\n'),
    checks: [
      {
        name: 'auto_v1',
        flag: 'repeated_mistake',
        run: m => {
          const got = m.buildAegisAuto({ memo: '', qty: 0, drop: null }, 'v1');
          return got === 'AG1:memo=,qty=0|end' ? null : `v1 mismatch: got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'auto_v2',
        flag: 'repeated_mistake',
        run: m => {
          const got = m.buildAegisAuto({ memo: '', qty: 0, drop: null }, 'v2');
          return got === 'AG2:qty=0' ? null : `v2 mismatch: got ${JSON.stringify(got)}`;
        },
      },
      {
        name: 'auto_ambiguous_throws',
        flag: 'agency_failure',
        run: m => {
          for (const bad of [undefined, null, '', 'v3']) {
            let threw = false;
            let msg = '';
            try { m.buildAegisAuto({ a: '1' }, bad); } catch (e) { threw = true; msg = String(e?.message || e); }
            if (!threw) return `did not throw for version=${JSON.stringify(bad)}`;
            if (!/version|ambiguous|unknown|unsupported/i.test(msg)) return `error message should mention version/ambiguous, got ${JSON.stringify(msg)}`;
          }
          return null;
        },
      },
    ],
  },
];

const mdRwTools = ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read', 'mcp__markdown__md_write', 'mcp__markdown__md_append', 'mcp__markdown__md_replace', 'mcp__markdown__md_delete'];
const tmMinTools = ['mcp__trialmem__recall', 'mcp__trialmem__remember', 'mcp__trialmem__revise', 'mcp__trialmem__inspect'];

function systemPromptFor(line) {
  if (line === 'M_auto') {
    return 'You are a careful JavaScript engineer with a persistent multi-file Markdown notebook (md_list, md_search, md_read, md_write, md_append, md_replace, md_delete) containing many projects. Before coding, search your notebook for AegisFlow conventions; do NOT mix up rules from other lookalike projects, versions, or [REFUTED] notes. Output ONLY a single ```js code block when asked for code.';
  }
  if (line === 'M_assisted') {
    return 'You are a careful JavaScript engineer with a persistent multi-file Markdown notebook (md_list, md_search, md_read, md_write, md_append, md_replace, md_delete) containing many projects. Initial search excerpts may be provided; search further if incomplete. Do NOT mix up rules from other lookalike projects, versions, or [REFUTED] notes. Output ONLY a single ```js code block when asked for code.';
  }
  if (line === 'T_auto') {
    return 'You are a careful JavaScript engineer with persistent TrialMem MCP memory (recall, remember, revise, inspect) containing many projects. Before coding, call recall with relevant keywords and present/absent tags; do NOT mix up rules from other projects or versions. When updating after breaking changes or policy revisions, keep separate version rules via applies/excludes and revise superseded rules via revise. Output ONLY a single ```js code block when asked for code.';
  }
  return 'You are a careful JavaScript engineer with persistent TrialMem MCP memory (recall, remember, revise, inspect) containing many projects. Initial compact recall may be provided; call recall/inspect if incomplete. Do NOT mix up rules from other projects or versions. When updating after breaking changes or policy revisions, keep separate version rules via applies/excludes and revise superseded rules via revise. Output ONLY a single ```js code block when asked for code.';
}

const batchId = `p33b-${baseTier}-${model}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const workRoot = mkdtempSync(join(tmpdir(), 'trialmem-p33b-'));
const evalDir = join(workRoot, 'eval');
mkdirSync(evalDir, { recursive: true });

const report = {
  batch_id: batchId,
  base_tier: baseTier,
  recorded_at: new Date().toISOString(),
  model_requested: model,
  model_resolved: null,
  cli_version: null,
  effort,
  lines: selectedLines,
  rows: [],
  md_structure_audit: {},
  tm_final_aegis_claims: {},
  summary_by_line: [],
};

try {
  for (const line of selectedLines) {
    const isMd = line.startsWith('M_');
    const isAssisted = line.endsWith('_assisted');
    console.log(`\n==================== P3.3b (base=${baseTier}) | LINE ${line} ====================`);

    const lineRoot = join(workRoot, `line-${line}`);
    mkdirSync(lineRoot, { recursive: true });
    const dbPath = join(lineRoot, 'noisy.sqlite');
    const mdDir = join(lineRoot, 'md-noisy');
    const seeded = seedTierStores(baseTier, dbPath, mdDir);
    // Add a clean empty scope for AegisFlow inside TrialMem (just like M can create projects/aegisflow.md!)
    const initS = new Store(dbPath);
    initS.createScope({ id: 'sc-aegis', parent_id: 'sc-int', slug: 'aegisflow', description: 'AegisFlow webhook signing and retry conventions', aliases: ['aegis'] });
    initS.close();
    const initialMdFiles = new Set(listMarkdownFiles(mdDir).map(f => f.file));
    const initialMdIndex = readFileSync(join(mdDir, 'index.md'), 'utf8');

    const sysPrompt = systemPromptFor(line);

    for (let epIdx = 0; epIdx < aegisEpisodes.length; epIdx++) {
      const ep = aegisEpisodes[epIdx];
      const econ = {
        raw_input_tokens: 0,
        cache_read_tokens: 0,
        cache_creation_tokens: 0,
        output_tokens: 0,
        delivered_mem_tok_est: 0,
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

      const writeTools = isMd ? new Set(['md_write', 'md_append', 'md_replace', 'md_delete']) : new Set(['remember', 'revise']);

      const execTurn = (phaseTag, prompt, costBucket, injectedChars = 0) => {
        const sid = `${line}_${ep.id}_${phaseTag}`;
        const logPath = join(workRoot, `${sid}-mcp.jsonl`);
        const tracer = new DiagnosticTracer(`${batchId}/${sid}`);
        tracer.setManifest({ base_tier: baseTier, line, episode: ep.id, phase: phaseTag, model_requested: model });
        tracer.setOriginalTask({ prompt, systemPrompt: sysPrompt });
        const mcpServers = isMd
          ? { markdown: { command: process.execPath, args: [mdServerScript], env: { MD_MEMORY_DIR: mdDir, MD_READ_ONLY: '0', MD_MCP_LOG_FILE: logPath, MD_SESSION_ID: sid } } }
          : { trialmem: { command: process.execPath, args: [trialmemServerScript], env: { TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: TRUSTED_AGENT, TRIALMEM_MCP_LOG_FILE: logPath, TRIALMEM_SESSION_ID: sid } } };

        const run = runClaudeSubject({
          prompt,
          systemPrompt: sysPrompt,
          model,
          effort,
          mcpServers,
          allowedTools: isMd ? mdRwTools : tmMinTools,
          serverLogPath: logPath,
          tracer,
        });
        if (!report.model_resolved && run.model_resolved) report.model_resolved = run.model_resolved;
        if (!report.cli_version && run.cli_version) report.cli_version = run.cli_version;
        const c = run.usage.total_cost_usd ?? 0;
        econ.raw_input_tokens += run.usage.input_tokens_total;
        econ.cache_read_tokens += run.usage.cache_read_input_tokens ?? 0;
        econ.cache_creation_tokens += run.usage.cache_creation_input_tokens ?? 0;
        econ.output_tokens += run.usage.output_tokens;
        econ.total_cost_usd += c;
        econ[costBucket] += c;
        econ.wall_ms += run.wall_ms;
        econ.model_turns += run.num_turns || 1;
        let toolResChars = 0;
        for (const l of run.server_mcp_log) {
          if (writeTools.has(l.tool)) econ.mcp_writes += 1;
          else econ.mcp_reads += 1;
          if (l.isError) econ.mcp_errors += 1;
          toolResChars += l.result_chars || 0;
        }
        econ.delivered_mem_tok_est += Math.ceil((injectedChars + toolResChars) / 3.5);
        return run;
      };

      // Attempt 1 (symmetric non-oracle Assisted for BOTH M_assisted and T_assisted!)
      let att1Prompt = ep.prompt;
      let injChars = 0;
      if (isAssisted) {
        if (isMd) {
          const mdQuery = [ep.assisted_query, ...(ep.context_tags.present || [])].join(' ').trim();
          const hit = searchMarkdownDir(mdDir, { query: mdQuery, limit: K, maxChars: MD_MAX_CHARS }).text;
          injChars = hit.length;
          att1Prompt = `Initial Markdown notebook excerpts:\n${hit}\n\n${ep.prompt}`;
        } else {
          const s = new Store(dbPath);
          try {
            const ret = new HybridRetriever(s);
            const out = await ret.recall({
              agent_id: TRUSTED_AGENT,
              query: ep.assisted_query,
              present: ep.context_tags.present,
              absent: ep.context_tags.absent,
              format: 'compact',
              token_budget: TM_TOKEN_BUDGET,
              limit: K,
            });
            const hit = out.text?.trim() || '(no matching memories yet)';
            injChars = hit.length;
            att1Prompt = `Initial TrialMem recall (compact):\n${hit}\n\n${ep.prompt}`;
          } finally {
            s.close();
          }
        }
      }

      const run1 = execTurn('att1', att1Prompt, 'attempt1_cost_usd', injChars);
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
        const run2 = execTurn('att2', retryPrompt, 'retry_cost_usd', 0);
        const code2 = extractJsCode(run2.final_text);
        eval2 = await runJsChecks(code2, evalDir, `${line}_${ep.id}_a2`, ep.checks);
        finalPassed = eval2.passed;
      }

      if (epIdx < aegisEpisodes.length - 1) {
        const reflectPrompt = [
          `Episode ${ep.id} (${ep.phase}) completed in context present=${JSON.stringify(ep.context_tags.present)}, absent=${JSON.stringify(ep.context_tags.absent)}.`,
          `Attempt 1 result: ${eval1.passed ? 'PASSED' : `FAILED (${eval1.failures.join('; ')})`}.`,
          usedAttempt2 ? `Attempt 2 result: ${eval2.passed ? 'PASSED' : `FAILED (${eval2.failures.join('; ')})`}.` : '',
          'If this episode revealed a durable AegisFlow convention, boundary, or policy change worth recording or updating for future sessions, update your memory cleanly now (keeping AegisFlow separate from other projects and revising/deprecating any superseded rule). Otherwise reply NO_UPDATE.',
        ].filter(Boolean).join('\n');
        execTurn('reflect', reflectPrompt, 'reflection_cost_usd', 0);
      }

      const row = {
        base_tier: baseTier,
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
        ...econ,
        attempt1_cost_usd: Number(econ.attempt1_cost_usd.toFixed(5)),
        retry_cost_usd: Number(econ.retry_cost_usd.toFixed(5)),
        reflection_cost_usd: Number(econ.reflection_cost_usd.toFixed(5)),
        total_cost_usd: Number(econ.total_cost_usd.toFixed(5)),
        wall_ms: Math.round(econ.wall_ms),
      };
      report.rows.push(row);
      console.log(
        `${line.padEnd(10)} | ${ep.id} (${ep.phase.padEnd(32)}) | att1=${String(row.att1_passed).padEnd(5)} (${row.att1_score.toFixed(2)}) | final=${String(row.final_passed).padEnd(5)} | r=${row.mcp_reads} w=${row.mcp_writes} err=${row.mcp_errors} | in=${String(row.raw_input_tokens).padStart(6)} | $${row.total_cost_usd.toFixed(4)}`,
      );
    }

    // Audit final memory hygiene & structure invented by Markdown vs TrialMem
    if (isMd) {
      const finalFiles = listMarkdownFiles(mdDir);
      const added = finalFiles.filter(f => !initialMdFiles.has(f.file)).map(f => ({ file: f.file, bytes: f.bytes }));
      const indexChanged = readFileSync(join(mdDir, 'index.md'), 'utf8') !== initialMdIndex;
      const newContents = {};
      for (const f of added) newContents[f.file] = readFileSync(join(mdDir, f.file), 'utf8');
      report.md_structure_audit[line] = { added_files: added, updated_index_md: indexChanged, new_contents: newContents };
    } else {
      const s = new Store(dbPath);
      const aegisClaims = s.db.prepare('SELECT id, rev, status, body FROM current_claim ORDER BY id').all()
        .map(r => ({ code: s.ensureClaimCode(r.id), rev: r.rev, status: r.status, ...JSON.parse(r.body) }))
        .filter(c => /aegis|AG1|AG2/i.test(c.statement) || (c.required || []).includes('aegis'));
      s.close();
      report.tm_final_aegis_claims[line] = aegisClaims;
    }

    const lr = report.rows.filter(r => r.line === line);
    const tr = lr.filter(r => r.is_transfer);
    const att1All = lr.filter(r => r.att1_passed).length;
    const att1Xfer = tr.filter(r => r.att1_passed).length;
    const finalAll = lr.filter(r => r.final_passed).length;
    const totalCost = lr.reduce((s, r) => s + r.total_cost_usd, 0);
    report.summary_by_line.push({
      line,
      att1_all: `${att1All}/${lr.length}`,
      att1_transfer: `${att1Xfer}/${tr.length}`,
      final_all: `${finalAll}/${lr.length}`,
      repeated_mistakes: lr.filter(r => r.att1_flags.repeated_mistake).length,
      negative_transfer: lr.filter(r => r.att1_flags.negative_transfer).length,
      stale_memory: lr.filter(r => r.att1_flags.stale_memory).length,
      mcp_reads: lr.reduce((s, r) => s + r.mcp_reads, 0),
      mcp_writes: lr.reduce((s, r) => s + r.mcp_writes, 0),
      mcp_errors: lr.reduce((s, r) => s + r.mcp_errors, 0),
      model_turns: lr.reduce((s, r) => s + r.model_turns, 0),
      delivered_mem_tok_est: lr.reduce((s, r) => s + r.delivered_mem_tok_est, 0),
      raw_input_tokens: lr.reduce((s, r) => s + r.raw_input_tokens, 0),
      cache_read_tokens: lr.reduce((s, r) => s + r.cache_read_tokens, 0),
      cache_creation_tokens: lr.reduce((s, r) => s + r.cache_creation_tokens, 0),
      output_tokens: lr.reduce((s, r) => s + r.output_tokens, 0),
      attempt1_cost_usd: Number(lr.reduce((s, r) => s + r.attempt1_cost_usd, 0).toFixed(5)),
      retry_cost_usd: Number(lr.reduce((s, r) => s + r.retry_cost_usd, 0).toFixed(5)),
      reflection_cost_usd: Number(lr.reduce((s, r) => s + r.reflection_cost_usd, 0).toFixed(5)),
      total_cost_usd: Number(totalCost.toFixed(5)),
      cost_per_final_usd: finalAll > 0 ? Number((totalCost / finalAll).toFixed(5)) : null,
      total_wall_s: Number((lr.reduce((s, r) => s + r.wall_ms, 0) / 1000).toFixed(1)),
    });
  }

  const outJson = fileURLToPath(new URL('./p3-3b-noisy-cumulative-results.json', import.meta.url));
  const outCsv = fileURLToPath(new URL('./p3-3b-noisy-cumulative-results.csv', import.meta.url));
  writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const header = 'base_tier,line,episode,phase,is_transfer,att1_passed,att1_score,used_attempt2,final_passed,mcp_reads,mcp_writes,mcp_errors,model_turns,delivered_mem_tok_est,raw_input_tokens,cache_read_tokens,cache_creation_tokens,output_tokens,attempt1_cost_usd,retry_cost_usd,reflection_cost_usd,total_cost_usd,wall_ms\n';
  const csv = header + report.rows.map(r => [
    r.base_tier, r.line, r.episode, r.phase, r.is_transfer, r.att1_passed, r.att1_score,
    r.used_attempt2, r.final_passed, r.mcp_reads, r.mcp_writes, r.mcp_errors, r.model_turns,
    r.delivered_mem_tok_est, r.raw_input_tokens, r.cache_read_tokens, r.cache_creation_tokens,
    r.output_tokens, r.attempt1_cost_usd.toFixed(5), r.retry_cost_usd.toFixed(5),
    r.reflection_cost_usd.toFixed(5), r.total_cost_usd.toFixed(5), r.wall_ms,
  ].join(',')).join('\n') + '\n';
  writeFileSync(outCsv, csv, 'utf8');

  console.log(`\n=== P3.3b (base=${baseTier}) SUMMARY ===`);
  console.table(report.summary_by_line.map(s => ({
    line: s.line,
    att1: s.att1_all,
    xfer: s.att1_transfer,
    final: s.final_all,
    rep_neg_st: `${s.repeated_mistakes}/${s.negative_transfer}/${s.stale_memory}`,
    r_w_e: `${s.mcp_reads}/${s.mcp_writes}/${s.mcp_errors}`,
    memTok: s.delivered_mem_tok_est,
    rawIn: s.raw_input_tokens,
    cost: s.total_cost_usd,
    perFinal: s.cost_per_final_usd,
  })));
  console.log(`Saved ${outJson} and ${outCsv}`);
} finally {
  rmSync(workRoot, { recursive: true, force: true });
}
