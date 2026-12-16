import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { listMarkdownFiles, safeRelMdPath, searchMarkdownDir } from './markdown-search.js';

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

const server = new McpServer({ name: 'markdown-notebook', version: '0.2.0' });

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
    description: 'List Markdown files in the notebook (supports optional directory prefix) with headings and sizes.',
    inputSchema: z.object({
      prefix: z.string().optional(),
    }),
  },
  wrap('md_list', ({ prefix } = {}) => {
    const files = listMarkdownFiles(rootDir, prefix);
    if (!files.length) return 'No markdown files in notebook.';
    return files.map(f => `- ${f.file} (${f.bytes}B): ${f.heading}`).join('\n');
  }),
);

server.registerTool(
  'md_search',
  {
    description: 'Search across Markdown notebook sections with IDF keyword ranking (optional path prefix and result limit).',
    inputSchema: z.object({
      query: z.string().min(1),
      prefix: z.string().optional(),
      limit: z.number().int().min(1).max(20).default(6),
    }),
  },
  wrap('md_search', ({ query, prefix, limit = 6 }) => {
    return searchMarkdownDir(rootDir, { query, prefix, limit, maxChars: 2800 }).text;
  }),
);

server.registerTool(
  'md_read',
  {
    description: 'Read a Markdown file from the notebook (supports subpaths like projects/app.md and optional line range).',
    inputSchema: z.object({
      file: z.string().min(1),
      start_line: z.number().int().min(1).optional(),
      end_line: z.number().int().min(1).optional(),
    }),
  },
  wrap('md_read', ({ file, start_line, end_line }) => {
    const { absPath } = safeRelMdPath(rootDir, file);
    if (!existsSync(absPath)) throw Error('file_not_found');
    const lines = readFileSync(absPath, 'utf8').split(/\r?\n/);
    const s = Math.max(1, start_line ?? 1);
    const e = Math.min(lines.length, end_line ?? lines.length);
    return lines.slice(s - 1, e).map((l, i) => `${s + i}: ${l}`).join('\n');
  }),
);

if (!readOnly) {
  server.registerTool(
    'md_write',
    {
      description: 'Create or overwrite a Markdown file in the notebook (creates subdirectories automatically).',
      inputSchema: z.object({
        file: z.string().min(1),
        content: z.string(),
      }),
    },
    wrap('md_write', ({ file, content }) => {
      const { absPath, relPath } = safeRelMdPath(rootDir, file);
      mkdirSync(dirname(absPath), { recursive: true });
      writeFileSync(absPath, content, 'utf8');
      return `Wrote ${relPath} (${Buffer.byteLength(content, 'utf8')} bytes).`;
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
      const { absPath, relPath } = safeRelMdPath(rootDir, file);
      mkdirSync(dirname(absPath), { recursive: true });
      const prefix = existsSync(absPath) && readFileSync(absPath, 'utf8').trim().length ? '\n\n' : '';
      appendFileSync(absPath, `${prefix}${section.trim()}\n`, 'utf8');
      return `Appended to ${relPath}.`;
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
      const { absPath, relPath } = safeRelMdPath(rootDir, file);
      if (!existsSync(absPath)) throw Error('file_not_found');
      const cur = readFileSync(absPath, 'utf8');
      if (!cur.includes(old_text)) throw Error('old_text_not_found');
      const updated = cur.replace(old_text, new_text);
      writeFileSync(absPath, updated, 'utf8');
      return `Updated ${relPath}.`;
    }),
  );

  server.registerTool(
    'md_delete',
    {
      description: 'Delete an obsolete Markdown file from the notebook.',
      inputSchema: z.object({
        file: z.string().min(1),
      }),
    },
    wrap('md_delete', ({ file }) => {
      const { absPath, relPath } = safeRelMdPath(rootDir, file);
      if (!existsSync(absPath)) throw Error('file_not_found');
      unlinkSync(absPath);
      return `Deleted ${relPath}.`;
    }),
  );
}

await server.connect(new StdioServerTransport());
