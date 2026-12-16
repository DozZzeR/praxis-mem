import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, relative, resolve, sep } from 'node:path';

export function safeRelMdPath(rootDir, rawFile) {
  const cleaned = String(rawFile || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || !cleaned.endsWith('.md') || cleaned.includes('..') || cleaned.includes('\0')) {
    throw Error('invalid_markdown_filename');
  }
  const absRoot = resolve(rootDir);
  const absTarget = resolve(absRoot, normalize(cleaned));
  if (absTarget !== absRoot && !absTarget.startsWith(`${absRoot}${sep}`)) {
    throw Error('path_traversal_forbidden');
  }
  return { absPath: absTarget, relPath: relative(absRoot, absTarget).replace(/\\/g, '/') };
}

export function listMarkdownFiles(rootDir, prefix = '') {
  const absRoot = resolve(rootDir);
  if (!existsSync(absRoot)) return [];
  const normPrefix = String(prefix || '').trim().replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const out = [];
  function walk(dir) {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name.endsWith('.md')) {
        const rel = relative(absRoot, full).replace(/\\/g, '/');
        if (normPrefix && !rel.toLowerCase().startsWith(normPrefix)) continue;
        const text = readFileSync(full, 'utf8');
        const firstHeading = text.split(/\r?\n/).find(l => l.startsWith('#')) || '(no heading)';
        out.push({ file: rel, bytes: statSync(full).size, heading: firstHeading.trim() });
      }
    }
  }
  walk(absRoot);
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

function tokenize(text) {
  return [...new Set(String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 2))];
}

function setMatchesToken(tokArr, qTok) {
  for (const dt of tokArr) {
    if (dt === qTok || (qTok.length >= 4 && dt.startsWith(qTok))) return true;
  }
  return false;
}

/**
 * Strong multi-file Markdown section search:
 * - Splits files into heading-delimited sections while preserving parent file heading & path.
 * - Computes IDF weights across all sections so rare/specific terms (e.g. project names, error codes)
 *   outweigh common terms (e.g. "webhook", "retry", "prod").
 * - Gives a moderate bonus for path/heading matches.
 * - Enforces optional maxChars output budget cleanly without mid-word corruption.
 */
export function searchMarkdownDir(rootDir, { query, prefix = '', limit = 6, maxChars = 2800 } = {}) {
  const qTokens = tokenize(query);
  if (!qTokens.length) return { hits: [], text: `No matches for "${query || ''}".`, total_sections: 0 };

  const files = listMarkdownFiles(rootDir, prefix);
  const docs = [];
  for (const { file } of files) {
    const abs = join(resolve(rootDir), file);
    const text = readFileSync(abs, 'utf8');
    const lines = text.split(/\r?\n/);
    const fileTitle = lines.find(l => l.startsWith('# '))?.trim() || '';
    const rawSections = text.split(/(?=^#{2,3}\s)/m).filter(s => s.trim());
    for (const sec of rawSections) {
      const trimmed = sec.trim();
      const firstLine = trimmed.split(/\r?\n/)[0] || '';
      const idMatch = trimmed.match(/\[ID:([A-Za-z0-9_-]+)\]/);
      const lowerBody = trimmed.toLowerCase();
      const lowerMeta = `${file} ${fileTitle} ${firstLine}`.toLowerCase();
      const bodyToks = tokenize(lowerBody);
      const metaToks = tokenize(lowerMeta);
      docs.push({
        file,
        fileTitle,
        heading: firstLine,
        recordId: idMatch ? idMatch[1] : null,
        snippet: trimmed,
        bodyToks,
        metaToks,
      });
    }
  }

  const N = Math.max(1, docs.length);
  const df = new Map();
  for (const tok of qTokens) {
    let count = 0;
    for (const d of docs) {
      if (setMatchesToken(d.bodyToks, tok) || setMatchesToken(d.metaToks, tok)) count += 1;
    }
    df.set(tok, count);
  }

  const scored = [];
  for (const d of docs) {
    let score = 0;
    let matchedTerms = 0;
    for (const tok of qTokens) {
      const inBody = setMatchesToken(d.bodyToks, tok);
      const inMeta = setMatchesToken(d.metaToks, tok);
      if (!inBody && !inMeta) continue;
      matchedTerms += 1;
      const idf = Math.log((N + 1) / ((df.get(tok) || 0) + 1)) + 1;
      score += idf * (inMeta ? 1.5 : 1.0);
    }
    if (score > 0) {
      scored.push({
        file: d.file,
        heading: d.heading,
        recordId: d.recordId,
        matchedTerms,
        score: Number(score.toFixed(4)),
        snippet: d.snippet,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || b.matchedTerms - a.matchedTerms || a.file.localeCompare(b.file) || a.heading.localeCompare(b.heading));

  const picked = [];
  const blocks = [];
  let usedChars = 0;
  for (const hit of scored) {
    if (picked.length >= limit) break;
    const clipped = hit.snippet.slice(0, 700);
    const block = `[${picked.length + 1}] ${hit.file} (score=${hit.score})\n${clipped}`;
    if (maxChars && picked.length > 0 && usedChars + block.length + 7 > maxChars) break;
    picked.push(hit);
    blocks.push(block);
    usedChars += block.length + 7;
  }

  const text = blocks.length ? blocks.join('\n\n---\n\n') : `No matches for "${query}".`;
  return { hits: picked, text, total_sections: docs.length };
}
