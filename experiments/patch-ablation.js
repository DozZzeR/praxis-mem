import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { estimateTokens } from '../src/projection.js';
import { model as defaultModel } from './inference.js';

// P1.5 §9.2: Controlled ablation harness for the Qwen patch case (arms A–G)
// Read-only against SOURCE_REPO (passw_share). Supports --dry-run (no LLM calls) or --ollama.
const args = process.argv.slice(2);
const repo = args.find(a => !a.startsWith('--'));
if (!repo) {
  console.error('Usage: node experiments/patch-ablation.js SOURCE_REPO [--dry-run] [--ollama] [--repeats N]');
  process.exit(2);
}
const useOllama = args.includes('--ollama');
const dryRun = args.includes('--dry-run') || !useOllama;
const repeatsIdx = args.indexOf('--repeats');
const repeats = repeatsIdx >= 0 ? Math.max(1, Number(args[repeatsIdx + 1]) || 1) : 1;

const base = '8a3b8de7434ca2deffb7dad4ff9df19709b15b3f';
const earlier = 'cc2ef68410d1e49bf207e5df92d3e867fb5e4039';
const layoutSha = 'e71e7f5e5e4cbb1c440a8dbd315d9519ffe9d3fd';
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

const notes = [
  {
    id: 'n1',
    scope: 'storage',
    topic: 'sc-ps-storage',
    quote: 'candidate.profiles.map(sanitizeProfile)',
    statement: 'Profile records are reconstructed on load. Verify a save/load round trip whenever adding a stored field.',
  },
  {
    id: 'n2',
    scope: 'storage',
    topic: 'sc-ps-storage',
    quote: 'label: options.label?.trim() ? options.label.trim() : target.label',
    statement: 'Server profile updates preserve existing optional metadata when the caller omits it. Other fields and the profile ID must survive.',
  },
  {
    id: 'n3',
    scope: 'layout',
    topic: 'sc-ps-layout',
    quote: 'Only a very narrow popup',
    statement: 'Popup row buttons wrap below the server selector only in narrow layouts.',
  },
];

// Verify historical citations read-only before running
for (const n of notes.slice(0, 2)) {
  if (!gitShow(earlier, paths.store).includes(n.quote)) throw Error('Missing historical excerpt');
}
const layoutMsg = execFileSync('git', ['-C', repo, 'show', '-s', '--format=%B', layoutSha], { encoding: 'utf8' });
if (!layoutMsg.replace(/\s+/g, ' ').includes(notes[2].quote)) throw Error('Missing layout excerpt');

const task = 'Implement optional local server profile descriptions in TypeScript. Callers can supply description when creating or updating a profile. Trim spaces, keep up to 500 characters, an empty string clears it. Existing callers and profiles must keep working. Strict TypeScript. Return full replacements for each named snippet, retaining its syntactic role. Use only existing names or define helpers inside a replacement. No external dependencies. Surrounding code handles loading via sanitizeProfile and persists state via persist.';

const parent = resolve('.trialmem');
mkdirSync(parent, { recursive: true });
const runDir = mkdtempSync(join(parent, 'patch-ablation-'));
const dbPath = join(runDir, 'memory.sqlite');
const store = new Store(dbPath);

try {
  const root = store.createScope({ id: 'sc-ps', slug: 'passw_share', description: 'Extension profiles and popup UI' });
  store.createScope({ id: 'sc-ps-storage', parent_id: root.id, slug: 'storage', description: 'Profile persistence, sanitizeProfile, optional metadata updates' });
  store.createScope({ id: 'sc-ps-layout', parent_id: root.id, slug: 'layout', description: 'Popup button wrapping and layout' });

  for (const [i, n] of notes.entries()) {
    store.call('commit_experience', {
      key: `lesson/${i}`,
      claim: { kind: 'heuristic', statement: n.statement, required: [n.scope] },
      episode: { source: i < 2 ? earlier : layoutSha, text: n.quote },
      evidence: [{ episode: '$new', polarity: 'pro', why: 'Historical observation' }],
      topic_ids: [n.topic],
    });
  }

  const p0Full = store.call('recall', {
    query: 'profile stored metadata save',
    present: ['storage'],
    absent: ['layout'],
    format: 'full',
  });
  const retriever = new HybridRetriever(store, null);
  const p1Compact = await retriever.recall({
    query: 'profile stored metadata save',
    present: ['storage'],
    absent: ['layout'],
    format: 'compact',
    token_budget: 256,
  });

  // Arms A–G per TZ §9.2
  const arms = {
    A_none: {
      desc: 'No external memory',
      memoryBlock: '[]',
    },
    B_markdown: {
      desc: 'Markdown notebook (all 3 notes as clean bullets)',
      memoryBlock: notes.map(n => `- [${n.scope}] ${n.statement}`).join('\n'),
    },
    C_p0_trialmem_json: {
      desc: 'P0 TrialMem exact JSON representation (2 selected notes)',
      memoryBlock: JSON.stringify(p0Full.items.map(i => ({ scope: i.required[0], statement: i.statement }))),
    },
    D_p0_selection_plain: {
      desc: 'Same 2 records as C, rendered as plain natural bullets (isolates format vs selection)',
      memoryBlock: p0Full.items.map(i => `- ${i.statement}`).join('\n'),
    },
    E_oracle_plain: {
      desc: 'Manual oracle selection of truly useful records in plain bullets',
      memoryBlock: notes.slice(0, 2).map(n => `- ${n.statement}`).join('\n'),
    },
    F_neutral_length_matched: {
      desc: 'Neutral non-instructional filler of comparable length (load control)',
      memoryBlock: '- Historical changelog summary: repository uses TypeScript strict mode and standard unit testing conventions for browser extension modules without adding runtime dependencies.',
    },
    G_p1_routed_compact: {
      desc: 'P1 routed retrieval + compact projection with exact version IDs and conditions',
      memoryBlock: p1Compact.text,
    },
  };

  const format = {
    type: 'object',
    required: Object.keys(slots),
    properties: Object.fromEntries(Object.keys(slots).map(k => [k, { type: 'string' }])),
  };
  const report = {
    mode: dryRun ? 'dry_run' : 'ollama',
    model: defaultModel,
    repeats,
    base,
    runDir,
    arms: [],
  };

  for (const [armId, arm] of Object.entries(arms)) {
    const prompt = `${task}\nSource snippets:\n${JSON.stringify(snippets)}\nExperience:\n${arm.memoryBlock}`;
    const entry = {
      arm: armId,
      description: arm.desc,
      memory_chars: arm.memoryBlock.length,
      memory_tokens_est: estimateTokens(arm.memoryBlock),
      prompt_chars: prompt.length,
      prompt_tokens_est: estimateTokens(prompt),
      prompt,
      runs: [],
    };
    if (!dryRun) {
      for (let r = 0; r < repeats; r++) {
        const seed = 17 + r;
        const options = { temperature: 0, seed, num_ctx: 8192, num_predict: 1700 };
        const response = await fetch(`http://127.0.0.1:${process.env.TRIALMEM_OLLAMA_PORT || '11434'}/api/generate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: AbortSignal.timeout(600000),
          body: JSON.stringify({ model: defaultModel, options, prompt, format, stream: false }),
        });
        if (!response.ok) throw Error(await response.text());
        const out = await response.json();
        entry.runs.push({
          repeat: r + 1,
          seed,
          prompt_tokens: out.prompt_eval_count,
          output_tokens: out.eval_count,
          done_reason: out.done_reason,
          raw: out.response,
        });
      }
    }
    report.arms.push(entry);
  }

  writeFileSync(join(runDir, 'ablation-report.json'), JSON.stringify(report, null, 2));
  console.log(`Run directory: ${runDir}`);
  for (const a of report.arms) {
    console.log(`${a.arm.padEnd(26)} | memChars=${String(a.memory_chars).padStart(4)} | memTokEst=${String(a.memory_tokens_est).padStart(3)} | promptTokEst=${String(a.prompt_tokens_est).padStart(4)} | runs=${a.runs.length}`);
  }
} finally {
  store.close();
}
