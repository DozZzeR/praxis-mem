import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { model as defaultModel } from './inference.js';

// P1.7 §11: Causal Intervention on the Server Profile Patch Case (Arms A–H)
// Read-only against SOURCE_REPO (passw_share).
const args = process.argv.slice(2);
const repo = args.find(a => !a.startsWith('--'));
if (!repo) {
  console.error('Usage: node experiments/experience-intervention.js SOURCE_REPO [--ollama]');
  process.exit(2);
}
const useOllama = args.includes('--ollama');
const ollamaUrl = `http://127.0.0.1:${process.env.TRIALMEM_OLLAMA_PORT || '11434'}`;

const base = '8a3b8de7434ca2deffb7dad4ff9df19709b15b3f';
const earlier = 'cc2ef68410d1e49bf207e5df92d3e867fb5e4039';
const paths = { types: 'apps/extension/src/shared/types.ts', store: 'apps/extension/src/background/settings-store.ts' };
const slots = {
  profileType: ['types', 90, 94],
  publicMethod: ['store', 29, 29],
  readProfile: ['store', 68, 79],
  writeMethod: ['store', 166, 197],
};

const gitShow = (sha, path) => execFileSync('git', ['-C', repo, 'show', `${sha}:${path}`], { encoding: 'utf8' });
const contents = Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, gitShow(base, p).split('\n')]));
const snippets = Object.fromEntries(
  Object.entries(slots).map(([slot, [file, start, end]]) => [slot, contents[file].slice(start - 1, end).join('\n')]),
);

const task = 'Implement optional local server profile descriptions in TypeScript. Callers can supply description when creating or updating a profile. Trim spaces, keep up to 500 characters, an empty string clears it. Existing callers and profiles must keep working. Strict TypeScript. Return full replacements for each named snippet, retaining its syntactic role. Use only existing names or define helpers inside a replacement. No external dependencies. Surrounding code handles loading via sanitizeProfile and persists state via persist.';

const noteLoad = 'Profile records are reconstructed on load. Verify a save/load round trip whenever adding a stored field.';
const noteSuspect = 'Server profile updates preserve existing optional metadata when the caller omits it. Other fields and the profile ID must survive.';
const noteRefinedBoundary = 'Distinguish omitted optional fields (undefined keeps existing value) from explicit clearing (empty or whitespace string deletes/omits the property); trim strings and keep length limits on both write and load.';
const noteTransferableF = 'When updating optional fields, separate three cases: omitted key (keep existing), explicit blank string (clear by omitting/deleting the property), and non-empty string (trim and preserve length/validation caps). Do not use truthy || or ? : checks that treat empty string as omitted.';
const noteCheckG = 'When updating optional fields, check property presence explicitly (value !== undefined) instead of truthiness: omitted keeps existing, blank clears by omitting the property, non-empty trims and enforces caps. Check 4 cases before finishing: omitted, empty/whitespace clear without own property, over-limit truncation on save/load, and malformed stored value.';
const noteStrongModelH = 'In strict TypeScript partial-update APIs, handle optional string fields via a shared normalizer (trim, cap max length, return undefined when blank) used in both write and load sanitization; on update, check options.field !== undefined (never truthiness) and omit the key from the returned object when normalized value is undefined.';

// All arms use TrialMem P1.6.3 compact projection (short DB refs C1..Cn) for fair format control
const armSpecs = [
  { id: 'A_no_memory', category: 'control', desc: 'No external memory', claims: [] },
  { id: 'B_original_two', category: 'baseline', desc: 'Original 2 storage notes (load + suspected preserve)', claims: [noteLoad, noteSuspect] },
  { id: 'C_without_suspect', category: 'ablation_drop', desc: 'Original set WITHOUT suspected claim (load note only)', claims: [noteLoad] },
  { id: 'D_only_suspect', category: 'ablation_only', desc: 'ONLY suspected claim (preserve omitted metadata)', claims: [noteSuspect] },
  { id: 'E_refined_boundary', category: 'diagnostic_repair', desc: 'Refined boundary claim (omitted vs explicit clear) + load note [diagnostic, not held-out]', claims: [noteLoad, noteRefinedBoundary] },
  { id: 'F_transferable_heuristic', category: 'transferable', desc: 'Domain-general transferable heuristic + load note', claims: [noteLoad, noteTransferableF] },
  { id: 'G_heuristic_with_check', category: 'transferable_check', desc: 'Domain-general heuristic with 4-case verification checklist + load note', claims: [noteLoad, noteCheckG] },
  { id: 'H_strong_model_lesson', category: 'strong_model', desc: 'Strong-model-authored TS partial-update lesson (no future diff) + load note', claims: [noteLoad, noteStrongModelH] },
];

const parent = resolve('.trialmem');
mkdirSync(parent, { recursive: true });
const runDir = mkdtempSync(join(parent, 'p17-intervention-'));
const traceBatchId = `p17-intervention-${new Date().toISOString().replace(/[:.]/g, '-')}`;

const format = {
  type: 'object',
  required: Object.keys(slots),
  properties: Object.fromEntries(Object.keys(slots).map(k => [k, { type: 'string' }])),
};
const options = { temperature: 0, seed: 17, num_ctx: 8192, num_predict: 1700 };

const generation = {
  experiment: 'P1.7a_causal_intervention',
  model: defaultModel,
  options,
  base,
  earlier,
  paths,
  slots,
  task,
  trace_batch_id: traceBatchId,
  armsMeta: {},
  rows: [],
};

console.log('Run directory:', runDir);

for (const spec of armSpecs) {
  // Build an isolated TrialMem store per arm and recall via P1.6.3 Scoped Lite compact projection
  const db = join(runDir, `${spec.id}.sqlite`);
  const store = new Store(db);
  let memoryBlock = '[]';
  let retrievalMeta = null;
  try {
    if (spec.claims.length) {
      const sc = store.createScope({ id: 'sc-storage', slug: 'storage', description: 'Optional metadata updates and load sanitization' });
      for (const [i, stmt] of spec.claims.entries()) {
        const c = store.call('commit_experience', {
          key: `claim/${i}`,
          claim: { kind: 'heuristic', statement: stmt, required: ['storage'] },
          episode: { source: `intervention/${spec.id}/${i}`, text: stmt },
          evidence: [{ episode: '$new', polarity: 'pro', why: 'Intervention condition' }],
          topic_ids: [sc.id],
        });
        store.review(c.claim_id, 1, 'supported', 'Condition seed');
      }
      const retriever = new HybridRetriever(store, null);
      const recalled = await retriever.recall({
        query: 'profile stored metadata optional field update save load',
        present: ['storage'],
        absent: [],
        topic_ids: [sc.id],
        format: 'compact',
        token_budget: 512,
        limit: 10,
      });
      memoryBlock = recalled.text;
      retrievalMeta = recalled;
    }
  } finally {
    store.close();
  }

  const prompt = `${task}\nSource snippets:\n${JSON.stringify(snippets)}\nExperience:\n${memoryBlock}`;
  generation.armsMeta[spec.id] = {
    category: spec.category,
    description: spec.desc,
    claim_count: spec.claims.length,
    memory_chars: memoryBlock.length,
    memory_block: memoryBlock,
  };

  if (!useOllama) {
    console.log(`${spec.id.padEnd(26)} | memChars=${String(memoryBlock.length).padStart(4)} | claims=${spec.claims.length}`);
    continue;
  }

  const tracer = new DiagnosticTracer(`${traceBatchId}/${spec.id}`);
  tracer.setManifest({ arm: spec.id, category: spec.category, model: defaultModel, options });
  tracer.setOriginalTask({ task, snippets });
  tracer.setRetrieval({ arm: spec.id, claims: spec.claims }, retrievalMeta, memoryBlock);

  const reqPayload = { model: defaultModel, options, prompt, format, stream: false };
  const resp = await fetch(`${ollamaUrl}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(600000),
    body: JSON.stringify(reqPayload),
  });
  if (!resp.ok) throw Error(await resp.text());
  const out = await resp.json();
  tracer.recordModelTurn(1, reqPayload, out, {
    prompt_tokens_actual: out.prompt_eval_count ?? null,
    output_tokens_actual: out.eval_count ?? null,
    done_reason: out.done_reason ?? null,
    eval_ms: out.eval_duration ? Number((out.eval_duration / 1e6).toFixed(1)) : null,
  });

  const row = {
    arm: spec.id,
    category: spec.category,
    prompt_tokens: out.prompt_eval_count,
    output_tokens: out.eval_count,
    eval_ms: out.eval_duration ? Number((out.eval_duration / 1e6).toFixed(1)) : null,
    stop: out.done_reason,
    raw: out.response,
    generated: false,
  };
  try {
    const edits = JSON.parse(out.response);
    const folder = join(runDir, spec.id);
    mkdirSync(folder, { recursive: true });
    for (const [file, path] of Object.entries(paths)) {
      const lines = [...contents[file]];
      for (const [slot, [target, start, end]] of Object.entries(slots).reverse()) {
        if (target !== file) continue;
        if (typeof edits[slot] !== 'string') throw Error(`Invalid replacement: ${slot}`);
        lines.splice(start - 1, end - start + 1, edits[slot]);
      }
      writeFileSync(join(folder, path.split('/').at(-1)), lines.join('\n'));
    }
    row.generated = true;
  } catch (err) {
    row.generated = false;
    row.error = err.message;
  }
  generation.rows.push(row);
  writeFileSync(join(runDir, 'generation.json'), JSON.stringify(generation, null, 2));
  console.log(`${spec.id.padEnd(26)} | ok=${row.generated} | in=${row.prompt_tokens} | out=${row.output_tokens} | evalMs=${row.eval_ms}`);
}

writeFileSync(join(runDir, 'generation.json'), JSON.stringify(generation, null, 2));
