import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const rootDir = resolve(process.env.MD_MEMORY_DIR || './md-memory');
const readOnly = process.env.MD_READ_ONLY === '1';
const mcpLogFile = process.env.MD_MCP_LOG_FILE || '';
const sessionId = process.env.MD_SESSION_ID || '';

mkdirSync(rootDir, { recursive: true });

function audit(tool, args, isError, resultChars, durationMs) {
  if (!mcpLogFile) return;
  try {
    appendFileSync(
      mcpLogFile,
      `${JSON.stringify({
        ts: new Date().toISOString(),
        session_id: sessionId || null,
        tool,
        arguments: args ?? {},
        isError,
        result_chars: resultChars,
        duration_ms: Number(durationMs.toFixed(2)),
      })}\n`,
      'utf8',
    );
  } catch { /* ignore */ }
}

function safeFilePath(file) {
  const clean = basename(String(file || '').trim());
  if (!clean || !clean.endsWith('.md') || clean.includes('..')) {
    throw Error('invalid_markdown_filename');
  }
  return join(rootDir, clean);
}

function listMdFiles() {
  return readdirSync(rootDir)
    .filter(f => f.endsWith('.md'))
    .sort()
    .map(f => {
      const full = join(rootDir, f);
      const text = readFileSync(full, 'utf8');
      const firstHeading = text.split(/\r?\n/).find(l => l.startsWith('#')) || '(no heading)';
      return { file: f, bytes: statSync(full).size, heading: firstHeading.trim() };
    });
}

function searchMd(query, limit = 6) {
  const tokens = [...new Set(String(query || '').toLowerCase().split(/[^a-z0-9_.-]+/).filter(t => t.length >= 2))];
  if (!tokens.length) return [];
  const hits = [];
  for (const { file } of listMdFiles()) {
    const text = readFileSync(join(rootDir, file), 'utf8');
    // Split by markdown headings (## or ###) while preserving context
    const sections = text.split(/(?=^#{1,3}\s)/m).filter(s => s.trim());
    for (const sec of sections) {
      const lower = sec.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (lower.includes(tok)) score += 1;
      }
      if (score > 0) {
        hits.push({ file, score, snippet: sec.trim().slice(0, 700) });
      }
    }
  }
  hits.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  return hits.slice(0, limit);
}

const server = new McpServer({ name: 'markdown-notebook', version: '0.1.0' });

function wrap(name, fn) {
  return async (args = {}) => {
    const t0 = performance.now();
    try {
      const text = await fn(args);
      audit(name, args, false, text.length, performance.now() - t0);
      return { content: [{ type: 'text', text }] };
    } catch (err) {
      const text = `error: ${err.message}`;
      audit(name, args, true, text.length, performance.now() - t0);
      return { content: [{ type: 'text', text }], isError: true };
    }
  };
}

server.registerTool(
  'md_list',
  {
    description: 'List all Markdown notes files in the notebook with their headings and sizes.',
    inputSchema: z.object({}),
  },
  wrap('md_list', () => {
    const files = listMdFiles();
    if (!files.length) return 'No markdown files in notebook.';
    return files.map(f => `- ${f.file} (${f.bytes}B): ${f.heading}`).join('\n');
  }),
);

server.registerTool(
  'md_search',
  {
    description: 'Search across all Markdown notebook sections by keywords.',
    inputSchema: z.object({
      query: z.string().min(1),
      limit: z.number().int().min(1).max(20).default(6),
    }),
  },
  wrap('md_search', ({ query, limit = 6 }) => {
    const hits = searchMd(query, limit);
    if (!hits.length) return `No matches for "${query}".`;
    return hits.map((h, i) => `[${i + 1}] ${h.file} (matches=${h.score})\n${h.snippet}`).join('\n\n---\n\n');
  }),
);

server.registerTool(
  'md_read',
  {
    description: 'Read a Markdown file from the notebook (optionally by line range).',
    inputSchema: z.object({
      file: z.string().min(1),
      start_line: z.number().int().min(1).optional(),
      end_line: z.number().int().min(1).optional(),
    }),
  },
  wrap('md_read', ({ file, start_line, end_line }) => {
    const p = safeFilePath(file);
    if (!existsSync(p)) throw Error('file_not_found');
    const lines = readFileSync(p, 'utf8').split(/\r?\n/);
    const s = Math.max(1, start_line ?? 1);
    const e = Math.min(lines.length, end_line ?? lines.length);
    return lines.slice(s - 1, e).map((l, i) => `${s + i}: ${l}`).join('\n');
  }),
);

if (!readOnly) {
  server.registerTool(
    'md_write',
    {
      description: 'Create or overwrite a Markdown file in the notebook.',
      inputSchema: z.object({
        file: z.string().min(1),
        content: z.string(),
      }),
    },
    wrap('md_write', ({ file, content }) => {
      const p = safeFilePath(file);
      writeFileSync(p, content, 'utf8');
      return `Wrote ${basename(p)} (${Buffer.byteLength(content, 'utf8')} bytes).`;
    }),
  );

  server.registerTool(
    'md_append',
    {
      description: 'Append a new Markdown note or section to a file in the notebook.',
      inputSchema: z.object({
        file: z.string().min(1),
        section: z.string().min(1),
      }),
    },
    wrap('md_append', ({ file, section }) => {
      const p = safeFilePath(file);
      const prefix = existsSync(p) && readFileSync(p, 'utf8').trim().length ? '\n\n' : '';
      appendFileSync(p, `${prefix}${section.trim()}\n`, 'utf8');
      return `Appended to ${basename(p)}.`;
    }),
  );

  server.registerTool(
    'md_replace',
    {
      description: 'Replace an exact text snippet inside an existing Markdown file to revise or deprecate a note.',
      inputSchema: z.object({
        file: z.string().min(1),
        old_text: z.string().min(1),
        new_text: z.string(),
      }),
    },
    wrap('md_replace', ({ file, old_text, new_text }) => {
      const p = safeFilePath(file);
      if (!existsSync(p)) throw Error('file_not_found');
      const cur = readFileSync(p, 'utf8');
      if (!cur.includes(old_text)) throw Error('old_text_not_found');
      const updated = cur.replace(old_text, new_text);
      writeFileSync(p, updated, 'utf8');
      return `Updated ${basename(p)}.`;
    }),
  );
}

await server.connect(new StdioServerTransport());
