import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const mdServerScript = fileURLToPath(new URL('../scripts/markdown-memory-server.js', import.meta.url));

test('markdown-memory-server supports read-only and read-write modes with audit log', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trialmem-mdsrv-'));
  const logPath = join(dir, 'md-mcp.jsonl');
  writeFileSync(join(dir, 'ops.md'), '# Ops\n\n## Backup Rule\nUse 64 MiB chunks with XChaCha20-Poly1305.\n', 'utf8');

  let roClient = null;
  let rwClient = null;
  t.after(async () => {
    if (roClient) await roClient.close();
    if (rwClient) await rwClient.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // 1. Read-only mode exposes only list/search/read
  roClient = new Client({ name: 'test-md-ro', version: '0.1.0' });
  await roClient.connect(new StdioClientTransport({
    command: process.execPath,
    args: [mdServerScript],
    env: { ...process.env, MD_MEMORY_DIR: dir, MD_READ_ONLY: '1', MD_MCP_LOG_FILE: logPath, MD_SESSION_ID: 'ro1' },
    stderr: 'ignore',
  }));
  const roTools = (await roClient.listTools()).tools.map(x => x.name).sort();
  assert.deepEqual(roTools, ['md_list', 'md_read', 'md_search']);

  const searchRes = await roClient.callTool({ name: 'md_search', arguments: { query: 'XChaCha20 chunk' } });
  assert.match(searchRes.content[0].text, /64 MiB/);
  await roClient.close();
  roClient = null;

  // 2. Read-write mode exposes write/append/replace
  rwClient = new Client({ name: 'test-md-rw', version: '0.1.0' });
  await rwClient.connect(new StdioClientTransport({
    command: process.execPath,
    args: [mdServerScript],
    env: { ...process.env, MD_MEMORY_DIR: dir, MD_READ_ONLY: '0', MD_MCP_LOG_FILE: logPath, MD_SESSION_ID: 'rw1' },
    stderr: 'ignore',
  }));
  const rwTools = (await rwClient.listTools()).tools.map(x => x.name).sort();
  assert.deepEqual(rwTools, ['md_append', 'md_delete', 'md_list', 'md_read', 'md_replace', 'md_search', 'md_write']);

  await rwClient.callTool({ name: 'md_append', arguments: { file: 'ops.md', section: '## New Note\nHello world.' } });
  await rwClient.callTool({ name: 'md_replace', arguments: { file: 'ops.md', old_text: '64 MiB', new_text: '128 MiB' } });
  const readRes = await rwClient.callTool({ name: 'md_read', arguments: { file: 'ops.md' } });
  assert.match(readRes.content[0].text, /128 MiB/);
  assert.match(readRes.content[0].text, /Hello world/);

  // Nested subdirectory + prefix search + delete
  await rwClient.callTool({ name: 'md_write', arguments: { file: 'projects/alpha.md', content: '# Alpha\n\n## Alpha Rule\nUse BLAKE3.\n' } });
  const listProj = await rwClient.callTool({ name: 'md_list', arguments: { prefix: 'projects/' } });
  assert.match(listProj.content[0].text, /projects\/alpha\.md/);
  const delRes = await rwClient.callTool({ name: 'md_delete', arguments: { file: 'projects/alpha.md' } });
  assert.match(delRes.content[0].text, /Deleted projects\/alpha\.md/);

  const logLines = readFileSync(logPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(logLines.length, 7);
  assert.equal(logLines[0].tool, 'md_search');
  assert.equal(logLines[2].tool, 'md_replace');
});
