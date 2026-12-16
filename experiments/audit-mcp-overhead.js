import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { runClaudeSubject } from '../src/claude-subject.js';

const trialmemServer = fileURLToPath(new URL('../src/server.js', import.meta.url));
const mdServer = fileURLToPath(new URL('../scripts/markdown-memory-server.js', import.meta.url));

const args = process.argv.slice(2);
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'sonnet';
const includeNewProfiles = args.includes('--include-profiles');

async function listServerTools(script, env) {
  const client = new Client({ name: 'schema-audit', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [script],
    env: { ...process.env, ...env },
    stderr: 'ignore',
  });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    return tools;
  } finally {
    await client.close();
  }
}

function summarizeTools(tools) {
  const perTool = tools.map(t => {
    const serialized = JSON.stringify(t);
    const props = t.inputSchema?.properties ? Object.keys(t.inputSchema.properties) : [];
    const required = t.inputSchema?.required ?? [];
    return {
      name: t.name,
      bytes: Buffer.byteLength(serialized, 'utf8'),
      desc_chars: (t.description || '').length,
      param_count: props.length,
      required_count: required.length,
      params: props,
      required,
    };
  });
  return {
    tool_count: tools.length,
    total_bytes: perTool.reduce((s, x) => s + x.bytes, 0),
    total_params: perTool.reduce((s, x) => s + x.param_count, 0),
    per_tool: perTool.sort((a, b) => b.bytes - a.bytes),
  };
}

// Tally historical tool call frequencies across P1.8.1, P1.8.2, P3.0
function countHistoricalUsage() {
  const counts = {};
  const bump = name => { counts[name] = (counts[name] || 0) + 1; };
  try {
    const p181 = JSON.parse(readFileSync(fileURLToPath(new URL('./p1-8-capability-results.json', import.meta.url)), 'utf8'));
    for (const r of p181.rows || []) for (const t of r.server_mcp_tools || []) bump(t.tool);
  } catch {}
  try {
    const p182 = JSON.parse(readFileSync(fileURLToPath(new URL('./p1-8-memory-modes-results.json', import.meta.url)), 'utf8'));
    for (const r of p182.rows || []) {
      if (['S', 'A'].includes(r.mode)) for (const t of r.server_mcp_tools || []) bump(t);
    }
  } catch {}
  return counts;
}

const dir = mkdtempSync(join(tmpdir(), 'trialmem-audit-'));
const dbPath = join(dir, 'audit.sqlite');
const mdDir = join(dir, 'md');

const prompt = 'Compute 17 * 23 + 9. Reply with ONLY the integer.';
const systemPrompt = 'You are a concise assistant. Only use external memory tools when project-specific knowledge is needed.';

const configs = [
  { id: 'no_mcp', label: 'Baseline (no MCP)', script: null, env: {}, mcpServers: null },
  { id: 'markdown_ro', label: 'Markdown read-only (3 tools)', script: mdServer, env: { MD_MEMORY_DIR: mdDir, MD_READ_ONLY: '1' }, mcpName: 'markdown' },
  { id: 'markdown_rw', label: 'Markdown read-write (6 tools)', script: mdServer, env: { MD_MEMORY_DIR: mdDir, MD_READ_ONLY: '0' }, mcpName: 'markdown' },
  { id: 'trialmem_full', label: 'TrialMem full (12 tools)', script: trialmemServer, env: { TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'full' }, mcpName: 'trialmem' },
];

if (includeNewProfiles) {
  configs.push(
    { id: 'trialmem_minimal', label: 'TrialMem minimal (cognitive)', script: trialmemServer, env: { TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'minimal', TRIALMEM_DEFAULT_AGENT_ID: 'subject-a' }, mcpName: 'trialmem' },
    { id: 'trialmem_read_only', label: 'TrialMem read-only (cognitive)', script: trialmemServer, env: { TRIALMEM_DB: dbPath, TRIALMEM_MCP_PROFILE: 'read-only', TRIALMEM_DEFAULT_AGENT_ID: 'subject-a' }, mcpName: 'trialmem' },
  );
}

const results = {
  recorded_at: new Date().toISOString(),
  model_requested: model,
  model_resolved: null,
  cli_version: null,
  prompt,
  historical_trialmem_calls_p181_p182: countHistoricalUsage(),
  profiles: [],
};

try {
  for (const cfg of configs) {
    let schemaSummary = { tool_count: 0, total_bytes: 0, total_params: 0, per_tool: [] };
    let mcpServers = null;
    let allowedTools = [];
    if (cfg.script) {
      const tools = await listServerTools(cfg.script, cfg.env);
      schemaSummary = summarizeTools(tools);
      mcpServers = {
        [cfg.mcpName]: {
          command: process.execPath,
          args: [cfg.script],
          env: cfg.env,
        },
      };
      allowedTools = tools.map(t => `mcp__${cfg.mcpName}__${t.name}`);
    }

    const run = runClaudeSubject({
      prompt,
      systemPrompt,
      model,
      effort: 'low',
      mcpServers,
      allowedTools,
    });
    if (!results.model_resolved && run.model_resolved) results.model_resolved = run.model_resolved;
    if (!results.cli_version && run.cli_version) results.cli_version = run.cli_version;

    const entry = {
      id: cfg.id,
      label: cfg.label,
      tool_count: schemaSummary.tool_count,
      schema_bytes: schemaSummary.total_bytes,
      total_params: schemaSummary.total_params,
      available_tools_count: run.available_tools.length,
      tool_calls_made: run.tool_calls.length,
      answer_ok: /\b400\b/.test(run.final_text),
      input_tokens_total: run.usage.input_tokens_total,
      input_tokens_uncached: run.usage.input_tokens,
      cache_creation_tokens: run.usage.cache_creation_input_tokens,
      cache_read_tokens: run.usage.cache_read_input_tokens,
      output_tokens: run.usage.output_tokens,
      cost_usd: run.usage.total_cost_usd,
      wall_ms: run.wall_ms,
      per_tool: schemaSummary.per_tool,
    };
    results.profiles.push(entry);
    console.log(
      `${cfg.id.padEnd(20)} | tools=${String(entry.tool_count).padStart(2)} | schema=${String(entry.schema_bytes).padStart(5)}B | actual_in_tok=${String(entry.input_tokens_total).padStart(5)} | out=${String(entry.output_tokens).padStart(3)} | $${(entry.cost_usd ?? 0).toFixed(5)} | ok=${entry.answer_ok}`,
    );
  }

  const baseTok = results.profiles.find(p => p.id === 'no_mcp')?.input_tokens_total ?? 0;
  for (const p of results.profiles) {
    p.schema_token_tax_vs_baseline = p.input_tokens_total - baseTok;
  }

  const outFile = includeNewProfiles ? './p3-1-mcp-overhead-after.json' : './p3-1-mcp-overhead-baseline.json';
  const outPath = fileURLToPath(new URL(outFile, import.meta.url));
  writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`, 'utf8');
  console.log(`\nSaved ${outPath}`);
  console.table(results.profiles.map(p => ({
    id: p.id,
    tools: p.tool_count,
    schema_bytes: p.schema_bytes,
    params: p.total_params,
    actual_in_tok: p.input_tokens_total,
    tax_vs_base: p.schema_token_tax_vs_baseline,
    cost_usd: p.cost_usd,
  })));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
