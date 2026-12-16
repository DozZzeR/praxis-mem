import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

// Independent isolated Claude Code CLI subject runner (P1.8.1–P3.0)
// Runs in a fresh empty temp cwd with built-in tools disabled (--tools ""),
// strict isolated --mcp-config (no user MCPs / no MemPalace), no session persistence,
// and full stream-json event + server-side MCP audit log correlation.
export function runClaudeSubject({
  prompt,
  systemPrompt = null,
  model = 'sonnet',
  effort = 'low',
  mcpServers = null, // { trialmem: { command, args, env } } or null for no MCP
  allowedTools = [],
  maxBudgetUsd = 0.25,
  timeoutMs = 120000,
  serverLogPath = null,
  tracer = null,
}) {
  const cwd = mkdtempSync(join(tmpdir(), 'trialmem-subj-'));
  const t0 = performance.now();
  try {
    const args = [
      '-p',
      '--model', model,
      '--effort', effort,
      '--no-session-persistence',
      '--disable-slash-commands',
      '--setting-sources', '',
      '--tools', '',
      '--strict-mcp-config',
      '--permission-mode', 'dontAsk',
      '--max-budget-usd', String(maxBudgetUsd),
      '--output-format', 'stream-json',
      '--verbose',
    ];
    if (systemPrompt) {
      args.push('--system-prompt', systemPrompt);
    }
    if (mcpServers && Object.keys(mcpServers).length > 0) {
      const mcpPath = join(cwd, 'mcp.json');
      writeFileSync(mcpPath, JSON.stringify({ mcpServers }, null, 2), 'utf8');
      args.push('--mcp-config', mcpPath);
    }
    if (allowedTools.length > 0) {
      args.push('--allowedTools', ...allowedTools);
    }

    const proc = spawnSync('claude.exe', args, {
      cwd,
      input: prompt,
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
      env: {
        ...process.env,
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      },
    });
    const wallMs = Number((performance.now() - t0).toFixed(1));
    if (proc.error) throw proc.error;

    const rawLines = (proc.stdout || '').trim().split(/\r?\n/).filter(Boolean);
    const events = [];
    for (const line of rawLines) {
      try { events.push(JSON.parse(line)); } catch { events.push({ type: 'unparsed', raw: line }); }
    }

    const initEvent = events.find(e => e.type === 'system' && e.subtype === 'init') || null;
    const resultEvent = events.findLast(e => e.type === 'result') || null;

    // Extract actual tool_use & tool_result events from stream-json
    const toolUses = new Map();
    const toolCalls = [];
    for (const ev of events) {
      if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
        for (const blk of ev.message.content) {
          if (blk.type === 'tool_use') {
            const rec = {
              id: blk.id,
              name: blk.name,
              input: blk.input,
              is_error: null,
              result_preview: null,
            };
            toolUses.set(blk.id, rec);
            toolCalls.push(rec);
          }
        }
      } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
        for (const blk of ev.message.content) {
          if (blk.type === 'tool_result' && toolUses.has(blk.tool_use_id)) {
            const rec = toolUses.get(blk.tool_use_id);
            rec.is_error = Boolean(blk.is_error);
            const txt = typeof blk.content === 'string'
              ? blk.content
              : Array.isArray(blk.content)
                ? blk.content.map(c => c.text ?? JSON.stringify(c)).join('\n')
                : JSON.stringify(blk.content);
            rec.result_preview = String(txt).slice(0, 600);
          }
        }
      }
    }

    // Read independent server-side MCP audit log if provided
    let serverLog = [];
    if (serverLogPath && existsSync(serverLogPath)) {
      const txt = readFileSync(serverLogPath, 'utf8').trim();
      if (txt) {
        serverLog = txt.split(/\r?\n/).filter(Boolean).map(l => {
          try { return JSON.parse(l); } catch { return { raw: l }; }
        });
      }
    }

    // Aggregate usage from resultEvent.modelUsage / resultEvent.usage
    const usage = resultEvent?.usage || {};
    const modelUsage = resultEvent?.modelUsage || {};
    const resolvedModelId = Object.keys(modelUsage)[0] || initEvent?.model || model;
    const inputTokens = (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
    const outputTokens = usage.output_tokens || 0;

    const out = {
      ok: proc.status === 0 && !resultEvent?.is_error,
      exit_code: proc.status,
      stderr: (proc.stderr || '').slice(0, 400),
      cli_version: initEvent?.claude_code_version ?? null,
      model_requested: model,
      model_resolved: resolvedModelId,
      available_tools: initEvent?.tools ?? [],
      mcp_servers_connected: initEvent?.mcp_servers ?? [],
      final_text: resultEvent?.result ?? '',
      stop_reason: resultEvent?.stop_reason ?? resultEvent?.subtype ?? null,
      num_turns: resultEvent?.num_turns ?? null,
      tool_calls: toolCalls,
      server_mcp_log: serverLog,
      usage: {
        input_tokens_total: inputTokens,
        input_tokens_uncached: usage.input_tokens ?? null,
        cache_read_input_tokens: usage.cache_read_input_tokens ?? null,
        cache_creation_input_tokens: usage.cache_creation_input_tokens ?? null,
        output_tokens: outputTokens,
        total_cost_usd: resultEvent?.total_cost_usd ?? null,
      },
      wall_ms: wallMs,
    };

    if (tracer) {
      tracer.setToolDefinitions(out.available_tools);
      tracer.recordModelTurn(1, { model, effort, systemPrompt, prompt, allowedTools }, {
        cli_version: out.cli_version,
        model_resolved: out.model_resolved,
        mcp_servers_connected: out.mcp_servers_connected,
        stop_reason: out.stop_reason,
        num_turns: out.num_turns,
        final_text: out.final_text,
        stderr: out.stderr,
      }, {
        prompt_tokens_actual: out.usage.input_tokens_total,
        output_tokens_actual: out.usage.output_tokens,
        cost_usd: out.usage.total_cost_usd,
        wall_ms: wallMs,
      });
      for (const tc of toolCalls) tracer.recordToolCall({ source: 'claude_stream_json', ...tc });
      for (const sl of serverLog) tracer.recordToolCall({ source: 'trialmem_server_audit', ...sl });
    }

    return out;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
