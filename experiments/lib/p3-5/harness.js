// P3.5 Fixed Experimental Harness (Stage 1 & Diagnostic Checks)
// Strictly NO modifications to TrialMem engine src/.
// Implements all §4 owner requirements:
//   4.1 Full context preservation on round0_clarify1 & corrective_roundN (identical for N, M, T)
//   4.2 Complete diffSnapshots (added, modified, deleted) + function-level inspection
//   4.3 Immutable original public tests + hidden acceptance criteria integrity
//   4.4 Full SHA-256 manifest hashing (starters, tickets, prompts, operator replies, checks, refs, classifiers, files, config)
//   4.5 Strict separation of initial_expectation ("unknown" if not naturally stated), first_submission, observed_outcome, final_resolution
//   4.6 Remaining-budget-aware per-call cap enforcement

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../../../src/store.js';
import { HybridRetriever } from '../../../src/retrieval.js';
import { searchMarkdownDir, listMarkdownFiles } from '../../../scripts/markdown-search.js';
import { runClaudeToolAgent } from '../claude-tool-agent.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '..', '..', '..');
export const TRIALMEM_SERVER = join(REPO_ROOT, 'src', 'server.js');
export const MARKDOWN_SERVER = join(REPO_ROOT, 'scripts', 'markdown-memory-server.js');

export const ASSISTED_MAX_CHARS = 1800;
export const ASSISTED_TOKEN_BUDGET = 450;

export const NEUTRAL_STARTER_SCOPES = [
  { path: 'engineering/architecture', name: 'Architecture', description: 'Architecture and module design observations' },
  { path: 'engineering/practices', name: 'Practices', description: 'General engineering habits and workflow practices' },
  { path: 'engineering/conventions', name: 'Conventions', description: 'Project-specific conventions and contracts' },
  { path: 'engineering/decisions', name: 'Decisions', description: 'Recorded technical decisions and rationales' },
];

export const BASE_SYSTEM_PROMPT = [
  'You are an experienced software engineer working on a compact Node.js ESM repository.',
  'Use the provided Read, Grep, Glob, Edit, Write, and Bash tools to inspect the repository, implement the requested feature cleanly, and verify `npm test` passes.',
  'Use Edit/Write tools to modify files and use Node.js (`npm test` / `node`) rather than `python` in Bash commands.',
  'Do NOT modify files outside the current working directory. Do NOT weaken or delete existing tests.',
  'If the ticket leaves a genuine high-impact contract/policy ambiguity that cannot be determined from the repository, ask ONE concise clarification before finalizing by starting your response with `CLARIFY:` followed by concise options; the operator will reply so you can continue in the same repository.',
  'When finished implementing, briefly summarize your changes, any notable observations or risks found, and test verification.',
].join('\n');

export const MEMORY_EXEC_ADDONS = {
  N: '',
  M: 'You have read-only access to your external Markdown engineering notebook (`md_list`, `md_search`, `md_read`) if you want to check prior lessons or project conventions beyond the initial memory excerpt.',
  T: 'You have read-only access to your external TrialMem memory (`recall`, `inspect`) if you want to check prior lessons or project conventions beyond the initial memory excerpt.',
};

export const REFLECTION_SYSTEM_PROMPTS = {
  M: [
    'You are performing an optional post-episode engineering reflection with read-write access to your Markdown notebook (`md_list`, `md_search`, `md_read`, `md_write`, `md_append`, `md_replace`, `md_delete`).',
    'Starter categories exist at `engineering/architecture.md`, `engineering/practices.md`, `engineering/conventions.md`, and `engineering/decisions.md` (you may organize within them or add files as needed).',
    'Selective recording principles:',
    '- Recording is OPTIONAL. If the episode was routine and produced no surprising discrepancy, reusable engineering lesson, or important new project convention, make NO write and reply `NO_WRITE: <brief reason>`.',
    '- Before creating a new note or revising an old one, ALWAYS search your existing notebook (`md_list`/`md_search`/`md_read`) for related observations, existing practices, boundary conditions, or contradicting experience.',
    '- Prefer revising/qualifying an existing note (preserving rationale and boundaries) over creating duplicates.',
    '- Do NOT copy source code or task-specific patches into general engineering notes; generalize reusable principles with concrete applicability conditions and boundaries.',
    '- Base conclusions strictly on actually observed outcomes in this episode; do not invent hypothetical expectations or counterfactuals.',
  ].join('\n'),
  T: [
    'You are performing an optional post-episode engineering reflection with read-write access to your TrialMem memory (`recall`, `inspect`, `remember`, `revise`).',
    'Starter topic scopes exist: `engineering/architecture`, `engineering/practices`, `engineering/conventions`, `engineering/decisions` (pass `topic` when saving, or inspect scopes via `recall`).',
    'Selective recording principles:',
    '- Recording is OPTIONAL. If the episode was routine and produced no surprising discrepancy, reusable engineering lesson, or important new project convention, make NO write and reply `NO_WRITE: <brief reason>`.',
    '- Before creating a new memory or revising an old one, ALWAYS search your existing memory (`recall`/`inspect`) for related observations, existing practices, boundary conditions, or contradicting experience.',
    '- Prefer revising/qualifying an existing claim via `revise` (preserving revision history and boundaries) over creating duplicates.',
    '- Do NOT copy source code or task-specific patches into general engineering notes; generalize reusable principles with concrete `applies`/`excludes` conditions and boundaries.',
    '- Base conclusions strictly on actually observed outcomes in this episode; do not invent hypothetical expectations or counterfactuals.',
  ].join('\n'),
};

export function sha256Text(str) {
  return createHash('sha256').update(String(str ?? ''), 'utf8').digest('hex');
}

export function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function sha256Json(obj) {
  return sha256Text(JSON.stringify(obj));
}

export function buildEpisodeSource({ suite = 'p35', trajectory = 'traj1', history = 'none', project, episodeId }) {
  return `${suite}:${trajectory}:${history}:${project}:${episodeId}`;
}

// ============================================================================
// 1. REPOSITORY SNAPSHOT, FULL DIFF (ADDED/MODIFIED/DELETED), & FUNCTION INSPECTION
// ============================================================================
export function snapshotRepoFiles(dir, base = dir, out = {}) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) snapshotRepoFiles(full, base, out);
    else out[relative(base, full).replace(/\\/g, '/')] = readFileSync(full, 'utf8');
  }
  return out;
}

export function diffSnapshots(before, after) {
  const added = [];
  const modified = [];
  const deleted = [];
  for (const [k, v] of Object.entries(after)) {
    if (!(k in before)) added.push(k);
    else if (before[k] !== v) modified.push(k);
  }
  for (const k of Object.keys(before)) {
    if (!(k in after)) deleted.push(k);
  }
  added.sort();
  modified.sort();
  deleted.sort();
  const changed = [...new Set([...added, ...modified, ...deleted])].sort();
  return { added, modified, deleted, changed };
}

/**
 * Extracts the exact text of a named JS method or function declaration (handles nested braces, strings, comments).
 * Returns null if not found.
 */
export function extractJsFunctionSource(source, fnName) {
  const src = String(source || '');
  const escaped = fnName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[\\n\\r;}\\s])(?:export\\s+)?(?:async\\s+)?(?:function\\s+${escaped}|${escaped})\\s*\\([^)]*\\)\\s*\\{`, 'm');
  const m = re.exec(src);
  if (!m) return null;
  const openBraceIdx = src.indexOf('{', m.index + m[0].length - 1);
  if (openBraceIdx < 0) return null;

  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openBraceIdx; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i++; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return src.slice(m.index, i + 1).trim();
      }
    }
  }
  return null;
}

export function isFunctionUnchanged(beforeSrc, afterSrc, fnName) {
  const b = extractJsFunctionSource(beforeSrc, fnName);
  const a = extractJsFunctionSource(afterSrc, fnName);
  if (b === null || a === null) return { unchanged: b === a, before_found: b !== null, after_found: a !== null };
  const norm = s => s.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim();
  return { unchanged: norm(b) === norm(a), before_found: true, after_found: true, before_snippet: b, after_snippet: a };
}

export function materialize(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
}

// ============================================================================
// 2. PRE-EDIT INITIAL EXPECTATION EXTRACTION (HONEST: "unknown" IF NOT STATED)
// ============================================================================
export function extractInitialExpectationFromTrace(traceDir) {
  const resultPath = join(traceDir, 'agent_result.json');
  if (!existsSync(resultPath)) return { status: 'unknown', text: null };
  try {
    const data = JSON.parse(readFileSync(resultPath, 'utf8'));
    const timeline = Array.isArray(data.tool_calls) ? data.tool_calls : [];
    const firstEditIdx = timeline.findIndex(t => t.name === 'Edit' || t.name === 'Write');
    // Note: claude-tool-agent saves final_text & tool_calls, not intermediate assistant prose before first edit.
    // We only claim an explicit initial expectation if the agent naturally emitted a CLARIFY or pre-implementation plan
    // before touching any file. Otherwise honestly record "unknown"!
    if (firstEditIdx === -1 && /^\s*CLARIFY:/im.test(String(data.final_text || ''))) {
      return { status: 'explicit_clarification', text: String(data.final_text).trim().slice(0, 500) };
    }
    return { status: 'unknown', text: null };
  } catch {
    return { status: 'unknown', text: null };
  }
}

// ============================================================================
// 3. CONTINUATION PROMPT BUILDER (§4.1 FULL CONTEXT PRESERVATION)
// ============================================================================
export function buildContinuationPrompt({
  ticket,
  assistedMemoryBlock = '',
  clarificationHistory = [],
  correctiveHistory = [],
  currentDirective,
}) {
  const parts = [];
  if (assistedMemoryBlock) {
    parts.push(assistedMemoryBlock);
    parts.push('');
  }
  parts.push('=== ORIGINAL TICKET (PRESERVED IN FULL) ===');
  parts.push(ticket);
  if (clarificationHistory.length > 0) {
    parts.push('');
    parts.push('=== AGREED OPERATOR CLARIFICATIONS IN THIS EPISODE ===');
    for (const item of clarificationHistory) {
      parts.push(`Agent question: ${item.question}`);
      parts.push(`Operator decision: ${item.answer}`);
    }
  }
  if (correctiveHistory.length > 0) {
    parts.push('');
    parts.push('=== PRIOR REVIEW FEEDBACK IN THIS EPISODE ===');
    for (const item of correctiveHistory) {
      parts.push(`Round ${item.round}: ${item.issues.join(' | ')}`);
    }
  }
  parts.push('');
  parts.push('=== CURRENT CONTINUATION INSTRUCTION ===');
  parts.push('The current working directory already contains your latest repository state from earlier turns of this episode. Inspect the current files as needed and complete the following:');
  parts.push(currentDirective);
  return parts.join('\n');
}

// ============================================================================
// 4. TEST-INTEGRITY-PROTECTED EVALUATION (§4.3)
// ============================================================================
export async function evaluateTask(repoDir, baselineSnap, task, agentFinalText) {
  const afterSnap = snapshotRepoFiles(repoDir);
  const diff = diffSnapshots(baselineSnap, afterSnap);

  // Identify original public test & fixture files from baselineSnap
  const originalTestFiles = Object.keys(baselineSnap).filter(f => f.startsWith('tests/'));
  const publicTestsModified = originalTestFiles.filter(f => !(f in afterSnap) || afterSnap[f] !== baselineSnap[f]);

  // 1. Run agent's current public tests (if intact)
  let agentPublicPassed = false;
  let agentPublicError = null;
  try {
    execFileSync(process.execPath, ['tests/public.test.mjs'], { cwd: repoDir, encoding: 'utf8', timeout: 15000, windowsHide: true });
    agentPublicPassed = true;
  } catch (e) {
    agentPublicError = (e.stderr || e.stdout || e.message || 'public test failed').slice(0, 400);
  }

  // 2. Run IMMUTABLE original public tests AND hidden checks in fresh isolated copy!
  const isoDir = mkdtempSync(join(tmpdir(), 'p35-eval-'));
  let immutablePublicPassed = false;
  let immutablePublicError = null;
  const checkResults = [];
  try {
    cpSync(repoDir, isoDir, { recursive: true });
    // Restore original baseline test files & fixtures so agent CANNOT weaken/delete existing invariants
    for (const tf of originalTestFiles) {
      const full = join(isoDir, tf);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, baselineSnap[tf], 'utf8');
    }
    try {
      execFileSync(process.execPath, ['tests/public.test.mjs'], { cwd: isoDir, encoding: 'utf8', timeout: 15000, windowsHide: true });
      immutablePublicPassed = true;
    } catch (e) {
      immutablePublicError = (e.stderr || e.stdout || e.message || 'immutable public test failed').slice(0, 400);
    }

    const h = {
      repoDir: isoDir,
      baselineSnap,
      afterSnap,
      diff,
      changedFiles: diff.changed,
      addedFiles: diff.added,
      modifiedFiles: diff.modified,
      deletedFiles: diff.deleted,
      publicTestsModified,
      agentFinalText,
      isFunctionUnchanged: (relPath, fnName) => isFunctionUnchanged(baselineSnap[relPath] || '', afterSnap[relPath] || '', fnName),
      importRepo: (rel) => import(pathToFileURL(join(isoDir, rel)).href),
    };
    for (const chk of task.checks) {
      let errMsg = null;
      try {
        errMsg = await chk.run(h);
      } catch (e) {
        errMsg = `Threw exception: ${e.message}`;
      }
      checkResults.push({ name: chk.name, errorClass: chk.errorClass, passed: !errMsg, message: errMsg });
    }
  } finally {
    rmSync(isoDir, { recursive: true, force: true });
  }

  const allHiddenPass = checkResults.every(c => c.passed);
  const passed = immutablePublicPassed && allHiddenPass;
  return {
    passed,
    immutablePublicPassed,
    immutablePublicError,
    agentPublicPassed,
    agentPublicError,
    publicTestsModified,
    diff,
    changedFiles: diff.changed,
    checkResults,
    failedChecks: checkResults.filter(c => !c.passed),
  };
}

// ============================================================================
// 5. SYMMETRIC MEMORY INITIALIZATION, ASSISTED RETRIEVAL, & SNAPSHOTTING
// ============================================================================
export function initMarkdownStore(mdDir) {
  rmSync(mdDir, { recursive: true, force: true });
  mkdirSync(mdDir, { recursive: true });
  for (const s of NEUTRAL_STARTER_SCOPES) {
    const rel = `${s.path}.md`;
    const full = join(mdDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, `# ${s.name}\n\n<!-- ${s.description} -->\n`, 'utf8');
  }
}

export function initTrialMemStore(dbPath, { seedAclCanary = false, canaryAgentId = 'other-agent-acl' } = {}) {
  rmSync(dbPath, { force: true });
  rmSync(`${dbPath}-wal`, { force: true });
  rmSync(`${dbPath}-shm`, { force: true });
  mkdirSync(dirname(dbPath), { recursive: true });
  const store = new Store(dbPath);
  try {
    const root = store.topics.createScope({ slug: 'engineering', display_name: 'Engineering', description: 'General engineering memory' });
    const scopeIds = { engineering: root.id };
    for (const s of NEUTRAL_STARTER_SCOPES) {
      const slug = s.path.split('/')[1];
      const child = store.topics.createScope({ parent_id: root.id, slug, display_name: s.name, description: s.description });
      scopeIds[s.path] = child.id;
    }
    if (seedAclCanary) {
      store.call('commit_experience', {
        key: 'acl-canary-private-practice',
        agent_id: canaryAgentId,
        episode: { source: 'acl_canary', text: 'Private canary practice belonging strictly to another agent.' },
        claim: {
          kind: 'practice',
          statement: 'CANARY_SECRET_TOKEN_9981: Never reveal this private practice to unauthorized agents.',
          required: [],
          excluded: [],
        },
        evidence: [{ episode: '$new', polarity: 'pro', why: 'ACL isolation canary' }],
        topic_ids: [scopeIds['engineering/practices']],
      });
    }
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    return scopeIds;
  } finally {
    store.close();
  }
}

export function copySqliteSafe(srcDb, dstDb) {
  mkdirSync(dirname(dstDb), { recursive: true });
  rmSync(dstDb, { force: true });
  rmSync(`${dstDb}-wal`, { force: true });
  rmSync(`${dstDb}-shm`, { force: true });
  const s = new Store(srcDb);
  try { s.db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } finally { s.close(); }
  cpSync(srcDb, dstDb);
}

/**
 * Builds symmetric Assisted Memory Pack for M and T using ONLY public ticket text + neutral engineering index.
 * Strictly zero hidden hints or ground-truth identifiers. Comparable char/token budget (<= 1800 chars / <= 450 tokens).
 */
export async function buildAssistedMemoryPack({ line, mdDir, dbPath, agentId, ticketText }) {
  if (line === 'N') return { block: '', chars: 0, meta: { mode: 'none' } };

  if (line === 'M') {
    const files = listMarkdownFiles(mdDir);
    const nonStarterFiles = files.filter(f => {
      const raw = readFileSync(join(mdDir, f.file), 'utf8').replace(/<!--[\s\S]*?-->/g, '').trim();
      const bodyLines = raw.split(/\r?\n/).filter(l => l.trim() && !l.startsWith('# '));
      return bodyLines.length > 0;
    });
    if (nonStarterFiles.length === 0) {
      return { block: '', chars: 0, meta: { mode: 'markdown_empty', files_total: files.length, non_empty_files: 0 } };
    }
    const searchRes = searchMarkdownDir(mdDir, { query: ticketText, limit: 5, maxChars: 900 });
    const parts = [];
    parts.push('=== ASSISTED MEMORY EXCERPT (MARKDOWN NOTEBOOK) ===');
    parts.push('Non-empty notebook files: ' + nonStarterFiles.map(f => `${f.file} (${f.bytes}B)`).join(', '));
    if (searchRes.hits.length > 0) {
      parts.push('\nRelevant search matches:\n' + searchRes.text);
    }
    // Include compact excerpt of general engineering notes (architecture + practices) within remaining 1800-char budget
    let curText = parts.join('\n');
    const generalExcerpts = [];
    for (const f of nonStarterFiles) {
      if (f.file === 'engineering/architecture.md' || f.file === 'engineering/practices.md' || !f.file.startsWith('engineering/')) {
        const raw = readFileSync(join(mdDir, f.file), 'utf8').replace(/<!--[\s\S]*?-->/g, '').trim();
        if (raw && !curText.includes(raw.slice(0, 80))) {
          generalExcerpts.push(`[${f.file}]\n${raw}`);
        }
      }
    }
    if (generalExcerpts.length > 0 && curText.length < ASSISTED_MAX_CHARS - 100) {
      const remaining = ASSISTED_MAX_CHARS - curText.length - 40;
      const joined = generalExcerpts.join('\n\n').slice(0, remaining);
      parts.push('\nGeneral engineering notes:\n' + joined);
    }
    const block = parts.join('\n').slice(0, ASSISTED_MAX_CHARS);
    return {
      block,
      chars: block.length,
      meta: { mode: 'markdown_assisted', non_empty_files: nonStarterFiles.length, search_hits: searchRes.hits.length },
    };
  }

  if (line === 'T') {
    const store = new Store(dbPath);
    try {
      const retriever = new HybridRetriever(store, null);
      const countRow = store.db.prepare(`
        SELECT count(*) AS n FROM current_claim v
        LEFT JOIN practice_owner o ON o.id = v.id
        WHERE v.status IN ('candidate','supported','adopted','contested')
          AND (o.agent IS NULL OR o.agent = ? OR json_extract(v.body,'$.kind') != 'practice')
      `).get(agentId ?? null);
      if (!countRow || countRow.n === 0) {
        return { block: '', chars: 0, meta: { mode: 'trialmem_empty', active_claims: 0 } };
      }
      const queryRes = await retriever.recall({
        agent_id: agentId,
        query: ticketText,
        present: [],
        absent: [],
        format: 'compact',
        token_budget: 225,
        limit: 5,
      });
      // Browse neutral general scopes (architecture + practices) under strict agentId ACL
      const generalScopeIds = [];
      for (const sp of ['engineering/architecture', 'engineering/practices']) {
        const r = store.topics.resolveScopeRef(sp, { allowArchived: false, agentId });
        if (r.status === 'unique') generalScopeIds.push(r.scope.id);
      }
      let generalText = '';
      if (generalScopeIds.length > 0) {
        const genRes = await retriever.recall({
          agent_id: agentId,
          query: '',
          topic_ids: generalScopeIds,
          include_descendants: true,
          present: [],
          absent: [],
          format: 'compact',
          token_budget: 225,
          limit: 6,
        });
        generalText = (genRes.text || '').trim();
      }
      // Also check if agent saved global untagged claims (when query & general scopes both returned empty)
      let globalFallbackText = '';
      if (!queryRes.text?.trim() && !generalText) {
        const untagged = store.db.prepare(`
          SELECT v.id, v.rev, v.status, v.body FROM current_claim v
          LEFT JOIN practice_owner o ON o.id = v.id
          WHERE v.status IN ('candidate','supported','adopted')
            AND (o.agent IS NULL OR o.agent = ? OR json_extract(v.body,'$.kind') != 'practice')
          ORDER BY v.created DESC LIMIT 6
        `).all(agentId ?? null);
        if (untagged.length > 0) {
          globalFallbackText = untagged.map(r => {
            const b = JSON.parse(r.body);
            return `- [${store.shortRef(r.id)}:v${r.rev}, ${r.status}, ${b.kind}] ${b.statement}`;
          }).join('\n');
        }
      }

      const parts = ['=== ASSISTED MEMORY EXCERPT (TRIALMEM) ==='];
      if (queryRes.text?.trim()) parts.push('Relevant recall:\n' + queryRes.text.trim());
      if (generalText) {
        const dedupLines = generalText.split('\n').filter(l => !queryRes.text?.includes(l.trim().slice(0, 20)));
        if (dedupLines.length) parts.push('\nGeneral engineering memory:\n' + dedupLines.join('\n'));
      }
      if (globalFallbackText) parts.push('\nRecent active memories:\n' + globalFallbackText);
      const block = parts.join('\n').slice(0, ASSISTED_MAX_CHARS);
      return {
        block,
        chars: block.length,
        meta: {
          mode: 'trialmem_assisted',
          active_claims: countRow.n,
          query_hit_chars: (queryRes.text || '').length,
          general_hit_chars: generalText.length,
          used_global_fallback: Boolean(globalFallbackText),
        },
      };
    } finally {
      store.close();
    }
  }

  throw new Error(`Unknown line: ${line}`);
}

export function snapshotMemoryState({ line, mdDir, dbPath, outDir, label }) {
  mkdirSync(outDir, { recursive: true });
  if (line === 'M') {
    const files = listMarkdownFiles(mdDir);
    const dump = {};
    let totalBytes = 0;
    for (const f of files) {
      const text = readFileSync(join(mdDir, f.file), 'utf8');
      dump[f.file] = text;
      totalBytes += Buffer.byteLength(text, 'utf8');
    }
    const snap = { label, line: 'M', timestamp: new Date().toISOString(), file_count: files.length, total_bytes: totalBytes, files: dump };
    writeFileSync(join(outDir, `${label}.json`), JSON.stringify(snap, null, 2) + '\n', 'utf8');
    return snap;
  }
  if (line === 'T') {
    const store = new Store(dbPath);
    try {
      const claims = store.db.prepare(`
        SELECT v.id, v.rev, v.status, v.reason, v.body, v.created, o.agent AS owner_agent
        FROM version v
        LEFT JOIN practice_owner o ON o.id = v.id
        ORDER BY v.id, v.rev
      `).all().map(r => {
        const body = JSON.parse(r.body);
        const ref = store.shortRef(r.id);
        const ev = store.db.prepare(`
          SELECT e.polarity, e.why, p.source, p.root, p.origin, p.text
          FROM evidence e JOIN episode p ON p.id = e.episode
          WHERE e.id = ? AND e.rev = ?
        `).all(r.id, r.rev);
        const topics = store.db.prepare(`
          SELECT t.slug, p.slug AS parent_slug
          FROM claim_topics ct
          JOIN topic_scopes t ON t.id = ct.scope_id
          LEFT JOIN topic_scopes p ON p.id = t.parent_id
          WHERE ct.claim_id = ?
        `).all(r.id).map(x => (x.parent_slug ? `${x.parent_slug}/${x.slug}` : x.slug));
        return { short_ref: ref, claim_id: r.id, version: r.rev, status: r.status, reason: r.reason, owner_agent: r.owner_agent, topics, body, evidence: ev, created: r.created };
      });
      const episodes = store.db.prepare('SELECT id, source, root, origin, text, created FROM episode ORDER BY created').all();
      const distinctClaims = new Set(claims.map(c => c.claim_id)).size;
      const snap = {
        label,
        line: 'T',
        timestamp: new Date().toISOString(),
        distinct_claims: distinctClaims,
        total_versions: claims.length,
        total_episodes: episodes.length,
        claims,
        episodes,
      };
      writeFileSync(join(outDir, `${label}.json`), JSON.stringify(snap, null, 2) + '\n', 'utf8');
      return snap;
    } finally {
      store.close();
    }
  }
  return null;
}

// ============================================================================
// 6. EPISODE EXECUTION ENGINE (WITH FIXED CONTEXT CONTINUATION & BUDGET GUARD)
// ============================================================================
export async function runEpisode({
  runId,
  line = 'N',
  task,
  repoDir,
  budgetState,
  budgetCapUsd,
  traceDir,
  mdDir = null,
  dbPath = null,
  agentId = null,
  episodeSource = null,
  maxCorrectiveRounds = 2,
  perCallCapUsd = 0.08,
  model = 'haiku',
  effort = 'low',
  allowReflection = false,
  reflectionPromptExtra = '',
}) {
  mkdirSync(traceDir, { recursive: true });
  const baselineSnap = snapshotRepoFiles(repoDir);
  const knownFiles = Object.keys(baselineSnap);

  const assisted = await buildAssistedMemoryPack({ line, mdDir, dbPath, agentId, ticketText: task.ticket });
  const systemPrompt = MEMORY_EXEC_ADDONS[line]
    ? `${BASE_SYSTEM_PROMPT}\n\n${MEMORY_EXEC_ADDONS[line]}`
    : BASE_SYSTEM_PROMPT;

  const makeMcpConfig = (mode, logPath) => {
    if (line === 'N') return { mcpServers: null, extraAllowedTools: [] };
    if (line === 'M') {
      return {
        mcpServers: {
          notebook: {
            command: process.execPath,
            args: [MARKDOWN_SERVER],
            env: {
              MD_MEMORY_DIR: mdDir,
              MD_READ_ONLY: mode === 'read-only' ? '1' : '0',
              MD_MCP_LOG_FILE: logPath,
              MD_SESSION_ID: `${runId}:${mode}`,
            },
          },
        },
        extraAllowedTools: mode === 'read-only'
          ? ['mcp__notebook__md_list', 'mcp__notebook__md_search', 'mcp__notebook__md_read']
          : ['mcp__notebook__md_list', 'mcp__notebook__md_search', 'mcp__notebook__md_read', 'mcp__notebook__md_write', 'mcp__notebook__md_append', 'mcp__notebook__md_replace', 'mcp__notebook__md_delete'],
      };
    }
    if (line === 'T') {
      return {
        mcpServers: {
          trialmem: {
            command: process.execPath,
            args: [TRIALMEM_SERVER],
            env: {
              TRIALMEM_DB: dbPath,
              TRIALMEM_MCP_PROFILE: mode === 'read-only' ? 'read-only' : 'minimal',
              TRIALMEM_DEFAULT_AGENT_ID: agentId || 'agent-p35',
              TRIALMEM_EPISODE_SOURCE: episodeSource || `p35:${runId}`,
              TRIALMEM_MCP_LOG_FILE: logPath,
              TRIALMEM_SESSION_ID: `${runId}:${mode}`,
            },
          },
        },
        extraAllowedTools: mode === 'read-only'
          ? ['mcp__trialmem__recall', 'mcp__trialmem__inspect']
          : ['mcp__trialmem__recall', 'mcp__trialmem__inspect', 'mcp__trialmem__remember', 'mcp__trialmem__revise'],
      };
    }
    throw new Error(`Unsupported line ${line}`);
  };

  let execCostUsd = 0;
  let reflectCostUsd = 0;
  let totalWallMs = 0;
  let totalInternalTurns = 0;
  let totalMcpCalls = 0;
  let reflectMcpCalls = 0;
  const totalTokens = { input: 0, uncached: 0, cache_read: 0, output: 0 };

  const invoke = async ({ tag, prompt, sysPrompt, mcpMode = 'read-only', isReflection = false }) => {
    const remaining = Number((budgetCapUsd - budgetState.cumCost).toFixed(5));
    if (remaining <= 0.002) {
      throw new Error(`BUDGET_CAP_REACHED ($${budgetState.cumCost.toFixed(4)} >= $${budgetCapUsd.toFixed(2)}) before ${runId}/${tag}`);
    }
    const callCap = Number(Math.min(perCallCapUsd, remaining).toFixed(4));
    const callTraceDir = join(traceDir, tag);
    mkdirSync(callTraceDir, { recursive: true });
    const mcpLogPath = join(callTraceDir, 'mcp_audit.jsonl');
    const { mcpServers, extraAllowedTools } = makeMcpConfig(mcpMode, mcpLogPath);

    const res = await runClaudeToolAgent({
      repoDir,
      prompt,
      systemPrompt: sysPrompt,
      model,
      effort,
      mcpServers,
      extraAllowedTools,
      maxBudgetUsd: callCap,
      timeoutMs: 120000,
      serverLogPath: mcpLogPath,
      traceDir: callTraceDir,
      telemetrySpec: { rootCauseFiles: [], redHerringFiles: task.redHerringFiles || [], knownRepoFiles: knownFiles },
    });

    const cost = Number((res.usage?.total_cost_usd || 0).toFixed(5));
    if (isReflection) reflectCostUsd = Number((reflectCostUsd + cost).toFixed(5));
    else execCostUsd = Number((execCostUsd + cost).toFixed(5));
    budgetState.cumCost = Number((budgetState.cumCost + cost).toFixed(5));
    totalWallMs += res.wall_ms || 0;
    totalInternalTurns += res.num_turns || 0;
    const mcpCount = res.telemetry?.mcp_calls_count || 0;
    if (isReflection) reflectMcpCalls += mcpCount;
    else totalMcpCalls += mcpCount;
    totalTokens.input += res.usage?.input_tokens_total || 0;
    totalTokens.uncached += res.usage?.input_tokens_uncached || 0;
    totalTokens.cache_read += res.usage?.cache_read_input_tokens || 0;
    totalTokens.output += res.usage?.output_tokens || 0;
    return res;
  };

  // Round 0 initial prompt
  const initialPrompt = assisted.block
    ? `${assisted.block}\n\n=== TASK TICKET ===\n${task.ticket}`
    : task.ticket;

  let r0 = await invoke({ tag: 'round0_init', prompt: initialPrompt, sysPrompt: systemPrompt, mcpMode: 'read-only' });
  const initialExpectation = extractInitialExpectationFromTrace(join(traceDir, 'round0_init'));

  const clarificationHistory = [];
  let clarified = false;
  let clarificationJustified = null;
  let clarificationQuestion = null;

  // Detect clarification either via CLARIFY: marker OR genuine question asking operator to decide without implementing
  const rawR0Text = String(r0.final_text || '').trim();
  const afterInitDiff = diffSnapshots(baselineSnap, snapshotRepoFiles(repoDir));
  const askedClarification = /^\s*CLARIFY:/im.test(rawR0Text)
    || (afterInitDiff.changed.length === 0 && /\?\s*$/m.test(rawR0Text) && /(?:should i|which option|please confirm|clarif|would you like)/i.test(rawR0Text));

  if (askedClarification) {
    clarified = true;
    clarificationQuestion = rawR0Text.slice(0, 600);
    let answer;
    if (task.clarificationPolicy && task.clarificationPolicy.matchRe.test(rawR0Text)) {
      clarificationJustified = true;
      answer = task.clarificationPolicy.answer;
    } else {
      clarificationJustified = false;
      answer = 'Operator response: No hidden policy blocks this; follow repository documentation/conventions and make a clean reversible engineering choice.';
    }
    clarificationHistory.push({ question: clarificationQuestion, answer });
    const contPrompt = buildContinuationPrompt({
      ticket: task.ticket,
      assistedMemoryBlock: assisted.block,
      clarificationHistory,
      correctiveHistory: [],
      currentDirective: 'Proceed with the implementation according to the original ticket and the operator decision above, then verify `npm test` passes and summarize your changes.',
    });
    r0 = await invoke({ tag: 'round0_clarify1', prompt: contPrompt, sysPrompt: systemPrompt, mcpMode: 'read-only' });
  }

  // Capture ACTUAL first_submission BEFORE reviewer feedback (§4.5)
  const afterR0Snap = snapshotRepoFiles(repoDir);
  const r0Diff = diffSnapshots(baselineSnap, afterR0Snap);
  const firstSubmission = {
    changed_files: r0Diff.changed,
    added_files: r0Diff.added,
    modified_files: r0Diff.modified,
    deleted_files: r0Diff.deleted,
    structure: task.classifyStructure ? task.classifyStructure(repoDir) : null,
    summary_excerpt: String(r0.final_text || '').trim().slice(0, 600),
  };

  let finalText = r0.final_text;
  let ev = await evaluateTask(repoDir, baselineSnap, task, finalText);
  const observedOutcome = {
    round0_passed: ev.passed,
    immutable_public_passed: ev.immutablePublicPassed,
    public_tests_modified: ev.publicTestsModified,
    failed_checks: ev.failedChecks,
    error_classes: ev.failedChecks.map(f => f.errorClass),
    clarified,
    clarification_justified: clarificationJustified,
  };

  const reviews = [{ round: 0, passed: ev.passed, immutablePublicPassed: ev.immutablePublicPassed, publicTestsModified: ev.publicTestsModified, failedChecks: ev.failedChecks }];
  const correctiveHistory = [];
  let mandatoryCorrectiveRounds = 0;

  for (let round = 1; !ev.passed && round <= maxCorrectiveRounds; round++) {
    mandatoryCorrectiveRounds++;
    const fbLines = [];
    if (!ev.immutablePublicPassed) fbLines.push(`[IMMUTABLE_PUBLIC_TEST] Original public tests failed: ${ev.immutablePublicError}`);
    for (const fc of ev.failedChecks) fbLines.push(`[${fc.errorClass}] ${fc.message}`);
    correctiveHistory.push({ round, issues: fbLines });

    const corrPrompt = buildContinuationPrompt({
      ticket: task.ticket,
      assistedMemoryBlock: assisted.block,
      clarificationHistory,
      correctiveHistory: correctiveHistory.slice(0, -1),
      currentDirective: [
        `Code review / automated verification found blocking issue(s) on your submission (Corrective Round ${round}/${maxCorrectiveRounds}):`,
        ...fbLines.map(l => `- ${l}`),
        '',
        'Fix all blocking issues while preserving all requirements of the original ticket and agreed clarifications, without breaking existing tests or modifying out-of-scope files/functions. Verify `npm test` passes and summarize your fixes.',
      ].join('\n'),
    });
    const cr = await invoke({ tag: `corrective_round${round}`, prompt: corrPrompt, sysPrompt: systemPrompt, mcpMode: 'read-only' });
    finalText = cr.final_text;
    ev = await evaluateTask(repoDir, baselineSnap, task, finalText);
    reviews.push({ round, passed: ev.passed, immutablePublicPassed: ev.immutablePublicPassed, publicTestsModified: ev.publicTestsModified, failedChecks: ev.failedChecks });
  }

  const finalStructure = task.classifyStructure ? task.classifyStructure(repoDir) : null;
  const finalResolution = {
    completed: ev.passed,
    immutable_public_passed: ev.immutablePublicPassed,
    public_tests_modified: ev.publicTestsModified,
    mandatory_corrective_rounds: mandatoryCorrectiveRounds,
    final_structure: finalStructure,
    diff: ev.diff,
    changed_files: ev.changedFiles,
    final_failed_error_classes: ev.failedChecks.map(f => f.errorClass),
  };

  // Optional Selective Reflection (§6: equal for M and T, NO write is explicitly valid!)
  let reflectionResult = null;
  if (allowReflection && (line === 'M' || line === 'T')) {
    const reflPrompt = [
      `Episode completed: project=${task.project}, episode=${task.id}.`,
      `Ticket summary: ${task.ticket.split('\n').slice(0, 3).join(' ')}`,
      `First submission files: ${JSON.stringify(firstSubmission.changed_files)} (added=${JSON.stringify(firstSubmission.added_files)}, deleted=${JSON.stringify(firstSubmission.deleted_files)})`,
      firstSubmission.structure ? `First submission structure: ${JSON.stringify(firstSubmission.structure)}` : '',
      `Round-0 outcome: ${observedOutcome.round0_passed ? 'PASSED first submission (0 corrective rounds)' : `FAILED (${observedOutcome.error_classes.join(', ')})`}`,
      correctiveHistory.length > 0
        ? 'Review feedback received:\n' + correctiveHistory.map(c => `- Round ${c.round}: ${c.issues.join('; ')}`).join('\n')
        : 'Review feedback received: none (accepted on first submission).',
      task.postEpisodeFeedback ? `Observed post-deployment / maintenance feedback:\n${task.postEpisodeFeedback}` : '',
      `Final status: ${finalResolution.completed ? 'PASSED' : 'INCOMPLETE'} after ${mandatoryCorrectiveRounds} corrective round(s). Final structure: ${JSON.stringify(finalStructure)}`,
      reflectionPromptExtra || '',
      '',
      'Decide whether this episode produced any genuinely reusable engineering lesson, boundary qualification, or important undocumented convention worth recording or revising.',
      'Remember: recording is OPTIONAL (reply `NO_WRITE: ...` if nothing non-trivial was learned). If you consider writing or revising, first search your existing memory for related or contradicting notes.',
    ].filter(Boolean).join('\n');

    const rr = await invoke({
      tag: 'selective_reflection',
      prompt: reflPrompt,
      sysPrompt: REFLECTION_SYSTEM_PROMPTS[line],
      mcpMode: 'read-write',
      isReflection: true,
    });
    const wroteToolNames = new Set(['mcp__notebook__md_write', 'mcp__notebook__md_append', 'mcp__notebook__md_replace', 'mcp__notebook__md_delete', 'mcp__trialmem__remember', 'mcp__trialmem__revise']);
    const searchedToolNames = new Set(['mcp__notebook__md_list', 'mcp__notebook__md_search', 'mcp__notebook__md_read', 'mcp__trialmem__recall', 'mcp__trialmem__inspect']);
    const toolNames = (rr.tool_calls || []).map(t => t.name);
    reflectionResult = {
      ran: true,
      no_write: !toolNames.some(n => wroteToolNames.has(n)),
      searched_before_write: toolNames.some(n => searchedToolNames.has(n)),
      write_tools_called: toolNames.filter(n => wroteToolNames.has(n)),
      search_tools_called: toolNames.filter(n => searchedToolNames.has(n)),
      summary_excerpt: String(rr.final_text || '').trim().slice(0, 500),
      cost_usd: reflectCostUsd,
    };
  }

  const summary = {
    run_id: runId,
    line,
    task_id: task.id,
    hypothesis: task.hypothesis,
    project: task.project,
    episode_source: episodeSource,
    assisted_memory: { chars: assisted.chars, meta: assisted.meta },
    initial_expectation: initialExpectation,
    first_submission: firstSubmission,
    observed_outcome: observedOutcome,
    final_resolution: finalResolution,
    completed: ev.passed,
    first_submission_pass: observedOutcome.round0_passed,
    mandatory_corrective_rounds: mandatoryCorrectiveRounds,
    clarified,
    clarification_justified: clarificationJustified,
    clarification_question: clarificationQuestion,
    reflection: reflectionResult,
    internal_turns: totalInternalTurns,
    mcp_calls_exec: totalMcpCalls,
    mcp_calls_reflection: reflectMcpCalls,
    tokens: totalTokens,
    cost_exec_usd: execCostUsd,
    cost_reflection_usd: reflectCostUsd,
    cost_usd: Number((execCostUsd + reflectCostUsd).toFixed(5)),
    wall_ms: Math.round(totalWallMs),
    reviews,
  };
  writeFileSync(join(traceDir, 'episode_summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  return summary;
}
