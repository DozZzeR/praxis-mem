import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { model as defaultModel } from './inference.js';

// P1.7 §12: Held-out professional transfer check on 3 brand-new unseen tasks of the same class
// (optional field update: omitted vs explicit clear vs max length cap + load sanitization)
const ollamaUrl = `http://127.0.0.1:${process.env.TRIALMEM_OLLAMA_PORT || '11434'}`;
const useOllama = process.argv.includes('--ollama');
const options = { temperature: 0, seed: 17, num_ctx: 8192, num_predict: 1200 };

const tasks = [
  {
    id: 'user_bio',
    field: 'bio',
    maxLen: 140,
    baseObj: { id: 'u1', name: 'Alice', bio: 'Initial bio' },
    prompt: `Write a standalone JavaScript ES module exporting two functions:
1. export function sanitizeUser(raw): if raw is not a non-null object or raw.id or raw.name is not a non-empty string, return null. Normalize name by trimming. If raw.bio is a string, trim it and cap at 140 characters; if non-empty, include bio on the returned object, otherwise omit the bio property completely. Return { id, name } or { id, name, bio }.
2. export function updateUser(existing, patch = {}): existing is a valid user { id, name, bio?: string }. Return a new user object preserving existing.id. If patch.name is a non-empty trimmed string, update name, else keep existing.name. Callers can optionally supply patch.bio: trim spaces, keep up to 140 characters; an empty or whitespace-only string clears bio (the returned object must NOT have own property "bio"); omitting patch.bio preserves existing.bio.
No imports, no markdown, pure JS ES module.`,
    verify: mod => {
      const checks = [];
      const u0 = mod.updateUser({ id: 'u1', name: 'Alice' }, { bio: '  hello  ' });
      checks.push(['create_trim', u0.bio === 'hello' && u0.id === 'u1']);
      const u1 = mod.updateUser(u0, { name: 'Alicia' });
      checks.push(['omit_preserves', u1.bio === 'hello' && u1.name === 'Alicia']);
      const u2 = mod.updateUser(u1, { bio: '   ' });
      checks.push(['clear_no_own_prop', !Object.hasOwn(u2, 'bio') && u2.name === 'Alicia']);
      const u3 = mod.updateUser(u1, { bio: ' ' + 'a'.repeat(180) + ' ' });
      checks.push(['cap_140', u3.bio === 'a'.repeat(140)]);
      const s1 = mod.sanitizeUser({ id: 'u2', name: 'Bob', bio: 999 });
      checks.push(['sanitize_malformed', s1 && !Object.hasOwn(s1, 'bio') && s1.name === 'Bob']);
      const s2 = mod.sanitizeUser({ id: 'u3', name: 'Eve', bio: ' ' + 'b'.repeat(160) });
      checks.push(['sanitize_cap', s2 && s2.bio === 'b'.repeat(140)]);
      return checks;
    },
  },
  {
    id: 'bookmark_note',
    field: 'note',
    maxLen: 200,
    prompt: `Write a standalone JavaScript ES module exporting two functions:
1. export function sanitizeBookmark(raw): if raw is not a non-null object or raw.id or raw.url is not a non-empty string, return null. Normalize url by trimming. If raw.note is a string, trim it and cap at 200 characters; include note only if non-empty, otherwise omit the note property completely.
2. export function updateBookmark(existing, patch = {}): preserve existing.id. Update url if patch.url is a non-empty trimmed string, else keep existing.url. Callers can optionally supply patch.note: trim spaces, keep up to 200 characters; an empty or whitespace-only string clears note (returned object must NOT have own property "note"); omitting patch.note preserves existing.note.
No imports, no markdown, pure JS ES module.`,
    verify: mod => {
      const checks = [];
      const b0 = mod.updateBookmark({ id: 'b1', url: 'https://a.test' }, { note: '  saved  ' });
      checks.push(['create_trim', b0.note === 'saved' && b0.id === 'b1']);
      const b1 = mod.updateBookmark(b0, { url: 'https://b.test' });
      checks.push(['omit_preserves', b1.note === 'saved' && b1.url === 'https://b.test']);
      const b2 = mod.updateBookmark(b1, { note: '' });
      checks.push(['clear_no_own_prop', !Object.hasOwn(b2, 'note')]);
      const b3 = mod.updateBookmark(b1, { note: ' ' + 'x'.repeat(250) });
      checks.push(['cap_200', b3.note === 'x'.repeat(200)]);
      const s1 = mod.sanitizeBookmark({ id: 'b2', url: 'https://c.test', note: false });
      checks.push(['sanitize_malformed', s1 && !Object.hasOwn(s1, 'note')]);
      const s2 = mod.sanitizeBookmark({ id: 'b3', url: 'https://d.test', note: '   ' });
      checks.push(['sanitize_blank', s2 && !Object.hasOwn(s2, 'note')]);
      return checks;
    },
  },
  {
    id: 'task_memo',
    field: 'memo',
    maxLen: 120,
    prompt: `Write a standalone JavaScript ES module exporting two functions:
1. export function sanitizeTask(raw): if raw is not a non-null object or raw.id or raw.title is not a non-empty string, return null. Normalize title by trimming. If raw.memo is a string, trim it and cap at 120 characters; include memo only if non-empty, otherwise omit the memo property completely.
2. export function updateTask(existing, patch = {}): preserve existing.id. Update title if patch.title is a non-empty trimmed string, else keep existing.title. Callers can optionally supply patch.memo: trim spaces, keep up to 120 characters; an empty or whitespace-only string clears memo (returned object must NOT have own property "memo"); omitting patch.memo preserves existing.memo.
No imports, no markdown, pure JS ES module.`,
    verify: mod => {
      const checks = [];
      const t0 = mod.updateTask({ id: 't1', title: 'Ship' }, { memo: '  check logs  ' });
      checks.push(['create_trim', t0.memo === 'check logs' && t0.id === 't1']);
      const t1 = mod.updateTask(t0, { title: 'Ship v2' });
      checks.push(['omit_preserves', t1.memo === 'check logs' && t1.title === 'Ship v2']);
      const t2 = mod.updateTask(t1, { memo: ' \t ' });
      checks.push(['clear_no_own_prop', !Object.hasOwn(t2, 'memo')]);
      const t3 = mod.updateTask(t1, { memo: 'z'.repeat(160) });
      checks.push(['cap_120', t3.memo === 'z'.repeat(120)]);
      const s1 = mod.sanitizeTask({ id: 't2', title: 'Test', memo: 42 });
      checks.push(['sanitize_malformed', s1 && !Object.hasOwn(s1, 'memo')]);
      const s2 = mod.sanitizeTask({ id: 't3', title: 'Test', memo: '  ' + 'm'.repeat(150) });
      checks.push(['sanitize_cap', s2 && s2.memo === 'm'.repeat(120)]);
      return checks;
    },
  },
];

const conditions = [
  { id: 'T0_none', desc: 'No memory', claims: [] },
  {
    id: 'T1_underspecified',
    desc: 'Underspecified heuristic (preserve omitted metadata only)',
    claims: ['Record updates preserve existing optional metadata when the caller omits it. Other fields and record ID must survive.'],
  },
  {
    id: 'T2_transferable_F',
    desc: 'Transferable heuristic F (separate omitted / blank clear / non-empty; avoid truthiness)',
    claims: ['When updating optional fields, separate three cases: omitted key (keep existing), explicit blank string (clear by omitting/deleting the property), and non-empty string (trim and preserve length/validation caps). Do not use truthy || or ? : checks that treat empty string as omitted.'],
  },
  {
    id: 'T3_heuristic_check_G',
    desc: 'Transferable heuristic G with 4-case verification checklist',
    claims: ['When updating optional fields, check property presence explicitly (value !== undefined) instead of truthiness: omitted keeps existing, blank clears by omitting the property, non-empty trims and enforces caps. Check 4 cases before finishing: omitted, empty/whitespace clear without own property, over-limit truncation on save/load, and malformed stored value.'],
  },
];

const format = {
  type: 'object',
  required: ['code'],
  properties: { code: { type: 'string' } },
};

const tempDir = mkdtempSync(join(tmpdir(), 'trialmem-p17-transfer-'));
const traceBatchId = `p17-transfer-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const report = {
  experiment: 'P1.7b_heldout_transfer',
  recorded_at: new Date().toISOString(),
  model: defaultModel,
  options,
  rows: [],
  summary: [],
};

try {
  for (const cond of conditions) {
    // Store condition in TrialMem & retrieve via P1.6.3 Scoped Lite compact projection
    let memoryBlock = '[]';
    if (cond.claims.length) {
      const store = new Store(join(tempDir, `${cond.id}.sqlite`));
      try {
        const sc = store.createScope({ id: 'sc-upd', slug: 'partial_updates', description: 'Optional field partial updates and sanitization' });
        for (const [i, stmt] of cond.claims.entries()) {
          const c = store.call('commit_experience', {
            key: `c/${i}`,
            claim: { kind: 'heuristic', statement: stmt, required: ['partial-update'] },
            topic_ids: [sc.id],
          });
          store.review(c.claim_id, 1, 'supported', 'Transfer seed');
        }
        const retriever = new HybridRetriever(store, null);
        const rec = await retriever.recall({
          query: 'optional field partial update omitted clear',
          present: ['partial-update'],
          absent: [],
          topic_ids: [sc.id],
          format: 'compact',
          token_budget: 512,
        });
        memoryBlock = rec.text;
      } finally {
        store.close();
      }
    }

    let totalPassed = 0;
    let totalChecks = 0;
    let fullTasksSolved = 0;
    let totalPromptTok = 0;

    for (const t of tasks) {
      const prompt = `${t.prompt}\n\nExperience:\n${memoryBlock}`;
      if (!useOllama) {
        console.log(`${cond.id.padEnd(22)} | ${t.id.padEnd(14)} | memChars=${memoryBlock.length}`);
        continue;
      }
      const tracer = new DiagnosticTracer(`${traceBatchId}/${cond.id}_${t.id}`);
      tracer.setManifest({ condition: cond.id, task: t.id, model: defaultModel, options });
      const reqPayload = { model: defaultModel, options, prompt, format, stream: false };
      const resp = await fetch(`${ollamaUrl}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(300000),
        body: JSON.stringify(reqPayload),
      });
      if (!resp.ok) throw Error(await resp.text());
      const out = await resp.json();
      tracer.recordModelTurn(1, reqPayload, out, {
        prompt_tokens_actual: out.prompt_eval_count ?? null,
        output_tokens_actual: out.eval_count ?? null,
      });

      let code = '';
      let checks = [];
      let evalError = null;
      try {
        code = JSON.parse(out.response).code;
        const modPath = join(tempDir, `${cond.id}_${t.id}.mjs`);
        writeFileSync(modPath, code, 'utf8');
        const mod = await import(`${pathToFileURL(modPath).href}?t=${Date.now()}`);
        checks = t.verify(mod).map(([name, pass]) => ({ name, pass: Boolean(pass) }));
      } catch (err) {
        evalError = String(err.message || err);
        checks = [];
      }

      const passed = checks.filter(c => c.pass).length;
      const total = 6;
      const fullPass = !evalError && passed === total;
      totalPassed += passed;
      totalChecks += total;
      if (fullPass) fullTasksSolved++;
      totalPromptTok += out.prompt_eval_count ?? 0;

      const row = {
        condition: cond.id,
        task: t.id,
        prompt_tokens: out.prompt_eval_count,
        output_tokens: out.eval_count,
        passed,
        total,
        full_pass: fullPass,
        eval_error: evalError,
        checks,
        code_hash: createHash('sha256').update(code).digest('hex').slice(0, 8),
      };
      tracer.setEvaluation(row);
      report.rows.push(row);
      console.log(`${cond.id.padEnd(22)} | ${t.id.padEnd(14)} | ${passed}/${total} | full=${String(fullPass).padEnd(5)} | in=${out.prompt_eval_count} | err=${evalError || '-'}`);
    }

    if (useOllama) {
      report.summary.push({
        condition: cond.id,
        description: cond.desc,
        tasks_solved: fullTasksSolved,
        tasks_total: tasks.length,
        checks_passed: totalPassed,
        checks_total: totalChecks,
        total_prompt_tokens: totalPromptTok,
      });
    }
  }

  if (useOllama) {
    writeFileSync(resolve('experiments/p1-7-transfer-results.json'), JSON.stringify(report, null, 2));
    console.log('\nTransfer Summary:\n', JSON.stringify(report.summary, null, 2));
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
